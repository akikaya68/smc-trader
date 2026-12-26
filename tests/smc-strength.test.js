/* Tests du dashboard de force du marché (smc-strength.js) : RSI de Wilder,
   stochastique, ADX, ATR %, scan multi-instruments trié par ADX, carte UI. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeSt(extra) {
  const sandbox = Object.assign({ console }, extra || {});
  sandbox.setTimeout = (fn) => { Promise.resolve().then(fn); return 1; };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-strength.js'), 'utf8'),
                  sandbox, { filename: 'smc-strength.js' });
  return sandbox.SMC_STRENGTH;
}

const B = (o, h, l, c) => ({ open: o, high: h, low: l, close: c });

function flat(n) { const out = []; for (let i = 0; i < n; i++) out.push(B(100, 100.1, 99.9, 100)); return out; }
function up(n) { const out = []; for (let i = 0; i < n; i++) { const p = 100 + i * 0.5; out.push(B(p, p + 0.3, p - 0.1, p + 0.25)); } return out; }
function down(n) { const out = []; for (let i = 0; i < n; i++) { const p = 200 - i * 0.5; out.push(B(p, p + 0.1, p - 0.3, p - 0.4)); } return out; }
function choppy(n) {
  const out = [];
  for (let i = 0; i < n; i++) { const p = 100 + ((i % 2) ? 0.8 : -0.8); out.push(B(p, p + 0.9, p - 0.9, p - ((i % 2) ? 0.8 : -0.8))); }
  return out;
}

test('RSI : hausse régulière → proche de 100, baisse → proche de 0, plat → 50', () => {
  const S = makeSt();
  const rUp = S.rsi(up(60), 14), rDn = S.rsi(down(60), 14), rFlat = S.rsi(flat(60), 14);
  assert.ok(rUp > 90, 'RSI hausse : ' + rUp);
  assert.ok(rDn < 10, 'RSI baisse : ' + rDn);
  assert.ok(Math.abs(rFlat - 50) < 5 || rFlat === 100 || rFlat === 50, 'RSI plat : ' + rFlat);
});

test('ADX : tendance nette > 25, choppy < 25, données insuffisantes → null', () => {
  const S = makeSt();
  assert.ok(S.adx(up(120), 14) > 25, 'ADX tendance : ' + S.adx(up(120), 14));
  assert.ok(S.adx(choppy(120), 14) < 25, 'ADX choppy : ' + S.adx(choppy(120), 14));
  assert.equal(S.adx(up(20), 14), null);
});

test('Stochastique : %K/%D dans 0-100, hausse → %K haut', () => {
  const S = makeSt();
  const st = S.stoch(up(60), 14);
  assert.ok(st && st.k >= 0 && st.k <= 100 && st.d >= 0 && st.d <= 100);
  assert.ok(st.k > 50, '%K en hausse : ' + st.k);
  assert.equal(S.stoch(up(10), 14), null);
});

test('ATR % : volatilité large > volatilité étroite', () => {
  const S = makeSt();
  const wide = S.atrPct(up(60).map((b) => B(b.open, b.high + 2, b.low - 2, b.close)), 14);
  const tight = S.atrPct(up(60), 14);
  assert.ok(wide > tight, wide + ' > ' + tight);
  assert.equal(S.atrPct(up(5), 14), null);
});

test('regime : seuils honnêtes affichés', () => {
  const S = makeSt();
  assert.equal(S.regime(30).tag, 'Tendance');
  assert.equal(S.regime(15).tag, 'Range');
  assert.equal(S.regime(22).tag, 'Transition');
  assert.equal(S.regime(null).tag, '—');
});

test('scan : lignes triées par ADX décroissant, erreurs nommées, sans crash', async () => {
  const calls = [];
  const sandbox = { console, getCandles: async (sym, tf, n) => { calls.push(sym); if (sym === 'BAD') return []; return up(150); } };
  const S = makeSt(sandbox);
  const rows = await S.scan(['GOOD1', 'BAD', 'GOOD2'], 'M15', { delay: 0 });
  assert.equal(calls.length, 3);
  assert.equal(rows.length, 3);
  const bad = rows.find((r) => r.symbol === 'BAD');
  assert.ok(/bougies insuffisantes/.test(bad.error));
  const good = rows.filter((r) => !r.error);
  assert.ok(good.length === 2);
  assert.ok(good[0].adx >= good[1].adx, 'tri ADX décroissant');
  assert.ok(rows[0].adx != null, 'les bons sont classés avant les erreurs');
});

test('scan : sans source de bougies → erreur explicite', async () => {
  const S = makeSt({});
  await assert.rejects(() => S.scan(['X'], 'M15', { delay: 0 }), /indisponible/);
});

test('UI : la carte force du marché est injectée dans l onglet Backtest', async () => {
  const { buildApp } = require('./helpers/app.js');
  const a = buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  assert.ok(a.doc.getElementById('ms-card'), 'carte #ms-card présente');
  assert.ok(a.doc.getElementById('ms-run') && a.doc.getElementById('ms-family') && a.doc.getElementById('ms-limit'));
  assert.ok(a.doc.getElementById('ms-family').children.length > 0, 'familles remplies depuis SYMBOLS');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(/smc-strength\.js/.test(html), 'script chargé par la page');
});
