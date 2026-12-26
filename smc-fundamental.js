/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · FIE — FUNDAMENTAL INTELLIGENCE (lot 4.3 CDC v2.0)
   ---------------------------------------------------------------------------
   Affiche les faits fondamentaux relais par TON pont (/api/fundamental :
   FRED + ECB, cache serveur 1 h / 6 h) et calcule un BIAIS MÉTAUX
   (XAUUSD / XAGUSD) à 3 facteurs 100 % explicables :

     1. Taux réel US 10 ans (TIPS, DFII10) : l'or ne rapporte rien —
        un taux réel faible (< 1,25 %) rend l'or attractif, un taux réel
        élevé (> 2,25 %) le pénalise.
     2. Pente de courbe 10y-2y (T10Y2Y) : courbe inversée (< 0) = peur de
        récession = demande de valeurs refuges → haussier or.
     3. VIX (clôture, FRED VIXCLS) : > 25 = stress → refuges → haussier or.

   Score = 50 + 12 × (facteurs haussiers) − 12 × (facteurs baissiers).
   BULLISH ≥ 62 · BEARISH ≤ 38 · sinon NEUTRAL. Confiance = part des
   3 facteurs disponibles. Périmé = facteur neutralisé, jamais compté.

   HONNÊTETÉ : biais EURUSD etc. → INSUFFICIENT_DATA tant que les taux
   BCE/BOE ne sont pas intégrés (lot suivant). Le biais est du CONTEXTE,
   pas un signal : jamais une décision d'entrée.
   API : window.SMC_FUNDAMENTAL { biasOf, refresh }
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_FUNDAMENTAL) return;

  const LS_KEY = 'smc_fund_cache';
  const TTL = 10 * 60 * 1000;
  const RY_BULL = 1.25, RY_BEAR = 2.25, VIX_STRESS = 25, CURVE_INVERTED = 0, CURVE_STEEP = 2.0;

  const ROWS = [
    ['DGS2', 'Rendement US 2 ans'],
    ['DGS10', 'Rendement US 10 ans'],
    ['T10Y2Y', 'Pente 10y − 2y'],
    ['DFII10', 'Taux réel US 10 ans (TIPS)'],
    ['VIXCLS', 'VIX (clôture)'],
    ['FEDFUNDS', 'Taux directeur FED'],
    ['UNRATE', 'Chômage US'],
    ['CPIAUCSL', 'CPI US (indice)'],
  ];

  function state() { try { return JSON.parse(localStorage.getItem(LS_KEY)) || {}; } catch (e) { return {}; } }
  function saveState(st) { try { localStorage.setItem(LS_KEY, JSON.stringify(st)); } catch (e) { } }

  function bridgeUrl() {
    try {
      const auto = localStorage.getItem('smc_wt_url_auto');
      const saved = localStorage.getItem('smc_wt_url');
      return String(auto || saved || '').trim().replace(/\/+$/, '');
    } catch (e) { return ''; }
  }

  async function loadData(symbol, opts) {
    opts = opts || {};
    const cached = state();
    if (!opts.force && cached.at && cached.payload && Date.now() - cached.at < TTL) {
      return { payload: cached.payload, from: 'cache' };
    }
    const base = bridgeUrl();
    if (!base) throw new Error('pont non configuré (Réglages → 🖥️)');
    const r = await fetch(base + '/api/fundamental?symbol=' + encodeURIComponent(symbol || ''), { mode: 'cors' });
    if (!r.ok) throw new Error('pont HTTP ' + r.status);
    const body = await r.json();
    if (!body || !body.sources) throw new Error('réponse inattendue');
    saveState({ at: Date.now(), payload: body });
    return { payload: body, from: 'pont' };
  }

  function fmt(s) {
    if (!s || s.status !== 'ok' || s.value == null) return '—';
    return s.value + (s.unit === '%' ? ' %' : '') + (s.stale ? ' (périmé)' : '');
  }

  /* Biais forex : conviction USD à 3 facteurs (taux réel, stress VIX, politique Fed),
     direction selon le côté USD de la paire. Paires sans USD → INSUFFICIENT_DATA honnête. */
  const FX_MAJOR = /^(EUR|GBP|AUD|NZD)USD$|^USD(JPY|CHF|CAD)$/;
  function fxBiasOf(sym, payload, out) {
    const m = FX_MAJOR.exec(sym);
    if (!m) {
      out.reason = 'biais ' + (sym || '—') + ' : paire sans USD ou inconnue — conviction inter-devises non calculable avec les faits disponibles';
      return out;
    }
    const ser = (payload && payload.sources && payload.sources.fred && payload.sources.fred.series) || {};
    const ry = ser.DFII10, vix = ser.VIXCLS, ff = ser.FEDFUNDS;
    const ok = (s) => s && s.status === 'ok' && typeof s.value === 'number' && !s.stale;
    const avail = [ry, vix, ff].filter(ok).length;
    out.confidence = Math.round((100 * avail) / 3);
    if (avail < 2) { out.reason = 'données insuffisantes (' + avail + '/3 facteurs USD disponibles)'; return out; }
    let bull = 0, bear = 0;
    if (ok(ry)) {
      if (ry.value > RY_BEAR) { out.factors.push('🔴 Taux réel US ' + ry.value + ' % > ' + RY_BEAR + ' % : détenir du USD rémunère → dollar attractif'); bull++; }
      else if (ry.value < RY_BULL) { out.factors.push('🟢 Taux réel US ' + ry.value + ' % < ' + RY_BULL + ' % : rendement USD sacrifié → dollar moins demandé'); bear++; }
      else out.factors.push('⚪ Taux réel US ' + ry.value + ' % : zone neutre pour le dollar');
    } else out.factors.push('⚪ Taux réel indisponible/périmé : facteur neutralisé');
    if (ok(vix)) {
      if (vix.value > VIX_STRESS) { out.factors.push('🔴 VIX ' + vix.value + ' > ' + VIX_STRESS + ' : stress → demande de USD (risk-off)'); bull++; }
      else out.factors.push('⚪ VIX ' + vix.value + ' : pas de stress de marché');
    } else out.factors.push('⚪ VIX indisponible/périmé : facteur neutralisé');
    if (ok(ff)) {
      if (ff.value >= 3) { out.factors.push('🔴 FEDFUNDS ' + ff.value + ' % ≥ 3 % : politique restrictive → soutien USD'); bull++; }
      else if (ff.value < 1) { out.factors.push('🟢 FEDFUNDS ' + ff.value + ' % < 1 % : politique accommodante → USD affaibli'); bear++; }
      else out.factors.push('⚪ FEDFUNDS ' + ff.value + ' % : zone neutre');
    } else out.factors.push('⚪ FEDFUNDS indisponible/périmé : facteur neutralisé');
    const usdScore = 50 + 12 * bull - 12 * bear;
    const usdIsBase = sym.indexOf('USD') === 0;
    out.score = usdIsBase ? usdScore : 100 - usdScore;
    out.bias = out.score >= 62 ? 'BULLISH' : out.score <= 38 ? 'BEARISH' : 'NEUTRAL';
    out.factors.push('💵 Conviction USD ' + (usdScore >= 62 ? 'haussière' : usdScore <= 38 ? 'baissière' : 'neutre') + ' → ' +
      (usdIsBase ? 'USD en base : la paire suit le dollar' : 'USD en cote : la paire reflète le dollar à l\'inverse'));
    return out;
  }

  /* Biais métaux : 3 facteurs explicables, score, confiance. */
  function biasOf(symbol, payload) {
    const sym = String(symbol || '').toUpperCase().replace(/[^A-Z]/g, '');
    const out = { bias: 'INSUFFICIENT_DATA', score: 50, confidence: 0, factors: [] };
    if (!/^(XAU|XAG)USD$/.test(sym)) return fxBiasOf(sym, payload, out);
    const ser = (payload && payload.sources && payload.sources.fred && payload.sources.fred.series) || {};
    const ry = ser.DFII10, curve = ser.T10Y2Y, vix = ser.VIXCLS;
    const ok = (s) => s && s.status === 'ok' && typeof s.value === 'number' && !s.stale;
    const avail = [ry, curve, vix].filter(ok).length;
    out.confidence = Math.round((100 * avail) / 3);
    if (avail < 2) { out.reason = 'données insuffisantes (' + avail + '/3 facteurs disponibles)'; return out; }
    let bull = 0, bear = 0;
    if (ok(ry)) {
      if (ry.value < RY_BULL) { out.factors.push('🟢 Taux réel ' + ry.value + ' % < ' + RY_BULL + ' % : rendement sacrifié faible → or attractif'); bull++; }
      else if (ry.value > RY_BEAR) { out.factors.push('🔴 Taux réel ' + ry.value + ' % > ' + RY_BEAR + ' % : détenir de l\'or coûte cher'); bear++; }
      else out.factors.push('⚪ Taux réel ' + ry.value + ' % : zone neutre');
    } else out.factors.push('⚪ Taux réel indisponible/périmé : facteur neutralisé');
    if (ok(curve)) {
      if (curve.value < CURVE_INVERTED) { out.factors.push('🟢 Courbe inversée (' + curve.value + ' %) : peur de récession → refuges'); bull++; }
      else if (curve.value > CURVE_STEEP) { out.factors.push('🔴 Courbe forte (' + curve.value + ' %) : croissance soutenue → refuges moins demandés'); bear++; }
      else out.factors.push('⚪ Pente ' + curve.value + ' % : ni inversion ni excès');
    } else out.factors.push('⚪ Courbe indisponible/périmée : facteur neutralisé');
    if (ok(vix)) {
      if (vix.value > VIX_STRESS) { out.factors.push('🟢 VIX ' + vix.value + ' > ' + VIX_STRESS + ' : stress → refuges'); bull++; }
      else out.factors.push('⚪ VIX ' + vix.value + ' : pas de stress de marché');
    } else out.factors.push('⚪ VIX indisponible/périmé : facteur neutralisé');
    out.score = 50 + 12 * bull - 12 * bear;
    out.bias = out.score >= 62 ? 'BULLISH' : out.score <= 38 ? 'BEARISH' : 'NEUTRAL';
    return out;
  }

  const BIAS_LABEL = {
    BULLISH: ['🟢', 'var(--green,#22c55e)'],
    BEARISH: ['🔴', 'var(--red,#ef4444)'],
    NEUTRAL: ['⚪', 'inherit'],
    INSUFFICIENT_DATA: ['⚪', 'inherit'],
  };

  function renderTable(payload) {
    const ser = (payload.sources && payload.sources.fred && payload.sources.fred.series) || {};
    const rows = ROWS.map(([id, label]) => {
      const s = ser[id] || {};
      return '<tr><th>' + label + '</th><td>' + fmt(s) + '</td><td>' + (s.date || '—') + '</td></tr>';
    }).join('');
    const ecb = (payload.sources && payload.sources.ecb && payload.sources.ecb.rates) || {};
    const eLine = Object.keys(ecb).map((c) => c + ' ' + (ecb[c].status === 'ok' ? ecb[c].rate : '—')).join(' · ');
    return '<div class="scroll"><table class="tbl"><tr><th>Indicateur (FRED)</th><th>Valeur</th><th>Date</th></tr>' + rows + '</table></div>' +
      (eLine ? '<p class="hint">ECB taux de référence EUR : ' + eLine + '</p>' : '');
  }

  async function refresh(outSel, symbol) {
    const out = typeof outSel === 'string' ? document.getElementById(outSel) : outSel;
    if (!out) return;
    out.innerHTML = '<div class="empty">Chargement du fondamental…</div>';
    try {
      const { payload, from } = await loadData(symbol);
      const b = biasOf(symbol, payload);
      const [icon, color] = BIAS_LABEL[b.bias] || BIAS_LABEL.INSUFFICIENT_DATA;
      const verdict = b.bias === 'INSUFFICIENT_DATA'
        ? '<p class="hint">Biais : non calculé — ' + (b.reason || '') + '</p>'
        : '<p>Biais métaux : <b style="color:' + color + '">' + icon + ' ' + b.bias + '</b> · score ' + b.score +
          '/100 · confiance ' + b.confidence + ' %</p>';
      out.innerHTML = '<p class="hint" style="margin:4px 0">Sources FRED + ECB · via ' + (from === 'cache' ? 'cache local' : 'ton pont') + '</p>' +
        verdict +
        (b.factors && b.factors.length ? '<ul style="margin:6px 0;padding-left:18px"><li style="margin:2px 0">' + b.factors.join('</li><li style="margin:2px 0">') + '</li></ul>' : '') +
        renderTable(payload) +
        '<p class="hint">Biais = contexte, pas un signal. Aucune décision d\'entrée ne se prend sur cette carte seule — le RiskGuard et ton analyse SMC restent prioritaires.</p>';
    } catch (e) {
      out.innerHTML = '<div class="empty">⛔ Fondamental indisponible (' + (e && e.message ? e.message : e) +
        '). Lance ton pont PC (bouton 🖥️ dans Réglages) — les données FRED/ECB passent par lui.</div>';
    }
  }

  function injectCard() {
    if (typeof document === 'undefined' || document.getElementById('fund-card')) return;
    const panel = document.getElementById('p-analyze');
    if (!panel) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'fund-card';
    card.innerHTML = `
      <h2>🏛️ Fondamental — biais macro (FIE)</h2>
      <p class="hint">Premier lot du moteur fondamental : taux réels, courbe des taux, VIX, macro US (FRED) et taux de change de référence EUR (ECB), relais par ton pont. Biais métaux calculé à 3 facteurs explicables ; les autres instruments suivront (taux BCE/BOE).</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" id="fund-run">🏛️ Voir le biais fondamental</button></div>
      <div id="fund-out" style="margin-top:8px"><div class="empty">Clique pour charger (pont, cache 10 min).</div></div>`;
    const anchor = document.getElementById('news-card');
    panel.insertBefore(card, anchor ? anchor : panel.firstChild);
    document.getElementById('fund-run').addEventListener('click', () => {
      const sym = (document.getElementById('symbol') || {}).value || '';
      refresh('fund-out', sym);
    });
  }

  /* Mode arrière-plan (smc_bg_confirm, défaut ON) : la confirmation fondamentale
     reste disponible pour la confluence et le Decision Center, sans carte affichée. */
  function bgOn() {
    try { return (localStorage.getItem('smc_bg_confirm') || 'on') !== 'off'; } catch (e) { return true; }
  }

  function boot() {
    if (typeof document === 'undefined') return;
    if (bgOn()) return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }
  boot();

  W.SMC_FUNDAMENTAL = { biasOf, refresh, loadData };
  console.info('[SMC] FIE fondamental : faits FRED/ECB relais pont, biais métaux 3 facteurs explicables');
})();
