/* Tests du Screener cascade (smc-screener.js) : agrégat pur, classement
   honnête (MIN_TRADES), balayage arrière-plan avec reprise, stop, reset. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

function fakeRes(rs) {
  /* rs : { style: [R, ...] } (nombres ou {R}) → structure runBacktest */
  const num = (x) => (typeof x === 'object' ? +x.R : +x);
  const runs = {}, tradesByStyle = {};
  let bal = 1000;
  for (const k of Object.keys(rs)) {
    const trades = rs[k].map((x) => ({ R: num(x) }));
    const risk = 10;
    let b = 1000;
    for (const t of trades) b += t.R * risk;
    runs[k] = { trades, final: b };
    tradesByStyle[k] = trades;
    bal = b;
  }
  return { runs, tradesByStyle, dedup: { confirmedCount: rs.fond ? 2 : 0, confirmed: [] } };
}

test('aggregate : stats globales et par style, confirmedCount lu', () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp();
  const S = a.sandbox.SMC_SCREENER;
  const agg = S.aggregate(fakeRes({ fond: [{ R: 2 }, { R: -1 }], intraday: [{ R: 1.5 }] }));
  assert.equal(agg.n, 3);
  assert.equal(agg.totR, 2.5);
  assert.equal(agg.wr, 67);
  assert.equal(agg.bestStyle, 'intraday', 'style au meilleur R total (1,5 > 1)');
  assert.equal(agg.confirmed, 2);
  assert.equal(agg.per.fond.R, 1);
  assert.equal(agg.per.intraday.R, 1.5);
});

test('rankResults : MIN_TRADES sépare meilleurs / échantillon insuffisant', () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp();
  const S = a.sandbox.SMC_SCREENER;
  const items = [
    { sym: 'A', agg: { n: 20, totR: 5, error: null } },
    { sym: 'B', agg: { n: 30, totR: 12, error: null } },
    { sym: 'C', agg: { n: 4, totR: 99, error: null } },
    { sym: 'D', agg: { error: 'pas de bougies' } },
  ];
  const r = S.rankResults(items);
  assert.deepEqual(JSON.parse(JSON.stringify(r.best.map((x) => x.sym))), ['B', 'A']);
  assert.deepEqual(JSON.parse(JSON.stringify(r.thin.map((x) => x.sym))), ['C']);
  assert.ok(!r.best.some((x) => x.sym === 'C'), '99 R avec 4 trades ne doit PAS être classé meilleur');
});

test('UI : carte présente, balayage complet du catalogue, résultats rendus et persistés', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp({ storage: { smc_src: 'deriv' } });
  await a.flush();
  assert.deepEqual(a.bootErrors, []);
  assert.ok(a.doc.getElementById('sc-card'), 'carte screener présente');
  assert.ok(/smc-screener\.js/.test(fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8')), 'script chargé par la page');

  a.sandbox.DERIV_MAP = { 'EUR/USD': 'frxEURUSD', 'Volatility 100 Index': 'R_100', 'Boom 500 Index': 'BOOM500' };
  a.sandbox.SMC_CASCADE = Object.assign({}, a.sandbox.SMC_CASCADE, {
    runBacktest: async (sym) => fakeRes({ fond: [{ R: 1 }, { R: -0.5 }, { R: 2 }], swing: [{ R: 0.8 }] }),
  });

  const called = [];
  const realRun = a.sandbox.SMC_CASCADE.runBacktest;
  a.sandbox.SMC_CASCADE.runBacktest = async (sym, opts) => { called.push(sym); assert.equal(opts.count, 1500); return realRun(sym, opts); };

  a.doc.getElementById('sc-run').click();
  await a.flush();
  assert.equal(called.length, 3, 'les 3 instruments du catalogue passent au screener');
  assert.deepEqual(JSON.parse(JSON.stringify(a.sandbox.SMC_SCREENER.isRunning())), false);

  const st = a.sandbox.SMC_SCREENER.state();
  assert.equal(Object.keys(st.done).length, 3);
  assert.ok(!st.done['EUR/USD'].error);

  const out = a.doc.getElementById('sc-out').innerHTML;
  assert.ok(out.includes('Total R'), 'tableau de classement rendu');
  assert.ok(out.includes('≥ 10 trades'), 'seuil honnête affiché');
  assert.ok(out.includes('backtest'), 'rappel honnêteté présent');
});

test('reprise : les instruments déjà traités ne sont pas recalculés', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp({ storage: { smc_src: 'deriv', smc_screener_v1: JSON.stringify({ done: { 'EUR/USD': { n: 12, totR: 3, wr: 50, pf: 1.5, per: {}, bestStyle: 'fond', confirmed: 1 } } }) } });
  a.sandbox.DERIV_MAP = { 'EUR/USD': 'frxEURUSD', 'USD/JPY': 'frxUSDJPY' };
  a.sandbox.SMC_CASCADE = Object.assign({}, a.sandbox.SMC_CASCADE, {
    runBacktest: async () => fakeRes({ fond: [{ R: 1 }] }),
  });
  const called = [];
  const prev = a.sandbox.SMC_CASCADE.runBacktest;
  a.sandbox.SMC_CASCADE.runBacktest = async (sym) => { called.push(sym); return prev(sym); };
  a.doc.getElementById('sc-run').click();
  await a.flush();
  assert.deepEqual(JSON.parse(JSON.stringify(called)), ['USD/JPY'], 'seul l\'instrument manquant est traité');
});

test('stop : isRunning repasse à false, pas de crash', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp();
  const S = a.sandbox.SMC_SCREENER;
  assert.equal(S.isRunning(), false);
  S.stop();
  assert.equal(S.isRunning(), false);
  S.reset();
  assert.deepEqual(a.bootErrors, []);
});

test('archivage : les bougies du screener rejoignent SMC_DATASET puis Supabase', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp({ storage: { smc_src: 'deriv' } });
  await a.flush();
  a.sandbox.DERIV_MAP = { 'EUR/USD': 'frxEURUSD' };
  const fakeRes2 = Object.assign(fakeRes({ fond: [{ R: 1 }] }), {
    candles: { D1: [{ time: 1, close: 1 }], H4: [{ time: 2, close: 2 }], H1: [{ time: 3, close: 3 }] },
  });
  a.sandbox.SMC_CASCADE = Object.assign({}, a.sandbox.SMC_CASCADE, { runBacktest: async () => fakeRes2 });
  const puts = [];
  a.sandbox.SMC_DATASET = { store: (sym, tf) => { puts.push(sym + '|' + tf); return { ok: true, count: 100, added: 100, resumed: false }; } };
  const pushed = [];
  a.sandbox.SMC_CLOUD_DATASET = { push: async (keys) => { pushed.push(keys); return { ok: true, count: keys.length }; } };

  a.doc.getElementById('sc-run').click();
  await a.flush();
  assert.deepEqual(JSON.parse(JSON.stringify(puts)), ['EUR/USD|D1', 'EUR/USD|H4', 'EUR/USD|H1'],
    'chaque TF téléchargé est archivé dans le jeu figé');
  assert.equal(a.sandbox.SMC_SCREENER.state().done['EUR/USD'].archived, 3, 'compteur d\u2019archivage visible');
  assert.equal(pushed.length, 1, 'un seul push cloud en fin de screener');
  assert.deepEqual(JSON.parse(JSON.stringify(pushed[0])), ['EUR/USD|D1', 'EUR/USD|H4', 'EUR/USD|H1'],
    'push limité aux clés archivées par CE screener');
  assert.deepEqual(a.bootErrors, []);
});

test('archivage : sans candles (ancien mock) ni cloud → aucun crash, honnêteté', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp({ storage: { smc_src: 'deriv' } });
  await a.flush();
  a.sandbox.DERIV_MAP = { 'EUR/USD': 'frxEURUSD' };
  a.sandbox.SMC_CASCADE = Object.assign({}, a.sandbox.SMC_CASCADE, { runBacktest: async () => fakeRes({ fond: [{ R: 1 }] }) });
  a.sandbox.SMC_DATASET = { store: () => { throw new Error('ne doit PAS être appelé'); } };
  a.sandbox.SMC_CLOUD_DATASET = { push: async () => { throw new Error('ne doit PAS être appelé'); } };

  a.doc.getElementById('sc-run').click();
  await a.flush();
  assert.ok(a.sandbox.SMC_SCREENER.state().done['EUR/USD'], 'screener terminé normalement');
  assert.ok(!a.sandbox.SMC_SCREENER.state().done['EUR/USD'].archived, 'pas de compteur archivage sans candles');
  assert.deepEqual(a.bootErrors, []);
});

test('archivage : échec du push cloud annoncé honnêtement, clés conservées', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp({ storage: { smc_src: 'deriv' } });
  await a.flush();
  a.sandbox.DERIV_MAP = { 'EUR/USD': 'frxEURUSD' };
  const fakeRes2 = Object.assign(fakeRes({ fond: [{ R: 1 }] }), { candles: { M15: [{ time: 1, close: 1 }] } });
  a.sandbox.SMC_CASCADE = Object.assign({}, a.sandbox.SMC_CASCADE, { runBacktest: async () => fakeRes2 });
  a.sandbox.SMC_DATASET = { store: () => ({ ok: true, count: 10, added: 10, resumed: false }) };
  a.sandbox.SMC_CLOUD_DATASET = { push: async () => ({ ok: false, why: 'non connecté au cloud (Réglages → Cloud)' }) };

  a.doc.getElementById('sc-run').click();
  await a.flush();
  const txt = a.doc.getElementById('sc-prog').textContent;
  assert.ok(txt.includes('non connecté au cloud'), 'l\u2019échec cloud est affiché tel quel : ' + txt);
  assert.deepEqual(JSON.parse(JSON.stringify(a.sandbox.SMC_SCREENER.state().keys)), ['EUR/USD|M15'],
    'clés conservées pour un push ultérieur');
  assert.deepEqual(a.bootErrors, []);
});
