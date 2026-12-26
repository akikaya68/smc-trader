/* Tests des pivot points (smc-pivots.js) : formules des 4 méthodes sur un
   jeu connu, niveau le plus proche, rejets, carte UI. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makePiv(extra) {
  const sandbox = Object.assign({ console }, extra || {});
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-pivots.js'), 'utf8'),
                  sandbox, { filename: 'smc-pivots.js' });
  return sandbox.SMC_PIVOTS;
}

/* Veille : H=110, L=100, C=105 → range=10, PP classic=105. */
const DAY = { high: 110, low: 100, close: 105 };

test('Classic : PP, R1-S1, R2-S2, R3-S3 exacts', () => {
  const P = makePiv();
  const pv = P.compute(DAY);
  assert.ok(pv.valid);
  const c = pv.classic;
  assert.equal(c.pp, 105);
  assert.equal(c.r1, 110);           // 2*105-100
  assert.equal(c.s1, 100);           // 2*105-110
  assert.equal(c.r2, 115);           // 105+10
  assert.equal(c.s2, 95);            // 105-10
  assert.equal(c.r3, 120);           // 110+2*(105-100)
  assert.equal(c.s3, 90);            // 100-2*(110-105)
});

test('Fibonacci : PP ± 0,382 / 0,618 / 1,000 du range', () => {
  const P = makePiv();
  const f = P.compute(DAY).fibonacci;
  assert.equal(f.pp, 105);
  assert.equal(f.r1, 108.82);        // 105+3.82
  assert.equal(f.s1, 101.18);
  assert.equal(f.r2, 111.18);        // 105+6.18
  assert.equal(f.r3, 115);
});

test('Camarilla : C ± range×1,1/{12,6,4,2} — très serré', () => {
  const P = makePiv();
  const cam = P.compute(DAY).camarilla;
  assert.equal(cam.r1, 105.916667);
  assert.equal(cam.s1, 104.083333);
  assert.equal(cam.r4, 110.5);       // 105+5.5 : la cassure
  assert.equal(cam.s4, 99.5);
  assert.ok(cam.r1 < cam.r2 && cam.r2 < cam.r3 && cam.r3 < cam.r4);
});

test('Woodie : PP pondéré par la clôture (H+L+2C)/4', () => {
  const P = makePiv();
  const w = P.compute(DAY).woodie;
  assert.equal(w.pp, 105);           // (110+100+210)/4 = 105
  assert.equal(w.r1, 110);
  assert.equal(w.s1, 100);
  const w2 = P.compute({ high: 110, low: 100, close: 108 }).woodie;
  assert.equal(w2.pp, 106.5);        // (110+100+216)/4 — plus proche du haut
});

test('nearest : le niveau le plus proche du prix, toutes méthodes confondues', () => {
  const P = makePiv();
  const pv = P.compute(DAY);
  const n1 = P.nearest(pv, 104.9);
  assert.equal(n1.value, 105, 'PP classic/woodie/fib à 105');
  const n2 = P.nearest(pv, 110.4);
  assert.ok(n2.value === 110.5 || n2.value === 110, 'cassure camarilla ou R1 classic : ' + n2.value);
  assert.equal(P.nearest(pv, NaN), null);
  assert.equal(P.nearest(null, 100), null);
});

test('rejets : bougie invalide → valid:false, pas de crash', () => {
  const P = makePiv();
  assert.equal(P.compute(null).valid, false);
  assert.equal(P.compute({ high: 100, low: 110, close: 105 }).valid, false, 'H < L');
  assert.equal(P.compute({ high: 0, low: 0, close: 0 }).valid, false);
  assert.equal(P.compute({ high: 110, low: 100 }).valid, false, 'close manquante');
});

test('UI : la carte pivots est injectée dans l onglet Analyse', async () => {
  const { buildApp } = require('./helpers/app.js');
  const a = buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  assert.ok(a.doc.getElementById('pv-card'), 'carte #pv-card présente');
  assert.ok(a.doc.getElementById('pv-run') && a.doc.getElementById('pv-symbol') && a.doc.getElementById('pv-price'));
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(/smc-pivots\.js/.test(html), 'script chargé par la page');
});
