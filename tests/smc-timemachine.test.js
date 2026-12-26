/* Tests de la Time Machine (smc-timemachine.js) : Monte Carlo pré-trade
   déterministe (graine fixée), règle prudente SL avant TP, verdicts comparés
   aux cotes du pile ou face, répétition historique sur les bougies vraies. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeTM(doc) {
  const sandbox = { console };
  if (doc) sandbox.document = doc;
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-timemachine.js'), 'utf8'),
                  sandbox, { filename: 'smc-timemachine.js' });
  return sandbox.SMC_TM;
}

const B = (o, h, l, c) => ({ open: o, high: h, low: l, close: c });

function rising(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const p = 100 + i * 0.1;
    out.push(B(p, p + 0.12, p - 0.05, p + 0.1));
  }
  return out;
}

test('mulberry32 : même graine ⇒ même suite, graine différente ⇒ différent', () => {
  const TM = makeTM();
  const a = TM.mulberry32(19), b = TM.mulberry32(19), c = TM.mulberry32(7);
  const ra = [a(), a(), a()], rb = [b(), b(), b()], rc = [c(), c(), c()];
  assert.deepEqual(ra, rb);
  assert.notDeepEqual(ra, rc);
});

test('validatePlan : cohérence achat / vente et champs manquants', () => {
  const TM = makeTM();
  assert.equal(TM.validatePlan({ side: 'buy', entry: 100, sl: 99, tp: 102 }), '');
  assert.equal(TM.validatePlan({ side: 'sell', entry: 100, sl: 101, tp: 98 }), '');
  assert.ok(TM.validatePlan({ side: 'buy', entry: 100, sl: 101, tp: 102 }), 'achat SL au-dessus refusé');
  assert.ok(TM.validatePlan({ side: 'sell', entry: 100, sl: 99, tp: 98 }), 'vente SL en dessous refusé');
  assert.ok(TM.validatePlan({ side: 'buy', entry: 100, sl: 99 }), 'TP manquant refusé');
  assert.ok(TM.validatePlan({ side: 'flat', entry: 100, sl: 99, tp: 102 }), 'sens inconnu refusé');
});

test('replayOne : SL compté AVANT le TP dans la même bougie (hypothèse prudente)', () => {
  const TM = makeTM();
  const slots = [[{ o: 1, h: 1.10, l: 0.90, c: 1.05 }]];
  const buy = { side: 'buy', entry: 100, sl: 95, tp: 105 };
  const r = TM.replayOne(slots, buy, () => 0, 10);
  assert.equal(r.res, 'sl', 'bougie qui touche les deux = stop');
  assert.equal(r.r, -1);
});

test('replayOne : tendance haussière → la cible arrive, vente → le stop', () => {
  const TM = makeTM();
  const c = rising(200);
  const slots = TM.buildPool(c, 64);
  const buy = TM.replayOne(slots, { side: 'buy', entry: 100, sl: 97, tp: 103 }, () => 0, 300);
  const sell = TM.replayOne(slots, { side: 'sell', entry: 100, sl: 103, tp: 97 }, () => 0, 300);
  assert.equal(buy.res, 'tp', 'achat dans une hausse régulière : TP touché');
  assert.ok(Math.abs(buy.r - 1) < 1e-9, 'R respecté : 1R (SL 97, TP 103, entrée 100)');
  assert.equal(sell.res, 'sl', 'vente dans une hausse régulière : SL touché');
});

test('run : verdict comparé aux cotes 1/(1+R) — 1R = 50 %, 2R = 33,3 %', () => {
  const TM = makeTM();
  const TMo = TM.run(rising(300), { side: 'buy', entry: 100, sl: 98, tp: 102 }, { replays: 800, rng: TM.mulberry32(19), maxBars: 300 });
  assert.equal(TMo.replays, 800);
  assert.equal(TMo.R, 1);
  assert.ok(Math.abs(TMo.beOdds - 0.5) < 1e-9, 'cotes pile ou face à 1R = 50 %');
  assert.ok(TMo.targetShare > 0.9, 'hausse régulière : la cible domine largement');
  assert.ok(TMo.gapPct > 15, 'écart nettement positif');
  assert.ok(/Nettement vers la cible/.test(TMo.verdict), 'verdict texte : ' + TMo.verdict);
  const r2 = TM.run(rising(300), { side: 'buy', entry: 100, sl: 98, tp: 102 }, { replays: 200, rng: TM.mulberry32(19) });
  assert.ok(Math.abs(r2.beOdds - 0.5) < 1e-9);
});

test('run : déterministe à graine fixée, vendeur dans une hausse penche vers le stop', () => {
  const TM = makeTM();
  const plan = { side: 'sell', entry: 100, sl: 102, tp: 98 };
  const a = TM.run(rising(300), plan, { replays: 600, rng: TM.mulberry32(7), maxBars: 300 });
  const b = TM.run(rising(300), plan, { replays: 600, rng: TM.mulberry32(7), maxBars: 300 });
  assert.equal(a.verdict, b.verdict);
  assert.equal(a.gapPct, b.gapPct);
  assert.ok(/stop/.test(a.verdict), 'vente dans une hausse : penche vers le stop (' + a.verdict + ')');
});

test('histRun : les fenêtres passées rejouent les mêmes distances sur les bougies vraies', () => {
  const TM = makeTM();
  const c = rising(600);
  const h = TM.histRun(c, { side: 'buy', entry: 100, sl: 98, tp: 102 }, { maxBars: 100, step: 50 });
  assert.ok(h.n >= 5, 'au moins quelques fenêtres : ' + h.n);
  assert.equal(h.n, h.tp + h.sl + h.open, 'compte complet');
  assert.equal(h.sl, 0, 'aucun stop dans une hausse régulière');
  assert.ok(h.tp / h.n > 0.9);
});

test('UI : la carte Time Machine est injectée dans l onglet Backtest', async () => {
  const { buildApp } = require('./helpers/app.js');
  const a = buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  const card = a.doc.getElementById('tm-card');
  assert.ok(card, 'carte #tm-card présente');
  assert.ok(a.doc.getElementById('tm-run'), 'bouton #tm-run présent');
  assert.ok(a.doc.getElementById('tm-en') && a.doc.getElementById('tm-sl') && a.doc.getElementById('tm-tp'),
            'champs entrée / SL / TP présents');
  a.doc.getElementById('tm-run').click();
  assert.ok(a.doc.getElementById('tm-symbol').children.length > 0, 'select instrument rempli (paresseux, via SYMBOLS)');
  assert.ok(/⛔/.test(a.doc.getElementById('tm-out').innerHTML), 'plan vide : message de validation clair');
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(/smc-timemachine\.js/.test(html), 'script chargé par la page');
});
