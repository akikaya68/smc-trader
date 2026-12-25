'use strict';

/* Harnais d'application complet, réutilisable par les tests d'interface.
   Charge le script inline d'index.html + tous les modules (ordre réel de la
   page) dans un DOM simulé, déclenche DOMContentLoaded, installe des données
   Deriv déterministes, puis permet de cliquer les boutons et de laisser les
   traitements asynchrones se terminer. */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function makeEl(tag, doc) {
  const el = {
    tagName: (tag || 'div').toUpperCase(), style: {}, dataset: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    _listeners: {},
    addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); },
    removeEventListener() {},
    dispatchEvent() { return true; },
    appendChild(c) { this.children.push(c); return c; },
    insertBefore(c) { this.children.push(c); return c; },
    after(...nodes) { this.children.push(...nodes); return nodes[0]; },
    before() {},
    replaceWith() {},
    removeChild() {}, remove() {},
    querySelector(sel) {
      if (typeof sel === 'string' && sel[0] === '#') return doc.getElementById(sel.slice(1));
      return null;
    },
    querySelectorAll() { return []; },
    closest() { return null; }, setAttribute() {}, getAttribute() { return null; },
    scrollIntoView() {}, focus() {}, insertAdjacentHTML() {},
    click() {
      const ev = { preventDefault() {}, target: this };
      (this._listeners.click || []).forEach((f) => f(ev));
      if (typeof this.onclick === 'function') this.onclick(ev);
    },
    getContext() { return new Proxy({}, { get: () => () => {} }); },
    contains() { return false; },
    getBoundingClientRect() { return { width: 0, height: 0, top: 0, left: 0 }; },
    parentNode: { insertBefore() {}, appendChild() {}, after() {}, before() {}, removeChild() {} },
    hidden: false, value: '', textContent: '', innerHTML: '', className: '', id: '',
  };
  return el;
}

function buildApp(opts = {}) {
  const staticIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  const dynamicIds = new Set();
  const dcl = [];
  const bootErrors = [];
  const registry = new Map();
  const store = Object.assign({}, opts.storage || {});

  const doc = {
    readyState: 'loading',
    getElementById(id) {
      if (!staticIds.has(id) && !dynamicIds.has(id)) return null;
      if (!registry.has(id)) { const el = makeEl('div', null); el.id = id; registry.set(id, el); }
      return registry.get(id);
    },
    querySelector(sel) {
      if (sel === 'nav') { if (!this._nav) this._nav = makeEl('nav', null); return this._nav; }
      if (typeof sel === 'string' && sel.startsWith('#')) return this.getElementById(sel.slice(1));
      return null;
    },
    querySelectorAll() { return []; },
    createElement: (t) => makeEl(t, null),
    addEventListener(t, fn) { if (t === 'DOMContentLoaded') dcl.push([t, fn]); },
    removeEventListener() {},
    body: makeEl('body', null), documentElement: makeEl('html', null),
  };
  // résolution tardive : les éléments créés via le registre doivent retrouver doc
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
  // les éléments du registre routent querySelector('#x') vers doc
  const origGet = doc.getElementById.bind(doc);
  doc.getElementById = (id) => {
    const el = origGet(id);
    if (el && !el.__routed) {
      el.__routed = true;
      const base = el.querySelector.bind(el);
      el.querySelector = (sel) => (typeof sel === 'string' && sel[0] === '#' ? origGet(sel.slice(1)) : base ? base(sel) : null);
    }
    return el;
  };

  const sandbox = {
    console: { info() {}, log() {}, warn() {}, error() {}, group() {}, groupEnd() {} },
    document: doc,
    navigator: { serviceWorker: { register: () => Promise.resolve() }, userAgent: 'test', onLine: true, clipboard: {} },
    location: { href: 'https://akikaya68.github.io/smc-trader/', protocol: 'https:', reload() {} },
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    requestAnimationFrame: (fn) => { Promise.resolve().then(fn); return 0; },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    Notification: { permission: 'default', requestPermission: () => Promise.resolve('denied') },
    addEventListener(t, fn) { if (t === 'DOMContentLoaded') dcl.push([t, fn]); },
    removeEventListener() {},
    // les setTimeout se vident en microtâches : les traitements asynchrones
    // se terminent dans flush() sans vraie attente
    setTimeout: (fn) => { Promise.resolve().then(fn); return 1; },
    clearTimeout() {},
    setInterval: () => 7, clearInterval() {},
    confirm: () => true, alert() {},
    performance: { now: () => 0 },
    crypto: { randomUUID: () => 'test-uuid' },
    devicePixelRatio: 1,
    URLSearchParams, Promise, Date, Math, JSON, Object, Array, Map, Set, Number, String, Boolean, RegExp, Error, TypeError, isNaN, parseInt, parseFloat,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  /* Globales posées par le test AVANT le démarrage (ex. client Supabase mocké) :
     dans le vrai navigateur, supabase.min.js est chargé avant le script inline. */
  Object.assign(sandbox, opts.sandbox || {});
  vm.createContext(sandbox);

  const run = (name, code) => {
    try { vm.runInContext(code, sandbox, { filename: name }); }
    catch (e) { bootErrors.push(name + ' : ' + (e.message || e)); }
  };

  const sStart = html.indexOf('<script>\n'), sEnd = html.indexOf('</script>', sStart);
  run('index.html (inline)', html.slice(sStart + 9, sEnd));
  for (const m of [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((x) => x[1])) {
    if (m.includes('://')) continue;
    run(m, fs.readFileSync(path.join(ROOT, m), 'utf8'));
  }

  doc.readyState = 'interactive';
  for (const pair of dcl) {
    try { pair[1](); }
    catch (e) { bootErrors.push('DOMContentLoaded : ' + (e.message || e)); }
  }

  /* Données Deriv déterministes : chandeliers en tendance découpée en jambes
     haussières/baissières, uniques par TF (granularité). Intercepte le point
     unique par où passent TOUTES les données : analyse, scan, backtest, cascade. */
  vm.runInContext(`
    (function () {
      const TF_SEC_STUB = { M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400 };
      function makeCandles(tf, count) {
        const gran = TF_SEC_STUB[tf] || 3600;
        const end = 1800000000 - (gran % 600);
        const out = [];
        let price = 100 + (gran % 7);
        let leg = 0;
        for (let i = 0; i < count; i++) {
          if (i % 40 === 0) leg = (leg + 1) % 2;
          const step = (leg ? 1 : -1) * (0.05 + ((i * 37) % 11) / 220);
          const open = price;
          price = Math.max(10, price + step);
          const high = Math.max(open, price) + 0.03;
          const low = Math.min(open, price) - 0.03;
          out.push({ epoch: end - (count - i) * gran, open, high, low, close: price });
        }
        return out;
      }
      const cache = {};
      D.open = true;
      try { DERIV_GUARD.maxPages = 1; } catch (e) { }
      derivConnect = async () => true;
      derivReqGuarded = async (p) => ({ candles: (cache[p.granularity + '|' + (p.count || 0)] = cache[p.granularity + '|' + (p.count || 0)] || makeCandles(p.granularity === 300 ? 'M5' : p.granularity === 900 ? 'M15' : p.granularity === 3600 ? 'H1' : p.granularity === 14400 ? 'H4' : 'D1', Math.max(p.count || 200, 200))) });
      derivReq = async (p) => {
        if (p.active_symbols === 'brief') {
          return { active_symbols: [{ underlying_symbol_name: 'EUR/USD', symbol: 'frxEURUSD', market: 'forex', submarket: 'major', exchange_is_open: 1, pip: 0.0001 }] };
        }
        const gran = p.granularity || 3600;
        return { candles: makeCandles(gran === 300 ? 'M5' : gran === 900 ? 'M15' : gran === 3600 ? 'H1' : gran === 14400 ? 'H4' : 'D1', Math.max(p.count || 200, 200)) };
      };
    })();
  `, sandbox);

  const api = {
    sandbox, doc, dynamicIds, bootErrors,
    click(id) {
      const el = doc.getElementById(id);
      if (!el) throw new Error('bouton #' + id + ' introuvable dans le DOM simulé');
      const has = (el._listeners.click || []).length > 0 || typeof el.onclick === 'function';
      if (!has) throw new Error('bouton #' + id + ' sans écouteur de clic');
      el.click();
    },
    async flush() {
      for (let i = 0; i < 30; i++) await new Promise(setImmediate);
    },
  };
  return api;
}

module.exports = { buildApp };
