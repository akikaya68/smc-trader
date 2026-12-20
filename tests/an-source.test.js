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

test('source « welltrade » : le nom exact saisi est envoyé au pont', async () => {
  const a = await app();
  const calls = [];
  a.sandbox.localStorage.setItem('smc_wt_url', 'http://127.0.0.1:8787');
  a.sandbox.fetch = async (url) => { calls.push(String(url)); return { json: async () => ({ candles: fakeCandles(200) }) }; };
  a.doc.getElementById('an-source').value = 'welltrade';
  a.doc.getElementById('an-wt-symbol').value = 'Volatility 50 (Welltrade)';
  a.click('analyze');
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur : ' + a.bootErrors.join(' | '));
  const candleCalls = calls.filter((u) => u.includes('/api/candles'));
  assert.ok(candleCalls.length > 0, 'le pont a été interrogé');
  assert.ok(candleCalls.every((u) => u.includes('symbol=Volatility%2050%20(Welltrade)')),
            'symbole exact transmis : ' + candleCalls[0]);
  assert.ok(a.sandbox.lastAnalysis, 'analyse produite avec le nom exact');
});

test('mode « both » : Deriv reçoit l\'instrument du select, Welltrade le nom exact', async () => {
  const a = await app();
  const calls = [];
  a.sandbox.localStorage.setItem('smc_wt_url', 'http://127.0.0.1:8787');
  a.sandbox.fetch = async (url) => { calls.push(String(url)); return { json: async () => ({ candles: fakeCandles(200) }) }; };
  a.doc.getElementById('an-source').value = 'both';
  a.doc.getElementById('an-wt-symbol').value = 'VIX 50 WT';
  a.click('analyze');
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur : ' + a.bootErrors.join(' | '));
  const wt = calls.filter((u) => u.includes('/api/candles') && u.includes('symbol=VIX%2050%20WT'));
  assert.ok(wt.length > 0, 'jambe Welltrade avec le nom exact');
  assert.ok(a.sandbox.lastAnalysis, 'analyse double produite');
});

test('les 26 synthétiques Welltrade sont intégrés et sélectionnables en source Welltrade', async () => {
  const a = await app();
  const el = a.doc.getElementById('an-source');
  el.value = 'welltrade';
  el._listeners.change[0]();
  const sel = a.doc.getElementById('symbol').innerHTML;
  for (const name of ['FX Volatility 20', 'FX Volatility 99', 'SFX Volatility 40', 'PainX 400',
                      'PainX 1200', 'GainX 400', 'GainX 1200', 'FlipX', 'SwitchX', 'BreakX',
                      'TrendX', 'PlusX 1', 'FiboX', 'QuadX', 'MAX PainX', 'MAX GainX']) {
    assert.ok(sel.includes(name), 'indice Welltrade présent : ' + name);
  }
  assert.equal((sel.match(/<option /g) || []).length, 26, 'exactement 26 indices Welltrade');
  assert.ok(!sel.includes('EUR/USD'), 'les familles Deriv sont retirées en source Welltrade');
  assert.ok(sel.includes('Welltrade'), 'groupe Welltrade affiché');
});
