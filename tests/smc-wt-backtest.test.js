/* Tests « indices Welltrade dans le backtest » : catalogue du backtest qui suit
   la source (Mix → SYMBOLS + Welltrade ; deriv → sans Welltrade), familial
   (bt-family), groupes (bt-groups), select individuel (bt-symbol), screener. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

test('mode Mix (défaut) : Welltrade — Synthétiques présent dans famille et groupes', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, []);
  const fam = a.doc.getElementById('bt-family').innerHTML;
  assert.ok(fam.includes('Welltrade — Synthétiques'), 'famille Welltrade dans bt-family');
  const grp = a.doc.getElementById('bt-groups').innerHTML;
  assert.ok(grp.includes('FX Vol 20'), 'FX Vol 20 dans les groupes');
  assert.ok(grp.includes('PainX 400'), 'PainX 400 dans les groupes');
  assert.ok(grp.includes('EUR/USD'), 'les familles Deriv restent présentes');
  const symOpts = a.doc.getElementById('bt-symbol').innerHTML;
  assert.ok(symOpts.includes('FX Vol 20'), 'FX Vol 20 dans le select individuel');
});

test('source Deriv seule : pas de Welltrade dans le catalogue du backtest', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp({ storage: { smc_src: 'deriv' } });
  await a.flush();
  assert.deepEqual(a.bootErrors, []);
  const grp = a.doc.getElementById('bt-groups').innerHTML;
  assert.ok(!grp.includes('FX Vol 20'), 'Welltrade absent en source deriv');
  assert.ok(grp.includes('EUR/USD'), 'SYMBOLS seul en source deriv');
});

test('screener : Welltrade inclus quand le pont route les synthétiques', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp();
  a.sandbox.DERIV_MAP = { 'EUR/USD': 'frxEURUSD' };
  a.sandbox.routeSource = (s) => (s === 'FX Vol 20' ? 'welltrade' : 'deriv');
  a.sandbox.WT_SYMBOLS = ['FX Vol 20', 'PainX 400'];
  a.sandbox.SMC_CASCADE = Object.assign({}, a.sandbox.SMC_CASCADE, {
    runBacktest: async () => ({ runs: {}, tradesByStyle: {}, dedup: { confirmedCount: 0, confirmed: [] } }),
  });
  const called = [];
  const prev = a.sandbox.SMC_CASCADE.runBacktest;
  a.sandbox.SMC_CASCADE.runBacktest = async (sym) => { called.push(sym); return prev(sym); };
  a.doc.getElementById('sc-run').click();
  await a.flush();
  assert.ok(called.includes('FX Vol 20'), 'FX Vol 20 scanné');
  assert.ok(called.includes('PainX 400'), 'PainX 400 scanné');
  assert.ok(called.includes('EUR/USD'), 'Deriv toujours scanné');
});

test('screener : Welltrade exclu en source Deriv seule', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp({ storage: { smc_src: 'deriv' } });
  a.sandbox.DERIV_MAP = { 'EUR/USD': 'frxEURUSD' };
  a.sandbox.routeSource = () => 'deriv';
  a.sandbox.WT_SYMBOLS = ['FX Vol 20'];
  a.sandbox.SMC_CASCADE = Object.assign({}, a.sandbox.SMC_CASCADE, {
    runBacktest: async () => ({ runs: {}, tradesByStyle: {}, dedup: { confirmedCount: 0, confirmed: [] } }),
  });
  const called = [];
  const prev = a.sandbox.SMC_CASCADE.runBacktest;
  a.sandbox.SMC_CASCADE.runBacktest = async (sym) => { called.push(sym); return prev(sym); };
  a.doc.getElementById('sc-run').click();
  await a.flush();
  assert.deepEqual(JSON.parse(JSON.stringify(called)), ['EUR/USD']);
});
