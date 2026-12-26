/* Tests de l'audit de cohérence : le calculateur en arrière-plan utilise la
   devise du compte (plus de USD codé en dur), la devise du calculateur est
   persistée, et l'export/import des réglages couvre les nouvelles clés. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

test('statique : plus de devise de compte codée en dur, CONFIG_KEYS couvre les devises et la check-list', () => {
  assert.ok(!/account_currency:'USD'/.test(html), 'bgCalcForSignal ne doit plus forcer USD');
  const m = html.match(/const CONFIG_KEYS=\[([^\]]+)\]/);
  assert.ok(m, 'CONFIG_KEYS définie');
  for (const k of ['smc_account_currency', 'smc_calc_cur', 'smc_checklist_rules', 'smc_checklist_on']) {
    assert.ok(m[1].includes("'" + k + "'"), 'CONFIG_KEYS inclut ' + k);
  }
});

test('calculateur : devise persistée, défaut = devise du compte (SMC_FX)', async () => {
  const { buildApp } = require('./helpers/app.js');
  const a = buildApp({ storage: { smc_calc_cur: 'GBP' } });
  a.flush();
  assert.deepEqual(a.bootErrors, []);
  a.sandbox.initCalc();
  assert.equal(a.doc.getElementById('cal-cur').value, 'GBP', 'devise enregistrée restaurée');
  const b = buildApp({});
  b.flush();
  b.sandbox.initCalc();
  assert.equal(b.doc.getElementById('cal-cur').value, 'EUR', 'défaut = devise du compte (EUR)');
});

test('bgCalcForSignal : la perte est exprimée dans la devise du compte (I-2 : moteur local unique)', async () => {
  const { buildApp } = require('./helpers/app.js');
  const a = buildApp({});
  a.flush();
  const sb = a.sandbox;
  const r = await sb.bgCalcForSignal({ sym: 'EUR/USD', signal: 'ACHAT', en: 1.1, sl: 1.09, tp: 1.12 });
  assert.ok(r && r.lot > 0, 'calcul effectué');
  assert.equal(r.lossCurrency, sb.SMC_FX.accountCurrency(), 'devise du compte (défaut app EUR), pas USD');
  assert.equal(r.engine, 'local', 'moteur unique SMC_SIZING');
  const b = buildApp({ storage: { smc_account_currency: 'USD' } });
  b.flush();
  const r2 = await b.sandbox.bgCalcForSignal({ sym: 'EUR/USD', signal: 'ACHAT', en: 1.1, sl: 1.09, tp: 1.12 });
  assert.equal(r2.lossCurrency, 'USD', 'devise du compte enregistrée suivie');
});
