'use strict';

/* Archivage direct des bougies du screener/cascade (SMC_DATASET.store) :
   fusion sans perte dans le jeu figé, index à jour, repli localStorage. */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const wait = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); };

/* Mêmes stubs que dataset-idb.test.js (IndexedDB + localStorage en mémoire). */
function fakeIdb() {
  const data = new Map();
  const clone = (v) => JSON.parse(JSON.stringify(v));
  return {
    _data: data,
    open() {
      const req = {};
      setImmediate(() => {
        req.result = {
          objectStoreNames: { contains: () => true },
          transaction(_store, _mode) {
            const ops = [];
            const tx = {
              oncomplete: null, onerror: null, onabort: null,
              objectStore() {
                return {
                  put(v, k) { ops.push(() => data.set(k, clone(v))); },
                  delete(k) { ops.push(() => data.delete(k)); },
                  getAll() { const rq = {}; ops.push(() => { rq.result = [...data.values()]; }); return rq; },
                  getAllKeys() { const rq = {}; ops.push(() => { rq.result = [...data.keys()]; }); return rq; },
                };
              },
            };
            setImmediate(() => { ops.forEach((f) => f()); if (tx.oncomplete) tx.oncomplete(); });
            return tx;
          },
        };
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    },
  };
}

function localStorageStub(seed) {
  const m = new Map(Object.entries(seed || {}));
  return {
    getItem(k) { return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { m.set(k, String(v)); },
    removeItem(k) { m.delete(k); },
    _map: m,
  };
}

const candles = (n, t0) => Array.from({ length: n }, (_, i) => ({
  time: (t0 || 1800000000) - (n - 1 - i) * 900, open: 1, high: 2, low: 0.5, close: 1.5,
}));

function loadDataset(sandbox) {
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'smc-dataset.js'), 'utf8'), ctx, { filename: 'smc-dataset.js' });
  return sandbox.SMC_DATASET;
}

test('store : premier archivage OK, index et load cohérents', async () => {
  const DS = loadDataset({
    console: { info() {} }, localStorage: localStorageStub(), indexedDB: fakeIdb(), setTimeout, setImmediate, clearTimeout,
  });
  await wait();
  const r = DS.store('EUR/USD', 'M15', candles(100));
  await wait();
  assert.deepEqual(JSON.parse(JSON.stringify(r)), JSON.parse(JSON.stringify({ ok: true, count: 99, added: 99, resumed: false })), 'dernière bougie exclue (convention bougie ouverte)');
  assert.equal(DS.has('EUR/USD', 'M15'), true);
  assert.equal(DS.load('EUR/USD', 'M15').length, 99);
  const st = DS.stats().find((s) => s.key === 'EUR/USD|M15');
  assert.ok(st, 'série présente dans les stats');
});

test('store : chevauchement → fusion dédoublonnée, added = nouveaux seulement', async () => {
  const DS = loadDataset({
    console: { info() {} }, localStorage: localStorageStub(), indexedDB: fakeIdb(), setTimeout, setImmediate, clearTimeout,
  });
  await wait();
  const first = DS.store('EUR/USD', 'H1', candles(200));
  await wait();
  assert.equal(first.ok, true);
  /* Deuxième passage : les 200 bougies d'avant + 100 nouvelles (continuation propre). */
  const prev = candles(200);
  const next = Array.from({ length: 100 }, (_, i) => ({
    time: prev[199].time + (i + 1) * 900, open: 1, high: 2, low: 0.5, close: 1.5,
  }));
  const r2 = DS.store('EUR/USD', 'H1', prev.concat(next));
  await wait();
  assert.equal(r2.ok, true);
  assert.equal(r2.resumed, true, 'fusion avec l\u2019existant');
  assert.equal(r2.added, 100, 'seuls les nouveaux horodatages comptent (t0 + 99 suivants) : ' + JSON.stringify(r2));
  assert.equal(r2.count, 299, 'aucune bougie perdue ni dupliquée');
  const merged = DS.load('EUR/USD', 'H1');
  assert.equal(merged.length, 299);
  assert.ok(merged.every((b, i) => i === 0 || b.time > merged[i - 1].time), 'tri chronologique strict');
});

test('store : série < 2 bougies ou invalide → refus honnête, rien stocké', async () => {
  const DS = loadDataset({
    console: { info() {} }, localStorage: localStorageStub(), indexedDB: fakeIdb(), setTimeout, setImmediate, clearTimeout,
  });
  await wait();
  assert.equal(DS.store('EUR/USD', 'M15', []).ok, false);
  assert.equal(DS.store('EUR/USD', 'M15', [{ time: 1, close: NaN }]).ok, false);
  assert.equal(DS.store('EUR/USD', 'M15', null).ok, false);
  assert.equal(DS.store('EUR/USD', 'M15', candles(1)).ok, false, 'une seule bougie refusée');
  assert.equal(DS.has('EUR/USD', 'M15'), false, 'rien archivé');
  assert.deepEqual(JSON.parse(JSON.stringify(DS.stats())), []);
});

test('store : sans IndexedDB, repli localStorage (comportement du jeu figé)', async () => {
  const ls = localStorageStub();
  const DS = loadDataset({
    console: { info() {} }, localStorage: ls, indexedDB: undefined, setTimeout, setImmediate, clearTimeout,
  });
  await wait();
  const r = DS.store('USD/JPY', 'M5', candles(50));
  await wait();
  assert.equal(r.ok, true, 'archivage réussi sans IndexedDB : ' + JSON.stringify(r));
  assert.equal(DS.load('USD/JPY', 'M5').length, 49, 'dernière bougie exclue');
  assert.ok([...ls._map.keys()].some((k) => k.startsWith('smc_ds_')), 'bougies persistées quelque part');
});
