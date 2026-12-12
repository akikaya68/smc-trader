/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · MARKETPLACE SCANNER v2  (module autonome, sans dépendance UI)
   ---------------------------------------------------------------------------
   - Scanne TOUT le marché disponible (Deriv) : forex, métaux, indices, crypto,
     indices synthétiques — regroupé par famille
   - 3 portées : marché entier / familles / sélection (cartes de paires)
   - Intervalle 15 min (ou 5/30/60), mêmes options que l'onglet Analyse
   - Filtres anti-bruit : confiance, R/R, ATR, jour de semaine, heures ouvrées
   - Envoi MT5 : limit ou marché, plafond de positions, doublon par symbole+sens,
     verrou anti-doublon, résolution du nom de symbole via le pont
   - Journal intégré depuis MT5 (positions, ordres, clôtures) + rapport journalier
     19:01 et hebdomadaire dimanche 19:00 (Telegram + notification + archivage)
   - API : window.SMC_MARKET (contrôlable par le HTML et par la console)
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.SMC_MARKET) return;

  const LS_ON = 'smc_market_on', LS_LOG = 'smc_market_log', LS_SEL = 'smc_market_sel',
    LS_SENT = 'smc_market_sent', LS_RISK = 'smc_market_risk', LS_J = 'smc_market_journal',
    LS_REP = 'smc_market_reports', LS_BASELINE = 'smc_market_baseline';

  const $ = (id) => document.getElementById(id);
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } },
  };
  const escapeHtml = (value) => String(value == null ? '' : value)
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtMoney = (v) => (v >= 0 ? '+' : '') + Number(v || 0).toFixed(2) + '$';
  const num = (v, d) => (v == null || isNaN(v) ? '—' : (+v).toFixed(d == null ? 5 : d));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  /* ─────────────────── Familles dérivées des métadonnées Deriv ───────────── */
  function familyOf(s) {
    const m = (s.market || '').toLowerCase(), sub = (s.submarket || '').toLowerCase(), n = (s.name || '');
    if (m.includes('synthetic')) return 'Synthétiques';
    if (m.includes('crypto')) return 'Crypto';            // cryBTCUSD = cryptos réelles
    if (m.includes('commodit')) return /gold|silver|platinum|palladium/i.test(n) ? 'Métaux' : 'Matières premières';
    if (m.includes('indice')) return /us\b|us |nasdaq|dow|s&p|wall street|us ?30|us ?500/i.test(sub + ' ' + n) ? 'Indices US' : 'Indices Europe';
    if (m.includes('forex')) return 'Forex';
    if (m.includes('energy') || m.includes('oil') || m.includes('gas')) return 'Matières premières';
    return 'Autres';
  }
  const FAMILY_ORDER = ['Forex', 'Métaux', 'Crypto', 'Indices US', 'Indices Europe', 'Matières premières', 'Synthétiques', 'Autres'];

  /* Marché connu = union Deriv + SFX ; le scanner travaille sur Deriv */
  const markets = { symbols: null, cached: 0 };
  async function loadMarket(force) {
    if (markets.symbols && !force && Date.now() - markets.cached < 3600e3) return markets.symbols;
    if (!D.open) {
      const ok = await derivConnect();
      if (!ok) throw new Error('Connexion au flux Deriv impossible');
    }
    const r = await derivReq({ active_symbols: 'brief' });
    const list = (r.active_symbols || []).map((s) => ({
      name: s.underlying_symbol_name || s.display_name || s.symbol,
      code: s.underlying_symbol || s.symbol,
      market: s.market || '', submarket: s.submarket || '',
      submarket_display: s.submarket_display || '',
      open: !!s.exchange_is_open,
      data: s.open || '', pip: parseFloat(s.pip || 0),
    }));
    list.forEach((s) => { if (s.code && s.name) (window.SC_DERIV_MAP = window.SC_DERIV_MAP || {}); if (s.code) DERIV_MAP[s.name] = s.code; });
    markets.symbols = list; markets.cached = Date.now();
    return list;
  }
  function byFamily(list) {
    const m = {};
    for (const s of list) { const f = familyOf(s); (m[f] = m[f] || []).push(s); }
    for (const f of Object.keys(m)) m[f].sort((a, b) => a.name.localeCompare(b.name));
    return m;
  }

  /* ─────────────────────────── Configuration ───────────────────────────── */
  const CFG = () => Object.assign({
    mode: 'market', families: [], symbols: [],
    mtf: 'h1m15', rr: 2, conf: 55, entry: 'market', auto: 'both',
    every: 15, maxPos: 3, filterATR: false, weekdaysOnly: true, hoursOnly: false,
    sessions: [7, 22], scopeLimit: 120,
  }, LS.get('smc_market_cfg', {}));
  const saveCfg = (c) => LS.set('smc_market_cfg', Object.assign(CFG(), c));

  const TF_OF = { h4h1: ['H4', 'H1'], h1m15: ['H1', 'M15'], h4h1m5: ['H4', 'H1', 'M5'], h1m15m5: ['H1', 'M15', 'M5'] };

  /* ─────────────────────────── État du scanner ─────────────────────────── */
  const S = {
    run: false, timer: null, scanId: 0, nextAt: null, last: null,
    progress: { done: 0, total: 0, symbol: '', errors: 0 },
    results: LS.get(LS_LOG, []),
  };

  /* Heure ouvrée : weekday + plage horaire locale du VPS */
  function isSessionOpen(cfg) {
    const now = new Date();
    if (cfg.weekdaysOnly && (now.getDay() === 0 || now.getDay() === 6)) return { ok: false, why: 'week-end (marche fermé)' };
    if (cfg.hoursOnly) {
      const h = now.getHours() + now.getMinutes() / 60, a = +cfg.sessions[0], b = +cfg.sessions[1];
      if (h < a || h > b) return { ok: false, why: 'hors plage horaire (' + a + 'h–' + b + 'h)' };
    }
    return { ok: true };
  }

  /* VOLATILITÉ : ATR% minimal pour éviter les marchés morts.
     ATTENTION : getCandles() du site renvoie {time,open,high,low,close}
     (et non {h,l,c}) — l'ancienne version lisait des champs inexistants,
     donc l'ATR valait toujours 0 et le filtre ne filtrait rien. */
  function atrPct(c, n = 14) {
    if (!c || c.length < n + 2) return 0;
    const H = (x) => (x.h != null ? x.h : x.high), L = (x) => (x.l != null ? x.l : x.low), C = (x) => (x.c != null ? x.c : x.close);
    let s = 0;
    for (let i = c.length - n; i < c.length; i++) {
      const tr = Math.max(H(c[i]) - L(c[i]), Math.abs(H(c[i]) - C(c[i - 1])), Math.abs(L(c[i]) - C(c[i - 1])));
      s += tr;
    }
    const atr = s / n, last = C(c[c.length - 1]);
    return last ? (atr / last) * 100 : 0;
  }

  /* Distance minimale de stop exigée par le broker (mise en cache).
     Politique retenue : le SL reste celui de l'Order Block ; on ne recadre plus
     après coup — on REFUSE le setup si son stop est sous ce plancher.
     Garde-fou local quand MT5 n'est pas joignable. */
  const _stopFloor = new Map();
  async function stopFloor(symbol, price) {
    const key = symbol;
    if (_stopFloor.has(key)) return _stopFloor.get(key);
    let floor = price * 0.001;               // repli : 0,1 % du prix
    try {
      if (window.MT5Link && MT5Link.configured()) {
        const info = await MT5Link.api('/symbol/' + encodeURIComponent(symbol));
        const minDist = (info.stopsLevel || 0) * (info.point || 0);
        if (minDist > 0) floor = minDist * 1.1;
      }
    } catch (e) { /* pont indisponible : garde-fou local */ }
    _stopFloor.set(key, floor);
    return floor;
  }

  /* ─────────────────────────── Taille de position MT5 ───────────────────── */
  async function volumeFor(symbol, entry, sl, tp, side, cfg) {
    const r = await MT5Link.api('/risk/calculate', {
      method: 'POST',
      body: { symbol, entry, sl, tp, side, riskPct: riskPct() },
    });
    const volume = Number(r && r.volume);
    const actualRisk = Number(r && r.actualRisk);
    const riskMoney = Number(r && r.riskMoney);
    const rr = Number(r && r.rr);
    if (!(Number.isFinite(volume) && volume > 0
      && Number.isFinite(actualRisk) && actualRisk > 0
      && Number.isFinite(riskMoney) && riskMoney > 0
      && Number.isFinite(rr))) {
      throw new Error('Réponse incomplète du calculateur de risque MT5');
    }
    if (actualRisk > riskMoney * 1.02) throw new Error('Lot minimum du broker supérieur au risque autorisé');
    if (rr < cfg.rr) throw new Error('R/R calculé ' + rr.toFixed(2) + ' inférieur au minimum ' + cfg.rr);
    return { vol: volume, info: r };
  }

  /* Risque unique du site : « Gestion du risque » (Réglages) fait foi.
     L'ancien scanner lisait smc_market_risk, une clé que PERSONNE n'écrivait. */
  function riskPct() {
    const stored = localStorage.getItem('smc_risk');
    let r = { risk: 1 };
    if (stored) {
      try { r = JSON.parse(stored); }
      catch (e) { throw new Error('Réglage de risque invalide'); }
    }
    const value = Number(r && r.risk);
    if (!(Number.isFinite(value) && value > 0 && value <= 10)) throw new Error('Risque configuré invalide (attendu : 0–10 %)');
    return value;
  }

  /* ─────────────────────────── Envoi MT5 ─────────────────────────────────── */
  async function sendSignal(r, cfg) {
    if (!window.MT5Link || !MT5Link.configured()) return { ok: false, why: 'MT5 non configuré' };
    const sym = r.symbol;
    const side = r.signal === 'ACHAT' ? 'buy' : 'sell';
    // doublon : même symbole + même sens dans les 4 h
    const sent = LS.get(LS_SENT, {}), key = sym + '|' + side, now = Date.now();
    if (sent[key] && now - sent[key] < 4 * 3600e3) return { ok: false, why: 'déjà envoyé récemment' };
    // positions + ordres en cours côté MT5
    let positions = [], orders = [];
    try { positions = await MT5Link.positions(); orders = await MT5Link.orders(); } catch (e) { return { ok: false, why: 'MT5 injoignable' }; }
    if (positions.some((p) => p.symbol === sym) || orders.some((o) => o.symbol === sym)) return { ok: false, why: 'symbole déjà en cours' };
    if (positions.length + orders.length >= cfg.maxPos) return { ok: false, why: 'plafond de ' + cfg.maxPos + ' positions / ordres' };
    if (cfg.auto === 'none' || cfg.auto === 'journal') return { ok: false, why: 'envoi MT5 désactivé' };

    let volRes;
    try { volRes = await volumeFor(sym, r.entry, r.sl, r.tp, side, cfg); }
    catch (e) { return { ok: false, why: 'calcul du risque impossible, ordre bloqué : ' + (e.message || e) }; }
    const vol = volRes.vol;
    let out;
    // ENTREE SMC : le prix ne se poursuit pas. Si le signal vient d'un retest
    // OB/FVG, on place systématiquement un ordre LIMIT sur la zone, quel que
    // soit le réglage « entrée instantanée » (le marché immédiat sortirait de la zone).
    const useLimit = cfg.entry === 'limit' || r.needRetest === true;
    sent[key] = now;
    LS.set(LS_SENT, sent);
    try {
      if (useLimit) {
        out = await MT5Link.pending({ symbol: sym, side, kind: 'limit', price: r.entry, volume: vol, sl: r.sl, tp: r.tp, comment: 'SMC Scan' });
      } else {
        out = await MT5Link.market({ symbol: sym, side, volume: vol, sl: r.sl, tp: r.tp, comment: 'SMC Scan' });
      }
    } catch (e) {
      return { ok: false, ambiguous: true, why: 'résultat MT5 indéterminé; nouvel essai bloqué 4 h : ' + (e.message || e) };
    }
    if (out && out.success === true) {
      return {
        ok: true, ticket: out.ticket, volume: vol, price: out.price, pending: useLimit,
        text: (useLimit ? '⏳ RETEST LIMIT placé' : '✅ Position ouverte') + ' ' + sym + ' ' + vol + ' lot',
      };
    }
    if (out && out.success === false) {
      delete sent[key];
      LS.set(LS_SENT, sent);
      return { ok: false, why: (out.message || out.stringCode) || 'refusé' };
    }
    return { ok: false, ambiguous: true, why: 'réponse MT5 indéterminée; nouvel essai bloqué 4 h' };
  }

  /* ─────────────────────────── Journal MT5 intégré ───────────────────────── */
  async function syncJournal() {
    if (!window.MT5Link || !MT5Link.configured()) return { ok: false };
    try {
      const snap = await MT5Link.snapshot(Date.now() - 7 * 864e5);
      const prev = LS.get(LS_J, {});
      LS.set(LS_J, { account: snap.account, positions: snap.positions, orders: snap.orders, deals: (snap.deals || []).slice(-400), updatedAt: Date.now() });
      // nouveautés : clôtures détectées depuis le dernier passage
      const seen = prev.deals ? prev.deals.map((d) => d.ticket) : [];
      const fresh = (snap.deals || []).filter((d) => d.entry === 1 && !seen.includes(d.ticket));
      fresh.forEach((d) => {
        const t = '📕 Clôture ' + d.symbol + ' · ' + (d.profit >= 0 ? '+' : '') + d.profit.toFixed(2) + ' · ' + (d.reason || '');
        if (window.notify) try { window.notify('MT5 · position fermée', t); } catch (e) { }
        if (typeof tgSend === 'function') tgSend('*' + t + '*');
      });
      const baseline = LS.get(LS_BASELINE, null);
      if (!baseline) LS.set(LS_BASELINE, { at: Date.now(), balance: snap.account.balance });
      return { ok: true, data: snap, fresh };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  /* ─────────────────────────── Scan d'un symbole ─────────────────────────── */
  async function analyseSymbol(symObj, cfg) {
    const tfs = TF_OF[cfg.mtf] || TF_OF.h1m15;
    const res = {}; let lastC = null;
    for (const tf of tfs) {
      const c = (await getCandles(symObj.name, tf, 200)).slice(0, -1);
      const r = analyzeTF(c);
      if (r) res[tf] = r;
      lastC = c;
      await new Promise((r2) => setTimeout(r2, 350));
    }
    if (!lastC || !lastC.length) throw new Error('données insuffisantes');
    const syn = synthesize(res, cfg.mtf);
    if (!syn) throw new Error('synthèse impossible');
    const price = lastC[lastC.length - 1].close;
    const lv = levels(res, syn, price);
    const ap = atrPct(lastC);
    const o = {
      ts: Date.now(), id: S.scanId + '-' + symObj.name,
      symbol: symObj.name, code: symObj.code, family: familyOf(symObj),
      signal: syn.signal, conf: syn.conf,
      entry: lv.en, sl: lv.sl, tp: lv.tp, rr: lv.rrNum, rrTxt: lv.rr, atr: ap, price,
      srcEntry: lv.sourceEntry || null, srcSL: lv.sourceSL || null, srcTP: lv.sourceTP || null,
      needRetest: lv.sourceEntry === 'OB' || lv.sourceEntry === 'FVG',
    };
    o.ok = false; o.reason = '';
    const stopDist = Math.abs(lv.en - lv.sl);
    const floor = await stopFloor(symObj.name, price);
    o.stopDist = stopDist;
    o.stopFloor = floor;
    // DÉCISION PARTAGÉE (smc-decide.js) : mêmes règles qu'Analyse et Backtest.
    // Si le moteur n'est pas chargé, on retombe sur l'ancienne logique locale.
    if (window.SMC_DECIDE) {
      const d = window.SMC_DECIDE.decide(res, syn, price, window.SMC_DECIDE.settings({
        mtf: cfg.mtf, minRR: cfg.rr, minConf: cfg.conf, stopFloor: floor,
      }));
      o.ok = d.ok;
      o.reason = d.ok ? '' : d.reason;
      if (cfg.filterATR && ap < 0.05 && o.ok) { o.ok = false; o.reason = 'volatilité trop faible (ATR ' + ap.toFixed(3) + '%)'; }
    } else if (syn.signal === 'ATTENDRE') o.reason = 'ATTENDRE';
    else if (syn.conf <= cfg.conf) o.reason = 'confiance ' + syn.conf + '% ≤ ' + cfg.conf + '%';
    else if (!(lv.rrNum >= cfg.rr)) o.reason = 'R/R ' + lv.rrNum.toFixed(2) + ' < ' + cfg.rr;
    else if (stopDist < floor) o.reason = 'SL trop serré (' + stopDist.toPrecision(4) + ' < plancher broker ' + floor.toPrecision(4) + ')';
    else if (cfg.filterATR && ap < 0.05) o.reason = 'volatilité trop faible (ATR ' + ap.toFixed(3) + '%)';
    else o.ok = true;
    return o;
  }

  /* Pré-charge le plancher de stop de chaque symbole depuis MT5 (une fois par scan) */
  async function primeStopFloors(symbols) {
    if (!window.MT5Link || !MT5Link.configured()) return;
    await Promise.all(symbols.slice(0, 60).map(async (s) => {
      try {
        if (_stopFloor.has(s)) return;
        const info = await MT5Link.api('/symbol/' + encodeURIComponent(s));
        const minDist = (info.stopsLevel || 0) * (info.point || 0);
        if (minDist > 0) _stopFloor.set(s, minDist * 1.1);
      } catch (e) { }
    }));
  }

  /* ─────────────────────────── Boucle de scan ────────────────────────────── */
  function logPush(o) {
    const log = S.results;
    log.unshift(o);
    S.results = log.slice(0, 300);
    LS.set(LS_LOG, S.results);
  }

  async function scanOnce() {
    if (S.run) return { ok: false, why: 'scan déjà en cours' };
    const cfg = CFG();
    const sess = isSessionOpen(cfg);
    if (!sess.ok) { S.last = { ts: Date.now(), why: sess.why, n: 0 }; paint(); return { ok: false, why: sess.why }; }
    if (cfg.auto !== 'journal' && cfg.auto !== 'none' && (!window.MT5Link || !MT5Link.configured() || !MT5Link.status().online)) {
      S.last = { ts: Date.now(), why: 'MT5 non connecté : scan en mode alertes', n: 0 }; paint();
    }
    S.run = true; S.scanId = Date.now();
    const t0 = Date.now();
    let closed = false;
    try {
      const all = await loadMarket(false);
      const fam = byFamily(all);
      let list = [];
      if (cfg.mode === 'market') list = all.slice();
      else if (cfg.mode === 'families') (cfg.families.length ? cfg.families : Object.keys(fam)).forEach((f) => list.push(...(fam[f] || [])));
      else list = (cfg.symbols || []).map((n) => all.find((s) => s.name === n)).filter(Boolean);
      list = list.filter((s) => s.open);
      // échantillonnage équitable par famille (mode marché) : jamais 5 familles prises par ordre alphabétique
      if (cfg.mode === 'market') {
        const byF = byFamily(list), picked = [];
        const groups = FAMILY_ORDER.map((f) => ({ f, s: (byF[f] || []).slice() })).filter((g) => g.s.length);
        let round = 0;
        while (picked.length < Math.min(+cfg.scopeLimit || 150, list.length)) {
          let added = false;
          for (const g of groups) { if (g.s.length && picked.length < (+cfg.scopeLimit || 150)) { picked.push(g.s.shift()); added = true; } }
          if (!added) break;
        }
        list = picked;
      }
      S.progress = { done: 0, total: list.length, symbol: '', errors: 0, startedAt: t0 };
      paint();
      await primeStopFloors(list.map((x) => x.name));
      const hits = [];
      for (const symObj of list) {
        S.progress.symbol = symObj.name;
        try {
          const o = await analyseSymbol(symObj, cfg);
          o.sent = null;
          logPush(o);
          if (o.ok) {
            hits.push(o);
            if (cfg.auto !== 'journal' && cfg.auto !== 'none') {
              const s = await sendSignal(o, cfg);
              if (s.ok) { o.sent = { ok: true, ticket: s.ticket, volume: s.volume, text: s.text }; o.reason = 'envoyé MT5'; }
              else o.sent = { ok: false, why: s.why };
              logPush({ ...o, ts: Date.now(), id: o.id + '-sent' });
              // JOURNAL HONNÊTE : « position ouverte » UNIQUEMENT si MT5 a accepté
              if (window.SMC_JOURNAL) {
                try {
                  window.SMC_JOURNAL.record(o, {
                    source: 'scan',
                    sendResult: {
                      ok: !!s.ok, why: s.why, volume: s.volume, ticket: s.ticket,
                      price: s.price, ambiguous: !!s.ambiguous,
                      pending: (cfg.entry === 'limit' || o.needRetest === true),
                    },
                  });
                } catch (e) { }
              }
            } else if (window.SMC_JOURNAL) {
              // alertes seules : le signal est tracé, mais PAS comme position
              try { window.SMC_JOURNAL.record(o, { source: 'scan', sendResult: null }); } catch (e) { }
            }
            if (window.notify && o.sent && o.sent.ok) try { window.notify('SMC Scan', o.symbol + ' ' + o.signal + ' ' + o.conf + '% R/R ' + o.rr.toFixed(2)); } catch (e) { }
            if (typeof tgSend === 'function' && o.sent && o.sent.ok) {
              tgSend('📡 *Scan marché*\n' + o.symbol + ' — *' + o.signal + '* (' + o.conf + '%)\nEntrée ' + num(o.entry) + ' · SL ' + num(o.sl) + ' · TP ' + num(o.tp) + '\nR/R ' + o.rr.toFixed(2) + '\n' + o.sent.text);
            }
          }
        } catch (e) { S.progress.errors++; }
        S.progress.done++;
        if (S.progress.done % 3 === 0) paint();
      }
      closed = true;
      S.last = { ts: Date.now(), n: list.length, hits: hits.length, ms: Date.now() - t0, errors: S.progress.errors };
      await syncJournal();
      return { ok: true, scanned: list.length, hits: hits.length };
    } catch (e) {
      S.last = { ts: Date.now(), error: e.message };
      return { ok: false, why: e.message };
    } finally {
      S.run = false; if (!closed) paint(); else paint();
    }
  }

  /* ─────────────────────────── Planification 15 min ──────────────────────── */
  function start() {
    stop();
    const cfg = CFG();
    const ms = clamp(+cfg.every || 15, 5, 120) * 60e3;
    LS_ON != null && LS.set(LS_ON, true);
    try { localStorage.setItem(LS_ON, '1'); } catch (e) { }
    S.nextAt = Date.now() + 1000;
    S.timer = setInterval(() => {
      if (Date.now() >= S.nextAt) { S.nextAt = Date.now() + ms; scanOnce(); }
      paint();
    }, 15000);
    scanOnce().then(() => { S.nextAt = Date.now() + ms; });
    if (window.reportTick) setTimeout(() => { try { window.reportTick(); } catch (e) { } }, 3000);
    return { ok: true, every: ms / 60e3 };
  }
  function stop() { if (S.timer) clearInterval(S.timer); S.timer = null; S.nextAt = null; try { localStorage.removeItem(LS_ON); } catch (e) { } paint(); }
  const running = () => !!S.timer;

  /* ─────────────────────────── Rapports 19:01 / dimanche 19:00 ──────────── */
  function tradeList() {
    const j = LS.get(LS_J, {});
    return j;
  }
  function buildReport(kind) {
    const j = tradeList(), acct = j.account || {}, deals = j.deals || [];
    const now = Date.now(), since = kind === 'hebdo' ? now - 7 * 864e5 : now - 864e5;
    const closed = deals.filter((d) => d.entry === 1 && d.time * 1000 >= since);
    const pnl = closed.reduce((s, d) => s + (d.profit || 0) + (d.swap || 0) + (d.commission || 0), 0);
    const win = closed.filter((d) => (d.profit || 0) > 0).length;
    const bySym = {};
    closed.forEach((d) => { const k = d.symbol || '?'; bySym[k] = (bySym[k] || 0) + (d.profit || 0); });
    const top = Object.entries(bySym).sort((a, b) => b[1] - a[1]);
    const lines = [
      '📊 ' + (kind === 'hebdo' ? 'RAPPORT HEBDOMADAIRE' : 'RAPPORT JOURNALIER') + ' — ' + new Date(now).toLocaleDateString('fr-FR'),
      '',
      'Compte : ' + (acct.login || '—') + ' · ' + (acct.server || ''),
      'Solde : ' + (acct.balance != null ? acct.balance.toFixed(2) + ' ' + (acct.currency || '') : '—'),
      'Equity : ' + (acct.equity != null ? acct.equity.toFixed(2) : '—'),
      '',
      'Trades clos : ' + closed.length + ' · Gagnants : ' + win + ' · Perdants : ' + (closed.filter((d) => (d.profit || 0) < 0).length),
      'Winrate : ' + (closed.length ? ((win / closed.length) * 100).toFixed(0) : '0') + ' %',
      'P&L net : ' + (pnl >= 0 ? '+' : '') + pnl.toFixed(2) + ' ' + (acct.currency || ''),
      'Positions ouvertes : ' + (j.positions || []).length + ' · Ordres en attente : ' + (j.orders || []).length,
      '',
      'Par instrument :',
      ...(top.length ? top.slice(0, 10).map(([k, v]) => '• ' + k + ' : ' + (v >= 0 ? '+' : '') + v.toFixed(2)) : ['• aucun trade clos sur la période']),
      '',
      'Signaux du scan : ' + S.results.filter((r) => r.ok && r.ts >= since).length + ' validés, ' + S.results.filter((r) => r.sent && r.sent.ok && r.ts >= since).length + ' envoyés MT5.',
    ];
    return { kind, text: lines.join('\n'), data: { pnl, closed: closed.length, win }, at: now };
  }
  function deliverReport(kind) {
    const rep = buildReport(kind);
    const store = LS.get(LS_REP, {});
    store[kind + ':' + new Date(rep.at).toISOString().slice(0, 10)] = rep;
    LS.set(LS_REP, store);
    if (window.notify) try { window.notify(kind === 'hebdo' ? 'Rapport hebdomadaire' : 'Rapport journalier', rep.text.split('\n').slice(0, 4).join(' · ')); } catch (e) { }
    if (typeof tgSend === 'function' && typeof splitMsg === 'function') splitMsg(rep.text).forEach((m) => tgSend(m));
    else if (typeof tgSend === 'function') tgSend(rep.text);
    const el = $('mk-report'); if (el) el.textContent = rep.text;
    return rep;
  }
  function reportScheduler() {
    // journalier : 19:01 ; hebdomadaire : dimanche 19:00 ; rattrapage 12 h ; horloge locale du VPS
    const now = new Date();
    const dayKey = now.toISOString().slice(0, 10);
    const flag = () => LS.get(LS_REP + '_flags', {});
    const f = flag();
    const isDaily = now.getHours() > 19 || (now.getHours() === 19 && now.getMinutes() >= 1);
    if (isDaily && f.d !== dayKey) { f.d = dayKey; LS.set(LS_REP + '_flags', f); deliverReport('jour'); }
    const sunday = now.getDay() === 0;
    const isWeekly = sunday && (now.getHours() > 19 || (now.getHours() === 19 && now.getMinutes() >= 0));
    if (isWeekly && f.w !== dayKey) { f.w = dayKey; LS.set(LS_REP + '_flags', f); deliverReport('hebdo'); }
  }

  /* ─────────────────────────── Peinture (sans DOM requis) ───────────────── */
  function paint() {
    const st = $('mk-state'); if (!st) return;
    const cfg = CFG();
    if (S.run) {
      const p = S.progress;
      st.textContent = (running() ? 'Scan en cours : ' : 'Arrêt en cours, dernière passe : ') + p.done + '/' + p.total + (p.symbol ? ' · ' + p.symbol : '') + (p.errors ? ' · ' + p.errors + ' erreurs' : '');
    } else if (running()) {
      const left = S.nextAt ? Math.max(0, Math.round((S.nextAt - Date.now()) / 60000)) : '—';
      st.textContent = 'Actif · prochain scan dans ' + left + ' min' + (S.last && S.last.n ? ' · dernier : ' + S.last.n + ' analysés, ' + (S.last.hits || 0) + ' signaux' : '') + (S.last && S.last.why ? ' · ' + S.last.why : '');
    } else {
      st.textContent = 'Inactif';
    }
    const L = $('mk-log');
    if (L) {
      const rows = S.results.slice(0, 40);
      L.innerHTML = rows.length ? rows.map((r) => {
        const tag = r.signal === 'ACHAT' ? 'bull' : r.signal === 'VENTE' ? 'bear' : '';
        const sent = r.sent ? (r.sent.ok ? ' · <b class="up">MT5 ✓</b>' : ' · <span class="down">' + escapeHtml(r.sent.why || 'refus') + '</span>') : (r.ok ? ' · <b>validé</b>' : (r.reason ? ' · <span style="opacity:.6">' + escapeHtml(r.reason) + '</span>' : ''));
        const src = (r.srcEntry ? 'E:' + escapeHtml(r.srcEntry) + ' SL:' + escapeHtml(r.srcSL || '—') + ' TP:' + escapeHtml(r.srcTP || '—') : '');
        const slInfo = (r.stopDist != null || src) ? '<br><span style="font-size:11px;opacity:.7">' + (r.stopDist != null ? 'SL ' + Number(r.stopDist).toPrecision(3) + (r.stopFloor ? ' / plancher ' + Number(r.stopFloor).toPrecision(3) : '') : '') + (r.atr ? ' · ATR ' + (+r.atr).toFixed(2) + '%' : '') + (src ? ' · ' + src : '') + '</span>' : '';
        return '<div class="row"><span><span class="tag ' + tag + '">' + escapeHtml(r.signal || '—') + '</span>' + escapeHtml(r.symbol) + ' · ' + escapeHtml(r.conf) + '%' + sent + slInfo + '</span>' +
          '<span class="mono">' + num(r.entry) + ' → ' + num(r.tp) + ' · ' + (r.rr || 0).toFixed(2) + '</span></div>';
      }).join('') : '<div class="empty">Aucun signal</div>';
    }
    const famSel = $('mk-families');
    if (famSel && !famSel.dataset.done && markets.symbols) {
      const groups = byFamily(markets.symbols);
      famSel.innerHTML = FAMILY_ORDER.filter((f) => groups[f]).map((f) =>
        '<label class="chip"><input type="checkbox" class="mk-fam" value="' + f + '"> ' + f + ' (' + groups[f].length + ')</label>').join('');
      famSel.dataset.done = '1';
    }
    const cnt = $('mk-market-count');
    if (cnt && markets.symbols) {
      const g = byFamily(markets.symbols);
      cnt.textContent = 'Marché : ' + markets.symbols.length + ' instruments · ' + Object.keys(g).map((f) => f + ' ' + g[f].length).join(' · ');
    }
  }

  /* ─────────────────────────── API publique ───────────────────────────── */
  window.SMC_MARKET = {
    version: '2.0', cfg: CFG, saveCfg, loadMarket, byFamily, familyOf,
    start, stop, running, scanOnce, state: S, paint,
    isSessionOpen, atrPct,
    reportNow: (kind) => deliverReport(kind || 'jour'), buildReport,
    syncJournal, journal: () => LS.get(LS_J, {}), results: () => S.results,
    volumeFor,
  };

  /* Relance après rechargement si le scan était actif */
  document.addEventListener('DOMContentLoaded', () => {
    let wasOn = false; try { wasOn = localStorage.getItem(LS_ON) === '1'; } catch (e) { }
    setInterval(reportScheduler, 30000);
    if (wasOn) setTimeout(() => { try { start(); } catch (e) { } }, 4000);
    paint();
  });
})();
