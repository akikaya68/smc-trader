/* Tests du calendrier éco (smc-news.js + backend /api/news) : extraction
   des devises d'un instrument, événements à venir, compte à rebours,
   sources (pont puis direct), carte UI. */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const RAW = [
  { title: 'Core PCE Price Index m/m', country: 'USD', date: '2026-12-23T08:30:00-05:00', impact: 'High', forecast: '0.2%', previous: '0.3%' },
  { title: 'CB Consumer Confidence', country: 'USD', date: '2026-12-22T10:00:00-05:00', impact: 'Medium', forecast: '101.6', previous: '103.3' },
  { title: 'German Bank Holiday', country: 'EUR', date: '2026-12-24T02:02:00-05:00', impact: 'Holiday' },
];

function makeNews(store, extra) {
  const sandbox = Object.assign({ console }, extra || {});
  sandbox.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'smc-news.js'), 'utf8'),
                  sandbox, { filename: 'smc-news.js' });
  return sandbox.SMC_NEWS;
}

test('currenciesOf : EUR/USD → EUR+USD, XAU/USD → USD seul, synthétique → rien', () => {
  const N = makeNews({});
  assert.equal(JSON.stringify(N.currenciesOf('EUR/USD')), JSON.stringify(['EUR', 'USD']));
  assert.equal(JSON.stringify(N.currenciesOf('xau/usd')), JSON.stringify(['USD']), 'l\'or n\'a pas d\'annonces propres : USD pilote');
  assert.equal(JSON.stringify(N.currenciesOf('FX Vol 20')), '[]');
  assert.equal(JSON.stringify(N.currenciesOf('')), '[]');
  assert.equal(JSON.stringify(N.currenciesOf('Volatility 75 Index')), '[]');
});

test('upcoming : garde les événements à venir, triés, passe les passés', () => {
  const N = makeNews({});
  const now = Date.parse('2026-12-22T10:10:00-05:00');
  const evs = [
    { title: 'A', date: '2026-12-21T08:00:00-05:00', impact: 'High' },
    { title: 'B', date: '2026-12-23T08:30:00-05:00', impact: 'High' },
    { title: 'C', date: '2026-12-22T10:00:00-05:00', impact: 'Medium' },
  ];
  const up = N.upcoming(evs, now);
  assert.equal(JSON.stringify(up.map((e) => e.title)), JSON.stringify(['C', 'B']), 'passé (> 30 min) exclu, tri croissant');
  assert.ok(up.every((e) => e.title !== 'A'));
});

test('countdown : minutes, heures et imminent', () => {
  const N = makeNews({});
  assert.equal(N.countdown(0), 'imminent');
  assert.equal(N.countdown(-5000), 'imminent');
  assert.equal(N.countdown(45 * 60000), 'dans 45 min');
  assert.equal(N.countdown((2 * 60 + 5) * 60000), 'dans 2 h 5 min');
  assert.equal(N.countdown(3 * 24 * 3600 * 1000), 'dans 3 j');
});

test('loadEvents : le pont est consulté en premier, puis le cache sert sans réseau', async () => {
  const store = { smc_wt_url: 'http://127.0.0.1:8787' };
  const fetches = [];
  const N = makeNews(store, {
    fetch: async (url) => {
      fetches.push(url);
      if (String(url).startsWith('http://127.0.0.1:8787')) {
        return { ok: true, json: async () => ({ count: 3, events: RAW }) };
      }
      throw new Error('ne devrait pas aller au direct');
    },
  });
  const first = await N.loadEvents();
  assert.equal(first.from, 'pont');
  assert.equal(fetches.length, 1);
  const second = await N.loadEvents();
  assert.equal(second.from, 'cache', '2ᵉ appel dans les 30 min : cache');
  assert.equal(fetches.length, 1, 'aucun nouveau fetch');
});

test('loadEvents : pont mort → flux direct en secours, normalisé', async () => {
  const store = { smc_wt_url: 'http://127.0.0.1:9999' };
  const N = makeNews(store, {
    fetch: async (url) => {
      if (String(url).startsWith('http://127.0.0.1:9999')) throw new TypeError(' réseau');
      return { ok: true, json: async () => RAW };
    },
  });
  const r = await N.loadEvents();
  assert.equal(r.from, 'direct');
  assert.equal(r.events.length, 3);
  assert.equal(r.events[0].country, 'USD');
});

test('loadEvents : rien de joignable → erreur honnête (pas d\'invention)', async () => {
  const N = makeNews({}, { fetch: async () => { throw new TypeError('CORS/réseau'); } });
  await assert.rejects(() => N.loadEvents(), /CORS|réseau/);
});

test('UI : la carte fondamental est injectée en tête de l onglet Analyse', async () => {
  const { buildApp } = require('./helpers/app.js');
  const a = buildApp();
  await a.flush();
  assert.deepEqual(a.bootErrors, [], 'démarrage sans erreur : ' + a.bootErrors.join(' | '));
  const card = a.doc.getElementById('news-card');
  assert.ok(card, 'carte #news-card présente');
  assert.ok(a.doc.getElementById('news-run'), 'bouton #news-run présent');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(/smc-news\.js/.test(html), 'script chargé par la page');
});

test('backend : /api/news exposé avec cache et filtres (tests Python)', () => {
  const py = fs.readFileSync(path.join(__dirname, '..', 'backend', 'tests', 'test_news.py'), 'utf8');
  assert.ok(/test_news_ok_with_filters/.test(py), 'test filtres présent');
  assert.ok(/test_events_cached_within_ttl/.test(py), 'test cache 30 min présent');
  const srv = fs.readFileSync(path.join(__dirname, '..', 'backend', 'server.py'), 'utf8');
  assert.ok(/api\/news/.test(srv) && /news_mod\.filter_events/.test(srv), 'endpoint branché');
});
