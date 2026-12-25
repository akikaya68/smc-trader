'use strict';

/* Invalidation SMC : un setup est annulé quand sa structure d'origine est
   détruite — CHoCH contre le biais, clôture au-delà du creux/sommet structurel,
   ou Order Block d'entrée entièrement mitigé. Contrôle sur la dernière bougie
   fermée du timeframe d'entrée. */

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildApp } = require('./helpers/app.js');

function stTF(events, lastLow, lastHigh) {
  return { st: { trend: 'bullish', events, swings: [], lastLow: lastLow || null, lastHigh: lastHigh || null },
    obs: [], fvgs: [], pd: { high: 110, low: 95, eq: 102.5, zone: 'discount', pos: '50.0' }, sweeps: [], dir: 'bullish', strength: 70 };
}
const BUY = { signal: 'ACHAT', cls: 'buy', conf: 70 };

test('invalidation : CHoCH contraire au biais → setup annulé avec la raison', async () => {
  const a = buildApp();
  await a.flush();
  const res = { H1: stTF([{ type: 'BOS', dir: 'bull', price: 105, index: 5 }], { type: 'low', index: 8, price: 98 }), M15: stTF([{ type: 'BOS', dir: 'bull', price: 104, index: 5 }, { type: 'CHoCH', dir: 'bear', price: 99, index: 12 }], { type: 'low', index: 13, price: 98 }) };
  const lv = { en: 100, sl: 99, tp: 104, rr: '1:4', rrNum: 4, obUsed: { type: 'bull', top: 100, bottom: 99 } };
  const why = a.sandbox.smcInvalidation(res, BUY, lv, 100.5);
  assert.ok(why, 'invalidation détectée');
  assert.match(String(why), /CHoCH baissier/, 'raison : changement de caractère baissier');
});

test('invalidation : clôture sous le dernier creux → structure haussière cassée', async () => {
  const a = buildApp();
  await a.flush();
  const res = { H1: stTF([{ type: 'BOS', dir: 'bull', price: 105, index: 5 }], { type: 'low', index: 9, price: 98.5 }), M15: stTF([{ type: 'BOS', dir: 'bull', price: 105, index: 5 }], { type: 'low', index: 9, price: 98.5 }) };
  const lv = { en: 100, sl: 99, tp: 104, rr: '1:4', rrNum: 4, obUsed: { type: 'bull', top: 100, bottom: 99 } };
  const why = a.sandbox.smcInvalidation(res, BUY, lv, 98.2);
  assert.ok(why, 'invalidation détectée');
  assert.match(String(why), /clôture sous le dernier creux/, 'raison : creux structurel cassé en clôture');
});

test('invalidation : order block d\'entrée cassé en clôture → demande invalidée', async () => {
  const a = buildApp();
  await a.flush();
  const res = { H1: stTF([{ type: 'BOS', dir: 'bull', price: 105, index: 5 }], { type: 'low', index: 9, price: 97 }), M15: stTF([{ type: 'BOS', dir: 'bull', price: 105, index: 5 }], { type: 'low', index: 9, price: 97 }) };
  const lv = { en: 100, sl: 99, tp: 104, rr: '1:4', rrNum: 4, obUsed: { type: 'bull', top: 100, bottom: 99 } };
  const why = a.sandbox.smcInvalidation(res, BUY, lv, 98.8);
  assert.ok(why, 'invalidation détectée');
  assert.match(String(why), /order block haussier cassé/, 'raison : OB entièrement mitigé');
});

test('invalidation : vente — clôture au-dessus du dernier sommet', async () => {
  const a = buildApp();
  await a.flush();
  const SELL = { signal: 'VENTE', cls: 'sell', conf: 70 };
  const res = { H1: stTF([{ type: 'BOS', dir: 'bear', price: 96, index: 5 }], { type: 'low', index: 9, price: 97 }, { type: 'high', index: 8, price: 103 }), M15: stTF([{ type: 'BOS', dir: 'bear', price: 96, index: 5 }], { type: 'low', index: 9, price: 97 }, { type: 'high', index: 8, price: 103 }) };
  const lv = { en: 100, sl: 101, tp: 96, rr: '1:4', rrNum: 4, obUsed: { type: 'bear', top: 101, bottom: 100 } };
  const why = a.sandbox.smcInvalidation(res, SELL, lv, 103.5);
  assert.ok(why, 'invalidation détectée');
  assert.match(String(why), /clôture au-dessus du dernier sommet/, 'raison : sommet structurel cassé');
});

test('invalidation : setup structurellement sain → null (pas de faux positif)', async () => {
  const a = buildApp();
  await a.flush();
  const res = { H1: stTF([{ type: 'BOS', dir: 'bull', price: 105, index: 5 }], { type: 'low', index: 9, price: 98 }), M15: stTF([{ type: 'BOS', dir: 'bull', price: 105, index: 5 }], { type: 'low', index: 9, price: 98 }) };
  const lv = { en: 100, sl: 99, tp: 104, rr: '1:4', rrNum: 4, obUsed: { type: 'bull', top: 100, bottom: 99 } };
  assert.equal(a.sandbox.smcInvalidation(res, BUY, lv, 100.5), null, 'prix au-dessus du creux et de l\'OB : setup valide');
  assert.equal(a.sandbox.smcInvalidation(res, { signal: 'ATTENDRE', cls: 'wait', conf: 40 }, lv, 98), null, 'ATTENDRE : rien à invalider');
});

test('levels : le prix courant sous le haut de l\'OB → l\'OB d\'entrée est exposé (obUsed)', async () => {
  const a = buildApp();
  await a.flush();
  const candles = Array.from({ length: 30 }, (_, i) => ({ time: i, open: 100.5, high: 101.2, low: 100.4, close: 101 }));
  const res = { H1: { st: { trend: 'bullish', events: [], swings: [], lastLow: null, lastHigh: null }, obs: [{ type: 'bull', top: 100, bottom: 99 }], fvgs: [], pd: { eq: 105, zone: 'discount' }, sweeps: [], dir: 'bullish', strength: 70, _c: candles } };
  const lv = a.sandbox.levels(res, BUY, 101);
  assert.ok(lv.obUsed, 'OB d\'entrée exposé');
  assert.equal(+lv.obUsed.top, 100, 'haut de l\'OB = entrée');
  assert.equal(+lv.obUsed.bottom, 99, 'bas de l\'OB');
});

test('analyse complète : l\'invalidation s\'exécute sans erreur dans le chemin réel', async () => {
  const a = buildApp();
  await a.flush();
  a.sandbox.localStorage.setItem('smc_src', 'deriv');
  a.doc.getElementById('symbol').value = 'EUR/USD';
  a.doc.getElementById('mtf').value = 'h1m15';
  a.doc.getElementById('an-scope').value = 'one';
  await a.sandbox.runAnalysis();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur pendant l\'analyse : ' + a.bootErrors.join(' | '));
  assert.ok(a.sandbox.lastAnalysis, 'analyse produite');
});
