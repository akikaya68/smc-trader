'use strict';

/* Compteurs de rejet du moteur backtest (simulateMTF) : quand un jeu figé
   donne 0 trade, le walk-forward peut dire OÙ les setups sont morts
   (fenêtre, signal, confiance, R/R, zone OB, corrélation…). */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function loadEngine(stubs) {
  const sandbox = Object.assign({
    console: { info() {}, log() {}, warn() {} },
    setInterval() { return 0; },
    clearInterval() {},
    document: {
      readyState: 'complete',
      getElementById: () => null,
      addEventListener() {},
      createElement: () => ({ style: {}, set innerHTML(v) {}, set className(v) {}, after() {} }),
    },
  }, stubs);
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'smc-backtest-mtf.js'), 'utf8'),
    ctx, { filename: 'smc-backtest-mtf.js' });
  return sandbox;
}

/* Séries minimales : M15 (base, 160 bougies) + H1 (48 bougies). */
function series() {
  const m15 = [], h1 = [];
  for (let i = 0; i < 160; i++) {
    const t = i * 900, px = 100 + Math.sin(i / 6) * 2;
    m15.push({ time: t, open: px, high: px + 1, low: px - 1, close: px });
  }
  for (let i = 0; i < 48; i++) {
    const t = i * 3600, px = 100 + Math.sin(i / 2) * 2;
    h1.push({ time: t, open: px, high: px + 1, low: px - 1, close: px });
  }
  return { H1: h1, M15: m15 };
}

const OPTS = { minConf: 55, minRR: 2, bal: 1000, riskPct: 1 };

test('simulateMTF : compteurs exposés — un signal valide produit une entrée', () => {
  const S = loadEngine({
    analyzeTF: () => ({ obs: [{ type: 'bull', top: 99.5, bottom: 99.2 }] }),
    synthesize: () => ({ signal: 'ACHAT', conf: 80 }),
    levels: (res, syn, close) => ({ sl: close * 0.985, tp: close * 1.05, rrNum: 3 }),
  });
  const r = S.simulateMTF(series(), 'h1m15', 'edge', OPTS);
  assert.ok(r.gates, 'gates exposé dans le résultat');
  assert.ok(r.gates.entries >= 1, 'au moins une entrée : ' + JSON.stringify(r.gates));
  assert.equal(r.gates.conf, 0, 'aucun rejet confiance');
  assert.ok(r.trades.length >= 1, 'le trade va jusqu à la sortie');
});

test('simulateMTF : confiance sous le minimum → compteur conf, 0 trade', () => {
  const S = loadEngine({
    analyzeTF: () => ({ obs: [{ type: 'bull', top: 99.5, bottom: 99.2 }] }),
    synthesize: () => ({ signal: 'ACHAT', conf: 40 }),
    levels: (res, syn, close) => ({ sl: close * 0.985, tp: close * 1.05, rrNum: 3 }),
  });
  const r = S.simulateMTF(series(), 'h1m15', 'edge', OPTS);
  assert.equal(r.trades.length, 0, 'aucun trade');
  assert.ok(r.gates.conf >= 1, 'rejets confiance comptés : ' + JSON.stringify(r.gates));
  assert.equal(r.gates.entries, 0);
});

test('simulateMTF : signal ATTENDRE → compteur signal ; corrélation refusée → compteur corr', () => {
  const S = loadEngine({
    analyzeTF: () => ({ obs: [{ type: 'bull', top: 99.5, bottom: 99.2 }] }),
    synthesize: () => ({ signal: 'ATTENDRE', conf: 80 }),
    levels: (res, syn, close) => ({ sl: close * 0.985, tp: close * 1.05, rrNum: 3 }),
  });
  const r = S.simulateMTF(series(), 'h1m15', 'edge', OPTS);
  assert.ok(r.gates.signal >= 1, 'rejets signal comptés : ' + JSON.stringify(r.gates));

  const S2 = loadEngine({
    analyzeTF: () => ({ obs: [{ type: 'bull', top: 99.5, bottom: 99.2 }] }),
    synthesize: () => ({ signal: 'ACHAT', conf: 80 }),
    levels: (res, syn, close) => ({ sl: close * 0.985, tp: close * 1.05, rrNum: 3 }),
  });
  const r2 = S2.simulateMTF(series(), 'h1m15', 'edge', Object.assign({}, OPTS, { corrGate: () => false }));
  assert.equal(r2.trades.length, 0, 'porte corrélation : aucun trade');
  assert.ok(r2.gates.corr >= 1, 'rejets corrélation comptés : ' + JSON.stringify(r2.gates));
});

test('SMC_WF : la ligne « pourquoi aucun trade » agrège les compteurs du moteur', async () => {
  const { buildApp } = require('./helpers/app.js');
  const SEC0 = 1700000000;
  const candles = (step, n) => Array.from({ length: n }, (_, i) => ({
    time: SEC0 + i * step, open: 1, high: 2, low: 0.5, close: 1.5,
  }));
  const a = buildApp({});
  await a.flush();
  a.sandbox.SMC_DATASET.importFromText(JSON.stringify({
    version: 1, index: {},
    data: { 'XAU/USD|H1': candles(3600, 400), 'XAU/USD|M15': candles(900, 400) },
  }));
  a.sandbox.simulateMTF = () => ({ trades: [], gates: { conf: 7, zone: 3 } });
  const r = await a.sandbox.SMC_WF.run({ symbol: 'XAU/USD', mode: 'h1m15', folds: 2, minOos: 30 });
  assert.equal(r.oosTrades, 0);
  assert.ok(r.gates, 'gates agrégés dans le rapport');
  assert.ok(r.gates.conf >= 7 && r.gates.zone >= 3, 'compteurs cumulés : ' + JSON.stringify(r.gates));
  assert.match(r.gateLine, /confiance sous le minimum ×\d+/);
  assert.match(r.gateLine, /zone OB alignée \(entrée limite\) ×\d+/);
});

test('SMC_WF : gateLine vide quand des trades OOS existent', async () => {
  const ctx = vm.createContext({ console: { info() {} } });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'smc-walkforward.js'), 'utf8'), ctx, { filename: 'smc-walkforward.js' });
  const WF = ctx.SMC_WF;
  assert.ok(WF, 'SMC_WF exposé');
  assert.equal(WF.gateLine({ conf: 12, zone: 5 }), 'confiance sous le minimum ×12 · aucune zone OB alignée (entrée limite) ×5');
  assert.equal(WF.gateLine(null), '');
  assert.equal(WF.gateLine({ entries: 4 }), '');
});
