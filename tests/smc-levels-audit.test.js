'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function loadLevels() {
  const ctx = vm.createContext({ console: { info() {} }, window: {} });
  ctx.window = ctx;
  vm.runInContext(read('smc-levels.js'), ctx);
  return ctx.SMC_LEVELS;
}

function extractInlineFn(name) {
  const html = read('index.html');
  const idx = html.indexOf('function ' + name + '(');
  let i = html.indexOf('{', idx), d = 0;
  for (let j = i; j < html.length; j++) {
    if (html[j] === '{') d++;
    else if (html[j] === '}') { d--; if (!d) return html.slice(idx, j + 1); }
  }
  throw new Error('introuvable : ' + name);
}

/* Bougies plates : ATR ≈ 1 (mèches de 0,5 autour d'un corps stable) */
function flatCandles(n, mid) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ time: i, open: mid, high: mid + 0.5, low: mid - 0.5, close: mid });
  return out;
}

const synBuy = { signal: 'ACHAT', conf: 70 };

test('TP : la liquidité réelle (swing haut) est enfin utilisée quand elle offre ≥ 2R', () => {
  const L = loadLevels();
  const res = {
    H1: {
      st: { trend: 'bullish', swings: [], lastHigh: { type: 'high', index: 9, price: 112 }, lastLow: { type: 'low', index: 4, price: 97 } },
      obs: [{ type: 'bull', top: 100, bottom: 98 }], fvgs: [], pd: { eq: 105 }, sweeps: [], _c: flatCandles(20, 101),
    },
  };
  const lv = L.buildLevels(res, synBuy, 102, { minRR: 2 });
  assert.equal(lv.sourceEntry, 'OB');
  assert.equal(lv.en, 100);
  assert.ok(lv.sl < 98, 'SL sous le bas de l\'OB avec buffer ATR');
  assert.equal(lv.tp, 112, 'TP = la liquidité (swing haut), pas 2R par défaut');
  assert.equal(lv.sourceTP, 'liquidité');
});

test('TP : liquidité trop proche (< minRR) → repli sur 2R, jamais au-delà de la liquidité la plus proche', () => {
  const L = loadLevels();
  const res = {
    H1: {
      st: { trend: 'bullish', swings: [], lastHigh: { type: 'high', index: 9, price: 103.5 }, lastLow: null },
      obs: [{ type: 'bull', top: 100, bottom: 98 }], fvgs: [], pd: { eq: 105 }, sweeps: [], _c: flatCandles(20, 101),
    },
  };
  const lv = L.buildLevels(res, synBuy, 102, { minRR: 2 });
  const risk = lv.en - lv.sl;
  assert.ok(Math.abs(lv.tp - (lv.en + 2 * risk)) < 1e-9, 'TP = 2R quand la liquidité est trop proche');
});

test('Entrée FVG : retest d\'un FVG haussier ACTIF sous le prix (demande non mitigée)', () => {
  const L = loadLevels();
  const c = [
    { time: 0, open: 99.5, high: 100, low: 99, close: 100 },
    { time: 1, open: 100, high: 103, low: 100, close: 103 },
    { time: 2, open: 103, high: 104, low: 101, close: 103.5 },
  ].concat(flatCandles(14, 103.5));
  const res = {
    H1: {
      st: { trend: 'bullish', swings: [], lastHigh: { type: 'high', index: 4, price: 104 }, lastLow: null },
      obs: [], fvgs: [], pd: { eq: 102 }, sweeps: [], _c: c,
    },
  };
  const lv = L.buildLevels(res, synBuy, 103.5, { minRR: 2 });
  assert.equal(lv.sourceEntry, 'FVG');
  assert.equal(lv.en, 101, 'entrée au haut du FVG (retest)');
  assert.ok(lv.sl < 100, 'SL sous le bas du FVG + buffer');
});

test('openFvg : un FVG comblé (prix retombé en dessous) n\'est plus jamais sélectionné', () => {
  const L = loadLevels();
  const c = [
    { time: 0, open: 99.5, high: 100, low: 99, close: 100 },
    { time: 1, open: 100, high: 103, low: 100, close: 103 },
    { time: 2, open: 103, high: 104, low: 101, close: 103.5 },
    { time: 3, open: 99.5, high: 100, low: 98.5, close: 98.5 },
  ].concat(flatCandles(5, 98.5));
  assert.equal(L.openFvg(c, 'buy'), null, 'FVG haussier traversé vers le bas = mitigé = invalide');
});

test('fvgState() inline : garde les FVG actifs et exclut ceux traversés', () => {
  const fvgState = new Function('return (' + extractInlineFn('fvgState') + ')')();
  const actif = [
    { time: 0, open: 99.5, high: 100, low: 99, close: 100 },
    { time: 1, open: 100, high: 103, low: 100, close: 103 },
    { time: 2, open: 103, high: 104, low: 101, close: 104 },
  ];
  assert.equal(fvgState(actif).active.length, 1, 'FVG haussier avec prix au-dessus = actif');

  const comble = actif.concat([{ time: 3, open: 100.5, high: 100.8, low: 98, close: 98 }]);
  assert.equal(fvgState(comble).active.length, 0, 'FVG traversé vers le bas = retiré des zones actives');

  const bearActif = [
    { time: 0, open: 104.5, high: 105, low: 104, close: 104 },
    { time: 1, open: 104, high: 104, low: 101, close: 101 },
    { time: 2, open: 101, high: 100, low: 99, close: 99.5 },
  ];
  assert.equal(fvgState(bearActif).active.length, 1, 'FVG baissier avec prix en dessous = actif');
});

test('recentSweep : extrême = mèche de la bougie qui a balayé le niveau', () => {
  const L = loadLevels();
  const c = flatCandles(28, 100).concat([
    { time: 28, open: 100, high: 100.5, low: 96.8, close: 100.2 },
    { time: 29, open: 100.2, high: 100.8, low: 100, close: 100.5 },
  ]);
  const st = { swings: [{ type: 'low', index: 10, price: 97 }] };
  const sw = L.recentSweep(c, st);
  assert.equal(sw.type, 'bull');
  assert.equal(sw.extreme, 96.8, 'la mèche du sweep, pas un extrême arbitraire');
  assert.equal(sw.ref, 97);
});
