'use strict';

/* Règle de remplacement des setups : quand un nouveau setup validé arrive pour
   le même instrument ET le même style que un ordre en attente existant,
   le pertinent survit — l'ancien est retiré s'il n'est plus pertinent
   (invalidé, périmé, objectif manqué), sinon le nouveau est écarté. */

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildApp } = require('./helpers/app.js');

function pendingTrade(overrides) {
  return Object.assign({
    id: 1, instrument: 'EUR/USD', direction: 'buy', entry: 1.1, sl: 1.09, tp: 1.12,
    size: '0.1', capital: 1000, risk: 1, status: 'pending', openedAt: Date.now(),
    source: 'analyse', style: 'Intraday', pnl: { pips: 0, dollars: 0 },
  }, overrides || {});
}

const NEW = { sym: 'EUR/USD', signal: 'ACHAT', en: 1.12, sl: 1.11, tp: 1.14, conf: 70, rr: '1:3', style: 'Intraday' };

test('remplacement : ancien encore pertinent → nouveau écarté', async () => {
  const old = pendingTrade({ currentPrice: 1.105 });
  const a = buildApp({ storage: { smc_trades: JSON.stringify([old]) } });
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  const r = await a.sandbox.autoTrackValidated(NEW, 'analyse');
  assert.equal(r, false, 'nouveau setup écarté');
  const j = JSON.parse(a.sandbox.localStorage.getItem('smc_trades'));
  assert.equal(j.length, 1, 'journal inchangé : un seul trade');
  assert.equal(j[0].status, 'pending', 'l\'ancien reste en attente');
});

test('remplacement : ancien invalidé (prix sous le SL) → retiré, nouveau en attente', async () => {
  const old = pendingTrade({ currentPrice: 1.085 });
  const a = buildApp({ storage: { smc_trades: JSON.stringify([old]) } });
  await a.flush();
  const r = await a.sandbox.autoTrackValidated(NEW, 'analyse');
  assert.equal(r, true, 'nouveau setup accepté');
  const j = JSON.parse(a.sandbox.localStorage.getItem('smc_trades'));
  const refused = j.find((t) => t.status === 'refused');
  const pend = j.find((t) => t.status === 'pending');
  assert.ok(refused, 'ancien marqué refusé (historique conservé)');
  assert.match(String(refused.reason), /remplacé/, 'raison tracée');
  assert.ok(pend && +pend.entry === 1.12, 'nouveau setup en attente au journal');
});

test('remplacement : ancien périmé (> 24 h) → remplacé même si le prix est encore bon', async () => {
  const old = pendingTrade({ currentPrice: 1.105, openedAt: Date.now() - 25 * 3600e3 });
  const a = buildApp({ storage: { smc_trades: JSON.stringify([old]) } });
  await a.flush();
  const r = await a.sandbox.autoTrackValidated(NEW, 'analyse');
  assert.equal(r, true, 'nouveau setup accepté');
  const j = JSON.parse(a.sandbox.localStorage.getItem('smc_trades'));
  assert.ok(j.some((t) => t.status === 'refused'), 'ancien retiré');
  assert.ok(j.some((t) => t.status === 'pending'), 'nouveau en attente');
});

test('remplacement : position déjà ouverte → pertinent, nouveau écarté', async () => {
  const old = pendingTrade({ status: 'open', currentPrice: 1.105 });
  const a = buildApp({ storage: { smc_trades: JSON.stringify([old]) } });
  await a.flush();
  const r = await a.sandbox.autoTrackValidated(NEW, 'analyse');
  assert.equal(r, false, 'nouveau setup écarté : position ouverte non touchée');
  const j = JSON.parse(a.sandbox.localStorage.getItem('smc_trades'));
  assert.equal(j.filter((t) => t.status === 'open').length, 1, 'position ouverte conservée');
  assert.equal(j.filter((t) => t.status === 'pending').length, 0, 'aucun doublon créé');
});

test('remplacement : style différent → ancien actif bloquant, aucun doublon', async () => {
  const old = pendingTrade({ style: 'Scalping', currentPrice: 1.105 });
  const a = buildApp({ storage: { smc_trades: JSON.stringify([old]) } });
  await a.flush();
  const r = await a.sandbox.autoTrackValidated(NEW, 'analyse');
  assert.equal(r, false, 'nouveau setup écarté malgré un style différent');
  const j = JSON.parse(a.sandbox.localStorage.getItem('smc_trades'));
  assert.equal(j.filter((t) => t.status === 'pending').length, 1, 'une seule position reste active');
  assert.equal(j.filter((t) => t.status === 'pending')[0].style, 'Scalping');
});

test('remplacement : sens opposé sur le même instrument → ancien actif bloquant', async () => {
  const old = pendingTrade({ direction: 'sell', entry: 1.1, sl: 1.11, tp: 1.08, style: 'Intraday', currentPrice: 1.105 });
  const a = buildApp({ storage: { smc_trades: JSON.stringify([old]) } });
  await a.flush();
  const opposite = { ...NEW, signal: 'ACHAT', en: 1.12, sl: 1.11, tp: 1.14, style: 'Scalping' };
  const r = await a.sandbox.autoTrackValidated(opposite, 'analyse');
  assert.equal(r, false);
  const j = JSON.parse(a.sandbox.localStorage.getItem('smc_trades'));
  assert.equal(j.filter((t) => t.status === 'pending').length, 1);
});
