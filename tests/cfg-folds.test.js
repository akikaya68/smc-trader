'use strict';
/* Champs techniques repliés (Réglages) : le panneau s'ouvre tant qu'une valeur
   manque et se replie avec « ✅ … — Modifier » dès que tout est rempli.
   Aucune URL ni clé ne reste affichée à l'écran. */

const { test } = require('node:test');
const assert = require('node:assert');
const { buildApp } = require('./helpers/app.js');

const FOLDS = [['td-fold', 'td-sum'], ['tg-fold', 'tg-sum'], ['dk-fold', 'dk-sum'], ['cl-fold', 'cl-sum']];

test('config folds : panneaux ouverts quand rien n\'est configuré', async () => {
  const a = buildApp({});
  await a.flush();
  for (const [fold, sum] of FOLDS) {
    const f = a.doc.getElementById(fold), s = a.doc.getElementById(sum);
    assert.ok(f && s, fold + ' existe');
    assert.equal(f.open, true, fold + ' ouvert sans configuration');
    assert.ok(String(s.textContent).startsWith('🔐'), fold + ' : résumé « à compléter »');
  }
  const wf = a.doc.getElementById('wt-fold'), ws = a.doc.getElementById('wt-sum');
  assert.equal(wf.open, false, 'wt-fold toujours replié (connexion automatique)');
  assert.ok(String(ws.textContent).includes('Modifier'), 'wt-sum propose Modifier');
});

test('config folds : repliés avec ✅ dès que les valeurs sont enregistrées', async () => {
  const a = buildApp({
    storage: {
      smc_td_key: 'TDKEY123',
      smc_telegram: JSON.stringify({ token: '123:ABC', chatId: '42' }),
      smc_deriv_api: JSON.stringify({ app: '1089', token: 'dkTok' }),
      smc_cloud: JSON.stringify({ url: 'https://x.supabase.co', key: 'eyJk' }),
    },
  });
  await a.flush();
  for (const [fold, sum] of FOLDS) {
    const f = a.doc.getElementById(fold), s = a.doc.getElementById(sum);
    assert.equal(f.open, false, fold + ' replié une fois configuré');
    assert.ok(String(s.textContent).startsWith('✅'), fold + ' : résumé ✅');
    assert.ok(String(s.textContent).includes('Modifier'), fold + ' : reste modifiable');
    const t = String(s.textContent);
    assert.ok(!t.includes('TDKEY') && !t.includes('eyJ') && !t.includes('supabase.co'), fold + ' : aucune valeur sensible affichée');
  }
});

test('config folds : repli après saisie d\'une clé Twelve Data', async () => {
  const a = buildApp({});
  await a.flush();
  const el = a.doc.getElementById('td-key');
  el.value = 'TDKEY456';
  (el._listeners.change || []).forEach((fn) => fn());
  const f = a.doc.getElementById('td-fold'), s = a.doc.getElementById('td-sum');
  assert.equal(f.open, false, 'td-fold replié après enregistrement');
  assert.ok(String(s.textContent).startsWith('✅'), 'résumé ✅ après enregistrement');
});
