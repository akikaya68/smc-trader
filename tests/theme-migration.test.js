'use strict';

/* Migration unique vers la charte Obsidian (thème sombre par défaut),
   même pour les navigateurs où « clair » était déjà mémorisé. */

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildApp } = require('./helpers/app.js');

test('migration : un utilisateur qui avait mémorisé « clair » bascule en sombre une seule fois', async () => {
  const a = buildApp({ storage: { smc_dark: '0' } });
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  assert.equal(a.sandbox.localStorage.getItem('smc_theme_migrated'), '1', 'migration marquée comme faite');
  assert.equal(a.sandbox.localStorage.getItem('smc_dark'), '1', 'thème sombre appliqué par la migration');
});

test('migration : exécutée une seule fois — le choix manuel est respecté ensuite', async () => {
  const a = buildApp({ storage: { smc_dark: '0', smc_theme_migrated: '1' } });
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur');
  assert.equal(a.sandbox.localStorage.getItem('smc_dark'), '0', 'après migration, le choix « clair » mémorisé est respecté');
});

test('migration : un nouveau visiteur démarre en sombre', async () => {
  const a = buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur');
  assert.equal(a.sandbox.localStorage.getItem('smc_dark'), '1', 'sombre par défaut');
  assert.equal(a.sandbox.localStorage.getItem('smc_theme_migrated'), '1', 'migration marquée');
});
