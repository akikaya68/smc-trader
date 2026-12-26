'use strict';

/* Test des boutons : charge l'application entière (harnais tests/helpers/app.js),
   installe des données Deriv déterministes, puis simule de vrais clics sur les
   boutons des onglets Analyse, Scan du marché et Journal, avec les traitements
   asynchrones menés à leur terme. À lancer avant chaque déploiement : tout
   bouton qui ne répond plus est intercepté ici. */

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildApp } = require('./helpers/app.js');

async function app() {
  const a = buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  a.sandbox.localStorage.setItem('smc_src', 'deriv');
  a.doc.getElementById('symbol').value = 'EUR/USD';
  a.doc.getElementById('mtf').value = 'h1m15';
  a.doc.getElementById('an-scope').value = 'one';
  return a;
}

test('bouton « Analyser » (#analyze) : runAnalysis produit une analyse et la cascade peint sa carte', async () => {
  const a = await app();
  a.click('analyze');
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur pendant l\'analyse : ' + a.bootErrors.join(' | '));
  assert.ok(a.sandbox.lastAnalysis, 'window.lastAnalysis rempli par le bouton Analyser');
  assert.equal(a.sandbox.lastAnalysis.sym, 'EUR/USD');
  const out = a.doc.getElementById('cascade-out');
  assert.ok(out, 'carte cascade créée');
  assert.ok(out.innerHTML.length > 0, 'carte cascade peinte après l\'analyse');
  assert.ok(typeof a.sandbox.lastAnalysis.conf === 'number', 'confiance numérique dans lastAnalysis');
});

test('bouton « 🌐 Relancer la cascade » (#cascade-run) : la cascade se termine sans erreur', async () => {
  const a = await app();
  a.click('cascade-run');
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur pendant la cascade : ' + a.bootErrors.join(' | '));
});

test('recherche auto : active dès le démarrage, « ⏹ Arrêter / ▶️ Démarrer » bascule', async () => {
  const a = await app();
  assert.equal(a.sandbox.anAutoRunning(), true, 'recherche auto démarrée automatiquement au chargement');
  assert.match(a.doc.getElementById('an-scan-state').textContent, /Actif/, 'état peint : Actif dès le boot');
  a.click('an-scan-toggle');
  assert.equal(a.sandbox.anAutoRunning(), false, 'recherche auto arrêtée après clic sur Arrêter');
  a.click('an-scan-toggle');
  assert.equal(a.sandbox.anAutoRunning(), true, 'recherche auto relancée après clic sur Démarrer');
});

test('scan en mode cascade : runBatchAnalysis analyse chaque instrument dans les 3 styles et journalise les setups', async () => {
  const a = await app();
  a.doc.getElementById('an-scan-mode').value = 'cascade';
  await a.sandbox.runBatchAnalysis(['EUR/USD']);
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur pendant le scan cascade : ' + a.bootErrors.join(' | '));
  const table = a.doc.getElementById('an-batch').innerHTML;
  assert.match(table, /Instrument/, 'tableau des résultats peint');
  if (table.includes('✅ journal')) {
    const trades = JSON.parse(a.sandbox.localStorage.getItem('smc_trades') || '[]');
    assert.ok(trades.length >= 1, 'setup validé tracé au journal');
    assert.ok(trades.some((t) => t.style && /Tendance de fond|Swing|Intraday|Scalping/.test(t.style)), 'type de trade porté par l\'entrée du journal');
  }
});

test('scan en mode classique : runBatchAnalysis conserve le comportement historique', async () => {
  const a = await app();
  a.doc.getElementById('an-scan-mode').value = 'classic';
  await a.sandbox.runBatchAnalysis(['EUR/USD']);
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur pendant le scan classique : ' + a.bootErrors.join(' | '));
  assert.match(a.doc.getElementById('an-batch').innerHTML, /Instrument/, 'tableau des résultats peint');
});

test('suivi auto : un setup validé entre au journal comme position suivie, sans clic de validation', async () => {
  const a = await app();
  a.doc.getElementById('an-scan-mode').value = 'cascade';
  await a.sandbox.runBatchAnalysis(['EUR/USD']);
  await a.flush();
  const table = a.doc.getElementById('an-batch').innerHTML;
  if (!table.includes('✅ journal')) return; // aucun setup validé sur ces données : rien à affirmer
  const trades = JSON.parse(a.sandbox.localStorage.getItem('smc_trades') || '[]');
  const tracked = trades.filter((t) => t.status === 'pending' || t.status === 'open');
  assert.ok(tracked.length >= 1, 'position suivie créée automatiquement (sans « Valider et suivre »)');
  assert.ok(tracked.every((t) => t.style && /Tendance de fond|Intraday|Scalping/.test(t.style)), 'type de trade porté');
  assert.ok(tracked.some((t) => t.source === 'analyse-lot'), 'source tracée : analyse-lot');
});

test('suivi auto : relancer le scan ne crée pas de doublon de position', async () => {
  const a = await app();
  a.doc.getElementById('an-scan-mode').value = 'cascade';
  await a.sandbox.runBatchAnalysis(['EUR/USD']);
  await a.flush();
  await a.sandbox.runBatchAnalysis(['EUR/USD']);
  await a.flush();
  const trades = JSON.parse(a.sandbox.localStorage.getItem('smc_trades') || '[]');
  const active = trades.filter((t) => t.status === 'pending' || t.status === 'open');
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const x = active[i], y = active[j];
      const same = x.instrument === y.instrument && x.direction === y.direction
        && Math.abs((+x.entry || 0) - (+y.entry || 0)) <= Math.max(Math.abs(+x.entry || 1), 1) * 0.002;
      assert.ok(!same, 'pas de doublon : ' + x.instrument + ' ' + x.direction + ' ' + x.entry);
    }
  }
});

test('suivi auto : interrupteur décoché → les setups validés restent de simples signaux à valider soi-même', async () => {
  const a = await app();
  a.sandbox.localStorage.setItem('smc_auto_track', '0');
  a.doc.getElementById('an-scan-mode').value = 'classic';
  await a.sandbox.runBatchAnalysis(['EUR/USD']);
  await a.flush();
  const trades = JSON.parse(a.sandbox.localStorage.getItem('smc_trades') || '[]');
  assert.ok(!trades.some((t) => (t.status === 'pending' || t.status === 'open') && t.source === 'analyse-lot'), 'aucune position créée automatiquement');
});

test('walk-forward : sélection Mode/Instrument comme le backtest et cascade 3 styles de bout en bout', async () => {
  const a = await app();
  assert.ok(a.doc.getElementById('wf-scope'), 'sélecteur Mode présent (comme le backtest)');
  const symSel = a.doc.getElementById('wf-symbol');
  assert.ok(symSel, 'champ Instrument présent (liste déroulante, plus de champ texte à virgules)');
  assert.match(symSel.innerHTML, /EUR\/USD/, 'liste d\'instruments remplie depuis le catalogue');
  assert.match(a.doc.getElementById('wf-family').innerHTML, /Forex|Crypto|Synthétiques/, 'liste des familles remplie');
  assert.ok(a.doc.getElementById('wf-groups'), 'groupe de cases à cocher présent pour la sélection libre');
  a.doc.getElementById('wf-symbol').value = 'EUR/USD';
  a.doc.getElementById('wf-scope').value = 'single';
  a.click('wf-run');
  await a.flush();
  const out = a.doc.getElementById('wf-out').innerHTML;
  assert.match(out, /Cascade/, 'résumé cascade affiché');
  assert.match(out, /Tendance de fond/, 'verdict Tendance de fond affiché');
  assert.match(out, /Scalping/, 'verdict Scalping affiché');
  assert.deepEqual(a.bootErrors, [], 'aucune erreur pendant le walk-forward cascade : ' + a.bootErrors.join(' | '));
});

test('journal : « ✅ Valider et suivre » transforme un signal en position suivie', async () => {
  const a = await app();
  a.sandbox.localStorage.setItem('smc_trades', JSON.stringify([{
    id: 'sig-btn-1', status: 'signal', instrument: 'EUR/USD', direction: 'buy',
    entry: 1.1, sl: 1.09, tp: 1.12, conf: 70, rr: 2, source: 'scan', openedAt: Date.now(),
  }]));
  await a.sandbox.jSendSignal('sig-btn-1');
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur pendant la validation : ' + a.bootErrors.join(' | '));
  const trades = JSON.parse(a.sandbox.localStorage.getItem('smc_trades'));
  assert.ok(trades.some((t) => t.status === 'pending' && t.instrument === 'EUR/USD'), 'position en attente créée par le bouton');
});

test('journal : « 🗑 Retirer » enlève une position en attente', async () => {
  const a = await app();
  a.sandbox.localStorage.setItem('smc_trades', JSON.stringify([{
    id: 'pend-btn-1', status: 'pending', instrument: 'EUR/USD', direction: 'buy',
    entry: 1.1, sl: 1.09, tp: 1.12, conf: 70, rr: 2, source: 'scan', openedAt: Date.now(),
  }]));
  a.sandbox.jDropPending('pend-btn-1');
  await a.flush();
  const trades = JSON.parse(a.sandbox.localStorage.getItem('smc_trades'));
  assert.ok(!trades.some((t) => String(t.id) === 'pend-btn-1'), 'position en attente retirée');
});

test('calculateur : onglet retiré, moteur conservé et calcul silencieux en arrière-plan', async () => {
  const a = await app();
  const navBtns = [...a.doc.querySelectorAll('nav button')].map((b) => b.dataset.p);
  assert.ok(!navBtns.includes('calc'), 'plus de bouton Calculateur dans la navigation : ' + navBtns.join(','));
  const panel = a.doc.getElementById('p-calc');
  assert.ok(panel, 'le moteur du calculateur reste chargé (arrière-plan)');
  assert.ok(panel.hidden, 'le panneau Calculateur est masqué');
  const sig = { sym: 'EUR/USD', signal: 'ACHAT', en: 1.1, sl: 1.09, tp: 1.12 };
  const r = await a.sandbox.bgCalcForSignal(sig);
  assert.ok(r && r.engine === 'local', 'calcul local silencieux (I-2 : plus de réseau) : ' + JSON.stringify(r));
  const bad = await a.sandbox.bgCalcForSignal({ sym: 'EUR/USD', signal: 'ACHAT', en: 0, sl: 0 });
  assert.ok(bad === null, 'entrée invalide renvoyée en null silencieux, sans exception');
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur au démarrage ni pendant le calcul : ' + a.bootErrors.join(' | '));
});

test('suivi auto : le calcul d arrière-plan ne bloque jamais la création de position', async () => {
  const a = await app();
  const before = JSON.parse(a.sandbox.localStorage.getItem('smc_trades') || '[]');
  a.sandbox.autoTrackValidated({ sym: 'EUR/USD', signal: 'ACHAT', en: 1.1, sl: 1.09, tp: 1.12, conf: 70, rr: 2 }, 'test');
  await a.flush();
  const after = JSON.parse(a.sandbox.localStorage.getItem('smc_trades') || '[]');
  assert.ok(after.length > before.length, 'position créée malgré l échec du calcul externe');
  assert.deepEqual(a.bootErrors, [], 'aucune erreur : ' + a.bootErrors.join(' | '));
});
