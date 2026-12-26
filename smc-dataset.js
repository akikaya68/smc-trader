/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · JEU DE DONNÉES FIGÉ (point 1 de l'audit)
   ---------------------------------------------------------------------------
   Un backtest qui retélécharge les bougies à chaque exécution ne permet pas
   de comparer deux versions du moteur, ni de détecter un sur-ajustement.
   Ce module fige l'historique une fois pour toutes (bougie ouverte exclue),
   avec export/import de fichier pour conserver un jeu de données versionné
   et rejouable.

   STOCKAGE — correction du bug « stockage local saturé » :
   le localStorage du navigateur (~5 Mo) sature dès ~30 séries de 5 000
   bougies. Les bougies sont donc stockées dans **IndexedDB** (quota :
   centaines de Mo), avec la **mémoire** comme cache : l'API reste
   synchrone (load/has/stats) pour le walk-forward et le backtest.
   - Au démarrage, les anciennes séries encore dans le localStorage sont
     migrées vers IndexedDB puis **supprimées du localStorage** — l'espace
     saturé est libéré automatiquement, aucune bougie n'est perdue
     (fusion par horodatage si les deux sources existent).
   - Supabase (frozen_series) reste la sauvegarde en ligne qui survit à
     la purge du navigateur : le stock local vide se restaure depuis le
     cloud au démarrage.
   - IndexedDB indisponible (tests, vieux navigateurs) : repli exact sur
     l'ancien stockage localStorage.

   API : window.SMC_DATASET
     freeze(symbols, tf, count, opts) -> [{sym, ok, count|why}]
     get(sym, tf, count?)             -> bougies figées (ou null)
     has(sym, tf), load(sym, tf), remove(sym, tf), clear()
     stats()                          -> [{key, frozenAt, count, first, last}]
     exportJSON(), importFromText(jsonText)
   Consommateur : smc-walkforward.js (le walk-forward n'utilise QUE ce jeu).
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_DATASET) return;

  const IDX_KEY = 'smc_ds_index';
  const keyOf = (sym, tf) => String(sym) + '|' + tf;
  const storeKey = (k) => 'smc_ds_' + k.replace(/[^A-Za-z0-9]/g, '_');
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  };

  function index() { return ls.get(IDX_KEY, {}) || {}; }

  /* PLAFOND : une série gelée garde au plus MAX_BARS bougies (les plus récentes). */
  const MAX_BARS = 5000;

  /* ── Couche IndexedDB + cache mémoire ───────────────────────────────────── */
  const mem = {}; // clé -> bougies (cache synchrone ; source de vérité en session)
  const IDB_NAME = 'smc-trader', IDB_STORE = 'candles';
  const idb = (typeof indexedDB !== 'undefined') ? indexedDB : (W.indexedDB || null);
  let booted = false;
  let chain = Promise.resolve(); // FIFO : boot (lecture) toujours avant les écritures

  function idbOpen() {
    return new Promise((res, rej) => {
      try {
        const r = idb.open(IDB_NAME, 1);
        r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(IDB_STORE)) r.result.createObjectStore(IDB_STORE); };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      } catch (e) { rej(e); }
    });
  }
  function idbPut(db, k, candles) {
    return new Promise((res, rej) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(candles, k);
      tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
    });
  }
  function idbAll(db) {
    return new Promise((res, rej) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const rq = tx.objectStore(IDB_STORE).getAll();
      const rk = tx.objectStore(IDB_STORE).getAllKeys();
      tx.oncomplete = () => { const out = {}; (rk.result || []).forEach((k, i) => { out[k] = rq.result[i]; }); res(out); };
      tx.onerror = () => rej(tx.error);
    });
  }
  function idbDel(db, k) {
    return new Promise((res, rej) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(k);
      tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
    });
  }

  /* Fusion par horodatage : l'existant n'est jamais écrasé ni perdu. */
  function mergeCandles(a, b) {
    const seen = new Map();
    for (const arr of [a, b]) {
      if (!Array.isArray(arr)) continue;
      for (const c of arr) {
        if (!c || !Number.isFinite(+c.time) || !Number.isFinite(+c.close)) continue;
        seen.set(+c.time, c);
      }
    }
    return [...seen.values()].sort((x, y) => (+x.time) - (+y.time)).slice(-MAX_BARS);
  }

  function persist(k) {
    if (!idb) return false; // repli localStorage : l'appelant écrit lui-même
    chain = chain.then(() => idbOpen()).then((db) => idbPut(db, k, mem[k])).catch(() => { });
    return true;
  }
  function persistRemove(k) {
    if (!idb) return;
    chain = chain.then(() => idbOpen()).then((db) => idbDel(db, k)).catch(() => { });
  }

  function boot() {
    if (!idb) { booted = true; return; }
    chain = chain
      .then(() => idbOpen())
      .then(async (db) => {
        const stored = await idbAll(db);
        const keys = new Set([...Object.keys(stored), ...Object.keys(index())]);
        let idx = index();
        for (const k of keys) {
          const fromIdb = Array.isArray(stored[k]) ? stored[k] : null;
          const fromLs = ls.get(storeKey(k), null);
          const merged = mergeCandles(fromIdb, fromLs);
          if (merged.length) {
            mem[k] = merged;
            if (!fromIdb || (Array.isArray(fromLs) && fromLs.length)) { try { await idbPut(db, k, merged); } catch (e) { } }
            if (!idx[k]) idx[k] = { frozenAt: Date.now(), count: merged.length, first: merged[0].time, last: merged[merged.length - 1].time };
            else if (idx[k].count !== merged.length) { idx[k].count = merged.length; idx[k].last = merged[merged.length - 1].time; }
          }
          /* Migration : les bougies quittent le localStorage (quota saturé) */
          try { localStorage.removeItem(storeKey(k)); } catch (e) { }
        }
        ls.set(IDX_KEY, idx);
        booted = true;
      })
      .catch(() => { booted = true; });
  }
  boot();

  async function freeze(list, tf, count, opts) {
    if (typeof W.getCandles !== 'function') throw new Error('getCandles indisponible : ouvre d\'abord l\'application');
    opts = opts || {};
    const gap = opts.gapMs === 0 ? 0 : (+opts.gapMs || 350);
    const want = Math.max(200, Math.min(5000, +count || 2000));
    const idx = index();
    const out = [];
    for (const sym of list) {
      let raw;
      try { raw = await W.getCandles(sym, tf, want); }
      catch (e) { out.push({ sym, ok: false, why: (e && e.message) || e }); continue; }
      // La dernière bougie (encore en formation) est toujours exclue.
      const closed = (Array.isArray(raw) ? raw : [])
        .filter((b) => b && Number.isFinite(+b.time) && Number.isFinite(+b.close))
        .slice(0, -1);
      if (closed.length < 100) { out.push({ sym, ok: false, why: 'seulement ' + closed.length + ' bougies fermées' }); continue; }
      /* Reprise : le nouveau téléchargement est FUSIONNÉ avec ce qui est déjà
         en stock (dédoublonné par horodatage) — la deuxième fois, on ne
         repart pas de zéro, la série s'étend là où le précédent gel s'était
         arrêté. Un téléchargement interrompu (pont, WebSocket) ne détruit
         donc jamais l'existant : on complète au prochain passage. */
      const k = keyOf(sym, tf);
      const prev = (k in mem) ? mem[k] : ls.get(storeKey(k), null);
      let merged = closed, added = closed.length, resumed = false;
      if (prev && Array.isArray(prev) && prev.length) {
        resumed = true;
        const prevSet = new Set(prev.map((b) => +b.time));
        const newSet = new Set();
        const uniq = [];
        for (const b of closed) { const t = +b.time; if (!newSet.has(t)) { newSet.add(t); uniq.push(b); } }
        added = uniq.filter((b) => !prevSet.has(+b.time)).length;
        const keepOld = prev.filter((b) => b && Number.isFinite(+b.time) && !newSet.has(+b.time));
        merged = keepOld.concat(uniq).sort((a, b) => (+a.time) - (+b.time)).slice(-MAX_BARS);
      }
      mem[k] = merged;
      /* IndexedDB : quota large — la saturation localStorage n'existe plus.
         Repli sans IndexedDB : écriture localStorage comme avant. */
      if (!persist(k) && !ls.set(storeKey(k), merged)) { out.push({ sym, ok: false, why: 'stockage saturé (IndexedDB indisponible)' }); continue; }
      idx[k] = { frozenAt: Date.now(), count: merged.length, first: merged[0].time, last: merged[merged.length - 1].time };
      out.push({ sym, ok: true, count: merged.length, added, resumed });
      if (gap) await new Promise((r) => setTimeout(r, gap));
    }
    ls.set(IDX_KEY, idx);
    return out;
  }

  /* Archivage direct (sans téléchargement) : le screener/cascade fournit les
     bougies déjà téléchargées — elles rejoignent le jeu figé (fusion par
     horodatage, dernière bougie ouverte exclue), puis le push Supabase
     automatique (smc-autodl / SMC_CLOUD_DATASET) les prend en compte. */
  function store(sym, tf, candles) {
    try {
      const closed = (Array.isArray(candles) ? candles : [])
        .filter((b) => b && Number.isFinite(+b.time) && Number.isFinite(+b.close))
        .slice(0, -1);
      if (closed.length < 2) return { ok: false, why: 'série vide ou invalide' };
      const k = keyOf(sym, tf);
      const prev = (k in mem) ? mem[k] : ls.get(storeKey(k), null);
      let added = closed.length, resumed = false, merged = closed;
      if (prev && Array.isArray(prev) && prev.length) {
        resumed = true;
        merged = mergeCandles(prev, closed);
        added = merged.filter((b) => !prev.some((p) => +p.time === +b.time)).length;
      }
      mem[k] = merged;
      if (!persist(k) && !ls.set(storeKey(k), merged)) return { ok: false, why: 'stockage saturé (IndexedDB indisponible)' };
      const idx = index();
      idx[k] = { frozenAt: Date.now(), count: merged.length, first: merged[0].time, last: merged[merged.length - 1].time };
      ls.set(IDX_KEY, idx);
      return { ok: true, count: merged.length, added, resumed };
    } catch (e) { return { ok: false, why: String((e && e.message) || e) }; }
  }

  function has(sym, tf) { return !!index()[keyOf(sym, tf)]; }
  function load(sym, tf) {
    const k = keyOf(sym, tf);
    if (!index()[k]) return null;
    if (k in mem) return mem[k];
    return ls.get(storeKey(k), null); // pré-boot ou repli sans IndexedDB
  }
  function get(sym, tf, count) {
    const c = load(sym, tf);
    if (!c) return null;
    return count ? c.slice(-Math.max(1, +count)) : c.slice();
  }
  function remove(sym, tf) {
    const idx = index();
    const k = keyOf(sym, tf);
    delete idx[k];
    ls.set(IDX_KEY, idx);
    delete mem[k];
    persistRemove(k);
    try { localStorage.removeItem(storeKey(k)); } catch (e) { }
  }
  function clear() {
    const idx = index();
    for (const k of Object.keys(idx)) { try { localStorage.removeItem(storeKey(k)); } catch (e) { } }
    ls.set(IDX_KEY, {});
    for (const k of Object.keys(mem)) delete mem[k];
    if (idb) chain = chain.then(() => idbOpen()).then(async (db) => { const all = await idbAll(db); for (const k of Object.keys(all)) await idbDel(db, k); }).catch(() => { });
  }
  function stats() {
    return Object.entries(index()).map(([key, v]) => Object.assign({ key }, v)).sort((a, b) => a.key.localeCompare(b.key));
  }

  function exportJSON() {
    const idx = index();
    const data = {};
    for (const k of Object.keys(idx)) data[k] = load(k.slice(0, k.lastIndexOf('|')), k.slice(k.lastIndexOf('|') + 1)) || [];
    return JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), index: idx, data });
  }

  function importFromText(text) {
    const j = JSON.parse(text);
    if (!j || typeof j !== 'object' || !j.data || !j.index) throw new Error('Fichier de jeu de données invalide');
    const idx = index();
    let n = 0;
    for (const k of Object.keys(j.data)) {
      const candles = j.data[k];
      if (!Array.isArray(candles) || candles.length < 2) continue;
      const merged = mergeCandles((k in mem) ? mem[k] : ls.get(storeKey(k), null), candles);
      mem[k] = merged;
      if (!persist(k) && !ls.set(storeKey(k), merged)) throw new Error('Stockage saturé à l\'import de ' + k);
      idx[k] = j.index && j.index[k] ? Object.assign({}, j.index[k], { count: merged.length })
        : { frozenAt: Date.now(), count: merged.length, first: merged[0].time, last: merged[merged.length - 1].time };
      n++;
    }
    ls.set(IDX_KEY, idx);
    return n;
  }

  W.SMC_DATASET = { keyOf, freeze, store, has, load, get, remove, clear, stats, exportJSON, importFromText };
  console.info('[SMC] jeu de données figé : ' + stats().length + ' série(s) en stock' + (idb ? ' (IndexedDB)' : ''));
})();
