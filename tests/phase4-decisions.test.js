/* Tests des décisions Phase 4 (Domain Modeling) :
   D-001 — P&L converti en devise du compte à la clôture/affichage (champ « dollars »
           conservé pour compatibilité, tracé par pnl.currency) ;
   D-002 — tailles de contrat éditables par instrument (smc_contract_sizes,
           prioritaires sur les défauts). */

const assert = require('node:assert/strict');
const test = require('node:test');

function seedFx(store, rates) {
  store.smc_fx_rates = JSON.stringify({ ts: Date.now(), rates });
}

test('D-001 : pnlOf convertit le P&L en devise du compte (XAU/USD, compte EUR)', async () => {
  const { buildApp } = require('./helpers/app.js');
  const store = {};
  seedFx(store, { USD: 1.1 });
  const a = buildApp({ storage: store });
  a.flush();
  assert.deepEqual(a.bootErrors, []);
  const p = a.sandbox.pnlOf({ instrument: 'XAU/USD', direction: 'buy', entry: 2000, size: '1' }, 2010);
  const raw = 10 * 1 * 100;                 // 1000 USD
  assert.equal(p.dollars, +(raw / 1.1).toFixed(2), '1000 USD ≈ 909,09 EUR');
  assert.equal(p.currency, 'EUR', 'devise du compte tracée');
  assert.equal(p.pips, 1000, 'pips inchangés');
  const same = a.sandbox.pnlOf({ instrument: 'EUR/USD', direction: 'buy', entry: 1.1, size: '0.01' }, 1.1005);
  assert.equal(same.currency, 'EUR');
});

test('D-001 : fmtMoney affiche la devise du compte, plus un € codé en dur', async () => {
  const { buildApp } = require('./helpers/app.js');
  const a = buildApp({});
  a.flush();
  assert.ok(a.sandbox.fmtMoney(1.5).endsWith('€'), 'compte EUR → symbole €');
  const b = buildApp({ storage: { smc_account_currency: 'USD' } });
  b.flush();
  assert.ok(b.sandbox.fmtMoney(1.5).endsWith(' USD'), 'compte USD → suffixe USD');
});

test('D-002 : contractSize lit la table éditable, défauts sinon, entrée invalide ignorée', async () => {
  const { buildApp } = require('./helpers/app.js');
  const a = buildApp({ storage: { smc_contract_sizes: JSON.stringify({ 'VOLATILITY 75 INDEX': 1, 'XAU/USD': 10 }) } });
  a.flush();
  const cs = a.sandbox.contractSize;
  assert.equal(cs('volatility 75 index'), 1, 'table éditable (insensible à la casse)');
  assert.equal(cs('XAU/USD'), 10, 'table éditable prioritaire sur le défaut 100');
  assert.equal(cs('XAUUSD'), 100, 'symbole hors table → défaut XAU');
  assert.equal(cs('EURUSD'), 100000, 'forex → défaut');
  assert.equal(cs('US30'), 1, 'indice sans entrée éditable → défaut 1 (à vérifier chez le broker)');
  const b = buildApp({ storage: { smc_contract_sizes: JSON.stringify({ 'BAD/NAME': 0, 'OK/SYM': 5 }) } });
  b.flush();
  assert.equal(b.sandbox.contractSize('BAD/NAME'), 1, 'valeur ≤ 0 ignorée → défaut');
  assert.equal(b.sandbox.contractSize('OK/SYM'), 5);
});

test('D-002 : UI — la zone de saisie des tailles est pré-remplie et sauvegarde au bon format', async () => {
  const { buildApp } = require('./helpers/app.js');
  const store = { smc_contract_sizes: JSON.stringify({ 'US30': 2 }) };
  const a = buildApp({ storage: store });
  await a.flush();
  assert.deepEqual(a.bootErrors, []);
  const ta = a.doc.getElementById('f-cs');
  assert.ok(ta, 'textarea des tailles présente dans le formulaire');
  assert.equal(ta.value, 'US30=2', 'pré-remplie depuis la table existante');
  const save = a.doc.getElementById('f-cs-save');
  assert.ok(save, 'bouton Enregistrer présent');
  ta.value = 'VOLATILITY 75 INDEX=1\nxau/usd=10\nligne cassée\n';
  save.click();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(a.sandbox.localStorage.getItem('smc_contract_sizes'), JSON.stringify({ US30: 2 }), 'ligne invalide : sauvegarde annulée, table inchangée');
  ta.value = 'VOLATILITY 75 INDEX=1\nxau/usd=10\n';
  save.click();
  await new Promise((r) => setTimeout(r, 5));
  const saved = JSON.parse(a.sandbox.localStorage.getItem('smc_contract_sizes'));
  assert.deepEqual(saved, { 'VOLATILITY 75 INDEX': 1, 'XAU/USD': 10 }, 'lignes valides normalisées');
  const c = buildApp({ storage: { smc_contract_sizes: JSON.stringify(saved) } });
  await c.flush();
  assert.equal(c.sandbox.contractSize('XAU/USD'), 10, 'relecture après sauvegarde');
});
