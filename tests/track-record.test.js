'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function makeEl() {
  const el = { style: {}, dataset: {}, hidden: false, value: '', textContent: '', className: '', id: '',
    after() {}, before() {}, remove() {}, append() {}, appendChild(x) { return x; }, removeChild() {},
    addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return [] },
    getBoundingClientRect() { return { width: 100, height: 100, top: 0, left: 0 } } };
  Object.defineProperty(el, 'innerHTML', { get() { return ''; }, set() { } });
  Object.defineProperty(el, 'parentNode', { value: { insertBefore() {}, appendChild() {}, after() {}, remove() {} } });
  return el;
}

function loadTrack(extraWindow) {
  const store = new Map();
  const el = makeEl();
  const sb = {
    console: { info() {}, log() {}, warn() {} },
    document: {
      readyState: 'complete', visibilityState: 'visible',
      getElementById: () => null, querySelectorAll: () => [], createElement: () => makeEl(),
      addEventListener() {}, removeEventListener() {},
      body: el, documentElement: el,
    },
    navigator: { userAgent: 'test' },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    setInterval: () => 0, clearInterval() {}, setTimeout: () => 0, clearTimeout() {},
  };
  const win = Object.assign(sb, extraWindow || {});
  sb.window = win; sb.self = win; sb.globalThis = win;
  const ctx = vm.createContext(sb);
  vm.runInContext(read('smc-track.js'), ctx, { filename: 'smc-track.js' });
  return { T: win.SMC_TRACK, store, win };
}

test('recordFromSignal : crée une position pending depuis un signal validé', () => {
  const { T, store } = loadTrack();
  const row = T.recordFromSignal({ sym: 'EUR/USD', signal: 'ACHAT', en: 1.1, sl: 1.09, tp: 1.12, conf: 80, rr: '1:2' }, 'journal', null);
  assert.ok(row, 'une ligne doit être retournée');
  assert.equal(row.status, 'pending');
  assert.equal(row.instrument, 'EUR/USD');
  assert.equal(row.direction, 'buy');
  const list = JSON.parse(store.get('smc_trades'));
  assert.equal(list.length, 1);
  assert.equal(list[0].status, 'pending');
});

test('recordFromSignal : style depuis SMC_JOURNAL.typeOf quand disponible (régression W is not defined)', () => {
  const journal = { typeOf: (s) => (s && s.style) ? String(s.style) : 'Intraday' };
  const { T, store } = loadTrack({ SMC_JOURNAL: journal });
  const row = T.recordFromSignal({ sym: 'X', signal: 'VENTE', en: 100, sl: 101, tp: 97, conf: 60, rr: '1:3' }, 'cascade', null);
  assert.equal(row.status, 'pending');
  assert.equal(row.style, 'Intraday');
  const list = JSON.parse(store.get('smc_trades'));
  assert.equal(list[0].style, 'Intraday');
});

test('recordFromSignal : transforme le signal d\'origine en position (pas de doublon)', () => {
  const { T, store } = loadTrack();
  const opened = Date.now();
  store.set('smc_trades', JSON.stringify([
    { id: 'sig1', instrument: 'X', direction: 'buy', status: 'signal', entry: 1.1, sl: 1.09, tp: 1.12, openedAt: opened },
  ]));
  const row = T.recordFromSignal({ sym: 'X', signal: 'ACHAT', en: 1.1, sl: 1.09, tp: 1.12, conf: 70, rr: '1:2' }, 'journal', null);
  assert.equal(String(row.id), 'sig1');
  const list = JSON.parse(store.get('smc_trades'));
  assert.equal(list.length, 1);
  assert.equal(list[0].status, 'pending');
});

test('recordFromSignal : bloque toute nouvelle position sur un instrument déjà actif', () => {
  const { T, store } = loadTrack();
  store.set('smc_trades', JSON.stringify([
    { id: 'open1', instrument: 'EUR/USD', direction: 'buy', status: 'pending',
      entry: 1.1, sl: 1.09, tp: 1.12, openedAt: Date.now(), style: 'Intraday' },
  ]));
  const row = T.recordFromSignal({
    sym: 'EUR/USD', signal: 'ACHAT', en: 1.105, sl: 1.095, tp: 1.125,
    conf: 70, rr: '1:3', style: 'Scalping',
  }, 'cascade', null);
  assert.equal(row, null);
  const list = JSON.parse(store.get('smc_trades'));
  assert.equal(list.length, 1);
  assert.equal(list[0].status, 'pending');
});
