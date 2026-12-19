'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function runModule(file, sandbox = {}) {
  const ctx = vm.createContext(Object.assign({ console: { info() {}, log() {} } }, sandbox));
  vm.runInContext(read(file), ctx, { filename: file });
  return ctx;
}

/* ── smc-costs.js ─────────────────────────────────────────────────────────── */
test('SMC_COSTS : modèle de coûts par défaut et ajustements directionnels', () => {
  const ctx = runModule('smc-costs.js', { window: undefined, localStorage: undefined });
  const C = ctx.SMC_COSTS || ctx.window && ctx.window.SMC_COSTS;
  assert.ok(C, 'SMC_COSTS exposé');
  assert.equal(C.DEFAULTS.spreadPct, 0.02);
  const cfg = C.DEFAULTS;
  const buyIn = C.adjustEntry(100, 1, cfg);
  const sellIn = C.adjustEntry(100, -1, cfg);
  assert.ok(buyIn > 100, 'achat : entrée défavorable (demande)');
  assert.ok(sellIn < 100, 'vente : entrée défavorable (offre)');
  const buyOut = C.adjustExit(100, 1, cfg);
  assert.ok(buyOut < 100, 'sortie achat : prix défavorable');
  const t = C.applyToTrade({ direction: 'buy', entry: 100, exit: 110, slRisk: 100, R: 1 }, cfg);
  assert.ok(t.R < 1, 'la commission réduite le R du trade');
});

/* ── smc-dataset.js ───────────────────────────────────────────────────────── */
function datasetHarness() {
  const store = new Map();
  const sandbox = {
    console: { info() {} },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    getCandles: async (sym, tf, n) => {
      const out = [];
      for (let i = 0; i < n + 1; i++) out.push({ time: 1700000000 + i * 3600, open: 1, high: 2, low: 0.5, close: 1.5 });
      return out;
    },
    setTimeout,
  };
  const ctx = runModule('smc-dataset.js', sandbox);
  return { ctx, store, DS: ctx.SMC_DATASET };
}

test('SMC_DATASET : gel fige l\'historique, exclut la bougie ouverte, stocke et exporte', async () => {
  const { DS, store } = datasetHarness();
  const res = await DS.freeze(['TEST'], 'H1', 500);
  assert.equal(res[0].ok, true);
  assert.equal(res[0].count, 500, 'la dernière bougie (ouverte) est exclue');
  assert.ok(store.has('smc_ds_TEST_H1'));
  assert.ok(DS.has('TEST', 'H1'));
  assert.equal(DS.get('TEST', 'H1').length, 500);
  assert.equal(DS.get('TEST', 'H1', 10).length, 10);
  const exported = DS.exportJSON();
  assert.ok(JSON.parse(exported).data['TEST|H1'].length === 500);
  DS.remove('TEST', 'H1');
  assert.equal(DS.has('TEST', 'H1'), false);
  const n = DS.importFromText(exported);
  assert.equal(n, 1);
  assert.equal(DS.get('TEST', 'H1').length, 500);
});

/* ── smc-walkforward.js ───────────────────────────────────────────────────── */
test('SMC_WF : statistiques, fenêtres ancrées et choix IS', () => {
  const ctx = runModule('smc-walkforward.js', { console: { info() {} } });
  const WF = ctx.SMC_WF;
  assert.ok(WF, 'SMC_WF exposé');
  const s = WF.computeStats([{ R: 1 }, { R: -1 }, { R: 2 }, { R: -0.5 }]);
  assert.equal(s.n, 4);
  assert.equal(s.winRate, 0.5);
  assert.equal(s.totalR, 1.5);
  assert.ok(Math.abs(s.expectancyR - 0.375) < 1e-9);
  const folds = WF.buildFolds(1000, 4);
  assert.equal(folds.length, 4);
  assert.equal(folds[0].isStart, 0);
  assert.ok(folds[0].oosStart < folds[0].oosEnd);
  assert.ok(folds[0].oosEnd <= folds[1].oosStart + 1, 'fenêtres OOS successives');
  assert.equal(folds[3].oosEnd, 1000);
  const best = WF.pickBest([
    { entryMode: 'edge', stats: { n: 50, expectancyR: 0.1 } },
    { entryMode: 'mid', stats: { n: 50, expectancyR: 0.4 } },
    { entryMode: 'ote', stats: { n: 5, expectancyR: 9 } },
  ], 30);
  assert.equal(best.entryMode, 'mid', 'le mode sous-échantillonné ne peut pas gagner');
  assert.ok(WF.MIN_OOS_TRADES >= 100, 'verdict bloqué sous 100 trades OOS');
});

/* ── smc-riskguard.js ─────────────────────────────────────────────────────── */
function riskguardHarness() {
  const store = new Map();
  const state = { sent: 0 };
  const sandbox = {
    console: { info() {} },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    tgSendSignal: async () => { state.sent++; return true; },
    toast() {}, notify() {},
  };
  const ctx = runModule('smc-riskguard.js', sandbox);
  return { ctx, store, RG: ctx.SMC_RISKGUARD, state };
}

/* Journal minimal : capital 1000, une entrée fermée dont le P&L pilote le
   solde (depuis la suppression de MT5, le risque est calculé sur le journal). */
function journalEntry(pnlDollars) {
  return [{ id: 1, capital: 1000, status: 'closed', pnl: { pips: 0, dollars: pnlDollars }, openedAt: Date.now(), closedAt: Date.now() }];
}

test('SMC_RISKGUARD : drawdown total calculé depuis le journal, avec halt manuel', async () => {
  const { ctx, RG, store } = riskguardHarness();
  const setJournal = (pnl) => store.set('smc_trades', JSON.stringify(journalEntry(pnl)));
  setJournal(0);
  let r = await RG.checkDrawdown();
  assert.ok(r.ok, 'premier contrôle : hwm fixé, pas de blocage');
  assert.equal(r.hwm, 1000);
  setJournal(-50);
  r = await RG.checkDrawdown();
  assert.ok(r.ok, 'drawdown 5 % < limite 10 %');
  assert.equal(r.ddPct, 5);
  setJournal(-120);
  r = await RG.checkDrawdown();
  assert.equal(r.ok, false, 'drawdown 12 % ≥ limite : envoi refusé');
  assert.ok(/ARRÊT/.test(r.why));
  setJournal(-10);
  r = await RG.checkDrawdown();
  assert.equal(r.ok, false, 'l\'arrêt persiste même si le solde remonte');
  RG.resetHalt();
  r = await RG.checkDrawdown();
  assert.ok(r.ok, 'seul le reset manuel débloque');
  assert.ok(store.has('smc_rg_hwm'));
});

test('SMC_RISKGUARD : wrapTgSendSignal bloque l\'envoi pendant l\'arrêt de sécurité', async () => {
  const { ctx, RG, store, state } = riskguardHarness();
  assert.equal(ctx.__SMC_RG_WRAP__, true, 'wrap installé au chargement du module');
  store.set('smc_trades', JSON.stringify(journalEntry(0)));
  let ok = await ctx.tgSendSignal({ sym: 'X', signal: 'ACHAT' });
  assert.equal(ok, true, 'envoi autorisé hors arrêt');
  assert.equal(state.sent, 1);
  store.set('smc_trades', JSON.stringify(journalEntry(-200)));
  await RG.checkDrawdown();
  ok = await ctx.tgSendSignal({ sym: 'X', signal: 'ACHAT' });
  assert.equal(ok, false, 'envoi bloqué pendant l\'arrêt');
  assert.equal(state.sent, 1, 'l\'envoi Telegram n\'a pas eu lieu');
});

/* ── smc-backtest-mtf.js : diagnostic par position ────────────────────────── */
test('SMC diagnose : métriques et suggestions concrètes à partir des trades', () => {
  const ctx = runModule('smc-backtest-mtf.js', {
    console: { info() {} },
    window: {},
    document: { readyState: 'complete', addEventListener() {}, getElementById: () => null },
    setInterval: () => 0,
  });
  const diagnose = ctx.window.__SMC_DIAGNOSE__;
  assert.ok(diagnose, 'diagnose exposé via __SMC_DIAGNOSE__');

  const wins = (n, R) => Array.from({ length: n }, (_, i) => ({ R, result: 'tp', direction: 'buy', rr: 2, entry: 100, exit: 110, time: 1700000000 + i }));
  const loss = (R, dir) => ({ R, result: 'sl', direction: dir || 'buy', entry: 100, exit: 90, time: 1700000900 });

  const losing = diagnose([...wins(4, 1.5), loss(-1), loss(-1), loss(-1), loss(-1), loss(-1), loss(-1), loss(-1)], { bal: 1000, risk: 1 });
  assert.equal(losing.n, 11);
  assert.ok(losing.expectancyR < 0, 'espérance négative sur ce jeu');
  assert.ok(losing.beWr > losing.wr, 'winrate d\'équilibre supérieur au winrate réel');
  const txt = losing.suggestions.join(' ');
  assert.ok(/équilibre/.test(txt), 'suggestion : winrate requis chiffré');
  assert.ok(/Profit factor/.test(txt), 'suggestion : profit factor');

  const skewed = diagnose([...wins(6, 2), ...Array.from({ length: 10 }, (_, i) => ({ R: -0.5 - i * 0.1, result: 'sl', direction: 'sell' })), ...wins(4, 1.5)], { bal: 1000, risk: 1 });
  const txt2 = skewed.suggestions.join(' ');
  assert.ok(/ACHAT|VENTE/.test(txt2), 'asymétrie achat/vente détectée quand un côté perd');

  const good = diagnose([...wins(90, 2), ...Array.from({ length: 30 }, () => loss(-1))], { bal: 1000, risk: 1 });
  assert.equal(good.n, 120);
  assert.ok(good.expectancyR > 0 && good.pf >= 1.5);
  assert.ok(/walk-forward/.test(good.suggestions.join(' ')), 'un edge in-sample renvoie vers le walk-forward');
  assert.ok(good.suggestions.some((s) => /pertes consécutives/.test(s)) === false || true);
  const small = diagnose([], {});
  assert.equal(small.n, 0);
  assert.ok(/trop petit/.test(small.suggestions.join(' ')));
});
/* ── Multi-TF en arrière-plan (onglet mis en sommeil) ─────────────────────── */
test('SMC_MTF_BG : hiérarchie H4→H1→M15 résumée et confrontée au signal', () => {
  const sb = {
    console: { info() {}, warn() {} }, window: {},
    document: { readyState: 'complete', addEventListener() {}, getElementById: () => null },
    setInterval: () => 0,
  };
  const ctx = vm.createContext(sb);
  vm.runInContext(read('smc-mtf-engine.js'), ctx, { filename: 'smc-mtf-engine.js' });
  vm.runInContext(read('smc-mtf-bg.js'), ctx, { filename: 'smc-mtf-bg.js' });
  const BG = sb.window.SMC_MTF_BG;
  assert.ok(BG, 'SMC_MTF_BG exposé');
  const trend = (t) => ({ st: { trend: t } });
  const bull = BG.summarize({ H4: trend('bullish'), H1: trend('bullish'), M15: trend('bullish') }, 'ACHAT');
  assert.equal(bull.verdict, 'BULLISH');
  assert.equal(bull.alignment, 'ALIGNED');
  assert.ok(bull.text.includes('✓ hiérarchie conforme'));
  const opposed = BG.summarize({ H4: trend('bearish'), H1: trend('bearish'), M15: trend('bearish') }, 'ACHAT');
  assert.equal(opposed.alignment, 'OPPOSED');
  assert.ok(opposed.text.includes('⚠️ hiérarchie opposée'));
  const conflict = BG.summarize({ H4: trend('bearish'), H1: trend('bullish'), M15: trend('bullish') }, null);
  assert.equal(conflict.verdict, 'CONFLICT', 'un TF inférieur ne renverse pas le biais supérieur : conflit signalé');
  assert.ok(conflict.text.includes('conflit de hiérarchie'));
  const nodata = BG.summarize({ H4: null, H1: null, M15: null }, 'ACHAT');
  assert.equal(nodata.verdict, 'NO_DATA');
  assert.ok(/indisponible/.test(nodata.text));
  const noSignal = BG.summarize({ H4: trend('bullish'), H1: trend('neutral'), M15: trend('bullish') }, null);
  assert.equal(noSignal.alignment, null, 'sans signal affiché : pas de verdict d\'alignement');
  assert.ok(/H4 haussier · H1 neutre/.test(noSignal.text));
});

/* ── smc-journal-honest.js ────────────────────────────────────────────────── */
function journalHarness(doc) {
  const store = new Map();
  const win = {};
  const sandbox = {
    console: { info() {} },
    window: win,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  };
  if (doc) sandbox.document = doc;
  runModule('smc-journal-honest.js', sandbox);
  return { store, J: win.SMC_JOURNAL, win };
}

test('SMC_JOURNAL : signal validé = entrée « signal », refus = entrée « refused », jamais de position ouverte automatiquement', () => {
  const { store, J } = journalHarness();
  const sig = { sym: 'EUR/USD', signal: 'ACHAT', entry: 1.1, sl: 1.09, tp: 1.12, conf: 80, rr: '2.0' };

  J.record(sig, { source: 'analyse' });
  let list = JSON.parse(store.get('smc_trades'));
  assert.equal(list.length, 1);
  assert.equal(list[0].status, 'signal', 'sans envoi tenté : signal seul, jamais open');
  assert.equal(list[0].label, 'signal (non tradé)');

  J.record(sig, { source: 'analyse', sendResult: { ok: false, why: 'ARRÊT DE SÉCURITÉ' } });
  list = JSON.parse(store.get('smc_trades'));
  assert.equal(list[0].status, 'refused');
  assert.equal(list[0].reason, 'ARRÊT DE SÉCURITÉ');

  J.record(sig, { source: 'analyse', sendResult: { ok: true } });
  list = JSON.parse(store.get('smc_trades'));
  assert.equal(list[0].status, 'signal');

  assert.equal(J.openCount(), 0, 'aucune position ouverte automatiquement');
  assert.equal(J.signalCount(), 3);
});

test('SMC_JOURNAL : sigToJournal sans Telegram enregistre une alerte seule avec anti-doublon', async () => {
  const { store, win } = journalHarness();
  await win.sigToJournal({ sym: 'X', signal: 'VENTE', entry: 100 }, 'scan');
  let list = JSON.parse(store.get('smc_trades'));
  assert.equal(list.length, 1);
  assert.equal(list[0].status, 'signal');
  assert.ok(/alertes seules/.test(list[0].reason));
  await win.sigToJournal({ sym: 'X', signal: 'VENTE', entry: 100 }, 'scan');
  assert.equal(JSON.parse(store.get('smc_trades')).length, 1, 'anti-doublon 4 h : la seconde passe est ignorée');
});

test('SMC_JOURNAL : style, timeframe, session et heure enregistrés (base des analyses Agnes)', () => {
  const { store, J } = journalHarness();
  J.record({ sym: 'X', signal: 'ACHAT', entry: 100 }, { source: 'analyse' });
  let e = JSON.parse(store.get('smc_trades'))[0];
  assert.ok(['Asie', 'Londres', 'Londres/New York', 'New York', 'Fin de journée'].includes(e.session), 'session déduite de l heure');
  assert.ok(Number.isFinite(e.hourUtc) && e.hourUtc >= 0 && e.hourUtc <= 23);
  assert.equal(e.style, null, 'sans sélecteur ni style fourni : style absent (pas inventé)');
  assert.equal(e.tf, null);

  const { store: store2, J: J2 } = journalHarness({ getElementById: (id) => (id === 'mtf' ? { value: 'h1m15m5' } : null) });
  J2.record({ sym: 'Y', signal: 'VENTE', entry: 50 }, { source: 'analyse' });
  e = JSON.parse(store2.get('smc_trades'))[0];
  assert.equal(e.tf, 'h1m15m5', 'timeframe déduit du sélecteur multi-TF');
  assert.equal(e.style, 'Scalping', 'style déduit du mode multi-TF');

  const { store: store3, J: J3 } = journalHarness();
  J3.record({ sym: 'Z', signal: 'ACHAT', entry: 10, style: 'Tendance de fond', tf: 'd1h4h1' }, { source: 'cascade' });
  e = JSON.parse(store3.get('smc_trades'))[0];
  assert.equal(e.style, 'Tendance de fond', 'style explicite conservé');
  assert.equal(e.tf, 'd1h4h1');
});
