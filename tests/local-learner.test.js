'use strict';

/* Test de l'IA locale (local-learner.js) : analyse déterministe du journal,
   seuils d'honnêteté (MIN_TOTAL / MIN_SAMPLE), propositions, persistance des
   décisions, et présence du panneau dans l'application bootée. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { buildApp } = require('./helpers/app.js');

/* ── Module chargé dans un sandbox isolé avec localStorage simulé ── */
function makeLearner(store) {
  const sandbox = {
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'local-learner.js'), 'utf8'),
                  sandbox, { filename: 'local-learner.js' });
  return sandbox.LOCAL_LEARNER;
}

function makeTrade(over) {
  return Object.assign({
    id: Math.random(), instrument: 'EUR/USD', direction: 'buy',
    entry: 1.1, sl: 1.095, tp: 1.11, size: '0.01', status: 'closed',
    closedAt: 1700000000000, exitPrice: 1.11, result: 'tp',
    pnl: { pips: 100, dollars: 10 }, R: 2, source: 'analyse', conf: 75, rr: 2,
  }, over);
}

test('aucun rapport sous 20 trades clôturés — données insuffisantes', () => {
  const L = makeLearner({});
  const trades = Array.from({ length: 15 }, (_, i) => makeTrade({ R: i % 2 ? 2 : -1 }));
  const rep = L.analyze(trades);
  assert.equal(rep.insufficient, true);
  assert.equal(rep.proposals.length, 0, 'aucune proposition inventée');
});

test('les BE et annulées sont exclus des scores', () => {
  const L = makeLearner({});
  const trades = [
    ...Array.from({ length: 25 }, () => makeTrade({ result: 'tp', R: 2 })),
    ...Array.from({ length: 30 }, () => makeTrade({ result: 'be' })),
    ...Array.from({ length: 10 }, () => makeTrade({ result: 'cancel', status: 'refused' })),
  ];
  const rep = L.analyze(trades);
  assert.equal(rep.scored, 25);
  assert.equal(rep.excluded.be, 30);
});

test('source perdante détectée : proposition avec statistiques', () => {
  const L = makeLearner({});
  const trades = [
    ...Array.from({ length: 35 }, () => makeTrade({ source: 'cascade', result: 'sl', R: -1 })),
    ...Array.from({ length: 35 }, () => makeTrade({ source: 'analyse', result: 'tp', R: 2 })),
  ];
  const rep = L.analyze(trades);
  const p = rep.proposals.find((x) => x.id === 'weak:source:cascade');
  assert.ok(p, 'proposition sur la source cascade');
  assert.match(p.stat, /35 trades/, 'statistique citée');
  assert.match(p.action, /walk-forward/, 'validation exigée');
  assert.equal(rep.dims.bySource.cascade.wr, 0);
});

test('dimension sous MIN_SAMPLE : échantillon insuffisant, pas de proposition', () => {
  const L = makeLearner({});
  const trades = [
    ...Array.from({ length: 40 }, () => makeTrade({ source: 'analyse', result: 'tp', R: 2 })),
    ...Array.from({ length: 10 }, () => makeTrade({ source: 'journal', result: 'sl', R: -1 })),
  ];
  const rep = L.analyze(trades);
  assert.equal(rep.dims.bySource.journal.insufficient, true);
  assert.equal(rep.proposals.find((x) => x.id === 'weak:source:journal'), undefined);
});

test('filtre de confiance proposé quand la tranche basse underperforme', () => {
  const L = makeLearner({});
  const trades = [
    ...Array.from({ length: 35 }, () => makeTrade({ conf: 55, result: 'sl', R: -1 })),
    ...Array.from({ length: 35 }, () => makeTrade({ conf: 85, result: 'tp', R: 2 })),
  ];
  const rep = L.analyze(trades);
  assert.ok(rep.proposals.find((x) => x.id === 'conf-filter'), 'proposition conf-filter');
});

test('TP trop ambitieux (R≥3) détecté', () => {
  const L = makeLearner({});
  const trades = [
    ...Array.from({ length: 35 }, () => makeTrade({ rr: 4, result: 'sl', R: -1 })),
    ...Array.from({ length: 35 }, () => makeTrade({ rr: 2, result: 'tp', R: 2 })),
  ];
  const rep = L.analyze(trades);
  assert.ok(rep.proposals.find((x) => x.id === 'rr-high'), 'proposition rr-high');
});

test('BE très fréquents : proposition de revoir les paliers', () => {
  const L = makeLearner({});
  const trades = [
    ...Array.from({ length: 25 }, () => makeTrade({ result: 'tp', R: 2 })),
    ...Array.from({ length: 25 }, () => makeTrade({ result: 'sl', R: -1 })),
    ...Array.from({ length: 40 }, () => makeTrade({ result: 'be' })),
  ];
  const rep = L.analyze(trades);
  assert.ok(rep.proposals.find((x) => x.id === 'be-heavy'), 'proposition be-heavy');
});

test('les décisions (retenir/écarter) persistent', () => {
  const store = {};
  const L = makeLearner(store);
  const trades = [
    ...Array.from({ length: 35 }, () => makeTrade({ source: 'cascade', result: 'sl', R: -1 })),
    ...Array.from({ length: 35 }, () => makeTrade({ source: 'analyse', result: 'tp', R: 2 })),
  ];
  L.remember(L.analyze(trades));
  L.setStatus('weak:source:cascade', 'kept');
  assert.equal(L.findings().find((x) => x.id === 'weak:source:cascade').status, 'kept');
  const L2 = makeLearner(store);
  assert.equal(L2.findings().length > 0, true, 'décisions relues depuis le store');
});

/* ── Présence dans l'application bootée (harnais complet) ── */
test('panneau IA locale : nav, panneau et bouton « Analyser » sans erreur de boot', async () => {
  const a = buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  assert.ok(a.sandbox.LOCAL_LEARNER, 'module LOCAL_LEARNER chargé');
  const nav = a.doc.querySelector('nav');
  const tabHandler = nav._listeners.click[0];
  tabHandler({ target: { closest: () => ({ dataset: { p: 'learner' } }) } });
  a.click('learner-run');
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur au clic : ' + a.bootErrors.join(' | '));
  const out = a.doc.getElementById('learner-out');
  assert.ok(out, 'conteneur du rapport présent');
  assert.match(out.innerHTML, /Données insuffisantes|proposition/i, 'rapport peint (journal vide → insuffisant)');
});

/* ═══ Apprentissage trade par trade + conclusion à chaque 100 trades ═══ */

function makeLearnSandbox() {
  const store = {};
  const L = makeLearner(store);
  return { L, store };
}

test('learnFromTrade : une leçon immédiate par trade, causes factuelles', () => {
  const { L } = makeLearnSandbox();
  const l1 = L.learnFromTrade(makeTrade({ id: 1, result: 'sl', conf: 55, rr: 3.2, entry: 100, sl: 99.8 }));
  assert.ok(l1, 'leçon produite');
  assert.equal(l1.outcome, 'sl');
  assert.ok(l1.causes.some((c) => c.includes('confiance faible')), 'cause confiance < 60 relevée');
  assert.ok(l1.causes.some((c) => c.includes('R/R ambitieux')), 'cause R/R ≥ 3 relevée');
  assert.ok(l1.causes.some((c) => c.includes('stop très serré')), 'cause stop < 0,25 % relevée');
  assert.ok(l1.note.includes('pas une certitude'), 'honnêteté : observation, pas certitude');
  const l2 = L.learnFromTrade(makeTrade({ id: 2, result: 'cancel' }));
  assert.equal(l2, null, 'les annulations ne produisent pas de leçon');
});

test('learnFromTrade : idempotent (un trade déjà vu n\'est pas recompté)', () => {
  const { L } = makeLearnSandbox();
  const t = makeTrade({ id: 7, result: 'tp', conf: 80 });
  L.learnFromTrade(t);
  L.learnFromTrade(t);
  L.learnFromTrade(t);
  assert.equal(L.evidence().n, 1);
  assert.equal(L.lessons().length, 1);
});

test('évidence : les backtests produisent une leçon mais sont exclus du compteur réel', () => {
  const { L } = makeLearnSandbox();
  L.learnFromTrade(makeTrade({ id: 1, result: 'tp', backtest: true }));
  assert.equal(L.lessons().length, 1);
  assert.equal(L.evidence().n, 0, 'théorique ≠ réel');
});

test('conclusion au 100ᵉ trade réel : hypothèses confirmées si l\'écart ≥ 15 points', () => {
  const { L } = makeLearnSandbox();
  for (let i = 0; i < 100; i++) {
    L.learnFromTrade(makeTrade({ id: 1000 + i, result: i < 70 ? 'sl' : 'tp', conf: 50, rr: 1 }));
  }
  const ev = L.evidence();
  assert.equal(ev.n, 100);
  assert.equal(L.milestones().length, 1, 'une conclusion à 100');
  const ms = L.milestones()[0];
  const h = ms.conclusions.find((c) => c.id === 'h_conf_low');
  assert.equal(h.state, 'confirmee', 'conf<60 → SL dans 70 % des cas : hypothèse confirmée');
  const f = JSON.parse(JSON.stringify(L.findings()));
  assert.ok(f.some((x) => x.id === 'conclusion:m1'), 'conclusion ajoutée aux propositions');
});

test('conclusion : hypothèse réfutée quand le contraire est observé', () => {
  const { L } = makeLearnSandbox();
  for (let i = 0; i < 100; i++) {
    L.learnFromTrade(makeTrade({ id: 2000 + i, result: i < 70 ? 'tp' : 'sl', conf: 50, rr: 1 }));
  }
  const ms = L.milestones()[0];
  const h = ms.conclusions.find((c) => c.id === 'h_conf_low');
  assert.equal(h.state, 'refusee', 'conf<60 → TP dans 70 % des cas : hypothèse réfutée');
});

test('échantillon insuffisant : hypothèse non conclue avant 30 observations', () => {
  const { L } = makeLearnSandbox();
  L.learnFromTrade(makeTrade({ id: 1, result: 'sl', conf: 50 }));
  const r = L.evaluateHypothesis(L.HYPOTHESES[0], L.evidence().hyp.h_conf_low);
  assert.equal(r.state, 'non_conclue');
});

test('progression affichée : prochaine conclusion dans 100 - n', () => {
  const { L } = makeLearnSandbox();
  for (let i = 0; i < 40; i++) L.learnFromTrade(makeTrade({ id: 3000 + i, result: 'tp', conf: 80 }));
  assert.equal(L.evidence().n, 40);
  assert.equal(L.MILESTONE_EVERY - (L.evidence().n % L.MILESTONE_EVERY), 60);
  assert.equal(L.milestones().length, 0, 'pas de conclusion avant 100');
});
