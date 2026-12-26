/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · MSIE — MARKET SENTIMENT INTELLIGENCE (lot 4.4 CDC v2.0)
   ---------------------------------------------------------------------------
   Affiche les faits de sentiment relais par TON pont (/api/sentiment :
   CFTC COT hebdomadaire + VIX FRED) et produit une classification
   PROVISOIRE 100 % explicable, sans jamais la confondre avec la direction :

     - Positionnement COT : percentile du net non-commercial sur ~60
       rapports (> 80 = extrême haussier = foule côté achat ; < 20 =
       extrême baissier). Extrême ≠ signal de retournement : c'est un
       avertissement de foule.
     - Régime de risque par le VIX : > 25 = RISK_OFF (stress) ; < 15 =
       marché calme ; entre = NORMAL. Le VIX mesure les options S&P 500,
       pas la peur universelle (CDC 9.1).

   Règles de trois séparées (CDC 12) :
     marché (régime observé) / données (fraîcheur, décalage COT) /
     interprétation (part des sources disponibles).
   HONNÊTETÉ : instrument hors couverture COT (synthétiques Deriv…) ou
   clé FRED absente → INSUFFICIENT_DATA avec raison. Jamais d'invention.
   API : window.SMC_SENTIMENT { classify, refresh }
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_SENTIMENT) return;

  const LS_KEY = 'smc_sent_cache';
  const TTL = 15 * 60 * 1000;
  const COT_EXTREME_HIGH = 80, COT_EXTREME_LOW = 20, VIX_STRESS = 25, VIX_CALM = 15;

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
    const r = await fetch(base + '/api/sentiment?symbol=' + encodeURIComponent(symbol || ''), { mode: 'cors' });
    if (!r.ok) throw new Error('pont HTTP ' + r.status);
    const body = await r.json();
    if (!body || !body.sources) throw new Error('réponse inattendue');
    saveState({ at: Date.now(), payload: body });
    return { payload: body, from: 'pont' };
  }

  /* Classification provisoire : positionnement + régime, chacun expliqué.
     Renvoie { positioning, vixRegime, regime, dataConfidence, explanations[] }. */
  function classify(symbol, payload) {
    const out = { positioning: { label: 'INSUFFICIENT_DATA', extreme: false },
                  vixRegime: 'UNCERTAIN', regime: 'UNCERTAIN',
                  dataConfidence: 0, explanations: [] };
    const s = (payload && payload.sources) || {};
    const cot = s.cot || {}, vix = s.vix || {};
    const okSources = [];
    if (cot.status === 'ok') {
      okSources.push('cot');
      const p = cot.percentile;
      if (typeof p === 'number') {
        if (p > COT_EXTREME_HIGH) {
          out.positioning = { label: 'EXTRÊME HAUT (' + p + 'e percentile)', extreme: true };
          out.explanations.push('👥 Foule massivement acheteuse (' + p + 'e percentile sur ' + cot.weeks + ' rapports) : extrême ≠ retournement — avertissement de risque de foule.');
        } else if (p < COT_EXTREME_LOW) {
          out.positioning = { label: 'EXTRÊME BAS (' + p + 'e percentile)', extreme: true };
          out.explanations.push('👥 Foule massivement vendeuse (' + p + 'e percentile) : avertissement de risque de foule.');
        } else {
          out.positioning = { label: 'MODÉRÉ (' + p + 'e percentile)', extreme: false };
          out.explanations.push('👥 Positionnement sans extrême (' + p + 'e percentile).');
        }
        if (typeof cot.change === 'number') {
          out.explanations.push('📈 Changement hebdo du net : ' + (cot.change > 0 ? '+' : '') + cot.change +
            ' (positions de référence du mardi, publiées le vendredi — donnée décalée).');
        }
      } else {
        out.explanations.push('👥 COT disponible mais percentile non calculable.');
      }
    } else {
      out.explanations.push('⚪ COT indisponible : ' + (cot.reason || 'raison inconnue'));
    }
    if (vix.status === 'ok') {
      okSources.push('vix');
      if (vix.value > VIX_STRESS) {
        out.vixRegime = 'RISK_OFF';
        out.explanations.push('😨 VIX ' + vix.value + ' > ' + VIX_STRESS + ' : stress → RISK_OFF (prudence sur les actifs risqués).');
      } else if (vix.value < VIX_CALM) {
        out.vixRegime = 'CALM';
        out.explanations.push('😌 VIX ' + vix.value + ' < ' + VIX_CALM + ' : marché calme.');
      } else {
        out.vixRegime = 'NORMAL';
        out.explanations.push('😐 VIX ' + vix.value + ' : sans extrême.');
      }
    } else {
      out.explanations.push('⚪ VIX indisponible : ' + (vix.reason || 'raison inconnue'));
    }
    out.dataConfidence = Math.round((100 * okSources.length) / 2);
    if (out.vixRegime === 'RISK_OFF' || out.positioning.extreme && out.vixRegime === 'RISK_OFF') out.regime = 'RISK_OFF';
    else if (out.vixRegime === 'CALM' && !out.positioning.extreme) out.regime = 'RISK_ON';
    else if (out.positioning.extreme || out.vixRegime === 'NORMAL') out.regime = 'MIXED';
    else out.regime = 'UNCERTAIN';
    return out;
  }

  const REGIME_LABEL = {
    RISK_OFF: ['😨', 'var(--red,#ef4444)'], RISK_ON: ['😌', 'var(--green,#22c55e)'],
    MIXED: ['🤔', 'inherit'], UNCERTAIN: ['⚪', 'inherit'],
  };

  async function refresh(outSel, symbol) {
    const out = typeof outSel === 'string' ? document.getElementById(outSel) : outSel;
    if (!out) return;
    out.innerHTML = '<div class="empty">Chargement du sentiment…</div>';
    try {
      const { payload, from } = await loadData(symbol);
      const c = classify(symbol, payload);
      const [icon, color] = REGIME_LABEL[c.regime] || REGIME_LABEL.UNCERTAIN;
      const cot = payload.sources.cot || {};
      const vix = payload.sources.vix || {};
      out.innerHTML = '<p class="hint" style="margin:4px 0">CFTC COT + VIX (FRED) · via ' + (from === 'cache' ? 'cache local' : 'ton pont') + '</p>' +
        '<p>Régime provisoire : <b style="color:' + color + '">' + icon + ' ' + c.regime + '</b> · positionnement : ' + c.positioning.label +
        ' · confiance données ' + c.dataConfidence + ' %</p>' +
        (cot.status === 'ok'
          ? '<p class="hint">' + cot.contract + ' — net non-commercial : <b>' + cot.latest.net + '</b> (' + cot.weeks + ' rapports)</p>'
          : '') +
        (vix.status === 'ok'
          ? '<p class="hint">VIX : <b>' + vix.value + '</b> (' + vix.date + ') — mesure les options S&P 500, pas la peur universelle.</p>'
          : '') +
        (c.explanations.length
          ? '<ul style="margin:6px 0;padding-left:18px"><li style="margin:2px 0">' + c.explanations.join('</li><li style="margin:2px 0">') + '</li></ul>'
          : '') +
        '<p class="hint">Sentiment ≠ direction du prix ; confiance du marché ≠ fiabilité du signal (CDC 12). Cette carte n\'invente rien : source manquante = donnée marquée indisponible. L\'analyse SMC et le RiskGuard restent prioritaires.</p>';
    } catch (e) {
      out.innerHTML = '<div class="empty">⛔ Sentiment indisponible (' + (e && e.message ? e.message : e) +
        '). Lance ton pont PC (bouton 🖥️ dans Réglages) — COT et VIX passent par lui.</div>';
    }
  }

  function injectCard() {
    if (typeof document === 'undefined' || document.getElementById('sent-card')) return;
    const panel = document.getElementById('p-analyze');
    if (!panel) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'sent-card';
    card.innerHTML = `
      <h2>📊 Sentiment — positionnement & peur (MSIE)</h2>
      <p class="hint">Positionnement hebdomadaire CFTC (foule non-commerciale, percentile sur ~60 rapports) et VIX (stress). Régime provisoire Risk-on/off, explications facteur par facteur. Les synthétiques Deriv ne sont pas couverts par le COT : ce sera marqué honnêtement.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" id="sent-run">📊 Voir le sentiment</button></div>
      <div id="sent-out" style="margin-top:8px"><div class="empty">Clique pour charger (pont, cache 15 min).</div></div>`;
    const anchor = document.getElementById('fund-card');
    panel.insertBefore(card, anchor ? anchor.nextSibling : null);
    document.getElementById('sent-run').addEventListener('click', () => {
      const sym = (document.getElementById('symbol') || {}).value || '';
      refresh('sent-out', sym);
    });
  }

  function boot() {
    if (typeof document === 'undefined') return;
    try { if ((localStorage.getItem('smc_bg_confirm') || 'on') !== 'off') return; } catch (e) { return; }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }
  boot();

  W.SMC_SENTIMENT = { classify, refresh, loadData };
  console.info('[SMC] MSIE sentiment : COT + VIX relais pont, régime provisoire explicable, rien d inventé');
})();
