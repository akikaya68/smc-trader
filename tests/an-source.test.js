'use strict';

/* Test du sélecteur « Source des prix (analyse) » de l'onglet Analyse :
   auto (Réglages), Deriv, Welltrade (pont MT5), et Deriv + Welltrade
   (double confirmation). Vérifie le routage réel des analyses. */

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildApp } = require('./helpers/app.js');

async function app() {
  const a = buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  a.doc.getElementById('symbol').value = 'EUR/USD';
  a.doc.getElementById('mtf').value = 'h1m15';
  a.doc.getElementById('an-scope').value = 'one';
  return a;
}

function fakeCandles(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const base = 1 + Math.sin(i / 12) * 0.004 + i * 0.00001;
    out.push({ time: 1700000000 + i * 900, open: base, high: base + 0.0015,
               low: base - 0.0015, close: base + (i % 3 === 0 ? 0.0008 : -0.0004) });
  }
  return out;
}

test('le sélecteur « Source des prix (analyse) » existe avec ses 4 options', async () => {
  const a = await app();
  assert.ok(a.doc.getElementById('an-source'), 'select #an-source présent à côté de la portée');
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
  const sel = html.match(/<select id="an-source">([\s\S]*?)<\/select>/);
  assert.ok(sel, 'markup du select an-source trouvé');
  const opts = [...sel[1].matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(opts, ['auto', 'deriv', 'welltrade', 'both']);
});

test('source « deriv » explicite : l\'analyse aboutit comme en auto', async () => {
  const a = await app();
  a.doc.getElementById('an-source').value = 'deriv';
  a.click('analyze');
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur : ' + a.bootErrors.join(' | '));
  assert.ok(a.sandbox.lastAnalysis, 'lastAnalysis rempli via la source Deriv');
});

test('source « welltrade » sans URL de pont : erreur claire, pas d\'analyse', async () => {
  const a = await app();
  a.doc.getElementById('an-source').value = 'welltrade';
  a.click('analyze');
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur de démarrage');
  assert.equal(a.sandbox.lastAnalysis, null, 'aucune analyse produite sans pont');
});

test('mode « both » sans URL de pont : erreur claire, pas d\'analyse', async () => {
  const a = await app();
  a.doc.getElementById('an-source').value = 'both';
  a.click('analyze');
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur de démarrage');
  assert.equal(a.sandbox.lastAnalysis, null, 'aucune analyse produite sans pont');
});

test('mode « both » : les deux sources sont interrogées et la bannière compare', async () => {
  const a = await app();
  a.sandbox.localStorage.setItem('smc_wt_url', 'http://127.0.0.1:8787');
  a.sandbox.fetch = async () => ({ json: async () => ({ candles: fakeCandles(200) }) });
  a.doc.getElementById('an-source').value = 'both';
  a.click('analyze');
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur : ' + a.bootErrors.join(' | '));
  assert.ok(a.sandbox.lastAnalysis, 'lastAnalysis rempli après la double analyse');
  const banner = a.doc.getElementById('src-compare');
  assert.ok(banner, 'bannière de comparaison présente');
  assert.match(banner.innerHTML, /Double confirmation/, 'bannière peinte avec le verdict');
  assert.match(banner.innerHTML, /Deriv/, 'leg Deriv affiché');
  assert.match(banner.innerHTML, /Welltrade/, 'leg Welltrade affiché');
});
