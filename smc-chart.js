/* Graphique en chandeliers et tableau des concepts calculés par l'analyse SMC. */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_CHART) return;

  const MAX_BARS = 200;
  const DEFAULT_BARS = 100;
  const TF_SECONDS = { M1: 60, M5: 300, M15: 900, M30: 1800, H1: 3600, H4: 14400, D1: 86400 };
  let last = null;
  let marketStatus = '';
  let resizeTimer = null;
  let viewCount = DEFAULT_BARS;
  let viewEnd = null;
  let chartTf = '';
  let tool = 'cursor';
  let drag = null;
  const pointers = new Map();
  let pinch = null;
  let crosshair = null;
  let draft = null;
  let annotations = [];
  let annotationKey = '';
  let frame = null;
  let timeframeLoader = null;
  let timeframeRequest = 0;
  let controlsBound = false;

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

      const breakers = Array.isArray(r.breakers) ? r.breakers : [];
      if (breakers.length) {
        for (const b of breakers) rows.push([tf, 'Breaker Blocks', b.type === 'bull' ? 'BB Bullish' : 'BB Bearish',
          price(b.bottom) + ' → ' + price(b.top)]);
      } else rows.push([tf, 'Breaker Blocks', 'Aucun BB actif', '0 détecté(s)']);

      const fvgs = Array.isArray(r.fvgs) ? r.fvgs : [];
      if (fvgs.length) {
        for (const f of fvgs) rows.push([tf, 'Fair Value Gaps', 'FVG ' + (f.type === 'bull' ? 'Bullish' : 'Bearish'),
          price(f.bottom) + ' → ' + price(f.top)]);
      } else rows.push([tf, 'Fair Value Gaps', 'Aucun FVG actif', '0 actif(s)']);

      const ifvgs = Array.isArray(r.ifvgs) ? r.ifvgs : [];
      if (ifvgs.length) {
        for (const f of ifvgs) rows.push([tf, 'Inverse Fair Value Gaps', 'IFVG ' + (f.type === 'bull' ? 'Bullish' : 'Bearish'),
          price(f.bottom) + ' → ' + price(f.top)]);
      } else rows.push([tf, 'Inverse Fair Value Gaps', 'Aucun IFVG actif', '0 détecté(s)']);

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

  function saveAnnotations() {
    if (!annotationKey) return;
    try { if (W.localStorage) W.localStorage.setItem(annotationKey, JSON.stringify(annotations)); }
    catch (error) { console.warn('Impossible de sauvegarder les dessins du graphique :', error); }
  }

  function loadAnnotations(symbol, timeframe) {
    annotationKey = 'smc_chart_drawings_v1:' + encodeURIComponent(symbol || '') + ':' + timeframe;
    try {
      const saved = W.localStorage && W.localStorage.getItem(annotationKey);
      const parsed = saved ? JSON.parse(saved) : [];
      annotations = Array.isArray(parsed) ? parsed.filter((a) => a && a.timeframe === timeframe
        && ['line', 'zone', 'fib'].includes(a.type) && a.a && a.b
        && num(a.a.time) != null && num(a.a.price) != null && num(a.b.time) != null && num(a.b.price) != null) : [];
    } catch (error) {
      annotations = [];
      console.warn('Impossible de charger les dessins du graphique :', error);
    }
  }

  function chartEntry() {
    if (!last) return null;
    return last.chartSeries || (last.res && last.res[chartTf]) || null;
  }

  function chartCandles() {
    return candlesFor(chartEntry());
  }

  function redraw() {
    if (!last) return;
    const entry = chartEntry();
    const canvas = W.document && W.document.getElementById('smc-analysis-chart');
    const levels = chartTf === last.entryTf ? last.levels : null;
    draw(canvas, chartCandles(), entry, levels, last.price, chartTf);
  }

  async function selectTimeframe(timeframe) {
    if (!last || !TF_SECONDS[timeframe] || timeframe === chartTf) return;
    const previous = chartTf;
    if (last.res[timeframe]) {
      timeframeRequest++;
      chartTf = timeframe;
      viewEnd = null;
      viewCount = DEFAULT_BARS;
      loadAnnotations(last.chartSymbol || last.symbol, chartTf);
      last.chartSeries = last.res[timeframe];
      redraw();
      return;
    }
    const loader = timeframeLoader || (typeof W.loadChartCandles === 'function'
      ? (tf, state) => W.loadChartCandles(state.chartSymbol || state.symbol, tf, state.marketSource) : null);
    if (!loader) return;
    const request = ++timeframeRequest;
    const meta = W.document && W.document.getElementById('smc-chart-meta');
    if (meta) meta.textContent = (last.symbol || '—') + ' · ' + timeframe + ' · Chargement…';
    try {
      const analysis = last;
      const series = await loader(timeframe, analysis);
      if (last !== analysis || request !== timeframeRequest) return;
      if (!Array.isArray(series) || !series.length) throw new Error('Données du timeframe indisponibles');
      const closed = series.slice(0, -1);
      const tfAnalysis = typeof W.analyzeTF === 'function' ? W.analyzeTF(closed) : null;
      chartTf = timeframe;
      viewEnd = null;
      viewCount = DEFAULT_BARS;
      loadAnnotations(last.chartSymbol || last.symbol, chartTf);
      last.chartSeries = Object.assign(tfAnalysis || {}, { _c: closed, _liveCandle: series[series.length - 1] || null });
      redraw();
    } catch (error) {
      console.warn('Chargement timeframe ' + timeframe + ' :', error);
      if (last && last === analysis && request === timeframeRequest) {
        chartTf = previous;
        const selector = W.document && W.document.getElementById('smc-chart-timeframe');
        if (selector) selector.value = previous;
      }
      if (meta && last === analysis && request === timeframeRequest) meta.textContent = (last.symbol || '—') + ' · ' + timeframe + ' · Données indisponibles';
    }
  }

  function pointFromEvent(event) {
    if (!frame || !frame.canvas) return null;
    const rect = frame.canvas.getBoundingClientRect();
    const px = event.clientX - rect.left, py = event.clientY - rect.top;
    const { margin, plotW, plotH, step, start, end, candles, min, max } = frame;
    if (px < margin.left || px > margin.left + plotW || py < margin.top || py > margin.top + plotH) return null;
    const index = Math.max(start, Math.min(end, start + Math.floor((px - margin.left) / step)));
    const c = candles[index];
    if (!c || !Number.isFinite(+c.time)) return null;
    return { x: px, y: py, index, time: +c.time, price: max - (py - margin.top) / plotH * (max - min) };
  }

  function bindControls() {
    if (controlsBound || !W.document) return;
    const canvas = W.document.getElementById('smc-analysis-chart');
    const toolbar = typeof W.document.querySelector === 'function'
      ? W.document.querySelector('.smc-chart-tools') : null;
    if (!canvas || !toolbar || typeof canvas.addEventListener !== 'function') return;
    controlsBound = true;
    const timeframe = W.document.getElementById('smc-chart-timeframe');
    const toolSelect = W.document.getElementById('smc-chart-tool');
    if (timeframe) timeframe.addEventListener('change', () => selectTimeframe(timeframe.value));
    if (toolSelect) toolSelect.addEventListener('change', () => { tool = toolSelect.value; });
    toolbar.addEventListener('click', (event) => {
      const button = event.target && event.target.closest ? event.target.closest('[data-chart-action]') : null;
      if (!button) return;
      const action = button.dataset.chartAction;
      if (action === 'zoom-in') zoom(0.8);
      else if (action === 'zoom-out') zoom(1.25);
      else if (action === 'fit') { viewCount = Math.min(MAX_BARS, chartCandles().length); viewEnd = null; redraw(); }
      else if (action === 'undo') { annotations.pop(); saveAnnotations(); redraw(); }
      else if (action === 'clear') { annotations = []; saveAnnotations(); redraw(); }
    });
    canvas.addEventListener('wheel', (event) => {
      event.preventDefault();
      zoom(event.deltaY < 0 ? 0.8 : 1.25, event);
    }, { passive: false });
    canvas.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'touch') {
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (pointers.size === 2) {
          const [first, second] = [...pointers.values()];
          const centerX = (first.x + second.x) / 2;
          const centerY = (first.y + second.y) / 2;
          const candles = chartCandles();
          const oldCount = Math.max(2, Math.min(candles.length, viewCount));
          const oldEnd = viewEnd == null ? candles.length - 1 : viewEnd;
          const anchorPoint = pointFromEvent({ clientX: centerX, clientY: centerY });
          pinch = {
            distance: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
            count: oldCount,
            anchor: anchorPoint ? anchorPoint.index : oldEnd,
            ratio: anchorPoint && frame
              ? (anchorPoint.index - (oldEnd - oldCount + 1)) / oldCount : 1,
          };
          drag = null;
          draft = null;
        }
      }
      if (pinch) return;
      const point = pointFromEvent(event);
      if (!point) return;
      if (tool === 'cursor') drag = { x: point.x, end: viewEnd == null ? frame.end : viewEnd };
      else {
        draft = { type: tool, timeframe: chartTf, a: { time: point.time, price: point.price },
          b: { time: point.time, price: point.price }, color: '#6ea8fe' };
        drag = { drawing: true };
      }
      if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!frame) return;
      if (pointers.has(event.pointerId)) pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pinch && pointers.size >= 2) {
        const [first, second] = [...pointers.values()];
        const distance = Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
        const candles = chartCandles();
        viewCount = Math.min(candles.length, Math.max(10, Math.round(pinch.count * pinch.distance / distance)));
        viewEnd = Math.max(viewCount - 1, Math.min(candles.length - 1,
          Math.round(pinch.anchor + (viewCount - 1) * (1 - pinch.ratio))));
        redraw();
        return;
      }
      const point = pointFromEvent(event);
      if (drag && drag.drawing && point && draft) {
        draft.b = { time: point.time, price: point.price };
      } else if (drag && !drag.drawing && point) {
        const shift = Math.round((drag.x - point.x) / frame.step);
        viewEnd = Math.max(viewCount - 1, Math.min(frame.candles.length - 1, drag.end + shift));
      } else {
        crosshair = point ? { x: point.x, y: point.y } : null;
      }
      redraw();
    });
    const finish = (event) => {
      if (pointers.has(event.pointerId)) pointers.delete(event.pointerId);
      if (pinch) {
        if (pointers.size < 2) {
          pinch = null;
          drag = null;
          redraw();
        }
        return;
      }
      if (!drag) return;
      if (drag.drawing && draft) {
        const point = pointFromEvent(event);
        if (point) draft.b = { time: point.time, price: point.price };
        if (draft.a.time !== draft.b.time || draft.a.price !== draft.b.price) {
          annotations.push(draft);
          saveAnnotations();
        }
        draft = null;
      }
      drag = null;
      redraw();
    };
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('pointercancel', finish);
    canvas.addEventListener('pointerleave', () => { if (!drag) { crosshair = null; redraw(); } });
  }

  function zoom(factor, event) {
    const candles = chartCandles();
    if (!candles.length) return;
    const oldCount = Math.max(2, Math.min(candles.length, viewCount));
    const oldEnd = viewEnd == null ? candles.length - 1 : viewEnd;
    const point = event && pointFromEvent(event);
    const ratio = point && frame ? (point.index - (oldEnd - oldCount + 1)) / oldCount : 1;
    const anchor = point ? point.index : oldEnd;
    viewCount = Math.min(candles.length, Math.max(10, Math.round(oldCount * factor)));
    viewEnd = Math.max(viewCount - 1, Math.min(candles.length - 1, Math.round(anchor + (viewCount - 1) * (1 - ratio))));
    redraw();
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

  function draw(canvas, candles, entry, levels, currentPrice, timeframe) {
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
      ? { grid: '#262d3a', text: '#8a94a6', bull: '#2fd57f', bear: '#ff5d6c', entry: '#6ea8fe', ob: 'rgba(110,168,254,.12)', fvg: 'rgba(255,178,36,.14)', bb: 'rgba(255,93,108,.16)', ifvg: 'rgba(255,178,36,.20)', pd: 'rgba(138,148,166,.06)' }
      : { grid: '#e2e0d8', text: '#6b6f76', bull: '#1f9d63', bear: '#d64545', entry: '#3978c5', ob: 'rgba(57,120,197,.12)', fvg: 'rgba(217,162,27,.14)', bb: 'rgba(214,69,69,.15)', ifvg: 'rgba(217,162,27,.20)', pd: 'rgba(107,111,118,.06)' };
    const margin = { top: 18, right: 70, bottom: 28, left: 8 };
    const plotW = Math.max(1, width - margin.left - margin.right);
    const plotH = Math.max(1, height - margin.top - margin.bottom);
    const end = viewEnd == null ? candles.length - 1 : Math.max(0, Math.min(candles.length - 1, viewEnd));
    const start = Math.max(0, end - viewCount + 1);
    const visible = candles.slice(start, end + 1);
    const pd = entry && entry.pd || {};
    const values = visible.flatMap((c) => [+c.high, +c.low]);
    if (num(pd.high) != null) values.push(+pd.high);
    if (num(pd.low) != null) values.push(+pd.low);
    const rangeMin = Math.min(...values), rangeMax = Math.max(...values);
    const pad = (rangeMax - rangeMin) * 0.05 || Math.abs(rangeMax) * 0.001 || 1;
    const min = rangeMin - pad, max = rangeMax + pad, span = max - min;
    const y = (v) => margin.top + (max - v) / span * plotH;
    const step = plotW / Math.max(visible.length, 1);
    const x = (i) => margin.left + step * (i - start + 0.5);
    frame = { canvas, candles, visible, start, end, min, max, margin, plotW, plotH, step, width, height, timeframe };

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

    const zoneLabels = [];
    function band(items, fill, label) {
      const sourceCandles = entry && Array.isArray(entry._c) ? entry._c : [];
      const closedCount = candles.length - (entry && entry._liveCandle ? 1 : 0);
      const indexOffset = Math.max(0, sourceCandles.length - closedCount);
      for (const item of (items || []).slice(-2)) {
        const low = num(item.bottom), high = num(item.top);
        if (low == null || high == null || low < min || high > max || high <= low) continue;
        const py = y(high), ph = Math.max(1, y(low) - py);
        const rawIndex = num(item.brokenIndex != null ? item.brokenIndex : item.index);
        const zoneIndex = rawIndex == null ? null : rawIndex - indexOffset;
        const zoneX = zoneIndex == null ? margin.left + plotW * 0.68
          : zoneIndex < start ? margin.left : zoneIndex > end ? null : x(zoneIndex);
        if (zoneX == null) continue;
        g.fillStyle = fill; g.fillRect(zoneX, py, margin.left + plotW - zoneX, ph);
        zoneLabels.push({ label, x: zoneX + 3, py, ph, fill });
      }
    }
    band(entry && entry.obs, colors.ob, 'OB');
    band(entry && entry.fvgs, colors.fvg, 'FVG');
    band(entry && entry.breakers, colors.bb, 'BB');
    band(entry && entry.ifvgs, colors.ifvg, 'IFVG');
    zoneLabels.sort((a, b) => a.py - b.py || a.x - b.x);
    const placedZoneLabels = [];
    for (const item of zoneLabels) {
      g.font = '10px sans-serif';
      const textWidth = g.measureText(item.label).width;
      const labelX = Math.min(item.x, margin.left + plotW - textWidth - 4);
      const candidates = [item.py + 2, item.py - 12, item.py + 14, item.py - 24, item.py + 26];
      const labelY = candidates.find((candidate) => candidate >= margin.top && candidate + 11 <= margin.top + plotH
        && !placedZoneLabels.some((placed) => labelX < placed.x + placed.width + 3
          && labelX + textWidth + 3 > placed.x && candidate < placed.y + 12 && candidate + 11 > placed.y));
      if (labelY == null) continue;
      placedZoneLabels.push({ x: labelX, y: labelY, width: textWidth });
      g.fillStyle = dark ? '#11141a' : '#ffffff';
      g.fillRect(labelX - 2, labelY - 1, textWidth + 5, 12);
      g.fillStyle = colors.text; g.textAlign = 'left'; g.textBaseline = 'top';
      g.fillText(item.label, labelX, labelY);
    }

    const bodyW = Math.max(1, Math.min(12, step * 0.68));
    visible.forEach((c, relativeIndex) => {
      const i = start + relativeIndex;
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
    const labelGap = 16;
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
      if (Math.abs(item.labelY - item.py) > 2) {
        g.beginPath(); g.moveTo(margin.left + plotW - 1, item.py);
        g.lineTo(margin.left + plotW - 1, item.labelY); g.stroke();
      }
      g.fillText(item.label, textX, item.labelY);
    }

    const candleIndex = (time) => {
      let best = -1, delta = Infinity;
      for (let i = start; i <= end; i++) {
        const d = Math.abs(+candles[i].time - +time);
        if (d < delta) { delta = d; best = i; }
      }
      return best;
    };
    const visibleAnnotation = (a) => a.timeframe === timeframe;
    const point = (anchor) => {
      const index = candleIndex(anchor.time);
      return index < start || index > end ? null : { x: x(index), y: y(anchor.price) };
    };
    const drawAnnotation = (a, dashed) => {
      if (!visibleAnnotation(a)) return;
      const p1 = point(a.a), p2 = point(a.b);
      if (!p1 || !p2) return;
      g.strokeStyle = a.color || colors.entry;
      g.fillStyle = a.fill || 'rgba(110,168,254,.12)';
      g.lineWidth = 1.5;
      g.setLineDash(dashed ? [4, 3] : []);
      if (a.type === 'zone') {
        g.fillRect(Math.min(p1.x, p2.x), Math.min(p1.y, p2.y),
          Math.max(1, Math.abs(p2.x - p1.x)), Math.max(1, Math.abs(p2.y - p1.y)));
        g.strokeRect(Math.min(p1.x, p2.x), Math.min(p1.y, p2.y),
          Math.max(1, Math.abs(p2.x - p1.x)), Math.max(1, Math.abs(p2.y - p1.y)));
      } else if (a.type === 'fib') {
        const levels = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
        for (const level of levels) {
          const py = y(+a.a.price + (+a.b.price - +a.a.price) * level);
          g.beginPath(); g.moveTo(Math.min(p1.x, p2.x), py); g.lineTo(margin.left + plotW, py); g.stroke();
          g.setLineDash([]);
          g.font = '10px sans-serif'; g.textAlign = 'left'; g.textBaseline = 'bottom';
          g.fillText((level * 100).toFixed(1) + '% ' + price(+a.a.price + (+a.b.price - +a.a.price) * level),
            Math.min(p1.x, p2.x) + 3, py - 2);
          g.setLineDash(dashed ? [4, 3] : []);
        }
      } else {
        g.beginPath(); g.moveTo(p1.x, p1.y); g.lineTo(p2.x, p2.y); g.stroke();
      }
      g.setLineDash([]);
    };
    annotations.forEach((a) => drawAnnotation(a, false));
    if (draft) drawAnnotation(draft, true);

    const events = entry && entry.st && Array.isArray(entry.st.events) ? entry.st.events.slice(-4) : [];
    const closedVisibleCount = candles.length - (entry && entry._liveCandle ? 1 : 0);
    const eventOffset = Math.max(0, (entry && entry._c ? entry._c.length : closedVisibleCount) - closedVisibleCount);
    const eventLabels = [];
    for (const ev of events) {
      const idx = Number(ev.index) - eventOffset;
      if (!Number.isFinite(idx) || idx < start || idx > end || num(ev.price) == null || ev.price < min || ev.price > max) continue;
      const label = String(ev.type || '');
      const labelX = x(idx), targetY = y(ev.price) - 8;
      g.font = '10px sans-serif';
      const textWidth = g.measureText(label).width;
      const candidates = [targetY, targetY - 14, targetY + 14, targetY - 28, targetY + 28];
      const labelY = candidates.find((candidate) => candidate >= margin.top + 6 && candidate <= margin.top + plotH - 6
        && !eventLabels.some((placed) => Math.abs(labelX - placed.x) < (textWidth + placed.width) / 2 + 4
          && Math.abs(candidate - placed.y) < 14));
      if (labelY == null) continue;
      eventLabels.push({ x: labelX, y: labelY, width: textWidth });
      const eventColor = ev.dir === 'bull' ? colors.bull : colors.bear;
      if (Math.abs(labelY - targetY) > 2) {
        g.strokeStyle = eventColor; g.beginPath();
        g.moveTo(labelX, y(ev.price)); g.lineTo(labelX, labelY); g.stroke();
      }
      g.fillStyle = dark ? '#11141a' : '#ffffff';
      g.fillRect(labelX - textWidth / 2 - 3, labelY - 6, textWidth + 6, 12);
      g.fillStyle = eventColor; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(label, labelX, labelY);
    }

    if (crosshair && crosshair.x >= margin.left && crosshair.x <= margin.left + plotW
      && crosshair.y >= margin.top && crosshair.y <= margin.top + plotH) {
      g.strokeStyle = colors.text; g.lineWidth = 1; g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(crosshair.x, margin.top); g.lineTo(crosshair.x, margin.top + plotH);
      g.moveTo(margin.left, crosshair.y); g.lineTo(margin.left + plotW, crosshair.y); g.stroke(); g.setLineDash([]);
      const index = Math.max(start, Math.min(end, start + Math.floor((crosshair.x - margin.left) / step)));
      const candle = candles[index];
      if (candle) {
        g.fillStyle = colors.text; g.textAlign = 'left'; g.textBaseline = 'top'; g.font = '10px sans-serif';
        g.fillText('O ' + price(candle.open) + '  H ' + price(candle.high) + '  L ' + price(candle.low) + '  C ' + price(candle.close),
          margin.left + 4, margin.top + 3);
      }
    }

    g.fillStyle = colors.text; g.textAlign = 'center'; g.textBaseline = 'top';
    [0.05, 0.5, 0.95].forEach((p) => {
      const c = visible[Math.min(visible.length - 1, Math.floor((visible.length - 1) * p))];
      const date = c.time ? new Date(+c.time * 1000) : null;
      const label = !date || Number.isNaN(date.getTime()) ? '' : timeframe === 'D1'
        ? date.toLocaleDateString('fr-FR')
        : date.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      g.fillText(label, margin.left + plotW * p, height - margin.bottom + 7);
    });
  }

  function render(data) {
    const newAnalysis = !last || last.res !== data.res || last.symbol !== data.symbol;
    last = data;
    last.chartSymbol = data.marketSymbol || data.symbol;
    const res = data.res || {};
    const tfs = Object.keys(res);
    const entryTf = tfs[tfs.length - 1] || '—';
    last.entryTf = entryTf;
    if (newAnalysis) {
      timeframeRequest++;
      chartTf = entryTf;
      last.chartSeries = res[entryTf] || null;
      viewCount = DEFAULT_BARS;
      viewEnd = null;
      draft = null;
      if (chartTf !== '—') loadAnnotations(last.chartSymbol, chartTf);
    }
    if (!last.chartSeries) last.chartSeries = res[chartTf] || null;
    const rows = newAnalysis ? conceptRows(res, data.levels) : null;
    const tbody = W.document && W.document.getElementById('smc-concept-rows');
    if (rows) renderConcepts(rows, tbody);
    const meta = W.document && W.document.getElementById('smc-chart-meta');
    if (meta) meta.textContent = (data.symbol || '—') + ' · ' + chartTf + ' · ' + candlesFor(chartEntry()).length
      + ' bougies · Cours ' + price(data.price) + ' · ' + (data.syn && data.syn.signal || '—')
      + (marketStatus ? ' · ' + marketStatus : '');
    const timeframe = W.document && W.document.getElementById('smc-chart-timeframe');
    if (timeframe && timeframe.value !== chartTf) timeframe.value = chartTf;
    bindControls();
    redraw();
    if (newAnalysis && chartTf !== entryTf) selectTimeframe(chartTf);
    return rows || [];
  }

  function updateMarketPrice(value, timestamp) {
    const priceValue = num(value);
    if (priceValue == null || !last) return false;
    const seconds = TF_SECONDS[chartTf];
    const entry = chartEntry();
    if (!entry || !seconds) return false;

    let epoch = num(timestamp);
    if (epoch == null) epoch = Date.now() / 1000;
    if (epoch > 1e12) epoch /= 1000;
    const barTime = Math.floor(epoch / seconds) * seconds;
    let candle = entry._liveCandle;
    if (!candle || +candle.time < barTime) {
      const closed = entry._c || [];
      const previous = candle || closed[closed.length - 1];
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

  function setTimeframeLoader(loader) {
    timeframeLoader = typeof loader === 'function' ? loader : null;
  }

  if (W.addEventListener) {
    W.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { if (last) render(last); }, 120);
    });
  }

  W.SMC_CHART = {
    MAX_BARS, conceptRows, renderConcepts, draw, render, updateMarketPrice, setMarketStatus,
    setTimeframeLoader, selectTimeframe, zoom,
  };
})();
