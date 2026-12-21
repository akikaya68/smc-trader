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

test('conclusion au 100ᵉ trade : test z confirme l\'hypothèse (groupe vs groupe contrôle)', () => {
  const { L } = makeLearnSandbox();
  let id = 1000;
  for (let i = 0; i < 60; i++) L.learnFromTrade(makeTrade({ id: id++, result: i < 48 ? 'sl' : 'tp', conf: 50, rr: 1 }));
  for (let i = 0; i < 40; i++) L.learnFromTrade(makeTrade({ id: id++, result: i < 8 ? 'sl' : 'tp', conf: 80, rr: 1 }));
  const ev = L.evidence();
  assert.equal(ev.n, 100);
  assert.equal(ev.out.sl, 56, 'issues globales comptées (48+8 SL)');
  assert.equal(L.milestones().length, 1, 'une conclusion à 100');
  const h = L.milestones()[0].conclusions.find((c) => c.id === 'h_conf_low');
  assert.equal(h.state, 'confirmee', 'groupe 80 % SL vs global 56 % : z ≈ 2,37 ≥ 2 (p < 0,05)');
  assert.match(h.detail, /z=/, 'détail chiffré avec z');
  const f = JSON.parse(JSON.stringify(L.findings()));
  assert.ok(f.some((x) => x.id === 'conclusion:m1'), 'conclusion ajoutée aux propositions');
});

test('conclusion : hypothèse réfutée quand le groupe fait significativement moins bien', () => {
  const { L } = makeLearnSandbox();
  let id = 2000;
  for (let i = 0; i < 60; i++) L.learnFromTrade(makeTrade({ id: id++, result: i < 12 ? 'sl' : 'tp', conf: 50, rr: 1 }));
  for (let i = 0; i < 40; i++) L.learnFromTrade(makeTrade({ id: id++, result: i < 32 ? 'sl' : 'tp', conf: 80, rr: 1 }));
  const h = L.milestones()[0].conclusions.find((c) => c.id === 'h_conf_low');
  assert.equal(h.state, 'refusee', 'groupe 20 % SL vs global 44 % : z ≈ -2,37 ≤ -2');
});

test('conclusion honnête : groupe identique au global → non conclue (z = 0)', () => {
  const { L } = makeLearnSandbox();
  for (let i = 0; i < 100; i++) {
    L.learnFromTrade(makeTrade({ id: 2500 + i, result: i < 70 ? 'sl' : 'tp', conf: 50, rr: 1 }));
  }
  const h = L.milestones()[0].conclusions.find((c) => c.id === 'h_conf_low');
  assert.equal(h.state, 'non_conclue', 'groupe == global : aucune hypothèse confirmable sans groupe de contrôle');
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

/* ═══ Conseil des agents (multi-agents, inspiré des architectures locales type Voanh) ═══ */

test('council : journal vide → tous les agents refusent de conclure (traçabilité n=0)', () => {
  const { L } = makeLearnSandbox();
  const c = L.council([]);
  assert.equal(c.agents.length, 4, 'quatre agents');
  for (const a of c.agents) assert.equal(a.verdict, 'insuffisant', a.id + ' refuse sans données');
  assert.match(c.summary, /aucune conclusion inventée/);
});

test('council : agents Historique/Risque/Régime produisent des verdicts traçables', () => {
  const { L } = makeLearnSandbox();
  const trades = [];
  for (let i = 0; i < 30; i++) trades.push(makeTrade({ id: 5000 + i, instrument: 'EUR/USD', result: i < 15 ? 'tp' : 'sl', R: i < 15 ? 2 : -1, rr: 2, entry: 1.1, sl: 1.095 }));
  const c = L.council(trades);
  const hist = c.agents.find((a) => a.id === 'historique');
  assert.equal(hist.verdict, 'info');
  assert.match(hist.detail, /EUR\/USD : 30 trades, WR 50 %/, 'effectifs cités');
  const risk = c.agents.find((a) => a.id === 'risque');
  assert.match(risk.detail, /n=30/, 'R réalisé vs planifié avec effectif');
  const reg = c.agents.find((a) => a.id === 'regime');
  assert.equal(reg.verdict, 'info');
  assert.match(reg.detail, /régime stable/);
  assert.match(c.summary, /les agents observent, ils ne prédisent pas/);
});

test('council : Agent Risque alerte quand le R réalisé est très inférieur au plan', () => {
  const { L } = makeLearnSandbox();
  const trades = [];
  for (let i = 0; i < 25; i++) trades.push(makeTrade({ id: 6000 + i, result: 'sl', R: -1, rr: 3, entry: 1.1, sl: 1.095 }));
  const risk = L.council(trades).agents.find((a) => a.id === 'risque');
  assert.equal(risk.verdict, 'warn', 'R moyen -1 vs plan 3 → alerte');
});

test('council : Agent Régime alerte sur un changement de volatilité', () => {
  const { L } = makeLearnSandbox();
  const trades = [];
  for (let i = 0; i < 30; i++) {
    const wide = i >= 15;
    trades.push(makeTrade({ id: 7000 + i, result: 'sl', entry: 100, sl: wide ? 95 : 99.8 }));
  }
  const reg = L.council(trades).agents.find((a) => a.id === 'regime');
  assert.equal(reg.verdict, 'warn', 'stops 5 % vs 0,2 % → volatilité en hausse');
});

test('council : Agent Mémoire reflète les conclusions du jalonnement', () => {
  const { L } = makeLearnSandbox();
  let mem = L.council([]).agents.find((a) => a.id === 'memoire');
  assert.equal(mem.verdict, 'insuffisant', 'pas de conclusion avant 100 trades réels');
  let id = 8000;
  for (let i = 0; i < 60; i++) L.learnFromTrade(makeTrade({ id: id++, result: i < 48 ? 'sl' : 'tp', conf: 50, rr: 1 }));
  for (let i = 0; i < 40; i++) L.learnFromTrade(makeTrade({ id: id++, result: i < 8 ? 'sl' : 'tp', conf: 80, rr: 1 }));
  mem = L.council([]).agents.find((a) => a.id === 'memoire');
  assert.equal(mem.verdict, 'warn', 'h_conf_low confirmée par test z → l\'agent mémoire le rapporte');
  assert.match(mem.detail, /confirmée\(s\) h_conf_low/);
});
