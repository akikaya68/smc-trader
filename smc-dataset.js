/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · JEU DE DONNÉES FIGÉ (point 1 de l'audit)
   ---------------------------------------------------------------------------
   Un backtest qui retélécharge les bougies à chaque exécution ne permet pas
   de comparer deux versions du moteur, ni de détecter un sur-ajustement.
   Ce module fige l'historique une fois pour toutes (bougie ouverte exclue),
   dans le stockage local, avec export/import de fichier pour conserver un
   jeu de données versionné et rejouable.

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
      const prev = ls.get(storeKey(k), null);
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
      if (!ls.set(storeKey(k), merged)) { out.push({ sym, ok: false, why: 'stockage local saturé' }); continue; }
      idx[k] = { frozenAt: Date.now(), count: merged.length, first: merged[0].time, last: merged[merged.length - 1].time };
      out.push({ sym, ok: true, count: merged.length, added, resumed });
      if (gap) await new Promise((r) => setTimeout(r, gap));
    }
    ls.set(IDX_KEY, idx);
    return out;
  }

  function has(sym, tf) { return !!index()[keyOf(sym, tf)]; }
  function load(sym, tf) {
    const k = keyOf(sym, tf);
    if (!index()[k]) return null;
    return ls.get(storeKey(k), null);
  }
  function get(sym, tf, count) {
    const c = load(sym, tf);
    if (!c) return null;
    return count ? c.slice(-Math.max(1, +count)) : c.slice();
  }
  function remove(sym, tf) {
    const idx = index();
    delete idx[keyOf(sym, tf)];
    ls.set(IDX_KEY, idx);
    try { localStorage.removeItem(storeKey(keyOf(sym, tf))); } catch (e) { }
  }
  function clear() {
    const idx = index();
    for (const k of Object.keys(idx)) { try { localStorage.removeItem(storeKey(k)); } catch (e) { } }
    ls.set(IDX_KEY, {});
  }
  function stats() {
    return Object.entries(index()).map(([key, v]) => Object.assign({ key }, v)).sort((a, b) => a.key.localeCompare(b.key));
  }

  function exportJSON() {
    const idx = index();
    const data = {};
    for (const k of Object.keys(idx)) data[k] = ls.get(storeKey(k), []);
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
      if (!ls.set(storeKey(k), candles)) throw new Error('Stockage local saturé à l\'import de ' + k);
      idx[k] = j.index && j.index[k] ? j.index[k]
        : { frozenAt: Date.now(), count: candles.length, first: candles[0].time, last: candles[candles.length - 1].time };
      n++;
    }
    ls.set(IDX_KEY, idx);
    return n;
  }

  W.SMC_DATASET = { keyOf, freeze, has, load, get, remove, clear, stats, exportJSON, importFromText };
  console.info('[SMC] jeu de données figé : ' + stats().length + ' série(s) en stock');
})();
