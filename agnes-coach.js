/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · AGNES AI — COACH (apprentissage de l'exécution SL/TP/BE)
   ---------------------------------------------------------------------------
   Agnes ne voit aujourd'hui que les signaux AVANT décision. Le Coach lui
   donne ce qui se passe APRÈS : ce que le journal a enregistré de tes
   décisions réelles — stops touchés, take profits atteints ou ratés, sorties
   à break-even, sorties manuelles, R réalisé vs R planifié.

   RÈGLE D'HONNÊTETÉ (même protocole que le Performance Analyst) :
   - les chiffres sont calculés ICI, à partir du journal réel (smc_trades) ;
     Agnes ne recalcule rien et n'invente rien ;
   - une dimension avec moins de MIN_SAMPLE trades (100) est signalée
     « échantillon insuffisant » — aucune conclusion dessus ;
   - le journal ne mesure pas le MAE/MFE (excursion maximale contre/pour) :
     impossible de dire qu'un SL était « trop serré » au-delà du résultat —
     cette limite est transmise à Agnes, qui doit la respecter ;
   - ses recommandations sont classées AMÉLIORER / CHANGER / NE PAS TOUCHER,
     chacune assortie de la statistique qui la fonde, et toute proposition de
     changement doit passer par la validation walk-forward avant application.

   API : window.AGNES_COACH { MIN_SAMPLE, buildLearningPayload, analyze }
   Dépend : AGNES_ENGINE, AGNES_PROMPTS, AGNES_CONFIG.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.AGNES_COACH) return;

  const MIN_SAMPLE = 100;
  const r2 = (v) => Math.round(v * 100) / 100;

  const num = (x) => (x === null || x === undefined || x === '' ? NaN : +x);
  function rOf(t) {
    if (Number.isFinite(num(t.R))) return num(t.R);
    const exit = num(t.exitPrice), entry = num(t.entry);
    const risk = Math.abs(entry - num(t.originalSl != null ? t.originalSl : t.sl));
    if (!Number.isFinite(exit) || !(risk > 0) || t.result === 'cancel') return NaN;
    return ((exit - entry) * (t.direction === 'buy' ? 1 : -1)) / risk;
  }

  function group(scored, keyFn) {
    const m = {};
    for (const x of scored) {
      const k = keyFn(x);
      if (k == null || k === '') continue;
      (m[k] = m[k] || []).push(x.r);
    }
    const out = {};
    for (const k of Object.keys(m)) {
      const rs = m[k];
      if (rs.length < MIN_SAMPLE) {
        out[k] = { n: rs.length, insufficient: true };
        continue;
      }
      const wins = rs.filter((r) => r > 0);
      out[k] = {
        n: rs.length,
        winRate: r2(wins.length / rs.length),
        avgR: r2(rs.reduce((s, r) => s + r, 0) / rs.length),
        sumR: r2(rs.reduce((s, r) => s + r, 0)),
      };
    }
    return out;
  }

  function plannedRR(t) { const n = parseFloat(t.rr); return Number.isFinite(n) ? n : null; }

  /* Cœur pur : ce que le journal dit de l'exécution SL/TP/BE. */
  function buildLearningPayload(trades) {
    const all = Array.isArray(trades) ? trades : [];
    const notes = [];
    const closed = all.filter((t) => t && t.status === 'closed');
    const cancelled = all.filter((t) => t && t.status === 'closed' && t.result === 'cancel');
    const done = closed.filter((t) => t.result !== 'cancel');
    const scored = done.map((t) => ({ t, r: rOf(t) })).filter((x) => Number.isFinite(x.r));
    if (done.length - scored.length > 0) notes.push((done.length - scored.length) + ' trade(s) clôturé(s) sans R calculable (sortie ou stop d\'origine inconnus) : exclus');
    if (cancelled.length) notes.push(cancelled.length + ' signal(s) jamais déclenché(s) (pending annulé) : comptés à part');

    const byResult = { tp: 0, sl: 0, be: 0, timeout: 0, cancel: 0 };
    for (const t of closed) if (byResult[t.result] != null) byResult[t.result]++;

    const tpTrades = scored.filter((x) => x.t.result === 'tp');
    const slTrades = scored.filter((x) => x.t.result === 'sl');
    const beTrades = scored.filter((x) => x.t.result === 'be');
    const rrPlanned = done.map(plannedRR).filter((x) => x != null);
    const rrRealizedTp = tpTrades.map((x) => x.r);

    const lossesBeyond = slTrades.filter((x) => x.r < -1.1).length;
    const tpEarly = tpTrades.filter((x) => {
      const p = plannedRR(x.t);
      return p != null && x.r < 0.7 * p;
    }).length;
    const manual = done.filter((t) => String(t.closeWhy || '').indexOf('manuel') >= 0).length;

    const sum = (xs) => xs.reduce((s, x) => s + x, 0);
    const avg = (xs) => (xs.length ? r2(sum(xs) / xs.length) : null);

    const beMovedList = scored.filter((x) => x.t.beMoved || +x.t.beStage > 0);
    const beNotMoved = scored.filter((x) => !(x.t.beMoved || +x.t.beStage > 0));
    const beGroup = (list) => ({
      n: list.length,
      insufficient: list.length < MIN_SAMPLE ? true : undefined,
      winRate: list.length >= MIN_SAMPLE ? r2(list.filter((x) => x.r > 0).length / list.length) : undefined,
      avgR: list.length >= MIN_SAMPLE ? avg(list.map((x) => x.r)) : undefined,
    });

    const confBucket = (t) => {
      const c = +t.conf;
      if (!Number.isFinite(c)) return null;
      if (c >= 75) return '75+';
      if (c >= 65) return '65-74';
      if (c >= 55) return '55-64';
      return '<55';
    };

    const byStyle = group(scored, (x) => x.t.style || null);
    const byInstrument = group(scored, (x) => x.t.instrument || null);
    const bySession = group(scored, (x) => x.t.session || null);
    const byHour = group(scored, (x) => (Number.isFinite(+x.t.hourUtc) ? String(+x.t.hourUtc) : null));
    const byConf = group(scored, confBucket);
    const byDirection = group(scored, (x) => x.t.direction || null);
    if (!scored.some((x) => x.t.style)) notes.push('style non enregistré sur ces trades (journal ancien) : dimension style indisponible');

    notes.push('le journal ne mesure pas l\'excursion maximale (MAE/MFE) : impossible de conclure qu\'un stop était trop serré au-delà du résultat final');

    const scorecard = W.AGNES_SCORECARD ? W.AGNES_SCORECARD.summary() : null;

    return {
      generated_at: new Date().toISOString(),
      min_sample: MIN_SAMPLE,
      total_trades: all.length,
      closed_done: done.length,
      cancelled_pending: cancelled.length,
      results: byResult,
      winRate: scored.length ? r2(tpTrades.length / scored.length) : 0,
      avgR: avg(scored.map((x) => x.r)),
      sumR: r2(sum(scored.map((x) => x.r))),
      planned_rr_avg: avg(rrPlanned),
      realized_rr_on_tp_avg: avg(rrRealizedTp),
      tp_early_exits: { n: tpEarly, insufficient: tpTrades.length < MIN_SAMPLE ? true : undefined },
      losses_beyond_1R: { n: lossesBeyond, insufficient: slTrades.length < MIN_SAMPLE ? true : undefined },
      be_exits_zero_R: { n: beTrades.length },
      break_even: {
        moved: beGroup(beMovedList),
        not_moved: beGroup(beNotMoved),
      },
      manual_closes: { n: manual },
      byStyle, byInstrument, bySession, byHour, byConfidence: byConf, byDirection,
      scorecard_filter_agnes: scorecard,
      notes,
    };
  }

  async function analyze() {
    const P = W.AGNES_PROMPTS, E = W.AGNES_ENGINE;
    if (!P || !E) return { ok: false, why: 'module Agnes manquant' };
    let trades = [];
    try { trades = JSON.parse(localStorage.getItem('smc_trades')) || []; } catch (e) { }
    const payload = buildLearningPayload(trades);
    if (!payload.closed_done) return { ok: false, why: 'aucun trade clôturé dans le journal : rien à apprendre (aucune statistique inventée)' };
    const rec = await E.request('coach', {
      system: P.SYSTEM_COACH,
      user: P.buildCoachUser(payload),
      payload,
      instrument: 'COACH',
    });
    return { ok: rec && rec.status === 'ok', record: rec, payload };
  }

  function injectCard() {
    const panel = typeof document !== 'undefined' && document.getElementById('p-agnes');
    if (!panel || document.getElementById('agn-coach-card')) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'agn-coach-card';
    card.innerHTML = `
      <h2>🎓 Coach Agnes — apprendre de ton exécution (SL/TP/BE)</h2>
      <p class="hint">Agnes lit ce que le journal a enregistré de tes décisions réelles : stops touchés, TP atteints ou ratés, sorties à break-even, sorties manuelles, R réalisé vs R planifié — et classe ses recommandations en AMÉLIORER / CHANGER / NE PAS TOUCHER. Dimensions sous ${MIN_SAMPLE} trades : signalées insuffisantes, aucune conclusion dessus.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn primary" id="agn-coach-run">Analyser mon exécution</button>
      </div>
      <div id="agn-coach-out" style="margin-top:8px"></div>`;
    panel.appendChild(card);
    const $ = (id) => document.getElementById(id);
    function gate(out) {
      const CFG = W.AGNES_CONFIG, E = W.AGNES_ENGINE;
      if (!CFG || !CFG.hasKey() || !E) { out.innerHTML = '<div class="hint down">Configure d\'abord une clé API Agnes (en haut de cet onglet).</div>'; return false; }
      if (!CFG.canCall().ok) { out.innerHTML = '<div class="hint down">Plafond quotidien d\'appels Agnes atteint.</div>'; return false; }
      return true;
    }
    function renderAnalysis(rec) {
      if (!rec || rec.status !== 'ok' || !rec.analysis) return '<div class="hint down">Agnes indisponible ou réponse invalide : aucun avis (jamais bloquant).</div>';
      const A = rec.analysis;
      const list = (xs) => (xs && xs.length ? '<ul style="margin:4px 0;padding-left:18px">' + xs.map((x) => '<li>' + String(x).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])) + '</li>').join('') + '</ul>' : '<p class="hint">(aucune)</p>');
      return '<strong>🤖 ' + A.assessment + ' · ' + A.recommendation + '</strong>'
        + '<p style="margin:6px 0"><em>✅ À NE PAS TOUCHER (validé par tes données) :</em></p>' + list(A.strengths)
        + '<p style="margin:6px 0"><em>🔧 À AMÉLIORER / CHANGER :</em></p>' + list(A.weaknesses)
        + '<p style="margin:6px 0"><em>⚠️ Erreurs de discipline observées :</em></p>' + list(A.risk_observations)
        + '<p style="margin:6px 0"><em>Contradictions :</em></p>' + list(A.contradictions)
        + '<p class="hint" style="margin-top:6px">' + String(A.limitations || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))
        + ' — Toute proposition de changement doit être revalidée par le walk-forward OOS avant application.</p>';
    }
    $('agn-coach-run').addEventListener('click', async () => {
      const out = $('agn-coach-out');
      if (!gate(out)) return;
      out.innerHTML = '<div class="hint">Analyse de ton journal en cours…</div>';
      try {
        const res = await analyze();
        out.innerHTML = res.ok ? renderAnalysis(res.record)
          : '<div class="hint down">' + (res.why || 'Analyse indisponible.') + '</div>';
      } catch (e) {
        out.innerHTML = '<div class="hint down">Erreur : ' + ((e && e.message) || e) + '</div>';
      }
    });
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }

  W.AGNES_COACH = { MIN_SAMPLE, buildLearningPayload, analyze };
  console.info('[AGNES] Coach prêt : apprentissage de l\'exécution réelle (SL/TP/BE), recommandations classées, jamais bloquant');
})();
