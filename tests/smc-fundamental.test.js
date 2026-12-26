/* Tests du moteur fondamental FIE (smc-fundamental.js) : biais métaux à
   3 facteurs (seuils exacts), honnêteté INSUFFICIENT_DATA, carte UI. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function payload(over) {
  const ok = (value, stale) => ({ status: 'ok', value, stale: !!stale, date: '2026-12-24', unit: '%' });
  return {
    symbol: 'XAUUSD',
    sources: {
      fred: { status: 'ok', series: Object.assign({
        DFII10: ok(0.8), T10Y2Y: ok(-0.3), VIXCLS: ok(28, false),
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

test('biais métaux : taux réel faible + courbe inversée + VIX élevé → BULLISH', () => {
  const F = makeFund({});
  const b = F.biasOf('XAU/USD', payload());
  assert.equal(b.bias, 'BULLISH');
  assert.equal(b.score, 86, '50 + 3 × 12');
  assert.equal(b.confidence, 100);
  assert.equal(b.factors.length, 3);
  assert.ok(b.factors[0].includes('attractif'));
});

test('biais métaux : taux réel élevé + courbe forte + VIX calme → BEARISH ou NEUTRAL selon poids', () => {
  const F = makeFund({});
  const p = payload({ fred: { DFII10: { status: 'ok', value: 2.5, stale: false, unit: '%' },
                              T10Y2Y: { status: 'ok', value: 2.4, stale: false, unit: '%' },
                              VIXCLS: { status: 'ok', value: 14, stale: false } } });
  const b = F.biasOf('XAGUSD', p);
  assert.equal(b.score, 26, '50 − 2 × 12 : deux facteurs baissiers, VIX calme pèse 0');
  assert.equal(b.bias, 'BEARISH', '≤ 38');
});

test('biais : zone neutre du taux réel et VIX calme → NEUTRAL', () => {
  const F = makeFund({});
  const p = payload({ fred: { DFII10: { status: 'ok', value: 1.8, stale: false, unit: '%' },
                              T10Y2Y: { status: 'ok', value: 1.0, stale: false, unit: '%' },
                              VIXCLS: { status: 'ok', value: 15, stale: false } } });
  const b = F.biasOf('XAUUSD', p);
  assert.equal(b.score, 50);
  assert.equal(b.bias, 'NEUTRAL');
});

test('honnêteté : données périmées neutralisées, < 2 facteurs → INSUFFICIENT_DATA', () => {
  const F = makeFund({});
  const p = payload({ fred: { DFII10: { status: 'ok', value: 0.8, stale: true, unit: '%' },
                              T10Y2Y: { status: 'ok', value: -0.3, stale: true, unit: '%' },
                              VIXCLS: { status: 'ok', value: 28, stale: false } } });
  const b = F.biasOf('XAUUSD', p);
  assert.equal(b.bias, 'INSUFFICIENT_DATA', '1 seul facteur frais');
  assert.ok(b.reason.includes('2/3') || b.reason.includes('facteurs'));
  assert.equal(b.confidence, 33);
});

test('biais forex : EURUSD calculé (conviction USD 2/3 facteurs du payload métaux → NEUTRAL)', () => {
  const F = makeFund({});
  const b = F.biasOf('EUR/USD', payload());
  assert.equal(b.bias, 'NEUTRAL');
  assert.equal(b.confidence, 67, '2 facteurs FRED disponibles sur 3 (pas de FEDFUNDS)');
});

test('loadData : passe par le pont configuré et met en cache ; sans pont → erreur claire', async () => {
  const store = { smc_wt_url: 'http://192.168.1.50:8000' };
  const calls = [];
  const F = makeFund(store, {
    fetch: async (url) => { calls.push(url); return { ok: true, json: async () => payload() }; },
  });
  const r1 = await F.loadData('XAU/USD');
  assert.equal(r1.from, 'pont');
  assert.equal(calls[0], 'http://192.168.1.50:8000/api/fundamental?symbol=XAU%2FUSD');
  const r2 = await F.loadData('XAU/USD');
  assert.equal(r2.from, 'cache', 'deuxième appel servi du cache local');
  assert.equal(calls.length, 1);

  const F2 = makeFund({}, {});
  await assert.rejects(() => F2.loadData('XAU/USD'), /pont non configuré/);
});

test('carte UI : injectée dans p-analyze, refresh rend les faits et le biais', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp({ storage: { smc_bg_confirm: 'off' } });
  const card = a.doc.getElementById('fund-card');
  assert.ok(card, 'carte FIE présente');
  assert.ok(a.doc.getElementById('fund-run'));
  assert.deepEqual(a.bootErrors, []);
  a.sandbox.fetch = async () => ({ ok: true, json: async () => payload() });
  a.sandbox.localStorage.setItem('smc_wt_url', 'http://127.0.0.1:8000');
  a.doc.getElementById('symbol').value = 'XAU/USD';
  a.doc.getElementById('fund-run').click();
  await a.flush();
  const out = a.doc.getElementById('fund-out').innerHTML;
  assert.ok(out.includes('BULLISH'), 'verdict affiché');
  assert.ok(out.includes('Taux réel'), 'facteurs listés');
  assert.ok(out.includes('contexte, pas un signal'), 'rappel de périmètre');
  assert.ok(out.includes('1.0695'), 'taux ECB affiché');
});
