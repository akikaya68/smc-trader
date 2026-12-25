'use strict';

/* Correction du bug « stockage local saturé » : les bougies quittent le
   localStorage (~5 Mo, saturé dès ~30 séries) pour IndexedDB (quota large),
   avec migration automatique — aucune bougie perdue (fusion par horodatage). */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const wait = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); };

/* IndexedDB factice (en mémoire) : juste ce que smc-dataset.js utilise. */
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

test('IDB : les bougies migrées quittent le localStorage saturé sans perte', async () => {
  const legacy = candles(300);
  const ls = localStorageStub();
  ls.setItem('smc_ds_index', JSON.stringify({
    'EUR/USD|M15': { frozenAt: 1, count: 300, first: legacy[0].time, last: legacy[299].time },
  }));
  ls.setItem('smc_ds_EUR_USD_M15', JSON.stringify(legacy));
  const idb = fakeIdb();
  const DS = loadDataset({ console: { info() {} }, localStorage: ls, indexedDB: idb, setTimeout, setImmediate, clearTimeout });
  await wait();
  assert.equal(DS.stats().length, 1, 'série conservée dans l\u2019index');
  assert.equal(DS.load('EUR/USD', 'M15').length, 300, 'bougies intactes');
  assert.equal(idb._data.size, 1, 'bougies migrées vers IndexedDB');
  assert.equal([...ls._map.keys()].filter((k) => k.startsWith('smc_ds_') && k !== 'smc_ds_index').length, 0,
    'localStorage libéré (plus aucune bougie dedans) : ' + [...ls._map.keys()].join(','));
});

test('IDB : freeze persiste dans IndexedDB — plus de « stockage local saturé »', async () => {
  const ls = localStorageStub();
  const idb = fakeIdb();
  const DS = loadDataset({
    console: { info() {} }, localStorage: ls, indexedDB: idb, setTimeout, setImmediate, clearTimeout,
    getCandles: async () => candles(2000),
  });
  await wait();
  const res = await DS.freeze(['EUR/USD'], 'M15', 2000);
  assert.equal(res[0].ok, true, 'gel réussi : ' + JSON.stringify(res[0]));
  assert.equal(res[0].count, 1999, 'bougie ouverte exclue');
  assert.ok(idb._data.size >= 1, 'bougies dans IndexedDB');
  await wait();
  assert.equal(DS.load('EUR/USD', 'M15').length, 1999);
  const res2 = await DS.freeze(['EUR/USD'], 'M15', 2000);
  assert.equal(res2[0].resumed, true, 'reprise incrémentale');
  assert.equal(res2[0].added, 0, 'rien de neuf à télécharger');
});

test('IDB : fusion sans perte si localStorage ET IndexedDB ont des données', async () => {
  const old = candles(300, 1800000000 - 400 * 900);
  const ls = localStorageStub();
  ls.setItem('smc_ds_index', JSON.stringify({
    'EUR/USD|M15': { frozenAt: 1, count: 300, first: old[0].time, last: old[299].time },
  }));
  ls.setItem('smc_ds_EUR_USD_M15', JSON.stringify(old));
  const idb = fakeIdb();
  idb._data.set('EUR/USD|M15', candles(300, 1800000000)); // série plus récente côté IDB
  const DS = loadDataset({ console: { info() {} }, localStorage: ls, indexedDB: idb, setTimeout, setImmediate, clearTimeout });
  await wait();
  const merged = DS.load('EUR/USD', 'M15');
  assert.equal(merged.length, 600, 'les deux segments fusionnés sans écrasement (300 + 300) : ' + merged.length);
  assert.ok(merged[0].time < merged[1].time, 'tri chronologique');
  assert.ok(merged.some((c) => c.time === 1799640000) && merged.some((c) => c.time === 1800000000), 'ancien et nouveau présents');
});

test('Repli : sans IndexedDB, l\u2019ancien stockage localStorage est conservé', async () => {
  const ls = localStorageStub();
  const DS = loadDataset({
    console: { info() {} }, localStorage: ls, indexedDB: undefined, setTimeout, setImmediate, clearTimeout,
    getCandles: async () => candles(2000),
  });
  await wait();
  const res = await DS.freeze(['EUR/USD'], 'M15', 2000);
  assert.equal(res[0].ok, true, 'gel réussi en repli');
  assert.ok([...ls._map.keys()].some((k) => k.startsWith('smc_ds_EUR')), 'bougies dans le localStorage (repli)');
  assert.equal(DS.load('EUR/USD', 'M15').length, 1999);
});
