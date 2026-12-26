/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · DIMENSIONNEMENT DE POSITION (budget)
   ---------------------------------------------------------------------------
   Inspiré de trader-budget (Jakeschincariol/day-trader-skill, MIT), porté
   en JavaScript local, sans dépendance.

   PROBLÈME : le calcul de taille du journal ne plafonnait rien — un stop
   très serré donnait une taille énorme, un stop très large une taille
   ridicule, et rien ne disait « ce trade dépasse tes limites ».

   SOLUTION (une seule source pour le formulaire du journal) :
     lots = plancher du plus petit de
       - perte max      : (capital × risque %) / (|entrée − SL| × taille de contrat)
       - plafond position : capital × maxPositionPct / (entrée × taille de contrat)
     puis arrondi au pas de lot (0,01), avec REFUS franc :
       - SL trop loin : même 0,01 lot perd plus que ta perte max autorisée
       - capital insuffisant (valeur de position > capital × maxPositionPct)
       - R/R sous le minimum demandé (optionnel, désactivé par défaut :
         le journal reste libre, l'avertissement suffit ailleurs)
     La perte réelle au SL est recalculée APRÈS arrondi (elle ne dépasse
     jamais la perte max — l'arrondi ne fait que réduire).

   DEVISES (smc-fx.js) : si quoteCurrency ≠ accountCurrency, la perte par lot
     et le notionnel sont convertis avec le taux SMC_FX AVANT tout calcul —
     la perte max est comparée dans la devise du compte. Si le taux n'est pas
     disponible (hors panier BCE, pas encore téléchargé), un avertissement
     explicite est émis et le calcul reste à taux 1 (pas de taux inventé).

   API : window.SMC_SIZING { size }
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_SIZING) return;

  function size(o) {
    const out = { ok: false, lots: 0, riskAmount: 0, riskPerLot: 0, rr: 0, lossAtSl: 0, valueAtEntry: 0, reasons: [], warns: [] };
    const balance = +o.balance, riskPct = +o.riskPct, entry = +o.entry, sl = +o.sl;
    const tp = (o.tp == null || o.tp === '') ? null : +o.tp;
    const cs = Number.isFinite(+o.contractSize) && +o.contractSize > 0 ? +o.contractSize : 1;
    /* Plafond de position opt-in (part du capital en VALEUR notionnelle).
       Désactivé par défaut : en forex à levier, 100 € de capital pilotent
       bien plus de 50 € de notionnel — le plafond brut du sans-levier
       refuserait tout trade légitime. Passe maxPositionPct pour l'activer. */
    const maxPosPct = (o.maxPositionPct == null || o.maxPositionPct === '')
      ? null : (Number.isFinite(+o.maxPositionPct) && +o.maxPositionPct > 0 ? +o.maxPositionPct : null);
    const step = Number.isFinite(+o.step) && +o.step > 0 ? +o.step : 0.01;
    const minRR = Number.isFinite(+o.minRR) ? +o.minRR : 0;

    /* Conversion devise cotée → devise du compte (SMC_FX, injectable pour tests). */
    let fxInfo = null;
    const acct = String(o.accountCurrency || '').trim().toUpperCase();
    const quote = String(o.quoteCurrency || '').trim().toUpperCase();
    if (acct && quote && acct !== quote) {
      const fxMod = o.fx || W.SMC_FX || null;
      const r = fxMod && typeof fxMod.rate === 'function' ? fxMod.rate(quote, acct)
        : { rate: 1, available: false, reason: 'SMC_FX absent', source: 'fallback' };
      fxInfo = { from: quote, to: acct, rate: r.rate, available: r.available, reason: r.reason || null };
      if (!r.available) out.warns.push('taux ' + quote + '→' + acct + ' indisponible (' + (r.reason || '?') + ') — calcul à taux 1, vérifie la devise de ton instrument');
    }

    if (!(balance > 0)) { out.reasons.push('capital invalide'); return out; }
    if (!(riskPct > 0 && riskPct <= 100)) { out.reasons.push('risque % invalide'); return out; }
    if (!Number.isFinite(entry) || entry <= 0) { out.reasons.push('entrée manquante'); return out; }
    if (!Number.isFinite(sl) || sl <= 0 || sl === entry) { out.reasons.push('SL manquant ou égal à l\'entrée'); return out; }

    const riskAmount = balance * riskPct / 100;
    out.riskAmount = +riskAmount.toFixed(2);
    const fx = fxInfo ? fxInfo.rate : 1;
    const riskPerLot = Math.abs(entry - sl) * cs * fx;
    out.riskPerLot = +riskPerLot.toFixed(6);
    if (!(riskPerLot > 0)) { out.reasons.push('SL invalide'); return out; }

    if (tp != null) {
      if (tp <= 0) { out.reasons.push('TP invalide'); return out; }
      out.rr = +(Math.abs(tp - entry) / Math.abs(entry - sl)).toFixed(3);
      if (minRR > 0 && out.rr < minRR) { out.reasons.push('R/R ' + out.rr.toFixed(2) + ' < minimum ' + minRR + ' — le prix a couru vers la cible ?'); return out; }
    }

    const rawLots = riskAmount / riskPerLot;
    let lots = rawLots;
    if (maxPosPct != null) {
      const posCapLots = (balance * maxPosPct / 100) / (entry * cs * fx);
      if (posCapLots < lots) { lots = posCapLots; out.warns.push('taille plafonnée par la limite de position (' + maxPosPct + ' % du capital)'); }
    }
    /* Math.round(×1e6) absorbe les erreurs flottantes du quotient
       (0.02/0.01 = 1.9999… en binaire). */
    lots = Math.floor(Math.round((lots / step) * 1e6) / 1e6) * step;
    if (!(lots >= step)) {
      out.reasons.push('SL trop loin : même ' + step + ' lot perdrait ' + (riskPerLot * step).toFixed(2) +
        ' € > ta perte max ' + riskAmount.toFixed(2) + ' € — rapproche le SL ou augmente le risque');
      return out;
    }
    out.lots = +lots.toFixed(4);
    out.lossAtSl = +(out.lots * riskPerLot).toFixed(2);
    out.valueAtEntry = +(out.lots * entry * cs * fx).toFixed(2);
    if (fxInfo) out.fx = fxInfo;
    if (out.lossAtSl > riskAmount * 1.001) out.warns.push('perte au SL ' + out.lossAtSl + ' € au-dessus de la cible ' + riskAmount.toFixed(2) + ' €');
    out.ok = true;
    return out;
  }

  W.SMC_SIZING = { size };
  console.info('[SMC] dimensionnement : perte max, plafond de position et refus francs (SMC_SIZING)');
})();
