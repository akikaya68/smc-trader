'use strict';

/* Reprise du téléchargement des bougies (Walk-forward) : le gel du jeu de
   données est incrémental — la 2ᵉ fois, la série s'étend là où le précédent
   gel s'était arrêté (dédoublonnage par horodatage), un téléchargement
   interrompu ne détruit jamais l'existant, et les séries de plus de 24 h
   sont mises à jour automatiquement au lancement du walk-forward. */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { buildApp } = require('./helpers/app.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function runModule(file, sandbox = {}) {
  const ctx = vm.createContext(Object.assign({ console: { info() {}, log() {} } }, sandbox));
  vm.runInContext(read(file), ctx, { filename: file });
  return ctx;
}

function datasetHarness() {
  const store = new Map();
  const sandbox = {
    console: { info() {} },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    getCandles: async () => [],
    setTimeout,
  };
  const ctx = runModule('smc-dataset.js', sandbox);
  return { ctx, store, DS: ctx.SMC_DATASET };
}

const mk = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({ time: (from + i) * 3600, open: 1, high: 2, low: 0.5, close: 1.5 }));

test('reprise : le 2ᵉ gel fusionne avec l\'existant et ne compte que les nouvelles bougies', async () => {
  const { DS, ctx } = datasetHarness();
  ctx.getCandles = async (sym, tf, n) => mk(0, n);
  const r1 = await DS.freeze(['TEST'], 'H1', 500);
  assert.equal(r1[0].ok, true);
  assert.equal(r1[0].resumed, false, 'premier gel : pas de reprise');
  assert.equal(r1[0].count, 500, 'la dernière bougie (ouverte) est exclue');

  ctx.getCandles = async (sym, tf, n) => mk(250, 250 + n);
  const r2 = await DS.freeze(['TEST'], 'H1', 750);
  assert.equal(r2[0].ok, true);
  assert.equal(r2[0].resumed, true, 'deuxième gel : reprise signalée');
  assert.equal(r2[0].added, 500, 'seules les bougies au-delà de l\'existant comptent comme nouvelles');
  assert.equal(r2[0].count, 1000, 'série étendue : anciennes + nouvelles');
  const series = DS.get('TEST', 'H1');
  const times = series.map((b) => +b.time);
  assert.equal(new Set(times).size, times.length, 'aucun doublon d\'horodatage');
  assert.equal(times[0], 0, 'anciennes bougies conservées');
  assert.equal(times[times.length - 1], 999 * 3600, 'nouvelles bougies ajoutées à la suite');
});

test('reprise : téléchargement interrompu → l\'existant est conservé, rien n\'est écrasé', async () => {
  const { DS, ctx } = datasetHarness();
  ctx.getCandles = async (sym, tf, n) => mk(0, n);
  await DS.freeze(['TEST'], 'H1', 500);
  const before = DS.get('TEST', 'H1').length;
  ctx.getCandles = async () => { throw new Error('pont Welltrade injoignable'); };
  const r = await DS.freeze(['TEST'], 'H1', 500);
  assert.equal(r[0].ok, false, 'gel échoué signalé');
  assert.match(String(r[0].why), /injoignable/);
  assert.equal(DS.get('TEST', 'H1').length, before, 'série précédente intacte');
});

test('reprise : les sources vont et viennent (pont ↔ WebSocket) sans créer de trou ni doublon', async () => {
  const { DS, ctx } = datasetHarness();
  ctx.getCandles = async (sym, tf, n) => mk(0, n);
  await DS.freeze(['TEST'], 'H1', 400);
  ctx.getCandles = async (sym, tf, n) => mk(0, n);
  const r = await DS.freeze(['TEST'], 'H1', 400);
  assert.equal(r[0].ok, true);
  assert.equal(r[0].added, 0, 'aucune bougie nouvelle quand le téléchargement est couvert par l\'existant');
  assert.equal(r[0].resumed, true, 'reprise signalée même sans nouvelle bougie');
  const times = DS.get('TEST', 'H1').map((b) => +b.time);
  assert.equal(new Set(times).size, times.length, 'pas de doublon');
});

test('walk-forward : série périmée (> 24 h) mise à jour automatiquement au lancement', async () => {
  const a = buildApp();
  await a.flush();
  const nowH = Math.floor(Date.now() / 1000 / 3600);
  const oldCandles = mk(nowH - 48 - 399, nowH - 48);
  a.sandbox.getCandles = async () => oldCandles;
  const aDS = a.sandbox.SMC_DATASET;
  await aDS.freeze(['EUR/USD'], 'H1', 400);
  assert.ok(aDS.has('EUR/USD', 'H1'), 'série ancienne en stock');

  const fresh = mk(nowH - 500, nowH);
  a.sandbox.getCandles = async () => fresh;
  a.doc.getElementById('wf-symbol').value = 'EUR/USD';
  a.doc.getElementById('wf-scope').value = 'single';
  a.doc.getElementById('wf-mode').value = 'h4h1';
  a.doc.getElementById('wf-folds').value = '3';
  a.click('wf-run');
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur pendant le walk-forward : ' + a.bootErrors.join(' | '));
  const out = a.doc.getElementById('wf-out').textContent || '';
  assert.match(out, /reprise|Mise à jour/, 'la reprise / mise à jour est journalisée à l\'écran');
  const st = aDS.stats().find((s) => s.key === 'EUR/USD|H1');
  assert.ok(st && Date.now() - (+st.last) * 1000 < 24 * 3600e3, 'série rafraîchie : dernière bougie < 24 h');
});
