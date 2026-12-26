/* Tests de l'audit PASS/BLOCK du riskguard : raisons nommées, limites
   cumulatives du jour (perte du jour, nombre de trades), arrêt de
   sécurité, corrélation. audit() est sans effet de bord. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeRG(store, extra) {
  const sandbox = Object.assign({ console }, extra || {});
  sandbox.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-riskguard.js'), 'utf8'),
                  sandbox, { filename: 'smc-riskguard.js' });
  return sandbox.SMC_RISKGUARD;
}

const today = (h) => { const d = new Date(); d.setHours(h == null ? 10 : h, 0, 0, 0); return d.getTime(); };
const sig = { sym: 'EUR/USD', signal: 'ACHAT', en: 1.1, sl: 1.095, tp: 1.12 };

test('audit : PASS quand le journal est sain', async () => {
  const store = { smc_trades: JSON.stringify([{ capital: 1000, status: 'closed', pnl: { dollars: 5 }, closedAt: today(), openedAt: today() }]) };
  const RG = makeRG(store);
  const a = await RG.audit(sig);
  assert.ok(a.ok, JSON.stringify(a.blocks));
  assert.equal(a.blocks.length, 0);
});

test('audit : perte du jour CUMULATIVE ≥ limite → BLOCK daily_loss', async () => {
  const trades = [];
  for (let i = 0; i < 4; i++) trades.push({ capital: 1000, status: 'closed', pnl: { dollars: -6 }, closedAt: today(), openedAt: today() });
  const store = { smc_trades: JSON.stringify(trades), smc_risk: JSON.stringify({ risk: 1, dailyMaxPct: 2 }) };
  const RG = makeRG(store);
  const a = await RG.audit(sig);
  assert.equal(a.ok, false);
  const codes = a.blocks.map((b) => b.code);
  assert.ok(codes.includes('daily_loss'), 'codes : ' + codes.join(','));
  assert.ok(/-24\.00/.test(a.blocks.find((b) => b.code === 'daily_loss').why), 'perte cumulée dans la raison');
});

test('audit : quatre pertes de 4 € chacune passent une par une mais cassent la limite du jour', async () => {
  const trades = [];
  for (let i = 0; i < 4; i++) trades.push({ capital: 1000, status: 'closed', pnl: { dollars: -4 }, closedAt: today(), openedAt: today() });
  const store = { smc_trades: JSON.stringify(trades), smc_risk: JSON.stringify({ risk: 1, dailyMaxPct: 1 }) };
  const RG = makeRG(store);
  const a = await RG.audit(sig);
  assert.equal(a.ok, false, '-16 € ≥ 1 % de 1000 € (10 €) : bloqué CUMULATIVEMENT');
  assert.ok(a.blocks.some((b) => b.code === 'daily_loss'));
});

test('audit : nombre de trades du jour ≥ limite → BLOCK max_trades', async () => {
  const trades = [];
  for (let i = 0; i < 6; i++) trades.push({ capital: 1000, status: 'closed', pnl: { dollars: 1 }, closedAt: today() - 3600e3, openedAt: today() });
  const store = { smc_trades: JSON.stringify(trades) };
  const RG = makeRG(store);
  const a = await RG.audit(sig);
  assert.equal(a.ok, false);
  assert.ok(a.blocks.some((b) => b.code === 'max_trades'), JSON.stringify(a.blocks));
  const RG2 = makeRG(store, {});
  const b = await RG2.audit(sig, {});
  void b;
});

test('audit : limite de trades personnalisée depuis les réglages du garde-fou', async () => {
  const trades = [];
  for (let i = 0; i < 3; i++) trades.push({ capital: 1000, status: 'closed', pnl: { dollars: 1 }, openedAt: today() });
  const store = { smc_trades: JSON.stringify(trades), smc_riskguard: JSON.stringify({ maxTradesPerDay: 3 }) };
  const RG = makeRG(store);
  const a = await RG.audit(sig);
  assert.equal(a.ok, false);
  assert.ok(a.blocks.some((b) => b.code === 'max_trades' && /3/.test(b.why)));
});

test('audit : arrêt de sécurité actif → BLOCK drawdown_halt, sans effet de bord', async () => {
  const store = { smc_rg_halted: true, smc_trades: JSON.stringify([{ capital: 1000, status: 'closed', pnl: { dollars: 5 }, openedAt: today() }]) };
  const RG = makeRG(store);
  const a = await RG.audit(sig);
  assert.equal(a.ok, false);
  assert.ok(a.blocks.some((b) => b.code === 'drawdown_halt'));
  assert.equal(store.smc_rg_halted, true, 'audit ne modifie rien');
  assert.ok(!('smc_rg_hwm' in store), 'audit ne fixe pas le haut de compte');
});

test('audit : drawdown total ≥ limite → BLOCK drawdown_total + shouldHalt', async () => {
  const store = {
    smc_rg_hwm: 1000,
    smc_trades: JSON.stringify([{ capital: 1000, status: 'closed', pnl: { dollars: -150 }, closedAt: today(), openedAt: today() }]),
  };
  const RG = makeRG(store);
  const a = await RG.audit(sig);
  assert.equal(a.ok, false);
  const dd = a.blocks.find((b) => b.code === 'drawdown_total');
  assert.ok(dd, JSON.stringify(a.blocks));
  assert.equal(a.shouldHalt, true);
  assert.equal(store.smc_rg_halted, undefined, 'audit reste sans effet de bord');
});

test('audit : corrélation bloquante ajoutée aux raisons nommées', async () => {
  const store = { smc_trades: JSON.stringify([{ capital: 1000, status: 'closed', pnl: { dollars: 5 }, openedAt: today() }]) };
  const SMC_CORR = {
    cfg: () => ({}),
    exposureCheck: async () => ({ conflicts: [{ s: 'GBP/USD', dir: 'ACHAT', same: false, r: 0.91 }] }),
  };
  const RG = makeRG(store, { SMC_CORR });
  const a = await RG.audit(sig);
  assert.equal(a.ok, false);
  const corr = a.blocks.find((b) => b.code === 'correlated');
  assert.ok(corr, JSON.stringify(a.blocks));
  assert.ok(/GBP\/USD/.test(corr.why) && /0\.91/.test(corr.why));
});

test('audit : désactivé → PASS avec avertissement, journal vide → PASS avec avertissement', async () => {
  const RG = makeRG({}, {});
  const off = await RG.audit(sig);
  void off;
  const storeOff = { smc_riskguard: JSON.stringify({ enabled: false }) };
  const RGoff = makeRG(storeOff);
  const a = await RGoff.audit(sig);
  assert.ok(a.ok);
  assert.ok(a.warns.some((w) => w.code === 'disabled'));
  const b = await makeRG({}).audit(sig);
  assert.ok(b.ok);
  assert.ok(b.warns.some((w) => w.code === 'no_account'), JSON.stringify(b.warns));
});

test('UI : la carte Réglages expose le champ trades/jour', async () => {
  const { buildApp } = require('./helpers/app.js');
  const a = buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  assert.ok(a.doc.getElementById('rg-trades'), 'champ #rg-trades présent dans la carte garde-fous');
});
