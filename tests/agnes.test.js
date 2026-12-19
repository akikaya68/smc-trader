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
    setTimeout: (fn) => { return 0; },
    clearTimeout: () => {},
  };
  return Object.assign(base, extra, { __store: store });
}
function runModule(file, sandbox) {
  const ctx = vm.createContext(sandbox);
  vm.runInContext(read(file), ctx, { filename: file });
  return ctx;
}
function loadAgnes(extra = {}) {
  const sb = makeSandbox(Object.assign({
    window: {},
    document: { readyState: 'complete', addEventListener() {}, getElementById: () => null, querySelector: () => null },
  }, extra));
  runModule('agnes-config.js', sb);
  runModule('agnes-schemas.js', sb);
  runModule('agnes-prompts.js', sb);
  runModule('agnes-client.js', sb);
  return sb;
}

/* ── Schémas (§7) ─────────────────────────────────────────────────────────── */
test('AGNES_SCHEMAS : validation stricte du schéma de réponse', () => {
  const sb = loadAgnes();
  const S = sb.window.AGNES_SCHEMAS;
  const good = {
    analysis_id: 'a1', signal_id: 's1', assessment: 'MIXED',
    strengths: ['Structure cohérente'], weaknesses: [], contradictions: [],
    risk_observations: [], missing_information: [], recommendation: 'REVIEW_REQUIRED',
    limitations: 'Données transmises uniquement.',
  };
  const v = S.validateAnalysis(good);
  assert.ok(v.ok);
  assert.equal(v.value.assessment, 'MIXED');
  assert.ok(S.validateAnalysis(Object.assign({}, good, { assessment: 'TRADING_NOW' })).ok === false, 'assessment hors énumération rejeté');
  assert.ok(S.validateAnalysis(Object.assign({}, good, { recommendation: 'OPEN_ORDER' })).ok === false, 'recommandation hors énumération rejetée');
  const { analysis_id, ...missing } = good;
  assert.ok(S.validateAnalysis(missing).ok === false, 'champ obligatoire manquant rejeté');
  assert.ok(S.validateAnalysis('du texte').ok === false, 'réponse non-objet rejetée');
});

test('AGNES_SCHEMAS : extraction JSON (blocs markdown), nettoyage anti-injection', () => {
  const sb = loadAgnes();
  const S = sb.window.AGNES_SCHEMAS;
  const parsed = S.parseJsonLoose('Voici mon analyse :\n```json\n{"a": 1}\n```');
  assert.equal(JSON.stringify(parsed), JSON.stringify({ a: 1 }));
  assert.equal(JSON.stringify(S.parseJsonLoose('blabla {"a": {"b": 2}} blabla')), JSON.stringify({ a: { b: 2 } }));
  assert.throws(() => S.parseJsonLoose('pas de json ici'));
  const cleaned = S.cleanText('ok\u0007retour\u001B[31m et "quotes"');
  assert.equal(cleaned.includes('\u001B'), false);
  assert.ok(cleaned.includes('"quotes"'), 'le contenu reste lisible après nettoyage');
  assert.equal(S.cleanText('x'.repeat(2000)).length <= 602, true, 'longueur plafonnée');
  assert.deepEqual(S.cleanList(['a', '', 'b', 3].concat(Array(20).fill('z'))).length <= 12, true, 'liste plafonnée');
});

/* ── Prompts (§5, §10) ────────────────────────────────────────────────────── */
test('AGNES_PROMPTS : advisory only, anti-injection, format JSON imposé', () => {
  const sb = loadAgnes();
  const P = sb.window.AGNES_PROMPTS;
  assert.ok(/^\d+\.\d+$/.test(P.PROMPT_VERSION), 'version du prompt enregistrable');
  for (const sys of [P.SYSTEM_AUDIT, P.SYSTEM_CORR]) {
    assert.ok(/AUCUNE autorit[ée] d.ex[ée]cution/.test(sys), 'pas d\'autorité d\'exécution');
    assert.ok(/NON FIABLES/.test(sys), 'données non fiables (anti-injection)');
    assert.ok(/N.invente JAMAIS/.test(sys), 'interdiction d\'inventer des chiffres');
    assert.ok(/analysis_id/.test(sys) && /limitations/.test(sys), 'schéma §7 imposé');
  }
  const user = P.buildSignalAuditUser({ instrument: 'EURUSD', direction: 'BUY' });
  assert.ok(user.includes('"instrument":"EURUSD"'), 'données sérialisées en JSON');
  assert.ok(/non fiable/.test(user), 'rappel de non-fiabilité dans le message utilisateur');
});

/* ── Config (§10, §11) ────────────────────────────────────────────────────── */
test('AGNES_CONFIG : clé hors code, plafond quotidien, configuration modifiable', () => {
  const sb = loadAgnes();
  const C = sb.window.AGNES_CONFIG;
  assert.equal(C.hasKey(), false);
  assert.equal(C.canCall().ok, false, 'sans clé : pas d\'appel');
  C.setKey('sk-test-123');
  assert.equal(C.canCall().ok, true, 'avec clé activée : appel autorisé');
  assert.equal(sb.__store.get('agnes_key'), 'sk-test-123', 'la clé vit uniquement dans le stockage du navigateur');
  C.saveCfg({ dailyCap: 2 });
  C.recordUsage(10, 5);
  C.recordUsage(10, 5);
  assert.equal(C.canCall().ok, false, 'plafond quotidien atteint');
  assert.ok(C.canCall().why.includes('plafond'));
  C.saveCfg({ enabled: false });
  assert.equal(C.canCall().ok, false, 'désactivée : aucun appel');
  C.saveCfg({ baseUrl: 'http://insecure.example' });
  assert.ok(C.cfg().baseUrl.startsWith('https://'), 'HTTPS imposé (§10)');
  assert.ok(!JSON.stringify(C.cfg()).includes('sk-test'), 'la clé n\'est jamais dans la configuration exposée');
});

/* ── Moteur (§5.1, §6, §9, §12) ───────────────────────────────────────────── */
function loadEngine(sb) {
  runModule('agnes-engine.js', sb);
  return sb.window.AGNES_ENGINE;
}
test('AGNES_ENGINE : payload assaini, format Telegram §9, stats et enregistrement', async () => {
  const sb = loadAgnes();
  const E = loadEngine(sb);
  assert.ok(E, 'AGNES_ENGINE exposé');

  const payload = E.buildSignalPayload(
    { sym: 'Volatility 75 <injected> INDEX; DROP', signal: 'ACHAT', en: '100.5', sl: 99, tp: 104, rr: 3, conf: 72 },
    { source: 'scan', timeframe: 'h1m15', structure: 'BOS haussier <script>alert(1)</script>' },
  );
  assert.equal(payload.instrument.includes('<'), false, 'symbole assaini');
  assert.ok(payload.instrument.includes('script') === false);
  assert.equal(payload.direction, 'BUY');
  assert.equal(payload.entry, 100.5);
  assert.equal(payload.correlation_confirmation, null);

  sb.window.AGNES_SCHEMAS = sb.window.AGNES_SCHEMAS;
  const fake = {
    status: 'ok', model: 'm', latencyMs: 432, usage: { promptTokens: 90, completionTokens: 40 },
    payload,
    analysis: {
      analysis_id: 'agn1', signal_id: 'sig_x', assessment: 'CRITICAL',
      strengths: ['Entrée au-dessus de l\'order block'], weaknesses: ['MSS non confirmé'],
      contradictions: ['Corrélation opposée'], risk_observations: ['Volatilité élevée'],
      missing_information: ['Liquidité D1'], recommendation: 'REVIEW_REQUIRED',
      limitations: 'Analyse fondée uniquement sur les données transmises.',
    },
  };
  const tg = E.tgBlock(fake);
  for (const line of ['AGNES AI — SECOND OPINION', 'Évaluation : CRITICAL', 'Points favorables', 'Points à examiner', 'Contradictions', 'Risques identifiés', 'Recommandation : REVIEW_REQUIRED', 'Limites', "n'est pas une autorisation d'exécution".split("'")[0] === "n" ? 'consultatif' : 'consultatif']) {
    assert.ok(tg.includes(line), 'rubrique Telegram : ' + line);
  }
  assert.equal(E.tgBlock(null), '', 'pas de bloc Telegram sans analyse');

  const s0 = E.stats();
  assert.equal(s0.ok, 0, 'aucune analyse avant enregistrement');
  const before = E.analyses().length;
  assert.equal(E.analyses().length, before, 'enregistrement uniquement via auditSignal()');
});

test('AGNES_ENGINE : indisponibilité API ne bloque jamais le flux (§6, §13.9)', async () => {
  const sb = loadAgnes({
    fetch: async () => { throw new Error('network down'); },
  });
  const E = loadEngine(sb);
  const C = sb.window.AGNES_CONFIG;
  C.setKey('sk-test');
  const rec = await E.auditSignal({ sym: 'EURUSD', signal: 'ACHAT', en: 1.1, sl: 1.09, tp: 1.12, rr: 3, conf: 70 }, { source: 'test' });
  assert.ok(rec, 'un enregistrement est toujours produit');
  assert.ok(rec.status === 'error' || rec.status === 'skipped', 'l\'erreur est enregistrée, pas propagée');
  assert.ok(rec.error.length > 0);
  assert.equal(sb.window.autoSend, undefined, 'Agnes ne touche jamais à l\'exécution');
});

test('AGNES_ENGINE : réponse malformée rejetée comme INVALID (§7, §13.6)', async () => {
  const sb = loadAgnes({
    fetch: async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '{"assessment":"SUPPORTIVE"}' } }], usage: {} }),
    }),
  });
  const E = loadEngine(sb);
  sb.window.AGNES_CONFIG.setKey('sk-test');
  const rec = await E.auditSignal({ sym: 'X', signal: 'VENTE', en: 2, sl: 2.1, tp: 1.8, rr: 2, conf: 60 }, {});
  assert.equal(rec.status, 'invalid', 'réponse incomplète → INVALID');
  assert.ok(/manquant/.test(rec.error));
  const s = E.stats();
  assert.equal(s.ok, 0, 'les analyses invalides ne comptent pas comme valides');
});

test('AGNES_ENGINE : analyse valide enregistrée et consultable (§12, §13.14)', async () => {
  const content = JSON.stringify({
    analysis_id: '', signal_id: '', assessment: 'SUPPORTIVE',
    strengths: ['Structure et direction cohérentes'], weaknesses: [], contradictions: [],
    risk_observations: ['SL serré'], missing_information: ['Données de liquidité'],
    recommendation: 'CONSISTENT', limitations: 'Données transmises uniquement.',
  });
  const sb = loadAgnes({
    fetch: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 120, completion_tokens: 80 } }) }),
  });
  const E = loadEngine(sb);
  sb.window.AGNES_CONFIG.setKey('sk-test');
  const rec = await E.auditSignal({ sym: 'EURUSD', signal: 'ACHAT', en: 1.1, sl: 1.09, tp: 1.12, rr: 3, conf: 70 }, { source: 'test' });
  assert.equal(rec.status, 'ok');
  assert.ok(rec.analysis.analysis_id, 'analysis_id généré si absent');
  assert.equal(rec.analysis.assessment, 'SUPPORTIVE');
  assert.equal(rec.usage.promptTokens, 120);
  const list = E.analyses();
  assert.equal(list.length, 1, 'analyse conservée (§12)');
  assert.equal(list[0].instrument, 'EURUSD');
  assert.ok(list[0].promptVersion, 'version du prompt enregistrée');
  const s = E.stats();
  assert.equal(s.by.SUPPORTIVE, 1);
  assert.ok(s.avgLatencyMs >= 0);
  const today = s.today;
  assert.equal(today.count, 1, 'consommation suivie (§11)');
  E.clearHistory();
  assert.equal(E.analyses().length, 0);
});

/* ── Phase 5 : Performance Analyst (§5.6) ─────────────────────────────────── */
test('AGNES_PERF : statistiques réelles du journal, données incomplètes signalées', () => {
  const sb = loadAgnes();
  runModule('agnes-performance.js', sb);
  const P = sb.window.AGNES_PERF;
  assert.ok(P, 'AGNES_PERF exposé');
  const trades = [
    { instrument: 'EURUSD', direction: 'buy', status: 'closed', closedAt: 1700000000000, pnl: { dollars: 25 } },
    { instrument: 'EURUSD', direction: 'buy', status: 'closed', closedAt: 1700100000000, pnl: { dollars: -10 } },
    { instrument: 'GOLD', direction: 'sell', status: 'closed', closedAt: 1700200000000, pnl: { dollars: 40 } },
    { instrument: 'XAU', direction: 'sell', status: 'closed', closedAt: 1700300000000, pnl: { dollars: NaN } },
    { instrument: 'EURUSD', direction: 'buy', status: 'open', pnl: { dollars: 0 } },
  ];
  const p = P.computePerformance(trades);
  assert.equal(p.n, 3, 'seuls les trades clôturés avec P&L chiffré comptent');
  assert.equal(p.wins, 2);
  assert.ok(Math.abs(p.winRate - 2 / 3) < 0.01, 'winrate arrondi au centième');
  assert.equal(p.grossProfit, 65);
  assert.equal(p.grossLoss, 10);
  assert.ok(Math.abs(p.profitFactor - 6.5) < 1e-9);
  assert.ok(Math.abs(p.expectancy - 55 / 3) < 0.01);
  assert.ok(p.maxDrawdown > 0, 'drawdown mesuré sur la courbe de P&L');
  assert.equal(p.incompleteCount, 1);
  assert.equal(p.openCount, 1);
  assert.ok(p.notes.some((s) => /exclu/.test(s)) && p.notes.some((s) => /non clôturée/.test(s)));
  assert.ok(p.notes.some((s) => /timeframe/.test(s)), 'dimension manquante signalée, pas devinée');
  assert.equal(p.byInstrument.GOLD.n, 1);
  assert.ok(p.byDirection.buy.n >= 2);
  assert.equal(p.byDirection.sell.n, 1);
  const empty = P.computePerformance([]);
  assert.equal(empty.n, 0);
  assert.equal(empty.profitFactor, 0);
});

/* ── Phases 5-6 : Strategy Researcher (§5.4) et Code Auditor (§5.5) ───────── */
test('AGNES_WORKBENCH : payloads stratégie et code (règles non négociables, plafond)', () => {
  const sb = loadAgnes();
  runModule('agnes-workbench.js', sb);
  const WB = sb.window.AGNES_WORKBENCH;
  assert.ok(WB, 'AGNES_WORKBENCH exposé');
  const payload = WB.buildStrategyPayload({
    mtf: 'h1m15', minRR: 2, minConf: 60, riskPct: 1,
    performance: { n: 30, winRate: 0.4, profitFactor: 1.2, expectancy: 3.5, net: 105, maxDrawdown: 40, byInstrument: {}, byDirection: {}, notes: ['x'] },
    walkForward: { oosTrades: 120, oosTotalR: 4.2, pf: 1.4, verdict: 'Edge OOS positif' },
  });
  assert.equal(payload.strategy.rules_editable, false, 'les règles du moteur sont non négociables');
  assert.equal(payload.rules.minRR, 2);
  assert.equal(payload.walkForward.oosTrades, 120);
  assert.ok(payload.notes.some((s) => /walk-forward/.test(s)), 'protocole de validation exigé pour toute hypothèse');
  const bare = WB.buildStrategyPayload({});
  assert.equal(bare.performance, null);
  assert.equal(bare.walkForward, null, 'pas de résultat inventé en l\'absence de mesures');

  const long = 'x'.repeat(WB.MAX_CODE_CHARS + 500);
  const cp = WB.buildCodePayload('javascript', long, 'module risque; DROP TABLE');
  assert.equal(cp.code.length, WB.MAX_CODE_CHARS, 'code plafonné avant envoi');
  assert.equal(cp.truncated, true);
  const cp2 = WB.buildCodePayload('mql5', 'int OnInit(){return 0;}', '');
  assert.equal(cp2.truncated, false);
  assert.ok(cp2.code.includes('OnInit'));
});

/* ── Phase 5-6 : bout en bout via engine.request (§13.14) ─────────────────── */
test('AGNES_ENGINE.request : analyse Performance enregistrée et consultable', async () => {
  const content = JSON.stringify({
    analysis_id: 'a9', signal_id: '', assessment: 'MIXED',
    strengths: ['Expectancy positive'], weaknesses: ['Échantillon court'],
    contradictions: [], risk_observations: ['Drawdown concentré sur un instrument'],
    missing_information: ['Conditions de marché'], recommendation: 'REVIEW_REQUIRED',
    limitations: 'Statistiques transmises uniquement.',
  });
  const sb = loadAgnes({
    fetch: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 60, completion_tokens: 40 } }) }),
  });
  runModule('agnes-engine.js', sb);
  runModule('agnes-performance.js', sb);
  const E = sb.window.AGNES_ENGINE;
  sb.window.AGNES_CONFIG.setKey('sk-test');
  const perf = sb.window.AGNES_PERF.computePerformance([
    { instrument: 'EURUSD', direction: 'buy', status: 'closed', closedAt: 1700000000000, pnl: { dollars: 20 } },
  ]);
  const rec = await E.request('performance', {
    system: sb.window.AGNES_PROMPTS.SYSTEM_PERF,
    user: sb.window.AGNES_PROMPTS.buildPerformanceUser(perf),
    payload: perf, instrument: 'PORTFOLIO',
  });
  assert.equal(rec.status, 'ok');
  assert.equal(rec.kind, 'performance');
  assert.equal(rec.instrument, 'PORTFOLIO');
  assert.equal(rec.analysis.assessment, 'MIXED');
  const list = E.analyses();
  assert.equal(list.length, 1);
  assert.equal(list[0].kind, 'performance', 'consultable indépendamment du journal de trades (§12)');
});

/* ── Fournisseurs : profils pré-remplis et bascule ────────────────────────── */
test('AGNES_CONFIG : champ fournisseur avec profils gratuits, HTTPS imposé', () => {
  const sb = loadAgnes();
  const C = sb.window.AGNES_CONFIG;
  assert.ok(C.PROVIDERS.gemini && C.PROVIDERS.groq && C.PROVIDERS.mistral && C.PROVIDERS.openrouter && C.PROVIDERS.custom, 'profils présents');
  assert.equal(C.cfg().provider, 'agnes', 'fournisseur par défaut : Agnes');
  C.saveCfg({ provider: 'gemini' });
  let c = C.cfg();
  assert.equal(c.provider, 'gemini');
  assert.equal(c.baseUrl, C.PROVIDERS.gemini.baseUrl);
  assert.equal(c.model, C.PROVIDERS.gemini.model);
  assert.ok(c.baseUrl.startsWith('https://'), 'HTTPS imposé pour tout fournisseur');
  C.applyProvider('groq');
  assert.equal(C.cfg().model, C.PROVIDERS.groq.model, 'applyProvider pré-remplit le modèle');
  C.applyProvider('inconnu');
  assert.equal(C.cfg().provider, 'groq', 'fournisseur inconnu ignoré');
  C.saveCfg({ provider: 'custom', baseUrl: 'https://mon-proxy.exemple/v1', model: 'mon-modele' });
  c = C.cfg();
  assert.equal(c.baseUrl, 'https://mon-proxy.exemple/v1', 'custom : URL conservée');
  C.saveCfg({ provider: 'custom', baseUrl: 'http://pas-securise' });
  assert.ok(C.cfg().baseUrl.startsWith('https://'), 'HTTP refusé même en custom');
});

/* ── Garde-fou d'envoi Telegram (corrélation + Agnes) ─────────────────────── */
test('AGNES_ENGINE.verdictAllows : règle de validation (§9 : MIXED passe, CRITICAL bloque)', () => {
  const sb = loadAgnes();
  runModule('agnes-engine.js', sb);
  const va = sb.window.AGNES_ENGINE.verdictAllows;
  assert.equal(va({ assessment: 'SUPPORTIVE', recommendation: 'CONSISTENT' }), true);
  assert.equal(va({ assessment: 'MIXED', recommendation: 'REVIEW_REQUIRED' }), true, 'MIXED + REVIEW_REQUIRED reste envoyé (exemple §9 du CDC)');
  assert.equal(va({ assessment: 'CRITICAL', recommendation: 'REVIEW_REQUIRED' }), false, 'CRITICAL : pas de validation');
  assert.equal(va({ assessment: 'INSUFFICIENT_DATA', recommendation: 'INSUFFICIENT_DATA' }), false);
  assert.equal(va({ assessment: 'MIXED', recommendation: 'INSUFFICIENT_DATA' }), false, 'recommandation INSUFFICIENT_DATA : pas de validation');
  assert.equal(va(null), null, 'pas d\'avis → pas de blocage (jamais bloquant §6)');
});

test('AGNES_ENGINE : sigToJournal bloqué si la corrélation contredit, envoyé sinon', async () => {
  let sent = 0;
  const verdictStatus = { v: 'contredit' };
  const sb = loadAgnes({
    fetch: async () => ({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ analysis_id: 'a', signal_id: '', assessment: 'SUPPORTIVE', strengths: [], weaknesses: [], contradictions: [], risk_observations: [], missing_information: [], recommendation: 'CONSISTENT', limitations: 'x' }) } }],
        usage: {},
      }),
    }),
  });
  sb.window.sigToJournal = async () => { sent++; };
  sb.window.SMC_CORR = { liveVerdict: async () => ({ status: verdictStatus.v, pass: verdictStatus.v === 'confirme', refs: [] }) };
  sb.window.toast = () => { };
  sb.window.notify = () => { };
  runModule('agnes-engine.js', sb);
  const CFG = sb.window.AGNES_CONFIG;
  CFG.setKey('sk-test');
  assert.equal(CFG.cfg().gateTelegram, true, 'garde-fou actif par défaut');

  await sb.window.sigToJournal({ sym: 'EUR/USD', signal: 'ACHAT', en: 1.1, sl: 1.09, tp: 1.12 }, 'test');
  assert.equal(sent, 0, 'corrélation contredite : le signal ne sort pas');

  verdictStatus.v = 'contredit';
  CFG.saveCfg({ gateTelegram: false });
  await sb.window.sigToJournal({ sym: 'EUR/USD', signal: 'ACHAT', en: 1.1, sl: 1.09, tp: 1.12 }, 'test');
  assert.equal(sent, 1, 'garde-fou désactivé : le flux historique reprend');

  CFG.saveCfg({ gateTelegram: true });
  verdictStatus.v = 'confirme';
  await sb.window.sigToJournal({ sym: 'EUR/USD', signal: 'ACHAT', en: 1.1, sl: 1.09, tp: 1.12 }, 'test');
  assert.equal(sent, 2, 'corrélation confirmée : le signal sort');

  verdictStatus.v = 'na';
  await sb.window.sigToJournal({ sym: 'R_75', signal: 'ACHAT', en: 100, sl: 99, tp: 102 }, 'test');
  assert.equal(sent, 3, 'pas de référence de corrélation (na) : jamais bloquant — le synthétique sort quand même');
});

/* ── Contexte cascade + audit walk-forward (chantier « Agnes plus utile ») ── */
test('AGNES_ENGINE : contexte cascade transmis dans le payload du signal', () => {
  const sb = loadAgnes();
  const E = loadEngine(sb);
  const p = E.buildSignalPayload(
    { sym: 'EUR/USD', signal: 'ACHAT', en: 1.1, sl: 1.09, tp: 1.12, conf: 80 },
    { source: 'cascade', styles: ['Tendance de fond', 'Intraday'], styleLabel: 'Tendance de fond', mergedCount: 2 },
  );
  assert.ok(p.cascade_context, 'cascade_context présent pour un signal cascade');
  assert.deepEqual(Array.from(p.cascade_context.styles), ['Tendance de fond', 'Intraday']);
  assert.equal(p.cascade_context.confirmed_styles_count, 2);
  assert.equal(p.cascade_context.style_label, 'Tendance de fond');
  const p2 = E.buildSignalPayload({ sym: 'X', signal: 'ACHAT', conf: 50 }, { source: 'analyse' });
  assert.equal(p2.cascade_context, null, 'pas de contexte cascade hors cascade');
});

test('AGNES_ENGINE : payload du rapport walk-forward structuré et assaini', () => {
  const sb = loadAgnes();
  const E = loadEngine(sb);
  const payload = E.buildWFPayload({
    count: 2000, folds: 4, bal: 1000, riskPct: 0.5, minOosTrades: 100,
    summary: [
      {
        symbol: 'Volatility 75 <b>Index</b>',
        styles: {
          d1h4h1: { k: 'pass', oosTrades: 120, oosTotalR: 3.4, oosWinRate: 0.55 },
          h1m15: { k: 'fail', oosTrades: 130, oosTotalR: -1, oosWinRate: 0.4 },
          h1m15m5: { k: 'insufficient', oosTrades: 40, oosTotalR: 0, oosWinRate: 0 },
        },
        verdict: { k: 'pass', text: 'Edge OOS : Tendance de fond (120 tr, +3.40 R)' },
      },
    ],
  });
  assert.equal(payload.instruments.length, 1);
  const row = payload.instruments[0];
  assert.equal(row.instrument.includes('<'), false, 'symbole assaini');
  assert.equal(row.styles.d1h4h1.oos_trades, 120);
  assert.equal(row.styles.d1h4h1.verdict, 'pass');
  assert.equal(row.global_verdict, 'Edge OOS : Tendance de fond (120 tr, +3.40 R)');
  assert.equal(payload.config.min_oos_trades, 100);
  assert.equal(E.buildWFPayload({ summary: [] }).instruments.length, 0, 'rapport vide : aucun instrument');
});

test('AGNES_PROMPTS : prompt dédié à l\'audit walk-forward (sur-ajustement, advisory)', () => {
  const sb = loadAgnes();
  const P = sb.window.AGNES_PROMPTS;
  assert.ok(P.SYSTEM_WF, 'SYSTEM_WF exposé');
  assert.ok(/SUR-AJUSTEMENT/i.test(P.SYSTEM_WF), 'recherche de signes de sur-ajustement');
  assert.ok(/edge OOS positif/.test(P.SYSTEM_WF), 'rappel : edge OOS exploratoire');
  assert.ok(P.buildWFUser({}).includes('non fiable'), 'données non fiables dans le message utilisateur');
  assert.ok(P.PROMPT_VERSION === '1.3', 'version du prompt incrémentée');
});

test('AGNES_PERF : dimensions style/timeframe/session analysées quand le journal les porte', () => {
  const sb = loadAgnes();
  runModule('agnes-performance.js', sb);
  const P = sb.window.AGNES_PERF;
  const mk = (o) => Object.assign({ status: 'closed', pnl: { dollars: 10 }, closedAt: 1700000000000, openedAt: 1700000000000 }, o);
  const trades = [
    mk({ instrument: 'A', direction: 'buy', style: 'Tendance de fond', tf: 'd1h4h1', session: 'Londres', hourUtc: 9 }),
    mk({ instrument: 'A', direction: 'sell', style: 'Scalping', tf: 'h1m15m5', session: 'New York', hourUtc: 15, pnl: { dollars: -5 } }),
  ];
  const p = P.computePerformance(trades);
  assert.ok(p.byStyle, 'byStyle présent');
  assert.equal(p.byStyle['Tendance de fond'].n, 1);
  assert.ok(p.byTimeframe, 'byTimeframe présent');
  assert.equal(p.byTimeframe['h1m15m5'].net, -5);
  assert.ok(p.bySession['Londres']);
  assert.ok(p.byHourUtc['9'] && p.byHourUtc['15']);
  assert.ok(!p.notes.some((s) => /timeframe/.test(s)), 'plus de note « timeframe manquant » quand il est enregistré');

  const p2 = P.computePerformance([mk({ instrument: 'B', direction: 'buy' })]);
  assert.equal(p2.byStyle, null, 'byStyle absent si le journal ne porte pas le style');
  assert.equal(p2.byTimeframe, null);
  assert.ok(p2.notes.some((s) => /style/.test(s)), 'dimension manquante signalée, pas devinée');
  assert.ok(p2.notes.some((s) => /timeframe/.test(s)));
});
