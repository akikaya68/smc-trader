/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · DASHBOARD DE FORCE DU MARCHÉ
   ---------------------------------------------------------------------------
   Portage du Forex Scanner (ForexTradingTools/fxtt-mt5-forex-scanner, MIT)
   en JavaScript local : les indicateurs de son tableau de bord (RSI,
   Stochastique, ADX, ATR) recalculés sur les vraies bougies de CHAQUE
   instrument, pour voir d'un coup d'œil quels marchés sont vivants.

   LECTURE (règle honnête, affichée sous le tableau) :
     ADX ≥ 25      → marché EN TENDANCE : tes continuations SMC ont du sens
     ADX < 20      → marché EN RANGE : préfère les retours aux zones (OB/FVG)
     RSI ≥ 70 / ≤ 30 → extension (surachat / survente) : attention aux
                      entrées de continuation tardives
     Stoch %K croise %D → momentum qui tourne
     ATR % < 0,1 % (forex) → marché mort : spreads disproportionnés

   100 % local : les bougies viennent de la même source que le backtest
   (getCandles), aucune donnée envoyée. Cotes de contexte, pas des signaux.
   API : window.SMC_STRENGTH { rsi, stoch, adx, atrPct, scan }
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_STRENGTH) return;

  const C = (b) => (b.c != null ? b.c : b.close);
  const H = (b) => (b.h != null ? b.h : b.high);
  const L = (b) => (b.l != null ? b.l : b.low);

  /* RSI de Wilder (période 14 par défaut), dernier point. */
  function rsi(candles, n) {
    n = n || 14;
    if (!candles || candles.length < n + 1) return null;
    let gain = 0, loss = 0;
    for (let i = 1; i <= n; i++) {
      const d = C(candles[i]) - C(candles[i - 1]);
      if (d >= 0) gain += d; else loss -= d;
    }
    let ag = gain / n, al = loss / n;
    for (let i = n + 1; i < candles.length; i++) {
      const d = C(candles[i]) - C(candles[i - 1]);
      ag = (ag * (n - 1) + Math.max(d, 0)) / n;
      al = (al * (n - 1) + Math.max(-d, 0)) / n;
    }
    if (al === 0) return ag === 0 ? 50 : 100;
    return 100 - 100 / (1 + ag / al);
  }

  /* Stochastique %K (lissé) et %D, dernière valeur. */
  function stoch(candles, n, smooth) {
    n = n || 14; smooth = smooth || 3;
    if (!candles || candles.length < n + smooth) return null;
    const ks = [];
    for (let i = n; i < candles.length; i++) {
      let hi = -Infinity, lo = Infinity;
      for (let j = i - n + 1; j <= i; j++) { hi = Math.max(hi, H(candles[j])); lo = Math.min(lo, L(candles[j])); }
      ks.push(hi === lo ? 50 : (C(candles[i]) - lo) / (hi - lo) * 100);
    }
    const k = ks.slice(-smooth).reduce((s, x) => s + x, 0) / smooth;
    const dArr = [];
    for (let i = smooth - 1; i < ks.length; i++) {
      dArr.push(ks.slice(i - smooth + 1, i + 1).reduce((s, x) => s + x, 0) / smooth);
    }
    const d = dArr[dArr.length - 1];
    return { k: +k.toFixed(1), d: +(d == null ? k : d).toFixed(1) };
  }

  /* ADX de Wilder (période 14), dernier point. */
  function adx(candles, n) {
    n = n || 14;
    if (!candles || candles.length < 2 * n + 1) return null;
    let tr = 0, pDM = 0, mDM = 0;
    for (let i = 1; i <= n; i++) {
      const up = H(candles[i]) - H(candles[i - 1]), dn = L(candles[i - 1]) - L(candles[i]);
      tr += Math.max(H(candles[i]) - L(candles[i]), Math.abs(H(candles[i]) - C(candles[i - 1])), Math.abs(L(candles[i]) - C(candles[i - 1])));
      pDM += (up > dn && up > 0) ? up : 0;
      mDM += (dn > up && dn > 0) ? dn : 0;
    }
    let at = tr, ap = pDM, am = mDM, dxSum = 0, dxN = 0;
    for (let i = n + 1; i < candles.length; i++) {
      const up = H(candles[i]) - H(candles[i - 1]), dn = L(candles[i - 1]) - L(candles[i]);
      at = at - at / n + Math.max(H(candles[i]) - L(candles[i]), Math.abs(H(candles[i]) - C(candles[i - 1])), Math.abs(L(candles[i]) - C(candles[i - 1])));
      ap = ap - ap / n + ((up > dn && up > 0) ? up : 0);
      am = am - am / n + ((dn > up && dn > 0) ? dn : 0);
      const pdi = at ? 100 * ap / at : 0, mdi = at ? 100 * am / at : 0;
      const dx = (pdi + mdi) ? 100 * Math.abs(pdi - mdi) / (pdi + mdi) : 0;
      if (i > 2 * n - 1) { dxSum += dx; dxN++; }
    }
    return dxN ? +(dxSum / dxN).toFixed(1) : null;
  }

  /* ATR % (mêmes conventions que SMC_MARKET.atrPct). */
  function atrPct(candles, n) {
    n = n || 14;
    if (!candles || candles.length < n + 2) return null;
    let s = 0;
    for (let i = candles.length - n; i < candles.length; i++) {
      s += Math.max(H(candles[i]) - L(candles[i]), Math.abs(H(candles[i]) - C(candles[i - 1])), Math.abs(L(candles[i]) - C(candles[i - 1])));
    }
    const last = C(candles[candles.length - 1]);
    return last ? +(((s / n) / last) * 100).toFixed(3) : null;
  }

  function regime(a) {
    if (a == null) return { tag: '—', cls: '' };
    if (a >= 25) return { tag: 'Tendance', cls: 'ok' };
    if (a < 20) return { tag: 'Range', cls: '' };
    return { tag: 'Transition', cls: '' };
  }

  /* Scan d'une liste de symboles : une ligne par instrument. */
  async function scan(names, tf, opts) {
    opts = opts || {};
    const gc = (typeof W.getCandles === 'function') ? W.getCandles : (typeof getCandles === 'function' ? getCandles : null);
    if (!gc) throw new Error('source de bougies indisponible');
    const need = (opts.bars || 200);
    const out = [];
    for (const name of names) {
      try {
        const c = await gc(name, tf, need);
        if (!c || c.length < 40) { out.push({ symbol: name, error: 'bougies insuffisantes' }); continue; }
        const r = rsi(c, 14), st = stoch(c, 14), ax = adx(c, 14), ap = atrPct(c, 14);
        const last = C(c[c.length - 1]), prev = C(c[c.length - 2]) || last;
        out.push({
          symbol: name, price: last,
          chgPct: prev ? +(((last - prev) / prev) * 100).toFixed(2) : 0,
          rsi: r == null ? null : +r.toFixed(1), stoch: st, adx: ax, atr: ap,
          regime: regime(ax).tag, error: '',
        });
      } catch (e) {
        out.push({ symbol: name, error: (e && e.message) || String(e) });
      }
      await new Promise((res) => setTimeout(res, opts.delay == null ? 350 : opts.delay));
    }
    out.sort((a, b) => ((b.adx == null ? -1 : b.adx) - (a.adx == null ? -1 : a.adx)));
    return out;
  }

  /* ── UI : carte dans l'onglet Backtest (même source de bougies) ────────── */
  function injectCard() {
    if (typeof document === 'undefined' || document.getElementById('ms-card')) return;
    const panel = document.getElementById('p-backtest');
    if (!panel) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'ms-card';
    card.innerHTML = `
      <h2>📊 Force du marché — quel marché est vivant ?</h2>
      <p class="hint">RSI, Stochastique, ADX et ATR recalculés sur les vraies bougies de chaque instrument : repère les marchés en TENDANCE (ADX ≥ 25, tes continuations SMC y ont du sens) et évite les marchés morts (ATR % minuscule). Contexte, pas des signaux.</p>
      <div class="grid3">
        <div class="field"><label for="ms-family">Famille</label><select id="ms-family"></select></div>
        <div class="field"><label for="ms-tf">Timeframe</label>
          <select id="ms-tf"><option>M5</option><option selected>M15</option><option>H1</option><option>H4</option><option>D1</option></select></div>
        <div class="field"><label for="ms-limit">Instruments max</label><input id="ms-limit" type="number" value="8" min="1" max="40"></div>
      </div>
      <button class="btn primary" id="ms-run">📊 Scanner la force</button>
      <div id="ms-out" style="margin-top:8px"><div class="empty">Choisis une famille puis lance le scan.</div></div>`;
    panel.appendChild(card);
    const $ = (id) => document.getElementById(id);
    const famSel = $('ms-family');
    /* const au top-level du site = liaison lexicale globale (pas window.SYMBOLS) */
    const SYM = (typeof SYMBOLS !== 'undefined' && SYMBOLS) ? SYMBOLS : W.SYMBOLS;
    if (SYM && typeof SYM === 'object') {
      for (const f of Object.keys(SYM)) {
        const opt = document.createElement('option');
        opt.value = f; opt.textContent = f + ' (' + SYM[f].length + ')';
        famSel.appendChild(opt);
      }
    }
    $('ms-run').addEventListener('click', async () => {
      const btn = $('ms-run'), out = $('ms-out');
      const SYM2 = (typeof SYMBOLS !== 'undefined' && SYMBOLS) ? SYMBOLS : W.SYMBOLS;
      if (!SYM2 || !SYM2[famSel.value]) { out.innerHTML = '<div class="empty">Aucune famille disponible.</div>'; return; }
      const names = SYM2[famSel.value].slice(0, Math.max(1, Math.min(40, +$('ms-limit').value || 8)));
      const tf = $('ms-tf').value;
      btn.disabled = true; btn.textContent = '📊 Scan en cours…';
      out.innerHTML = '<div class="empty">0/' + names.length + ' instruments…</div>';
      try {
        const rows = [];
        for (let i = 0; i < names.length; i++) {
          const one = await scan([names[i]], tf, { delay: 0 });
          rows.push(one[0]);
          out.innerHTML = '<div class="empty">' + (i + 1) + '/' + names.length + ' instruments…</div>';
        }
        rows.sort((a, b) => ((b.adx == null ? -1 : b.adx) - (a.adx == null ? -1 : a.adx)));
        out.innerHTML = renderTable(rows);
      } catch (e) {
        out.innerHTML = '<div class="empty">⛔ ' + (e && e.message ? e.message : e) + '</div>';
      } finally {
        btn.disabled = false; btn.textContent = '📊 Scanner la force';
      }
    });
  }

  function renderTable(rows) {
    const body = rows.map((r) => {
      if (r.error) return '<tr><th>' + r.symbol + '</th><td colspan="6">⛔ ' + r.error + '</td></tr>';
      const st = r.stoch || {};
      const ext = r.rsi == null ? '' : (r.rsi >= 70 ? ' 🔥' : r.rsi <= 30 ? ' ❄️' : '');
      return '<tr><th>' + r.symbol + '</th><td>' + r.price + '</td><td>' + r.chgPct + ' %</td><td>' +
        (r.rsi == null ? '—' : r.rsi + ext) + '</td><td>' + (st.k == null ? '—' : st.k + ' / ' + st.d) +
        '</td><td><b>' + (r.adx == null ? '—' : r.adx) + '</b> ' + r.regime + '</td><td>' + (r.atr == null ? '—' : r.atr + ' %') + '</td></tr>';
    }).join('');
    return '<div class="scroll"><table class="tbl"><tr><th>Instrument</th><th>Prix</th><th>Dern. bougie</th><th>RSI 14</th><th>Stoch %K/%D</th><th>ADX 14</th><th>ATR %</th></tr>' +
      body + '</table></div><p class="hint">ADX ≥ 25 : tendance · ADX &lt; 20 : range (préfère les retours aux zones) · RSI ≥ 70 🔥 / ≤ 30 ❄️ : extension. Ces indicateurs décrivent le marché, ils ne disent jamais quand entrer.</p>';
  }

  function boot() {
    if (typeof document === 'undefined') return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }
  boot();

  W.SMC_STRENGTH = { rsi, stoch, adx, atrPct, scan, regime };
  console.info('[SMC] force du marché : RSI/Stoch/ADX/ATR par instrument (contexte, pas des signaux)');
})();
