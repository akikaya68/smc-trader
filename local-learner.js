/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · IA LOCALE — apprentissage des erreurs et propositions
   ---------------------------------------------------------------------------
   Objectif : apprendre des erreurs réelles enregistrées dans le journal
   (smc_trades) — signaux perdants, SL touchés, TP ratés, sources qui
   sous-performent — et PROPOSER des solutions concrètes.

   IA LOCALE = sans réseau, sans clé API, sans modèle externe :
   - statistiques déterministes calculées ICI, à partir du journal réel ;
   - aucune donnée ne quitte le navigateur ;
   - aucune règle du moteur n'est modifiée automatiquement : chaque proposition
     porte la mention « à valider en backtest/walk-forward » et reste un conseil.

   RÈGLES D'HONNÊTETÉ :
   - sous MIN_TOTAL trades clôturés (20) : aucun rapport, seulement
     « données insuffisantes » ;
   - une dimension avec moins de MIN_SAMPLE trades (30) est marquée
     « échantillon insuffisant » — aucune conclusion, aucune proposition dessus ;
   - le journal ne mesure pas le MAE/MFE : impossible d'affirmer qu'un SL était
     « trop serré » au-delà du résultat — le module ne le fait pas ;
   - les BE sont exclus des winrates (même convention que les Stats) ;
   - un écart constaté n'est pas une causalité : les propositions décrivent une
     TENDANCE mesurée, jamais une vérité.

   API : window.LOCAL_LEARNER { MIN_SAMPLE, MIN_TOTAL, analyze, render,
        setStatus, findings, resetFindings }
   Dépend : localStorage (smc_trades, smc_local_findings).
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.LOCAL_LEARNER) return;

  const MIN_SAMPLE = 30;
  const MIN_TOTAL = 20;
  const FINDINGS_KEY = 'smc_local_findings';

  const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } };
  const r2 = (v) => Math.round(v * 100) / 100;
  const num = (x) => (x === null || x === undefined || x === '' ? NaN : +x);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function rOf(t) {
    if (Number.isFinite(num(t.R))) return num(t.R);
    const exit = num(t.exitPrice), entry = num(t.entry);
    const risk = Math.abs(entry - num(t.sl));
    if (!Number.isFinite(exit) || !(risk > 0)) return NaN;
    return r2(((exit - entry) * (t.direction === 'buy' ? 1 : -1)) / risk);
  }

  function group(items, keyFn) {
    const m = {};
    for (const x of items) {
      const k = keyFn(x);
      if (k == null || k === '') continue;
      (m[k] = m[k] || []).push(x.R);
    }
    const out = {};
    for (const k of Object.keys(m)) {
      const rs = m[k];
      const base = { n: rs.length, wins: rs.filter((r) => r > 0).length,
                     sumR: r2(rs.reduce((s, r) => s + r, 0)) };
      base.avgR = rs.length ? r2(base.sumR / rs.length) : 0;
      base.wr = base.n ? Math.round(base.wins / base.n * 100) : 0;
      if (rs.length < MIN_SAMPLE) base.insufficient = true;
      out[k] = base;
    }
    return out;
  }

  const confBucket = (c) => (c == null || !Number.isFinite(num(c))) ? null
    : num(c) < 60 ? '<60' : num(c) < 70 ? '60-69' : num(c) < 80 ? '70-79' : '80+';
  const rrBucket = (t) => {
    const rr = num(t.rr);
    if (!Number.isFinite(rr) || rr <= 0) return null;
    return rr < 1.5 ? '<1.5' : rr < 3 ? '1.5-3' : '≥3';
  };

  function analyze(rawTrades) {
    const all = Array.isArray(rawTrades) ? rawTrades : [];
    const closed = all.filter((t) => t.status === 'closed' && t.result !== 'cancel');
    const excluded = {
      be: all.filter((t) => t.status === 'closed' && t.result === 'be').length,
      cancel: all.filter((t) => t.result === 'cancel' || t.status === 'refused').length,
      open: all.filter((t) => t.status !== 'closed').length,
    };
    const scored = closed
      .filter((t) => t.result === 'tp' || t.result === 'sl')
      .map((t) => ({ t, R: rOf(t) }))
      .filter((x) => Number.isFinite(x.R));

    const report = {
      generatedAt: Date.now(),
      total: all.length, closed: closed.length, scored: scored.length, excluded,
      insufficient: scored.length < MIN_TOTAL,
      dims: {}, proposals: [],
    };
    if (report.insufficient) return report;

    report.dims.bySource = group(scored, (x) => x.t.source || 'manuel');
    report.dims.byDirection = group(scored, (x) => x.t.direction);
    report.dims.byInstrument = group(scored, (x) => x.t.instrument);
    report.dims.byConf = group(scored.filter((x) => confBucket(x.t.conf)), (x) => confBucket(x.t.conf));
    report.dims.byRR = group(scored.filter((x) => rrBucket(x.t)), (x) => rrBucket(x.t));

    const P = (id, severity, title, stat, action) =>
      report.proposals.push({ id, severity, title, stat, action, validated: false, ts: Date.now() });

    const weakKeys = (dims, label) => {
      for (const k of Object.keys(dims)) {
        const b = dims[k];
        if (b.insufficient) continue;
        if (b.wr < 40 && b.avgR < 0)
          P('weak:' + label + ':' + k, 'warn',
            '« ' + k + ' » perd régulièrement',
            b.n + ' trades · winrate ' + b.wr + '% · R moyen ' + b.avgR,
            label === 'source'
              ? 'Réduire ou désactiver cette source de signaux après validation en backtest/walk-forward.'
              : 'Retirer cet élément de la sélection après validation en backtest/walk-forward.');
      }
    };
    weakKeys(report.dims.bySource, 'source');
    weakKeys(report.dims.byInstrument, 'instrument');

    const low = report.dims.byConf['<60'], mid = report.dims.byConf['60-69'];
    const strong = report.dims.byConf['80+'];
    const weakConf = (low && !low.insufficient) ? low : (mid && !mid.insufficient) ? mid : null;
    if (weakConf && strong && !strong.insufficient && strong.wr - weakConf.wr >= 15) {
      P('conf-filter', 'info',
        'Les signaux à faible confiance performent nettement moins',
        'conf ' + (weakConf === low ? '<60' : '60-69') + ' : ' + weakConf.wr + '% (' + weakConf.n + ') vs conf 80+ : ' + strong.wr + '% (' + strong.n + ')',
        'Relever le seuil de confiance minimale (Réglages → filtres), à valider en backtest/walk-forward.');
    }

    const rrHi = report.dims.byRR['≥3'], rrMid = report.dims.byRR['1.5-3'];
    if (rrHi && rrMid && !rrHi.insufficient && !rrMid.insufficient && rrMid.wr - rrHi.wr >= 15) {
      P('rr-high', 'info',
        'Les TP très ambitieux (R≥3) atteignent beaucoup moins souvent',
        'R≥3 : ' + rrHi.wr + '% (' + rrHi.n + ') vs R 1.5-3 : ' + rrMid.wr + '% (' + rrMid.n + ')',
        'Envisager un TP resserré ou une sortie partielle — à valider impérativement en walk-forward.');
    }

    const buy = report.dims.byDirection.buy, sell = report.dims.byDirection.sell;
    if (buy && sell && !buy.insufficient && !sell.insufficient && Math.abs(buy.wr - sell.wr) >= 20) {
      const good = buy.wr > sell.wr ? 'ACHAT' : 'VENTE';
      P('dir-bias', 'info',
        'Asymétrie de réussite entre les directions',
        'ACHAT : ' + buy.wr + '% (' + buy.n + ') · VENTE : ' + sell.wr + '% (' + sell.n + ')',
        'Étudier un filtre de direction favorable à ' + good + ' — à valider en backtest (le biais peut être un artefact de marché).');
    }

    if (closed.length >= MIN_TOTAL && excluded.be / closed.length >= 0.35) {
      P('be-heavy', 'info',
        'Beaucoup de sorties break-even',
        excluded.be + ' BE sur ' + closed.length + ' clôturées (' + Math.round(excluded.be / closed.length * 100) + '%)',
        'Revoir les paliers de break-even (30 % / 60 % du chemin vers le TP) — à valider en backtest.');
    }

    return report;
  }

  function findings() { return load(FINDINGS_KEY, []); }
  function setStatus(id, status) {
    const f = findings(), i = f.findIndex((x) => x.id === id);
    if (i >= 0) { f[i].status = status; f[i].ts = Date.now(); store(FINDINGS_KEY, f); }
    return f;
  }
  function remember(report) {
    const f = findings();
    for (const p of report.proposals || []) {
      if (f.some((x) => x.id === p.id)) continue;
      f.push({ id: p.id, title: p.title, stat: p.stat, action: p.action,
               severity: p.severity, status: 'new', ts: Date.now() });
    }
    store(FINDINGS_KEY, f.slice(-100));
    return f;
  }
  function resetFindings() { store(FINDINGS_KEY, []); }

  /* ═════════ Apprentissage trade par trade (Phase IA renforcée) ═════════
   * Chaque trade clôturé produit une leçon immédiate : pourquoi SL, TP ou BE.
   * Chaque leçon alimente des hypothèses testables (compteurs d'évidence).
   * À chaque 100 trades clôturés : une conclusion confirme ou réfute les
   * hypothèses émises, sur les statistiques réellement accumulées.
   * Aucun contenu simulé : ce qui n'est pas prouvé est dit non concluant.   */

  const EVIDENCE_KEY = 'smc_learner_evidence';
  const LESSONS_KEY = 'smc_learner_lessons';
  const MILESTONES_KEY = 'smc_learner_milestones';
  const MILESTONE_EVERY = 100;

  /* Hypothèses testables : la prédiction est évaluée par les compteur réels. */
  const HYPOTHESES = [
    { id: 'h_conf_low', label: 'Confiance < 60 % → issue défavorable (SL) plus fréquente', predict: 'sl' },
    { id: 'h_conf_high', label: 'Confiance ≥ 75 % → TP plus fréquent', predict: 'tp' },
    { id: 'h_rr_high', label: 'R/R ≥ 1:3 → moins de TP directs (plus de BE/timeout)', predict: 'not_tp' },
    { id: 'h_stop_tight', label: 'Stop serré (< 0,25 % du prix) → BE plus fréquent', predict: 'be' },
  ];

  function evidence() { return load(EVIDENCE_KEY, { v: 1, n: 0, hyp: {}, seen: [], out: { n: 0, tp: 0, sl: 0, be: 0, other: 0 } }); }
  function lessons() { return load(LESSONS_KEY, []); }
  function milestones() { return load(MILESTONES_KEY, []); }

  function resetLearning() {
    store(EVIDENCE_KEY, { v: 1, n: 0, hyp: {}, seen: [] });
    store(LESSONS_KEY, []);
    store(MILESTONES_KEY, []);
  }

  function bump(hyp, outcome) {
    const h = hyp.hyp;
    h[outcome] = (h[outcome] || 0) + 1;
    h.n = (h.n || 0) + 1;
  }

  function learnFromTrade(t) {
    if (!t) return null;
    const outcome = t.result;
    if (['tp', 'sl', 'be', 'timeout'].indexOf(outcome) < 0) return null;
    const ev = evidence();
    const tid = String(t.id);
    if (ev.seen.indexOf(tid) >= 0) return null;

    const conf = num(t.conf), rr = num(t.rr);
    const entry = num(t.entry), sl = num(t.sl);
    const stopPct = (Number.isFinite(entry) && Number.isFinite(sl) && entry > 0)
      ? r2(Math.abs(entry - sl) / entry * 100) : NaN;

    /* Causes observées (facteurs statistiques, jamais une certitude). */
    const causes = [];
    if (Number.isFinite(conf) && conf < 60) causes.push('confiance faible (< 60 %)');
    if (Number.isFinite(conf) && conf >= 75) causes.push('confiance élevée (≥ 75 %)');
    if (Number.isFinite(rr) && rr >= 3) causes.push('R/R ambitieux (≥ 1:3)');
    if (Number.isFinite(rr) && rr > 0 && rr < 1.5) causes.push('R/R court (< 1:1,5)');
    if (Number.isFinite(stopPct) && stopPct < 0.25) causes.push('stop très serré (< 0,25 % du prix)');
    if (Number.isFinite(stopPct) && stopPct > 1) causes.push('stop large (> 1 % du prix)');
    if (t.backtest) causes.push('issu d\'un backtest (simulation, hors évidence réelle)');
    const base = outcome === 'tp' ? 'objectif atteint'
      : outcome === 'sl' ? 'le prix a atteint l\'invalidation (SL)'
      : outcome === 'be' ? 'sortie break-even (palier de sécurité touché)'
      : 'clôture sans objectif (timeout)';
    const lesson = {
      id: 'lesson:' + tid, tradeId: tid, outcome, R: rOf(t), ts: Date.now(),
      instrument: t.instrument || null, direction: t.direction || null,
      source: t.source || null, backtest: !!t.backtest,
      stopPct: Number.isFinite(stopPct) ? stopPct : null,
      causes: causes.length ? causes : ['aucun facteur marquant (profil neutre)'],
      note: base + ' — observation statistique, pas une certitude.',
    };

    /* Évidence : uniquement les trades RÉELS (backtests exclus, §théorique≠réel). */
    if (!t.backtest) {
      const bucket = outcome === 'tp' || outcome === 'sl' || outcome === 'be' ? outcome : 'other';
      ev.n += 1;
      if (!ev.out) ev.out = { n: 0, tp: 0, sl: 0, be: 0, other: 0 };
      ev.out.n = (ev.out.n || 0) + 1;
      ev.out[bucket] = (ev.out[bucket] || 0) + 1;
      ev.seen.push(tid);
      if (ev.seen.length > 2000) ev.seen = ev.seen.slice(-2000);
      if (!ev.hyp) ev.hyp = {};
      for (const H of HYPOTHESES) {
        ev.hyp[H.id] = ev.hyp[H.id] || { n: 0, tp: 0, sl: 0, be: 0, other: 0 };
        if (H.id === 'h_conf_low' && !(Number.isFinite(conf) && conf < 60)) continue;
        if (H.id === 'h_conf_high' && !(Number.isFinite(conf) && conf >= 75)) continue;
        if (H.id === 'h_rr_high' && !(Number.isFinite(rr) && rr >= 3)) continue;
        if (H.id === 'h_stop_tight' && !(Number.isFinite(stopPct) && stopPct < 0.25)) continue;
        bumpOutcome(ev.hyp[H.id], bucket);
      }
      store(EVIDENCE_KEY, ev);
      if (ev.n > 0 && ev.n % MILESTONE_EVERY === 0) milestone(ev);
    }

    const ls = lessons();
    ls.unshift(lesson);
    store(LESSONS_KEY, ls.slice(0, 200));
    return lesson;
  }

  function bumpOutcome(h, bucket) { h[bucket] = (h[bucket] || 0) + 1; h.n = (h.n || 0) + 1; }

  /* Évaluation d'une hypothèse : test z de comparaison de deux proportions
     (groupe vs ensemble des trades réels), significativité p < 0,05 (|z| ≥ 2),
     minimum 30 trades dans le groupe. Standard quantitatif, pas de seuil arbitraire. */
  function evaluateHypothesis(H, h, g) {
    if (!h || h.n < 30) return { state: 'non_conclue', detail: 'échantillon insuffisant (' + (h ? h.n : 0) + ' < 30)' };
    const succ = (o) => H.predict === 'not_tp' ? ((o.sl || 0) + (o.be || 0)) : (o[H.predict] || 0);
    const s1 = succ(h);
    const s2 = g && g.n ? succ(g) : h.n;
    const n2 = g && g.n ? g.n : h.n;
    const p1 = s1 / h.n;
    const p2 = s2 / n2;
    const pPool = (s1 + s2) / (h.n + n2);
    const se = Math.sqrt(pPool * (1 - pPool) * (1 / h.n + 1 / n2));
    if (!se) return { state: 'non_conclue', detail: 'comparaison impossible (variance nulle)' };
    const z = (p1 - p2) / se;
    const pct = (x) => Math.round(x * 100);
    const det = pct(p1) + ' % (groupe, n=' + h.n + ') vs ' + pct(p2) + ' % (global, n=' + n2 + '), z=' + (Math.round(z * 100) / 100);
    if (z >= 2) return { state: 'confirmee', detail: det };
    if (z <= -2) return { state: 'refusee', detail: det };
    return { state: 'non_conclue', detail: det };
  }

  function milestone(ev) {
    const num = ev.n / MILESTONE_EVERY;
    const conclusions = HYPOTHESES.map((H) => {
      const r = evaluateHypothesis(H, ev.hyp[H.id], ev.out);
      return { id: H.id, label: H.label, state: r.state, detail: r.detail };
    });
    const confirmed = conclusions.filter((c) => c.state === 'confirmee').length;
    const refuted = conclusions.filter((c) => c.state === 'refusee').length;
    const ms = { n: num, ts: Date.now(), conclusions };
    const all = milestones();
    all.push(ms);
    store(MILESTONES_KEY, all.slice(-50));

    const f = findings();
    f.push({
      id: 'conclusion:m' + num,
      title: 'Conclusion après ' + ev.n + ' trades (' + confirmed + ' confirmée(s), ' + refuted + ' réfutée(s))',
      stat: conclusions.map((c) => c.label + ' → ' + c.state.replace('_', ' ') + ' (' + c.detail + ')').join(' ; '),
      action: 'Confirmer chaque hypothèse retenue en backtest/walk-forward avant tout changement de règle.',
      severity: confirmed ? 'warn' : 'info', status: 'new', ts: Date.now(),
    });
    store(FINDINGS_KEY, f.slice(-100));
    return ms;
  }

  /* ═══ Conseil d'agents (inspiré des architectures multi-agents locaux) ═══
     Quatre agents déterministes analysent le journal sous un angle propre et
     un modérateur synthétise. Chaque agent cite ses effectifs (traçabilité) et
     refuse de conclure sans données suffisantes. Aucune prédiction, aucune
     donnée inventée : tout vient des trades réels du journal. */

  function median(xs) {
    const v = xs.slice().sort((a, b) => a - b);
    const n = v.length;
    if (!n) return NaN;
    return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
  }

  function agentHistorique(trades) {
    const by = {};
    let total = 0;
    for (const t of trades) {
      if (!t || ['tp', 'sl', 'timeout'].indexOf(t.result) < 0) continue;
      const k = t.instrument || 'inconnu';
      by[k] = by[k] || { n: 0, tp: 0, sumR: 0 };
      by[k].n += 1; total += 1;
      if (t.result === 'tp') by[k].tp += 1;
      by[k].sumR += Number.isFinite(num(t.R)) ? num(t.R) : 0;
    }
    const rows = Object.keys(by).map((k) => ({ k, ...by[k], wr: Math.round(by[k].tp / by[k].n * 100) }))
      .sort((a, b) => b.n - a.n).slice(0, 3);
    if (!rows.length) return { id: 'historique', name: 'Agent Historique', verdict: 'insuffisant', detail: 'aucun trade clôturé dans le journal (n=0)' };
    const det = rows.map((r) => r.k + ' : ' + r.n + ' trades, WR ' + r.wr + ' %, R moyen ' + r2(r.sumR / r.n)).join(' ; ');
    return { id: 'historique', name: 'Agent Historique', verdict: total >= 20 ? 'info' : 'insuffisant', detail: 'journal, ' + total + ' trades clôturés — ' + det };
  }

  function agentRisque(trades) {
    const rows = trades.filter((t) => t && ['tp', 'sl', 'timeout'].indexOf(t.result) >= 0
      && Number.isFinite(num(t.R)) && Number.isFinite(num(t.rr)) && num(t.rr) > 0);
    if (rows.length < 20) return { id: 'risque', name: 'Agent Risque', verdict: 'insuffisant', detail: 'seulement ' + rows.length + ' trades avec R réalisé et R/R planifié (minimum 20)' };
    const avgR = rows.reduce((s, t) => s + num(t.R), 0) / rows.length;
    const avgRR = rows.reduce((s, t) => s + num(t.rr), 0) / rows.length;
    const ratio = avgRR ? avgR / avgRR : 0;
    const det = 'R réalisé moyen ' + r2(avgR) + ' vs R/R planifié moyen ' + r2(avgRR) + ' (n=' + rows.length + ')';
    if (avgR < 0 && ratio < 0.5) return { id: 'risque', name: 'Agent Risque', verdict: 'warn', detail: det + ' — le R réalisé est très inférieur au plan : objectifs rarement atteints, revois la sélection des entrées' };
    if (ratio < 0.5) return { id: 'risque', name: 'Agent Risque', verdict: 'warn', detail: det + ' — moins de la moitié du R planifié est capté' };
    return { id: 'risque', name: 'Agent Risque', verdict: 'info', detail: det };
  }

  function agentRegime(trades) {
    const stops = trades.filter((t) => t && ['tp', 'sl', 'timeout', 'be'].indexOf(t.result) >= 0)
      .map((t) => {
        const e = num(t.entry), s = num(t.sl);
        return (Number.isFinite(e) && Number.isFinite(s) && e > 0) ? Math.abs(e - s) / e * 100 : NaN;
      }).filter(Number.isFinite);
    if (stops.length < 30) return { id: 'regime', name: 'Agent Régime', verdict: 'insuffisant', detail: stops.length + ' stops mesurables (minimum 30) — largeur de stop = proxy de volatilité' };
    const recent = median(stops.slice(-15));
    const older = median(stops.slice(-30, -15));
    if (!Number.isFinite(older) || older === 0) return { id: 'regime', name: 'Agent Régime', verdict: 'info', detail: 'volatilité stable (référence antérieure indisponible), stop médian ' + r2(recent) + ' %' };
    const ratio = recent / older;
    const det = 'stop médian récent ' + r2(recent) + ' % vs antérieur ' + r2(older) + ' % (15 vs 15 derniers trades)';
    if (ratio > 1.5) return { id: 'regime', name: 'Agent Régime', verdict: 'warn', detail: det + ' — volatilité en hausse : les stops serrés deviennent plus vulnérables' };
    if (ratio < 0.67) return { id: 'regime', name: 'Agent Régime', verdict: 'info', detail: det + ' — volatilité en baisse : contextes stop serré plus favorables en théorie (à vérifier par tes statistiques)' };
    return { id: 'regime', name: 'Agent Régime', verdict: 'info', detail: det + ' — régime stable' };
  }

  function agentMemoire() {
    const ms = milestones();
    if (!ms.length) return { id: 'memoire', name: 'Agent Mémoire', verdict: 'insuffisant', detail: 'aucune conclusion encore émise (la première viendra au trade réel n°' + MILESTONE_EVERY + ')' };
    const last = ms[ms.length - 1];
    const c = last.conclusions.filter((x) => x.state === 'confirmee').map((x) => x.id);
    const r = last.conclusions.filter((x) => x.state === 'refusee').map((x) => x.id);
    const det = 'conclusion n°' + last.n + ' (après ' + last.n * MILESTONE_EVERY + ' trades réels) : '
      + (c.length ? 'confirmée(s) ' + c.join(', ') + ' — ' : '')
      + (r.length ? 'réfutée(s) ' + r.join(', ') : '')
      + (!c.length && !r.length ? 'aucune hypothèse statistiquement tranchée à ce stade' : '');
    return { id: 'memoire', name: 'Agent Mémoire', verdict: c.length ? 'warn' : 'info', detail: det };
  }

  function council(trades, report) {
    const rep = report || analyze(trades);
    const agents = [agentHistorique(trades), agentRisque(trades), agentRegime(trades), agentMemoire()];
    const warns = agents.filter((a) => a.verdict === 'warn').length;
    const ready = agents.filter((a) => a.verdict !== 'insuffisant').length;
    const summary = rep.insufficient
      ? 'Journal insuffisant (' + rep.scored + ' trades évalués) : le conseil reste en observation, aucune conclusion inventée.'
      : ready + ' agent(s) sur 4 ont assez de données · ' + warns + ' alerte(s) · les agents observent, ils ne prédisent pas.';
    return { agents, summary, ts: Date.now() };
  }

  function councilHtml(c) {
    const tag = (v) => v === 'warn' ? '<span class="tag bear">ALERTE</span>'
      : v === 'insuffisant' ? '<span class="tag">DONNÉES INSUFFISANTES</span>'
      : '<span class="tag bull">OK</span>';
    return '<div class="hint">' + esc(c.summary) + '</div>'
      + c.agents.map((a) => '<div class="trade"><div class="t1"><span>' + esc(a.name) + '</span>' + tag(a.verdict) + '</div>'
        + '<div class="hint">' + esc(a.detail) + '</div></div>').join('');
  }

  function bucketTable(dims) {
    const keys = Object.keys(dims);
    if (!keys.length) return '<div class="empty">Aucune dimension</div>';
    return keys.map((k) => {
      const b = dims[k];
      const cell = b.insufficient
        ? k + ' — échantillon insuffisant (' + b.n + ')'
        : '<b>' + esc(k) + '</b> · ' + b.n + ' trades · WR ' + b.wr + '% · R moy ' + b.avgR + ' · ΣR ' + b.sumR;
      return '<div class="row" style="border:0;padding:4px 0"><span>' + cell + '</span></div>';
    }).join('');
  }

  function render(el, report) {
    if (!el) return null;
    const rep = report || analyze(load('smc_trades', []));
    remember(rep);
    const f = findings();
    let html = '';
    if (rep.insufficient) {
      html = '<div class="empty">Données insuffisantes : ' + rep.scored + ' trades clôturés évalués (minimum ' + MIN_TOTAL + '). '
           + 'Continue de journaliser — aucune conclusion ne sera inventée.</div>';
    } else {
      html += '<div class="hint">' + rep.scored + ' trades clôturés évalués · '
            + rep.excluded.be + ' BE et ' + rep.excluded.cancel + ' annulées exclus · '
            + rep.proposals.length + ' proposition(s)</div>';
      html += '<h3>📌 Propositions</h3>';
      html += rep.proposals.length ? rep.proposals.map((p) => {
        const known = f.find((x) => x.id === p.id);
        const st = known ? known.status : 'new';
        const tag = st === 'kept' ? '<span class="tag bull">RETENUE</span>'
                  : st === 'dismissed' ? '<span class="tag bear">ÉCARTÉE</span>' : '';
        return '<div class="trade ' + (p.severity === 'warn' ? 'sl' : '') + '">'
          + '<div class="t1"><span>' + esc(p.title) + '</span>' + tag + '</div>'
          + '<div class="hint">' + esc(p.stat) + '</div>'
          + '<div class="hint">→ ' + esc(p.action) + '</div>'
          + '<div class="hint">⚠️ Proposition statistique — ne modifie rien automatiquement. Valide-la en backtest/walk-forward avant tout changement.</div>'
          + (st === 'new' ? '<button class="btn" onclick="LOCAL_LEARNER.setStatusAndRender(\'' + p.id + '\',\'kept\')">Retenir</button> '
                          + '<button class="btn bad" onclick="LOCAL_LEARNER.setStatusAndRender(\'' + p.id + '\',\'dismissed\')">Écarter</button>' : '')
          + '</div>';
      }).join('') : '<div class="empty">Aucun schéma d\'erreur significatif détecté sur ces données (c\'est une bonne nouvelle).</div>';
      html += '<h3>📊 Par source</h3>' + bucketTable(rep.dims.bySource);
      html += '<h3>📊 Par confiance</h3>' + bucketTable(rep.dims.byConf);
      html += '<h3>📊 Par R planifié</h3>' + bucketTable(rep.dims.byRR);
      html += '<h3>📊 Par direction</h3>' + bucketTable(rep.dims.byDirection);
      html += '<h3>📊 Par instrument</h3>' + bucketTable(rep.dims.byInstrument);
      html += '<h3>🏛️ Conseil des agents</h3>' + councilHtml(council(load('smc_trades', []), rep));
      const ev = evidence();
      const rest = MILESTONE_EVERY - (ev.n % MILESTONE_EVERY);
      const ms = milestones();
      const last = ms.length ? ms[ms.length - 1] : null;
      html += '<h3>🧭 Apprentissage continu</h3>'
        + '<div class="hint">' + ev.n + ' trades réels appris · prochaine conclusion dans ' + rest + ' trade(s) (à chaque ' + MILESTONE_EVERY + ')</div>'
        + (last ? '<div class="hint">Dernière conclusion (après ' + last.n * MILESTONE_EVERY + ' trades) : '
          + last.conclusions.map((c) => c.id + ' ' + c.state.replace('_', ' ')).join(' · ') + '</div>' : '')
        + '<div class="hint">Hypothèses suivies : ' + HYPOTHESES.map((H) => H.label).join(' · ') + '</div>';
      const ls = lessons();
      if (ls.length) {
        html += '<h3>🎓 Dernières leçons (trade par trade)</h3>' + ls.slice(0, 5).map((l) =>
          '<div class="trade"><div class="t1">' + esc(l.outcome.toUpperCase()) + ' · R ' + (Number.isFinite(l.R) ? l.R : '—')
          + (l.backtest ? ' · <span class="tag">backtest</span>' : '') + '</div>'
          + '<div class="hint">' + esc(l.causes.join(' ; ')) + '</div></div>').join('');
      }
      html += '<div class="hint">🧠 IA locale : statistiques calculées dans ton navigateur, à partir de ton journal uniquement. '
            + 'Aucune donnée envoyée, aucune règle modifiée automatiquement, pas un conseil financier.</div>';
    }
    el.innerHTML = html;
    return rep;
  }

  function setStatusAndRender(id, status, outEl) {
    setStatus(id, status);
    if (outEl) render(outEl);
  }

  W.LOCAL_LEARNER = { MIN_SAMPLE, MIN_TOTAL, MILESTONE_EVERY, HYPOTHESES,
                      analyze, render, findings, setStatus, remember, resetFindings, setStatusAndRender,
                      learnFromTrade, evidence, lessons, milestones, resetLearning, evaluateHypothesis,
                      council, agentHistorique, agentRisque, agentRegime, agentMemoire };
})();
