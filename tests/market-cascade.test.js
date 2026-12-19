'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function buildSandbox() {
  const store = {};
  const sandbox = {
    console: { info() {}, log() {}, warn() {}, error() {} },
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    document: { addEventListener() {}, getElementById() { return null; }, createElement() { return { style: {}, dataset: {} }; } },
    setTimeout, clearTimeout, setInterval, clearInterval,
    Date, JSON, Math, Number, Promise, Object, Array, String,
    DERIV_MAP: {},
    D: { open: true },
    derivReq: async () => ({ active_symbols: [{ underlying_symbol_name: 'Test Idx', symbol: 'TSTIDX', market: 'synthetic_index', submarket: 'crash', exchange_is_open: 1, pip: 0.01 }] }),
  };
  sandbox.window = sandbox;
  return sandbox;
}

function loadModules() {
  const ctx = vm.createContext(buildSandbox());
  vm.runInContext(read('smc-cascade.js'), ctx, { filename: 'smc-cascade.js' });
  vm.runInContext(read('smc-market.js'), ctx, { filename: 'smc-market.js' });
  return ctx;
}

/* ── Configuration ─────────────────────────────────────────────────────────── */
test('scan du marché : le mode cascade est le défaut', () => {
  const ctx = loadModules();
  assert.equal(ctx.SMC_MARKET.cfg().scanMode, 'cascade');
});

/* ── cascadeToHit : un setup dédoublonné devient une alerte de scan typée ─── */
test('cascadeToHit : styles listés, setup confirmé, sym rempli pour le journal', () => {
  const ctx = loadModules();
  const sig = {
    sym: 'Test Idx', style: 'fond', signal: 'ACHAT', en: 100, sl: 99, tp: 103,
    rr: '1:3.00', rrNum: 3, conf: 70, styles: ['fond', 'intraday'], confirmed: true, mergedCount: 2,
  };
  const o = ctx.SMC_MARKET.cascadeToHit(sig, { name: 'Test Idx', code: 'TSTIDX' });
  assert.equal(o.symbol, 'Test Idx');
  assert.equal(o.sym, 'Test Idx');
  assert.equal(o.stylesText, 'Tendance de fond + Intraday');
  assert.equal(o.confirmed, true);
  assert.equal(o.mergedCount, 2);
  assert.equal(o.cascade, true);
  assert.equal(o.ok, true);
  assert.equal(o.rr, 3);
  assert.equal(o.entry, 100);
});

/* ── applyScanGuards : plancher de SL et filtre ATR, comme en mode classique ─ */
test('applyScanGuards : SL trop serré → setup refusé avec la raison exacte', () => {
  const ctx = loadModules();
  const o = { entry: 100, sl: 99.99, ok: true, reason: '' };
  ctx.SMC_MARKET.applyScanGuards(o, { filterATR: false }, 0.1);
  assert.equal(o.ok, false);
  assert.match(o.reason, /SL trop serré/);
});

test('applyScanGuards : ATR trop faible et filtre actif → refusé ; sinon passe', () => {
  const ctx = loadModules();
  const o1 = { entry: 100, sl: 99, ok: true, reason: '', atr: 0.03 };
  ctx.SMC_MARKET.applyScanGuards(o1, { filterATR: true }, 0.01);
  assert.equal(o1.ok, false);
  assert.match(o1.reason, /volatilité trop faible/);
  const o2 = { entry: 100, sl: 99, ok: true, reason: '', atr: 0.2 };
  ctx.SMC_MARKET.applyScanGuards(o2, { filterATR: true }, 0.01);
  assert.equal(o2.ok, true);
  assert.equal(o2.stopDist, 1);
});

/* ── scanOnce en mode cascade : bout en bout avec la cascade stubbée ──────── */
test('scanOnce (cascade) : le setup dédoublonné est journalisé, typé et envoyé', async () => {
  const ctx = loadModules();
  const journaled = [];
  ctx.SMC_JOURNAL = { record: (o, c) => { journaled.push({ o, c }); } };
  const sends = [];
  ctx.SMC_CASCADE.sendIfValidated = async (sig, source) => {
    sends.push({ sig, source });
    return { sig, sent: true, why: '' };
  };
  ctx.SMC_CASCADE.analyze = async (sym, opts) => {
    ctx.__scanOpts = opts;
    return {
      symbol: sym, raw: [], diag: [],
      deduped: [{ sym, style: 'scalping', signal: 'VENTE', en: 200, sl: 201, tp: 197, rr: '1:3.00', rrNum: 3, conf: 66, styles: ['scalping'], confirmed: false, mergedCount: 1, atr: 0.3 }],
    };
  };
  ctx.SMC_MARKET.saveCfg({ mode: 'selection', symbols: ['Test Idx'], scanMode: 'cascade', weekdaysOnly: false, conf: 55, rr: 2 });
  const res = await ctx.SMC_MARKET.scanOnce();
  assert.equal(res.ok, true);
  assert.equal(res.scanned, 1);
  assert.equal(res.hits, 1);
  assert.equal(ctx.__scanOpts.minRR, 2);
  assert.equal(ctx.__scanOpts.minConf, 55);
  const log = ctx.SMC_MARKET.results();
  assert.equal(log.length, 1);
  assert.equal(log[0].stylesText, 'Scalping');
  assert.equal(log[0].ok, true);
  assert.equal(journaled.length, 1);
  assert.equal(journaled[0].c.source, 'scan');
  assert.equal(journaled[0].o.stylesText, 'Scalping');
  assert.equal(sends.length, 1);
  assert.equal(sends[0].source, 'scan');
  assert.equal(sends[0].sig.signal, 'VENTE');
});

test('scanOnce (cascade) : un setup refusé par le plancher de SL n\'est ni journalisé ni envoyé', async () => {
  const ctx = loadModules();
  const journaled = [];
  ctx.SMC_JOURNAL = { record: (o, c) => { journaled.push({ o, c }); } };
  let sendCalls = 0;
  ctx.SMC_CASCADE.sendIfValidated = async () => { sendCalls++; return { sent: false, why: '' }; };
  ctx.SMC_CASCADE.analyze = async (sym) => ({
    symbol: sym, raw: [], diag: [],
    deduped: [{ sym, style: 'scalping', signal: 'ACHAT', en: 100, sl: 99.99, tp: 104, rr: '1:40', rrNum: 40, conf: 80, styles: ['scalping'], confirmed: false, mergedCount: 1, atr: 0.5 }],
  });
  ctx.SMC_MARKET.saveCfg({ mode: 'selection', symbols: ['Test Idx'], scanMode: 'cascade', weekdaysOnly: false });
  const res = await ctx.SMC_MARKET.scanOnce();
  assert.equal(res.ok, true);
  assert.equal(res.hits, 0);
  const log = ctx.SMC_MARKET.results();
  assert.equal(log.length, 1);
  assert.equal(log[0].ok, false);
  assert.match(log[0].reason, /SL trop serré/);
  assert.equal(journaled.length, 0);
  assert.equal(sendCalls, 0);
});

test('scanOnce (classic) : scanMode classic court-circuite la cascade', async () => {
  const ctx = loadModules();
  let cascadeCalls = 0;
  ctx.SMC_CASCADE.analyze = async () => { cascadeCalls++; return { deduped: [] }; };
  ctx.getCandles = async () => [{ time: 1, open: 1, high: 1, low: 1, close: 1 }];
  ctx.SMC_MARKET.saveCfg({ mode: 'selection', symbols: ['Test Idx'], scanMode: 'classic', weekdaysOnly: false });
  const res = await ctx.SMC_MARKET.scanOnce();
  assert.equal(res.ok, true);
  assert.equal(cascadeCalls, 0);
});
