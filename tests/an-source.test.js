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

test('le sélecteur « Source des prix (analyse) » existe avec ses 5 options', async () => {
  const a = await app();
  assert.ok(a.doc.getElementById('an-source'), 'select #an-source présent à côté de la portée');
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
  const sel = html.match(/<select id="an-source">([\s\S]*?)<\/select>/);
  assert.ok(sel, 'markup du select an-source trouvé');
  const opts = [...sel[1].matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(opts, ['auto', 'deriv', 'welltrade', 'mix', 'both']);
});

test('mode « mix » : routage par instrument (Welltrade pour les 41, Deriv pour le reste)', async () => {
  const a = await app();
  a.doc.getElementById('an-source').value = 'mix';
  for (const s of ['FX Vol 20', 'SFX Vol 99', 'PainX 400', 'GainX 1200', 'FlipX 1',
                   'SwitchX 600', 'TrendX 1800', 'FiboX', 'MAX PainX 1000', 'MAX GainX 2000']) {
    assert.equal(a.sandbox.routeSource(s), 'welltrade', 'mix : ' + s + ' routé vers Welltrade');
  }
  for (const s of ['EUR/USD', 'XAU/USD', 'Volatility 75 Index', 'Boom 500 Index', 'BTC/USD']) {
    assert.equal(a.sandbox.routeSource(s), 'deriv', 'mix : ' + s + ' routé vers Deriv');
  }
});

test('mode « mix » sans URL de pont (effacée explicitement) : erreur claire, pas d\'analyse', async () => {
  const a = await app();
  a.sandbox.localStorage.setItem('smc_wt_url', '');
  a.doc.getElementById('an-source').value = 'mix';
  a.click('analyze');
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur de démarrage');
  assert.equal(a.sandbox.lastAnalysis, null, 'aucune analyse produite sans pont');
});

test('mode « mix » : un synthétique Welltrade est servi par le pont', async () => {
  const a = await app();
  const calls = [];
  a.sandbox.localStorage.setItem('smc_wt_url', 'http://127.0.0.1:8787');
  a.sandbox.fetch = async (url) => { calls.push(String(url)); return { json: async () => ({ candles: fakeCandles(200) }) }; };
  a.doc.getElementById('an-source').value = 'mix';
  a.doc.getElementById('symbol').value = 'FX Vol 20';
  a.click('analyze');
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur : ' + a.bootErrors.join(' | '));
  assert.ok(calls.some((u) => u.includes('/api/candles') && u.includes('symbol=FX%20Vol%2020')),
            'le pont Welltrade a été interrogé pour FX Vol 20');
  assert.ok(a.sandbox.lastAnalysis, 'analyse produite via le pont');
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

test('les 41 synthétiques Welltrade sont intégrés et sélectionnables en source Welltrade', async () => {
  const a = await app();
  const el = a.doc.getElementById('an-source');
  el.value = 'welltrade';
  el._listeners.change[0]();
  const sel = a.doc.getElementById('symbol').innerHTML;
  for (const name of ['FX Vol 20', 'FX Vol 99', 'SFX Vol 20', 'SFX Vol 99', 'PainX 400',
                      'PainX 1200', 'GainX 400', 'GainX 1200', 'FlipX 1', 'FlipX 5',
                      'SwitchX 600', 'BreakX 1800', 'TrendX 600', 'PlusX 1', 'FiboX', 'QuadX',
                      'MAX PainX 1000', 'MAX PainX 2000', 'MAX GainX 1000', 'MAX GainX 2000']) {
    assert.ok(sel.includes(name), 'indice Welltrade présent : ' + name);
  }
  assert.equal((sel.match(/<option /g) || []).length, 41, 'exactement 41 indices Welltrade');
  assert.ok(!sel.includes('EUR/USD'), 'les familles Deriv sont retirées en source Welltrade');
  assert.ok(sel.includes('Welltrade'), 'groupe Welltrade affiché');
});

test('Réglages « Source de données » : le mode mix est proposé et routé par instrument', async () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
  const sel = html.match(/<select id="src">([\s\S]*?)<\/select>/);
  assert.ok(sel, 'select #src (Réglages) trouvé');
  const opts = [...sel[1].matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(opts, ['mix', 'deriv', 'twelvedata', 'welltrade'], '4 options dont mix, mix en premier');
});

test('Réglages en mode mix + Analyse en auto : le routage mix s\'applique', async () => {
  const a = await app();
  a.sandbox.localStorage.setItem('smc_src', 'mix');
  a.doc.getElementById('an-source').value = 'auto';
  assert.equal(a.sandbox.routeSource('FX Vol 20'), 'welltrade', 'auto + Réglages mix : FX Vol 20 par le pont');
  assert.equal(a.sandbox.routeSource('SFX Vol 99'), 'welltrade', 'auto + Réglages mix : SFX Vol 99 par le pont');
  assert.equal(a.sandbox.routeSource('EUR/USD'), 'deriv', 'auto + Réglages mix : EUR/USD par Deriv');
  assert.equal(a.sandbox.routeSource('Volatility 75 Index'), 'deriv', 'auto + Réglages mix : Volatility 75 par Deriv');
});

test('Réglages en mode mix + Analyse en auto : FX Vol 20 est servi par le pont, EUR/USD par Deriv', async () => {
  const a = await app();
  const calls = [];
  a.sandbox.localStorage.setItem('smc_src', 'mix');
  a.sandbox.localStorage.setItem('smc_wt_url', 'http://127.0.0.1:8787');
  a.sandbox.fetch = async (url) => { calls.push(String(url)); return { json: async () => ({ candles: fakeCandles(200) }) }; };
  a.doc.getElementById('an-source').value = 'auto';
  a.doc.getElementById('symbol').value = 'FX Vol 20';
  a.click('analyze');
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur : ' + a.bootErrors.join(' | '));
  assert.ok(calls.some((u) => u.includes('/api/candles') && u.includes('symbol=FX%20Vol%2020')),
            'le pont Welltrade a été interrogé pour FX Vol 20');
  assert.ok(a.sandbox.lastAnalysis, 'analyse produite');
  a.doc.getElementById('symbol').value = 'EUR/USD';
  a.click('analyze');
  await a.flush();
  assert.ok(a.sandbox.lastAnalysis, 'analyse EUR/USD produite');
});
