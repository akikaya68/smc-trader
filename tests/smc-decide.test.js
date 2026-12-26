'use strict';

/* Tests unitaires smc-decide.js (finding V-1, Phase 7).
 * Moteur de décision UNIQUE (Analyse = Scan = Backtest) : chaque règle est
 * testée dans l'ordre d'application de decide(), avec `levels` et
 * `qualityCheck` injectés comme globales du sandbox (le module les détecte
 * par typeof, exactement comme dans le navigateur).
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function makeSandbox(extra = {}) {
  const store = new Map();
  const base = {
    window: {},
    console: { info() {}, log() {}, warn() {} },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    document: {
      readyState: 'complete',
      getElementById: () => null,
      addEventListener() {},
    },
  };
  return Object.assign(base, extra, { __store: store });
}
function loadDecide(sb) {
  const ctx = vm.createContext(sb);
  vm.runInContext(read('smc-decide.js'), ctx, { filename: 'smc-decide.js' });
  return sb.window.SMC_DECIDE;
}

const RES = { H1: { tf: 'H1' }, M15: { tf: 'M15' } };
const SYN_BUY = { signal: 'ACHAT', conf: 70 };
const SYN_SELL = { signal: 'VENTE', conf: 70 };
const LV_BUY_OK = { en: 1.1, sl: 1.09, tp: 1.12, rrNum: 3 };
const LV_SELL_OK = { en: 1.1, sl: 1.11, tp: 1.08, rrNum: 3 };
const CFG = { mtf: 'h1m15', minRR: 2, minConf: 55, stopFloor: 0, quality: { maxRR: 5.1, minStop: 0.1, maxStop: 3 } };

test('settings : défauts partagés, réglages du journal et overrides', () => {
  const sb = makeSandbox();
  const D = loadDecide(sb);
  const s = D.settings();
  assert.equal(s.minConf, 55);
  assert.equal(s.minRR, 3);
  assert.equal(s.riskPct, 1);
  assert.equal(JSON.stringify(D.TF_OF.h1m15), JSON.stringify(['H1', 'M15']), 'TF du style h1m15');
  sb.__store.set('smc_risk', JSON.stringify({ risk: 2 }));
  assert.equal(D.settings().riskPct, 2, 'risque du journal repris');
  sb.__store.set('smc_risk', JSON.stringify({ risk: 99 }));
  assert.equal(D.settings().riskPct, 1, 'risque absurde (>10) → défaut');
  assert.equal(D.settings({ minRR: 5 }).minRR, 5, 'override explicite');
});

test('decide : données insuffisantes, ATTENDRE, niveaux invalides', () => {
  const sb = makeSandbox();
  const D = loadDecide(sb);
  assert.equal(D.decide(null, SYN_BUY, 1.1, CFG).reason, 'données insuffisantes');
  assert.equal(D.decide(RES, null, 1.1, CFG).reason, 'données insuffisantes');
  assert.equal(D.decide(RES, { signal: 'ATTENDRE', conf: 80 }, 1.1, CFG).reason, 'ATTENDRE');
  const noLevels = makeSandbox();
  const D2 = loadDecide(noLevels);
  assert.equal(D2.decide(RES, SYN_BUY, 1.1, CFG).reason, 'niveaux invalides', 'pas de fonction levels → refus');
});

test('decide : validation du cas nominal achat et vente', () => {
  const sb = makeSandbox({ levels: (res, syn) => (syn.signal === 'ACHAT' ? LV_BUY_OK : LV_SELL_OK), qualityCheck: () => null });
  const D = loadDecide(sb);
  const buy = D.decide(RES, SYN_BUY, 1.1, CFG);
  assert.equal(buy.ok, true);
  assert.equal(buy.reason, 'validé');
  assert.equal(buy.rr, 3);
  assert.equal(buy.levels.en, 1.1);
  const sell = D.decide(RES, SYN_SELL, 1.1, Object.assign({}, CFG));
  assert.equal(sell.ok, true, 'vente cohérente validée avec les mêmes règles');
  assert.equal(sell.levels.sl, 1.11);
});

test('decide : niveaux incohérents et OB en zone opposée', () => {
  const sb = makeSandbox({ levels: () => ({ en: 1.1, sl: 1.11, tp: 1.12, rrNum: 3 }), qualityCheck: () => null });
  const D = loadDecide(sb);
  const bad = D.decide(RES, SYN_BUY, 1.1, CFG);
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'niveaux incohérents (achat)', 'achat : SL < entrée < TP requis');

  const sbInv = makeSandbox({ levels: () => Object.assign({}, LV_BUY_OK, { inval: 'premium' }), qualityCheck: () => null });
  const DInv = loadDecide(sbInv);
  assert.ok(DInv.decide(RES, SYN_BUY, 1.1, CFG).reason.includes('Order Block en zone opposée'), 'OB en premium invalide un achat');
});

test('decide : confiance INCLUSE (60 accepte 60), R/R minimum, filtre qualité, plancher broker', () => {
  const lowConf = makeSandbox({ levels: () => LV_BUY_OK, qualityCheck: () => null });
  let D = loadDecide(lowConf);
  assert.ok(D.decide(RES, { signal: 'ACHAT', conf: 54 }, 1.1, CFG).reason.includes('confiance 54% < 55%'));
  assert.equal(D.decide(RES, { signal: 'ACHAT', conf: 55 }, 1.1, CFG).ok, true, '55 >= 55 : inclus');

  const lowRR = makeSandbox({ levels: () => Object.assign({}, LV_BUY_OK, { rrNum: 1.5 }), qualityCheck: () => null });
  D = loadDecide(lowRR);
  assert.ok(D.decide(RES, SYN_BUY, 1.1, CFG).reason.includes('R/R 1.50 < 2'));

  const qFail = makeSandbox({ levels: () => LV_BUY_OK, qualityCheck: () => 'stop trop serré' });
  D = loadDecide(qFail);
  assert.equal(D.decide(RES, SYN_BUY, 1.1, CFG).reason, 'stop trop serré', 'filtre qualité partagé appliqué');

  const floor = makeSandbox({ levels: () => LV_BUY_OK, qualityCheck: () => null });
  D = loadDecide(floor);
  const out = D.decide(RES, SYN_BUY, 1.1, Object.assign({}, CFG, { stopFloor: 0.02 }));
  assert.ok(out.reason.includes('SL trop serré'), 'distance 0.01 < plancher 0.02');
});

test('decideSymbol : synthesize injecté, décision complète de bout en bout', () => {
  const sb = makeSandbox({
    levels: () => LV_BUY_OK,
    qualityCheck: () => null,
    synthesize: (res, mtf) => ({ signal: 'ACHAT', conf: 72, mtf }),
  });
  const D = loadDecide(sb);
  const out = D.decideSymbol(RES, 1.1, CFG);
  assert.equal(out.ok, true);
  assert.equal(out.rr, 3);

  const sbAtt = makeSandbox({
    levels: () => LV_BUY_OK,
    qualityCheck: () => null,
    synthesize: () => ({ signal: 'ATTENDRE', conf: 72 }),
  });
  const D2 = loadDecide(sbAtt);
  assert.equal(D2.decideSymbol(RES, 1.1, CFG).reason, 'ATTENDRE', 'pas de direction tranchée → refus');
});

test('décision UNIQUE : le même setup donne la même réponse quel que soit l appelant', () => {
  const mk = () => {
    const sb = makeSandbox({ levels: () => Object.assign({}, LV_BUY_OK, { rrNum: 2.2 }), qualityCheck: () => null });
    return { D: loadDecide(sb), sb };
  };
  const a = mk().D.decide(RES, SYN_BUY, 1.1, CFG);
  const b = mk().D.decide(RES, SYN_BUY, 1.1, CFG);
  assert.deepEqual([a.ok, a.reason, a.rr], [b.ok, b.reason, b.rr], 'fonction pure : pas de variation entre onglets');
  assert.equal(a.ok, true);
});
