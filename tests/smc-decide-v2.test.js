/* Tests du Final Decision Engine v2 (smc-decide-v2.js) : priorité des
   statuts CDC §20, confiance décisionnelle, journalisation, validation
   humaine, carte UI Decision Center. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeD2(store, extra) {
  const sandbox = Object.assign({ console, setTimeout }, extra || {});
  sandbox.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.document = undefined;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-decide-v2.js'), 'utf8'),
                  sandbox, { filename: 'smc-decide-v2.js' });
  return sandbox.SMC_DECIDE2;
}

test('statusOf : RiskGuard gagne toujours (directive 10)', () => {
  const D = makeD2({});
  assert.equal(D.statusOf({ smcOk: true, smcSignal: 'ACHAT', riskOk: false, conflRec: 'APPROVED_FOR_REVIEW' }), 'BLOCKED',
               'confluence parfaite mais risque refusé → BLOCKED');
  assert.equal(D.statusOf({ smcOk: true, smcSignal: 'ACHAT', riskOk: true, conflRec: 'APPROVED_FOR_REVIEW' }), 'APPROVED_FOR_REVIEW');
  assert.equal(D.statusOf({ smcOk: true, smcSignal: 'ACHAT', riskOk: true, conflRec: 'WAIT_CONFIRMATION' }), 'WAIT_CONFIRMATION');
  assert.equal(D.statusOf({ smcOk: false, smcSignal: 'ATTENDRE', riskOk: true, conflRec: 'WAIT_CONFIRMATION' }), 'HOLD');
  assert.equal(D.statusOf({ smcOk: false, smcSignal: '', riskOk: true, conflRec: 'WAIT_CONFIRMATION' }), 'INSUFFICIENT_DATA');
  assert.equal(D.statusOf({ smcOk: true, smcSignal: 'ACHAT', riskOk: null, conflRec: 'WAIT_CONFIRMATION' }), 'WAIT_CONFIRMATION',
               'RiskGuard absent : fail-open, pas de blocage');
});

test('confidenceOf : pondération 50/25/25 avec pénalités divergence et source partagée', () => {
  const D = makeD2({});
  const la = { conf: 60 };
  const conflClean = { columns: { fie: 'BULLISH (score 62, confiance 80 %)' }, matrix: { sentiment: 'BULLISH' }, divergences: [], correlated: [] };
  assert.equal(D.confidenceOf(la, conflClean), 75, '0.5×60 + 0.25×80 + 0.25×100');
  const conflDiv = Object.assign({}, conflClean, { divergences: ['x'] });
  assert.equal(D.confidenceOf(la, conflDiv), 65, '−10 divergence');
  const conflCorr = Object.assign({}, conflClean, { correlated: ['vix partagé'] });
  assert.equal(D.confidenceOf(la, conflCorr), 65, '−10 source partagée');
  assert.equal(D.confidenceOf(la, Object.assign({}, conflClean, { divergences: ['x'], correlated: ['y'] })), 55, '−20 cumulé');
});

function stubConfluence(sb, rec, divergences, correlated) {
  sb.SMC_CONFLUENCE = {
    compute: async () => ({
      matrix: { fundamental: 'BULLISH', sentiment: 'BULLISH', smc: 'BULLISH' },
      columns: { fie: 'BULLISH (score 62, confiance 80 %)' },
      label: 'Confluence haussière', rec,
      divergences: divergences || [], correlated: correlated || [],
    }),
  };
}

test('buildRecord : décision complète journalisée, RiskGuard bloquant, statuts moteur présents', async () => {
  const store = {};
  const sb = {};
  stubConfluence(sb, 'APPROVED_FOR_REVIEW');
  sb.lastAnalysis = { ts: 1, sym: 'XAU/USD', signal: 'ACHAT', conf: 70, lv: { en: 2050, sl: 2040, tp: 2080 } };
  sb.SMC_RISKGUARD = { audit: async () => ({ ok: true, blocks: [], warns: [], shouldHalt: false }) };
  const D = makeD2(store, sb);
  const rec = await D.buildRecord('XAU/USD');
  assert.equal(rec.status, 'APPROVED_FOR_REVIEW');
  assert.equal(rec.direction, 'ACHAT');
  assert.equal(rec.risk.riskguard, 'PASS');
  assert.equal(rec.decisionConfidence, 80, '0.5×70 + 0.25×80 + 0.25×100, sans pénalité');
  assert.ok(rec.validationConditions.some((c) => c.includes('2050')), 'condition de validation avec le niveau réel');
  assert.ok(rec.invalidationConditions.some((c) => c.includes('2040')), 'invalidation avec le SL réel');
  assert.ok(rec.engineVersions.smc.includes('règles intactes'));
  assert.ok(rec.engineVersions.observation.includes('observation'));
  assert.equal(rec.human.approved, null, 'validation humaine en attente');
  D.saveRecord(rec);
  assert.equal(D.history().length, 1);
  assert.equal(D.history()[0].status, 'APPROVED_FOR_REVIEW');
});

test('buildRecord : RiskGuard refuse → BLOCKED même avec confluence parfaite', async () => {
  const store = {};
  const sb = {};
  stubConfluence(sb, 'APPROVED_FOR_REVIEW');
  sb.lastAnalysis = { ts: 1, sym: 'XAUUSD', signal: 'ACHAT', conf: 70, lv: { en: 2050, sl: 2040, tp: 2080 } };
  sb.SMC_RISKGUARD = { audit: async () => ({ ok: false, blocks: [{ code: 'daily_loss', why: 'perte du jour 2.1% ≥ limite 2%' }], warns: [], shouldHalt: false }) };
  const D = makeD2(store, sb);
  const rec = await D.buildRecord('XAUUSD');
  assert.equal(rec.status, 'BLOCKED');
  assert.equal(rec.risk.riskguard, 'REFUSÉ');
  assert.ok(rec.risk.blocks[0].includes('daily_loss'));
});

test('journal : plafonné à 50 décisions, validation humaine tracée une seule fois', async () => {
  const store = {};
  const sb = {};
  stubConfluence(sb, 'WAIT_CONFIRMATION');
  sb.SMC_RISKGUARD = { audit: async () => ({ ok: true, blocks: [], warns: [] }) };
  const D = makeD2(store, sb);
  for (let i = 0; i < 55; i++) {
    sb.lastAnalysis = { sym: 'XAUUSD', signal: 'ACHAT', conf: 60, lv: { en: 1, sl: 2, tp: 3 } };
    D.saveRecord(await D.buildRecord('XAUUSD'));
  }
  assert.equal(D.history().length, 50, 'CAP 50');
  const ts = D.history()[0].ts;
  D.setHuman(ts, true);
  D.setHuman(ts, false);
  assert.equal(D.history()[0].human.approved, true, 'première validation humaine conservée');
  assert.ok(Number.isFinite(D.history()[0].human.ts));
});

test('carte UI : Decision Center rend le statut, la validation humaine et le journal', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, []);
  assert.ok(a.doc.getElementById('d2-card'), 'carte Decision Center présente');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(/smc-decide-v2\.js/.test(html), 'script chargé par la page');
  a.sandbox.SMC_CONFLUENCE = {
    compute: async () => ({ matrix: { fundamental: 'BULLISH', sentiment: 'BULLISH', smc: 'BULLISH' },
                            columns: { fie: 'BULLISH (score 62, confiance 80 %)' }, label: 'Confluence haussière',
                            rec: 'APPROVED_FOR_REVIEW', divergences: [], correlated: [] }),
  };
  a.sandbox.SMC_RISKGUARD = { audit: async () => ({ ok: true, blocks: [], warns: [] }) };
  a.sandbox.lastAnalysis = { sym: 'XAU/USD', signal: 'ACHAT', conf: 70, lv: { en: 2050, sl: 2040, tp: 2080 } };
  a.doc.getElementById('symbol').value = 'XAU/USD';
  a.doc.getElementById('d2-run').click();
  await a.flush();
  const out = a.doc.getElementById('d2-out').innerHTML;
  assert.ok(out.includes('APPROVED_FOR_REVIEW'), 'statut affiché');
  assert.ok(out.includes('Je valide'), 'boutons de validation humaine');
  assert.ok(out.includes('n\'est pas une exécution') || out.includes('pas une exécution'), 'rappel §20');
  a.doc.getElementById('d2-ok');
  const ts = a.sandbox.SMC_DECIDE2.history()[0].ts;
  a.sandbox.SMC_DECIDE2.setHuman(ts, true);
  a.doc.getElementById('d2-run').click();
  await a.flush();
  const out2 = a.doc.getElementById('d2-out').innerHTML;
  assert.ok(out2.includes('👍'), 'validation humaine tracée dans le journal');
});
