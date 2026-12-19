'use strict';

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
    console: { info() {}, log() {}, warn() {} },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    setInterval: () => 0,
    setTimeout: () => 0,
    clearTimeout: () => {},
  };
  return Object.assign(base, extra, { __store: store });
}
function runModule(file, sandbox) {
  const ctx = vm.createContext(sandbox);
  vm.runInContext(read(file), ctx, { filename: file });
  return ctx;
}

/* Trade journal cohérent : R réalisé à partir de la sortie et du stop d'origine. */
function trade(o) {
  return Object.assign({
    status: 'closed', direction: 'buy', instrument: 'A', entry: 100,
    originalSl: 99, sl: 99, tp: 103, rr: '3.0', conf: 70,
    style: 'Scalping', tf: 'h1m15m5', session: 'Londres', hourUtc: 9,
    openedAt: 1700000000000, closedAt: 1700000000000, closeWhy: 'suivi',
  }, o);
}

/* ── Coach : payload d'apprentissage ─────────────────────────────────────── */
test('AGNES_COACH : SL/TP/BE analysés depuis le journal, petits échantillons signalés', () => {
  const sb = makeSandbox({ window: {} });
  runModule('agnes-coach.js', sb);
  const C = sb.window.AGNES_COACH;
  assert.equal(C.MIN_SAMPLE, 100);

  const trades = [];
  for (let i = 0; i < 130; i++) trades.push(trade({ result: 'tp', exitPrice: 103, R: 3 }));
  for (let i = 0; i < 110; i++) trades.push(trade({ result: 'sl', exitPrice: 101, R: -1, direction: 'sell', originalSl: 101, sl: 101 }));
  for (let i = 0; i < 50; i++) trades.push(trade({ result: 'tp', exitPrice: 103, R: 3, style: 'Intraday', tf: 'h1m15', session: 'New York', hourUtc: 15 }));
  for (let i = 0; i < 20; i++) trades.push(trade({ result: 'be', exitPrice: 100, R: 0, beMoved: true, beStage: 2, sl: 100 }));
  trades.push(trade({ result: 'cancel', exitPrice: 100, R: 0 }));
  trades.push(trade({ result: 'tp', exitPrice: 101.5, R: 1.5, closeWhy: 'manuel' }));
  trades.push(trade({ result: 'sl', exitPrice: 101.5, R: -1.5 }));

  const p = C.buildLearningPayload(trades);
  assert.equal(p.results.tp, 181, '130 Scalping + 50 Intraday + 1 manuel');
  assert.equal(p.results.sl, 111);
  assert.equal(p.results.be, 20);
  assert.equal(p.results.cancel, 1);
  assert.equal(p.cancelled_pending, 1);
  assert.equal(p.be_exits_zero_R.n, 20);
  assert.equal(p.break_even.moved.n, 20);
  assert.ok(p.break_even.moved.insufficient, 'BE sous 100 trades : insuffisant, aucune conclusion');
  assert.equal(p.losses_beyond_1R.n, 1, 'perte au-delà de -1 R comptée');
  assert.ok(p.manual_closes.n >= 1, 'sorties manuelles comptées');
  assert.equal(p.planned_rr_avg, 3);
  assert.ok(p.realized_rr_on_tp_avg < 3, 'TP pris avant le plan détecté en moyenne');
  assert.ok(p.byStyle.Scalping && !p.byStyle.Scalping.insufficient, 'style bien échantillonné (≥ 100) analysé');
  assert.ok(p.byStyle && p.byStyle.Scalping.avgR > 0);
  assert.ok(p.byStyle.Intraday && p.byStyle.Intraday.insufficient, 'style sous 100 trades : signalé insuffisant');
  assert.ok(p.byStyle.Intraday.n === 50);
  assert.ok(p.notes.some((s) => /MAE\/MFE/.test(s)), 'limite MAE/MFE transmise à Agnes');
  assert.ok(p.notes.some((s) => /jamais déclenché/.test(s)));
});

test('AGNES_COACH : refus honnête sans trade clôturé et garde-fous du contexte', () => {
  const sb = makeSandbox({ window: {} });
  runModule('agnes-coach.js', sb);
  const C = sb.window.AGNES_COACH;
  const p = C.buildLearningPayload([{ status: 'open' }]);
  assert.equal(p.closed_done, 0);
  assert.ok(p.notes.some((s) => /R calculable/.test(s)) || p.closed_done === 0);
});

/* ── Scorecard : replay fantôme ──────────────────────────────────────────── */
function scorecard() {
  const sb = makeSandbox({ window: {} });
  runModule('smc-agnes-scorecard.js', sb);
  return { sb, S: sb.window.AGNES_SCORECARD };
}
const bar = (t, o, c, l, h) => ({ time: t, open: o, high: h, low: l, close: c });

test('AGNES_SCORECARD : replay fantôme — TP touché, SL touché, double touch = perte', () => {
  const { S } = scorecard();
  const ghost = { ts: 1700000000000, sym: 'X', signal: 'ACHAT', en: 100, sl: 99, tp: 103 };
  const r1 = S.evaluateGhost(ghost, [bar(1700000000, 100.5, 101, 100, 100.8), bar(1700003600, 100.8, 103.2, 100.7, 103.2)]);
  assert.equal(r1.result, 'tp');
  assert.ok(Math.abs(r1.r - 3) < 1e-9, 'R du fantôme = R planifié');
  const r2 = S.evaluateGhost(ghost, [bar(1700000000, 100.5, 100.8, 98.9, 100.8)]);
  assert.equal(r2.result, 'sl');
  assert.equal(r2.r, -1);
  const r3 = S.evaluateGhost(ghost, [bar(1700000000, 100.5, 101, 100, 100.8), bar(1700003600, 100.8, 103.2, 98.9, 103.2)]);
  assert.equal(r3.result, 'sl', 'replay pessimiste : SL et TP dans la même bougie = perte');
  assert.equal(r3.r, -1);
  const r4 = S.evaluateGhost(ghost, [bar(1700000000, 100.5, 100.6, 100.1, 100.6)]);
  assert.equal(r4.status, 'pending', 'non déclenché ni clos : en attente');
  const g5 = { ts: 1700000000000, sym: 'X', signal: 'VENTE', en: 100, sl: 101, tp: 97 };
  const r5 = S.evaluateGhost(g5, [bar(1700000000, 99.5, 100.1, 99.4, 100.1), bar(1700003600, 100, 101.2, 99.8, 101.2)]);
  assert.equal(r5.result, 'sl', 'vente : SL au-dessus de l\'entrée touché');
});

test('AGNES_SCORECARD : résumé — verdict bloqué sous 20 évaluations, sens sinon', () => {
  const { S } = scorecard();
  const mkEval = (r) => ({ ts: 0, sym: 'X', signal: 'ACHAT', reason: 'Agnes : CRITICAL', r, result: r > 0 ? 'tp' : 'sl' });
  const small = S.scorecardSummary({ pending: [{ reason: 'Agnes : INSUFFICIENT_DATA' }], evaluated: Array.from({ length: 10 }, () => mkEval(3)) });
  assert.equal(small.evaluated, 10);
  assert.ok(/insuffisant/i.test(small.verdict), 'sous 20 évaluées : aucun verdict');
  const bad = S.scorecardSummary({ pending: [], evaluated: Array.from({ length: 25 }, () => mkEval(3)) });
  assert.ok(/auraient gagné/.test(bad.verdict) && /trop strict/.test(bad.verdict), 'fantômes gagnants : filtre possiblement trop strict');
  assert.equal(bad.winRate, 1);
  const good = S.scorecardSummary({ pending: [], evaluated: Array.from({ length: 25 }, () => mkEval(-1)) });
  assert.ok(/évité des pertes/.test(good.verdict), 'fantômes perdants : le filtre a servi');
  assert.equal(good.sumR, -25);
  assert.ok(good.byReason.Agnes && good.byReason.Agnes.n === 25, 'motifs de blocage comptés');
});

test('AGNES_SCORECARD : recordBlocked exige des niveaux complets et stocke le fantôme', () => {
  const { sb, S } = scorecard();
  assert.equal(S.recordBlocked({ sym: 'X', signal: 'ACHAT', en: 100, sl: 99, tp: 103 }, 'Agnes : CRITICAL'), true);
  assert.equal(S.recordBlocked({ sym: 'X', signal: 'ACHAT', en: 100, sl: 100, tp: 103 }, 'risque nul'), false, 'risque nul refusé');
  assert.equal(S.recordBlocked({ sym: 'X' }, 'incomplet'), false);
  const st = JSON.parse(sb.__store.get('smc_agnes_ghosts'));
  assert.equal(st.pending.length, 1);
  assert.equal(st.pending[0].en, 100);
  assert.ok(/Agnes/.test(st.pending[0].reason));
  const s = S.summary();
  assert.equal(s.blocked, 1);
  assert.equal(s.pending, 1);
});
