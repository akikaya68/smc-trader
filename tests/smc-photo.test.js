/* Tests de la lecture locale de photos (smc-photo.js) : extraction du
   timeframe, correspondance floue d'instrument, distances, mappings.
   Fonctions pures testées dans un sandbox vm — aucune dépendance DOM. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makePhoto() {
  const sandbox = { console };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-photo.js'), 'utf8'),
                  sandbox, { filename: 'smc-photo.js' });
  return sandbox.SMC_PHOTO;
}

const WT = ['FX Vol 20', 'FX Vol 40', 'FX Vol 60', 'FX Vol 80', 'FX Vol 99',
  'SFX Vol 20', 'SFX Vol 40', 'SFX Vol 60', 'SFX Vol 80', 'SFX Vol 99',
  'PainX 400', 'PainX 600', 'PainX 800', 'PainX 999', 'PainX 1200',
  'GainX 400', 'GainX 600', 'GainX 800', 'GainX 999', 'GainX 1200',
  'FlipX 1', 'FlipX 2', 'FlipX 3', 'FlipX 4', 'FlipX 5',
  'SwitchX 600', 'SwitchX 1200', 'SwitchX 1800',
  'BreakX 600', 'BreakX 1200', 'BreakX 1800',
  'TrendX 600', 'TrendX 1200', 'TrendX 1800',
  'PlusX 1', 'FiboX', 'QuadX', 'MAX PainX 1000', 'MAX PainX 2000',
  'MAX GainX 1000', 'MAX GainX 2000'];

test('extractTf : lit les formats MT5, TradingView et leurs variantes', () => {
  const P = makePhoto();
  assert.equal(P.extractTf('FX Vol 20,M5: 1234.5 1236.0 1233.2 1234.8'), 'M5', 'ligne OHLC MT5');
  assert.equal(P.extractTf('EURUSD H1'), 'H1');
  assert.equal(P.extractTf('EURUSD,D1'), 'D1');
  assert.equal(P.extractTf('chart 15m'), 'M15');
  assert.equal(P.extractTf('M15'), 'M15', 'M15 avant M1');
  assert.equal(P.extractTf('M1'), 'M1');
  assert.equal(P.extractTf('M30'), 'M30', 'M30 avant M5');
  assert.equal(P.extractTf('1h'), 'H1');
  assert.equal(P.extractTf('H4'), 'H4');
  assert.equal(P.extractTf('4h'), 'H4');
  assert.equal(P.extractTf('1240.5'), null, 'un prix contenant 240 n\'est pas un timeframe');
  assert.equal(P.extractTf('H4 H1'), 'H4', 'TF le plus élevé en priorité');
  assert.equal(P.extractTf('W1'), 'W1');
  assert.equal(P.extractTf('MN'), 'MN');
  assert.equal(P.extractTf('aucun timeframe ici'), null);
  assert.equal(P.extractTf(''), null);
});

test('levenshtein : distance simple et plafond', () => {
  const P = makePhoto();
  assert.equal(P.levenshtein('abc', 'abc'), 0);
  assert.equal(P.levenshtein('abc', 'abd'), 1);
  assert.equal(P.levenshtein('fx vol 20', 'fx vo1 20'), 1, 'OCR 0→1');
  assert.ok(P.levenshtein('aaaa', 'b', 2) > 2, 'plafond dépassé signalé');
});

test('matchSymbol : tolère les erreurs OCR sur les synthétiques Welltrade', () => {
  const P = makePhoto();
  const m1 = P.matchSymbol('fx vo1 20 m5 1234 5', WT);
  assert.equal(m1.symbol, 'FX Vol 20', 'vo1 → Vol');
  assert.ok(m1.score >= 0.8, 'score élevé : ' + m1.score);
  const m2 = P.matchSymbol('pa1nx 999 h1 chart', WT);
  assert.equal(m2.symbol, 'PainX 999', 'pa1nx → PainX');
  const m3 = P.matchSymbol('max ga1nx 1000 m5', WT);
  assert.equal(m3.symbol, 'MAX GainX 1000', 'distinction GainX vs PainX');
  const m4 = P.matchSymbol(' EURUSD.a  M15 ', WT.concat(P.COMMON));
  assert.equal(m4.symbol, 'EURUSD', 'suffixe de courtier ignoré');
  assert.equal(P.matchSymbol('total garbage text here', WT), null, 'rien inventé sur du bruit');
});

test('readMeta : instrument + timeframe depuis une ligne MT5 complète', () => {
  const P = makePhoto();
  const meta = P.readMeta('FX Vo1 20,M5: 1234.5 1236.0 1233.2 1234.8', WT);
  assert.equal(meta.tf, 'M5');
  assert.equal(meta.symbol.symbol, 'FX Vol 20');
  const meta2 = P.readMeta('gibberish', WT);
  assert.equal(meta2.tf, null);
  assert.equal(meta2.symbol, null, 'pas d\'instrument inventé');
});

test('tfToMtf : mapping vers les options multi-timeframe de l\'onglet Analyse', () => {
  const P = makePhoto();
  assert.equal(P.tfToMtf('M5'), 'h1m15m5');
  assert.equal(P.tfToMtf('M15'), 'h1m15');
  assert.equal(P.tfToMtf('H1'), 'h1m15');
  assert.equal(P.tfToMtf('H4'), 'h4h1');
  assert.equal(P.tfToMtf('D1'), 'h4h1');
  assert.equal(P.tfToMtf('M1'), null, 'M1 hors options : pas de préremplissage arbitraire');
});

test('module : exporte l\'API publique et charge sans DOM', () => {
  const P = makePhoto();
  for (const k of ['norm', 'extractTf', 'levenshtein', 'matchSymbol', 'readMeta', 'tfToMtf', 'readImage', 'identify', 'applyResult']) {
    assert.equal(typeof P[k], 'function', k + ' exporté');
  }
});

test('readImage : la liste passe a l OCR inclut les symboles Deriv + Welltrade', () => {
  const P = makePhoto();
  const sandbox = { console };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.SYMBOLS = { 'Synthetiques': ['Volatility 50 (1s) Index', 'Volatility 75 Index'], 'Forex': ['EUR/USD'] };
  sandbox.WT_SYMBOLS = ['FX Vol 20'];
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-photo.js'), 'utf8'),
                  sandbox, { filename: 'smc-photo.js' });
  const meta = sandbox.SMC_PHOTO.readMeta(
    'Volatility 50 (1s) Index, HT ~~ 266848.90 Constant Volatility of 50% with a tick every 1 second',
    [...Object.values(sandbox.SYMBOLS).flat(), ...sandbox.WT_SYMBOLS]);
  assert.equal(meta.symbol.symbol, 'Volatility 50 (1s) Index', 'instrument Deriv identifie depuis le texte OCR reel');
  assert.ok(meta.symbol.score >= 0.9);
});

test('applyResult : pre-remplit le select Deriv, bascule sur l onglet Analyse', () => {
  const P = makePhoto();
  const els = {};
  const mk = (id) => els[id] || (els[id] = {
    id, value: '', textContent: '', innerHTML: '', options: [], _clicks: 0,
    click() { this._clicks++; },
    insertAdjacentHTML() {}, addEventListener() {},
  });
  const nav = { querySelector: () => mk('nav-analyze') };
  const doc = {
    getElementById: (id) => mk(id),
    querySelector: (sel) => (/nav button\[data-p="analyze"\]/.test(sel) ? nav.querySelector() : null),
    createElement: () => ({ style: {} }),
    querySelectorAll: () => [], addEventListener() {}, head: { appendChild() {} }, body: {},
  };
  const sandbox = { console, document: doc, window: {}, WT_SYMBOLS: ['FX Vol 20'] };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-photo.js'), 'utf8'),
                  sandbox, { filename: 'smc-photo.js' });
  const sym = mk('symbol');
  sym.options = [
    { value: '', textContent: 'EUR/USD' },
    { value: '', textContent: 'Volatility 50 (1s) Index' },
  ];
  sandbox.SMC_PHOTO.__setLastResults([{ symbol: { symbol: 'Volatility 50 (1s) Index' }, tf: 'D1' }]);
  const r = sandbox.SMC_PHOTO.applyResult(0);
  assert.equal(r.symbol, 'Volatility 50 (1s) Index');
  assert.equal(r.mtf, 'h4h1');
  assert.equal(sym.value, 'Volatility 50 (1s) Index', 'select Deriv pre-rempli');
  assert.equal(mk('mtf').value, 'h4h1', 'multi-TF pre-rempli');
  assert.ok(mk('nav-analyze')._clicks >= 1, 'bascule vers l onglet Analyse');
});

test('applyResult : un instrument Welltrade remplit le champ dedie', () => {
  const P = makePhoto();
  const els = {};
  const mk = (id) => els[id] || (els[id] = {
    id, value: '', textContent: '', innerHTML: '', options: [], _clicks: 0,
    click() { this._clicks++; }, insertAdjacentHTML() {}, addEventListener() {},
  });
  const nav = { querySelector: () => mk('nav-analyze') };
  const doc = {
    getElementById: (id) => mk(id),
    querySelector: (sel) => (/nav button\[data-p="analyze"\]/.test(sel) ? nav.querySelector() : null),
    createElement: () => ({ style: {} }),
    querySelectorAll: () => [], addEventListener() {}, head: { appendChild() {} }, body: {},
  };
  const sandbox = { console, document: doc, window: {}, WT_SYMBOLS: ['FX Vol 20'] };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-photo.js'), 'utf8'),
                  sandbox, { filename: 'smc-photo.js' });
  sandbox.SMC_PHOTO.__setLastResults([{ symbol: { symbol: 'FX Vol 20' }, tf: 'M5' }]);
  const r = sandbox.SMC_PHOTO.applyResult(0);
  assert.equal(r.symbol, 'FX Vol 20');
  assert.equal(mk('an-wt-symbol').value, 'FX Vol 20', 'champ Welltrade pre-rempli');
});
