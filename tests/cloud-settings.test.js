'use strict';

/* Point 2 — Cloud automatique : le journal ET les réglages sont poussés
   vers Supabase à chaque changement et restaurés au démarrage, sans clic.
   Les réglages par appareil (URL du pont, pont actif, config cloud elle-même)
   ne voyagent pas : chaque appareil garde son pont. */

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildApp } = require('./helpers/app.js');

const CLOUD_CFG = JSON.stringify({ url: 'https://x.supabase.co', key: 'anon-key' });

function makeSb(opts) {
  const o = opts || {};
  const state = { pushes: [], rows: o.rows || [], trades: o.trades || [] };
  const ok = { error: null };
  const sb = {
    state,
    auth: { getSession: async () => ({ data: { session: { user: { id: 'u1', email: 'a@b.c' } } } }) },
    from(table) {
      return {
        upsert: async (rows) => { state.pushes.push({ table, rows }); return ok; },
        select: async () => ({
          data: table === 'device_settings' ? state.rows : (table === 'trades' ? state.trades : []),
          error: null,
        }),
        insert: async () => ok,
      };
    },
    channel() { return { on() { return this; }, subscribe() { return {}; } }; },
    removeChannel() {},
  };
  return sb;
}

function bootWith(storage, sb) {
  return buildApp({ storage, sandbox: { supabase: { createClient: () => sb } } });
}

test('restauration au démarrage : les réglages du cloud sont appliqués sans clic', async () => {
  const sb = makeSb({ rows: [{ key: 'smc_risk', value: '{"risk":1.5,"dailyMaxPct":2}' }] });
  const a = bootWith({ smc_cloud: CLOUD_CFG }, sb);
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur de démarrage : ' + a.bootErrors.join(' | '));
  assert.equal(a.sandbox.localStorage.getItem('smc_risk'), '{"risk":1.5,"dailyMaxPct":2}',
    'réglage restauré depuis le cloud au démarrage');
});

test('restauration au démarrage : le journal (trades) du cloud est rapatrié', async () => {
  const trade = { id: 't1', sym: 'EUR/USD', signal: 'BUY', openedAt: 1700000000 };
  const sb = makeSb({ trades: [{ id: 't1', data: trade }] });
  const a = bootWith({ smc_cloud: CLOUD_CFG }, sb);
  await a.flush();
  const stored = JSON.parse(a.sandbox.localStorage.getItem('smc_trades') || '[]');
  assert.ok(stored.some((t) => String(t.id) === 't1'), 'trade du cloud présent dans le journal local');
});

test('push automatique : changer un réglage le pousse vers device_settings', async () => {
  const sb = makeSb();
  const a = bootWith({ smc_cloud: CLOUD_CFG }, sb);
  await a.flush();
  a.sandbox.store('smc_risk', '{"risk":2,"dailyMaxPct":3}');
  await a.flush();
  const sets = sb.state.pushes.filter((p) => p.table === 'device_settings');
  assert.ok(sets.length > 0, 'device_settings a reçu un upsert');
  const risk = sets.flatMap((p) => p.rows).filter((r) => r.key === 'smc_risk');
  assert.ok(risk.length > 0 && risk[0].value === '{"risk":2,"dailyMaxPct":3}',
    'la nouvelle valeur de smc_risk a été poussée');
});

test('exclusions : l\'URL du pont et le pont actif ne voyagent jamais', async () => {
  const sb = makeSb();
  const a = bootWith({ smc_cloud: CLOUD_CFG }, sb);
  await a.flush();
  a.sandbox.localStorage.setItem('smc_wt_url', 'http://127.0.0.1:8787');
  a.sandbox.localStorage.setItem('smc_wt_url_auto', 'https://start-govpsfx.tail978be9.ts.net');
  await a.flush();
  const keys = sb.state.pushes.filter((p) => p.table === 'device_settings')
    .flatMap((p) => p.rows).map((r) => r.key);
  assert.ok(!keys.includes('smc_wt_url'), 'smc_wt_url exclu (réglage par appareil)');
  assert.ok(!keys.includes('smc_wt_url_auto'), 'smc_wt_url_auto exclu (réglage par appareil)');
  assert.ok(!keys.includes('smc_cloud'), 'smc_cloud exclu (boucle)');
});

test('journal : changer un trade le pousse vers la table trades', async () => {
  const sb = makeSb();
  const a = bootWith({ smc_cloud: CLOUD_CFG }, sb);
  await a.flush();
  const t = [{ id: 'n1', sym: 'XAU/USD', signal: 'SELL', openedAt: 1700000001 }];
  a.sandbox.localStorage.setItem('smc_trades', JSON.stringify(t));
  a.sandbox.cloudTradesSoon();
  await a.flush();
  const tr = sb.state.pushes.filter((p) => p.table === 'trades');
  assert.ok(tr.length > 0 && tr.some((p) => p.rows.some((r) => String(r.id) === 'n1')),
    'le trade a été poussé automatiquement');
});
