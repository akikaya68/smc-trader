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
    'Order Blocks', 'Fair Value Gaps', 'Sweep', 'Premium / Discount',
    'Entrée', 'Stop Loss', 'Take Profit', 'Ratio R/R']) {
    assert.ok(names.includes(name), name + ' présent');
  }
  assert.ok(rows.some((row) => row[1] === 'Dernier événement' && row[2] === 'BOS'));
  assert.ok(rows.some((row) => row[1] === 'Order Blocks' && row[2] === 'OB Bullish' && row[3] === '1.10000 → 1.15000'));
  assert.ok(rows.some((row) => row[1] === 'Fair Value Gaps' && row[2] === 'FVG Bullish' && row[3] === '1.16000 → 1.18000'));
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
  assert.equal(JSON.stringify(entry._liveCandle), JSON.stringify({ time: 900, open: 102, high: 106, low: 102, close: 106 }));
  assert.equal(chart.updateMarketPrice(101, 899), false, 'ignore les ticks antérieurs à la bougie active');
});
