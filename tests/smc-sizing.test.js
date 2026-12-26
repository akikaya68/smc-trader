/* Tests du dimensionnement de position (smc-sizing.js) : perte max,
   plafond de position, arrondi au pas de lot, refus francs (SL trop loin,
   R/R insuffisant), perte réelle au SL après arrondi. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeSizing() {
  const sandbox = { console };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-sizing.js'), 'utf8'),
                  sandbox, { filename: 'smc-sizing.js' });
  return sandbox.SMC_SIZING;
}

test('cas nominal : la perte au SL ne dépasse jamais la perte max', () => {
  const S = makeSizing();
  const r = S.size({ balance: 1000, riskPct: 1, entry: 1.1000, sl: 1.0950, tp: 1.1200, contractSize: 100000 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.riskAmount, 10);
  assert.ok(Math.abs(r.lots - 0.02) < 1e-9, 'taille exacte 0,02 lot : ' + r.lots);
  assert.ok(r.lossAtSl <= 10 + 1e-9, 'perte réelle ' + r.lossAtSl + ' ≤ 10 €');
  assert.equal(r.rr, 4);
  assert.ok(r.warns.length === 0, 'pas de plafond déclenché : ' + r.warns.join(','));
});

test('SL très serré : la taille est grande mais plafonnée par la limite de position', () => {
  const S = makeSizing();
  const r = S.size({ balance: 1000, riskPct: 1, entry: 100, sl: 99.9, tp: 102, contractSize: 1, maxPositionPct: 20 });
  assert.ok(r.ok);
  assert.ok(r.lots <= 1000 * 0.2 / 100 + 1e-9, 'plafond position 20 % respecté : ' + r.lots);
  assert.ok(r.warns.some((w) => /plafonnée/.test(w)), 'avertissement de plafond : ' + r.warns.join(','));
  assert.ok(r.lossAtSl <= 10 + 1e-9);
});

test('SL trop loin : refus franc, aucun lot proposé', () => {
  const S = makeSizing();
  const r = S.size({ balance: 100, riskPct: 0.1, entry: 100, sl: 10, contractSize: 1 });
  assert.equal(r.ok, false);
  assert.equal(r.lots, 0);
  assert.ok(/SL trop loin/.test(r.reasons.join(' ')), r.reasons.join(' '));
});

test('R/R sous minimum : refus quand minRR demandé, ignoré sans minRR', () => {
  const S = makeSizing();
  const opts = { balance: 1000, riskPct: 1, entry: 100, sl: 99, tp: 100.5, contractSize: 1 };
  const withMin = S.size(Object.assign({}, opts, { minRR: 2 }));
  assert.equal(withMin.ok, false, 'R/R 1,5 < 2 : refusé avec minRR');
  assert.ok(/R\/R/.test(withMin.reasons.join(' ')));
  const withoutMin = S.size(opts);
  assert.ok(withoutMin.ok, 'sans minRR : accepté (le journal reste libre)');
  assert.equal(withoutMin.rr, 0.5);
});

test('champs invalides : refus avec raison nommée', () => {
  const S = makeSizing();
  assert.equal(S.size({ balance: 0, riskPct: 1, entry: 100, sl: 99 }).ok, false);
  assert.ok(/capital/.test(S.size({ balance: 0, riskPct: 1, entry: 100, sl: 99 }).reasons.join(' ')));
  assert.ok(/risque/.test(S.size({ balance: 1000, riskPct: 0, entry: 100, sl: 99 }).reasons.join(' ')));
  assert.ok(/entrée/.test(S.size({ balance: 1000, riskPct: 1, entry: null, sl: 99 }).reasons.join(' ')));
  assert.ok(/SL/.test(S.size({ balance: 1000, riskPct: 1, entry: 100, sl: 100 }).reasons.join(' ')));
});

test('pas de lot : arrondi au plancher 0,01 et perte réelle recalculée', () => {
  const S = makeSizing();
  const r = S.size({ balance: 333, riskPct: 1, entry: 2000, sl: 1990, contractSize: 1, step: 0.01 });
  assert.ok(r.ok);
  assert.ok(Math.abs(r.lots * 100 - Math.round(r.lots * 100)) < 1e-6, 'multiples de 0,01 : ' + r.lots);
  assert.ok(r.lossAtSl <= 3.33 + 1e-9, 'perte ' + r.lossAtSl + ' ≤ 3,33 €');
  assert.ok(r.lossAtSl > 3.0, 'mais pas écrasée par un arrondi trop grossier');
});

test('vente : les distances sont symétriques (SL au-dessus)', () => {
  const S = makeSizing();
  const buy = S.size({ balance: 1000, riskPct: 2, entry: 100, sl: 99, contractSize: 1 });
  const sell = S.size({ balance: 1000, riskPct: 2, entry: 100, sl: 101, contractSize: 1 });
  assert.equal(buy.lots, sell.lots, 'même distance ⇒ même taille');
  assert.equal(sell.lossAtSl, buy.lossAtSl);
});

test('UI : le formulaire du journal affiche le lot plafonné et les refus', async () => {
  const { buildApp } = require('./helpers/app.js');
  const a = buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  const set = (id, v) => { a.doc.getElementById(id).value = v; };
  set('f-inst', 'EURUSD');
  set('f-cap', '1000'); set('f-risk', '1'); set('f-en', '1.1000'); set('f-sl', '1.0950');
  a.doc.getElementById('f-en')._listeners.input.forEach((f) => f({}));
  const hint = a.doc.getElementById('f-size').textContent;
  assert.ok(/taille 0\.02 lots/.test(hint), 'taille plafonnée/arrondie affichée : ' + hint);
  assert.ok(/perte au SL/.test(hint), 'perte réelle affichée : ' + hint);
  set('f-sl', '1.0000');
  a.doc.getElementById('f-sl')._listeners.input.forEach((f) => f({}));
  assert.ok(/⛔/.test(a.doc.getElementById('f-size').textContent), 'refus SL trop loin affiché');
});
