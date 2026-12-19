'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function runModule(file) {
  const ctx = vm.createContext({ console: { info() {}, log() {}, warn() {} } });
  if (file !== 'agnes-schemas.js') vm.runInContext(read('agnes-schemas.js'), ctx, { filename: 'agnes-schemas.js' });
  vm.runInContext(read(file), ctx, { filename: file });
  return ctx;
}

const V = runModule('agnes-vision.js').AGNES_VISION;

test('normalizeVision : payload valide conservé, R/R recalculé', () => {
  const r = V.normalizeVision({ signal: 'vente', en: 100, sl: 101, tp: 97, conf: 120, trend: 'baisse', style: 'Scalping', notes: 'fvg visible', readable: true }, { symbol: 'X', tf: 'M5' });
  assert.equal(r.ok, true);
  assert.equal(r.signal, 'VENTE');
  assert.equal(r.en, 100);
  assert.equal(r.sl, 101);
  assert.equal(r.tp, 97);
  assert.equal(r.rrNum, 3);
  assert.equal(r.conf, 100);
  assert.equal(r.tf, 'M5');
  assert.equal(r.symbol, 'X');
});

test('normalizeVision : JSON en chaîne (parse souple) accepté', () => {
  const r = V.normalizeVision('```json\n{"signal":"ACHAT","en":10.5,"sl":10.2,"tp":11.4,"conf":60,"readable":true}\n```', { tf: 'H1' });
  assert.equal(r.ok, true);
  assert.equal(r.signal, 'ACHAT');
  assert.equal(r.rrNum, 3);
});

test('normalizeVision : signal invalide → ATTENDRE, image inexploitable → refus honnête', () => {
  const a = V.normalizeVision({ signal: 'PEUT-ÊTRE', en: 1, sl: 2, tp: 3 }, { tf: 'H4' });
  assert.equal(a.ok, true);
  assert.equal(a.signal, 'ATTENDRE');
  const b = V.normalizeVision({ signal: 'ACHAT', readable: false, notes: 'sans axe de prix' }, { tf: 'D1' });
  assert.equal(b.ok, false);
  assert.match(b.why, /inexploitable|axe|sans/);
});

test('normalizeVision : niveaux absents sur un signal directionnel → refus honnête', () => {
  const r = V.normalizeVision({ signal: 'ACHAT', en: 'x', sl: null, tp: undefined, conf: 50 }, { tf: 'M15' });
  assert.equal(r.ok, false);
  assert.match(r.why, /niveaux/);
});

test('normalizeVision : chaîne brute illisible → refus', () => {
  const r = V.normalizeVision('je ne sais pas', { tf: 'H1' });
  assert.equal(r.ok, false);
});

test('mergeVisionResults : biais des TF élevés, niveaux du TF le plus fin d’accord', () => {
  const m = V.mergeVisionResults([
    { ok: true, signal: 'VENTE', en: 100, sl: 101, tp: 97, rrNum: 3, conf: 70, tf: 'M5' },
    { ok: true, signal: 'VENTE', en: 100.2, sl: 101.5, tp: 96.5, rrNum: 2.8, conf: 60, tf: 'H4' },
  ]);
  assert.equal(m.ok, true);
  assert.equal(m.signal, 'VENTE');
  assert.equal(m.tf, 'M5');
  assert.equal(m.en, 100);
  assert.equal(m.conf, 65);
  assert.match(m.notes, /biais/);
});

test('mergeVisionResults : conflit TF élevé vs TF fin → ATTENDRE avec motif', () => {
  const m = V.mergeVisionResults([
    { ok: true, signal: 'ACHAT', en: 10, sl: 9.8, tp: 10.6, rrNum: 3, conf: 55, tf: 'M5' },
    { ok: true, signal: 'VENTE', en: 100, sl: 101, tp: 97, rrNum: 3, conf: 65, tf: 'H4' },
  ]);
  assert.equal(m.signal, 'ATTENDRE');
  assert.match(m.why, /conflit/);
});

test('mergeVisionResults : aucune image exploitable / aucune direction', () => {
  const a = V.mergeVisionResults([{ ok: false, why: 'illisible', tf: 'H1' }]);
  assert.equal(a.ok, false);
  const b = V.mergeVisionResults([{ ok: true, signal: 'ATTENDRE', conf: 40, tf: 'H1' }]);
  assert.equal(b.ok, true);
  assert.equal(b.signal, 'ATTENDRE');
});

test('mergeVisionResults : tous les TF d’accord, le plus fin fournit les niveaux', () => {
  const m = V.mergeVisionResults([
    { ok: true, signal: 'ACHAT', en: 1, sl: 0.9, tp: 1.3, rrNum: 3, conf: 80, tf: 'D1' },
    { ok: true, signal: 'ACHAT', en: 2, sl: 1.9, tp: 2.3, rrNum: 3, conf: 70, tf: 'H1' },
    { ok: true, signal: 'ACHAT', en: 3, sl: 2.9, tp: 3.3, rrNum: 3, conf: 60, tf: 'M5' },
  ]);
  assert.equal(m.signal, 'ACHAT');
  assert.equal(m.en, 3);
  assert.equal(m.conf, 70);
});
