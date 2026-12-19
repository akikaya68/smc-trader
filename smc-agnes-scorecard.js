/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · AGNES AI — SCORECARD (le filtre Agnes sert-il ?)
   ---------------------------------------------------------------------------
   Quand le garde-fou bloque un signal (Agnes CRITICAL/INSUFFICIENT_DATA ou
   corrélation contredite), personne ne vérifie JAMAIS si c'était la bonne
   décision. La scorecard comble ce trou : chaque signal bloqué est suivi en
   FANTÔME sur les bougies suivantes — comme s'il avait été pris — et son
   résultat est comparé à ce que le filtre a décidé.

   PRUDENCE MÉTHODOLOGIQUE :
   - replay pessimiste : si le SL et le TP sont touchés dans la même bougie,
     la sortie est comptée comme PERDANTE (règle identique au backtest) ;
   - sous 20 signaux fantômes évalués, aucun verdict — échantillon insuffisant ;
   - un résultat ne prouve pas la causalité : Agnes bloque sur des critères
     contextuels que le replay ne reproduit pas. La scorecard mesure une
     TENDANCE, pas une vérité.

   API : window.AGNES_SCORECARD { recordBlocked, evaluateAll, summary, reset }
   Dépend : window.getCandles (bougies Deriv/Twelve Data).
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.AGNES_SCORECARD) return;

  const KEY = 'smc_agnes_ghosts';
  const MIN_EVALUATED = 20;
  const CAP_EVALUATED = 500;
  const CAP_PENDING = 200;
  const EVERY_MS = 5 * 60e3;

  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || { pending: [], evaluated: [] }; } catch (e) { return { pending: [], evaluated: [] }; } };
  const save = (st) => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { } };

  /* Enregistre un signal bloqué comme trade fantôme (données complètes requises). */
  function recordBlocked(s, why) {
    if (!s) return false;
    const en = +s.en, sl = +s.sl, tp = +s.tp;
    const risk = Math.abs(en - sl);
    if (!Number.isFinite(en) || !Number.isFinite(sl) || !Number.isFinite(tp) || !(risk > 0)) return false;
    const st = load();
    st.pending.push({
      ts: Date.now(), sym: String(s.sym || ''), signal: String(s.signal || ''),
      en, sl, tp, tf: s.tf || null, source: s.source || null,
      reason: String(why || '').slice(0, 200),
    });
    if (st.pending.length > CAP_PENDING) st.pending = st.pending.slice(-CAP_PENDING);
    save(st);
    return true;
  }

  /* Pur : rejoue un fantôme sur des bougies fermées triées (règle pessimiste).
     Retourne { status: 'evaluated', r, result } | { status: 'pending' } |
     { status: 'skip' } (données insuffisantes). */
  function evaluateGhost(g, candles) {
    const dir = /ACHAT/.test(g.signal) ? 1 : -1;
    const entry = +g.en, sl = +g.sl, tp = +g.tp;
    const risk = Math.abs(entry - sl);
    if (!(risk > 0) || !Array.isArray(candles) || !candles.length) return { status: 'skip' };
    const bars = candles.filter((b) => b && Number.isFinite(+b.time) && +b.time >= Math.floor(g.ts / 1000));
    if (!bars.length) return { status: 'pending' };
    const rr = Math.abs(tp - entry) / risk;
    let filled = false;
    for (const b of bars) {
      if (!filled) {
        const touched = dir > 0 ? b.low <= entry : b.high >= entry;
        if (!touched) continue;
        filled = true;
        const stopHit = dir > 0 ? b.low <= sl : b.high >= sl;
        if (stopHit) return { status: 'evaluated', r: -1, result: 'sl' };
        continue;
      }
      const stopHit = dir > 0 ? b.low <= sl : b.high >= sl;
      const tpHit = dir > 0 ? b.high >= tp : b.low <= tp;
      if (stopHit) return { status: 'evaluated', r: -1, result: 'sl' };
      if (tpHit) return { status: 'evaluated', r: Math.round(rr * 1000) / 1000, result: 'tp' };
    }
    return { status: 'pending' };
  }

  /* Pur : résumé de la scorecard. */
  function scorecardSummary(ghosts) {
    const st = ghosts || { pending: [], evaluated: [] };
    const ev = st.evaluated || [];
    const sumR = ev.reduce((s, g) => s + (+g.r || 0), 0);
    const wins = ev.filter((g) => +g.r > 0).length;
    const byReason = {};
    for (const g of ev.concat(st.pending || [])) {
      const k = /corrélation/i.test(g.reason || '') ? 'corrélation' : /Agnes/i.test(g.reason || '') ? 'Agnes' : 'autre';
      byReason[k] = byReason[k] || { n: 0, sumR: 0, evaluated: 0 };
      byReason[k].n++;
    }
    for (const g of ev) {
      const k = /corrélation/i.test(g.reason || '') ? 'corrélation' : /Agnes/i.test(g.reason || '') ? 'Agnes' : 'autre';
      byReason[k].evaluated++;
      byReason[k].sumR = Math.round((byReason[k].sumR + (+g.r || 0)) * 100) / 100;
    }
    let verdict;
    if (ev.length < MIN_EVALUATED) verdict = 'Échantillon insuffisant (' + ev.length + ' / ' + MIN_EVALUATED + ' signaux fantômes évalués) : aucun verdict.';
    else if (sumR < 0) verdict = 'Les signaux bloqués auraient perdu ' + Math.abs(Math.round(sumR * 100) / 100).toFixed(2) + ' R : le filtre a évité des pertes.';
    else verdict = 'Les signaux bloqués auraient gagné +' + (Math.round(sumR * 100) / 100).toFixed(2) + ' R : le filtre a peut-être été trop strict — à surveiller avant de l\'assouplir.';
    return {
      blocked: ev.length + (st.pending || []).length,
      evaluated: ev.length,
      pending: (st.pending || []).length,
      sumR: Math.round(sumR * 100) / 100,
      winRate: ev.length ? wins / ev.length : 0,
      byReason,
      verdict,
      minEvaluated: MIN_EVALUATED,
    };
  }

  function summary() { return scorecardSummary(load()); }

  /* Évalue les fantômes en attente sur les bougies réelles (5 max par cycle). */
  async function evaluateAll() {
    if (typeof W.getCandles !== 'function') return summary();
    const st = load();
    const still = [];
    let done = 0;
    for (const g of st.pending.slice(0, 20)) {
      try {
        const candles = await W.getCandles(g.sym, g.tf || 'M15', 500);
        const res = evaluateGhost(g, (candles || []).slice(0, -1));
        if (res.status === 'evaluated') { st.evaluated.push(Object.assign({}, g, { r: res.r, result: res.result })); done++; }
        else still.push(g);
      } catch (e) { still.push(g); }
    }
    st.pending = still.concat(st.pending.slice(20));
    if (st.evaluated.length > CAP_EVALUATED) st.evaluated = st.evaluated.slice(-CAP_EVALUATED);
    save(st);
    if (done) renderCard();
    return summary();
  }

  function reset() { try { localStorage.removeItem(KEY); } catch (e) { } renderCard(); }

  /* ── UI : carte dans l'onglet Agnes ─────────────────────────────────────── */
  function injectCard() {
    const panel = typeof document !== 'undefined' && document.getElementById('p-agnes');
    if (!panel || document.getElementById('agn-scorecard-card')) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'agn-scorecard-card';
    card.innerHTML = `
      <h2>📊 Scorecard — le filtre Agnes sert-il ?</h2>
      <p class="hint">Chaque signal bloqué par le garde-fou (Agnes ou corrélation) est suivi en fantôme sur les bougies suivantes. Replay pessimiste (SL et TP touchés dans la même bougie = perte). La scorecard mesure une tendance, pas une causalité.</p>
      <div id="agn-sc-body" class="hint">Chargement…</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        <button class="btn" id="agn-sc-run">Évaluer maintenant</button>
        <button class="btn" id="agn-sc-reset">Réinitialiser</button>
      </div>`;
    panel.appendChild(card);
    document.getElementById('agn-sc-run').addEventListener('click', () => { document.getElementById('agn-sc-body').textContent = 'Évaluation en cours…'; evaluateAll(); });
    document.getElementById('agn-sc-reset').addEventListener('click', () => { if (confirm('Effacer toute la scorecard (fantômes et résultats) ?')) reset(); });
    renderCard();
  }

  function renderCard() {
    const body = typeof document !== 'undefined' && document.getElementById('agn-sc-body');
    if (!body) return;
    const s = summary();
    const pct = Math.round(s.winRate * 100);
    body.innerHTML = 'Signaux bloqués suivis : <b>' + s.blocked + '</b> · évalués : <b>' + s.evaluated + '</b> · en attente : ' + s.pending
      + '<br>Réussite des fantômes : <b>' + pct + ' %</b> · total si pris : <b>' + (s.sumR >= 0 ? '+' : '') + s.sumR + ' R</b>'
      + '<br><em>' + s.verdict + '</em>';
  }

  function boot() {
    if (typeof document !== 'undefined') {
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
      else injectCard();
    }
    setInterval(() => { evaluateAll().catch(() => { }); }, EVERY_MS);
    setTimeout(() => { evaluateAll().catch(() => { }); }, 15000);
  }
  boot();

  W.AGNES_SCORECARD = { recordBlocked, evaluateGhost, scorecardSummary, summary, evaluateAll, reset, MIN_EVALUATED };
  console.info('[AGNES] scorecard prête : les signaux bloqués sont suivis en fantôme (verdict sous ' + MIN_EVALUATED + ' évaluations)');
})();
