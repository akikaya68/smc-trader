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

test('URL du pont collée avec /api/health : le suffixe est corrigé automatiquement', async () => {
  const a = await appWith({ smc_wt_url: 'https://start-govpsfx.tail978be9.ts.net/api/health' });
  assert.equal(a.doc.getElementById('wt-url').value, 'https://start-govpsfx.tail978be9.ts.net',
    'l\'app ajoute elle-même /api/health : le suffixe collé est retiré');
});

test('sans réglage utilisateur : l\'URL détectée automatiquement (Tailscale) est utilisée', async () => {
  const a = await appWith({ smc_wt_url_auto: 'https://start-govpsfx.tail978be9.ts.net' });
  assert.equal(a.doc.getElementById('wt-url').value, 'https://start-govpsfx.tail978be9.ts.net',
    'l\'URL auto-détectée au premier lancement est réutilisée seule');
});

test('boutons Pont PC / Pont Téléphone : le choix est enregistré et persiste', async () => {
  const a = await appWith();
  a.sandbox.fetch = async () => ({ json: async () => ({ ok: true }) });
  a.click('wt-phone');
  await a.flush();
  assert.equal(a.sandbox.localStorage.getItem('smc_wt_url'), 'https://start-govpsfx.tail978be9.ts.net',
    'choix « Téléphone » enregistré');
  assert.equal(a.doc.getElementById('wt-url').value, 'https://start-govpsfx.tail978be9.ts.net',
    'champ URL mis à jour par le choix');
  a.click('wt-pc');
  await a.flush();
  assert.equal(a.sandbox.localStorage.getItem('smc_wt_url'), 'http://127.0.0.1:8787',
    'choix « PC » enregistré à son tour');
});

test('les deux boutons du pont existent dans Réglages', async () => {
  const a = await appWith();
  assert.ok(a.doc.getElementById('wt-pc'), 'bouton Pont PC (VPS) présent');
  assert.ok(a.doc.getElementById('wt-phone'), 'bouton Pont Téléphone (Tailscale) présent');
});

test('basculement automatique : pont PC mort → bascule sur Tailscale et mémorise', async () => {
  const a = await appWith({ smc_wt_url: 'http://127.0.0.1:8787' });
  const hits = [];
  a.sandbox.fetch = async (url) => {
    hits.push(String(url));
    if (String(url).startsWith('http://127.0.0.1:8787')) throw new Error('pont PC down');
    return { json: async () => ({ ok: true }) };
  };
  await a.sandbox.sysStatusCheck();
  assert.equal(a.sandbox.localStorage.getItem('smc_wt_url_auto'), 'https://start-govpsfx.tail978be9.ts.net',
    'l\'URL de secours Tailscale est mémorisée comme active');
  assert.equal(a.doc.getElementById('wt-url').value, 'https://start-govpsfx.tail978be9.ts.net',
    'le champ affiche le pont actif');
});

test('retour au pont préféré : le pont PC revenu vivant redevient actif', async () => {
  const a = await appWith({
    smc_wt_url: 'http://127.0.0.1:8787',
    smc_wt_url_auto: 'https://start-govpsfx.tail978be9.ts.net',
  });
  a.sandbox.fetch = async () => ({ json: async () => ({ ok: true }) });
  await a.sandbox.sysStatusCheck();
  assert.equal(a.sandbox.localStorage.getItem('smc_wt_url_auto'), 'http://127.0.0.1:8787',
    'l\'URL préférée (PC) est retestée en premier et redevient active');
});

test('tous les ponts morts : bandeau injoignable, pas de bascule erronée', async () => {
  const a = await appWith({ smc_wt_url: 'http://127.0.0.1:8787' });
  a.sandbox.fetch = async () => { throw new Error('down'); };
  await a.sandbox.sysStatusCheck();
  assert.notEqual(a.sandbox.localStorage.getItem('smc_wt_url_auto'), 'http://127.0.0.1:8787',
    'aucun pont déclaré actif');
});

test('export/import : la configuration complète (clés incluses) voyage par fichier local', async () => {
  const a1 = await appWith({
    smc_wt_url: 'http://127.0.0.1:8787',
    smc_telegram: JSON.stringify({ token: 'tok-secret', chatId: '5814233227' }),
    smc_td_key: 'cle-td',
    smc_risk: JSON.stringify({ risk: 1.5, dailyMaxPct: 2 }),
  });
  const dump = a1.sandbox.SMC_CONFIG.collect();
  assert.equal(dump.smc_wt_url, 'http://127.0.0.1:8787', 'URL du pont collectée');
  assert.match(dump.smc_telegram, /tok-secret/, 'token Telegram collecté (fichier local uniquement)');
  assert.equal(dump.smc_td_key, 'cle-td', 'clé Twelve Data collectée');
  assert.ok(dump.smc_lock_hash, 'haché du verrou collecté (même code sur l\'autre appareil)');

  const a2 = await appWith({});
  const n = a2.sandbox.SMC_CONFIG.apply(dump);
  assert.ok(n >= 4, 'tous les réglages du fichier appliqués : ' + n);
  assert.equal(a2.sandbox.localStorage.getItem('smc_td_key'), 'cle-td', 'clé importée');
  assert.match(a2.sandbox.localStorage.getItem('smc_telegram'), /5814233227/, 'Telegram importé');
});

test('import : un fichier invalide est rejeté sans toucher au stockage', async () => {
  const a = await appWith({ smc_wt_url: 'http://avant' });
  const n = a.sandbox.SMC_CONFIG.apply('pas un objet');
  assert.equal(n, 0, 'rien appliqué');
  assert.equal(a.sandbox.localStorage.getItem('smc_wt_url'), 'http://avant', 'stockage intact');
});
