'use strict';

/* Règle de validation : un setup est VALIDÉ par ses conditions métier —
   confirmation SMC (cascade) + corrélation non contredite (+ garde-fou IA).
   Telegram n'est JAMAIS une condition : absent → alerte locale, le setup
   reste validé ; échec d'envoi → le setup reste validé également. */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function cascadeWith(sandbox) {
  const ctx = vm.createContext(Object.assign({ console: { info() {}, log() {} } }, sandbox));
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'smc-cascade.js'), 'utf8'), ctx, { filename: 'smc-cascade.js' });
  return ctx.window.SMC_CASCADE;
}

const SIG = { sym: 'FX Vol 20', signal: 'ACHAT', en: 1.06, sl: 1.055, tp: 1.075, rr: 3, rrNum: 3, conf: 70, styles: ['fond', 'swing'], mergedCount: 2 };

test('Telegram non configuré : le setup reste VALIDÉ (alerte locale), aucune erreur', async () => {
  const C = cascadeWith({ window: {} });
  const r = await C.sendIfValidated(Object.assign({}, SIG), 'cascade');
  assert.equal(r.validated, true, 'Telegram absent ≠ setup refusé');
  assert.equal(r.sent, false, 'rien envoyé évidemment');
  assert.equal(r.why, '', 'aucune erreur de validation');
  assert.match(r.note, /Telegram non configuré/, 'note explicative d\'alerte locale');
});

test('corrélation contredite : le setup est écarté (c\'est une vraie condition)', async () => {
  const C = cascadeWith({ window: { SMC_CORR: { liveVerdict: async () => ({ status: 'contredit' }) } } });
  const r = await C.sendIfValidated(Object.assign({}, SIG), 'cascade');
  assert.equal(r.validated, false, 'corrélation contredite = condition non réunie');
  assert.equal(r.why, 'corrélation contredite');
});

test('corrélation confirmée : le setup est validé et envoyé si Telegram est configuré', async () => {
  const C = cascadeWith({ window: {
    SMC_CORR: { liveVerdict: async () => ({ status: 'confirmé', label: 'confirmé' }) },
    tgCfg: () => ({ token: 't', chatId: 'c' }),
    tgSendSignal: async () => true,
  } });
  const r = await C.sendIfValidated(Object.assign({}, SIG), 'cascade');
  assert.equal(r.validated, true);
  assert.equal(r.sent, true, 'Telegram configuré + envoi réussi');
});

test('envoi Telegram échoué : le setup RESTE validé (seule l\'alerte est perdue)', async () => {
  const C = cascadeWith({ window: {
    tgCfg: () => ({ token: 't', chatId: 'c' }),
    tgSendSignal: async () => false,
  } });
  const r = await C.sendIfValidated(Object.assign({}, SIG), 'cascade');
  assert.equal(r.validated, true, 'échec d\'envoi ≠ setup refusé');
  assert.equal(r.sent, false);
  assert.equal(r.why, 'envoi Telegram échoué');
});
