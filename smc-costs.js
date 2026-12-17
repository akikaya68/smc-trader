/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · MODÈLE DE COÛTS D'EXÉCUTION (point 3 de l'audit)
   ---------------------------------------------------------------------------
   Rend la rentabilité mesurable : un R/R « 1:2 » qui devient 1:1,6 après
   spread, slippage et commissions change tout le seuil de winrate nécessaire.

   Modèle (volontairement conservateur) :
   - Entrée (ordre au marché) : défavorable de (spread + slippage), en % du prix.
   - Sortie TP ou SL : défavorable de (slippage + spread/2).
   - Commission : forfait soustrait du R de chaque trade (en unités de R).

   Réglages : carte « Coûts d'exécution » de l'onglet Backtest.
   Utilisé par le walk-forward (smc-walkforward.js) et par simulateMTF
   (smc-backtest-mtf.js) quand opts.costs est fourni. Sans costs, le
   comportement existant est strictement inchangé.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_COSTS) return;

  const DEFAULTS = { spreadPct: 0.02, slippagePct: 0.01, commissionR: 0.05 };

  function loadCfg() {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('smc_costs') : null;
      const v = raw == null ? null : JSON.parse(raw);
      return v && typeof v === 'object' ? Object.assign({}, DEFAULTS, v) : Object.assign({}, DEFAULTS);
    } catch (e) { return Object.assign({}, DEFAULTS); }
  }

  function saveCfg(c) {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem('smc_costs', JSON.stringify(Object.assign({}, loadCfg(), c || {})));
    } catch (e) { /* stockage indisponible */ }
  }

  /* Ajustement d'un prix d'exécution. dir : +1 achat (paie au-dessus), -1 vente. */
  function adjustEntry(price, dir, cost) {
    if (!cost || !Number.isFinite(price)) return price;
    const away = (+cost.spreadPct || 0) + (+cost.slippagePct || 0);
    return price + dir * price * away / 100;
  }

  function adjustExit(price, dir, cost) {
    if (!cost || !Number.isFinite(price)) return price;
    const away = (+cost.slippagePct || 0) + (+cost.spreadPct || 0) / 2;
    return price - dir * price * away / 100;
  }

  /* R net d'un trade simulé, coûts inclus.
     t : { entry, exit, sl, direction|dir ('buy'|'sell'|1|-1), R } */
  function applyToTrade(t, cost) {
    if (!cost || !t) return { R: t ? t.R : NaN, entry: t ? t.entry : NaN, exit: t ? t.exit : NaN };
    const d = t.direction != null ? t.direction : t.dir;
    const dir = (d === 'buy' || d === 1) ? 1 : -1;
    const entryF = adjustEntry(t.entry, dir, cost);
    const exitF = adjustExit(t.exit, dir, cost);
    const slF = adjustExit(t.sl, dir, cost);
    const riskDist = Math.abs(entryF - slF);
    if (!(riskDist > 0)) return { R: t.R - (+cost.commissionR || 0), entry: entryF, exit: exitF };
    const sign = (exitF - entryF) * dir >= 0 ? 1 : -1;
    const rawR = Math.abs(exitF - entryF) / riskDist * sign;
    return { R: rawR - (+cost.commissionR || 0), entry: entryF, exit: exitF };
  }

  function costLabel(cost) {
    const c = cost || loadCfg();
    return 'spread ' + (+c.spreadPct || 0).toFixed(3) + ' % · slippage ' + (+c.slippagePct || 0).toFixed(3)
      + ' % · commission ' + (+c.commissionR || 0).toFixed(2) + ' R';
  }

  W.SMC_COSTS = { DEFAULTS, loadCfg, saveCfg, adjustEntry, adjustExit, applyToTrade, costLabel };
  console.info('[SMC] modèle de coûts chargé : ' + costLabel());
})();
