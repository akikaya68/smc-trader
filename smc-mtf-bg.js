/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · MULTI-TF EN ARRIÈRE-PLAN (mise en sommeil du dashboard)
   ---------------------------------------------------------------------------
   L'onglet « Multi-TF » (3 stratégies) est mis en sommeil : son panneau reste
   intact mais n'est plus accessible depuis la navigation. Ce module réutilise
   le même moteur (window.SMC_MTF) pour un seul usage utile : enrichir
   l'onglet ANALYSE, en arrière-plan et sans encombrer les autres affichages.

   Après chaque analyse SMC :
   - la hiérarchie H4 (biais) → H1 (structure) → M15 (confirmation) est
     recalculée silencieusement — même quand l'utilisateur n'analyse qu'en
     H1+M15, le biais H4 n'était pas visible ;
   - une seule ligne discrète est ajoutée au rapport : conforme / en désaccord
     / en conflit avec le signal affiché ;
   - le verdict est mis en cache 5 min par instrument et exposé à Agnes AI
     (window.__SMC_TREND_TEXT__) pour enrichir le second avis ;
   - toute erreur est silencieuse : jamais de blocage de l'Analyse.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.__SMC_MTF_BG__) return;
  W.__SMC_MTF_BG__ = true;

  const CACHE_TTL = 5 * 60000;
  const cache = new Map();
  const LABEL = { BULLISH: 'haussier', BEARISH: 'baissier', NEUTRAL: 'neutre' };

  /* Cœur pur : résume la hiérarchie et la confronte au signal (testable). */
  function summarize(res, signal) {
    const M = W.SMC_MTF;
    const biases = {
      H4: M ? M.biasOf(res && res.H4) : 'NO_DATA',
      H1: M ? M.biasOf(res && res.H1) : 'NO_DATA',
      M15: M ? M.biasOf(res && res.M15) : 'NO_DATA',
    };
    const wanted = signal === 'ACHAT' ? 'BULLISH' : signal === 'VENTE' ? 'BEARISH' : null;
    const dataOk = Object.values(biases).filter((b) => b !== 'NO_DATA').length;
    let verdict, note = '';
    if (!dataOk) {
      verdict = 'NO_DATA';
      note = 'données multi-TF indisponibles';
    } else if (W.SMC_MTF) {
      const rec = W.SMC_MTF.reconcile(biases.H4, biases.H1);
      verdict = rec.conflict ? 'CONFLICT' : rec.state;
      note = rec.note || '';
    }
    let alignment = null;
    if (verdict === 'BULLISH' || verdict === 'BEARISH') {
      alignment = wanted ? (verdict === wanted ? 'ALIGNED' : 'OPPOSED') : null;
    }
    const parts = ['H4', 'H1', 'M15'].map((tf) => tf + ' ' + (LABEL[biases[tf]] || biases[tf].toLowerCase()));
    const text = '🧭 Confluence multi-TF (arrière-plan) : ' + parts.join(' · ')
      + (verdict === 'NO_DATA' ? ' — ' + note
        : verdict === 'CONFLICT' ? ' — ⚠️ conflit de hiérarchie' + (note ? ' (' + note + ')' : '')
        : alignment === 'ALIGNED' ? ' — ✓ hiérarchie conforme au signal'
        : alignment === 'OPPOSED' ? ' — ⚠️ hiérarchie opposée au signal' : '');
    return { biases, verdict, alignment, text, trendText: parts.join(' · ') };
  }

  async function confluenceFor(symbol) {
    const hit = cache.get(symbol);
    if (hit && Date.now() - hit.at < CACHE_TTL) return hit.value;
    if (!W.SMC_MTF || typeof W.getCandles !== 'function') return null;
    const res = await W.SMC_MTF.loadRes(symbol, ['H4', 'H1', 'M15'], 200);
    const value = {
      biases: {
        H4: W.SMC_MTF.biasOf(res.H4),
        H1: W.SMC_MTF.biasOf(res.H1),
        M15: W.SMC_MTF.biasOf(res.M15),
      },
    };
    cache.set(symbol, { at: Date.now(), value });
    if (cache.size > 20) cache.delete(cache.keys().next().value);
    return value;
  }

  function box() { return typeof document !== 'undefined' ? document.getElementById('mtf-bg') : null; }
  function ensureBox() {
    const report = typeof document !== 'undefined' ? document.getElementById('report') : null;
    if (!report || box()) return box();
    const el = document.createElement('div');
    el.id = 'mtf-bg';
    el.className = 'hint';
    el.style.cssText = 'margin-top:6px;font-size:12px;opacity:.85';
    report.appendChild(el);
    return el;
  }

  async function refresh(symbol, signal) {
    const el = ensureBox();
    if (!el) return;
    try {
      const v = await confluenceFor(symbol);
      if (!v) { el.textContent = ''; return; }
      const s = summarize(
        { H4: { st: { trend: v.biases.H4 === 'BULLISH' ? 'bullish' : v.biases.H4 === 'BEARISH' ? 'bearish' : 'range' } },
          H1: { st: { trend: v.biases.H1 === 'BULLISH' ? 'bullish' : v.biases.H1 === 'BEARISH' ? 'bearish' : 'range' } },
          M15: { st: { trend: v.biases.M15 === 'BULLISH' ? 'bullish' : v.biases.M15 === 'BEARISH' ? 'bearish' : 'range' } } },
        signal,
      );
      el.textContent = s.text;
      W.__SMC_TREND_TEXT__ = s.trendText;
      W.__SMC_MTF_BG_LAST__ = { symbol, signal, at: Date.now(), verdict: s.verdict, alignment: s.alignment };
    } catch (e) { if (el) el.textContent = ''; }
  }

  /* La confluence suit le rapport d'analyse : renderReport est appelé par
     runAnalysis avec le symbole et le signal final. */
  function wrapRenderReport() {
    if (typeof W.renderReport !== 'function' || W.__SMC_MTF_BG_WRAP__) return;
    W.__SMC_MTF_BG_WRAP__ = true;
    const legacy = W.renderReport;
    W.renderReport = function (res, syn, lv, price, sym) {
      const out = legacy.apply(this, arguments);
      try { refresh(sym, syn && syn.signal); } catch (e) { }
      return out;
    };
  }

  function boot() {
    wrapRenderReport();
  }
  boot();

  W.SMC_MTF_BG = { summarize, confluenceFor, refresh, CACHE_TTL };
  console.info('[SMC] confluence multi-TF en arrière-plan (dashboard Multi-TF mis en sommeil)');
})();
