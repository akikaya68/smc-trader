/* Tests du moteur de confluence (smc-confluence.js) : matrice CDC §14,
   mapping sentiment→direction, anti double comptage VIX, carte UI. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeConfl(store, extra) {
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
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-confluence.js'), 'utf8'),
                  sandbox, { filename: 'smc-confluence.js' });
  return sandbox.SMC_CONFLUENCE;
}

test('matrice CDC §14 : les 6 lignes de référence', () => {
  const C = makeConfl({});
  assert.deepEqual([C.matrixLabel('BULLISH', 'BULLISH', 'BULLISH').label,
                    C.matrixLabel('BEARISH', 'BEARISH', 'BEARISH').label],
                   ['Confluence haussière', 'Confluence baissière']);
  assert.equal(C.matrixLabel('BULLISH', 'BEARISH', 'BULLISH').label, 'Divergence sentimentale');
  assert.equal(C.matrixLabel('BEARISH', 'BULLISH', 'BEARISH').label, 'Divergence sentimentale');
  assert.equal(C.matrixLabel('NEUTRAL', 'MIXED', 'BULLISH').label, 'Confirmation fondamentale absente');
  assert.equal(C.matrixLabel('INSUFFICIENT_DATA', 'MIXED', 'BULLISH').label, 'Prudence renforcée (fondamental indisponible)');
  assert.equal(C.matrixLabel('BULLISH', 'BULLISH', 'INSUFFICIENT_DATA').rec, 'HOLD', 'sans SMC : HOLD');
  assert.equal(C.matrixLabel('BULLISH', 'BULLISH', 'BULLISH').rec, 'APPROVED_FOR_REVIEW');
  assert.equal(C.matrixLabel('BEARISH', 'BEARISH', 'BEARISH').rec, 'APPROVED_FOR_REVIEW');
});

test('mapSentiment : or en Risk-off = haussier refuges ; EURUSD = direction honnêtement incertaine', () => {
  const C = makeConfl({});
  assert.equal(JSON.stringify(C.mapSentiment('XAUUSD', { regime: 'RISK_OFF' })),
               JSON.stringify({ dir: 'BULLISH', why: 'Risk-off → refuges (or/argent)' }));
  assert.equal(C.mapSentiment('XAGUSD', { regime: 'RISK_ON' }).dir, 'BEARISH');
  const e = C.mapSentiment('EURUSD', { regime: 'RISK_OFF' });
  assert.equal(e.dir, 'UNCERTAIN', 'régime ≠ direction instrument');
  assert.ok(e.why.includes('5.2'));
  assert.equal(C.mapSentiment('XAUUSD', { regime: 'MIXED' }).dir, 'MIXED');
});

function stubEngine(sb, biasResult, classifyResult, vixInFie, vixInMsie) {
  sb.SMC_FUNDAMENTAL = {
    loadData: async () => ({ payload: {}, from: 'cache' }),
    biasOf: (sym, p) => Object.assign({ factors: vixInFie ? ['🟢 VIX 28 > 25 : stress → refuges'] : ['⚪ Taux réel neutre'] }, biasResult),
  };
  sb.SMC_SENTIMENT = {
    loadData: async () => ({ payload: {}, from: 'cache' }),
    classify: () => ({ regime: classifyResult.regime,
                       vixRegime: vixInMsie ? (classifyResult.regime === 'RISK_OFF' ? 'RISK_OFF' : 'NORMAL') : 'UNCERTAIN',
                       positioning: { label: 'MODÉRÉ (55e percentile)', extreme: false } }),
  };
}

test('compute : confluence haussière déclassée si seul le VIX partagé porte l accord', async () => {
  const sb = {};
  stubEngine(sb, { bias: 'BULLISH', score: 86, confidence: 100 },
             { regime: 'RISK_OFF' }, true, true);
  sb.lastAnalysis = { sym: 'XAU/USD', signal: 'ACHAT', conf: 70 };
  const C = makeConfl({}, sb);
  const r = await C.compute('XAU/USD');
  assert.equal(r.matrix.fundamental, 'BULLISH');
  assert.equal(r.matrix.sentiment, 'BULLISH', 'or en Risk-off → haussier refuges');
  assert.equal(r.matrix.smc, 'BULLISH');
  assert.ok(r.correlated.length, 'VIX partagé détecté');
  assert.equal(r.rec, 'WAIT_CONFIRMATION', 'anti double comptage : confluence réduite');
  assert.ok(r.label.includes('VIX partagé'));
});

test('compute : sources indépendantes → confluence APPROVED_FOR_REVIEW conservée', async () => {
  const sb = {};
  stubEngine(sb, { bias: 'BULLISH', score: 62, confidence: 100 },
             { regime: 'RISK_OFF' }, false, true);
  sb.lastAnalysis = { sym: 'XAUUSD', signal: 'ACHAT', conf: 65 };
  const C = makeConfl({}, sb);
  const r = await C.compute('XAUUSD');
  assert.equal(r.matrix.fundamental, 'BULLISH');
  assert.equal(r.matrix.sentiment, 'BULLISH');
  assert.equal(r.matrix.smc, 'BULLISH');
  assert.equal(r.correlated.length, 0, 'FIE sans facteur VIX : pas de dépendance');
  assert.equal(r.rec, 'APPROVED_FOR_REVIEW');
});

test('compute : sans analyse SMC → HOLD et divergence rien', async () => {
  const sb = {};
  stubEngine(sb, { bias: 'BULLISH', score: 62, confidence: 100 }, { regime: 'RISK_OFF' }, false, true);
  const C = makeConfl({}, sb);
  const r = await C.compute('XAUUSD');
  assert.equal(r.matrix.smc, 'INSUFFICIENT_DATA');
  assert.equal(r.rec, 'HOLD');
});

test('compute : divergence sentimentale sur EURUSD (SMC achat, sentiment incertain honnête)', async () => {
  const sb = {};
  stubEngine(sb, { bias: 'INSUFFICIENT_DATA', reason: 'taux BCE au lot suivant' }, { regime: 'RISK_OFF' }, false, true);
  sb.lastAnalysis = { sym: 'EURUSD', signal: 'ACHAT', conf: 60 };
  const C = makeConfl({}, sb);
  const r = await C.compute('EURUSD');
  assert.equal(r.matrix.fundamental, 'INSUFFICIENT_DATA');
  assert.equal(r.matrix.sentiment, 'UNCERTAIN');
  assert.equal(r.label, 'Prudence renforcée (fondamental indisponible)');
  assert.equal(r.rec, 'WAIT_CONFIRMATION');
});

test('carte UI : injectée après MSIE, refresh rend la matrice et le rappel', async () => {
  const app = require('./helpers/app.js');
  const a = app.buildApp({ storage: { smc_bg_confirm: 'off' } });
  await a.flush();
  assert.deepEqual(a.bootErrors, []);
  assert.ok(a.doc.getElementById('confl-card'), 'carte confluence présente');
  assert.ok(a.doc.getElementById('sent-card'), 'carte MSIE toujours présente');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(/smc-confluence\.js/.test(html), 'script chargé par la page');
  a.sandbox.SMC_FUNDAMENTAL = {
    loadData: async () => ({ payload: {}, from: 'cache' }),
    biasOf: () => ({ bias: 'BULLISH', score: 62, confidence: 100, factors: ['⚪ Taux réel neutre'] }),
  };
  a.sandbox.SMC_SENTIMENT = {
    loadData: async () => ({ payload: {}, from: 'cache' }),
    classify: () => ({ regime: 'RISK_OFF', vixRegime: 'NORMAL', positioning: { label: 'MODÉRÉ (55e)', extreme: false } }),
  };
  a.sandbox.lastAnalysis = { sym: 'XAU/USD', signal: 'ACHAT', conf: 70 };
  a.doc.getElementById('confl-run').click();
  await a.flush();
  const out = a.doc.getElementById('confl-out').innerHTML;
  assert.ok(out.includes('Confluence haussière') || out.includes('confluence'), 'synthèse affichée');
  assert.ok(out.includes('RiskGuard'), 'rappel priorité risque');
  assert.ok(out.includes('observation'), 'phase observation rappelée');
});
