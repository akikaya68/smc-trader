/* Tests des instincts de l'IA locale (local-instincts.js) : format instinct
   inspiré d'ECC — règle { trigger, action, confidence }, confiance = réussite
   lissée de Laplace recalculée sur les trades RÉELS du journal, échantillon
   insuffisant sous MIN_N, idempotence, exclusion des backtests/annulées,
   BE neutres, avis informatif (jamais un blocage), reset. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeLI(store) {
  const sandbox = { console };
  sandbox.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'local-instincts.js'), 'utf8'),
                  sandbox, { filename: 'local-instincts.js' });
  return sandbox.LOCAL_INSTINCTS;
}

let seq = 0;
function trade(over) {
  return Object.assign({
    id: 't' + (++seq), status: 'closed', result: 'sl', backtest: false,
    instrument: 'EUR/USD', direction: 'buy', conf: 55, rr: 2,
    entry: 1.1, sl: 1.09, exitPrice: 1.09,
  }, over || {});
}

test('confiance : lissage de Laplace, jamais 0 % ni 100 %', () => {
  const LI = makeLI({});
  assert.equal(LI.confidenceOf({ n: 0, wins: 0 }), 50, 'aucune donnée → 50 % (neutre)');
  assert.equal(LI.confidenceOf({ n: 10, wins: 0 }), 8.33, '10 pertes → proche de 0 mais pas 0');
  assert.equal(LI.confidenceOf({ n: 10, wins: 10 }), 91.67, '10 gains → proche de 100 mais pas 100');
});

test('apprentissage : les trades réels nourrissent les 4 dimensions, idempotent', () => {
  const store = {};
  const LI = makeLI(store);
  const trades = [trade({ result: 'tp', exitPrice: 1.12, id: 'a1' }), trade({ id: 'a2' })];
  LI.learnFromTrades(trades);
  const list = LI.all();
  const inst = list.find((i) => i.kind === 'instrument' && i.key === 'EUR/USD');
  assert.equal(inst.n, 2, '2 trades réels comptés');
  assert.equal(inst.wins, 1);
  assert.equal(inst.losses, 1);
  assert.equal(list.find((i) => i.kind === 'direction' && i.key === 'buy').n, 2);
  assert.equal(list.find((i) => i.kind === 'conf' && i.key === '<60').n, 2);
  assert.equal(list.find((i) => i.kind === 'rr' && i.key === '1.5-3').n, 2);
  assert.equal(list.find((i) => i.kind === 'rr' && i.key === '1.5-3').sumR, 1, 'R = +2 (tp) et −1 (sl)');
  LI.learnFromTrades(trades);
  assert.equal(LI.all().find((i) => i.kind === 'instrument' && i.key === 'EUR/USD').n, 2, 'rejouer les mêmes trades ne compte pas deux fois');
});

test('honnêteté : backtests exclus, annulées/ouvertes ignorées, BE neutre', () => {
  const LI = makeLI({});
  LI.learnFromTrades([
    trade({ id: 'b1', backtest: true, result: 'tp' }),
    trade({ id: 'b2', result: 'cancel' }),
    trade({ id: 'b3', status: 'open', result: 'tp' }),
    trade({ id: 'b4', result: 'be' }),
    trade({ id: 'b5', instrument: 'XAU/USD', result: 'be' }),
  ]);
  const inst = LI.all().find((i) => i.kind === 'instrument' && i.key === 'EUR/USD');
  assert.equal(inst.n, 1, 'seul le BE réel est compté');
  assert.equal(inst.wins, 0, 'BE = ni gain ni perte');
  assert.equal(inst.be, 1);
  assert.ok(!LI.all().some((i) => i.key === 'XAU/USD') === false || LI.all().find((i) => i.key === 'XAU/USD').n === 1, 'XAU/USD appris aussi');
});

test('échantillon insuffisant : sous 10 trades réels, un instinct n’influence pas apply()', () => {
  const LI = makeLI({});
  const trades = [];
  for (let i = 0; i < 9; i++) trades.push(trade({ id: 's' + i, instrument: 'XAU/USD', result: 'sl' }));
  LI.learnFromTrades(trades);
  const inst = LI.all().find((i) => i.kind === 'instrument' && i.key === 'XAU/USD');
  assert.equal(inst.n, 9);
  assert.equal(inst.status, 'insuffisant');
  const r = LI.apply(trade({ instrument: 'XAU/USD' }));
  assert.equal(r.matched.filter((m) => m.kind === 'instrument').length, 0, 'pas de conseil d’un instinct insuffisant');
  trades.push(trade({ id: 's9', instrument: 'XAU/USD', result: 'sl' }));
  LI.learnFromTrades(trades);
  assert.equal(LI.all().find((i) => i.kind === 'instrument' && i.key === 'XAU/USD').status, 'actif');
  const r2 = LI.apply(trade({ instrument: 'XAU/USD' }));
  assert.ok(r2.matched.some((m) => m.kind === 'instrument' && m.key === 'XAU/USD'));
  assert.ok(/Vigilance renforcée/.test(r2.advice), '9 pertes réelles + 1 BE neutre → vigilance');
});

test('apply() : avis informatif, jamais un blocage — favorable, mitigé, aucun instinct', () => {
  const LI = makeLI({});
  const trades = [];
  for (let i = 0; i < 12; i++) trades.push(trade({ id: 'g' + i, instrument: 'XAU/USD', result: 'tp', exitPrice: 1.12 }));
  for (let i = 0; i < 6; i++) trades.push(trade({ id: 'h' + i, instrument: 'GBP/USD', result: 'tp', exitPrice: 1.12 }));
  for (let i = 6; i < 12; i++) trades.push(trade({ id: 'h' + i, instrument: 'GBP/USD', result: 'sl' }));
  LI.learnFromTrades(trades);
  const good = LI.apply(trade({ instrument: 'XAU/USD' }));
  assert.ok(good.matched.some((m) => m.kind === 'instrument' && m.key === 'XAU/USD'));
  assert.ok(/favorable/i.test(good.advice), '12/12 gains → contexte favorable');
  const mid = LI.apply(trade({ instrument: 'GBP/USD' }));
  assert.ok(/mitigés/i.test(mid.advice), '10 gains/10 neutres-ish → mitigé');
  const none = LI.apply(trade({ instrument: 'USD/JPY', direction: 'sell', conf: 85, rr: 4 }));
  assert.ok(none.matched.every((m) => m.kind !== 'instrument' || m.key !== 'USD/JPY'));
  assert.ok(/ne conclut rien|Aucun/.test(none.advice), 'aucun instinct actif → leçon d’honnêteté, pas d’invention');
});

test('reset : tout efface et repart de zéro', () => {
  const LI = makeLI({});
  LI.learnFromTrades([trade({ id: 'r1' })]);
  assert.ok(LI.all().length > 0);
  LI.reset();
  assert.equal(LI.all().length, 0);
  LI.learnFromTrades([trade({ id: 'r1' })]);
  assert.equal(LI.all().length, 4, 'après reset, le trade est réappris');
});

test('tri : les instincts les plus défavorables en premier (les plus utiles)', () => {
  const LI = makeLI({});
  const trades = [];
  for (let i = 0; i < 10; i++) trades.push(trade({ id: 'x' + i, instrument: 'XAU/USD', result: 'sl' }));
  for (let i = 0; i < 10; i++) trades.push(trade({ id: 'y' + i, instrument: 'GBP/USD', result: 'tp', exitPrice: 1.12 }));
  LI.learnFromTrades(trades);
  const list = LI.all().filter((i) => i.kind === 'instrument');
  assert.equal(list[0].key, 'XAU/USD', 'le pire instinct d’abord');
  assert.equal(list[1].key, 'GBP/USD');
});

test('UI : la carte instincts s’injecte dans l’onglet IA locale, boutons fonctionnels, aucun bootError', async () => {
  const { buildApp } = require('./helpers/app.js');
  const a = buildApp();
  a.flush();
  assert.deepEqual(a.bootErrors, []);
  assert.ok(a.doc.getElementById('instincts-card'), 'carte 🧬 injectée dans p-learner');
  assert.ok(a.doc.getElementById('instincts-run'));
  assert.ok(a.doc.getElementById('instincts-out'));
  a.doc.getElementById('instincts-run').click();
  await new Promise((r) => setTimeout(r, 5));
  const out = a.doc.getElementById('instincts-out');
  assert.ok(/instinct\(s\)/.test(out.innerHTML), 'le rendu affiche le compte d’instincts');
  a.doc.getElementById('instincts-reset').click();
  assert.ok(/effacés/.test(a.doc.getElementById('instincts-out').innerHTML), 'reset peint le message d’effacement');
});
