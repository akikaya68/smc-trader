'use strict';

/* Tests des corrections d'audit du 26/12 (PR audit-fixes) :
 * M4 : le garde-fou risque (SMC_RISKGUARD.audit) passe AVANT l'appel Agnes
 *      — un signal refusé par les limites du jour ne dépense pas de quota.
 * M1 : les modules morts smc-market/smc-market-ui sont supprimés du dépôt.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function makeSandbox(extra = {}) {
  const store = new Map();
  const base = {
    window: {},
    console: { info() {}, log() {}, warn() {} },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: (fn) => 0,
    clearTimeout: () => {},
    Date,
    document: { readyState: 'complete', addEventListener() {}, getElementById: () => null },
  };
  return Object.assign(base, extra, { __store: store });
}
function loadEngine(sb) {
  const ctx = vm.createContext(sb);
  vm.runInContext(read('agnes-engine.js'), ctx, { filename: 'agnes-engine.js' });
  return sb.window.AGNES_ENGINE;
}
const RISK_REFUSE = { ok: false, blocks: [{ code: 'daily_loss', why: 'perte du jour ≥ limite' }], warns: [], shouldHalt: false };
const RISK_OK = { ok: true, blocks: [], warns: [], shouldHalt: false };

test('M4 : riskPreCheck refuse sans appeler Agnes (quota économisé), journal et toast faits', async () => {
  let fetchCalls = 0;
  let journalRecords = 0;
  let haltPersisted = 0;
  const sb = makeSandbox({
    fetch: async () => { fetchCalls++; throw new Error('ne doit pas être appelé'); },
  });
  sb.window.SMC_RISKGUARD = { audit: async () => RISK_REFUSE, checkDrawdown: async () => { haltPersisted++; } };
  sb.window.SMC_JOURNAL = { record: () => { journalRecords++; } };
  sb.window.toast = () => {};
  sb.window.notify = () => {};
  const E = loadEngine(sb);
  const refused = await E.riskPreCheck({ sym: 'EURUSD', signal: 'ACHAT', en: 1.1, sl: 1.09 }, 'analyse');
  assert.equal(refused, true, 'envoi refusé par le pré-contrôle risque');
  assert.equal(fetchCalls, 0, 'AUCUN appel Agnes dépensé');
  assert.equal(journalRecords, 1, 'refus enregistré au journal');
  assert.equal(haltPersisted, 0, 'pas de halt demandé (shouldHalt=false)');
});

test('M4 : riskPreCheck laisse passer un signal conforme et gère shouldHalt', async () => {
  let haltPersisted = 0;
  const sb = makeSandbox({});
  sb.window.SMC_RISKGUARD = {
    audit: async () => Object.assign({}, RISK_OK, { shouldHalt: true }),
    checkDrawdown: async () => { haltPersisted++; },
  };
  const E = loadEngine(sb);
  assert.equal(await E.riskPreCheck({ sym: 'X', signal: 'ACHAT', en: 1, sl: 0.9 }, 'scan'), false, 'audit ok → passage');
  assert.equal(haltPersisted, 1, 'shouldHalt → checkDrawdown appelé pour persister le halt');
  assert.equal(await E.riskPreCheck(null, 'scan'), false, 'signal absent : pas de pré-contrôle, jamais bloquant');
});

test('M4 : sans SMC_RISKGUARD chargé, riskPreCheck est transparent (fail-open)', async () => {
  const sb = makeSandbox();
  const E = loadEngine(sb);
  assert.equal(await E.riskPreCheck({ sym: 'X', signal: 'ACHAT', en: 1, sl: 0.9 }, 'scan'), false);
});

test('M4 : ordre des gates — risque AVANT Agnes sur les trois chemins (sources)', () => {
  const engine = read('agnes-engine.js');
  const wrap = engine.slice(engine.indexOf('function wrapSigToJournal'), engine.indexOf('function boot'));
  assert.ok(wrap.includes('riskPreCheck'), 'journal : pré-contrôle risque présent');
  assert.ok(wrap.indexOf('riskPreCheck') < wrap.indexOf('gateSend'), 'journal : risque AVANT gate Agnes');

  const cascade = read('smc-cascade.js');
  const sv = cascade.slice(cascade.indexOf('async function sendIfValidated'));
  assert.ok(sv.includes('riskPreCheck'), 'cascade : pré-contrôle risque présent');
  assert.ok(sv.indexOf('riskPreCheck') < sv.indexOf('gateOn'), 'cascade : risque AVANT gate Agnes');

  const html = read('index.html');
  const i = html.indexOf("$('tg-an').onclick");
  const handler = html.slice(i, i + 900);
  assert.ok(handler.includes('riskPreCheck'), 'analyse manuelle : pré-contrôle présent');
  assert.ok(handler.indexOf('riskPreCheck') < handler.indexOf('gateSend'), 'analyse manuelle : risque AVANT gate Agnes');
});

test('M1 : les modules morts smc-market sont retirés du dépôt', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'smc-market.js')), false, 'smc-market.js supprimé');
  assert.equal(fs.existsSync(path.join(ROOT, 'smc-market-ui.js')), false, 'smc-market-ui.js supprimé');
  const html = read('index.html');
  assert.ok(!html.includes('smc-market'), 'index.html ne référence plus smc-market');
});
