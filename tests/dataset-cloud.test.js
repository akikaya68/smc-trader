'use strict';

/* Jeu figé (bougies) ↔ Supabase : la table frozen_series sauvegarde les
   séries gelées du walk-forward par utilisateur. Push = upsert de toutes les
   séries du stock local ; pull = restauration dans le stock local. Sans
   connexion cloud, les deux opérations échouent avec une raison claire. */

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildApp } = require('./helpers/app.js');

function mockSupabase(rows) {
  return {
    createClient: () => ({
      auth: { getSession: async () => ({ data: { session: { user: { id: 'user-1', email: 'a@b.c' } } } }) },
      from: (table) => ({
        upsert: async (r) => {
          if (table !== 'frozen_series') return { error: null };
          for (const row of r) {
            const i = rows.findIndex((x) => x.user_id === row.user_id && x.key === row.key);
            if (i >= 0) rows[i] = row; else rows.push(row);
          }
          return { error: null };
        },
        select: () => ({
          eq: async (col, val) => ({
            data: rows.filter((r) => r[col] === val).map((r) => ({ key: r.key, candles: r.candles })),
            error: null,
          }),
        }),
      }),
    }),
  };
}

test('cloud dataset : push sauvegarde toutes les séries gelées, pull les restaure', async () => {
  const rows = [];
  const a = buildApp({
    storage: { smc_cloud: JSON.stringify({ url: 'https://btydimykqqslcxtylxow.supabase.co', key: 'anon' }) },
  });
  a.sandbox.supabase = mockSupabase(rows);
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));

  const candles = Array.from({ length: 300 }, (_, i) => ({ time: 1700000000 + i * 3600, open: 1, high: 2, low: 0.5, close: 1.5 }));
  a.sandbox.getCandles = async () => candles;
  const DS = a.sandbox.SMC_DATASET;
  const f = await DS.freeze(['EUR/USD'], 'H1', 300);
  assert.equal(f[0].ok, true, 'série gelée localement');

  const p = await a.sandbox.SMC_CLOUD_DATASET.push();
  assert.equal(p.ok, true, 'push réussi : ' + (p.why || ''));
  assert.equal(p.count, 1, 'une série sauvegardée');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].key, 'EUR/USD|H1');
  assert.equal(rows[0].user_id, 'user-1');
  assert.ok(rows[0].candles.length >= 100, 'bougies portées par la ligne');

  DS.remove('EUR/USD', 'H1');
  assert.equal(DS.has('EUR/USD', 'H1'), false, 'stock local vidé');

  const g = await a.sandbox.SMC_CLOUD_DATASET.pull();
  assert.equal(g.ok, true, 'pull réussi : ' + (g.why || ''));
  assert.equal(g.count, 1, 'une série restaurée');
  assert.equal(DS.has('EUR/USD', 'H1'), true, 'série restaurée dans le stock');
  assert.equal(DS.get('EUR/USD', 'H1').length, f[0].count, 'mêmes bougies après restauration');
});

test('cloud dataset : sans connexion cloud, push et pull échouent avec une raison claire', async () => {
  const a = buildApp();
  await a.flush();
  const p = await a.sandbox.SMC_CLOUD_DATASET.push();
  assert.equal(p.ok, false);
  assert.match(String(p.why), /non connecté/, 'raison explicite (non connecté)');
  const g = await a.sandbox.SMC_CLOUD_DATASET.pull();
  assert.equal(g.ok, false);
  assert.match(String(g.why), /non connecté/, 'raison explicite (non connecté)');
});

test('cloud dataset : pull sans rien dans le cloud → message clair', async () => {
  const a = buildApp({
    storage: { smc_cloud: JSON.stringify({ url: 'https://btydimykqqslcxtylxow.supabase.co', key: 'anon' }) },
  });
  a.sandbox.supabase = mockSupabase([]);
  await a.flush();
  const g = await a.sandbox.SMC_CLOUD_DATASET.pull();
  assert.equal(g.ok, false);
  assert.match(String(g.why), /aucune série dans le cloud/);
});

test('cloud dataset : push(keys) n\u2019envoie que les séries demandées', async () => {
  const rows = [];
  const a = buildApp({ storage: { smc_cloud: JSON.stringify({ url: 'https://x.supabase.co', key: 'anon' }) } });
  a.sandbox.supabase = mockSupabase(rows);
  await a.flush();
  const candles = Array.from({ length: 300 }, (_, i) => ({ time: 1700000000 + i * 3600, open: 1, high: 2, low: 0.5, close: 1.5 }));
  a.sandbox.getCandles = async () => candles;
  const DS = a.sandbox.SMC_DATASET;
  await DS.freeze(['EUR/USD'], 'H1', 300);
  await DS.freeze(['GBP/USD'], 'H1', 300);
  const p = await a.sandbox.SMC_CLOUD_DATASET.push(['EUR/USD|H1']);
  assert.equal(p.ok, true);
  assert.equal(p.count, 1, 'seule la série demandée est envoyée');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].key, 'EUR/USD|H1');
});

test('synchronisation automatique : chaque gel envoie les séries modifiées vers Supabase', async () => {
  const rows = [];
  const a = buildApp({ storage: { smc_cloud: JSON.stringify({ url: 'https://x.supabase.co', key: 'anon' }) }, sandbox: { supabase: mockSupabase(rows) } });
  await a.flush();
  const candles = Array.from({ length: 300 }, (_, i) => ({ time: 1700000000 + i * 3600, open: 1, high: 2, low: 0.5, close: 1.5 }));
  a.sandbox.getCandles = async () => candles;
  a.doc.getElementById('wf-symbol').value = 'EUR/USD';
  a.doc.getElementById('wf-scope').value = 'single';
  a.doc.getElementById('wf-mode').value = 'h4h1';
  a.click('wf-freeze');
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur pendant le gel : ' + a.bootErrors.join(' | '));
  const out = a.doc.getElementById('wf-out').textContent || '';
  assert.match(out, /Supabase/, 'la synchronisation cloud est journalisée');
  const keys = rows.map((r) => r.key).sort();
  assert.deepEqual(keys, ['EUR/USD|H1', 'EUR/USD|H4'], 'les séries gelées (H1 + H4, mode h4h1) sont parties au cloud sans clic');
});

test('restauration automatique : stock local vide + séries dans le cloud → elles reviennent au démarrage', async () => {
  const rows = [{ user_id: 'user-1', key: 'EUR/USD|H1', frozen_at: new Date().toISOString(),
    candles: Array.from({ length: 200 }, (_, i) => ({ time: 1700000000 + i * 3600, open: 1, high: 2, low: 0.5, close: 1.5 })) }];
  const a = buildApp({ storage: { smc_cloud: JSON.stringify({ url: 'https://x.supabase.co', key: 'anon' }) }, sandbox: { supabase: mockSupabase(rows) } });
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur au démarrage : ' + a.bootErrors.join(' | '));
  const DS = a.sandbox.SMC_DATASET;
  assert.equal(DS.has('EUR/USD', 'H1'), true, 'série restaurée automatiquement au démarrage');
  assert.equal(DS.get('EUR/USD', 'H1').length, 200, 'bougies restaurées à l’identique');
});
