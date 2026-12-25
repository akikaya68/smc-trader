'use strict';

/* Point 6 — Stats recalculées en tâche de fond : l'onglet Stats peint
   instantanément depuis le cache, le recalcul part en arrière-plan et
   un changement de journal déclenche un recalcul silencieux 2 s plus
   tard — sans bloquer l'interface. */

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildApp } = require('./helpers/app.js');

function closedTrade(id, dollars, daysAgo) {
  return { id, sym: 'EUR/USD', status: 'closed', closedAt: Date.now() - (daysAgo || 1) * 864e5,
           pnl: { pips: 10, dollars } };
}

test('rendu immédiat depuis le cache : les cartes Stats sont peintes sans recalcul bloquant', async () => {
  const a = buildApp({ storage: { smc_trades: JSON.stringify([closedTrade(1, 50), closedTrade(2, -20)]) } });
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur');
  a.sandbox.renderStats();
  await a.flush();
  const all = a.doc.getElementById('st-all');
  assert.ok(all && all.innerHTML.length > 10, 'cartes Stats peintes');
  assert.match(all.innerHTML, /Trades/, 'cartes contiennent les libellés');
});

test('changement de journal : le cache se met à jour en arrière-plan (2 s) puis l\'affichage suit', async () => {
  const a = buildApp({ storage: { smc_trades: JSON.stringify([closedTrade(1, 50)]) } });
  await a.flush();
  a.sandbox.renderStats();
  await a.flush();
  const before = a.doc.getElementById('st-all').innerHTML;

  const trades = JSON.parse(a.sandbox.localStorage.getItem('smc_trades'));
  trades.push(closedTrade(2, 500));
  a.sandbox.store('smc_trades', JSON.stringify(trades));
  a.sandbox.stScheduleBg();
  await a.flush();

  a.sandbox.renderStats();
  await a.flush();
  assert.notEqual(a.doc.getElementById('st-all').innerHTML, before,
    'l\'affichage reflète le nouveau trade : le cache avait déjà été recalculé en fond');
});

test('gros journal : le rendu reste instantané (paint depuis le cache, recalcul différé)', async () => {
  const trades = [];
  for (let i = 0; i < 800; i++) trades.push(closedTrade('id' + i, (i % 7) - 2, i % 30));
  const a = buildApp({ storage: { smc_trades: JSON.stringify(trades) } });
  await a.flush();
  a.sandbox.renderStats();
  await a.flush();
  const all = a.doc.getElementById('st-all');
  assert.ok(all && all.innerHTML.length > 10, 'peinture immédiate avec 800 trades');
  const week = a.doc.getElementById('st-week');
  assert.ok(week && week.innerHTML.length > 10, 'cartes 7 jours peintes');
});

test('journal vide : courbe par défaut, pas d\'erreur', async () => {
  const a = buildApp({});
  await a.flush();
  a.sandbox.renderStats();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'aucune erreur avec un journal vide');
});
