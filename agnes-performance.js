/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · AGNES AI — PERFORMANCE ANALYST (cahier des charges §5.6,
   phase 5)
   ---------------------------------------------------------------------------
   Les statistiques transmises à Agnes sont calculées ICI, à partir du journal
   réel des trades (`smc_trades`). Agnes ne recalcule rien et n'invente
   rien (§5.6). Toute donnée incomplète est SIGNALÉE, pas devinée :
   - trades clôturés sans P&L chiffré → exclus et comptés ;
   - timeframe non enregistré par le journal → dimension signalée manquante ;
   - aucun trade clôturé → analyse refusée plutôt que fabricquée.

   API : window.AGNES_PERF { computePerformance, analyze }
     computePerformance(trades) -> cœur pur, testable hors navigateur
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.AGNES_PERF) return;

  const r2 = (v) => Math.round(v * 100) / 100;

  /* Cœur pur : statistiques du journal, uniquement à partir des champs réels. */
  function computePerformance(trades) {
    const all = Array.isArray(trades) ? trades : [];
    const notes = [];
    const open = all.filter((t) => t && t.status !== 'closed');
    const closedAll = all.filter((t) => t && t.status === 'closed');
    const closed = closedAll.filter((t) => t.pnl && Number.isFinite(+t.pnl.dollars));
    const incomplete = closedAll.length - closed.length;
    if (incomplete > 0) notes.push(incomplete + ' trade(s) clôturé(s) exclu(s) : P&L absent ou invalide');
    if (open.length > 0) notes.push(open.length + ' position(s) non clôturée(s) non comptée(s)');
    const hasStyle = closed.some((t) => t.style || (t.styles && t.styles.length));
    const hasTf = closed.some((t) => t.tf || t.timeframe);
    if (!hasStyle) notes.push('style de cascade non enregistré pour ce journal : la dimension style ne peut pas être analysée');
    if (!hasTf) notes.push('timeframe non enregistré pour ce journal : cette dimension ne peut pas être analysée');

    const ordered = closed.slice().sort((a, b) => (+a.closedAt || +a.openedAt || 0) - (+b.closedAt || +b.openedAt || 0));
    const wins = ordered.filter((t) => +t.pnl.dollars > 0);
    const gp = wins.reduce((s, t) => s + t.pnl.dollars, 0);
    const gl = -ordered.filter((t) => +t.pnl.dollars <= 0).reduce((s, t) => s + t.pnl.dollars, 0);
    let eq = 0, peak = 0, maxDD = 0;
    for (const t of ordered) { eq += t.pnl.dollars; peak = Math.max(peak, eq); maxDD = Math.max(maxDD, peak - eq); }
    const n = ordered.length;

    function groupBy(keyFn) {
      const m = {};
      for (const t of ordered) {
        const k = keyFn(t) || 'inconnu';
        if (!m[k]) m[k] = { n: 0, win: 0, net: 0 };
        m[k].n++;
        if (+t.pnl.dollars > 0) m[k].win++;
        m[k].net = r2(m[k].net + t.pnl.dollars);
      }
      for (const k of Object.keys(m)) m[k].winRate = m[k].n ? r2(m[k].win / m[k].n) : 0;
      return m;
    }

    return {
      n,
      wins: wins.length,
      winRate: n ? r2(wins.length / n) : 0,
      grossProfit: r2(gp),
      grossLoss: r2(gl),
      profitFactor: gl > 0 ? r2(gp / gl) : (gp > 0 ? null : 0),
      expectancy: n ? r2((gp - gl) / n) : 0,
      net: r2(gp - gl),
      maxDrawdown: r2(maxDD),
      avgWin: wins.length ? r2(gp / wins.length) : 0,
      avgLoss: n - wins.length ? r2(gl / (n - wins.length)) : 0,
      byInstrument: groupBy((t) => String(t.instrument || '')),
      byDirection: groupBy((t) => String(t.direction || '')),
      byStyle: hasStyle ? groupBy((t) => String(t.style || (t.styles && t.styles.join(' + ')) || '')) : null,
      byTimeframe: hasTf ? groupBy((t) => String(t.tf || t.timeframe || '')) : null,
      bySession: groupBy((t) => String(t.session || '')),
      byHourUtc: groupBy((t) => (Number.isFinite(+t.hourUtc) ? String(+t.hourUtc) : null)),
      byMonth: groupBy((t) => { const d = +t.closedAt || +t.openedAt; return d ? new Date(d).toISOString().slice(0, 7) : null; }),
      openCount: open.length,
      incompleteCount: incomplete,
      first: n && ordered[0].closedAt ? new Date(+ordered[0].closedAt).toISOString().slice(0, 10) : null,
      last: n && ordered[n - 1].closedAt ? new Date(+ordered[n - 1].closedAt).toISOString().slice(0, 10) : null,
      notes,
    };
  }

  function readJournal() {
    try { return JSON.parse(localStorage.getItem('smc_trades')) || []; } catch (e) { return []; }
  }

  /* Analyse réelle (§5.6) : chiffres de la plateforme, verdict Agnes. */
  async function analyze() {
    const P = W.AGNES_PROMPTS, E = W.AGNES_ENGINE;
    if (!P || !E) return { ok: false, why: 'module Agnes manquant' };
    const perf = computePerformance(readJournal());
    if (!perf.n) return { ok: false, why: 'aucun trade clôturé avec P&L dans le journal : rien à analyser (aucune statistique inventée)' };
    const rec = await E.request('performance', {
      system: P.SYSTEM_PERF,
      user: P.buildPerformanceUser(perf),
      payload: perf,
      instrument: 'PORTFOLIO',
    });
    return { ok: rec && rec.status === 'ok', record: rec, perf };
  }

  W.AGNES_PERF = { computePerformance, analyze, readJournal };
  console.info('[AGNES] Performance Analyst prêt (statistiques calculées par la plateforme, jamais inventées)');
})();
