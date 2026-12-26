/* Tests du moteur sentiment MSIE (smc-sentiment.js) : classification
   provisoire (régime VIX + percentile COT), honnêteté, carte UI. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function payload(over) {
  return {
    symbol: 'EURUSD',
    sources: Object.assign({
      cot: { status: 'ok', contract: 'EURO FX', stale: false, weeks: 60,
             latest: { date: '2026-12-16', long: 219442, short: 302521, net: -83079, oi: 800000 },
             prevNet: -80000, change: -3079, percentile: 55,
             note: 'positions de référence du mardi, publication vendredi' },
      vix: { status: 'ok', value: 15.68, date: '2026-12-23', stale: false,
             note: 'VIX = options S&P 500' },
    }, over || {}),
  };
}

function makeSent(store, extra) {
  const sandbox = Object.assign({ console }, extra || {});
  sandbox.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-sentiment.js'), 'utf8'),
                  sandbox, { filename: 'smc-sentiment.js' });
  return sandbox.SMC_SENTIMENT;
}

test('classify : VIX neutre + positionnement modéré → MIXED ; VIX calme → RISK_ON', () => {
  const S = makeSent({});
  const c = S.classify('EUR/USD', payload());
  assert.equal(c.vixRegime, 'NORMAL', '15.68 entre 15 et 25 : sans extrême');
  assert.equal(c.regime, 'MIXED');
  assert.equal(c.positioning.extreme, false, '55e percentile : modéré');
  assert.equal(c.dataConfidence, 100);
  const calm = S.classify('EUR/USD', payload({
    vix: { status: 'ok', value: 12.1, date: '2026-12-23', stale: false },
  }));
  assert.equal(calm.vixRegime, 'CALM');
  assert.equal(calm.regime, 'RISK_ON');
});

test('classify : VIX > 25 → RISK_OFF, extrême COT signalé comme avertissement', () => {
  const S = makeSent({});
  const p = payload({
    vix: { status: 'ok', value: 28.4, date: '2026-12-23', stale: false },
    cot: { status: 'ok', contract: 'EURO FX', stale: false, weeks: 60,
           latest: { date: '2026-12-16', long: 300000, short: 100000, net: 200000, oi: 900000 },
           prevNet: 150000, change: 50000, percentile: 92 },
  });
  const c = S.classify('EURUSD', p);
  assert.equal(c.vixRegime, 'RISK_OFF');
  assert.equal(c.regime, 'RISK_OFF');
  assert.equal(c.positioning.extreme, true);
  assert.ok(c.positioning.label.includes('92'), 'percentile affiché');
  assert.ok(c.explanations.some((x) => x.includes('avertissement')), 'foule = avertissement');
});

test('honnêteté : instrument hors couverture COT (synthétique) → raison explicite, régime dégradé', () => {
  const S = makeSent({});
  const p = payload({ cot: { status: 'INSUFFICIENT_DATA', reason: 'instrument hors couverture COT (V75)' } });
  const c = S.classify('V75', p);
  assert.equal(c.positioning.label, 'INSUFFICIENT_DATA');
  assert.equal(c.dataConfidence, 50, 'VIX seul sur 2 sources');
  assert.ok(c.explanations.some((x) => x.includes('hors couverture')));
  assert.ok(c.regime === 'NORMAL' || c.regime === 'MIXED', 'VIX seul 15.68 → NORMAL');
});

test('honnêteté : clé FRED absente → VIX indisponible avec la raison du backend', () => {
  const S = makeSent({});
  const p = payload({ vix: { status: 'INSUFFICIENT_DATA', reason: 'cle FRED absente (variable FRED_API_KEY)' } });
  const c = S.classify('EURUSD', p);
  assert.ok(c.explanations.some((x) => x.includes('FRED_API_KEY')));
  assert.equal(c.dataConfidence, 50);
});

test('loadData : pont puis cache ; sans pont → erreur claire', async () => {
  const store = { smc_wt_url: 'http://192.168.1.50:8000' };
  const calls = [];
  const S = makeSent(store, {
    fetch: async (url) => { calls.push(url); return { ok: true, json: async () => payload() }; },
  });
  const r1 = await S.loadData('EUR/USD');
  assert.equal(r1.from, 'pont');
  assert.equal(calls[0], 'http://192.168.1.50:8000/api/sentiment?symbol=EUR%2FUSD');
  const r2 = await S.loadData('EUR/USD');
  assert.equal(r2.from, 'cache');
  assert.equal(calls.length, 1);
  const S2 = makeSent({}, {});
  await assert.rejects(() => S2.loadData('EUR/USD'), /pont non configuré/);
});

test('carte UI : injectée après la carte FIE, refresh rend régime + explications', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp({ storage: { smc_bg_confirm: 'off' } });
  await a.flush();
  assert.deepEqual(a.bootErrors, []);
  assert.ok(a.doc.getElementById('sent-card'), 'carte MSIE présente');
  assert.ok(a.doc.getElementById('fund-card'), 'carte FIE toujours présente');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(/smc-sentiment\.js/.test(html), 'script chargé par la page');
  a.sandbox.fetch = async () => ({ ok: true, json: async () => payload() });
  a.sandbox.localStorage.setItem('smc_wt_url', 'http://127.0.0.1:8000');
  a.doc.getElementById('symbol').value = 'EUR/USD';
  a.doc.getElementById('sent-run').click();
  await a.flush();
  const out = a.doc.getElementById('sent-out').innerHTML;
  assert.ok(out.includes('RISK_') || out.includes('MIXED') || out.includes('UNCERTAIN'), 'régime affiché');
  assert.ok(out.includes('percentile'), 'explication COT');
  assert.ok(out.includes('n\'invente rien') || out.includes('invente rien'), 'rappel honnêteté');
  assert.ok(out.includes('-83079'), 'net COT affiché');
});
