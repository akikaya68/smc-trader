/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · CONFLUENCE MULTI-INTELLIGENCE (lot 5.1 CDC v2.0)
   ---------------------------------------------------------------------------
   Confronte les trois intelligences SANS les modifier (directive 3) :

     FIE  → window.SMC_FUNDAMENTAL.biasOf()   (biais fondamental)
     MSIE → window.SMC_SENTIMENT.classify()   (sentiment/régime)
     SMC  → window.lastAnalysis               (décision technique existante)

   Matrice CDC §14 : confluence, divergence sentimentale, confirmation
   fondamentale absente, prudence renforcée. Recommandation AFFICHÉE
   (APPROVED_FOR_REVIEW etc. liés au moteur de décision = lot 5.2).

   ANTI DOUBLE COMPTAGE (CDC §14) : le VIX nourrit À LA FOIS le biais
   métaux (FIE) et le régime (MSIE). Si les deux moteurs « s'accordent »
   alors que le VIX est leur seul moteur commun, la confluence F×S est
   comptée comme UNE confirmation unique et signalée.

   HONNÊTETÉ : moteur absent → colonne INSUFFICIENT_DATA, jamais une
   opinion inventée. La confluence n'est pas un signal : RiskGuard et
   validation humaine restent prioritaires.
   API : window.SMC_CONFLUENCE { matrixLabel, mapSentiment, compute, refresh }
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_CONFLUENCE) return;

  /* Matrice pure (testée) : f,s ∈ {BULLISH,BEARISH,NEUTRAL,MIXED,UNCERTAIN,INSUFFICIENT_DATA}
     m ∈ {BULLISH,BEARISH,NEUTRAL,INSUFFICIENT_DATA} (SMC : ACHAT/VENTE/ATTENDRE). */
  function matrixLabel(f, s, m) {
    if (m === 'INSUFFICIENT_DATA') return { label: 'Analyse SMC manquante — lance une analyse d\'abord', rec: 'HOLD' };
    if (f === s && s === m && (f === 'BULLISH' || f === 'BEARISH')) {
      return { label: f === 'BULLISH' ? 'Confluence haussière' : 'Confluence baissière', rec: 'APPROVED_FOR_REVIEW' };
    }
    if ((f === 'BULLISH' && s === 'BEARISH') || (f === 'BEARISH' && s === 'BULLISH')) {
      return { label: 'Divergence sentimentale', rec: 'WAIT_CONFIRMATION' };
    }
    if (f === 'NEUTRAL' || f === 'MIXED') return { label: 'Confirmation fondamentale absente', rec: 'WAIT_CONFIRMATION' };
    if (f === 'INSUFFICIENT_DATA' || f === 'UNCERTAIN') return { label: 'Prudence renforcée (fondamental indisponible)', rec: 'WAIT_CONFIRMATION' };
    return { label: 'Sans confluence claire', rec: 'WAIT_CONFIRMATION' };
  }

  /* Sentiment → colonne directionnelle. Honnêteté : pour les non-métaux, un
     régime de risque n'est PAS une direction d'instrument (mapping complet
     au lot 5.2 avec le COT par instrument). */
  function mapSentiment(symbol, cls) {
    const metals = /^(XAU|XAG)USD$/i.test(String(symbol || '').replace(/[^A-Z]/gi, ''));
    const r = cls && cls.regime;
    if (metals && r === 'RISK_OFF') return { dir: 'BULLISH', why: 'Risk-off → refuges (or/argent)' };
    if (metals && r === 'RISK_ON') return { dir: 'BEARISH', why: 'Risk-on → refuges moins demandés' };
    if (r === 'MIXED') return { dir: 'MIXED', why: 'Signaux sentimentaux contradictoires' };
    return { dir: 'UNCERTAIN', why: metals ? 'régime incertain' : 'régime de risque ≠ direction de l\'instrument (COT à mapper, lot 5.2)' };
  }

  const COL_LABEL = {
    BULLISH: ['🟢 BULLISH', 'var(--green,#22c55e)'], BEARISH: ['🔴 BEARISH', 'var(--red,#ef4444)'],
    NEUTRAL: ['⚪ NEUTRAL', 'inherit'], MIXED: ['🤔 MIXED', 'inherit'],
    UNCERTAIN: ['⚪ incertain', 'inherit'], INSUFFICIENT_DATA: ['⚪ données insuffisantes', 'inherit'],
  };
  const REC_LABEL = {
    APPROVED_FOR_REVIEW: ['✅', 'var(--green,#22c55e)'], WAIT_CONFIRMATION: ['⏳', 'inherit'],
    HOLD: ['✋', 'inherit'], BLOCKED: ['⛔', 'var(--red,#ef4444)'], REJECTED: ['⛔', 'var(--red,#ef4444)'],
    INSUFFICIENT_DATA: ['⚪', 'inherit'],
  };

  /* Confluence complète : async (charge FIE/MSIE via leurs modules), lit
     window.lastAnalysis pour la colonne SMC. */
  async function compute(symbol) {
    const sym = String(symbol || (W.lastAnalysis && W.lastAnalysis.sym) ||
      ((typeof document !== 'undefined' && document.getElementById('symbol') || {}).value) || '').trim();
    const out = { symbol: sym, matrix: {}, columns: {}, label: '', rec: '', divergences: [], correlated: [] };

    const la = W.lastAnalysis;
    const sameSym = la && la.sym && sym && String(la.sym).toUpperCase().replace(/[^A-Z]/g, '') === sym.toUpperCase().replace(/[^A-Z]/g, '');
    const smcSignal = sameSym && la ? la.signal : null;
    out.matrix.smc = smcSignal === 'ACHAT' ? 'BULLISH' : smcSignal === 'VENTE' ? 'BEARISH' : smcSignal ? 'NEUTRAL' : 'INSUFFICIENT_DATA';
    out.columns.smc = smcSignal
      ? (smcSignal === 'ACHAT' ? '🟢 ACHAT' : smcSignal === 'VENTE' ? '🔴 VENTE' : '⚪ ATTENDRE') + ' (confiance ' + (la.conf || 0) + ' %)'
      : 'aucune analyse en cours';

    let fBias = 'INSUFFICIENT_DATA', fFactors = null, sCls = null;
    try {
      if (!W.SMC_FUNDAMENTAL) throw new Error('module FIE absent');
      const { payload } = await W.SMC_FUNDAMENTAL.loadData(sym);
      const b = W.SMC_FUNDAMENTAL.biasOf(sym, payload);
      fBias = b.bias; fFactors = b;
      out.columns.fie = b.bias + (b.score != null && b.bias !== 'INSUFFICIENT_DATA' ? ' (score ' + b.score + ', confiance ' + b.confidence + ' %)' : '') + ' — ' + (b.reason || '');
    } catch (e) { out.columns.fie = 'indisponible : ' + (e && e.message ? e.message : e); }
    out.matrix.fundamental = fBias;

    let sDir = 'UNCERTAIN', sWhy = 'module MSIE absent';
    try {
      if (!W.SMC_SENTIMENT) throw new Error('module MSIE absent');
      const { payload } = await W.SMC_SENTIMENT.loadData(sym);
      sCls = W.SMC_SENTIMENT.classify(sym, payload);
      const m = mapSentiment(sym, sCls);
      sDir = m.dir; sWhy = m.why;
      out.columns.msie = m.dir + ' — ' + m.why;
    } catch (e) { out.columns.msie = 'indisponible : ' + (e && e.message ? e.message : e); }
    out.matrix.sentiment = sDir;

    /* Anti double comptage : VIX commun aux deux moteurs. */
    const vixInFie = !!(fFactors && fFactors.factors && fFactors.factors.some((x) => x.includes('VIX')));
    const vixInMsie = !!(sCls && sCls.vixRegime && sCls.vixRegime !== 'UNCERTAIN');
    if (vixInFie && vixInMsie) {
      out.correlated.push('FRED:VIXCLS alimente le biais métaux (FIE) ET le régime (MSIE) — leur accord compte pour UNE confirmation, pas deux.');
    }

    const lab = matrixLabel(fBias, sDir, out.matrix.smc);
    out.label = lab.label; out.rec = lab.rec;

    if (lab.rec === 'APPROVED_FOR_REVIEW' && out.correlated.length) {
      out.rec = 'WAIT_CONFIRMATION';
      out.label += ' — confluence F×S réduite (source VIX partagée)';
    }
    const dirs = [fBias, sDir, out.matrix.smc];
    const agree = dirs.filter((d) => d === out.matrix.smc && out.matrix.smc !== 'NEUTRAL' && out.matrix.smc !== 'INSUFFICIENT_DATA').length;
    if (out.matrix.smc === 'BULLISH' || out.matrix.smc === 'BEARISH') {
      if (agree < 3) out.divergences.push('Moteurs en désaccord avec le SMC (' + agree + '/3 alignés, horizon court terme) — vérifier la fraîcheur des données.');
    }
    return out;
  }

  async function refresh(outSel, symbol) {
    const out = typeof outSel === 'string' ? document.getElementById(outSel) : outSel;
    if (!out) return;
    out.innerHTML = '<div class="empty">Confrontation des trois intelligences…</div>';
    try {
      const r = await compute(symbol);
      const col = (k) => { const [t, c] = COL_LABEL[r.matrix[k]] || COL_LABEL.UNCERTAIN; return '<b style="color:' + c + '">' + t + '</b>'; };
      const [ri, rc] = REC_LABEL[r.rec] || REC_LABEL.INSUFFICIENT_DATA;
      out.innerHTML = '<table class="tbl"><tr><th>FIE fondamental</th><td>' + col('fundamental') + '</td></tr>' +
        '<tr><th>MSIE sentiment</th><td>' + col('sentiment') + '</td></tr>' +
        '<tr><th>SMC technique</th><td>' + col('smc') + '</td></tr></table>' +
        '<p style="margin:8px 0">Synthèse : <b>' + r.label + '</b> · recommandation affichée : <b style="color:' + rc + '">' + ri + ' ' + r.rec + '</b></p>' +
        (r.columns.fie ? '<p class="hint">FIE : ' + r.columns.fie + '</p>' : '') +
        (r.columns.msie ? '<p class="hint">MSIE : ' + r.columns.msie + '</p>' : '') +
        (r.columns.smc ? '<p class="hint">SMC : ' + r.columns.smc + '</p>' : '') +
        (r.correlated.length ? '<p class="hint" style="color:var(--orange,#f59e0b)">🔗 ' + r.correlated.join(' ') + '</p>' : '') +
        (r.divergences.length ? '<p class="hint">⚖️ ' + r.divergences.join(' ') + '</p>' : '') +
        '<p class="hint">La confluence n\'est pas un signal et ne contourne jamais le RiskGuard. Les statuts liés au moteur de décision arrivent au lot 5.2 ; jusqu\'en Phase 7 tout reste en observation.</p>';
    } catch (e) {
      out.innerHTML = '<div class="empty">⛔ Confluence indisponible (' + (e && e.message ? e.message : e) + ').</div>';
    }
  }

  function injectCard() {
    if (typeof document === 'undefined' || document.getElementById('confl-card')) return;
    const panel = document.getElementById('p-analyze');
    if (!panel) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'confl-card';
    card.innerHTML = `
      <h2>🧩 Confluence multi-intelligence (FIE × MSIE × SMC)</h2>
      <p class="hint">Vue 4 du CDC v2.0 : les trois intelligences côte à côte, leurs divergences, la détection des sources partagées (anti double comptage). Lance d'abord une analyse SMC, puis charge FIE et MSIE.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" id="confl-run">🧩 Confronter les trois moteurs</button></div>
      <div id="confl-out" style="margin-top:8px"><div class="empty">Lance une analyse SMC, puis clique (FIE/MSIE chargées depuis leurs caches).</div></div>`;
    const anchor = document.getElementById('sent-card');
    panel.insertBefore(card, anchor ? anchor.nextSibling : null);
    document.getElementById('confl-run').addEventListener('click', () => {
      const sym = (document.getElementById('symbol') || {}).value || '';
      refresh('confl-out', sym);
    });
  }

  function boot() {
    if (typeof document === 'undefined') return;
    try { if ((localStorage.getItem('smc_bg_confirm') || 'on') !== 'off') return; } catch (e) { return; }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }
  boot();

  W.SMC_CONFLUENCE = { matrixLabel, mapSentiment, compute, refresh };
  console.info('[SMC] confluence multi-intelligence : matrice CDC 14, anti double comptage VIX, lecture seule des trois moteurs');
})();
