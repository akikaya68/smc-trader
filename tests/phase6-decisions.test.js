'use strict';

/* Tests Phase 6 — décisions utilisateur A-1, I-1, I-2, I-3.
 * A-1 : le gate Agnes (gateSend) couvre AUSSI l'analyse manuelle (tg-an).
 * I-1 : un seul constructeur de lignes Supabase `trades` (SMC_STORE.tradesRows).
 * I-2 : un seul moteur de sizing (SMC_SIZING local) pour bgCalcForSignal.
 * I-3 : devises tradecalc.site confirmées par API (bootstrap.php, 2026-12-26).
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const { buildApp } = require('./helpers/app.js');

/* ── A-1 : gateSend partagé ──────────────────────────────────────────────── */

function makeSandbox(extra = {}) {
  const store = new Map();
  const base = {
    console: { info() {}, log() {}, warn() {} },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    setInterval: () => 0,
    setTimeout: (fn) => 0,
    clearTimeout: () => {},
  };
  return Object.assign(base, extra, { __store: store });
}
function runModule(file, sandbox) {
  const ctx = require('node:vm').createContext(sandbox);
  require('node:vm').runInContext(read(file), ctx, { filename: file });
  return ctx;
}
function loadAgnes(extra = {}) {
  const sb = makeSandbox(Object.assign({
    window: {},
    document: { readyState: 'complete', addEventListener() {}, getElementById: () => null, querySelector: () => null },
  }, extra));
  runModule('agnes-config.js', sb);
  runModule('agnes-schemas.js', sb);
  runModule('agnes-prompts.js', sb);
  runModule('agnes-client.js', sb);
  return sb;
}
function loadEngine(sb) {
  runModule('agnes-engine.js', sb);
  return sb.window.AGNES_ENGINE;
}
const analysisOf = (assessment, recommendation) => JSON.stringify({
  analysis_id: 'a1', signal_id: 's1', assessment,
  strengths: ['Structure cohérente'], weaknesses: [], contradictions: [],
  risk_observations: [], missing_information: [],
  recommendation, limitations: 'Données transmises uniquement.',
});
const apiResponse = (content) => ({ ok: true, json: async () => ({ choices: [{ message: { content } }], usage: {} }) });

test('A-1 : gateSend bloque un signal CRITICAL (chemin analyse manuelle couvert)', async () => {
  let calls = 0;
  const sb = loadAgnes({ fetch: async () => { calls++; return apiResponse(analysisOf('CRITICAL', 'REVIEW_REQUIRED')); } });
  const E = loadEngine(sb);
  sb.window.AGNES_CONFIG.setKey('sk-test');
  const g = await E.gateSend({ sym: 'EURUSD', signal: 'ACHAT', en: 1.1, sl: 1.09, tp: 1.12 }, {}, 'analyse');
  assert.equal(g.blocked, true, 'CRITICAL → envoi bloqué');
  assert.equal(calls, 1, 'un appel API');
  assert.equal(E.stats().by.CRITICAL, 1, 'blocage enregistré dans les stats');
});

test('A-1 : gateSend laisse passer SUPPORTIVE et reste fail-open sans clé', async () => {
  let calls = 0;
  const sb = loadAgnes({ fetch: async () => { calls++; return apiResponse(analysisOf('SUPPORTIVE', 'CONSISTENT')); } });
  const E = loadEngine(sb);
  const C = sb.window.AGNES_CONFIG;

  const noKey = await E.gateSend({ sym: 'X', signal: 'ACHAT', en: 1, sl: 0.9, tp: 1.2 }, {}, 'analyse');
  assert.equal(noKey.blocked, false, 'sans clé : jamais bloquant (fail-open §6)');
  assert.equal(calls, 0, 'aucun appel sans clé');

  C.setKey('sk-test');
  const g = await E.gateSend({ sym: 'X', signal: 'ACHAT', en: 1, sl: 0.9, tp: 1.2 }, {}, 'analyse');
  assert.equal(g.blocked, false, 'SUPPORTIVE → passage');
  assert.equal(calls, 1);
});

test('A-1 : wrapSigToJournal (journal) bloque aussi via le gate partagé', async () => {
  const sb = loadAgnes({ fetch: async () => apiResponse(analysisOf('INSUFFICIENT_DATA', 'INSUFFICIENT_DATA')) });
  sb.window.AGNES_CONFIG.setKey('sk-test');
  sb.window.sigToJournal = async () => { throw new Error('ne doit pas être atteint'); };
  const E = loadEngine(sb);
  const blocked = await sb.window.sigToJournal({ sym: 'X', signal: 'VENTE', en: 2, sl: 2.1, tp: 1.8 }, 'scan');
  assert.equal(blocked, undefined, 'envoi interrompu avant le journal');
  assert.equal(sb.window.AGNES_ENGINE.stats().by.INSUFFICIENT_DATA, 1, 'blocage tracé dans les stats');
});

test('A-1 : le bouton tg-an passe par AGNES_ENGINE.gateSend (source index.html)', () => {
  const html = read('index.html');
  const i = html.indexOf("$('tg-an').onclick");
  assert.ok(i > 0, 'handler tg-an présent');
  const handler = html.slice(i, i + 700);
  assert.ok(handler.includes('AGNES_ENGINE.gateSend'), 'le gate Agnes est appelé avant tgSendSignal');
  assert.ok(handler.indexOf('AGNES_ENGINE.gateSend') < handler.indexOf('tgSendSignal'), 'gate AVANT envoi');
});

/* ── I-1 : un seul constructeur de lignes trades ─────────────────────────── */

test('I-1 : cloudTradesPush réutilise SMC_STORE.tradesRows (contrat upsert identique)', async () => {
  const html = read('index.html');
  const i = html.indexOf('async function cloudTradesPush()');
  assert.ok(i > 0);
  const body = html.slice(i, i + 500);
  assert.ok(body.includes('SMC_STORE.tradesRows'), 'le chemin auto utilise le constructeur partagé');
  assert.ok(!/rows=trades\(\)\.map/.test(body), 'plus de mapping dupliqué inline');

  const sb = makeSandbox({ window: {} });
  runModule('smc-store.js', sb);
  const t = { id: 42, instrument: 'EUR/USD', direction: 'buy', entry: 1.08, sl: 1.075, tp: 1.09, status: 'open', openedAt: 1 };
  const rows = sb.window.SMC_STORE.tradesRows([t], 'user-1');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].user_id, 'user-1');
  assert.equal(rows[0].id, '42');
  assert.equal(rows[0].data, t);
  assert.ok(rows[0].updated_at, 'updated_at présent');
});

/* ── I-2 : moteur de sizing unique ───────────────────────────────────────── */

test('I-2 : bgCalcForSignal calcule en LOCAL via SMC_SIZING (sans réseau), même moteur que le formulaire', async () => {
  const a = buildApp({
    storage: { smc_calc_cap: '1000', smc_calc_risk: '1' },
  });
  await a.flush();
  assert.ok(a.sandbox.SMC_SIZING, 'SMC_SIZING chargé par le harnais');
  assert.equal(typeof a.sandbox.bgCalcForSignal, 'function');

  const r = await a.sandbox.bgCalcForSignal({ sym: 'EUR/USD', signal: 'ACHAT', en: 1.08, sl: 1.075, tp: 1.09 });
  assert.ok(r, 'résultat produit');
  assert.equal(r.engine, 'local', 'moteur unique local');
  assert.equal(r.symbol, 'EUR/USD');
  assert.ok(r.lot > 0 && Number.isFinite(r.lot), 'lot calculé');
  assert.ok(r.realRisk > 0 && r.realRisk <= 10.01, 'perte réelle ≤ perte max (capital 1000 × 1 %)');
  assert.equal(r.lossCurrency, a.sandbox.SMC_FX.accountCurrency(), 'devise = devise du compte');
  assert.ok(r.realRiskPct > 0 && r.realRiskPct <= 1.01, 'pourcentage cohérent avec le risque demandé');
});

test('I-2 : bgCalcForSignal refuse franchement un SL trop loin (pas de lot fantôme)', async () => {
  const a = buildApp({ storage: { smc_calc_cap: '10', smc_calc_risk: '0.1' } });
  await a.flush();
  const r = await a.sandbox.bgCalcForSignal({ sym: 'EURUSD', signal: 'ACHAT', en: 1.08, sl: 1.0, tp: 1.2 });
  assert.equal(r, null, '0,01 lot perdrait plus que la perte max → null (cohérent avec le formulaire)');
});

test('I-2 : bgCalcForSignal ne contacte plus tradecalc (aucun tcFetch/tcLoadBootstrap)', () => {
  const html = read('index.html');
  const i = html.indexOf('async function bgCalcForSignal');
  const body = html.slice(i, html.indexOf('}', html.indexOf('return {lot', i)) + 1);
  assert.ok(!body.includes('tcLoadBootstrap'), 'plus de bootstrap réseau');
  assert.ok(!body.includes('tcCalculate'), 'plus d appel au moteur distant');
  assert.ok(body.includes('SMC_SIZING.size'), 'passe par le moteur local');
});

/* ── I-3 : devises tradecalc.site confirmées (documentation du périmètre) ── */

test('I-3 : le sélecteur de devise du calculateur reste dans le périmètre confirmé', () => {
  const TC_CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'CAD', 'XOF'];
  const html = read('index.html');
  const m = html.match(/id="cal-cur"[\s\S]*?<\/select>/);
  assert.ok(m, 'select cal-cur présent');
  const opts = [...m[0].matchAll(/<option>([^<]+)<\/option>/g)].map((x) => x[1]);
  assert.ok(opts.length > 0, 'au moins une devise proposée');
  for (const c of opts) assert.ok(TC_CURRENCIES.includes(c), 'devise ' + c + ' acceptée par tradecalc.site (bootstrap.php 2026-12-26)');
});
