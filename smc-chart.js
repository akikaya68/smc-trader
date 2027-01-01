/* Graphique en chandeliers et tableau des concepts calculés par l'analyse SMC. */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_CHART) return;

  const MAX_BARS = 100;
  const TF_SECONDS = { M1: 60, M5: 300, M15: 900, M30: 1800, H1: 3600, H4: 14400, D1: 86400 };
  let last = null;
  let marketStatus = '';
  let resizeTimer = null;

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c]);
  }

  function num(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function price(value) {
    const n = num(value);
    return n == null ? '—' : n.toFixed(Math.abs(n) < 10 ? 5 : 2);
  }

  function directionLabel(dir) {
    return dir === 'bullish' ? 'Bull' : dir === 'bearish' ? 'Bear' : 'Range';
  }

  function conceptRows(res, levels) {
    const rows = [];
    const tfs = Object.keys(res || {});
    for (const tf of tfs) {
      const r = res[tf] || {};
      const events = r.st && Array.isArray(r.st.events) ? r.st.events : [];
      const lastEvent = events[events.length - 1];
      rows.push([tf, 'Structure SMC', directionLabel(r.dir), (num(r.strength) || 0) + '%']);
      rows.push([tf, 'Dernier événement', lastEvent ? lastEvent.type : 'Aucun',
        lastEvent ? (lastEvent.dir === 'bull' ? 'Haussier' : 'Baissier') + ' @ ' + price(lastEvent.price) : 'Aucun événement détecté']);
      rows.push([tf, 'Dernier high', 'Dernier high', price(r.st && r.st.lastHigh && r.st.lastHigh.price)]);
      rows.push([tf, 'Dernier low', 'Dernier low', price(r.st && r.st.lastLow && r.st.lastLow.price)]);

      const obs = Array.isArray(r.obs) ? r.obs : [];
      if (obs.length) {
        for (const o of obs) rows.push([tf, 'Order Blocks', o.type === 'bull' ? 'OB Bullish' : 'OB Bearish',
          price(o.bottom) + ' → ' + price(o.top)]);
      } else rows.push([tf, 'Order Blocks', 'Aucun Order Block', '0 détecté(s)']);

      const fvgs = Array.isArray(r.fvgs) ? r.fvgs : [];
      if (fvgs.length) {
        for (const f of fvgs) rows.push([tf, 'Fair Value Gaps', 'FVG ' + (f.type === 'bull' ? 'Bullish' : 'Bearish'),
          price(f.bottom) + ' → ' + price(f.top)]);
      } else rows.push([tf, 'Fair Value Gaps', 'Aucun FVG actif', '0 actif(s)']);

      const sweeps = Array.isArray(r.sweeps) ? r.sweeps : [];
      rows.push([tf, 'Sweep', sweeps.length ? sweeps.map((s) => s.type === 'bull' ? 'Bull' : 'Bear').join(' · ') : 'Aucun Sweep',
        sweeps.length + ' détecté(s)']);

      const pd = r.pd || {};
      rows.push([tf, 'Premium / Discount', pd.zone === 'discount' ? 'Discount' : pd.zone === 'premium' ? 'Premium' : '—',
        'Range ' + price(pd.low) + ' → ' + price(pd.high) + ' · Équilibre ' + price(pd.eq) + ' · ' + (pd.pos == null ? '—' : pd.pos + '%')]);
    }
    const entryTf = tfs[tfs.length - 1] || '—';
    rows.push([entryTf, 'Entrée', 'Entrée', price(levels && levels.en)]);
    rows.push([entryTf, 'Stop Loss', 'Stop Loss', price(levels && levels.sl)]);
    rows.push([entryTf, 'Take Profit', 'Take Profit', price(levels && levels.tp)]);
    rows.push([entryTf, 'Ratio R/R', 'Ratio R/R', levels && levels.rr || '—']);
    return rows;
  }

  function renderConcepts(rows, target) {
    if (!target) return;
    target.innerHTML = rows.map((row) => '<tr>' + row.map((cell) => '<td>' + esc(cell) + '</td>').join('') + '</tr>').join('');
  }

  function candlesFor(entry) {
    const candles = entry && Array.isArray(entry._c) ? entry._c : [];
    const out = candles.filter((c) => c && [c.open, c.high, c.low, c.close].every((v) => num(v) != null)
      && +c.high >= +c.low).slice(-MAX_BARS);
    const live = entry && entry._liveCandle;
    if (live && [live.time, live.open, live.high, live.low, live.close].every((v) => num(v) != null)
      && +live.high >= +live.low) out.push(live);
    return out.slice(-MAX_BARS);
  }

  function draw(canvas, candles, entry, levels, currentPrice) {
    if (!canvas || !candles.length || typeof canvas.getContext !== 'function') return;
    const rect = canvas.getBoundingClientRect();
    const width = rect.width, height = rect.height;
    if (!(width > 0 && height > 0)) return;
    const dpr = W.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const g = canvas.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);

    const dark = W.document && W.document.body && W.document.body.classList.contains('dark');
    const colors = dark
      ? { grid: '#262d3a', text: '#8a94a6', bull: '#2fd57f', bear: '#ff5d6c', entry: '#6ea8fe', ob: 'rgba(110,168,254,.12)', fvg: 'rgba(255,178,36,.14)', pd: 'rgba(138,148,166,.06)' }
      : { grid: '#e2e0d8', text: '#6b6f76', bull: '#1f9d63', bear: '#d64545', entry: '#3978c5', ob: 'rgba(57,120,197,.12)', fvg: 'rgba(217,162,27,.14)', pd: 'rgba(107,111,118,.06)' };
    const margin = { top: 18, right: 70, bottom: 28, left: 8 };
    const plotW = Math.max(1, width - margin.left - margin.right);
    const plotH = Math.max(1, height - margin.top - margin.bottom);
    const pd = entry && entry.pd || {};
    const values = candles.flatMap((c) => [+c.high, +c.low]);
    if (num(pd.high) != null) values.push(+pd.high);
    if (num(pd.low) != null) values.push(+pd.low);
    const rangeMin = Math.min(...values), rangeMax = Math.max(...values);
    const pad = (rangeMax - rangeMin) * 0.05 || Math.abs(rangeMax) * 0.001 || 1;
    const min = rangeMin - pad, max = rangeMax + pad, span = max - min;
    const y = (v) => margin.top + (max - v) / span * plotH;
    const step = plotW / candles.length;
    const x = (i) => margin.left + step * (i + 0.5);

    g.fillStyle = colors.pd;
    if (num(pd.eq) != null && num(pd.low) != null && num(pd.high) != null) {
      g.fillRect(margin.left, y(pd.high), plotW, Math.max(0, y(pd.eq) - y(pd.high)));
      g.fillRect(margin.left, y(pd.eq), plotW, Math.max(0, y(pd.low) - y(pd.eq)));
    }

    g.font = '10px sans-serif';
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    g.strokeStyle = colors.grid;
    g.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const py = margin.top + plotH * i / 4;
      const val = max - span * i / 4;
      g.beginPath(); g.moveTo(margin.left, py); g.lineTo(margin.left + plotW, py); g.stroke();
      g.fillStyle = colors.text; g.fillText(price(val), width - 5, py);
    }

    function band(items, fill, label, startAt) {
      for (const item of (items || []).slice(-3)) {
        const low = num(item.bottom), high = num(item.top);
        if (low == null || high == null || low < min || high > max || high <= low) continue;
        const py = y(high), ph = Math.max(1, y(low) - py);
        g.fillStyle = fill; g.fillRect(startAt, py, margin.left + plotW - startAt, ph);
        g.fillStyle = colors.text; g.textAlign = 'left'; g.textBaseline = 'top';
        g.fillText(label, startAt + 3, py + 2);
      }
    }
    band(entry && entry.obs, colors.ob, 'OB', margin.left + plotW * 0.72);
    band(entry && entry.fvgs, colors.fvg, 'FVG', margin.left + plotW * 0.78);

    const bodyW = Math.max(1, Math.min(12, step * 0.68));
    candles.forEach((c, i) => {
      const up = +c.close >= +c.open;
      const col = up ? colors.bull : colors.bear;
      const cx = x(i), yo = y(+c.open), yc = y(+c.close);
      g.strokeStyle = col; g.fillStyle = col; g.lineWidth = Math.max(1, Math.min(2, step * 0.15));
      g.beginPath(); g.moveTo(cx, y(+c.high)); g.lineTo(cx, y(+c.low)); g.stroke();
      const bh = Math.max(1, Math.abs(yc - yo));
      g.fillRect(cx - bodyW / 2, Math.min(yo, yc), bodyW, bh);
    });

    const levelsToDraw = [
      ['Entrée', levels && levels.en, colors.entry, false],
      ['Stop Loss', levels && levels.sl, colors.bear, true],
      ['Take Profit', levels && levels.tp, colors.bull, true],
      ['Équilibre', pd.eq, colors.text, true],
      ['Prix actuel', currentPrice, colors.entry, false],
    ];
    const labels = [];
    for (const [label, value, color, dashed] of levelsToDraw) {
      const n = num(value);
      if (n == null || n < min || n > max) continue;
      const py = y(n);
      g.beginPath(); g.setLineDash(dashed ? [4, 3] : []); g.strokeStyle = color; g.lineWidth = label === 'Prix actuel' ? 1.5 : 1;
      g.moveTo(margin.left, py); g.lineTo(margin.left + plotW, py); g.stroke(); g.setLineDash([]);
      labels.push({ label, py, color });
    }
    labels.sort((a, b) => a.py - b.py);
    const labelGap = 12;
    labels.forEach((item, i) => {
      item.labelY = i ? Math.max(item.py, labels[i - 1].labelY + labelGap) : item.py;
    });
    if (labels.length && labels[labels.length - 1].labelY > margin.top + plotH) {
      const shift = labels[labels.length - 1].labelY - (margin.top + plotH);
      labels.forEach((item) => { item.labelY -= shift; });
    }
    for (const item of labels) {
      g.font = '10px sans-serif';
      g.textAlign = 'right'; g.textBaseline = 'middle';
      const textWidth = g.measureText(item.label).width;
      const textX = margin.left + plotW - 4;
      g.fillStyle = dark ? '#11141a' : '#ffffff';
      g.fillRect(textX - textWidth - 3, item.labelY - 6, textWidth + 6, 12);
      g.fillStyle = item.color;
      g.fillText(item.label, textX, item.labelY);
    }

    const events = entry && entry.st && Array.isArray(entry.st.events) ? entry.st.events.slice(-4) : [];
    for (const ev of events) {
      const idx = Number(ev.index) - Math.max(0, (entry._c || []).length - candles.length);
      if (!Number.isFinite(idx) || idx < 0 || idx >= candles.length || num(ev.price) == null || ev.price < min || ev.price > max) continue;
      g.fillStyle = ev.dir === 'bull' ? colors.bull : colors.bear;
      g.textAlign = 'center'; g.textBaseline = 'bottom';
      g.fillText(ev.type, x(idx), y(ev.price) - 4);
    }

    g.fillStyle = colors.text; g.textAlign = 'center'; g.textBaseline = 'top';
    [0.05, 0.5, 0.95].forEach((p) => {
      const c = candles[Math.min(candles.length - 1, Math.floor((candles.length - 1) * p))];
      const date = c.time ? new Date(+c.time * 1000) : null;
      g.fillText(date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString() : '', margin.left + plotW * p, height - margin.bottom + 7);
    });
  }

  function render(data) {
    last = data;
    const res = data.res || {};
    const tfs = Object.keys(res);
    const entryTf = tfs[tfs.length - 1] || '—';
    const entry = res[entryTf];
    const rows = conceptRows(res, data.levels);
    const tbody = W.document && W.document.getElementById('smc-concept-rows');
    renderConcepts(rows, tbody);
    const meta = W.document && W.document.getElementById('smc-chart-meta');
    if (meta) meta.textContent = (data.symbol || '—') + ' · ' + entryTf + ' · ' + candlesFor(entry).length + ' bougies · ' + (data.syn && data.syn.signal || '—') + (marketStatus ? ' · ' + marketStatus : '');
    draw(W.document && W.document.getElementById('smc-analysis-chart'), candlesFor(entry), entry, data.levels, data.price);
    return rows;
  }

  function updateMarketPrice(value, timestamp) {
    const priceValue = num(value);
    if (priceValue == null || !last) return false;
    const tfs = Object.keys(last.res || {});
    const tf = tfs[tfs.length - 1];
    const seconds = TF_SECONDS[tf];
    const entry = last.res[tf];
    if (!entry || !seconds) return false;

    let epoch = num(timestamp);
    if (epoch == null) epoch = Date.now() / 1000;
    if (epoch > 1e12) epoch /= 1000;
    const barTime = Math.floor(epoch / seconds) * seconds;
    let candle = entry._liveCandle;
    if (!candle || +candle.time < barTime) {
      const closed = entry._c || [];
      const previous = closed[closed.length - 1];
      const open = previous ? +previous.close : priceValue;
      candle = { time: barTime, open, high: Math.max(open, priceValue),
        low: Math.min(open, priceValue), close: priceValue };
      entry._liveCandle = candle;
    } else if (+candle.time > barTime) {
      return false;
    } else {
      candle.high = Math.max(+candle.high, priceValue);
      candle.low = Math.min(+candle.low, priceValue);
      candle.close = priceValue;
    }
    last.price = priceValue;
    render(last);
    return true;
  }

  function setMarketStatus(status) {
    marketStatus = String(status || '');
    if (last) render(last);
  }

  if (W.addEventListener) {
    W.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { if (last) render(last); }, 120);
    });
  }

  W.SMC_CHART = { MAX_BARS, conceptRows, renderConcepts, draw, render, updateMarketPrice, setMarketStatus };
})();
