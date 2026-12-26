/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · FINAL DECISION ENGINE v2 (lot 5.2 CDC v2.0)
   ---------------------------------------------------------------------------
   WRAPPER : ne modifie JAMAIS les règles de SMC_DECIDE (directive 3).
   Combine : SMC (window.lastAnalysis) + confluence (SMC_CONFLUENCE.compute)
   + RiskGuard (SMC_RISKGUARD.audit — PRIORITAIRE, directive 10).

   Statuts CDC §20, par ordre de priorité :
     1. RiskGuard refuse            → BLOCKED   (le risque gagne toujours)
     2. pas d'analyse SMC           → INSUFFICIENT_DATA
     3. SMC dit ATTENDRE            → HOLD
     4. confluence APPROVED_FOR_REVIEW → APPROVED_FOR_REVIEW
     5. sinon                       → WAIT_CONFIRMATION
   APPROVED_FOR_REVIEW ≠ exécution : validation humaine obligatoire (§20),
   traçée dans le DecisionRecord (champ human).

   Journalisation §24 : chaque décision est persistée (localStorage,
   50 dernières) avec les versions des moteurs — reproductible.
   Fail-open si RiskGuard absent (cohérent avec riskPreCheck, PR #118).
   API : window.SMC_DECIDE2 { statusOf, buildRecord, refresh, history }
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_DECIDE2) return;

  const LS_KEY = 'smc_decisions_v2';
  const CAP = 50;
  const VERSIONS = { smc: 'SMC_DECIDE v1 (règles intactes)', fie: 'lot4.3', msie: 'lot4.4', confluence: 'lot5.1', decide2: 'lot5.2' };

  function lsGet(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } }

  /* Statut : fonction pure (testée). Ordre de priorité ci-dessus. */
  function statusOf(o) {
    if (o.riskOk === false) return 'BLOCKED';
    if (!o.smcOk) return o.smcSignal === 'ATTENDRE' ? 'HOLD' : 'INSUFFICIENT_DATA';
    if (o.conflRec === 'APPROVED_FOR_REVIEW') return 'APPROVED_FOR_REVIEW';
    if (o.conflRec === 'WAIT_CONFIRMATION') return 'WAIT_CONFIRMATION';
    if (o.conflRec === 'HOLD') return 'HOLD';
    return 'WAIT_CONFIRMATION';
  }

  /* Confiance décisionnelle : SMC 50 % + FIE 25 % + MSIE 25 %,
     −10 par divergence détectée, −10 si source partagée (double comptage). */
  function confidenceOf(la, confl) {
    const smcC = la && Number.isFinite(+la.conf) ? +la.conf : 0;
    const fieC = confl && confl.columns && /confiance (\d+)/.test(confl.columns.fie || '') ? +(/confiance (\d+)/.exec(confl.columns.fie)[1]) : 0;
    const msieC = confl ? confl.matrix.sentiment === 'UNCERTAIN' ? 0 : 100 : 0;
    let c = 0.5 * smcC + 0.25 * fieC + 0.25 * msieC;
    if (confl && confl.divergences && confl.divergences.length) c -= 10;
    if (confl && confl.correlated && confl.correlated.length) c -= 10;
    return Math.max(0, Math.min(100, Math.round(c)));
  }

  function conditionsOf(la) {
    const lv = la && la.lv;
    if (!lv || !Number.isFinite(lv.en) || !Number.isFinite(lv.sl) || !Number.isFinite(lv.tp)) {
      return { validation: ['retester la zone d\'entrée après une nouvelle analyse'], invalidation: ['niveaux inconnus — relancer une analyse'] };
    }
    const f = (x) => (Math.round(x * 1e5) / 1e5);
    return {
      validation: ['prix teste la zone d\'entrée ' + f(lv.en) + ' avec réaction (rejet, structure conservée)',
                   'contexte FIE/MSIE inchangé ou renforcé au moment de l\'entrée'],
      invalidation: ['rupture du SL ' + f(lv.sl) + ' (invalidation structurelle)',
                     'changement de régime (Risk-off ↔ Risk-on) ou divergence nouvelle avant l\'entrée'],
    };
  }

  async function buildRecord(symbol) {
    const la = W.lastAnalysis;
    const confl = W.SMC_CONFLUENCE ? await W.SMC_CONFLUENCE.compute(symbol) : null;
    const rec = confl ? confl.rec : 'WAIT_CONFIRMATION';
    const smcOk = !!(la && la.signal && la.signal !== 'ATTENDRE' && la.lv);
    let riskOk = null, blocks = [];
    try {
      if (W.SMC_RISKGUARD && typeof W.SMC_RISKGUARD.audit === 'function') {
        const ra = await W.SMC_RISKGUARD.audit({
          sym: symbol || (la && la.sym) || '', signal: la ? la.signal : '',
          entry: la && la.lv ? la.lv.en : null, sl: la && la.lv ? la.lv.sl : null, tp: la && la.lv ? la.lv.tp : null,
        });
        riskOk = !!ra.ok;
        blocks = (ra.blocks || []).map((b) => (b.code || '') + ': ' + (b.why || ''));
      }
    } catch (e) { riskOk = null; }
    const status = statusOf({ smcOk, smcSignal: la ? la.signal : '', riskOk, conflRec: rec });
    const cond = conditionsOf(la);
    return {
      ts: Date.now(), instrument: symbol || (la && la.sym) || '',
      status, direction: la && la.signal === 'ACHAT' ? 'ACHAT' : la && la.signal === 'VENTE' ? 'VENTE' : null,
      confluence: confl ? { label: confl.label, matrix: confl.matrix, correlated: confl.correlated, divergences: confl.divergences } : null,
      justification: confl ? [confl.label].concat(confl.correlated, confl.divergences) : ['confluence indisponible'],
      contradictions: confl && confl.divergences ? confl.divergences : [],
      validationConditions: cond.validation, invalidationConditions: cond.invalidation,
      decisionConfidence: confidenceOf(la, confl),
      risk: { riskguard: riskOk === null ? 'NON_CONSULTÉ (fail-open)' : riskOk ? 'PASS' : 'REFUSÉ', blocks },
      human: { approved: null, ts: null },
      engineVersions: Object.assign({}, VERSIONS, { observation: 'Phase 7 — mode observation, aucune exécution automatique' }),
    };
  }

  function history() { const h = lsGet(LS_KEY, []); return Array.isArray(h) ? h : []; }

  function saveRecord(rec) {
    const h = history();
    h.unshift(rec);
    lsSet(LS_KEY, h.slice(0, CAP));
    return rec;
  }

  function setHuman(ts, approved) {
    const h = history();
    for (const r of h) if (r.ts === ts && r.human.approved === null) { r.human = { approved: !!approved, ts: Date.now() }; break; }
    lsSet(LS_KEY, h);
  }

  const ST = {
    APPROVED_FOR_REVIEW: ['✅', 'var(--green,#22c55e)'], WAIT_CONFIRMATION: ['⏳', 'inherit'],
    HOLD: ['✋', 'inherit'], BLOCKED: ['⛔', 'var(--red,#ef4444)'],
    REJECTED: ['⛔', 'var(--red,#ef4444)'], INSUFFICIENT_DATA: ['⚪', 'inherit'],
  };

  async function refresh(outSel, symbol) {
    const out = typeof outSel === 'string' ? document.getElementById(outSel) : outSel;
    if (!out) return;
    out.innerHTML = '<div class="empty">Génération de la décision…</div>';
    try {
      const rec = saveRecord(await buildRecord(symbol));
      const [icon, color] = ST[rec.status] || ST.INSUFFICIENT_DATA;
      const hist = history().slice(0, 5).map((r) => {
        const dt = new Date(r.ts).toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
        const hm = r.human.approved === null ? '' : r.human.approved ? ' 👍' : ' 👎';
        return '<tr><th>' + dt + '</th><td>' + r.instrument + '</td><td>' + r.status + hm + '</td><td>' + r.decisionConfidence + ' %</td></tr>';
      }).join('');
      out.innerHTML = '<p style="margin:6px 0">Décision : <b style="color:' + color + ';font-size:1.1em">' + icon + ' ' + rec.status + '</b>' +
        (rec.direction ? ' · direction ' + rec.direction : '') + ' · confiance décisionnelle ' + rec.decisionConfidence + ' %</p>' +
        '<p class="hint">RiskGuard : ' + rec.risk.riskguard + (rec.risk.blocks.length ? ' — ' + rec.risk.blocks.join(' ; ') : '') + '</p>' +
        '<ul style="margin:6px 0;padding-left:18px"><li style="margin:2px 0">' + rec.justification.filter(Boolean).join('</li><li style="margin:2px 0">') + '</li></ul>' +
        '<p class="hint">✅ Valider si : ' + rec.validationConditions.join(' ; ') + '</p>' +
        '<p class="hint">❌ Invalider si : ' + rec.invalidationConditions.join(' ; ') + '</p>' +
        (rec.status === 'APPROVED_FOR_REVIEW'
          ? '<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" id="d2-ok">👍 Je valide (décision humaine)</button><button class="btn" id="d2-no">👎 Je rejette</button></div>'
          : '') +
        '<p class="hint">APPROVED_FOR_REVIEW n\'est pas une exécution : tu décides et tu passes l\'ordre en manuel sur MT5. Journal : ' + history().length + ' décision(s) conservée(s) · moteurs : ' + rec.engineVersions.smc + ' · ' + rec.engineVersions.observation + '</p>' +
        (hist ? '<div class="scroll"><table class="tbl"><tr><th>Quand</th><th>Instrument</th><th>Statut</th><th>Confiance</th></tr>' + hist + '</table></div>' : '');
      const okBtn = document.getElementById('d2-ok'), noBtn = document.getElementById('d2-no');
      if (okBtn) okBtn.addEventListener('click', () => { setHuman(rec.ts, true); refresh(outSel, symbol); });
      if (noBtn) noBtn.addEventListener('click', () => { setHuman(rec.ts, false); refresh(outSel, symbol); });
    } catch (e) {
      out.innerHTML = '<div class="empty">⛔ Décision indisponible (' + (e && e.message ? e.message : e) + ').</div>';
    }
  }

  function injectCard() {
    if (typeof document === 'undefined' || document.getElementById('d2-card')) return;
    const panel = document.getElementById('p-analyze');
    if (!panel) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'd2-card';
    card.innerHTML = `
      <h2>🧭 Decision Center (Final Decision Engine v2)</h2>
      <p class="hint">Vue 5 du CDC v2.0 : combine SMC (règles intactes) + confluence + RiskGuard prioritaire en un statut explicite (§20), journalisé et reproductible. Mode observation Phase 7 : rien n'est exécuté automatiquement.</p>
      <p class="hint"><label><input type="checkbox" id="d2-bg"> 🔎 Confirmation fondamentale + sentiment en arrière-plan (cartes FIE/MSIE/confluence masquées, les données continuent d'alimenter cette décision)</label></p>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" id="d2-run">🧭 Générer la décision</button></div>
      <div id="d2-out" style="margin-top:8px"><div class="empty">Lance une analyse SMC puis clique (FIE/MSIE depuis leurs caches).</div></div>`;
    const anchor = document.getElementById('confl-card');
    panel.insertBefore(card, anchor ? anchor.nextSibling : null);
    const bgBox = document.getElementById('d2-bg');
    try { bgBox.checked = (localStorage.getItem('smc_bg_confirm') || 'on') !== 'off'; } catch (e) { bgBox.checked = true; }
    bgBox.addEventListener('change', () => {
      try { localStorage.setItem('smc_bg_confirm', bgBox.checked ? 'on' : 'off'); } catch (e) { }
      if (W.toast) W.toast(bgBox.checked ? 'Confirmation en arrière-plan : cartes masquées au prochain démarrage' : 'Cartes FIE/MSIE/confluence affichées au prochain démarrage', 'ok', 4000);
    });
    document.getElementById('d2-run').addEventListener('click', () => {
      const sym = (document.getElementById('symbol') || {}).value || '';
      refresh('d2-out', sym);
    });
  }

  function boot() {
    if (typeof document === 'undefined') return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }
  boot();

  W.SMC_DECIDE2 = { statusOf, buildRecord, refresh, history, saveRecord, setHuman, confidenceOf };
  console.info('[SMC] Final Decision Engine v2 : statuts CDC 20, RiskGuard prioritaire, wrapper sans toucher aux règles SMC');
})();
