/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · SCREENER CASCADE (tous instruments, arrière-plan)
   ---------------------------------------------------------------------------
   Demande utilisateur : « backtest selon le projet, sélectionne les meilleurs,
   télécharge toutes les bougies en arrière-plan avec la méthode cascade 4. »

   Ce module réutilise EXCLUSIVEMENT les moteurs existants (aucune règle copiée) :
   - téléchargement : window.loadSeries (smc-backtest-mtf) → getCandles →
     file d'attente + cache + garde-fous Deriv (DERIV_GUARD) de index.html ;
   - backtest : SMC_CASCADE.runBacktest — les 4 styles (fond, swing, intraday,
     scalping) sur le même instrument, bougies partagées, coûts SMC_COSTS ;
   - dédoublonnage : SMC_CASCADE.dedupeBacktest (setups confirmés inter-styles).

   Le screener balaie tout le catalogue (DERIV_MAP), instrument par instrument,
   en arrière-plan : progression visible, bouton Stop, reprise après arrêt
   (résultats par instrument dans localStorage smc_screener_v1).

   HONNÊTETÉ (directives du projet) : un instrument avec < MIN_TRADES trades
   n'est pas classé « meilleur » — il est listé « échantillon insuffisant ».
   Aucune performance inventée : tout vient des trades simulés réels du moteur.
   API : window.SMC_SCREENER { start, stop, isRunning, aggregate, rankResults, reset, state }
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.__SMC_SCREENER__) return;
  W.__SMC_SCREENER__ = true;

  const LS_KEY = 'smc_screener_v1';
  const MIN_TRADES = 10;          // en dessous : échantillon insuffisant, pas de classement
  const BT_OPTS = { count: 1500, bal: 1000, riskPct: 1, minConf: 55, minRR: 2 };
  const PAUSE_MS = 300;           // respiration entre instruments (la file Deriv garde le rythme)

  function lsGet() { try { return JSON.parse(localStorage.getItem(LS_KEY)) || { done: {} }; } catch (e) { return { done: {} }; } }
  function lsSave(st) { try { localStorage.setItem(LS_KEY, JSON.stringify(st)); } catch (e) { } }

  let running = false;

  /* ── Cœur pur : agrégat d'un runBacktest (testable, sans SMC_CASCADE) ────── */
  function aggregate(res) {
    const per = {};
    let n = 0, totR = 0, wins = 0, gp = 0, gl = 0, bestStyle = null, bestR = -Infinity;
    const runs = (res && res.runs) || {};
    const tradesByStyle = (res && res.tradesByStyle) || {};
    for (const k of Object.keys(runs)) {
      const ts = (tradesByStyle[k] || []).filter((t) => t && Number.isFinite(+t.R));
      const w = ts.filter((t) => +t.R > 0);
      const s = {
        n: ts.length,
        wr: ts.length ? Math.round((100 * w.length) / ts.length) : 0,
        R: +ts.reduce((a, t) => a + +t.R, 0).toFixed(2),
        pf: null, final: Number.isFinite(+(runs[k] || {}).final) ? +(runs[k]).final.toFixed(2) : null,
      };
      const gpS = w.reduce((a, t) => a + +t.R, 0);
      const glS = -ts.filter((t) => +t.R <= 0).reduce((a, t) => a + +t.R, 0);
      s.pf = glS > 0 ? +(gpS / glS).toFixed(2) : (gpS > 0 ? '∞' : 0);
      per[k] = s;
      if (s.R > bestR) { bestR = s.R; bestStyle = k; }
    }
    for (const k of Object.keys(tradesByStyle)) {
      for (const t of tradesByStyle[k] || []) {
        if (!t || !Number.isFinite(+t.R)) continue;
        n++; totR += +t.R;
        if (+t.R > 0) { wins++; gp += +t.R; } else gl += -(+t.R);
      }
    }
    return {
      per, n, totR: +totR.toFixed(2),
      wr: n ? Math.round((100 * wins) / n) : 0,
      pf: gl > 0 ? +(gp / gl).toFixed(2) : (gp > 0 ? '∞' : 0),
      bestStyle,
      confirmed: (res && res.dedup && res.dedup.confirmedCount) || 0,
    };
  }

  /* ── Cœur pur : classement (testable) ────────────────────────────────────── */
  function rankResults(items) {
    const list = (items || []).filter((x) => x && x.agg && !x.agg.error);
    const ok = list.filter((x) => x.agg.n >= MIN_TRADES).sort((a, b) => b.agg.totR - a.agg.totR);
    const thin = list.filter((x) => x.agg.n < MIN_TRADES).sort((a, b) => b.agg.totR - a.agg.totR);
    return { best: ok, thin };
  }

  /* ── UI ───────────────────────────────────────────────────────────────────── */
  const $ = (id) => (W.document && W.document.getElementById(id)) || null;

  function label(sym) {
    try {
      const S = W.SMC_SYMBOLS;
      if (S && typeof S.symLabel === 'function') { const l = S.symLabel(sym); if (l) return l; }
      if (S && typeof S.friendly === 'function') { const f = S.friendly(sym); if (f) return f; }
    } catch (e) { }
    return sym;
  }

  function styleName(k) {
    try { return (W.SMC_CASCADE && W.SMC_CASCADE.styleLabel) ? W.SMC_CASCADE.styleLabel(k) : k; } catch (e) { return k; }
  }

  function render(st) {
    const out = $('sc-out');
    if (!out) return;
    const items = Object.keys(st.done || {})
      .filter((s) => !st.done[s].error)
      .map((s) => ({ sym: s, agg: st.done[s] }));
    const errs = Object.keys(st.done || {}).filter((s) => st.done[s].error);
    const { best, thin } = rankResults(items);
    const row = (sym, a, badge) =>
      '<tr><th>' + esc(label(sym)) + '</th><td>' + a.n + '</td><td>' + a.wr + ' %</td><td><b>' + a.totR + '</b></td><td>' +
      (a.pf === '∞' ? '∞' : a.pf) + '</td><td>' + (a.confirmed || 0) + '</td><td>' + esc(styleName(a.bestStyle) || '—') + (badge || '') + '</td></tr>';
    let html = '';
    if (best.length) {
      html += '<div class="scroll"><table class="tbl"><tr><th>Meilleurs instruments (≥ ' + MIN_TRADES + ' trades)</th><th>Trades</th><th>Réussite</th><th>Total R</th><th>PF</th><th>Confirmés</th><th>Meilleur style</th></tr>' +
        best.slice(0, 15).map((x) => row(x.sym, x.agg, x === best[0] ? ' 🥇' : '')).join('') + '</table></div>';
    } else {
      html += '<div class="empty">Aucun instrument avec ≥ ' + MIN_TRADES + ' trades pour l\'instant.</div>';
    }
    if (thin.length) {
      html += '<p class="hint">Échantillon insuffisant (non classés) : ' +
        thin.slice(0, 10).map((x) => esc(label(x.sym)) + ' (' + x.agg.n + ' tr, ' + x.agg.totR + ' R)').join(' · ') +
        (thin.length > 10 ? ' …' : '') + '</p>';
    }
    if (errs.length) html += '<p class="hint" style="color:var(--orange,#f59e0b)">Erreurs de données : ' + errs.map((s) => esc(label(s))).join(', ') + ' — relance pour réessayer.</p>';
    html += '<p class="hint">Total R = somme des R des 4 styles (risque 1 %/trade). « Confirmés » = trades où 2 styles au moins signalent le même setup (dédoublonnage cascade). Aucun de ces chiffres n\'est une promesse : backtest, marché réel différent.</p>';
    out.innerHTML = html;
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  function prog(txt) { const p = $('sc-prog'); if (p) p.textContent = txt; }

  /* Catalogue du screener : Deriv + synthétiques Welltrade quand la source
     active les route par le pont (Mix ou Welltrade — window.routeSource). */
  function catalog() {
    const syms = Object.keys((W.DERIV_MAP) || {});
    try {
      if (typeof W.routeSource === 'function' && W.routeSource('FX Vol 20') === 'welltrade' && Array.isArray(W.WT_SYMBOLS)) {
        for (const s of W.WT_SYMBOLS) if (syms.indexOf(s) < 0) syms.push(s);
      }
    } catch (e) { }
    return syms;
  }

  async function start() {
    if (running) return;
    const syms = catalog();
    if (!syms.length) { if (W.toast) W.toast('Catalogue Deriv indisponible (connexion ?)', 'err', 4000); return; }
    if (typeof W.loadSeries !== 'function') { if (W.toast) W.toast('Moteur de backtest indisponible', 'err', 4000); return; }
    const st = lsGet();
    st.done = st.done || {};
    const todo = syms.filter((s) => !st.done[s]);
    running = true;
    if (W.toast) W.toast(todo.length ? 'Screener : ' + todo.length + ' instrument(s) à traiter (arrière-plan)' : 'Screener : tout est déjà traité — Réinitialiser pour relancer', 'ok', 4000);
    let i = 0;
    for (const sym of todo) {
      if (!running) break;
      i++;
      prog('📡 ' + i + '/' + todo.length + ' · ' + label(sym) + ' : téléchargement des bougies + backtest cascade 4 styles…');
      try {
        const res = await W.SMC_CASCADE.runBacktest(sym, BT_OPTS);
        st.done[sym] = aggregate(res);
        let archived = 0;
        try {
          if (res.candles && W.SMC_DATASET && typeof W.SMC_DATASET.store === 'function') {
            const keys = [];
            for (const tf of Object.keys(res.candles)) {
              const r = W.SMC_DATASET.store(sym, tf, res.candles[tf]);
              if (r.ok) { archived++; keys.push(sym + '|' + tf); }
            }
            if (archived) st.done[sym].archived = archived;
            if (keys.length) st.keys = (st.keys || []).concat(keys);
          }
        } catch (e) { }
      } catch (e) {
        st.done[sym] = { error: String((e && e.message) || e) };
      }
      lsSave(st);
      render(st);
      await new Promise((r) => setTimeout(r, PAUSE_MS));
    }
    running = false;
    let cloudMsg = '';
    try {
      if (W.SMC_CLOUD_DATASET && typeof W.SMC_CLOUD_DATASET.push === 'function' && (st.keys || []).length) {
        const keys = st.keys; st.keys = []; lsSave(st);
        prog('☁️ Archivage cloud de ' + keys.length + ' série(s)…');
        const pr = await W.SMC_CLOUD_DATASET.push(keys);
        if (pr && pr.ok) cloudMsg = ' · ☁️ ' + keys.length + ' série(s) archivée(s) → Supabase';
        else { st.keys = (st.keys || []).concat(keys); lsSave(st); cloudMsg = ' · ☁️ cloud : ' + ((pr && pr.why) || 'indisponible'); }
      }
    } catch (e) { }
    prog((running === false && i >= todo.length ? '✅ Screener terminé : ' + Object.keys(st.done).length + ' instrument(s) traité(s).' : '⏸ Arrêté à ' + Object.keys(st.done).length + '/' + syms.length + ' — relance pour reprendre.') + cloudMsg);
    render(st);
  }

  function stop() {
    running = false;
    if (W.toast) W.toast('Screener : arrêt demandé (l\'instrument en cours se termine)', 'ok', 3000);
  }

  function reset() {
    if (running) { if (W.toast) W.toast('Arrête le screener avant de réinitialiser', 'err', 3000); return; }
    try { localStorage.removeItem(LS_KEY); } catch (e) { }
    render(lsGet());
    prog('Prêt.');
    if (W.toast) W.toast('Résultats du screener effacés', 'ok', 3000);
  }

  function injectCard() {
    if (typeof document === 'undefined' || document.getElementById('sc-card')) return;
    const panel = document.getElementById('p-backtest');
    if (!panel) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'sc-card';
    card.innerHTML = `
      <h2>🎯 Screener cascade — tous instruments (arrière-plan)</h2>
      <p class="hint">Balaie tout le catalogue en arrière-plan — Deriv, plus les synthétiques Welltrade quand la source active les route par le pont (Mix ou Welltrade) : télécharge les bougies (file d'attente + cache), fait tourner le backtest cascade 4 styles (Tendance de fond · Swing · Intraday · Scalping — même moteur que l'onglet Backtest, coûts inclus) puis classe les meilleurs instruments par Total R. Les bougies téléchargées sont archivées dans le jeu figé (IndexedDB) puis poussées vers Supabase si le cloud est connecté (Réglages → Cloud) — le 2e passage du screener est ainsi quasi instantané. Reprend où il s'est arrêté ; tu peux continuer à utiliser l'app pendant qu'il tourne.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn" id="sc-run">🚀 Lancer le screener</button>
        <button class="btn" id="sc-stop">⏸ Stop</button>
        <button class="btn" id="sc-reset">🧹 Réinitialiser</button>
      </div>
      <p class="hint" id="sc-prog">Prêt. Réglages du scan : 1 500 bougies de base · risque 1 % · conf min 55 % · R/R min 2.</p>
      <div id="sc-out" style="margin-top:8px"><div class="empty">Lance le screener pour classer les instruments.</div></div>`;
    const anchor = document.getElementById('bt-cascade');
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(card, anchor.nextSibling);
    else panel.appendChild(card);
    document.getElementById('sc-run').addEventListener('click', () => { start(); });
    document.getElementById('sc-stop').addEventListener('click', () => { stop(); });
    document.getElementById('sc-reset').addEventListener('click', () => { reset(); });
    render(lsGet());
  }

  function boot() {
    if (typeof document === 'undefined') return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }
  boot();

  W.SMC_SCREENER = { start, stop, isRunning: () => running, aggregate, rankResults, reset, state: lsGet, MIN_TRADES, BT_OPTS };
  console.info('[SMC] Screener cascade : catalogue Deriv en arrière-plan, backtest 4 styles, classement Total R');
})();
