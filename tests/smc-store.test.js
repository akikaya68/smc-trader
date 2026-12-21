'use strict';

/* Tests de smc-store.js (Phases 3-4) : sauvegarde JSON, mappage vers les
   tables Supabase, import avec compteurs réels, Realtime journal. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeStore(localStorageData, sbOverrides) {
  const sandbox = {
    localStorage: {
      getItem: (k) => (k in localStorageData ? localStorageData[k] : null),
      setItem: (k, v) => { localStorageData[k] = String(v); },
      removeItem: (k) => { delete localStorageData[k]; },
      key: (i) => Object.keys(localStorageData)[i] ?? null,
      get length() { return Object.keys(localStorageData).length; },
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-store.js'), 'utf8'),
                  sandbox, { filename: 'smc-store.js' });
  return sandbox.SMC_STORE;
}

function fakeSb(over) {
  const calls = [];
  const base = {
    calls,
    from(table) {
      const t = { table, upserts: [], inserts: [] };
      calls.push(t);
      return {
        upsert: async (rows, o) => { t.upserts.push(rows); return (over && over.upsertError) ? { error: { message: over.upsertError } } : { error: null }; },
        insert: async (rows) => { t.inserts.push(rows); return (over && over.insertError) ? { error: { message: over.insertError } } : { error: null }; },
      };
    },
  };
  return base;
}

const USER = '11111111-1111-1111-1111-111111111111';

test('collectBackup : toutes les clés smc_*, aucune clé étrangère', () => {
  const S = makeStore({ smc_trades: '[1]', smc_risk: '{"risk":1}', agnes_x: 'y', other: 'z' });
  const b = S.collectBackup((k) => JSON.parse(k === 'smc_trades' ? '[1]' : '{"risk":1}'));
  assert.equal(b.version, 1);
  assert.ok(b.exported_at);
  assert.deepEqual(Object.keys(b.data).sort(), ['smc_risk', 'smc_trades']);
});

test('tradesRows : mappage vers la table trades (user_id, id texte, data)', () => {
  const S = makeStore({});
  const rows = S.tradesRows([{ id: 42, instrument: 'FX Vol 20' }], USER);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].user_id, USER);
  assert.equal(rows[0].id, '42');
  assert.equal(rows[0].data.instrument, 'FX Vol 20');
  assert.ok(rows[0].updated_at);
});

test('historyRows : instrument depuis sym, timeframe null si absent (rien inventé)', () => {
  const S = makeStore({});
  const rows = S.historyRows([{ sym: 'FX Vol 20', tf: 'M15', ts: 1700000000000, conf: 70 }], USER);
  assert.equal(rows[0].instrument, 'FX Vol 20');
  assert.equal(rows[0].timeframe, 'M15');
  const rows2 = S.historyRows([{ sym: 'X', conf: 60 }], USER);
  assert.equal(rows2[0].timeframe, null);
  assert.equal(rows2[0].summary.conf, 60);
});

test('findingsRows : décision mappée kept→retenir, dismissed→ecarter, new→surveille', () => {
  const S = makeStore({});
  const rows = S.findingsRows([
    { id: 'weak:source:deriv', status: 'kept', severity: 'warn', ts: 1700000000000 },
    { id: 'conf-filter', status: 'dismissed' },
    { id: 'rr-high', status: 'new' },
  ], USER);
  assert.equal(rows[0].dimension, 'source');
  assert.equal(rows[0].decision, 'retenir');
  assert.equal(rows[1].decision, 'ecarter');
  assert.equal(rows[2].decision, 'surveille');
  assert.equal(rows[1].dimension, 'general');
});

test('importAll : compteurs réels, erreurs rapportées honnêtement', async () => {
  const S = makeStore({});
  const sb = fakeSb();
  const out = await S.importAll({
    sb, userId: USER,
    getTrades: () => [{ id: 1 }, { id: 2 }],
    getHistory: () => [{ sym: 'X' }],
    getFindings: () => [],
  });
  assert.equal(out.trades, 2);
  assert.equal(out.history, 1);
  assert.equal(out.findings, 0);
  assert.equal(out.errors.length, 0);
  assert.equal(sb.calls[0].table, 'trades');
  assert.equal(sb.calls[0].upserts[0].length, 2);
  assert.equal(sb.calls[1].table, 'analysis_history');
});

test('importAll : erreur SQL → erreur listée, compteur resté à zéro', async () => {
  const S = makeStore({});
  const sb = fakeSb({ upsertError: 'relation does not exist' });
  const out = await S.importAll({
    sb, userId: USER,
    getTrades: () => [{ id: 1 }],
    getHistory: () => [],
    getFindings: () => [],
  });
  assert.equal(out.trades, 0);
  assert.equal(out.errors.length, 1);
  assert.ok(out.errors[0].includes('trades'));
});

test('importAll : listes vides → aucun appel, aucune erreur', async () => {
  const S = makeStore({});
  const sb = fakeSb();
  const out = await S.importAll({ sb, userId: USER, getTrades: () => [], getHistory: () => [], getFindings: () => [] });
  assert.equal(out.trades, 0);
  assert.equal(out.history, 0);
  assert.equal(out.findings, 0);
  assert.equal(out.errors.length, 0);
  assert.equal(sb.calls.length, 0);
});

test('subscribeTrades : canal créé, unsubscribe sans exception', async () => {
  const S = makeStore({});
  let fired = 0;
  const removed = [];
  const sb = {
    channel(name) {
      assert.equal(name, 'smc-trades-realtime');
      const handlers = [];
      return {
        on(ev, filter, cb) { handlers.push(cb); return this; },
        subscribe() {
          handlers.forEach((h) => h());
          return { ok: true };
        },
      };
    },
    removeChannel(ch) { removed.push(ch); },
  };
  const unsub = S.subscribeTrades(sb, () => { fired++; });
  assert.equal(fired, 1);
  assert.doesNotThrow(() => unsub());
  assert.equal(removed.length, 1);
});
