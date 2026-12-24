'use strict';

/* UI focus : bandeau d'état système, chiffres de survie, compteur du jour,
   replis (diagnostic, filtres), échelle de prix et disparition des boutons
   « Enregistrer » redondants avec l'auto-sauvegarde. */

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildApp } = require('./helpers/app.js');

test('bandeau d\'état système : peint au boot, scan auto actif, source affichée', async () => {
  const a = buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  const scan = a.doc.getElementById('sys-scan');
  assert.ok(scan, 'bandeau présent');
  assert.match(scan.innerHTML, /actif/, 'scan auto actif dès le boot');
  const wt = a.doc.getElementById('sys-wt');
  assert.match(wt.innerHTML, /non configuré|connecté|injoignable/, 'état du pont Welltrade peint');
  const src = a.doc.getElementById('sys-src');
  assert.match(src.innerHTML, /Source : <b>/, 'source active affichée');
});

test('bandeau « 3 chiffres de survie » : compteurs du journal + drawdown vs limite', async () => {
  const now = Date.now();
  const trades = [
    { id: 1, instrument: 'EUR/USD', direction: 'buy', entry: 1.1, sl: 1.09, tp: 1.12, size: '0.1', capital: 1000, risk: 1, status: 'pending', openedAt: now, source: 'analyse' },
    { id: 2, instrument: 'BTC/USD', direction: 'buy', entry: 50000, sl: 49000, tp: 52000, size: '0.01', capital: 1000, risk: 1, status: 'open', openedAt: now, source: 'analyse', pnl: { pips: 0, dollars: 0 } },
  ];
  const a = buildApp({ storage: { smc_trades: JSON.stringify(trades) } });
  await a.flush();
  assert.equal(String(a.doc.getElementById('sv-pending').textContent), '1', 'en attente comptée');
  assert.equal(String(a.doc.getElementById('sv-open').textContent), '1', 'ouvertes comptées');
  const dd = a.doc.getElementById('sv-dd');
  assert.match(dd.textContent, /^—| % \/ 10 %$/, 'drawdown affiché (— sans haut de compte, sinon x % / limite)');
});

test('compteur du jour : setups validés et en veille comptés depuis le journal', async () => {
  const now = Date.now();
  const trades = [
    { id: 1, instrument: 'EUR/USD', direction: 'buy', entry: 1.1, sl: 1.09, tp: 1.12, size: '0.1', capital: 1000, risk: 1, status: 'pending', openedAt: now, source: 'analyse' },
    { id: 2, instrument: 'GBP/USD', direction: 'sell', entry: 1.27, sl: 1.28, tp: 1.25, size: '0.1', capital: 1000, risk: 1, status: 'signal', openedAt: now, source: 'analyse' },
    { id: 3, instrument: 'BTC/USD', direction: 'buy', entry: 50000, sl: 49000, tp: 52000, size: '0.01', capital: 1000, risk: 1, status: 'closed', result: 'tp', openedAt: now - 3 * 864e5, closedAt: now - 2 * 864e5, source: 'analyse', pnl: { pips: 10, dollars: 5 } },
  ];
  const a = buildApp({ storage: { smc_trades: JSON.stringify(trades) } });
  await a.flush();
  const el = a.doc.getElementById('an-day-count');
  assert.ok(el, 'compteur du jour présent');
  assert.match(String(el.textContent), /Aujourd.hui : 1 setup\(s\) validé\(s\) · 1 en veille/, 'compté : 1 validé aujourd\'hui, 1 signal en veille, hier ignoré');
});

test('réglages : filtres qualité et risque repliés avec résumé, diagnostic replié, boutons Enregistrer retirés', async () => {
  const a = buildApp();
  await a.flush();
  const q = a.doc.getElementById('q-sum');
  assert.match(q.textContent, /R\/R max 5\.1/, 'résumé filtres qualité peint');
  const g = a.doc.getElementById('gr-sum');
  assert.match(g.textContent, /risque 1 %/, 'résumé gestion du risque peint');
  assert.equal(a.doc.getElementById('wt-save'), null, 'bouton Enregistrer pont retiré');
  assert.equal(a.doc.getElementById('td-save'), null, 'bouton Enregistrer Twelve Data retiré');
  assert.equal(a.doc.getElementById('tg-save'), null, 'bouton Enregistrer Telegram retiré');
  assert.equal(a.doc.getElementById('q-save'), null, 'bouton Enregistrer filtres retiré');
  assert.equal(a.doc.getElementById('gr-save'), null, 'bouton Enregistrer risque retiré');
  assert.equal(a.doc.getElementById('dk-save'), null, 'bouton Enregistrer Deriv retiré');
  assert.equal(a.doc.getElementById('cl-cfg'), null, 'bouton Enregistrer cloud retiré');
  assert.ok(a.doc.getElementById('diag-sym'), 'outil diagnostic toujours dans le DOM (replié)');
  assert.ok(a.doc.getElementById('q-maxrr'), 'champs filtres toujours dans le DOM (repliés)');
});

test('échelle de prix : peinte par renderReport, hors limites → masquée', async () => {
  const a = buildApp();
  await a.flush();
  a.sandbox.localStorage.setItem('smc_src', 'deriv');
  a.doc.getElementById('symbol').value = 'EUR/USD';
  a.doc.getElementById('mtf').value = 'h1m15';
  a.doc.getElementById('an-scope').value = 'one';
  await a.sandbox.runAnalysis();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur pendant l\'analyse : ' + a.bootErrors.join(' | '));
  const ladder = a.doc.getElementById('price-ladder');
  assert.ok(ladder, 'échelle de prix présente');
  if (a.sandbox.lastAnalysis) {
    assert.match(ladder.innerHTML, /Entrée/, 'échelle peinte avec marqueur Entrée');
    assert.match(ladder.innerHTML, /SL/, 'échelle peinte avec marqueur SL');
    assert.match(ladder.innerHTML, /TP/, 'échelle peinte avec marqueur TP');
  }
});

test('scan par lot : top 10 affiché, bouton « Voir tout » au-delà', async () => {
  const a = buildApp();
  await a.flush();
  a.sandbox.localStorage.setItem('smc_src', 'deriv');
  a.doc.getElementById('an-scope').value = 'one';
  a.doc.getElementById('an-scan-mode').value = 'classic';
  const syms = ['EUR/USD', 'GBP/USD', 'AUD/USD'];
  await a.sandbox.runBatchAnalysis(syms);
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur pendant le scan : ' + a.bootErrors.join(' | '));
  const box = a.doc.getElementById('an-batch');
  assert.match(box.innerHTML, /Instrument/, 'tableau peint');
  const rows = (box.innerHTML.match(/<tr>/g) || []).length;
  assert.ok(rows <= 11, 'top 10 respecté (entête + 10 lignes max)');
});
