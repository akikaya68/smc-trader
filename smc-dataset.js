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
      const candles = (Array.isArray(raw) ? raw : [])
        .filter((b) => b && Number.isFinite(+b.time) && Number.isFinite(+b.close))
        .slice(0, -1);
      if (candles.length < 100) { out.push({ sym, ok: false, why: 'seulement ' + candles.length + ' bougies fermées' }); continue; }
      if (!ls.set(storeKey(keyOf(sym, tf)), candles)) { out.push({ sym, ok: false, why: 'stockage local saturé' }); continue; }
      idx[keyOf(sym, tf)] = { frozenAt: Date.now(), count: candles.length, first: candles[0].time, last: candles[candles.length - 1].time };
      out.push({ sym, ok: true, count: candles.length });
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
