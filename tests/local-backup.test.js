'use strict';

/* Point 5 — Sauvegarde anti-purge locale : toutes les clés smc_* sont
   copiées vers IndexedDB (base dédiée) ; si le localStorage est purgé,
   les clés absentes sont restaurées à l'identique — sans écraser
   l'existant et sans aucune connexion cloud. */

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildApp } = require('./helpers/app.js');

function fakeIdb() {
  const data = {};
  function makeDb() {
    return {
      objectStoreNames: { contains: () => true },
      transaction(store, mode) {
        const ops = [];
        const tx = {};
        let cb = null;
        tx.objectStore = () => ({
          put(v, k) { ops.push(() => { data[k] = v; }); return {}; },
          get(k) { const rq = { result: undefined }; ops.push(() => { rq.result = data[k]; }); return rq; },
        });
        Object.defineProperty(tx, 'oncomplete', { set(fn) { cb = fn; }, get() { return cb; } });
        tx.onerror = null; tx.onabort = null;
        setImmediate(() => { ops.forEach((f) => f()); if (cb) cb(); });
        return tx;
      },
    };
  }
  return {
    data,
    open(name, ver) {
      const r = { result: makeDb(), error: null };
      setImmediate(() => { if (r.onupgradeneeded) r.onupgradeneeded(); if (r.onsuccess) r.onsuccess(); });
      return r;
    },
  };
}

function makeStorage(prefill) {
  const m = new Map(Object.entries(prefill || {}));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    clear: () => { m.clear(); },
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
  };
}

function boot(storage) {
  const idb = fakeIdb();
  const a = buildApp({
    storage,
    sandbox: { indexedDB: idb, localStorage: makeStorage(storage) },
  });
  return { a, idb };
}

test('sauvegarde : les clés smc_* vont dans IndexedDB, restore les rend après purge', async () => {
  const { a, idb } = boot({
    smc_trades: JSON.stringify([{ id: 't1', sym: 'EUR/USD' }]),
    smc_risk: JSON.stringify({ risk: 1, dailyMaxPct: 2 }),
  });
  await a.flush();
  const n = await a.sandbox.SMC_BACKUP.save();
  await a.flush();
  assert.ok(n >= 2, 'sauvegarde écrite (' + n + ' clés)');
  assert.ok(idb.data.last, 'enregistrement "last" présent dans IndexedDB');

  a.sandbox.localStorage.clear();
  const r = await a.sandbox.SMC_BACKUP.restore();
  await a.flush();
  assert.ok(r >= 2, 'clés restaurées (' + r + ')');
  assert.equal(a.sandbox.localStorage.getItem('smc_risk'), JSON.stringify({ risk: 1, dailyMaxPct: 2 }),
    'réglage restauré à l\'identique');
  assert.match(a.sandbox.localStorage.getItem('smc_trades') || '', /t1/, 'journal restauré');
});

test('restore n\'écrase jamais l\'existant', async () => {
  const { a } = boot({ smc_risk: '{"risk":1}' });
  await a.flush();
  await a.sandbox.SMC_BACKUP.save();
  await a.flush();
  a.sandbox.localStorage.setItem('smc_risk', '{"risk":5}');
  const r = await a.sandbox.SMC_BACKUP.restore();
  await a.flush();
  assert.equal(a.sandbox.localStorage.getItem('smc_risk'), '{"risk":5}',
    'la valeur actuelle (plus récente) n\'est pas écrasée');
  assert.equal(r, 0, 'aucune clé restaurée : tout existe déjà');
});

test('exclusion : smc_set_sync_at n\'est ni sauvegardé ni restauré', async () => {
  const { a, idb } = boot({ smc_risk: '{"risk":1}', smc_set_sync_at: '1700000000' });
  await a.flush();
  await a.sandbox.SMC_BACKUP.save();
  await a.flush();
  const snap = idb.data.last || {};
  assert.ok(!('smc_set_sync_at' in snap), 'marqueur de sync exclu de la sauvegarde');
});

test('changement de réglage : la sauvegarde est programmée (60 s) sans clic', async () => {
  const { a, idb } = boot({ smc_risk: '{"risk":1}' });
  await a.flush();
  a.sandbox.store('smc_risk', '{"risk":3}');
  await a.flush();
  assert.ok(idb.data.last && idb.data.last.smc_risk === '{"risk":3}',
    'le snapshot IndexedDB contient la nouvelle valeur');
});
