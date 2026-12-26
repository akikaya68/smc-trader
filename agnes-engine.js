/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · AGNES AI — MOTEUR CONSULTATIF (cahier des charges §5, §6, §9, §12)
   ---------------------------------------------------------------------------
   Orchestration du deuxième avis. Règles absolues :
   - Agnes n'a AUCUNE autorité d'exécution : ce module n'envoie jamais
     d'ordre et ne modifie jamais un signal ;
   - Agnes n'est jamais un point de défaillance bloquant (§6) : l'analyse est
     déclenchée APRÈS l'enregistrement du signal, en tâche de fond ; toute
     erreur est silencieuse pour le flux de trading ;
   - une analyse = un événement métier (signal valide ou demande manuelle),
     jamais une mise à jour de prix (§11).

   Enregistrement (§12) : chaque analyse est stockée localement (200 dernières)
   avec signal_id, instrument, timeframe, modèle, version du prompt, latence,
   statut, erreurs et consommation.

   API : window.AGNES_ENGINE { auditSignal, analyses, stats, tgBlock, clearHistory, buildSignalPayload }
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.AGNES_ENGINE) return;

  const STORE = 'agnes_analyses';
  const CAP = 200;

  function lsGet(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } }

  function sanitizeSym(s) { return String(s || '').replace(/[^A-Za-z0-9 _.-]/g, '').slice(0, 60); }
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

  /* Payload du signal (§5.1) : uniquement des données, assainies. */
  function buildSignalPayload(signal, ctx) {
    const s = signal || {};
    return {
      instrument: sanitizeSym(s.sym),
      direction: s.signal === 'ACHAT' ? 'BUY' : s.signal === 'VENTE' ? 'SELL' : sanitizeSym(s.signal),
      entry: num(s.en),
      stop_loss: num(s.sl),
      take_profit: num(s.tp),
      risk_reward: s.rr != null ? '1:' + String(s.rr) : null,
      confidence_pct: num(s.conf),
      timeframe: sanitizeSym((ctx && ctx.timeframe) || (W.document && W.document.getElementById && W.document.getElementById('mtf') ? W.document.getElementById('mtf').value : null)),
      market_structure: W.AGNES_SCHEMAS.cleanText((ctx && ctx.structure) || '', 1500),
      mss_bos: W.AGNES_SCHEMAS.cleanList((ctx && ctx.mssBos) || [], 8),
      order_blocks: W.AGNES_SCHEMAS.cleanList((ctx && ctx.orderBlocks) || [], 8),
      fair_value_gaps: W.AGNES_SCHEMAS.cleanList((ctx && ctx.fvgs) || [], 8),
      liquidity_notes: W.AGNES_SCHEMAS.cleanText((ctx && ctx.liquidity) || '', 600),
      multi_timeframe_trend: W.AGNES_SCHEMAS.cleanText((ctx && ctx.mtfTrend) || '', 600),
      smc_score: num(s.conf),
      correlation_confirmation: (ctx && ctx.correlation) ? {
        status: W.AGNES_SCHEMAS.cleanText(ctx.correlation.status || '', 60),
        pass: !!ctx.correlation.pass,
        refs: W.AGNES_SCHEMAS.cleanList(ctx.correlation.refs || [], 8),
      } : null,
      cascade_context: (ctx && (ctx.styles || ctx.styleLabel || ctx.mergedCount != null)) ? {
        styles: W.AGNES_SCHEMAS.cleanList(ctx.styles || [], 6),
        style_label: W.AGNES_SCHEMAS.cleanText(ctx.styleLabel || '', 120),
        confirmed_styles_count: num(ctx.mergedCount),
      } : null,
      source: W.AGNES_SCHEMAS.cleanText((ctx && ctx.source) || '', 40),
      generated_at: new Date().toISOString(),
    };
  }

  function analyses() { return lsGet(STORE, []); }
  function saveAnalyses(list) { lsSet(STORE, list.slice(0, CAP)); }

  function record(rec) {
    const list = analyses();
    list.unshift(rec);
    saveAnalyses(list);
    try { W.dispatchEvent(new CustomEvent('agnes:analysis', { detail: rec })); } catch (e) { }
    return rec;
  }

  /* Requête générique validée et enregistrée (utilisée par le Signal Auditor,
     le Performance Analyst, le Strategy Researcher et le Code Auditor).
     N'échoue jamais vers l'appelant (§6). */
  async function request(kind, opts) {
    opts = opts || {};
    const CFG = W.AGNES_CONFIG, P = W.AGNES_PROMPTS, C = W.AGNES_CLIENT, S = W.AGNES_SCHEMAS;
    const signalId = opts.signalId || ('req_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    const base = {
      id: null, kind, signal_id: signalId,
      instrument: sanitizeSym(opts.instrument),
      timeframe: opts.timeframe || null,
      createdAt: Date.now(), model: CFG ? CFG.cfg().model : null,
      promptVersion: P ? P.PROMPT_VERSION : null,
      status: 'error', error: null, latencyMs: null, usage: null,
      payload: opts.payload || null, analysis: null,
    };
    try {
      if (!CFG || !P || !C || !S) return record(Object.assign(base, { error: 'module Agnes manquant' }));
      const rec = Object.assign({}, base);
      const r = await C.callChat({ kind, system: opts.system, user: opts.user });
      if (!r.ok) return record(Object.assign(rec, { error: r.why, status: r.code === 'GATED' ? 'skipped' : 'error' }));
      rec.latencyMs = r.latencyMs;
      rec.usage = r.usage || null;
      rec.model = r.model || rec.model;
      let parsed;
      try { parsed = S.parseJsonLoose(r.content); }
      catch (e) { return record(Object.assign(rec, { status: 'invalid', error: 'JSON invalide : ' + e.message })); }
      const v = S.validateAnalysis(parsed);
      if (!v.ok) return record(Object.assign(rec, { status: 'invalid', error: 'schéma invalide : ' + v.errors.join('; ') }));
      v.value.analysis_id = v.value.analysis_id || 'agn_' + Date.now().toString(36);
      v.value.signal_id = v.value.signal_id || signalId;
      return record(Object.assign(rec, { status: 'ok', analysis: v.value }));
    } catch (e) {
      try { return record(Object.assign(base, { error: String(e && e.message || e) })); } catch (e2) { return null; }
    }
  }

  /* Audit d'un signal (§5.1 + §6). N'échoue jamais vers l'appelant. */
  async function auditSignal(signal, ctx) {
    const CFG = W.AGNES_CONFIG, P = W.AGNES_PROMPTS;
    const signalId = 'sig_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    try {
      if (!CFG || !P) return null;
      const payload = buildSignalPayload(signal, ctx);
      return await request('signal_audit', {
        signalId, system: P.SYSTEM_AUDIT, user: P.buildSignalAuditUser(payload),
        payload, instrument: payload.instrument, timeframe: payload.timeframe,
      });
    } catch (e) {
      try { return record({ id: null, kind: 'signal_audit', signal_id: signalId, createdAt: Date.now(), status: 'error', error: String(e && e.message || e) }); } catch (e2) { return null; }
    }
  }

  /* Deuxième avis corrélation (§5.2) : les coefficients viennent du moteur
     statistique (SMC_CORR), Agnes ne les recalcule pas. */
  async function auditCorrelation(payload) {    const P = W.AGNES_PROMPTS, C = W.AGNES_CLIENT;
    if (!P || !C) return { ok: false, why: 'module Agnes manquant' };
    const r = await C.callChat({ kind: 'correlation', system: P.SYSTEM_CORR, user: P.buildCorrelationUser(payload) });
    if (!r.ok) return r;
    try {
      const v = W.AGNES_SCHEMAS.validateAnalysis(W.AGNES_SCHEMAS.parseJsonLoose(r.content));
      return v.ok ? { ok: true, analysis: v.value, latencyMs: r.latencyMs } : { ok: false, why: v.errors.join('; ') };
    } catch (e) { return { ok: false, why: 'JSON invalide : ' + e.message }; }
  }

  /* Audit du rapport de validation walk-forward (OOS) : consultatif,
     n'influence aucun verdict de la plateforme. */
  function buildWFPayload(report) {
    const r = report || {};
    return {
      generated_at: W.AGNES_SCHEMAS ? new Date().toISOString() : null,
      config: { count: num(r.count), folds: num(r.folds), balance: num(r.bal), risk_pct: num(r.riskPct), min_oos_trades: num(r.minOosTrades) },
      instruments: (r.summary || []).map((row) => ({
        instrument: sanitizeSym(row.symbol),
        styles: Object.keys(row.styles || {}).reduce((acc, k) => {
          const c = row.styles[k] || {};
          acc[k] = { oos_trades: num(c.oosTrades), oos_total_r: num(c.oosTotalR), oos_win_rate: num(c.oosWinRate), verdict: W.AGNES_SCHEMAS.cleanText(c.k || '', 20) };
          return acc;
        }, {}),
        global_verdict: W.AGNES_SCHEMAS.cleanText((row.verdict && row.verdict.text) || '', 200),
      })),
    };
  }

  async function auditWalkForward(report) {
    const P = W.AGNES_PROMPTS, C = W.AGNES_CLIENT;
    if (!P || !C) return { ok: false, why: 'module Agnes manquant' };
    const payload = buildWFPayload(report);
    if (!payload.instruments.length) return { ok: false, why: 'rapport vide' };
    const rec = await request('walkforward', {
      system: P.SYSTEM_WF, user: P.buildWFUser(payload), payload,
      instrument: 'PORTFOLIO', timeframe: 'walk-forward',
    });
    return { ok: rec && rec.status === 'ok', record: rec, payload };
  }

  /* Rubrique Telegram (§9) : jamais présentée comme une autorisation. */
  function tgBlock(a) {
    if (!a || !a.analysis) return '';
    const A = a.analysis;
    const list = (xs) => (xs && xs.length ? '\n' + xs.map((x) => '- ' + x).join('\n') : '\n- (aucun)');
    return 'AGNES AI — SECOND OPINION\n'
      + 'Évaluation : ' + A.assessment + '\n'
      + 'Points favorables :' + list(A.strengths) + '\n'
      + 'Points à examiner :' + list(A.weaknesses) + '\n'
      + 'Contradictions :' + list(A.contradictions) + '\n'
      + 'Risques identifiés :' + list(A.risk_observations) + '\n'
      + 'Recommandation : ' + A.recommendation + '\n'
      + 'Limites : ' + (A.limitations || 'analyse fondée uniquement sur les données transmises.') + '\n'
      + '(Avis consultatif — ne constitue pas une autorisation d\'exécution)';
  }

  /* Règle de validation pour l'envoi Telegram (pure, testée).
     Agnes « valide » un signal si assessment ∈ {SUPPORTIVE, MIXED} et que la
     recommandation n'est pas INSUFFICIENT_DATA. MIXED + REVIEW_REQUIRED reste
     envoyé (exemple §9 du cahier des charges). CRITICAL et INSUFFICIENT_DATA
     ne valident pas. Pas d'avis disponible → null : jamais bloquant (§6). */
  function verdictAllows(analysis) {
    if (!analysis || !analysis.assessment) return null;
    if (analysis.assessment === 'CRITICAL') return false;
    if (analysis.assessment === 'INSUFFICIENT_DATA') return false;
    if (analysis.recommendation === 'INSUFFICIENT_DATA') return false;
    return true;
  }

  /* Gate d'envoi PARTAGÉ (décision A-1, Phase 6) : jusqu'ici seuls le journal
     (wrapSigToJournal) et le flux cascade auditait leurs envois — l'analyse
     manuelle (bouton tg-an) partait sans second avis. Ce gate unique sert
     désormais aux deux chemins. Fail-open (§6) : sans clé, au-delà du plafond,
     en erreur, trop lente ou sans avis → non bloquant. En cas de blocage,
     blockSignal() gère toast, notification, scorecard et journal. */
  async function gateSend(s, ctx, source) {
    const CFG = W.AGNES_CONFIG;
    const gating = CFG && CFG.cfg().gateTelegram !== false;
    if (!gating || !CFG || !CFG.hasKey() || !CFG.canCall().ok) return { blocked: false, rec: null };
    let rec = null;
    try {
      rec = await Promise.race([
        auditSignal(s, ctx || {}),
        new Promise((r) => setTimeout(() => r(null), 45000)),
      ]);
    } catch (e) { /* Agnes indisponible : jamais bloquant */ }
    if (rec && rec.status === 'ok' && verdictAllows(rec.analysis) === false) {
      blockSignal(s, source, 'Agnes AI : ' + rec.analysis.assessment + ' — signal non envoyé');
      return { blocked: true, rec };
    }
    return { blocked: false, rec };
  }

  /* M4 (audit 26/12) : le garde-fou risque (SMC_RISKGUARD) passe AVANT l'appel
     Agnes — un signal que les limites du jour refusent ne dépense pas de quota.
     Renvoie true si l'envoi est refusé (toast + notification + journal faits ici).
     Sans effet de bord sinon : l'enrobage tgSendSignal re-vérifie (idempotent). */
  async function riskPreCheck(s, source) {
    const RG = W.SMC_RISKGUARD;
    if (!RG || typeof RG.audit !== 'function' || !s) return false;
    let ra = null;
    try { ra = await RG.audit(s); } catch (e) { return false; }
    if (ra && ra.shouldHalt && typeof RG.checkDrawdown === 'function') {
      try { await RG.checkDrawdown(); } catch (e) { /* persistance du halt */ }
    }
    if (ra && !ra.ok) {
      const why = 'Risque refusé : ' + ra.blocks.map((b) => b.why).join(' · ') + '.';
      if (typeof W.toast === 'function') W.toast('⛔ ' + why, 'err', 8000);
      if (typeof W.notify === 'function') W.notify('Garde-fou', why);
      if (W.SMC_JOURNAL && typeof W.SMC_JOURNAL.record === 'function') {
        try { W.SMC_JOURNAL.record(s, { source: source || 'analyse', sendResult: { ok: false, ambiguous: false, why } }); } catch (e) { }
      }
      return true;
    }
    return false;
  }

  function blockSignal(s, source, why) {
    const msg = '⛔ ' + why;
    if (typeof W.toast === 'function') W.toast(msg, 'warn', 8000);
    if (typeof W.notify === 'function') W.notify('Garde-fou d\'envoi', why);
    try { if (W.AGNES_SCORECARD && typeof W.AGNES_SCORECARD.recordBlocked === 'function') W.AGNES_SCORECARD.recordBlocked(s, why); } catch (e) { }
    if (W.SMC_JOURNAL && typeof W.SMC_JOURNAL.record === 'function') {
      try { W.SMC_JOURNAL.record(s, { source: source || 'analyse', sendResult: { ok: false, ambiguous: false, why } }); } catch (e) { }
    }
    console.info('[AGNES] ' + why + ' — ' + (s && s.sym));
  }

  async function sendFollowUp(rec, s) {
    if (!rec || rec.status !== 'ok' || !W.AGNES_CONFIG) return;
    const c = W.AGNES_CONFIG.cfg();
    if (!c.enabled) return;
    if (typeof W.tgCfg === 'function' && typeof W.tgSend === 'function') {
      try {
        const t = W.tgCfg();
        if (t && t.token && t.chatId) {
          const head = '🤖 SECOND AVIS AGNES — ' + (s.sym || '?') + ' ' + (s.signal || '?');
          await W.tgSend(head + '\n\n' + tgBlock(rec));
        }
      } catch (e) { }
    }
  }

  function stats() {
    const list = analyses().filter((r) => r.status === 'ok' && r.analysis);
    const by = { SUPPORTIVE: 0, MIXED: 0, CRITICAL: 0, INSUFFICIENT_DATA: 0 };
    let latency = 0;
    for (const r of list) { by[r.analysis.assessment] = (by[r.analysis.assessment] || 0) + 1; latency += r.latencyMs || 0; }
    const u = W.AGNES_CONFIG ? W.AGNES_CONFIG.usage() : null;
    return {
      total: analyses().length, ok: list.length,
      by, avgLatencyMs: list.length ? Math.round(latency / list.length) : null,
      last: list[0] || null,
      today: u ? { count: u.count, tokensIn: u.tokensIn, tokensOut: u.tokensOut } : null,
    };
  }

  function clearHistory() { try { localStorage.removeItem(STORE); } catch (e) { } }

  /* Déclencheur : chaque signal VALIDE enregistré par le journal (scan,
     analyse) passe par le garde-fou d'envoi, puis reçoit un second avis.
     Garde-fou (activable dans les réglages, actif par défaut) :
     - la corrélation CONTREDIT explicitement le signal → pas d'envoi ;
     - Agnes répond CRITICAL ou INSUFFICIENT_DATA → pas d'envoi.
     Jamais bloquant (§6) : corrélation indisponible, Agnes sans clé, en
     erreur ou trop lente (délai max 45 s) → le flux continue normalement. */
  function wrapSigToJournal() {
    if (typeof W.sigToJournal !== 'function' || W.__AGNES_WRAP__) return;
    W.__AGNES_WRAP__ = true;
    const legacy = W.sigToJournal;
    W.sigToJournal = async function (s, source) {
      const ctx = { source };
      if (s) {
        if (s.style || s.styleLabel) ctx.styleLabel = s.style || s.styleLabel;
        if (Array.isArray(s.styles) && s.styles.length) {
          ctx.styles = s.styles.map((k) => (W.SMC_CASCADE && typeof W.SMC_CASCADE.styleLabel === 'function') ? W.SMC_CASCADE.styleLabel(k) : String(k));
        }
        if (s.mergedCount != null) ctx.mergedCount = s.mergedCount;
      }
      let corr = null;
      try {
        if (W.SMC_CORR && typeof W.SMC_CORR.liveVerdict === 'function' && s && s.sym) {
          corr = await W.SMC_CORR.liveVerdict(s.sym, s.signal);
          if (corr) ctx.correlation = { status: corr.status, pass: !!corr.pass, refs: corr.refs || [] };
        }
      } catch (e) { /* corrélation indisponible : jamais bloquant */ }
      const CFG = W.AGNES_CONFIG;
      const gating = CFG && CFG.cfg().gateTelegram !== false;
      if (gating && corr && corr.status === 'contredit') {
        blockSignal(s, source, 'Corrélation : confirmation contredite — signal non envoyé');
        return;
      }
      if (await riskPreCheck(s, source)) return;
      if (gating && CFG && CFG.hasKey() && CFG.canCall().ok) {
        const g = await gateSend(s, ctx, source);
        if (g.blocked) return;
        await sendFollowUp(g.rec, s);
      } else {
        try { auditSignal(s, ctx).then((rec) => sendFollowUp(rec, s)).catch(() => { }); } catch (e) { }
      }
      return legacy.apply(this, arguments);
    };
  }

  function boot() {
    wrapSigToJournal();
    if (W.AGNES_UI && typeof W.AGNES_UI.boot === 'function') W.AGNES_UI.boot();
  }
  boot();

  W.AGNES_ENGINE = { STORE, CAP, buildSignalPayload, buildWFPayload, auditSignal, auditCorrelation, auditWalkForward, request, verdictAllows, gateSend, riskPreCheck, blockSignal, analyses, stats, tgBlock, clearHistory };
  console.info('[AGNES] moteur consultatif prêt — aucun accès aux ordres, jamais bloquant, garde-fou d\'envoi Telegram : ' + (W.AGNES_CONFIG && W.AGNES_CONFIG.cfg().gateTelegram !== false ? 'actif' : 'désactivé'));
})();
