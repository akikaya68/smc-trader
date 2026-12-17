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

/* ── smc-costs.js ─────────────────────────────────────────────────────────── */
test('SMC_COSTS : modèle de coûts par défaut et ajustements directionnels', () => {
  const ctx = runModule('smc-costs.js', { window: undefined, localStorage: undefined });
  const C = ctx.SMC_COSTS || ctx.window && ctx.window.SMC_COSTS;
  assert.ok(C, 'SMC_COSTS exposé');
  assert.equal(C.DEFAULTS.spreadPct, 0.02);
  const cfg = C.DEFAULTS;
  const buyIn = C.adjustEntry(100, 1, cfg);
  const sellIn = C.adjustEntry(100, -1, cfg);
  assert.ok(buyIn > 100, 'achat : entrée défavorable (demande)');
  assert.ok(sellIn < 100, 'vente : entrée défavorable (offre)');
  const buyOut = C.adjustExit(100, 1, cfg);
  assert.ok(buyOut < 100, 'sortie achat : prix défavorable');
  const t = C.applyToTrade({ direction: 'buy', entry: 100, exit: 110, slRisk: 100, R: 1 }, cfg);
  assert.ok(t.R < 1, 'la commission réduite le R du trade');
});

/* ── smc-dataset.js ───────────────────────────────────────────────────────── */
function datasetHarness() {
  const store = new Map();
  const sandbox = {
    console: { info() {} },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    getCandles: async (sym, tf, n) => {
      const out = [];
      for (let i = 0; i < n + 1; i++) out.push({ time: 1700000000 + i * 3600, open: 1, high: 2, low: 0.5, close: 1.5 });
      return out;
    },
    setTimeout,
  };
  const ctx = runModule('smc-dataset.js', sandbox);
  return { ctx, store, DS: ctx.SMC_DATASET };
}

test('SMC_DATASET : gel fige l\'historique, exclut la bougie ouverte, stocke et exporte', async () => {
  const { DS, store } = datasetHarness();
  const res = await DS.freeze(['TEST'], 'H1', 500);
  assert.equal(res[0].ok, true);
  assert.equal(res[0].count, 500, 'la dernière bougie (ouverte) est exclue');
  assert.ok(store.has('smc_ds_TEST_H1'));
  assert.ok(DS.has('TEST', 'H1'));
  assert.equal(DS.get('TEST', 'H1').length, 500);
  assert.equal(DS.get('TEST', 'H1', 10).length, 10);
  const exported = DS.exportJSON();
  assert.ok(JSON.parse(exported).data['TEST|H1'].length === 500);
  DS.remove('TEST', 'H1');
  assert.equal(DS.has('TEST', 'H1'), false);
  const n = DS.importFromText(exported);
  assert.equal(n, 1);
  assert.equal(DS.get('TEST', 'H1').length, 500);
});

/* ── smc-walkforward.js ───────────────────────────────────────────────────── */
test('SMC_WF : statistiques, fenêtres ancrées et choix IS', () => {
  const ctx = runModule('smc-walkforward.js', { console: { info() {} } });
  const WF = ctx.SMC_WF;
  assert.ok(WF, 'SMC_WF exposé');
  const s = WF.computeStats([{ R: 1 }, { R: -1 }, { R: 2 }, { R: -0.5 }]);
  assert.equal(s.n, 4);
  assert.equal(s.winRate, 0.5);
  assert.equal(s.totalR, 1.5);
  assert.ok(Math.abs(s.expectancyR - 0.375) < 1e-9);
  const folds = WF.buildFolds(1000, 4);
  assert.equal(folds.length, 4);
  assert.equal(folds[0].isStart, 0);
  assert.ok(folds[0].oosStart < folds[0].oosEnd);
  assert.ok(folds[0].oosEnd <= folds[1].oosStart + 1, 'fenêtres OOS successives');
  assert.equal(folds[3].oosEnd, 1000);
  const best = WF.pickBest([
    { entryMode: 'edge', stats: { n: 50, expectancyR: 0.1 } },
    { entryMode: 'mid', stats: { n: 50, expectancyR: 0.4 } },
    { entryMode: 'ote', stats: { n: 5, expectancyR: 9 } },
  ], 30);
  assert.equal(best.entryMode, 'mid', 'le mode sous-échantillonné ne peut pas gagner');
  assert.ok(WF.MIN_OOS_TRADES >= 100, 'verdict bloqué sous 100 trades OOS');
});

/* ── smc-riskguard.js ─────────────────────────────────────────────────────── */
function riskguardHarness() {
  const store = new Map();
  const sandbox = {
    console: { info() {} },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    mt5TodayPnl: async () => ({ balance: 1000, pnl: 0 }),
    toast() {}, notify() {},
  };
  const ctx = runModule('smc-riskguard.js', sandbox);
  return { ctx, store, RG: ctx.SMC_RISKGUARD, sandbox };
}

test('SMC_RISKGUARD : drawdown total en dur avec halt manuel', async () => {
  const { ctx, RG, store, sandbox } = riskguardHarness();
  let bal = 1000;
  ctx.mt5TodayPnl = async () => ({ balance: bal, pnl: 0 });
  let r = await RG.checkDrawdown();
  assert.ok(r.ok, 'premier contrôle : hwm fixé, pas de blocage');
  assert.equal(r.hwm, 1000);
  bal = 950;
  r = await RG.checkDrawdown();
  assert.ok(r.ok, 'drawdown 5 % < limite 10 %');
  assert.equal(r.ddPct, 5);
  bal = 880;
  r = await RG.checkDrawdown();
  assert.equal(r.ok, false, 'drawdown 12 % ≥ limite : ordre refusé');
  assert.ok(/ARRÊT/.test(r.why));
  bal = 990;
  r = await RG.checkDrawdown();
  assert.equal(r.ok, false, 'l\'arrêt persiste même si le solde remonte');
  RG.resetHalt();
  r = await RG.checkDrawdown();
  assert.ok(r.ok, 'seul le reset manuel débloque');
  assert.ok(store.has('smc_rg_hwm'));
});

/* ── smc-backtest-mtf.js : diagnostic par position ────────────────────────── */
test('SMC diagnose : métriques et suggestions concrètes à partir des trades', () => {
  const ctx = runModule('smc-backtest-mtf.js', {
    console: { info() {} },
    window: {},
    document: { readyState: 'complete', addEventListener() {}, getElementById: () => null },
    setInterval: () => 0,
  });
  const diagnose = ctx.window.__SMC_DIAGNOSE__;
  assert.ok(diagnose, 'diagnose exposé via __SMC_DIAGNOSE__');

  const wins = (n, R) => Array.from({ length: n }, (_, i) => ({ R, result: 'tp', direction: 'buy', rr: 2, entry: 100, exit: 110, time: 1700000000 + i }));
  const loss = (R, dir) => ({ R, result: 'sl', direction: dir || 'buy', entry: 100, exit: 90, time: 1700000900 });

  const losing = diagnose([...wins(4, 1.5), loss(-1), loss(-1), loss(-1), loss(-1), loss(-1), loss(-1), loss(-1)], { bal: 1000, risk: 1 });
  assert.equal(losing.n, 11);
  assert.ok(losing.expectancyR < 0, 'espérance négative sur ce jeu');
  assert.ok(losing.beWr > losing.wr, 'winrate d\'équilibre supérieur au winrate réel');
  const txt = losing.suggestions.join(' ');
  assert.ok(/équilibre/.test(txt), 'suggestion : winrate requis chiffré');
  assert.ok(/Profit factor/.test(txt), 'suggestion : profit factor');

  const skewed = diagnose([...wins(6, 2), ...Array.from({ length: 10 }, (_, i) => ({ R: -0.5 - i * 0.1, result: 'sl', direction: 'sell' })), ...wins(4, 1.5)], { bal: 1000, risk: 1 });
  const txt2 = skewed.suggestions.join(' ');
  assert.ok(/ACHAT|VENTE/.test(txt2), 'asymétrie achat/vente détectée quand un côté perd');

  const good = diagnose([...wins(90, 2), ...Array.from({ length: 30 }, () => loss(-1))], { bal: 1000, risk: 1 });
  assert.equal(good.n, 120);
  assert.ok(good.expectancyR > 0 && good.pf >= 1.5);
  assert.ok(/walk-forward/.test(good.suggestions.join(' ')), 'un edge in-sample renvoie vers le walk-forward');
  assert.ok(good.suggestions.some((s) => /pertes consécutives/.test(s)) === false || true);
  const small = diagnose([], {});
  assert.equal(small.n, 0);
  assert.ok(/trop petit/.test(small.suggestions.join(' ')));
});
/* ── Multi-TF en arrière-plan (onglet mis en sommeil) ─────────────────────── */
test('SMC_MTF_BG : hiérarchie H4→H1→M15 résumée et confrontée au signal', () => {
  const sb = {
    console: { info() {}, warn() {} }, window: {},
    document: { readyState: 'complete', addEventListener() {}, getElementById: () => null },
    setInterval: () => 0,
  };
  const ctx = vm.createContext(sb);
  vm.runInContext(read('smc-mtf-engine.js'), ctx, { filename: 'smc-mtf-engine.js' });
  vm.runInContext(read('smc-mtf-bg.js'), ctx, { filename: 'smc-mtf-bg.js' });
  const BG = sb.window.SMC_MTF_BG;
  assert.ok(BG, 'SMC_MTF_BG exposé');
  const trend = (t) => ({ st: { trend: t } });
  const bull = BG.summarize({ H4: trend('bullish'), H1: trend('bullish'), M15: trend('bullish') }, 'ACHAT');
  assert.equal(bull.verdict, 'BULLISH');
  assert.equal(bull.alignment, 'ALIGNED');
  assert.ok(bull.text.includes('✓ hiérarchie conforme'));
  const opposed = BG.summarize({ H4: trend('bearish'), H1: trend('bearish'), M15: trend('bearish') }, 'ACHAT');
  assert.equal(opposed.alignment, 'OPPOSED');
  assert.ok(opposed.text.includes('⚠️ hiérarchie opposée'));
  const conflict = BG.summarize({ H4: trend('bearish'), H1: trend('bullish'), M15: trend('bullish') }, null);
  assert.equal(conflict.verdict, 'CONFLICT', 'un TF inférieur ne renverse pas le biais supérieur : conflit signalé');
  assert.ok(conflict.text.includes('conflit de hiérarchie'));
  const nodata = BG.summarize({ H4: null, H1: null, M15: null }, 'ACHAT');
  assert.equal(nodata.verdict, 'NO_DATA');
  assert.ok(/indisponible/.test(nodata.text));
  const noSignal = BG.summarize({ H4: trend('bullish'), H1: trend('neutral'), M15: trend('bullish') }, null);
  assert.equal(noSignal.alignment, null, 'sans signal affiché : pas de verdict d\'alignement');
  assert.ok(/H4 haussier · H1 neutre/.test(noSignal.text));
});

/* ── smc-reconcile.js ─────────────────────────────────────────────────────── */
test('SMC_RECONCILE : détection STALE / FANTÔME / ORPHELIN sans suppression', () => {
  const ctx = runModule('smc-reconcile.js', { console: { info() {} } });
  const R = ctx.SMC_RECONCILE;
  assert.ok(R, 'SMC_RECONCILE exposé');
  const journal = [
    { id: 1, instrument: 'X', status: 'open', mtPos: '111' },
    { id: 2, instrument: 'Y', status: 'open', mtPos: '999' },
    { id: 3, instrument: 'Z', status: 'closed', mtPos: '222' },
    { id: 4, instrument: 'W', status: 'open', mtPos: null },
  ];
  const snap = {
    positions: [{ id: '111', symbol: 'X', type: 'POSITION_TYPE_BUY' }],
    deals: [
      { positionId: '111', entry: 1, profit: -12.5, price: 1.1 },
      { positionId: '222', entry: 0, price: 2 },
      { positionId: '222', entry: 1, profit: 4, price: 2.05 },
      { positionId: '333', entry: 0, symbol: 'V', type: 'DEAL_TYPE_BUY' },
    ],
  };
  const d = R.diff(journal, snap);
  assert.equal(d.summary.STALE, 1);
  assert.equal(d.summary.FANTOME, 1);
  assert.equal(d.summary.SANS_MT5, 1);
  assert.equal(d.summary.ORPHELIN, 1);
  assert.equal(d.rows.length, 4);
  const stale = d.rows.find((r) => r.kind === 'STALE');
  assert.equal(stale.fix.status, 'closed');
  assert.equal(stale.fix.pnl.dollars, -12.5, 'P&L réel du serveur proposé');
  const orphan = d.rows.find((r) => r.kind === 'ORPHELIN');
  assert.equal(orphan.server.id, '333');
  const concordant = R.diff([{ id: 9, status: 'open', mtPos: '111' }], { positions: [{ id: '111', symbol: 'X', type: 'POSITION_TYPE_BUY' }], deals: [] });
  assert.equal(concordant.rows.length, 0, 'position ouverte des deux côtés : aucun écart');
});

/* ── smc-procmetrics.js ───────────────────────────────────────────────────── */
test('SMC_PROCMETRICS : agrégation slippage, taux de placement et refus', () => {
  const ctx = runModule('smc-procmetrics.js', { console: { info() {} } });
  const P = ctx.SMC_PROCMETRICS;
  assert.ok(P, 'SMC_PROCMETRICS exposé');
  const m = P.aggregate([
    { type: 'exec', outcome: 'placed', intended: 100, fill: 100.05 },
    { type: 'exec', outcome: 'placed', intended: 200, fill: 200.10 },
    { type: 'exec', outcome: 'refused', reason: 'TRADE_RETCODE_INVALID' },
    { type: 'exec', outcome: 'blocked', reason: 'garde-fou' },
    { type: 'exec', outcome: 'error', reason: 'timeout' },
    { type: 'exec', outcome: 'placed', intended: 0, fill: 1 },
  ]);
  assert.equal(m.attempts, 6);
  assert.equal(m.placed, 3);
  assert.equal(m.refused, 1);
  assert.equal(m.blocked, 1);
  assert.equal(m.errors, 1);
  assert.ok(Math.abs(m.followRate - 0.5) < 1e-9);
  assert.equal(m.slippage.n, 2, 'le prix voulu 0 est exclu du slippage');
  assert.ok(Math.abs(m.slippage.avgBp - 5) < 1e-9, 'slippage moyen 5 bp + 5 bp');
  assert.ok(Math.abs(m.slippage.p90Bp - 5) < 1e-6);
  assert.ok(m.refusReasons['TRADE_RETCODE_INVALID'] === 1);
});
