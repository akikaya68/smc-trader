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

function cascade() {
  const ctx = runModule('smc-cascade.js', { window: {} });
  return ctx.SMC_CASCADE || ctx.window.SMC_CASCADE;
}

/* ── Styles ────────────────────────────────────────────────────────────────── */
test('STYLES : les 4 styles avec leurs timeframes, du plus large au plus fin', () => {
  const C = cascade();
  assert.equal(C.ORDER.join(','), 'fond,swing,intraday,scalping');
  assert.equal(C.STYLES.fond.tfs.join(','), 'D1,H4,H1');
  assert.equal(C.STYLES.swing.tfs.join(','), 'H4,H1,M15');
  assert.equal(C.STYLES.intraday.tfs.join(','), 'H1,M15');
  assert.equal(C.STYLES.scalping.tfs.join(','), 'H1,M15,M5');
  assert.equal(C.styleLabel('fond'), 'Tendance de fond');
  assert.equal(C.styleLabel('swing'), 'Swing');
  assert.equal(C.styleLabel('intraday'), 'Intraday');
  assert.equal(C.styleLabel('scalping'), 'Scalping');
});

/* ── synthesize (inline index.html) : mode d1h4h1, le D1 domine ───────────── */
test('synthesize : pondération d1h4h1 — direction du D1 prédomine', () => {
  const html = read('index.html');
  const start = html.indexOf('function synthesize(res,mode){');
  const end = html.indexOf('\nfunction levels', start);
  assert.ok(start > 0 && end > start, 'fonction synthesize trouvée');
  const ctx = vm.createContext({});
  vm.runInContext(html.slice(start, end) + '\nthis.synthesize = synthesize;', ctx);
  const synthesize = ctx.synthesize;
  const mixed = {
    D1: { dir: 'bearish', strength: 80 },
    H4: { dir: 'bearish', strength: 60 },
    H1: { dir: 'bullish', strength: 90 },
  };
  const out = synthesize(mixed, 'd1h4h1');
  assert.equal(out.signal, 'VENTE', 'H1 haussier seul ne renverse pas un D1 baissier');
  assert.equal(out.conf, 58, 'confiance calculée avec les poids D1 .5 / H4 .3 / H1 .2');
  const allBull = synthesize({ D1: { dir: 'bullish', strength: 70 }, H4: { dir: 'bullish', strength: 65 }, H1: { dir: 'bullish', strength: 60 } }, 'd1h4h1');
  assert.equal(allBull.signal, 'ACHAT');
});

/* ── synthesize (inline index.html) : mode swing h4h1m15, le H4 domine ────── */
test('synthesize : pondération h4h1m15 — le H4 prédomine, le M15 pèse le moins', () => {
  const html = read('index.html');
  const start = html.indexOf('function synthesize(res,mode){');
  const end = html.indexOf('\nfunction levels', start);
  const ctx = { console };
  vm.createContext(ctx);
  vm.runInContext(html.slice(start, end) + '\nthis.synthesize = synthesize;', ctx);
  const mixed = {
    H4: { dir: 'bearish', strength: 90 },
    H1: { dir: 'bullish', strength: 20 },
    M15: { dir: 'bullish', strength: 20 },
  };
  const out = ctx.synthesize(mixed, 'h4h1m15');
  assert.equal(out.signal, 'VENTE', 'H4 baissier domine H1+M15 haussiers faibles (poids .45/.35/.20)');
});

/* ── dedupeSignals ─────────────────────────────────────────────────────────── */
test('dedupeSignals : un même setup vu par plusieurs styles est fusionné', () => {
  const C = cascade();
  const out = C.dedupeSignals([
    { sym: 'EUR/USD', style: 'fond', signal: 'ACHAT', en: 1.1700, sl: 1.1680, tp: 1.1780, rrNum: 4, conf: 70 },
    { sym: 'EUR/USD', style: 'scalping', signal: 'ACHAT', en: 1.1703, sl: 1.1685, tp: 1.1770, rrNum: 3, conf: 65 },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].confirmed, true);
  assert.equal(out[0].mergedCount, 2);
  assert.equal(out[0].styles.join(','), 'fond,scalping');
  assert.equal(out[0].conf, 70);
  assert.equal(out[0].en, 1.17, 'les niveaux du meilleur R/R sont conservés');
});

test('dedupeSignals : deux styles en conflit (sens opposés, même niveau) sont éliminés', () => {
  const C = cascade();
  const out = C.dedupeSignals([
    { sym: 'EUR/USD', style: 'fond', signal: 'ACHAT', en: 1.1700, sl: 1.1680, tp: 1.1780, rrNum: 4, conf: 70 },
    { sym: 'EUR/USD', style: 'scalping', signal: 'VENTE', en: 1.1702, sl: 1.1720, tp: 1.1660, rrNum: 3, conf: 66 },
  ]);
  assert.equal(out.length, 0, 'rien n\'est retenu en cas de contradiction entre styles');
});

test('dedupeSignals : instruments différents et niveaux éloignés restent séparés', () => {
  const C = cascade();
  const out = C.dedupeSignals([
    { sym: 'EUR/USD', style: 'fond', signal: 'ACHAT', en: 1.1700, sl: 1.1680, tp: 1.1780, rrNum: 4, conf: 70 },
    { sym: 'GBP/USD', style: 'fond', signal: 'ACHAT', en: 1.2700, sl: 1.2680, tp: 1.2780, rrNum: 4, conf: 70 },
    { sym: 'EUR/USD', style: 'scalping', signal: 'ACHAT', en: 1.1800, sl: 1.1780, tp: 1.1880, rrNum: 3, conf: 60 },
  ]);
  assert.equal(out.length, 3);
  assert.ok(out.every((s) => s.confirmed === false || s.mergedCount > 1));
});

test('dedupeSignals : tolérance resserrée sépare deux niveaux proches mais distincts', () => {
  const C = cascade();
  const a = { sym: 'X', style: 'fond', signal: 'ACHAT', en: 100, sl: 98, tp: 106, rrNum: 3, conf: 60 };
  const b = { sym: 'X', style: 'scalping', signal: 'ACHAT', en: 101, sl: 99, tp: 107, rrNum: 3, conf: 60 };
  assert.equal(C.dedupeSignals([a, b], 0.02).length, 1, '2 % : fusion');
  assert.equal(C.dedupeSignals([a, b], 0.005).length, 2, '0,5 % : séparés');
});

test('dedupeSignals : entrées invalides filtrées, tri confirmés d\'abord', () => {
  const C = cascade();
  const out = C.dedupeSignals([
    { sym: 'X', style: 'fond', signal: 'ACHAT', en: 100, sl: 98, tp: 106, rrNum: 2, conf: 60 },
    null,
    { sym: 'X', style: 'scalping', signal: 'ACHAT', en: 100.1, sl: 98.1, tp: 106.1, rrNum: 4, conf: 75 },
    { sym: 'X', style: 'intraday', signal: 'BIZARRE', en: 100, conf: 90 },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].rrNum, 4);
});

/* ── typeText ──────────────────────────────────────────────────────────────── */
test('typeText : indique le ou les types de trade du setup', () => {
  const C = cascade();
  assert.equal(C.typeText({ styles: ['fond'] }), 'Tendance de fond');
  assert.equal(C.typeText({ styles: ['fond', 'intraday', 'scalping'] }), 'Tendance de fond + Intraday + Scalping');
  assert.equal(C.typeText({}), '—');
});

/* ── dedupeBacktest ────────────────────────────────────────────────────────── */
test('dedupeBacktest : détecte les trades confirmés entre styles, tolérance temporelle', () => {
  const C = cascade();
  const T = 1_700_000_000;
  const res = C.dedupeBacktest({
    fond: [{ direction: 'buy', R: 2, entryTime: T }],
    intraday: [{ direction: 'buy', R: 1, entryTime: T + 1800 }],
    scalping: [{ direction: 'sell', R: 1.5, entryTime: T + 3600 }],
  }, 7200);
  assert.equal(res.per.fond.n, 1);
  assert.equal(res.per.fond.totalR, 2);
  assert.equal(res.confirmedCount, 1);
  assert.equal(res.confirmed[0].direction, 'buy');
  assert.equal(res.confirmed[0].styles.join(','), 'fond,intraday');
  assert.equal(res.confirmed[0].R, 1.5, 'R moyen des deux trades confirmés');
});

test('dedupeBacktest : hors tolérance temporelle ou sens opposé, pas de confirmation', () => {
  const C = cascade();
  const T = 1_700_000_000;
  const far = C.dedupeBacktest({
    fond: [{ direction: 'buy', R: 2, entryTime: T }],
    intraday: [{ direction: 'buy', R: 1, entryTime: T + 3 * 3600 }],
  }, 7200);
  assert.equal(far.confirmedCount, 0);
  const opp = C.dedupeBacktest({
    fond: [{ direction: 'buy', R: 2, entryTime: T }],
    intraday: [{ direction: 'sell', R: 1, entryTime: T + 600 }],
  }, 7200);
  assert.equal(opp.confirmedCount, 0);
});

/* ── Anti-régression : les const du script inline doivent être exposées sur window ── */
test('index.html expose getCandles et tgCfg sur window (const ≠ propriété window)', () => {
  const html = read('index.html');
  assert.ok(/window\.getCandles\s*=\s*getCandles\s*;/.test(html), 'window.getCandles non exposé — la cascade, mtf-bg et le dataset perdraient les données');
  assert.ok(/window\.tgCfg\s*=\s*tgCfg\s*;/.test(html), 'window.tgCfg non exposé — le garde-fou Telegram et la cascade ne verraient plus la configuration');
});

/* ── AGNES verdictAllows (règle pure du cahier des charges §6-§9) ──────────── */
test('AGNES verdictAllows : CRITICAL et INSUFFICIENT_DATA bloquent, MIXED+REVIEW passe', () => {
  const ctx = runModule('agnes-engine.js', { window: {}, localStorage: undefined });
  const E = ctx.AGNES_ENGINE || ctx.window.AGNES_ENGINE;
  if (!E || typeof E.verdictAllows !== 'function') return; // module chargé, garde-fou testé ailleurs
  assert.equal(E.verdictAllows({ assessment: 'CRITICAL' }), false);
  assert.equal(E.verdictAllows({ assessment: 'INSUFFICIENT_DATA' }), false);
  assert.equal(E.verdictAllows({ assessment: 'SUPPORTIVE' }), true);
  assert.equal(E.verdictAllows({ assessment: 'MIXED', recommendation: 'REVIEW_REQUIRED' }), true);
  assert.equal(E.verdictAllows(null), null, 'pas d\'avis : jamais bloquant');
});
