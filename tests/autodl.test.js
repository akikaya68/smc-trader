'use strict';

/* Téléchargement automatique des bougies (smc-autodl.js) :
   zéro clic — les séries suivies sont complétées (fusion incrémentale)
   puis poussées vers Supabase, sans intervention de l'utilisateur. */

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildApp } = require('./helpers/app.js');

const NOW = 1800000000 * 1000;

test('AUTODL : plan — série manquante, périmée (seulement le manque) ou à jour', async () => {
  const a = buildApp({});
  await a.flush();
  const A = a.sandbox.SMC_AUTODL;
  assert.ok(A, 'SMC_AUTODL chargé');

  assert.equal(A.plan('EUR/USD', 'M15', NOW).why, 'missing', 'série absente : téléchargement complet');
  assert.equal(A.plan('EUR/USD', 'M15', NOW).count, 2000);

  const t = NOW / 1000 - 4 * 3600; /* dernière bougie il y a 4 h */
  a.sandbox.SMC_DATASET.importFromText(JSON.stringify({
    version: 1, index: {},
    data: { 'EUR/USD|H1': Array.from({ length: 300 }, (_, i) => ({ time: t - (299 - i) * 3600, open: 1, high: 2, low: 0.5, close: 1.5 })) },
  }));
  const p = A.plan('EUR/USD', 'H1', NOW);
  assert.equal(p.why, 'stale', '1 h de retard sur H1 : périmée');
  assert.ok(p.count >= 150 && p.count <= 200, 'seulement le manque + marge : ' + p.count);

  const q = A.plan('EUR/USD', 'H1', t * 1000);
  assert.equal(q.why, 'fresh', 'à jour : aucune requête');
  assert.equal(q.count, 0);
});

test('AUTODL : tick — télécharge les séries manquantes et pousse vers Supabase sans clic', async () => {
  const a = buildApp({});
  await a.flush();
  a.sandbox.SMC_AUTODL.setCfg({ symbols: ['EUR/USD'] });
  const pushed = [];
  a.sandbox.SMC_CLOUD_DATASET = { push: async (keys) => { pushed.push(keys); return { ok: true, count: keys.length }; } };
  const r = await a.sandbox.SMC_AUTODL.tick({ force: true });
  assert.ok(r, 'un passage a eu lieu');
  assert.ok(r.updated >= 1, 'séries téléchargées : ' + JSON.stringify(r.lines));
  assert.ok(a.sandbox.SMC_DATASET.has('EUR/USD', 'D1'), 'série D1 créée automatiquement');
  assert.ok(a.sandbox.SMC_DATASET.has('EUR/USD', 'M5'), 'série M5 créée automatiquement');
  assert.ok(pushed.length >= 1, 'push cloud effectué');
  assert.ok(pushed[0].includes('EUR/USD|D1'), 'les clés modifiées partent vers Supabase : ' + JSON.stringify(pushed[0]));
  assert.match(r.cloud, /Supabase/);
});

test('AUTODL : tick — deuxième passage ne re-télécharge rien de frais', async () => {
  const a = buildApp({});
  await a.flush();
  a.sandbox.SMC_AUTODL.setCfg({ symbols: ['EUR/USD'] });
  await a.sandbox.SMC_AUTODL.tick({ force: true });
  const r2 = await a.sandbox.SMC_AUTODL.tick({ force: true });
  if (r2) assert.equal(r2.updated, 0, 'séries à jour : rien à faire');
});

test('AUTODL : désactivé — aucun téléchargement ; réglages persistés', async () => {
  const a = buildApp({});
  await a.flush();
  a.sandbox.SMC_AUTODL.setCfg({ enabled: false, intervalMin: 15 });
  assert.equal(await a.sandbox.SMC_AUTODL.tick(), null, 'désactivé : aucun passage');
  const b = buildApp({ storage: { smc_autodl: JSON.stringify({ enabled: false, intervalMin: 15 }) } });
  await b.flush();
  assert.equal(b.sandbox.SMC_AUTODL.cfg().intervalMin, 15, 'réglage persisté');
  assert.equal(b.sandbox.SMC_AUTODL.cfg().enabled, false, 'état persisté');
});

test('AUTODL : watched — jeu figé existant + instrument actif', async () => {
  const a = buildApp({});
  await a.flush();
  a.sandbox.SMC_DATASET.importFromText(JSON.stringify({
    version: 1, index: {},
    data: { 'XAU/USD|H1': Array.from({ length: 300 }, (_, i) => ({ time: 1800000000 - (299 - i) * 3600, open: 1, high: 2, low: 0.5, close: 1.5 })) },
  }));
  const list = a.sandbox.SMC_AUTODL.watched();
  assert.ok(list.includes('XAU/USD'), 'série existante suivie');
  assert.ok(list.length >= 1, 'liste non vide : ' + JSON.stringify(list));
});

test('AUTODL : période libre — le nombre de bougies s\u2019adapte par TF', async () => {
  const a = buildApp({});
  await a.flush();
  a.sandbox.SMC_AUTODL.setCfg({ symbols: ['EUR/USD'], period: '90 jours' });
  const A = a.sandbox.SMC_AUTODL;
  assert.equal(A.plan('EUR/USD', 'D1', NOW).count, 200, '90 D1 → plancher 200');
  assert.equal(A.plan('EUR/USD', 'H1', NOW).count, 2160, '90 jours = 2 160 H1');
  assert.equal(A.plan('EUR/USD', 'M15', NOW).count, 5000, '90 jours = 8 640 M15 → plafond 5 000');
  a.sandbox.SMC_AUTODL.setCfg({ period: '2 ans' });
  assert.equal(A.plan('EUR/USD', 'D1', NOW).count, 730, '2 ans = 730 D1');
  assert.equal(A.plan('EUR/USD', 'M5', NOW).count, 5000, '2 ans = 210 240 M5 → plafond 5 000');
  a.sandbox.SMC_AUTODL.setCfg({ period: '' });
  assert.equal(A.plan('EUR/USD', 'D1', NOW).count, 2000, 'vide : valeur par défaut');
});
