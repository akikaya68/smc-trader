'use strict';

/* Walk-forward : verdicts atteignables et dates lisibles.
   Corrections couvertes :
   - pickBest exigeait ≥ 30 trades IS (plancher 10) : inatteignable avec le
     moteur SMC filtrant → l'OOS n'était JAMAIS lancé (0 trades partout) ;
   - les fenêtres OOS affichaient 1970 : les horodatages des bougies figées
     sont en SECONDES et étaient passés à new Date() comme millisecondes ;
   - seuil de verdict OOS configurable (100 honnête par défaut, 50/30
     exploratoires) au lieu d'un 100 figé inatteignable sur les jeux actuels. */

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildApp } = require('./helpers/app.js');

const SEC0 = 1700000000;
const candles = (step, n) => Array.from({ length: n }, (_, i) => ({
  time: SEC0 + i * step, open: 1, high: 2, low: 0.5, close: 1.5,
}));

/* Moteur mocké : 3 appels IS (un par mode d'entrée) puis 1 OOS par fold.
   Retourne aussi le nombre d'appels OOS pour prouver que l'OOS tourne. */
function mockEngine(a, isN, oosN) {
  const state = { oosCalls: 0 };
  let calls = 0;
  a.sandbox.simulateMTF = (series, mode, em, opts) => {
    calls++;
    const keys = Object.keys(series || {});
    const base = series[keys[keys.length - 1]] || [];
    const t = base.length ? base[base.length - 1].time : 0;
    if (calls % 4 !== 0) {
      return { trades: Array.from({ length: isN }, (_, i) => ({ R: i % 2 ? 1.5 : -1, entryTime: t, result: i % 2 ? 'tp' : 'sl' })) };
    }
    state.oosCalls++;
    return { trades: Array.from({ length: oosN }, (_, i) => ({ R: i % 3 === 0 ? -1 : 1.2, entryTime: null, time: t, result: i % 3 === 0 ? 'sl' : 'tp' })) };
  };
  return state;
}

async function appWithDataset() {
  const a = buildApp({});
  await a.flush();
  const data = { 'XAU/USD|H1': candles(3600, 400), 'XAU/USD|M15': candles(900, 400) };
  a.sandbox.SMC_DATASET.importFromText(JSON.stringify({ version: 1, index: {}, data }));
  return a;
}

test('WF : l\u2019OOS tourne d\u00e8s 5 trades IS (avant : pickBest exigeait 30 \u2192 0 trades partout)', async () => {
  const a = await appWithDataset();
  const state = mockEngine(a, 6, 8);
  const r = await a.sandbox.SMC_WF.run({ symbol: 'XAU/USD', mode: 'h1m15', folds: 4, bal: 1000, riskPct: 1 });
  assert.equal(state.oosCalls, 4, 'l\u2019OOS est simul\u00e9 pour chaque fen\u00eatre');
  assert.equal(r.oosTrades, 32, 'les trades OOS sont comptabilis\u00e9s');
  assert.ok(r.rows.every((w) => w.chosen !== '—'), 'une config IS est choisie \u00e0 chaque fen\u00eatre');
});

test('WF : les fen\u00eatres OOS affichent de vraies dates (horodatages en secondes \u00d7 1000)', async () => {
  const a = await appWithDataset();
  mockEngine(a, 6, 8);
  const r = await a.sandbox.SMC_WF.run({ symbol: 'XAU/USD', mode: 'h1m15', folds: 4, bal: 1000, riskPct: 1 });
  const expected = new Date((SEC0 + 100 * 900) * 1000).toISOString().slice(0, 10);
  assert.ok(!r.rows[0].oosFrom.startsWith('1970'), 'plus de date \u00e9poque 1970 : ' + r.rows[0].oosFrom);
  assert.equal(r.rows[0].oosFrom, expected);
});

test('WF : seuil OOS par d\u00e9faut 100 (honn\u00eate) \u2014 32 trades restent insuffisants', async () => {
  const a = await appWithDataset();
  mockEngine(a, 6, 8);
  const r = await a.sandbox.SMC_WF.run({ symbol: 'XAU/USD', mode: 'h1m15', folds: 4, bal: 1000, riskPct: 1 });
  assert.equal(r.minOosTrades, 100);
  assert.match(r.verdict, /DONN\u00c9ES INSUFFISANTES/);
  assert.equal(r.ok, false);
});

test('WF : seuil OOS 30 (exploratoire) \u2014 32 trades donnent un verdict explicite', async () => {
  const a = await appWithDataset();
  mockEngine(a, 6, 8);
  const r = await a.sandbox.SMC_WF.run({ symbol: 'XAU/USD', mode: 'h1m15', folds: 4, bal: 1000, riskPct: 1, minOos: 30 });
  assert.equal(r.minOosTrades, 30);
  assert.match(r.verdict, /Edge OOS positif/);
  assert.match(r.verdict, /exploratoire/);
  assert.equal(r.ok, true);
});

test('pickBest : plancher 5 trades IS', () => {
  const { buildApp: b } = require('./helpers/app.js');
  const a = b({});
  const WF = a.sandbox.SMC_WF;
  const best = WF.pickBest([
    { entryMode: 'mid', stats: { n: 4, expectancyR: 9 } },
    { entryMode: 'edge', stats: { n: 6, expectancyR: 1 } },
  ]);
  assert.ok(best, '6 trades IS suffisent d\u00e9sormais \u00e0 choisir une config');
  assert.equal(best.entryMode, 'edge', 'le mode \u00e0 4 trades (sous le plancher 5) est \u00e9cart\u00e9');
  assert.equal(WF.pickBest([{ entryMode: 'edge', stats: { n: 4, expectancyR: 9 } }]), null, '4 trades : aucun choix');
});

test('rapport : cellVerdict respecte le seuil du rapport (minOosTrades)', () => {
  const { buildApp: b } = require('./helpers/app.js');
  const a = b({});
  const R = a.sandbox.SMC_WF_REPORT;
  assert.equal(R.cellVerdict({ oosTrades: 40, oosTotalR: 2, minOosTrades: 30 }).k, 'pass', '40 trades au seuil 30 : valid\u00e9');
  assert.equal(R.cellVerdict({ oosTrades: 40, oosTotalR: 2 }).k, 'insufficient', 'sans seuil explicite : 100 par d\u00e9faut');
  assert.equal(R.cellVerdict({ oosTrades: 99, oosTotalR: 5 }).k, 'insufficient');
  assert.equal(R.cellVerdict({ oosTrades: 120, oosTotalR: -3 }).k, 'fail');
});
