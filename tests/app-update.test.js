'use strict';

/* Point 3 — Mise à jour automatique de l'app : quand le sw.js publié
   porte une version de cache plus récente que celle embarquée, l'app
   se recharge seule (écran inactif/masqué) ou prévient par toast puis
   se recharge dès que l'utilisateur quitte l'app. */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { buildApp } = require('./helpers/app.js');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const APP_CACHE = index.match(/APP_SW_CACHE='(v\d+)'/)[1];

function makeApp(content) {
  const state = { fail: true, reloads: 0 };
  const a = buildApp({
    sandbox: {
      fetch: async () => {
        if (state.fail) throw new Error('offline au boot');
        return { text: async () => content };
      },
      location: {
        href: 'https://akikaya68.github.io/smc-trader/',
        protocol: 'https:',
        origin: 'https://akikaya68.github.io',
        pathname: '/smc-trader/',
        reload() { state.reloads++; },
      },
    },
  });
  return { a, state };
}

test('même version : aucun rechargement', async () => {
  const { a, state } = makeApp("const CACHE_NAME = 'smc-trader-" + APP_CACHE + "';");
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur de démarrage');
  state.fail = false;
  await a.sandbox.swVersionCheck();
  await a.flush();
  assert.equal(state.reloads, 0, 'pas de rechargement si la version publiée est la même');
  const t = a.doc.getElementById('toast');
  assert.ok(!t || !/Nouvelle version/.test(t.textContent || ''), 'pas de notification de mise à jour pour la même version');
});

test('nouvelle version + écran masqué : rechargement immédiat', async () => {
  const { a, state } = makeApp("const CACHE_NAME = 'smc-trader-v11';");
  await a.flush();
  state.fail = false;
  a.sandbox.document.hidden = true;
  await a.sandbox.swVersionCheck();
  await a.flush();
  assert.equal(state.reloads, 1, 'rechargement immédiat quand l’écran est masqué');
});

test('nouvelle version + écran actif : toast, rechargement à la sortie de l’app', async () => {
  const { a, state } = makeApp("const CACHE_NAME = 'smc-trader-v11';");
  await a.flush();
  state.fail = false;
  a.sandbox.document.hidden = false;
  await a.sandbox.swVersionCheck();
  await a.flush();
  assert.equal(state.reloads, 0, 'pas de rechargement immédiat quand l’utilisateur est actif');
  const t = a.doc.getElementById('toast');
  assert.ok(t && /Nouvelle version/.test(t.textContent || ''), 'toast « Nouvelle version » affiché');
  a.sandbox.document.hidden = true;
  a.sandbox.smcVisReload();
  await a.flush();
  assert.equal(state.reloads, 1, 'rechargement dès que l’utilisateur quitte l’app');
});

test('garde-fou : la même nouvelle version ne reloade qu’une fois par session', async () => {
  const { a, state } = makeApp("const CACHE_NAME = 'smc-trader-v11';");
  await a.flush();
  state.fail = false;
  a.sandbox.document.hidden = true;
  await a.sandbox.swVersionCheck();
  await a.sandbox.swVersionCheck();
  await a.flush();
  assert.equal(state.reloads, 1, 'un seul rechargement pour la même version');
});
