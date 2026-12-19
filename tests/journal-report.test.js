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

function trade(o) {
  return Object.assign({
    status: 'closed', result: 'tp', direction: 'buy', instrument: 'A',
    entry: 100, originalSl: 99, sl: 99, exitPrice: 103, R: 3,
    style: 'Scalping', openedAt: 1700000000000, closedAt: 1700000000000,
  }, o);
}

/* ── Rapport narratif du journal ─────────────────────────────────────────── */
test('SMC_JOURNAL_REPORT : meilleures paires par style, seuil de 100 respecté', () => {
  const sb = makeSandbox({ window: {} });
  runModule('smc-journal-report.js', sb);
  const R = sb.window.SMC_JOURNAL_REPORT;
  assert.equal(R.MIN_SAMPLE, 100);

  const trades = [];
  for (let i = 0; i < 120; i++) trades.push(trade({ instrument: 'Volatility 75 Index', style: 'Scalping', R: 2, exitPrice: 102 }));
  for (let i = 0; i < 110; i++) trades.push(trade({ instrument: 'Boom 1000 Index', style: 'Scalping', R: -1, result: 'sl', exitPrice: 99, direction: 'sell', originalSl: 101 }));
  for (let i = 0; i < 50; i++) trades.push(trade({ instrument: 'EUR/USD', style: 'Intraday', R: 1, exitPrice: 101 }));
  const rep = R.buildReport(trades);
  assert.equal(rep.total, 280);
  assert.equal(rep.bestStyle, 'Scalping');
  const sc = rep.styles.Scalping;
  assert.ok(!sc.insufficient);
  assert.equal(sc.best.sym, 'Volatility 75 Index');
  assert.equal(sc.best.sumR, 240);
  assert.equal(sc.worst.sym, 'Boom 1000 Index');
  assert.ok(sc.worst.sumR < 0);
  assert.ok(rep.styles.Intraday.insufficient, 'Intraday sous 100 trades : insuffisant');

  const txt = R.buildNarrative(trades);
  assert.ok(txt.includes('Volatility 75 Index'), 'la meilleure paire est nommée');
  assert.ok(txt.includes('+240.00 R') || txt.includes('+240,00 R') || /\+240/.test(txt), 'le total R de la star est cité');
  assert.ok(txt.includes('Boom 1000 Index'), 'le maillon faible est nommé');
  assert.ok(/insuffisant/i.test(txt), 'l\'échantillon Intraday est signalé, pas conclu');
  assert.ok(/terrain de jeu/.test(txt), 'le verdict de style est narratif');
  assert.ok(/walk-forward/.test(txt), 'rappel honnête : le rapport reste descriptif');
});

test('SMC_JOURNAL_REPORT : journal vide = message honnête, rien d\'inventé', () => {
  const sb = makeSandbox({ window: {} });
  runModule('smc-journal-report.js', sb);
  const R = sb.window.SMC_JOURNAL_REPORT;
  const txt = R.buildNarrative([]);
  assert.ok(/encore vide/.test(txt));
  assert.ok(/jamais inventés/.test(txt));
  const rep = R.buildReport([]);
  assert.equal(rep.total, 0);
  assert.equal(rep.bestStyle, null);
});

/* ── Type de trade obligatoire sur chaque position valide ────────────────── */
test('SMC_JOURNAL.typeOf : style explicite > styles cascade (libellés) > sélecteur multi-TF', () => {
  const sb = makeSandbox({
    window: { SMC_CASCADE: { styleLabel: (k) => ({ d1h4h1: 'Tendance de fond', h1m15m5: 'Scalping' }[k] || k) } },
    document: { getElementById: (id) => (id === 'mtf' ? { value: 'h1m15' } : null) },
  });
  runModule('smc-journal-honest.js', sb);
  const J = sb.window.SMC_JOURNAL;
  assert.ok(J.typeOf, 'typeOf exposé');
  assert.equal(J.typeOf({ style: 'Tendance de fond' }), 'Tendance de fond', 'style explicite prioritaire');
  assert.equal(J.typeOf({ styles: ['d1h4h1', 'h1m15m5'] }), 'Tendance de fond + Scalping', 'clés cascade converties en libellés');
  assert.equal(J.typeOf({}), 'Intraday', 'repli sur le sélecteur multi-TF courant');
  assert.equal(J.typeOf(null), null);
});

test('SMC_JOURNAL : backfill des anciennes entrées via le tf mode, jamais inventé', () => {
  const sb = makeSandbox({ window: {}, document: { getElementById: () => null } });
  sb.__store.set('smc_trades', JSON.stringify([
    { id: 1, instrument: 'X', status: 'closed', tf: 'h1m15m5', pnl: { dollars: 5 } },
    { id: 2, instrument: 'Y', status: 'closed', tf: 'M15', pnl: { dollars: -2 } },
  ]));
  runModule('smc-journal-honest.js', sb);
  const list = JSON.parse(sb.__store.get('smc_trades'));
  assert.equal(list[0].style, 'Scalping', 'tf mode h1m15m5 -> Scalping');
  assert.ok(!list[1].style, 'tf simple (M15) ambigu : style laissé vide, pas inventé');
});
