'use strict';

/* Test du verrou des Réglages : code stocké chiffré (SHA-256, jamais en clair),
   déverrouillage de session, et auto-sauvegarde locale des champs (sans bouton). */

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildApp } = require('./helpers/app.js');

async function app() {
  const a = buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  return a;
}

test('SHA-256 : vecteur de test officiel (abc)', async () => {
  const a = await app();
  assert.equal(a.sandbox.SMC_LOCK.hash('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    'implémentation SHA-256 conforme au vecteur NIST');
});

test('le code par défaut 2580 est stocké chiffré (haché), jamais en clair', async () => {
  const a = await app();
  const stored = a.sandbox.localStorage.getItem('smc_lock_hash');
  assert.ok(stored, 'un haché est stocké');
  assert.equal(stored, a.sandbox.SMC_LOCK.hash('smc-lock:2580'), 'le haché correspond au code 2580 salé');
  assert.notEqual(stored, '2580', 'le code n\'est JAMAIS stocké en clair');
  assert.ok(!JSON.stringify(a.sandbox.localStorage).includes('"2580"'), 'aucune trace en clair du code dans le stockage');
});

test('verify : 2580 accepté, un mauvais code refusé', async () => {
  const a = await app();
  assert.equal(a.sandbox.SMC_LOCK.verify('2580'), true, 'code correct accepté');
  assert.equal(a.sandbox.SMC_LOCK.verify('0000'), false, 'mauvais code refusé');
  assert.equal(a.sandbox.SMC_LOCK.verify(''), false, 'code vide refusé');
});

test('déverrouillage : mauvais code → verrouillé, bon code → déverrouillé, re-verrouillage possible', async () => {
  const a = await app();
  const L = a.sandbox.SMC_LOCK;
  assert.equal(L.isUnlocked(), false, 'session neuve : verrouillé');
  a.doc.getElementById('lock-code').value = '1111';
  L.unlock();
  assert.equal(L.isUnlocked(), false, 'mauvais code : reste verrouillé');
  a.doc.getElementById('lock-code').value = '2580';
  L.unlock();
  assert.equal(L.isUnlocked(), true, 'bon code : déverrouillé');
  L.lock();
  assert.equal(L.isUnlocked(), false, 're-verrouillage immédiat possible');
});

test('auto-sauvegarde : chaque champ persiste dès la saisie, sans bouton', async () => {
  const a = await app();
  const fire = (id, type) => { (a.doc.getElementById(id)._listeners[type] || []).forEach((f) => f()); };
  a.doc.getElementById('wt-url').value = 'http://127.0.0.1:9999';
  fire('wt-url', 'change');
  assert.equal(a.sandbox.localStorage.getItem('smc_wt_url'), 'http://127.0.0.1:9999', 'URL du pont auto-sauvegardée');

  a.doc.getElementById('q-maxrr').value = '4';
  fire('q-maxrr', 'change');
  const q = JSON.parse(a.sandbox.localStorage.getItem('smc_quality'));
  assert.equal(q.maxRR, 4, 'filtres qualité auto-sauvegardés');

  a.doc.getElementById('gr-risk').value = '1.5';
  fire('gr-risk', 'change');
  const r = JSON.parse(a.sandbox.localStorage.getItem('smc_risk'));
  assert.equal(r.risk, 1.5, 'gestion du risque auto-sauvegardée');

  a.doc.getElementById('dk-token').value = 'tok';
  fire('dk-token', 'change');
  const dk = JSON.parse(a.sandbox.localStorage.getItem('smc_deriv_api'));
  assert.equal(dk.token, 'tok', 'token Deriv auto-sauvegardé');

  a.doc.getElementById('tg-token').value = '12:AB';
  fire('tg-token', 'change');
  const tg = JSON.parse(a.sandbox.localStorage.getItem('smc_telegram'));
  assert.equal(tg.token, '12:AB', 'Telegram auto-sauvegardé');
});

test('les réglages se restaurent tout seuls au démarrage (rien à re-compléter)', async () => {
  const a = buildApp({
    storage: {
      smc_wt_url: 'http://127.0.0.1:8787',
      smc_quality: JSON.stringify({ maxRR: 3.5, minStop: 0.2, maxStop: 4 }),
    },
  });
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  assert.equal(a.doc.getElementById('wt-url').value, 'http://127.0.0.1:8787', 'URL du pont restaurée au boot');
  assert.equal(a.doc.getElementById('q-maxrr').value, 3.5, 'filtre R/R max restauré au boot');
});
