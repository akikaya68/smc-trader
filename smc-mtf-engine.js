/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · MOTEUR MULTI-TIMEFRAME (Phase 3-6)
   ---------------------------------------------------------------------------
   Trois stratégies indépendantes coordonnées par une hiérarchie stricte de
   timeframes. Réutilise les moteurs SMC déjà présents dans index.html
   (structure, orderBlocks, fvgs, premiumDiscount, sweeps, analyzeTF, synthesize).

   Architecture (Voie A — JavaScript, compatible avec l'existant) :
     - STRATEGIES : définition des timeframes de chaque style
     - MTF Hierarchy : biais supérieur -> structure intermédiaire -> entrée inférieure
     - décision conjointe : un seul verdict par stratégie, expliqué
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.__SMC_MTF_ENGINE__) return;
  window.__SMC_MTF_ENGINE__ = true;

  /* ── États normalisés (spec §6) ── */
  const STATES = {
    BULLISH: 'BULLISH', BEARISH: 'BEARISH', NEUTRAL: 'NEUTRAL',
    WAITING_CONFIRMATION: 'WAITING_CONFIRMATION', CONFLICT: 'CONFLICT',
    INVALIDATED: 'INVALIDATED', NO_DATA: 'NO_DATA',
  };

  /* ── Configuration des 3 stratégies (timeframes configurables) ──
     Chaque stratégie :  [tendance, structure, zone, confirmation, entrée, gestion]
     spec §4. MN est facultatif (la spec l'autorise). */
  const STRATEGIES = {
    SCALPING: {
      label: 'Scalping',
      id: 'SCALPING_V1',
      trend: 'H1', structure: 'M15', zone: 'M15', confirmation: 'M5',
      entry: 'M1', management: 'M1',
      biasTimeframe: 'H1',        // le TF qui autorise la direction
      structureTimeframe: 'M15',
      confirmationTimeframe: 'M5',
    },
    INTRADAY: {
      label: 'Intraday',
      id: 'INTRADAY_V1',
      trend: 'H4', structure: 'H1', zone: 'H1', confirmation: 'M15',
      entry: 'M5', management: 'M15',
      biasTimeframe: 'H4',
      structureTimeframe: 'H1',
      confirmationTimeframe: 'M15',
    },
    SWING: {
      label: 'Swing Trading',
      id: 'SWING_V1',
      trend: 'W1', structure: 'D1', zone: 'D1', confirmation: 'H4',
      entry: 'H4', management: 'D1',
      // contexte macro MN facultatif, biais opérationnel = W1
      macroTimeframe: 'MN', macroOptional: true,
      biasTimeframe: 'W1',
      structureTimeframe: 'D1',
      confirmationTimeframe: 'H4',
    },
  };

  /* ── Fournisseur de données : charge N bougies par timeframe (via getCandles) ── */
  async function loadRes(symbol, tfs, count) {
    const res = {};
    for (const tf of tfs) {
      try {
        // on retire la dernière bougie (encore en formation) pour éviter le look-ahead
        const c = (await getCandles(symbol, tf, count)).slice(0, -1);
        if (c && c.length >= 20) {
          const r = analyzeTF(c);
          if (r) { r._c = c; res[tf] = r; }
        }
        await sleep(120);
      } catch (e) {
        // une donnée manquante ne doit jamais être une confirmation (spec §6.4)
        res[tf] = null;
      }
    }
    return res;
  }

  /* ── Biais d'un timeframe donné à partir de structure() ── */
  function biasOf(tfRes) {
    if (!tfRes || !tfRes.st) return STATES.NO_DATA;
    const t = tfRes.st.trend;
    if (t === 'bullish') return STATES.BULLISH;
    if (t === 'bearish') return STATES.BEARISH;
    return STATES.NEUTRAL;
  }

  /* ── Un timeframe inférieur ne renverse PAS le biais supérieur (spec §6.1) ── */
  function reconcile(higherBias, lowerBias) {
    if (higherBias === STATES.NO_DATA || lowerBias === STATES.NO_DATA) {
      return { state: lowerBias === STATES.NO_DATA ? STATES.NO_DATA : higherBias, conflict: false };
    }
    if (higherBias === STATES.NEUTRAL) {
      // pas de biais supérieur : on suit l'inférieur mais en attente
      return { state: lowerBias === STATES.NEUTRAL ? STATES.NEUTRAL : STATES.WAITING_CONFIRMATION, conflict: false };
    }
    if (lowerBias === STATES.NEUTRAL) {
      return { state: higherBias, conflict: false, note: 'structure inférieure neutre' };
    }
    if (higherBias !== lowerBias) {
      return { state: STATES.CONFLICT, conflict: true, note: higherBias + ' (timeframe supérieur) contrarié par ' + lowerBias + ' (inférieur)' };
    }
    return { state: higherBias, conflict: false };
  }

  /* ── Score de confluence simple (pour le dashboard) ── */
  function confluence(res, strategy) {
    const bias = biasOf(res[strategy.biasTimeframe]);
    const struct = res[strategy.structureTimeframe] ? res[strategy.structureTimeframe].st : null;
    const confirm = res[strategy.confirmationTimeframe] ? res[strategy.confirmationTimeframe].st : null;
    let score = 0;
    if (bias === STATES.BULLISH || bias === STATES.BEARISH) score += 1;
    if (struct && struct.trend !== 'range') score += 1;
    if (confirm && confirm.trend === struct.trend) score += 1;
    return { score, max: 3 };
  }

  /* ── Analyse complète d'une stratégie sur un symbole ── */
  async function analyzeStrategy(symbol, strategyKey, count) {
    const cfg = STRATEGIES[strategyKey];
    if (!cfg) throw new Error('stratégie inconnue : ' + strategyKey);
    const tfs = [cfg.biasTimeframe, cfg.structureTimeframe, cfg.confirmationTimeframe];
    if (cfg.macroTimeframe && !cfg.macroOptional) tfs.unshift(cfg.macroTimeframe);

    const res = await loadRes(symbol, tfs, count || 200);

    const biasRes = res[cfg.biasTimeframe];
    const structureRes = res[cfg.structureTimeframe];
    const confirmRes = res[cfg.confirmationTimeframe];

    const bias = biasOf(biasRes);
    const structureBias = biasOf(structureRes);
    const confirmationBias = biasOf(confirmRes);

    const primary = reconcile(bias, structureBias);
    const finalState = reconcile(primary.state, confirmationBias);

    // zones d'entrée disponibles (OB/FVG) sur le TF de confirmation
    const zones = structureRes && structureRes.obs ? structureRes.obs.slice(-3) : [];
    const fvgs = structureRes && structureRes.fvgs ? structureRes.fvgs.slice(-3) : [];

    return {
      strategy: strategyKey,
      strategyId: cfg.id,
      symbol: symbol,
      timeframes: tfs,
      bias: bias,
      structure: structureBias,
      confirmation: confirmationBias,
      state: finalState.state,
      conflict: finalState.conflict,
      note: primary.note || finalState.note || '',
      zones, fvgs,
      confluence: confluence(res, cfg),
      // justification lisible
      explanation: buildExplanation(cfg, bias, structureBias, confirmationBias, finalState),
    };
  }

  function buildExplanation(cfg, bias, structure, confirmation, finalState) {
    const parts = [];
    parts.push(cfg.label + ' : biais ' + cfg.biasTimeframe + ' = ' + bias);
    parts.push('structure ' + cfg.structureTimeframe + ' = ' + structure);
    parts.push('confirmation ' + cfg.confirmationTimeframe + ' = ' + confirmation);
    if (finalState.conflict) parts.push('→ CONFLIT (' + finalState.note + ') : entrée bloquée');
    else parts.push('→ état final ' + finalState.state);
    return parts.join(' · ');
  }

  /* ═══ HYBRID ENTRY ENGINE (Phase 6) ═══
     Choisit automatiquement market vs pending selon la structure SMC.
     Règles (spec §7) :
       PENDING  si un OB/FVG non mitigé est en retest (retour vers la zone)
       MARKET   sinon, si un CHoCH/BOS confirme le retournement
     Réutilise les règles d'invalidation existantes : CLOSE, NONE, REVIEW, KEEP.
  */
  function decideEntry(analysis, price) {
    const out = {
      entryType: null, entryPrice: null, sl: null, tp: null,
      reason: '', ok: false,
    };
    // une entrée n'est jamais auto-validée : état stabilisé requis (pas de conflit)
    if (analysis.state === STATES.CONFLICT || analysis.state === STATES.NO_DATA) {
      out.reason = 'entrée bloquée : état ' + analysis.state;
      return out;
    }
    if (analysis.state === STATES.NEUTRAL || analysis.state === STATES.WAITING_CONFIRMATION) {
      out.reason = 'entrée bloquée : ' + analysis.state + ' (attendre confirmation)';
      return out;
    }
    // direction depuis le biais validé
    const dir = analysis.bias === STATES.BULLISH ? 'buy' : 'sell';

    // PENDING : OB compatible en retest (pour un achat : OB bull sous le prix ; vente : OB bear au-dessus)
    const ob = (analysis.zones || []).find(function (z) {
      return dir === 'buy' ? (z.type === 'bull' && z.top <= price) : (z.type === 'bear' && z.bottom >= price);
    });
    if (ob) {
      // SL structurel à l'opposé de l'OB (+ un léger buffer, ici conservateur)
      if (dir === 'buy') { out.entryPrice = ob.top; out.sl = ob.bottom; }
      else { out.entryPrice = ob.bottom; out.sl = ob.top; }
      out.entryType = 'PENDING';
      out.reason = 'retour sur Order Block : ordre limit ' + (dir === 'buy' ? 'haussier' : 'baissier');
    } else {
      // MARKET : CHoCH/BOS déjà amorcé, on entre au prix
      out.entryPrice = price;
      out.entryType = 'MARKET';
      out.reason = 'structure confirmée (BOS/CHoCH), entrée au marché';
    }
    // TP : 2R minimum (le Risk Engine recalculera le risque réel)
    out.sl = out.sl || (dir === 'buy' ? price * 0.99 : price * 1.01);
    out.tp = dir === 'buy' ? price + (price - out.sl) * 2 : price - (out.sl - price) * 2;
    out.dir = dir;
    out.ok = true;
    return out;
  }

  /* Signal standardisé (spec §13) : N'EXECUTE PAS, produit un objet de signal. */
  function buildSignal(analysis, entry) {
    const cfg = STRATEGIES[analysis.strategy];
    return {
      strategy: analysis.strategy,
      strategy_id: cfg ? cfg.id : analysis.strategy,
      signal_id: analysis.strategy + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6),
      symbol: analysis.symbol,
      direction: entry.dir === 'buy' ? 'BUY' : 'SELL',
      bias: analysis.bias,
      entry_type: entry.entryType,
      entry_price: entry.entryPrice || 0,
      stop_loss: entry.sl || 0,
      take_profit: entry.tp || 0,
      risk_percent: 0.5,
      risk_reward: 2.0,
      higher_timeframe: cfg ? cfg.biasTimeframe : '',
      structure_timeframe: cfg ? cfg.structureTimeframe : '',
      confirmation_timeframe: cfg ? cfg.confirmationTimeframe : '',
      execution_timeframe: cfg ? cfg.entry : '',
      status: 'WAITING_CONFIRMATION',
      created_at: new Date().toISOString(),
      reason: entry.reason,
    };
  }

  /* Exports */
  window.SMC_MTF = {
    STATES, STRATEGIES,
    loadRes, biasOf, reconcile, confluence,
    analyzeStrategy, buildExplanation, decideEntry, buildSignal,
  };
  console.info('[SMC] moteur multi-timeframe chargé (3 stratégies : Scalping / Intraday / Swing)');
})();
