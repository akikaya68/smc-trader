'use strict';

/* Tests unitaires smc-correlation.js (finding V-1, Phase 7).
 * Fonctions pures exportées : pearson, prepare, evaluate, verdict, gateFor,
 * refsFor, cfg, exposureCheck — séries synthétiques déterministes dont la
 * corrélation et le momentum sont contrôlés PAR CONSTRUCTION (rendements
 * tous > 0 → tendance montante sur n'importe quelle fenêtre).
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function makeSandbox(extra = {}) {
  const store = new Map();
  const base = {
    console: { info() {}, log() {}, warn() {} },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: (fn) => 0,
    clearTimeout: () => {},
    Date,
    window: {},
    document: {
      readyState: 'complete',
      addEventListener() {},
      getElementById: () => null,
    },
  };
  return Object.assign(base, extra, { __store: store });
}
function loadCorr(sb) {
  const ctx = vm.createContext(sb);
  vm.runInContext(read('smc-correlation.js'), ctx, { filename: 'smc-correlation.js' });
  return sb.window.SMC_CORR;
}

/* ── Séries synthétiques déterministes ───────────────────────────────────── */
const DUR = 900;
const T0 = 1e6;
const barsOf = (closes) => closes.map((c, i) => ({ time: T0 + i * DUR, close: c }));
/* Rendements tous strictement positifs (dérive 0,003 > oscillation 0,002),
   mais variables (variance > 0) : tendance montante sur toute fenêtre. */
const rets = (n) => Array.from({ length: n }, (_, i) => 0.003 + 0.002 * Math.sin(i * 1.7) + 0.0002 * (((i % 5) - 2) / 5));
const closesFromRets = (rs, start = 100) => {
  let p = start;
  return rs.map((r) => { p *= 1 + r; return p; });
};
const A_CLOSES = closesFromRets(rets(100));
const MIRROR = A_CLOSES.map((x) => x * 0.5);
const C = { mode: 'info', minCorr: 0.6, lookback: 100, momentum: 10, expo: true, expoMin: 0.8, refs: {} };
const UNTIL = T0 + 200 * DUR;

/* ── pearson ─────────────────────────────────────────────────────────────── */
test('pearson : 1 sur séries identiques, -1 sur séries inversées, ~0 sur constante, NaN si n<2', () => {
  const M = loadCorr(makeSandbox());
  const x = [0.01, -0.02, 0.03, 0.01, -0.01, 0.02, -0.03, 0.015, -0.005, 0.02];
  assert.ok(Math.abs(M.pearson(x, x.map((v) => v * 2)) - 1) < 1e-12, 'corrélation parfaite positive');
  assert.ok(Math.abs(M.pearson(x, x.map((v) => -v)) + 1) < 1e-12, 'corrélation parfaite négative');
  assert.ok(Math.abs(M.pearson(x, x.map(() => 0.001))) < 1e-9, 'série constante : covariance nulle → ~0');
  assert.ok(Number.isNaN(M.pearson([1], [1])), 'n < 2 → NaN');
});

/* ── prepare ─────────────────────────────────────────────────────────────── */
test('prepare : filtre les bougies invalides et trie par horodatage', () => {
  const M = loadCorr(makeSandbox());
  const p = M.prepare([
    { time: 30, close: 3 }, { time: 10, close: 0 }, { time: 'x', close: 5 },
    { time: 20, close: 2 }, { time: 40, close: -1 }, null, { time: 25, close: 'y' },
  ], DUR);
  assert.equal(JSON.stringify(p.arr.map((b) => b.time)), JSON.stringify([20, 30]), 'garde time+close>0 valides, triés');
  assert.equal(p.map.get(20), 2);
});

/* ── evaluate ────────────────────────────────────────────────────────────── */
test('evaluate : référence miroir montante → confirme (achat)', () => {
  const M = loadCorr(makeSandbox());
  const e = M.evaluate(M.prepare(barsOf(A_CLOSES), DUR), M.prepare(barsOf(MIRROR), DUR), UNTIL, 1, C);
  assert.equal(e.status, 'confirme', 'ρ=1, tendance récente dans le sens du signal');
  assert.ok(e.r > 0.99 && e.n >= 30);
  assert.equal(e.mom, 1);
});

test('evaluate : référence qui retombe à la fin → contredit', () => {
  const M = loadCorr(makeSandbox());
  const ref = MIRROR.slice();
  for (let i = 90; i < 100; i++) ref[i] = ref[i - 1] * 0.9995;
  const e = M.evaluate(M.prepare(barsOf(A_CLOSES), DUR), M.prepare(barsOf(ref), DUR), UNTIL, 1, C);
  assert.equal(e.status, 'contredit', 'momentum récent opposé au sens attendu');
  assert.equal(e.mom, -1);
  assert.ok(e.r > 0.6, 'la corrélation reste au-dessus du seuil : c est le SENS récent qui contredit');
});

test('evaluate : moins de 30 rendements → insuffisant ; corrélation sous seuil → faible ; momentum plat → neutre', () => {
  const M = loadCorr(makeSandbox());
  const A = M.prepare(barsOf(A_CLOSES), DUR);
  assert.equal(M.evaluate(A, M.prepare(barsOf(closesFromRets(rets(20), 50)), DUR), UNTIL, 1, C).status, 'insuffisant', '20 barres < 30 rendements');

  /* rb faiblement corrélé à ra : r < minCorr → faible (même avec t significatif) */
  const ra = rets(100);
  const rb = ra.map((r, i) => 0.15 * r + 0.004 * Math.sin(i * 2.3));
  const e = M.evaluate(A, M.prepare(barsOf(closesFromRets(rb, 50)), DUR), UNTIL, 1, C);
  assert.equal(e.status, 'faible');
  assert.ok(e.r < 0.6, 'ρ sous le seuil minCorr');

  /* référence miroir mais plate sur les k dernières barres → neutre */
  const flat = MIRROR.slice();
  for (let i = 90; i < 100; i++) flat[i] = flat[89];
  const en = M.evaluate(A, M.prepare(barsOf(flat), DUR), UNTIL, 1, C);
  assert.equal(en.status, 'neutre', 'pas de tendance nette sur la fenêtre de momentum');
});

/* ── verdict ─────────────────────────────────────────────────────────────── */
test('verdict : na sans références, indisponible si preps absentes, contredit prioritaire, pass si confirmé', () => {
  const M = loadCorr(makeSandbox());
  const A = M.prepare(barsOf(A_CLOSES), DUR);
  const refOk = M.prepare(barsOf(MIRROR), DUR);

  const vNa = M.verdict({ A, refs: [], until: UNTIL, direction: 1, c: C });
  assert.equal(vNa.status, 'na');
  assert.equal(vNa.pass, false);

  const vInd = M.verdict({ A, refs: [{ symbol: 'GBP/USD', prep: null }], until: UNTIL, direction: 1, c: C });
  assert.equal(vInd.status, 'indisponible');
  assert.equal(vInd.pass, false);

  const vOk = M.verdict({ A, refs: [{ symbol: 'GBP/USD', prep: refOk }], until: UNTIL, direction: 1, c: C });
  assert.equal(vOk.status, 'confirme');
  assert.equal(vOk.pass, true);
  assert.ok(vOk.label.includes('confirmée par GBP/USD'));

  const refBad = MIRROR.slice();
  for (let i = 90; i < 100; i++) refBad[i] = refBad[i - 1] * 0.9995;
  const vBoth = M.verdict({
    A, until: UNTIL, direction: 1, c: C,
    refs: [{ symbol: 'GBP/USD', prep: refOk }, { symbol: 'XAU/USD', prep: M.prepare(barsOf(refBad), DUR) }],
  });
  assert.equal(vBoth.status, 'contredit', 'un contredit prime sur un confirme');
  assert.equal(vBoth.pass, false);
  assert.ok(vBoth.label.includes('contredite par XAU/USD'));
});

/* ── gateFor ─────────────────────────────────────────────────────────────── */
test('gateFor : porte de backtest = verdict().pass', () => {
  const M = loadCorr(makeSandbox());
  const g = M.gateFor({ bars: barsOf(A_CLOSES), dur: DUR, refs: [{ symbol: 'GBP/USD', bars: barsOf(MIRROR) }] });
  assert.equal(typeof g(UNTIL, 1), 'boolean');
  assert.equal(g(UNTIL, 1), true, 'référence miroir, achat → passe');
  assert.equal(g(UNTIL, -1), false, 'même corrélation, vente → momentum opposé → refus');
});

/* ── refsFor / cfg ───────────────────────────────────────────────────────── */
test('refsFor : config utilisateur prime ([] désactive), défauts sinon, synthétiques sans référence', () => {
  const sb = makeSandbox();
  const M = loadCorr(sb);
  const c1 = M.cfg();
  assert.equal(JSON.stringify(M.refsFor('EUR/USD', c1)), JSON.stringify(['GBP/USD', 'AUD/USD']), 'candidats par défaut');
  assert.equal(JSON.stringify(M.refsFor('Volatility 75 Index', c1)), '[]', 'synthétiques : aucune référence');
  sb.__store.set('smc_corr', JSON.stringify({ refs: { 'EUR/USD': [] } }));
  assert.equal(JSON.stringify(M.refsFor('EUR/USD', M.cfg())), '[]', '[] = désactivé explicitement');
  sb.__store.set('smc_corr', JSON.stringify({ refs: { 'EUR/USD': ['XAG/USD'] } }));
  assert.equal(JSON.stringify(M.refsFor('EUR/USD', M.cfg())), JSON.stringify(['XAG/USD']), 'config utilisateur prime');
  sb.__store.set('smc_corr', JSON.stringify({ minCorr: 99, lookback: 5, mode: 'nimporte' }));
  const c2 = M.cfg();
  assert.equal(c2.minCorr, 0.6, 'valeur absurde → défaut');
  assert.equal(c2.lookback, 100, 'valeur hors bornes → défaut');
  assert.equal(c2.mode, 'info', 'mode inconnu → défaut');
});

/* ── exposureCheck ───────────────────────────────────────────────────────── */
function exposureSandbox(tradesList, candlesBySym) {
  const sb = makeSandbox({
    document: { readyState: 'complete', addEventListener() {}, getElementById: (id) => (id === 'mtf' ? { value: 'h1m15' } : null) },
    getCandles: async (sym) => {
      if (!(sym in candlesBySym)) throw new Error('indisponible');
      return candlesBySym[sym];
    },
  });
  sb.localStorage.setItem('smc_trades', JSON.stringify(tradesList));
  return sb;
}

test('exposureCheck : doublon même instrument, conflit corrélé même sens, couverture sans conflit', async () => {
  const M = loadCorr(exposureSandbox(
    [{ status: 'open', instrument: 'EUR/USD', direction: 'buy' }],
    { 'EUR/USD': barsOf(A_CLOSES), 'GBP/USD': barsOf(MIRROR) },
  ));
  const same = await M.exposureCheck({ sym: 'EUR/USD', signal: 'ACHAT' }, C);
  assert.equal(same.conflicts.length, 1);
  assert.equal(same.conflicts[0].same, true, 'même instrument même sens = doublon');

  const M2 = loadCorr(exposureSandbox(
    [{ status: 'open', instrument: 'GBP/USD', direction: 'buy' }],
    { 'EUR/USD': barsOf(A_CLOSES), 'GBP/USD': barsOf(MIRROR) },
  ));
  const dbl = await M2.exposureCheck({ sym: 'EUR/USD', signal: 'ACHAT' }, C);
  assert.equal(dbl.conflicts.length, 1, 'achat EUR/USD + achat GBP/USD (ρ≈1) : risque doublé');
  assert.equal(dbl.conflicts[0].same, false);
  assert.ok(dbl.conflicts[0].r > 0.8);

  const hedge = await M2.exposureCheck({ sym: 'EUR/USD', signal: 'VENTE' }, C);
  assert.equal(hedge.conflicts.length, 0, 'sens opposé = couverture, pas de conflit');

  const M3 = loadCorr(exposureSandbox([], { 'EUR/USD': barsOf(A_CLOSES) }));
  const none = await M3.exposureCheck({ sym: 'EUR/USD', signal: 'ACHAT' }, C);
  assert.equal(JSON.stringify(none.conflicts), '[]', 'aucune position ouverte : aucun conflit');
});

test('exposureCheck : sens opposé sur le même instrument reste bloqué', async () => {
  const M = loadCorr(exposureSandbox(
    [{ status: 'pending', instrument: 'EUR/USD', direction: 'buy' }],
    {},
  ));
  const sell = await M.exposureCheck({ sym: 'EUR/USD', signal: 'VENTE' }, C);
  assert.equal(sell.conflicts.length, 1);
  assert.equal(sell.conflicts[0].same, true);
});

test('exposureCheck : référence injoignable → non vérifié, jamais d exception', async () => {
  const M = loadCorr(exposureSandbox(
    [{ status: 'open', instrument: 'XAU/USD', direction: 'buy' }],
    { 'EUR/USD': barsOf(A_CLOSES) },
  ));
  const ex = await M.exposureCheck({ sym: 'EUR/USD', signal: 'ACHAT' }, C);
  assert.equal(JSON.stringify(ex.conflicts), '[]');
  assert.ok(ex.unchecked.includes('XAU/USD'), 'données indisponibles : signalé, pas de blocage');
});
