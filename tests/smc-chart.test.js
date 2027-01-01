'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'smc-chart.js'), 'utf8');
function loadChart(extra) {
  const ctx = Object.assign({ window: {}, console }, extra || {});
  ctx.window.window = ctx.window;
  ctx.window.document = ctx.document;
  vm.createContext(ctx);
  vm.runInContext(source, ctx, { filename: 'smc-chart.js' });
  return ctx.window.SMC_CHART;
}

test('conceptRows lists the existing SMC names and key trade levels per timeframe', () => {
  const chart = loadChart();
  const rows = chart.conceptRows({
    H1: {
      dir: 'bullish', strength: 75,
      st: { events: [{ type: 'BOS', dir: 'bull', price: 1.2 }] },
      obs: [{ type: 'bull', bottom: 1.1, top: 1.15 }],
      fvgs: [{ type: 'bull', bottom: 1.16, top: 1.18 }],
      sweeps: [{ type: 'bull' }],
      pd: { low: 1, high: 1.3, eq: 1.15, zone: 'discount', pos: '40.0' },
    },
  }, { en: 1.15, sl: 1.1, tp: 1.25, rr: '1:2.00' });
  const names = rows.map((row) => row[1]);
  for (const name of ['Structure SMC', 'Dernier événement', 'Dernier high', 'Dernier low',
    'Order Blocks', 'Breaker Blocks', 'Fair Value Gaps', 'Inverse Fair Value Gaps', 'Sweep', 'Premium / Discount',
    'Entrée', 'Stop Loss', 'Take Profit', 'Ratio R/R']) {
    assert.ok(names.includes(name), name + ' présent');
  }
  assert.ok(rows.some((row) => row[1] === 'Dernier événement' && row[2] === 'BOS'));
  assert.ok(rows.some((row) => row[1] === 'Order Blocks' && row[2] === 'OB Bullish' && row[3] === '1.10000 → 1.15000'));
  assert.ok(rows.some((row) => row[1] === 'Fair Value Gaps' && row[2] === 'FVG Bullish' && row[3] === '1.16000 → 1.18000'));
  assert.ok(rows.some((row) => row[1] === 'Breaker Blocks' && row[2] === 'Aucun BB actif'));
  assert.ok(rows.some((row) => row[1] === 'Inverse Fair Value Gaps' && row[2] === 'Aucun IFVG actif'));
});

test('renderConcepts escapes concept data before inserting table markup', () => {
  const chart = loadChart();
  const target = { innerHTML: '' };
  chart.renderConcepts([['H1', '<img src=x>', 'BOS', '& unsafe']], target);
  assert.equal(target.innerHTML, '<tr><td>H1</td><td>&lt;img src=x&gt;</td><td>BOS</td><td>&amp; unsafe</td></tr>');
});

test('draw renders candle wicks, bodies and levels on a canvas', () => {
  const calls = [];
  const g = new Proxy({}, { get(_target, key) {
    if (key === 'setLineDash') return (v) => calls.push(['dash', v]);
    if (key === 'measureText') return (text) => ({ width: String(text).length * 6 });
    if (key === 'fillText') return (...args) => calls.push(['text', ...args]);
    return (...args) => calls.push([key, ...args]);
  }, set(_target, key, value) { calls.push(['set', key, value]); return true; } });
  const canvas = {
    width: 0, height: 0, getBoundingClientRect: () => ({ width: 500, height: 300 }),
    getContext: () => g,
  };
  const chart = loadChart({ window: { devicePixelRatio: 1, document: { body: { classList: { contains: () => true } } } } });
  chart.draw(canvas, [{ time: 1700000000, open: 10, high: 12, low: 9, close: 11 }], {
    pd: { low: 9, high: 12, eq: 10.5 }, st: { events: [] },
  }, { en: 10, sl: 9.5, tp: 11.5 }, 11);
  assert.ok(calls.some((c) => c[0] === 'fillRect'), 'bougie ou zone rendue');
  assert.ok(calls.some((c) => c[0] === 'stroke'), 'mèche/grille/niveau rendu');
  assert.ok(calls.some((c) => c[0] === 'text' && c[1] === 'Entrée'), 'niveau d’entrée identifié');
});

test('SMC zones start at their source candle and M15 axis labels include time', () => {
  const calls = [];
  const g = new Proxy({}, {
    get(_target, key) {
      if (key === 'setLineDash') return () => {};
      if (key === 'measureText') return (text) => ({ width: String(text).length * 6 });
      if (key === 'fillText' || key === 'fillRect') return (...args) => calls.push([key, ...args]);
      return () => {};
    },
    set() { return true; },
  });
  const canvas = {
    width: 0, height: 0, getBoundingClientRect: () => ({ width: 500, height: 300 }),
    getContext: () => g,
  };
  const chart = loadChart({ window: { devicePixelRatio: 1, document: { body: { classList: { contains: () => true } } } } });
  const candles = Array.from({ length: 10 }, (_, i) => ({
    time: 1704067200 + i * 900, open: 10, high: 11, low: 9, close: 10,
  }));
  chart.draw(canvas, candles, {
    _c: candles, obs: [{ type: 'bull', bottom: 9.5, top: 9.8, index: 2 }],
    pd: { low: 9, high: 11, eq: 10 }, st: { events: [{ type: 'BOS', dir: 'bull', price: 10, index: 2 }] },
  }, { en: 10, sl: 9.99, tp: 10.01 }, 10, 'M15');

  const expectedZoneX = 8 + (422 / 10) * 2.5;
  assert.ok(calls.some((call) => call[0] === 'fillRect' && Math.abs(call[1] - expectedZoneX) < 0.01),
    'OB starts at its source candle, not in a fixed right-side strip');
  assert.ok(calls.some((call) => call[0] === 'fillText' && call[1] === 'BOS'
    && Math.abs(call[2] - expectedZoneX) < 0.01), 'structure label aligns with its source candle');
  assert.ok(calls.some((call) => call[0] === 'fillText' && /\d{2}:\d{2}/.test(call[1])),
    'intraday axis labels include time');
  const levelYs = calls.filter((call) => call[0] === 'fillText'
    && ['Entrée', 'Stop Loss', 'Take Profit', 'Équilibre', 'Prix actuel'].includes(call[1]))
    .map((call) => call[3]).sort((a, b) => a - b);
  assert.ok(levelYs.every((value, index) => index === 0 || value - levelYs[index - 1] >= 15),
    'nearby price labels are vertically separated');
});

test('market ticks update the active candle and start a new timeframe candle', () => {
  const chart = loadChart({ document: { getElementById: () => null }, window: {} });
  const entry = {
    _c: [{ time: 300, open: 100, high: 103, low: 99, close: 102 }],
    _liveCandle: { time: 600, open: 102, high: 104, low: 101, close: 103 },
  };
  chart.render({ res: { M5: entry }, levels: {}, price: 103 });

  assert.equal(chart.updateMarketPrice(105, 601), true);
  assert.equal(JSON.stringify(entry._liveCandle), JSON.stringify({ time: 600, open: 102, high: 105, low: 101, close: 105 }));
  assert.equal(chart.updateMarketPrice(106, 900), true);
  assert.equal(JSON.stringify(entry._liveCandle), JSON.stringify({ time: 900, open: 105, high: 106, low: 105, close: 106 }));
  assert.equal(chart.updateMarketPrice(101, 899), false, 'ignore les ticks antérieurs à la bougie active');
});

test('live ticks update the displayed price and connection status without rerunning SMC analysis', () => {
  const meta = { textContent: '' };
  const document = { getElementById: (id) => id === 'smc-chart-meta' ? meta : null };
  const window = {};
  const chart = loadChart({ document, window });
  const entry = { _c: [{ time: 300, open: 10, high: 11, low: 9, close: 10 }] };
  const analysis = { res: { M5: entry }, levels: {}, price: 10, symbol: 'Step Index' };
  chart.render(analysis);

  chart.setMarketStatus('Flux Deriv en direct');
  assert.equal(chart.updateMarketPrice(10.25, 601), true);
  assert.match(meta.textContent, /Cours 10\.25/);
  assert.match(meta.textContent, /Flux Deriv en direct/);
  assert.equal(analysis.syn, undefined, 'tick update does not create or recalculate a signal');
});

test('timeframe selection loads and displays candles from the chart market source', async () => {
  const meta = { textContent: '' };
  const document = { getElementById: (id) => id === 'smc-chart-meta' ? meta : null };
  const window = { loadChartCandles: async (symbol, tf, source) => {
    request = { tf, symbol, source };
    return [{ time: 600, open: 102, high: 104, low: 101, close: 103 }];
  } };
  const chart = loadChart({ document, window });
  const entry = { _c: [{ time: 300, open: 100, high: 103, low: 99, close: 102 }] };
  chart.render({ res: { H1: entry }, levels: {}, price: 102, symbol: 'EUR/USD', marketSymbol: 'EUR/USD', marketSource: 'deriv' });
  let request;
  await chart.selectTimeframe('M5');
  assert.deepEqual(request, { tf: 'M5', symbol: 'EUR/USD', source: 'deriv' });
  assert.match(meta.textContent, /M5/);
});

test('wheel zooms the plot and drawing tools persist annotations by symbol and timeframe', () => {
  const handlers = {};
  const canvasCalls = [];
  const store = new Map();
  const ctx2d = new Proxy({}, {
    get(_target, key) {
      if (key === 'measureText') return () => ({ width: 12 });
      return (...args) => canvasCalls.push([key, ...args]);
    },
    set() { return true; },
  });
  const canvas = {
    addEventListener: (name, fn) => { handlers[name] = fn; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 320 }),
    getContext: () => ctx2d, setPointerCapture() {},
  };
  const toolbarHandlers = {};
  const toolbar = { addEventListener: (name, fn) => { toolbarHandlers[name] = fn; } };
  const timeframe = { value: '', addEventListener() {} };
  const toolSelect = { value: 'cursor', addEventListener: (name, fn) => { toolbarHandlers['tool-' + name] = fn; } };
  const meta = { textContent: '' };
  const document = {
    body: { classList: { contains: () => true } },
    getElementById: (id) => ({
      'smc-analysis-chart': canvas, 'smc-chart-timeframe': timeframe,
      'smc-chart-tool': toolSelect, 'smc-chart-meta': meta,
    }[id] || null),
    querySelector: () => toolbar,
  };
  const window = { document, localStorage: {
    setItem: (key, value) => store.set(key, value),
    getItem: (key) => store.get(key) || null,
  } };
  const chart = loadChart({ document, window });
  const candles = Array.from({ length: 40 }, (_, i) => ({
    time: 1700000000 + i * 300, open: 100 + i, high: 103 + i, low: 98 + i, close: 101 + i,
  }));
  chart.render({ res: { M5: { _c: candles, st: { events: [] } } }, levels: {}, price: 140, symbol: 'EUR/USD' });
  chart.zoom(0.5);
  const callsBefore = canvasCalls.length;
  handlers.pointermove({ clientX: 140, clientY: 120 });
  assert.ok(canvasCalls.some((call) => call[0] === 'fillText' && String(call[1]).startsWith('O ')),
    'crosshair displays the candle OHLC');
  toolSelect.value = 'line';
  toolbarHandlers['tool-change']();
  handlers.pointerdown({ clientX: 100, clientY: 100, pointerId: 1 });
  handlers.pointermove({ clientX: 300, clientY: 180 });
  handlers.pointerup({ clientX: 300, clientY: 180, pointerId: 1 });
  toolSelect.value = 'fib';
  toolbarHandlers['tool-change']();
  handlers.pointerdown({ clientX: 120, clientY: 130, pointerId: 2 });
  handlers.pointerup({ clientX: 320, clientY: 190, pointerId: 2 });
  assert.ok(canvasCalls.length > callsBefore, 'redraws after zoom and drawing');
  const saved = [...store.entries()].find(([key]) => key.includes('EUR%2FUSD:M5'));
  assert.ok(saved, 'annotations are saved locally by symbol/timeframe');
  const drawings = JSON.parse(saved[1]);
  assert.equal(drawings.length, 2);
  assert.equal(drawings[0].type, 'line');
  assert.equal(drawings[1].type, 'fib');
  assert.ok(canvasCalls.some((call) => call[0] === 'fillText' && String(call[1]).includes('61.8%')),
    'Fibonacci retracement levels are drawn');
});

test('zoom controls and touch pinch change the number of visible candles', () => {
  const handlers = {};
  const toolbarHandlers = {};
  const canvasCalls = [];
  const ctx2d = new Proxy({}, {
    get(_target, key) {
      if (key === 'measureText') return () => ({ width: 12 });
      return (...args) => canvasCalls.push([key, ...args]);
    },
    set() { return true; },
  });
  const canvas = {
    addEventListener: (name, fn) => { handlers[name] = fn; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 320 }),
    getContext: () => ctx2d, setPointerCapture() {},
  };
  const toolbar = { addEventListener: (name, fn) => { toolbarHandlers[name] = fn; } };
  const timeframe = { value: '', addEventListener() {} };
  const toolSelect = { value: 'cursor', addEventListener() {} };
  const document = {
    body: { classList: { contains: () => true } },
    getElementById: (id) => ({
      'smc-analysis-chart': canvas, 'smc-chart-timeframe': timeframe,
      'smc-chart-tool': toolSelect,
    }[id] || null),
    querySelector: () => toolbar,
  };
  const chart = loadChart({ document, window: { document } });
  const candles = Array.from({ length: 40 }, (_, i) => ({
    time: 1700000000 + i * 300, open: 100 + i, high: 103 + i, low: 98 + i, close: 101 + i,
  }));
  chart.render({ res: { M5: { _c: candles, st: { events: [] } } }, levels: {}, price: 140, symbol: 'EUR/USD' });
  const visibleBodies = () => canvasCalls.filter((call) => call[0] === 'fillRect'
    && call[1] >= 8 && call[1] < 430 && call[3] > 0 && call[3] <= 12).length;

  assert.equal(visibleBodies(), 40);
  canvasCalls.length = 0;
  toolbarHandlers.click({
    target: { closest: () => ({ dataset: { chartAction: 'zoom-in' } }) },
  });
  assert.equal(visibleBodies(), 32, 'zoom-in button narrows the visible candle range');
  canvasCalls.length = 0;

  handlers.pointerdown({ clientX: 100, clientY: 120, pointerId: 1, pointerType: 'touch' });
  handlers.pointerdown({ clientX: 300, clientY: 120, pointerId: 2, pointerType: 'touch' });
  handlers.pointermove({ clientX: 400, clientY: 120, pointerId: 2, pointerType: 'touch' });
  assert.equal(visibleBodies(), 21, 'spreading two fingers zooms in');
  handlers.pointerup({ clientX: 400, clientY: 120, pointerId: 2 });
  handlers.pointerup({ clientX: 100, clientY: 120, pointerId: 1 });
});
