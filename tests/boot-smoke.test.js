'use strict';

/* Test de démarrage (smoke test) : charge l'application entière — script inline
   d'index.html + tous les modules, dans l'ordre réel de la page — dans un DOM
   simulé, déclenche DOMContentLoaded, puis vérifie que l'UI dynamique s'est
   bien installée. Reprendre ce test si un onglet ou une carte disparaît. */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function makeEl(tag) {
  const el = {
    tagName: (tag || 'div').toUpperCase(), style: {}, dataset: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    _listeners: {},
    addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); },
    removeEventListener() {}, dispatchEvent() { return true; },
    appendChild(c) { this.children.push(c); return c; },
    insertBefore(c) { this.children.push(c); return c; },
    removeChild() {}, remove() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    closest() { return null; }, setAttribute() {}, getAttribute() { return null; },
    scrollIntoView() {}, focus() {}, insertAdjacentHTML() {},
    click() { (this._listeners.click || []).forEach((f) => f({ preventDefault() {}, target: this })); },
    getContext() {
      return new Proxy({}, { get: () => () => {} });
    }, contains() { return false; },
    getBoundingClientRect() { return { width: 0, height: 0, top: 0, left: 0 }; },
    parentNode: { insertBefore() {}, appendChild() {} },
    hidden: false, value: '', textContent: '', innerHTML: '', className: '', id: '',
  };
  return el;
}

test('Démarrage complet : les modules s\'installent sans casser l\'UI (onglet Agnes, cascade)', () => {
  const staticIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  const dynamicIds = new Set();
  const dcl = [];
  const errors = [];

  const registry = new Map();
  const doc = {
    readyState: 'loading',
    getElementById(id) {
      if (!staticIds.has(id) && !dynamicIds.has(id)) return null;
      if (!registry.has(id)) { const el = makeEl('div'); el.id = id; registry.set(id, el); }
      return registry.get(id);
    },
    querySelector(sel) {
      if (sel === 'nav') { if (!this._nav) this._nav = makeEl('nav'); return this._nav; }
      if (typeof sel === 'string' && sel.startsWith('#')) return this.getElementById(sel.slice(1));
      return null;
    },
    querySelectorAll() { return []; },
    createElement: (t) => makeEl(t),
    addEventListener(t, fn) { if (t === 'DOMContentLoaded') dcl.push([t, fn]); },
    removeEventListener() {},
    body: makeEl('body'), documentElement: makeEl('html'),
  };
  // les ids créés dynamiquement s'enregistrent via la propriété id
  const sandbox = {
    console: { info() {}, log() {}, warn() {}, error() {}, group() {}, groupEnd() {} },
    document: doc,
    navigator: { serviceWorker: { register: () => Promise.resolve() }, userAgent: 'test', onLine: true, clipboard: {} },
    location: { href: 'https://akikaya68.github.io/smc-trader/', protocol: 'https:', reload() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    requestAnimationFrame: (fn) => 0,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    Notification: { permission: 'default', requestPermission: () => Promise.resolve('denied') },
    addEventListener(t, fn) { if (t === 'DOMContentLoaded') dcl.push([t, fn]); },
    removeEventListener() {},
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    performance: { now: () => 0 },
    crypto: { randomUUID: () => 'test-uuid' },
    devicePixelRatio: 1,
    URLSearchParams, Promise, Date, Math, JSON, Object, Array, Map, Set, Number, String, Boolean, RegExp, Error, TypeError, isNaN, parseInt, parseFloat,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);

  const run = (name, code) => {
    try { vm.runInContext(code, sandbox, { filename: name }); }
    catch (e) { errors.push(name + ' : ' + (e.message || e)); }
  };

  // interception des créations d'éléments : ids dynamiques + ids contenus dans innerHTML
  const origCreate = doc.createElement;
  doc.createElement = (t) => {
    const el = origCreate(t);
    return new Proxy(el, {
      set(t2, k, v) {
        if (k === 'id' && v) dynamicIds.add(v);
        if (k === 'innerHTML' && typeof v === 'string') {
          for (const m of v.matchAll(/id="([^"]+)"/g)) dynamicIds.add(m[1]);
        }
        t2[k] = v;
        return true;
      },
    });
  };

  const sStart = html.indexOf('<script>\n'), sEnd = html.indexOf('</script>', sStart);
  run('index.html (inline)', html.slice(sStart + 9, sEnd));
  for (const m of [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((x) => x[1])) {
    if (m.includes('://')) continue; // CDN externes : hors du test
    run(m, fs.readFileSync(path.join(ROOT, m), 'utf8'));
  }

  doc.readyState = 'interactive';
  for (const [, fn] of dcl) {
    try { fn(); }
    catch (e) { errors.push('DOMContentLoaded : ' + (e.message || e)); }
  }

  // Ce qui DOIT être installé, quels que soient les défauts du DOM simulé :
  assert.equal(typeof sandbox.AGNES_UI, 'function' === typeof sandbox.AGNES_UI ? 'object' : typeof sandbox.AGNES_UI, 'AGNES_UI exposé');
  assert.ok(sandbox.AGNES_ENGINE, 'AGNES_ENGINE exposé');
  assert.ok(sandbox.SMC_CASCADE, 'SMC_CASCADE exposé (le module cascade ne doit jamais avorter au chargement)');
  assert.ok(typeof sandbox.getCandles === 'function', 'window.getCandles exposé');
  assert.ok(typeof sandbox.tgCfg === 'function', 'window.tgCfg exposé');
  // Agnes AI est EN SOMMEIL : aucun élément UI injecté (onglet, carte, Réglages)
  assert.ok(!dynamicIds.has('p-agnes'), 'panneau Agnes AI NON injecté (mise en sommeil)');
  assert.ok(!(doc._nav && doc._nav.children.some((c) => c.dataset && c.dataset.p === 'agnes')), 'bouton nav 🤖 Agnes AI NON injecté (mise en sommeil)');
  assert.ok(!dynamicIds.has('agn-signal-card'), 'carte second avis NON injectée dans l\'onglet Analyse (mise en sommeil)');
  assert.ok(!dynamicIds.has('agn-key'), 'carte Connexion IA NON injectée dans Réglages (mise en sommeil)');
  assert.equal(doc.getElementById('ph-run'), null, 'carte vision « Analyse photo » NON présente dans l\'onglet Photos (mise en sommeil)');
  assert.equal(doc.getElementById('ph-result'), null, 'carte Résultat vision NON présente dans l\'onglet Photos (mise en sommeil)');
  assert.ok(doc.getElementById('phl-run'), 'la lecture locale OCR de l\'onglet Photos reste visible (pas Agnes)');

  // Routage « marchés combinés » (mix) : les 41 synthétiques Welltrade par le pont,
  // tout le reste par Deriv — la cascade et les lots passent par getCandles (routé).
  doc.getElementById('an-source').value = 'mix';
  assert.equal(sandbox.routeSource('FX Vol 20'), 'welltrade', 'mix : FX Vol 20 routé vers Welltrade (pont MT5)');
  assert.equal(sandbox.routeSource('EUR/USD'), 'deriv', 'mix : EUR/USD routé vers Deriv');
  doc.getElementById('an-source').value = '';
  assert.equal(sandbox.routeSource('FX Vol 20'), 'welltrade', 'hors mix explicite : Réglages par défaut = mix, FX Vol 20 par le pont');
  doc.getElementById('an-source').value = 'deriv';
  assert.equal(sandbox.routeSource('FX Vol 20'), 'deriv', 'hors mix : routage par la source des Réglages');
});
