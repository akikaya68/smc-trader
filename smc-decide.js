/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · MOTEUR DE DÉCISION UNIQUE (Analyse = Scan = Backtest)
   ---------------------------------------------------------------------------
   PROBLÈME CORRIGÉ : les trois onglets appliquaient des règles différentes.
   Constat mesuré dans le code :
     • Analyse  : analyzeTF → synthesize → levels → qualityCheck + R/R min
                  mais AUCUN filtre de confiance
     • Scan     : mêmes fonctions SAUF qualityCheck, mais + confiance + plancher broker
     • Backtest : mêmes fonctions + qualityCheck + confiance, mais sans plancher broker
   → un même setup pouvait être accepté par l'un, refusé par l'autre.

   SOLUTION : une seule fonction decide() utilisée par les trois. Elle applique,
   dans l'ordre, les mêmes règles et renvoie le motif de refus. Toute évolution
   future se fait ici et se propage partout.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.SMC_DECIDE) return;

  const $ = (id) => document.getElementById(id);
  const loadJSON = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };

  const TF_OF = {
    h4h1: ['H4', 'H1'],
    h1m15: ['H1', 'M15'],
    h1m15m5: ['H1', 'M15', 'M5'],
    h4h1m5: ['H4', 'H1', 'M5'],
  };

  /* Réglages partagés : une seule source pour les trois onglets */
  function settings(overrides) {
    const risk = loadJSON('smc_risk', { risk: 1, dailyMaxPct: 2 });
    const q = loadJSON('smc_quality', { maxRR: 5.1, minStop: 0.1, maxStop: 3 });
    return Object.assign({
      mtf: 'h1m15',
      minRR: 2,
      minConf: 55,          // 0 = pas de filtre (Analyse historique n'en avait pas)
      riskPct: risk.risk > 0 && risk.risk <= 10 ? +risk.risk : 1,
      quality: q,
      entryMode: 'edge',    // bord de zone (meilleur R/R mesuré)
      stopFloor: 0,         // distance minimale broker (0 = non vérifié)
    }, overrides || {});
  }

  /* DÉCISION UNIQUE.
     analyse(res, syn, price, cfg) :
       res : { H4: analyzeTF(...), H1: ... }  (résultats par timeframe)
       syn : synthesize(res, cfg.mtf)
       price : dernier cours
     Retourne { ok, reason, levels, rr }.
  */
  function decide(res, syn, price, cfg) {
    const out = { ok: false, reason: '', levels: null, rr: 0 };
    if (!syn || !res || !Object.keys(res).length) { out.reason = 'données insuffisantes'; return out; }
    if (syn.signal === 'ATTENDRE') { out.reason = 'ATTENDRE'; return out; }

    // 1) niveaux (smc-levels.js : retest OB/FVG, SL structure + 0.5 ATR, TP liquidité)
    const lv = (typeof levels === 'function') ? levels(res, syn, price) : null;
    if (!lv || !isFinite(lv.en) || !isFinite(lv.sl) || !isFinite(lv.tp)) { out.reason = 'niveaux invalides'; return out; }
    out.levels = lv;
    out.rr = lv.rrNum || 0;

    // 1bis) cohérence de zone : un OB en zone opposée (achat en premium /
    // vente en discount) invalide le scénario SMC.
    if (lv.inval) { out.reason = 'Order Block en zone opposée (' + lv.inval + ')'; return out; }

    // 2) cohérence de sens (achat : SL < entrée < TP ; vente : inverse)
    const buy = syn.signal === 'ACHAT';
    if (buy && !(lv.sl < lv.en && lv.en < lv.tp)) { out.reason = 'niveaux incohérents (achat)'; return out; }
    if (!buy && !(lv.tp < lv.en && lv.en < lv.sl)) { out.reason = 'niveaux incohérents (vente)'; return out; }

    // 3) confiance
    // confiance minimum INCLUSE : 60 % accepte 60 %, refuse 59 %
    if (cfg.minConf && syn.conf < cfg.minConf) { out.reason = 'confiance ' + syn.conf + '% < ' + cfg.minConf + '%'; return out; }

    // 4) R/R minimum
    if (!(out.rr >= cfg.minRR)) { out.reason = 'R/R ' + out.rr.toFixed(2) + ' < ' + cfg.minRR; return out; }

    // 5) filtre qualité (mêmes seuils partout : stop trop serré / trop large / R/R aberrant)
    if (typeof qualityCheck === 'function') {
      const why = qualityCheck(lv.en, lv.sl, lv.tp, out.rr, cfg.minRR);
      if (why) { out.reason = why; return out; }
    }

    // 6) plancher du broker (distance minimale de stop)
    const dist = Math.abs(lv.en - lv.sl);
    if (cfg.stopFloor && dist < cfg.stopFloor) {
      out.reason = 'SL trop serré (' + dist.toPrecision(4) + ' < plancher ' + cfg.stopFloor.toPrecision(4) + ')';
      return out;
    }

    out.ok = true;
    out.reason = 'validé';
    return out;
  }

  /* Décision « gros lot » : analyse une liste de timeframes pour un symbole */
  function decideSymbol(res, price, cfg) {
    const syn = (typeof synthesize === 'function') ? synthesize(res, cfg.mtf) : null;
    return decide(res, syn, price, cfg);
  }

  /* Lit les réglages depuis l'interface de l'onglet Analyse (source commune) */
  function cfgFromAnalysis() {
    const mtf = ($('mtf') || {}).value || 'h1m15';
    const rr = +(($('an-rr') || {}).value) || 2;
    return settings({ mtf, minRR: rr, minConf: +(($('an-conf') || {}).value) || 0 });
  }

  window.SMC_DECIDE = { decide, decideSymbol, settings, cfgFromAnalysis, TF_OF };
  console.info('[SMC] moteur de décision unique actif — Analyse, Scan et Backtest partagent les mêmes règles');
})();
