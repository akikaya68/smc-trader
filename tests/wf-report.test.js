'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function runModule(file, sandbox = {}) {
  const ctx = vm.createContext(Object.assign({ console: { info() {}, log() {} } }, sandbox));
  vm.runInContext(read(file), ctx, { filename: file });
  return ctx;
}

/* Jeu de bougies synthétique : D1 ⊃ H4 ⊃ H1 alignées sur les mêmes horodatages. */
function buildSeries(h1Count) {
  const t0 = 1700000000;
  const candle = (time) => ({ time, open: 100, high: 102, low: 99, close: 101 });
  const H1 = Array.from({ length: h1Count }, (_, i) => candle(t0 + i * 3600));
  const H4 = H1.filter((_, i) => i % 4 === 0);
  const D1 = H1.filter((_, i) => i % 24 === 0);
  return { D1, H4, H1 };
}

/* ── smc-walkforward.js : style Tendance de fond (D1+H4+H1) ───────────────── */
test('SMC_WF.run accepte le mode d1h4h1 et passe les bonnes séries au moteur', async () => {
  const series = buildSeries(500);
  const seen = [];
  const ctx = runModule('smc-walkforward.js', {
    SMC_DATASET: {
      has: () => true,
      get: (sym, tf) => series[tf] || null,
    },
    simulateMTF: (seriesByTf, mode, entryMode) => {
      seen.push({ tfs: Object.keys(seriesByTf), mode, entryMode });
      const base = seriesByTf[Object.keys(seriesByTf)[Object.keys(seriesByTf).length - 1]];
      const trades = base.slice(80).map((c, i) => ({ R: i % 3 === 0 ? -1 : 1.8, entryTime: c.time, result: i % 3 === 0 ? 'sl' : 'tp' }));
      return { trades };
    },
  });
  const WF = ctx.SMC_WF;
  assert.ok(WF, 'SMC_WF exposé');
  const rep = await WF.run({ symbol: 'TEST', mode: 'd1h4h1', folds: 4, bal: 1000, riskPct: 0.5 });
  assert.equal(rep.mode, 'd1h4h1');
  assert.equal(rep.folds, 4);
  assert.ok(rep.rows.length === 4);
  assert.ok(seen.length > 0, 'le moteur a été appelé');
  for (const call of seen) {
    assert.deepEqual(call.tfs, ['D1', 'H4', 'H1'], 'les 3 TF du style fond sont passés au moteur');
    assert.equal(call.mode, 'd1h4h1');
  }
  assert.ok(rep.oosTrades > 0);
  assert.ok(['DONNÉES INSUFFISANTES', 'Edge OOS', 'Aucun edge'].some((v) => rep.verdict.includes(v) || rep.verdict.startsWith(v.slice(0, 10))));
});

/* ── smc-wf-report.js : verdicts purs ─────────────────────────────────────── */
function reportHarness() {
  const win = {};
  runModule('smc-wf-report.js', { window: win });
  return win.SMC_WF_REPORT;
}

test('SMC_WF_REPORT.cellVerdict : erreur / insuffisant / pass / fail', () => {
  const R = reportHarness();
  assert.equal(R.MIN_OOS_TRADES, 100);
  assert.equal(R.cellVerdict({ error: 'gel impossible' }).k, 'err');
  assert.equal(R.cellVerdict({ error: 'gel impossible' }).emoji, '⛔');
  assert.equal(R.cellVerdict(null).k, 'err');
  assert.equal(R.cellVerdict({ oosTrades: 99, oosTotalR: 5 }).k, 'insufficient', 'sous 100 trades OOS : aucun verdict');
  assert.equal(R.cellVerdict({ oosTrades: 120, oosTotalR: 4.2 }).k, 'pass');
  assert.equal(R.cellVerdict({ oosTrades: 120, oosTotalR: -3 }).k, 'fail');
  assert.equal(R.cellVerdict({ oosTrades: 0, oosTotalR: 0 }).k, 'insufficient');
});

test('SMC_WF_REPORT.summarize : verdict global par instrument et comptages', () => {
  const R = reportHarness();
  const styles = R.STYLES.map((s) => s.key);
  assert.deepEqual(Array.from(styles), ['d1h4h1', 'h1m15', 'h1m15m5'], 'les 3 styles de la cascade');
  const reports = [
    { symbol: 'B', style: 'd1h4h1', oosTrades: 40, oosTotalR: 1 },            // insuffisant
    { symbol: 'B', style: 'h1m15', oosTrades: 120, oosTotalR: -2 },           // fail
    { symbol: 'B', style: 'h1m15m5', error: 'gel impossible : B M5' },        // err
    { symbol: 'A', style: 'd1h4h1', oosTrades: 150, oosTotalR: 3.5 },         // pass
    { symbol: 'A', style: 'h1m15', oosTrades: 130, oosTotalR: 6.1 },          // pass (meilleur)
    { symbol: 'A', style: 'h1m15m5', oosTrades: 110, oosTotalR: 0.4 },        // pass
  ];
  const sum = R.summarize(reports);
  assert.deepEqual(Array.from(sum.rows.map((r) => r.symbol)), ['A', 'B'], 'tri alphabétique');
  const a = sum.rows[0];
  assert.equal(a.verdict.k, 'pass');
  assert.ok(a.verdict.text.includes('Intraday'), 'le style avec le meilleur total R est retenu');
  assert.ok(a.verdict.text.includes('+6.10'), 'total R du style gagnant affiché');
  const b = sum.rows[1];
  assert.equal(b.verdict.k, 'insufficient', 'insuffisant prend le dessus sur fail/err pour le verdict global');
  assert.equal(b.styles.h1m15m5.k, 'err');
  assert.deepEqual(Array.from(Object.entries(sum.counts)), Array.from(Object.entries({ pass: 1, insufficient: 1, fail: 0, err: 0 })));
});

test('SMC_WF_REPORT.summarize : aucun edge quand tous les styles ont assez de trades mais perdent', () => {
  const R = reportHarness();
  const sum = R.summarize([
    { symbol: 'X', style: 'd1h4h1', oosTrades: 140, oosTotalR: -1.2 },
    { symbol: 'X', style: 'h1m15', oosTrades: 140, oosTotalR: -0.4 },
    { symbol: 'X', style: 'h1m15m5', oosTrades: 140, oosTotalR: -2.9 },
  ]);
  assert.equal(sum.rows[0].verdict.k, 'fail');
  assert.equal(sum.rows[0].verdict.text, 'Aucun edge OOS démontré');
  assert.deepEqual(Array.from(Object.entries(sum.counts)), Array.from(Object.entries({ pass: 0, insufficient: 0, fail: 1, err: 0 })));
});
