/* Tests des taux de change (smc-fx.js) : convention quoteCurrency, devise du
   compte persistée, taux croisés BCE depuis le cache, TTL 24 h, fallback
   explicite à taux 1 (pas de taux inventé), rafraîchissement injectable,
   et intégration avec SMC_SIZING (perte au SL convertie en devise du compte). */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeFX(store, extra) {
  const sandbox = Object.assign({ console }, extra || {});
  sandbox.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.setTimeout = () => 0;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-fx.js'), 'utf8'),
                  sandbox, { filename: 'smc-fx.js' });
  return sandbox.SMC_FX;
}

function seedCache(store, rates, ageMs) {
  store.smc_fx_rates = JSON.stringify({ ts: Date.now() - (ageMs || 0), rates });
}

test('quoteCurrency : convention BASE/QUOTE, sinon null', () => {
  const FX = makeFX({});
  assert.equal(FX.quoteCurrency('EUR/USD'), 'USD');
  assert.equal(FX.quoteCurrency(' xau/usd '), 'USD');
  assert.equal(FX.quoteCurrency('Volatility 75 Index'), null);
  assert.equal(FX.quoteCurrency(''), null);
  assert.equal(FX.quoteCurrency(null), null);
});

test('devise du compte : réglage persisté, défaut EUR, hors panier refusé', () => {
  const store = {};
  const FX = makeFX(store);
  assert.equal(FX.accountCurrency(), 'EUR', 'défaut EUR — jamais deviné depuis l’instrument');
  assert.equal(FX.setAccountCurrency('usd'), true);
  assert.equal(FX.accountCurrency(), 'USD');
  assert.equal(store.smc_account_currency, 'USD');
  assert.equal(FX.setAccountCurrency('BTC'), false, 'hors panier BCE refusé');
  assert.equal(FX.accountCurrency(), 'USD');
});

test('taux croisés : USD→GBP depuis le cache BCE, identique = 1, TTL expiré = fallback explicite', () => {
  const store = {};
  const FX = makeFX(store);
  seedCache(store, { USD: 1.08, GBP: 0.85 });
  const r = FX.rate('USD', 'GBP');
  assert.equal(r.available, true);
  assert.equal(r.source, 'cache');
  assert.equal(Math.round(r.rate * 1e6) / 1e6, Math.round((0.85 / 1.08) * 1e6) / 1e6, 'croix via EUR');
  assert.equal(FX.rate('EUR', 'EUR').rate, 1);
  assert.equal(FX.rate('EUR', 'EUR').available, true);
  seedCache(store, { USD: 1.08, GBP: 0.85 }, 25 * 3600 * 1000);
  const stale = FX.rate('USD', 'GBP');
  assert.equal(stale.available, false, 'cache > 24 h : pas de taux — pas d’invention');
  assert.equal(stale.rate, 1, '…mais taux 1 explicite (fallback)');
  assert.ok(stale.reason && stale.reason.length > 5);
});

test('honnêteté : devise hors panier BCE et cache absent → taux 1 + available:false', () => {
  const store = {};
  const FX = makeFX(store);
  const off = FX.rate('USD', 'BTC');
  assert.equal(off.available, false);
  assert.equal(off.rate, 1);
  assert.ok(/BTC/.test(off.reason));
  const none = FX.rate('USD', 'GBP');
  assert.equal(none.available, false, 'aucun cache → pas de taux');
  assert.ok(/télécharg/.test(none.reason));
});

test('refresh : taux injectables stockés en cache, erreur réseau silencieuse', async () => {
  const store = {};
  const FX = makeFX(store);
  const ok = await FX.refresh(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ date: '2026-12-26', rates: { USD: 1.05, GBP: 0.9 } }) }));
  assert.equal(ok, true);
  assert.equal(FX.rate('EUR', 'USD').rate, 1.05);
  const ko = await FX.refresh(() => Promise.reject(new Error('offline')));
  assert.equal(ko, false, 'hors ligne : pas d’exception, cache conservé');
  assert.equal(FX.rate('EUR', 'USD').rate, 1.05);
});

test('SMC_SIZING + devise : XAU/USD (quote USD) sur compte GBP convertit la perte au SL', () => {
  const store = {};
  const FX = makeFX(store);
  seedCache(store, { USD: 1.1, GBP: 0.88 });
  const sandbox = { console };
  sandbox.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-sizing.js'), 'utf8'),
                  sandbox, { filename: 'smc-sizing.js' });
  const SZ = sandbox.SMC_SIZING;
  const r = SZ.size({ balance: 1000, riskPct: 1, entry: 2000, sl: 1990, tp: 2030,
                      contractSize: 100, quoteCurrency: 'USD', accountCurrency: 'GBP', fx: FX });
  assert.equal(r.ok, true);
  assert.ok(r.fx && r.fx.from === 'USD' && r.fx.to === 'GBP', 'info de conversion tracée');
  assert.ok(r.fx.available, 'taux connu → conversion réelle');
  const riskPerLotGbp = 10 * 100 * (0.88 / 1.1);
  assert.equal(r.lossAtSl, +(r.lots * riskPerLotGbp).toFixed(2), 'perte au SL en GBP');
  assert.ok(r.lossAtSl <= 10.001, 'perte max respectée dans la devise du compte');
  const warn = SZ.size({ balance: 1000, riskPct: 1, entry: 2000, sl: 1990,
                         contractSize: 100, quoteCurrency: 'USD', accountCurrency: 'BTC', fx: FX });
  assert.ok(warn.warns.some((w) => /taux USD→BTC indisponible/.test(w)), 'devise hors panier → avertissement explicite, calcul à taux 1');
  const same = SZ.size({ balance: 1000, riskPct: 1, entry: 1.1, sl: 1.09, tp: 1.12,
                         contractSize: 100000, quoteCurrency: 'EUR', accountCurrency: 'EUR' });
  assert.equal(same.fx, undefined, 'même devise : aucune conversion, aucun champ fx');
});
