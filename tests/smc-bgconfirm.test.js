/* Tests du mode « confirmation en arrière-plan » (smc_bg_confirm, défaut ON) :
   cartes FIE/MSIE/confluence masquées, Decision Center présent et fonctionnel,
   biais forex étendu (conviction USD 3 facteurs), toggle d2-bg. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function payloadFx(over) {
  const ok = (value) => ({ status: 'ok', value, stale: false, date: '2026-12-24', unit: '%' });
  return {
    symbol: 'EURUSD',
    sources: {
      fred: { status: 'ok', series: Object.assign({
        DFII10: ok(3.0), VIXCLS: ok(30), FEDFUNDS: ok(4.5),
      }, over && over.fred ? over.fred : {}) },
      ecb: { status: 'ok', rates: { USD: { status: 'ok', rate: 1.0695, date: '2026-12-24' } } },
    },
  };
}

function makeFund(store, extra) {
  const sandbox = Object.assign({ console }, extra || {});
  sandbox.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-fundamental.js'), 'utf8'),
                  sandbox, { filename: 'smc-fundamental.js' });
  return sandbox.SMC_FUNDAMENTAL;
}

test('biais forex : conviction USD forte → EURUSD BEARISH, USDJPY BULLISH', () => {
  const F = makeFund({});
  const eur = F.biasOf('EUR/USD', payloadFx());
  assert.equal(eur.bias, 'BEARISH');
  assert.equal(eur.score, 14);
  assert.equal(eur.confidence, 100);
  assert.ok(eur.factors.some((x) => x.includes('FEDFUNDS')), 'facteur Fed funds explicite');
  const jpy = F.biasOf('USD/JPY', payloadFx());
  assert.equal(jpy.bias, 'BULLISH');
  assert.equal(jpy.score, 86);
});

test('biais forex : USD neutre → NEUTRAL, paires sans USD → INSUFFICIENT_DATA', () => {
  const F = makeFund({});
  const neut = F.biasOf('EUR/USD', payloadFx({ fred: { DFII10: { status: 'ok', value: 1.8, stale: false }, VIXCLS: { status: 'ok', value: 15, stale: false }, FEDFUNDS: { status: 'ok', value: 2, stale: false } } }));
  assert.equal(neut.bias, 'NEUTRAL');
  assert.equal(neut.score, 50);
  const nog = F.biasOf('EUR/GBP', payloadFx());
  assert.equal(nog.bias, 'INSUFFICIENT_DATA');
  const few = F.biasOf('EUR/USD', payloadFx({ fred: { DFII10: { status: 'ok', value: 3.0, stale: false }, VIXCLS: { status: 'INSUFFICIENT_DATA', reason: 'x' }, FEDFUNDS: { status: 'INSUFFICIENT_DATA', reason: 'x' } } }));
  assert.equal(few.bias, 'INSUFFICIENT_DATA');
  assert.ok(String(few.reason).includes('1/3'), 'raison honnête : facteurs disponibles');
});

test('mode arrière-plan par défaut : cartes masquées, Decision Center présent', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, []);
  assert.equal(a.doc.getElementById('fund-card'), null, 'carte FIE masquée');
  assert.equal(a.doc.getElementById('sent-card'), null, 'carte MSIE masquée');
  assert.equal(a.doc.getElementById('confl-card'), null, 'carte confluence masquée');
  assert.ok(a.doc.getElementById('d2-card'), 'Decision Center présent');
  assert.ok(a.doc.getElementById('d2-bg'), 'interrupteur arrière-plan présent');
  const box = a.doc.getElementById('d2-bg');
  assert.equal(box.checked, true, 'arrière-plan coché par défaut');
});

test('mode off explicite : les trois cartes reviennent', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp({ storage: { smc_bg_confirm: 'off' } });
  await a.flush();
  assert.deepEqual(a.bootErrors, []);
  assert.ok(a.doc.getElementById('fund-card'), 'carte FIE présente');
  assert.ok(a.doc.getElementById('sent-card'), 'carte MSIE présente');
  assert.ok(a.doc.getElementById('confl-card'), 'carte confluence présente');
});

test('en arrière-plan, la confluence reste calculable pour la décision', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp();
  await a.flush();
  a.sandbox.SMC_FUNDAMENTAL = {
    loadData: async () => ({ payload: {}, from: 'cache' }),
    biasOf: () => ({ bias: 'BULLISH', score: 62, confidence: 100, factors: ['⚪ Taux réel neutre'] }),
  };
  a.sandbox.SMC_SENTIMENT = {
    loadData: async () => ({ payload: {}, from: 'cache' }),
    classify: () => ({ regime: 'RISK_OFF', vixRegime: 'NORMAL', positioning: { label: 'MODÉRÉ (55e)', extreme: false } }),
  };
  a.sandbox.lastAnalysis = { sym: 'XAU/USD', signal: 'ACHAT', conf: 70 };
  const r = await a.sandbox.SMC_CONFLUENCE.compute('XAUUSD');
  assert.equal(r.matrix.fundamental, 'BULLISH', 'FIE lu malgré les cartes masquées');
  assert.ok(r.label, 'synthèse produite');
});

test('toggle d2-bg : écrit smc_bg_confirm dans localStorage', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp();
  const box = a.doc.getElementById('d2-bg');
  const fire = () => (box._listeners.change || []).forEach((f) => f({ preventDefault() {}, target: box }));
  box.checked = false;
  fire();
  assert.equal(a.sandbox.localStorage.getItem('smc_bg_confirm'), 'off');
  box.checked = true;
  fire();
  assert.equal(a.sandbox.localStorage.getItem('smc_bg_confirm'), 'on');
});
