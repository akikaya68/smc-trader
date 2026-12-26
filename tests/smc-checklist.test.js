/* Tests de la check-list pré-trade (smc-checklist.js) : gate (verdict),
   règles par défaut/éditables, interrupteur, refus réel de « Enregistrer »
   sans check-list puis acceptation après cochage, reset après sauvegarde. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeCL(store, extra) {
  const sandbox = Object.assign({ console }, extra || {});
  sandbox.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-checklist.js'), 'utf8'),
                  sandbox, { filename: 'smc-checklist.js' });
  return sandbox.SMC_CHECKLIST;
}

test('gate : tout non coché → refus avec toutes les règles manquantes', () => {
  const CL = makeCL({});
  const g = CL.gate();
  assert.equal(g.ok, false);
  assert.equal(g.remaining, CL.DEFAULTS.length);
  assert.ok(g.missing[0].length > 5, 'chaque règle manquante est nommée');
});

test('règles : défauts sensés, édition persistée, rejet d\'une liste vide', () => {
  const store = {};
  const CL = makeCL(store);
  assert.ok(CL.rules().length >= 4, 'au moins 4 règles par défaut');
  assert.ok(CL.saveRules(['Règle A', 'Règle B', '   ']), 'blancs filtrés');
  assert.equal(store.smc_checklist_rules, JSON.stringify(['Règle A', 'Règle B']));
  assert.equal(CL.saveRules(['', '  ']), false, 'liste vide refusée');
  assert.equal(CL.rules().length, 2, 'les règles éditées font foi');
});

test('interrupteur : désactivée → PASS explicite, réactivable', () => {
  const store = {};
  const CL = makeCL(store);
  CL.setEnabled(false);
  const g = CL.gate();
  assert.equal(g.ok, true, 'désactivée : le refus disparaît');
  assert.equal(g.off, true, '…mais c\'est marqué explicitement');
  CL.setEnabled(true);
  assert.equal(CL.gate().ok, false);
});

function checkboxList(a) {
  const list = a.doc.getElementById('cl-list');
  const out = [];
  for (const lab of list.children) {
    for (const child of lab.children) if (child._listeners && child._listeners.click) out.push(child);
  }
  return out;
}

test('UI : la check-list est injectée dans le formulaire Nouvelle position', async () => {
  const { buildApp } = require('./helpers/app.js');
  const a = buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  assert.ok(a.doc.getElementById('cl-card'), 'carte #cl-card présente dans #form');
  assert.ok(checkboxList(a).length >= 4, 'cases à cocher construites (createElement)');
  assert.ok(a.doc.getElementById('cl-on') && a.doc.getElementById('cl-edit'), 'interrupteur + édition présents');
});

test('E2E : « Enregistrer » refusé sans check-list, accepté après cochage, reset ensuite', async () => {
  const { buildApp } = require('./helpers/app.js');
  const a = buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  const set = (id, v) => { a.doc.getElementById(id).value = v; };
  set('f-inst', 'EURUSD'); set('f-dir', 'buy'); set('f-en', '1.1000');
  set('f-sl', '1.0950'); set('f-tp', '1.1200'); set('f-cap', '1000'); set('f-risk', '1');
  a.doc.getElementById('f-save').click();
  assert.equal(JSON.parse(a.sandbox.localStorage.getItem('smc_trades') || '[]').length, 0,
               'refusé : check-list non cochée');
  for (const cb of checkboxList(a)) cb.checked = true;
  for (const cb of checkboxList(a)) cb._listeners.click.forEach((f) => f({}));
  a.doc.getElementById('f-save').click();
  const trades = JSON.parse(a.sandbox.localStorage.getItem('smc_trades') || '[]');
  assert.equal(trades.length, 1, 'accepté une fois la check-list cochée');
  const CL = a.sandbox.SMC_CHECKLIST;
  CL.reset();
  assert.equal(CL.gate().remaining, CL.rules().length, 'reset remet tout pour le prochain trade');
});
