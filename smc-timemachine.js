/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · TIME MACHINE (pré-trade Monte Carlo)
   ---------------------------------------------------------------------------
   Inspiré de trader-timemachine (Jakeschincariol/day-trader-skill, MIT),
   porté en JavaScript local, sans dépendance.

   PROBLÈME : le backtest et le walk-forward évaluent une STRATÉGIE sur
   l'historique. Rien ne répond à « CE trade précis, ici, maintenant :
   quelles sont les cotes ? ».

   SOLUTION : à partir d'un plan concret (sens, entrée, SL, TP) et des vraies
   bougies de l'instrument, on rejoue N fois la fin de trajectoire :
     1. Pool : chaque bougie passée devient un quadruplet de RATIOS au close
        précédent (o,h,l,c)/prevClose, réparti dans L cases (une « position »
        par case, comme les sessions chez l'original).
     2. Un replay part de l'entrée et marche de bougie en bougie : chaque
        bougie simule une bougie passée tirée au sort dans la case courante,
        mise à l'échelle du prix courant.
     3. Hypothèse prudente identique au backtest : dans une même bougie, le SL
        est vérifié AVANT le TP (une bougie qui touche les deux = stop).
     4. Verdict : part des cibles parmi les trades décidés (tp+sl) comparée
        aux cotes du pile ou face à ce R (1/(1+R) : 50 % à 1R, 33 % à 2R).
        L'écart en points dit si le plan penche vers la cible ou vers le stop.

   Plus une répétition HISTORIQUE : les mêmes distances (SL, TP) appliquées
   depuis l'open de chaque fenêtre passée de l'instrument — les cotes réelles
   de cette géométrie R/R sur les bougies vraies, pas simulées.

   100 % local : aucune donnée envoyée. Cotes estimées, pas une promesse.
   API : window.SMC_TM { mulberry32, buildPool, replayOne, run, histRun,
                         verdictLabel, attach (auto) }
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_TM) return;

  /* Générateur pseudo-aléatoire déterministe (même graine ⇒ mêmes cotes). */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const O = (b) => (b.o != null ? b.o : b.open);
  const H = (b) => (b.h != null ? b.h : b.high);
  const L = (b) => (b.l != null ? b.l : b.low);
  const C = (b) => (b.c != null ? b.c : b.close);

  /* Pool : slots[i] = les bougies en position i modulo L, en ratios. */
  function buildPool(candles, slotsCount) {
    const n = candles.length;
    const slotCount = Math.min(n - 1, slotsCount || 256);
    const slots = [];
    for (let i = 0; i < slotCount; i++) {
      const arr = [];
      for (let j = i + 1; j < n; j += slotCount) {
        const prev = candles[j - 1], b = candles[j];
        const pc = C(prev);
        if (!(pc > 0) || !(C(b) > 0)) continue;
        arr.push({ o: O(b) / pc, h: H(b) / pc, l: L(b) / pc, c: C(b) / pc });
      }
      if (arr.length) slots.push(arr);
    }
    return slots;
  }

  /* Un replay : renvoie {res:'tp'|'sl'|'open', r, last}.
     plan = {side:'buy'|'sell', entry, sl, tp} — déjà validé par validatePlan. */
  function replayOne(slots, plan, rng, maxBars) {
    const buy = plan.side === 'buy';
    const risk = buy ? plan.entry - plan.sl : plan.sl - plan.entry;
    let price = plan.entry;
    for (let i = 0; i < maxBars; i++) {
      const slot = slots[i % slots.length];
      const bar = slot[Math.floor(rng() * slot.length)];
      const op = price * bar.o, hi = price * bar.h, lo = price * bar.l, cl = price * bar.c;
      /* prudent : le SL avant le TP dans la même bougie */
      if (buy) {
        if (lo <= plan.sl) return { res: 'sl', r: -1, last: plan.sl };
        if (hi >= plan.tp) return { res: 'tp', r: plan.tp === plan.entry ? 0 : risk ? (plan.tp - plan.entry) / risk : 0, last: plan.tp };
      } else {
        if (hi >= plan.sl) return { res: 'sl', r: -1, last: plan.sl };
        if (lo <= plan.tp) return { res: 'tp', r: risk ? (plan.entry - plan.tp) / risk : 0, last: plan.tp };
      }
      price = cl;
    }
    const r = buy ? (price - plan.entry) / risk : (plan.entry - price) / risk;
    return { res: 'open', r, last: price };
  }

  function pct(sorted, q) { return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]; }

  /* Monte Carlo complet sur les bougies réelles. */
  function run(candles, plan, opts) {
    opts = opts || {};
    const maxBars = opts.maxBars || 300;
    const replays = opts.replays || 5000;
    const rng = opts.rng || Math.random;
    const slots = buildPool(candles, opts.slots || 256);
    if (!slots.length) throw new Error('données insuffisantes');
    let tp = 0, sl = 0, open = 0, green = 0;
    const last = [];
    for (let i = 0; i < replays; i++) {
      const o = replayOne(slots, plan, rng, maxBars);
      last.push(o.last);
      if (o.res === 'tp') { tp++; green++; }
      else if (o.res === 'sl') sl++;
      else { open++; if (o.r > 0) green++; }
    }
    const decided = tp + sl;
    const R = Math.abs(plan.tp - plan.entry) / Math.abs(plan.entry - plan.sl);
    const targetShare = decided ? tp / decided : 0;
    const beOdds = 1 / (1 + R);
    const gapPct = (targetShare - beOdds) * 100;
    last.sort((a, b) => a - b);
    return {
      replays, R: +R.toFixed(3), tp, sl, open,
      targetShare: +targetShare.toFixed(4), beOdds: +beOdds.toFixed(4),
      gapPct: +gapPct.toFixed(1),
      verdict: verdictLabel(gapPct, R),
      priceAt: { p5: +pct(last, 0.05).toFixed(6), p50: +pct(last, 0.5).toFixed(6), p95: +pct(last, 0.95).toFixed(6) },
      greenShare: replays ? +(green / replays).toFixed(4) : 0,
    };
  }

  /* Répétition historique : mêmes distances depuis l'open de chaque fenêtre
     passée (fenêtres décalées de step bougies, sortie à maxBars). */
  function histRun(candles, plan, opts) {
    opts = opts || {};
    const maxBars = opts.maxBars || 300;
    const step = opts.step || 50;
    const n = candles.length;
    const buy = plan.side === 'buy';
    const dSl = Math.abs(plan.entry - plan.sl), dTp = Math.abs(plan.tp - plan.entry);
    if (!(n > maxBars + 2)) return { n: 0, tp: 0, sl: 0, open: 0 };
    let tp = 0, sl = 0, open = 0;
    for (let s = maxBars; s < n; s += step) {
      const entry = C(candles[s - maxBars]);
      const pSl = buy ? entry - dSl : entry + dSl;
      const pTp = buy ? entry + dTp : entry - dTp;
      let done = false;
      for (let i = s - maxBars + 1; i < s && !done; i++) {
        const b = candles[i];
        if (buy) {
          if (L(b) <= pSl) { sl++; done = true; }
          else if (H(b) >= pTp) { tp++; done = true; }
        } else {
          if (H(b) >= pSl) { sl++; done = true; }
          else if (L(b) <= pTp) { tp++; done = true; }
        }
      }
      if (!done) open++;
    }
    return { n: tp + sl + open, tp, sl, open };
  }

  function verdictLabel(gapPct, R) {
    const a = Math.abs(gapPct);
    const to = gapPct >= 0 ? 'la cible' : 'le stop';
    if (a < 5) return 'Pile ou face (proche des cotes ' + (Math.abs(R - 1) < 0.01 ? '1R' : 'de ce R') + ')';
    if (a < 15) return 'Penche vers ' + to;
    return 'Nettement vers ' + to;
  }

  /* Validation du plan (acheteur : SL < entrée < TP ; vendeur : inverse). */
  function validatePlan(plan) {
    if (!plan || (plan.side !== 'buy' && plan.side !== 'sell')) return 'sens manquant (achat ou vente)';
    for (const k of ['entry', 'sl', 'tp']) if (!Number.isFinite(+plan[k]) || +plan[k] <= 0) return k + ' manquant ou invalide';
    const { side, entry, sl, tp } = { side: plan.side, entry: +plan.entry, sl: +plan.sl, tp: +plan.tp };
    if (side === 'buy' && !(sl < entry && entry < tp)) return 'incohérent (achat : SL < entrée < TP)';
    if (side === 'sell' && !(tp < entry && entry < sl)) return 'incohérent (vente : TP < entrée < SL)';
    return '';
  }

  /* ── UI : carte injectée dans l'onglet Backtest ────────────────────────── */
  function injectCard() {
    if (typeof document === 'undefined' || document.getElementById('tm-card')) return;
    const panel = document.getElementById('p-backtest');
    if (!panel) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'tm-card';
    card.innerHTML = `
      <h2>🕰 Time Machine — les cotes de CE trade</h2>
      <p class="hint">Donne un plan concret (sens, entrée, SL, TP) : la Time Machine rejoue des milliers de trajectoires à partir des vraies bougies de l'instrument et te dit les cotes honnêtes AVANT de risquer un euro. Cotes estimées à partir du passé — pas une promesse.</p>
      <div class="grid2">
        <div class="field"><label for="tm-symbol">Instrument</label><select id="tm-symbol"></select></div>
        <div class="field"><label for="tm-tf">Timeframe des bougies</label>
          <select id="tm-tf"><option>M5</option><option selected>M15</option><option>H1</option><option>H4</option><option>D1</option></select></div>
        <div class="field"><label for="tm-side">Sens</label>
          <select id="tm-side"><option value="buy">🟢 Achat</option><option value="sell">🔴 Vente</option></select></div>
        <div class="field"><label for="tm-n">Replays</label><input id="tm-n" type="number" value="5000" min="200" max="20000" step="500"></div>
      </div>
      <div class="grid3">
        <div class="field"><label for="tm-en">Entrée</label><input id="tm-en" type="number" step="any" placeholder="prix d'entrée"></div>
        <div class="field"><label for="tm-sl">Stop Loss</label><input id="tm-sl" type="number" step="any" placeholder="sous l'entrée (achat)"></div>
        <div class="field"><label for="tm-tp">Take Profit</label><input id="tm-tp" type="number" step="any" placeholder="au-dessus (achat)"></div>
      </div>
      <button class="btn primary" id="tm-run">🕰 Lancer la Time Machine</button>
      <p class="hint">Le SL est compté avant le TP dans une même bougie (hypothèse prudente, comme le backtest). La répétition historique applique les mêmes distances depuis chaque fenêtre passée de l'instrument.</p>
      <div id="tm-out"><div class="empty">Aucun plan rejoué pour l'instant.</div></div>`;
    panel.appendChild(card);
    const $ = (id) => document.getElementById(id);
    const symSel = $('tm-symbol');
    /* Remplissage paresseux : bt-symbol peut être peuplé après l'injection. */
    function fillSymbols() {
      symSel.innerHTML = '';
      const src = $('bt-symbol');
      let names = [];
      if (src && src.options && src.options.length) {
        names = Array.from(src.options).map((o) => o.value || o.textContent).filter(Boolean);
      } else if (typeof SYMBOLS !== 'undefined' && SYMBOLS) {
        names = Object.values(SYMBOLS).flat();
      } else if (W.SYMBOLS && typeof W.SYMBOLS === 'object') {
        names = Object.values(W.SYMBOLS).flat();
      }
      const seen = new Set();
      for (const nm of names) {
        if (seen.has(nm)) continue;
        seen.add(nm);
        const opt = document.createElement('option');
        opt.value = nm; opt.textContent = nm;
        symSel.appendChild(opt);
      }
      if (!symSel.children.length) {
        const opt = document.createElement('option');
        opt.value = 'EUR/USD'; opt.textContent = 'EUR/USD';
        symSel.appendChild(opt);
      }
    }
    fillSymbols();
    $('tm-run').addEventListener('click', async () => {
      const btn = $('tm-run');
      const out = $('tm-out');
      fillSymbols();
      const plan = { side: $('tm-side').value, entry: +$('tm-en').value, sl: +$('tm-sl').value, tp: +$('tm-tp').value };
      const bad = validatePlan(plan);
      if (bad) { out.innerHTML = '<div class="empty">⛔ ' + bad + '</div>'; return; }
      const replays = Math.max(200, Math.min(20000, +$('tm-n').value || 5000));
      const symbol = symSel.value, tf = $('tm-tf').value;
      btn.disabled = true; btn.textContent = '🕰 Replays en cours…';
      out.innerHTML = '<div class="empty">Chargement des bougies ' + symbol + ' ' + tf + '…</div>';
      try {
        const gc = (typeof W.getCandles === 'function') ? W.getCandles : (typeof getCandles === 'function' ? getCandles : null);
        if (!gc) throw new Error('source de bougies indisponible');
        const candles = await gc(symbol, tf, 800);
        if (!candles || candles.length < 100) throw new Error('bougies insuffisantes (' + (candles ? candles.length : 0) + ') — télécharge plus de données');
        const res = run(candles, plan, { replays, maxBars: Math.max(60, Math.min(600, candles.length >> 1)) });
        const hist = histRun(candles, plan, { maxBars: Math.max(60, Math.min(600, candles.length >> 1)) });
        out.innerHTML = render(res, hist, plan, symbol, tf);
      } catch (e) {
        out.innerHTML = '<div class="empty">⛔ Time Machine : ' + (e && e.message ? e.message : e) + '</div>';
      } finally {
        btn.disabled = false; btn.textContent = '🕰 Lancer la Time Machine';
      }
    });
  }

  function render(res, hist, plan, symbol, tf) {
    const rows = [
      ['Replays (bougies simulées)', res.replays],
      ['R du plan (cible / risque)', '1 : ' + res.R],
      ['Cible touchée (avant le SL)', (res.targetShare * 100).toFixed(1) + ' %'],
      ['Stop touché (avant le TP)', (res.sl / Math.max(1, res.tp + res.sl) * 100).toFixed(1) + ' % des décidés'],
      ['Jamais décidé à la fin', (res.open / res.replays * 100).toFixed(1) + ' %'],
      ['Cotes du pile ou face à ce R', (res.beOdds * 100).toFixed(1) + ' % (1/(1+R))'],
      ['Écart cible − pile ou face', (res.gapPct >= 0 ? '+' : '') + res.gapPct + ' points'],
      ['Prix final (p5 / médiane / p95)', res.priceAt.p5 + ' / ' + res.priceAt.p50 + ' / ' + res.priceAt.p95],
      ['Part des replays au-dessus de l\'entrée', (res.greenShare * 100).toFixed(1) + ' %'],
      ['Répétition historique (bougies vraies)', hist.n + ' fenêtres : ' + (hist.n ? (hist.tp / hist.n * 100).toFixed(1) + ' % cible · ' + (hist.sl / hist.n * 100).toFixed(1) + ' % stop · ' + (hist.open / hist.n * 100).toFixed(1) + ' % ouvert' : 'pas assez de données')],
    ];
    return '<p class="hint" style="margin:6px 0"><b>' + symbol + ' ' + tf + ' · ' + (plan.side === 'buy' ? 'achat' : 'vente') +
      ' ' + plan.entry + ' / SL ' + plan.sl + ' / TP ' + plan.tp + '</b></p>' +
      '<p><b>🕰 Verdict : ' + res.verdict + '</b></p>' +
      '<div class="scroll"><table class="tbl">' + rows.map((r) => '<tr><th>' + r[0] + '</th><td>' + r[1] + '</td></tr>').join('') + '</table></div>' +
      '<p class="hint">Ces cotes portent sur le plan demandé, rejoué à partir des bougies passées de CET instrument. Un verdict favorable reste exploratoire : les marchés peuvent casser la statistique.</p>';
  }

  function boot() {
    if (typeof document === 'undefined') return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }
  boot();

  W.SMC_TM = { mulberry32, buildPool, replayOne, run, histRun, verdictLabel, validatePlan };
  console.info('[SMC] Time Machine : Monte Carlo pré-trade actif (cotes honnêtes avant de risquer)');
})();
