'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function makeSandbox(fetchImpl) {
  const store = new Map();
  const base = {
    console: { info() {}, log() {}, warn() {} },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    setTimeout: (fn) => 0,
    clearTimeout: () => {},
  };
  if (fetchImpl) base.fetch = fetchImpl;
  const sb = { window: {} };
  const ctx = Object.assign(base, sb);
  const vmctx = vm.createContext(ctx);
  vm.runInContext(read('agnes-config.js'), vmctx, { filename: 'agnes-config.js' });
  vm.runInContext(read('agnes-client.js'), vmctx, { filename: 'agnes-client.js' });
  return { C: ctx.window.AGNES_CONFIG, CL: ctx.window.AGNES_CLIENT, ctx };
}

test('chainFor : chaîne vision filtrée, chaîne texte complète, fournisseur inconnu', () => {
  const { C } = makeSandbox();
  const gv = C.chainFor('gemini', 'vision');
  assert.equal(JSON.stringify(gv), JSON.stringify(['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-2.0-flash']));
  const gt = C.chainFor('gemini', 'text');
  assert.equal(gt.length, 3);
  const grv = C.chainFor('groq', 'vision');
  assert.equal(JSON.stringify(grv), JSON.stringify(['meta-llama/llama-4-scout-17b-16e-instruct']));
  const ort = C.chainFor('openrouter', 'vision');
  assert.equal(JSON.stringify(ort), JSON.stringify(['google/gemma-4-26b-a4b-it:free', 'google/gemma-4-31b-it:free', 'nvidia/nemotron-3.5-super-vl:free']));
  const unk = C.chainFor('nimporte', 'text');
  assert.equal(unk.length, 0);
});

test('callChat : repli automatique — 404 sur le modèle principal, le suivant répond', async () => {
  const models = [];
  const { C, CL } = makeSandbox(async (url, opts) => {
    const m = JSON.parse(opts.body).model;
    models.push(m);
    if (m === 'gemini-2.5-flash') return { ok: false, status: 404, json: async () => ({ error: { message: 'model not found' } }) };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'PONG' } }], usage: {} }) };
  });
  C.setKey('sk-test');
  C.saveCfg({ provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash' });
  const r = await CL.callChat({ user: 'ping' });
  assert.equal(r.ok, true);
  assert.equal(r.fallbackUsed, true);
  assert.equal(r.attemptsTried, 2);
  assert.equal(r.model, 'gemini-flash-latest');
  assert.equal(JSON.stringify(models), JSON.stringify(['gemini-2.5-flash', 'gemini-flash-latest']));
});

test('callChat : pas de repli si autoModel désactivé', async () => {
  let calls = 0;
  const { C, CL } = makeSandbox(async (url, opts) => {
    calls++;
    return { ok: false, status: 404, json: async () => ({}) };
  });
  C.setKey('sk-test');
  C.saveCfg({ autoModel: false });
  const r = await CL.callChat({ user: 'ping' });
  assert.equal(r.ok, false);
  assert.equal(calls, 1);
});

test('callChat : clé invalide (401) — aucun essai supplémentaire', async () => {
  let calls = 0;
  const { C, CL } = makeSandbox(async () => { calls++; return { ok: false, status: 401, json: async () => ({}) }; });
  C.setKey('sk-bad');
  const r = await CL.callChat({ user: 'ping' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'AUTH');
  assert.equal(calls, 1);
});

test('callChat : appel vision → chaîne vision directement (pas de tentative sur le modèle texte)', async () => {
  const models = [];
  const { C, CL } = makeSandbox((url, opts) => {
    const m = JSON.parse(opts.body).model;
    models.push(m);
    if (m === 'llama-3.3-70b-versatile') return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }], usage: {} }) });
  });
  C.setKey('sk-test');
  C.saveCfg({ provider: 'groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' });
  const r = await CL.callChat({ user: 'lis ce graphique', images: ['data:image/png;base64,AAAA'] });
  assert.equal(r.ok, true);
  assert.equal(r.model, 'meta-llama/llama-4-scout-17b-16e-instruct');
  assert.equal(JSON.stringify(models), JSON.stringify(['meta-llama/llama-4-scout-17b-16e-instruct']));
});

test('callChat : tout échoue → dernière erreur honnête', async () => {
  const { C, CL } = makeSandbox(async () => ({ ok: false, status: 500, json: async () => ({}) }));
  C.setKey('sk-test');
  C.saveCfg({ provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash' });
  const r = await CL.callChat({ user: 'ping' });
  assert.equal(r.ok, false);
  assert.match(r.why, /HTTP 500/);
});
