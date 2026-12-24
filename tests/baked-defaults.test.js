'use strict';

/* Réglages gravés dans le projet : rien à compléter manuellement.
   URL du pont Welltrade et Chat ID Telegram préremplis d'office ;
   une valeur enregistrée par l'utilisateur prime toujours. */

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildApp } = require('./helpers/app.js');

async function appWith(storage) {
  const a = buildApp({ storage: storage || {} });
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  return a;
}

test('visiteur neuf : l\'URL du pont et le Chat ID Telegram sont déjà remplis', async () => {
  const a = await appWith();
  assert.equal(a.doc.getElementById('wt-url').value, 'http://127.0.0.1:8787', 'URL du pont gravée dans le projet');
  assert.equal(a.doc.getElementById('tg-chat').value, '5814233227', 'Chat ID Telegram gravé dans le projet');
  assert.equal(a.sandbox.SMC_LOCK ? 'ok' : 'absent', 'ok');
});

test('visiteur neuf : la source active est « Deriv + Welltrade (marchés combinés) »', async () => {
  const a = await appWith();
  assert.equal(a.doc.getElementById('src').value, 'mix', 'mix par défaut dans Réglages');
});

test('une valeur enregistrée par l\'utilisateur prime sur les valeurs gravées', async () => {
  const a = await appWith({
    smc_wt_url: 'http://127.0.0.1:9999',
    smc_telegram: JSON.stringify({ token: 'tok', chatId: '111' }),
  });
  assert.equal(a.doc.getElementById('wt-url').value, 'http://127.0.0.1:9999', 'URL stockée respectée');
  assert.equal(a.doc.getElementById('tg-chat').value, '111', 'Chat ID stocké respecté');
  assert.equal(a.doc.getElementById('tg-token').value, 'tok', 'token stocké respecté');
});

test('un Chat ID volontairement effacé reste effacé (pas de réapparition magique)', async () => {
  const a = await appWith({ smc_telegram: JSON.stringify({ token: 'tok', chatId: '' }) });
  assert.equal(a.doc.getElementById('tg-chat').value, '', 'effacement explicite respecté');
});
