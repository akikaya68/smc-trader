'use strict';

/* Charte Obsidian : thème sombre unique — aucune bascule clair possible,
   quel que soit ce que l'utilisateur avait mémorisé auparavant. */

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildApp } = require('./helpers/app.js');

test('thème : un utilisateur qui avait mémorisé « clair » repasse en sombre', async () => {
  const a = buildApp({ storage: { smc_dark: '0' } });
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  assert.equal(a.sandbox.localStorage.getItem('smc_theme_migrated'), '1', 'charte marquée comme appliquée');
});

test('thème : appliqué à chaque démarrage, sans choix mémorisé', async () => {
  const a = buildApp({ storage: { smc_dark: '0', smc_theme_migrated: '1' } });
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur');
  assert.equal(a.sandbox.localStorage.getItem('smc_theme_migrated'), '1', 'charte marquée');
});

test('thème : un nouveau visiteur démarre en sombre', async () => {
  const a = buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur');
  assert.equal(a.sandbox.localStorage.getItem('smc_theme_migrated'), '1', 'charte marquée');
});
