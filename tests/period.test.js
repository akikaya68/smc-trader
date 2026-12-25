'use strict';

/* Champ libre de téléchargement (smc-period.js) : nombre de bougies OU
   période (« 6 mois », « 2 ans », « 90 jours », « 24 h »…) convertie
   en bougies selon le timeframe. */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function load() {
  const ctx = vm.createContext({ console: { info() {} } });
  ctx.window = ctx;
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'smc-period.js'), 'utf8'), ctx, { filename: 'smc-period.js' });
  return ctx.SMC_PERIOD || ctx.window.SMC_PERIOD;
}

test('PERIOD : un nombre reste un nombre de bougies', () => {
  const P = load();
  let p = P.parse('2000');
  assert.equal(p.mode, 'bars'); assert.equal(p.value, 2000);
  p = P.parse(' 4000 ');
  assert.equal(p.mode, 'bars'); assert.equal(p.value, 4000);
  p = P.parse('4000 bougies');
  assert.equal(p.mode, 'bars'); assert.equal(p.value, 4000);
  assert.equal(P.barsFor('4000', 'M15', 2000), 4000);
});

test('PERIOD : périodes libres — jours, semaines, mois, années, heures', () => {
  const P = load();
  const cases = [['90 jours', 90], ['52 semaines', 364], ['6 mois', 180], ['2 ans', 730], ['48h', 2], ['2,5 jours', 2.5]];
  for (const [text, days] of cases) {
    const p = P.parse(text);
    assert.equal(p.mode, 'days', text);
    assert.ok(Math.abs(p.value - days) < 1e-9, text + ' → ' + p.value);
  }
});

test('PERIOD : conversion en bougies selon le TF (plancher 200, plafond 5 000)', () => {
  const P = load();
  assert.equal(P.barsFor('90 jours', 'D1', 2000), 200, '90 D1 → plancher 200 (le gel exige ≥ 100 bougies fermées)');
  assert.equal(P.barsFor('90 jours', 'H1', 2000), 2160);
  assert.equal(P.barsFor('90 jours', 'M15', 2000), 5000, '8 640 M15 → plafonnées à 5 000');
  assert.equal(P.barsFor('1 an', 'D1', 2000), 365);
  assert.equal(P.barsFor('2 ans', 'H4', 2000), 4380);
  assert.equal(P.barsFor('2 ans', 'M5', 2000), 5000);
  assert.equal(P.barsFor('48h', 'H1', 2000), 200, '48 H1 → plancher 200');
});

test('PERIOD : texte vide ou illisible → valeur par défaut (jamais de blocage)', () => {
  const P = load();
  assert.equal(P.barsFor('', 'D1', 2000), 2000);
  assert.equal(P.barsFor('nimporte quoi', 'H1', 2000), 2000);
  assert.equal(P.parse('abc'), null);
  assert.equal(P.parse(''), null);
  assert.equal(P.parse(null), null);
});
