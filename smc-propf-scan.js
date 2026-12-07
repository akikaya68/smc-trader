/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · SCANNEUR PROPFIRM EN ARRIÈRE-PLAN
   ---------------------------------------------------------------------------
   Identifie, parmi toutes les paires/indices, celles qui passent les règles
   PROPFIRM avec les PARAMÈTRES PAR DÉFAUT (objectif +10 %, perte journalière
   max 5 %, drawdown total max 10 %, 3 jours minimum).

   Le moteur tourne en tâche de fond (sans bloquer l'interface) :
     1. récupère la liste des symboles (SYMBOLS du site)
     2. pour chacun, charge H4+H1 et rejoue simulateMTF (mode edge)
     3. évalue contre les règles prop firm (evaluatePropFirm)
     4. classe les instruments : PASS d'abord (par marge de drawdown), puis FAIL

   Réutilise exactement les mêmes fonctions que le backtest manuel :
   simulateMTF, evaluatePropFirm, loadSeries, getCandles.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.__SMC_PROPF_SCANNER__) return;
  window.__SMC_PROPF_SCANNER__ = true;

  const $ = (id) => document.getElementById(id);

  window.PROPF_SCANNER = {
    running: false,
    results: [],
    progress: { done: 0, total: 0, current: '' },
    startedAt: null,
    finishedAt: null,
  };

  /* règles par défaut = celles du panneau backtest, sinon défauts stricts */
  function defaultRules() {
    return {
      profitTarget: +($('pf-target') ? $('pf-target').value : 10) || 10,
      maxDailyLoss: +($('pf-daily') ? $('pf-daily').value : 5) || 5,
      maxTotalDrawdown: +($('pf-dd') ? $('pf-dd').value : 10) || 10,
      minTradingDays: +($('pf-days') ? $('pf-days').value : 3) || 3,
      maxLosingStreak: +($('pf-streak') ? $('pf-streak').value : 0) || 0,
    };
  }

  async function run(symbols, opts) {
    const S = window.PROPF_SCANNER;
    if (S.running) return { aborted: true, reason: 'déjà en cours' };
    S.running = true;
    S.results = [];
    S.startedAt = Date.now();
    S.finishedAt = null;
    S.progress = { done: 0, total: symbols.length, current: '' };

    const rules = defaultRules();
    const bal = +($('bt-bal') ? $('bt-bal').value : 1000) || 1000;
    const risk = +($('bt-risk') ? $('bt-risk').value : 1) || 1;
    const mode = 'h4h1';
    const n = 1000;   // profondeur raisonnable en fond (~1 an H1)

    for (let i = 0; i < symbols.length; i++) {
      const sym = symbols[i];
      S.progress.done = i;
      S.progress.current = sym;
      try {
        const series = await loadSeries(sym, ['H4', 'H1'], n);
        const perMode = {};
        for (const em of window.__SMC_ENTRY_MODES__ || ['edge', 'mid', 'ote']) {
          const r = simulateMTF(series, mode, em, { minConf: 55, minRR: 2, bal, riskPct: risk });
          perMode[em] = r;
        }
        // verdict prop firm sur le meilleur mode (edge par défaut)
        const best = (perMode.edge && perMode.edge.trades.length)
          ? perMode.edge : (perMode.ote || perMode.mid);
        const ev = window.evaluatePropFirm
          ? window.evaluatePropFirm(best.trades, bal, risk, rules)
          : { status: 'NO_DATA' };
        S.results.push({
          symbol: sym,
          status: ev.status,
          risks: ev.risks || [],
          profitPct: ev.profitPct,
          days: ev.days,
          worstDaily: ev.worstDaily,
          worstTotalDD: ev.worstTotalDD,
          headroomDaily: ev.headroomDaily,
          headroomTotal: ev.headroomTotal,
          tradesTotal: best.trades.length,
        });
      } catch (e) {
        S.results.push({ symbol: sym, status: 'ERROR', risks: [String(e.message).slice(0, 60)] });
      }
      S.progress.done = i + 1;
      await sleep(50);   // laisse respirer l'UI
    }

    // classement : PASS d'abord (par marge de DD décroissante), puis FAIL, puis ERROR
    S.results.sort((a, b) => {
      const rank = (x) => (x.status === 'PASS' ? 0 : (x.status === 'FAIL' ? 1 : 2));
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      if (a.status === 'PASS' && b.status === 'PASS') {
        return (b.headroomTotal || 0) - (a.headroomTotal || 0);
      }
      return (a.symbol < b.symbol ? -1 : 1);
    });

    S.finishedAt = Date.now();
    S.running = false;
    return { aborted: false, results: S.results, rules, mode };
  }

  window.PROPF_SCANNER.run = run;
  window.PROPF_SCANNER.defaultRules = defaultRules;

  console.info('[SMC] scanner prop firm en arrière-plan chargé');
})();
