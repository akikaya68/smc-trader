/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · MARKETPLACE SCANNER v2  (module autonome, sans dépendance UI)
   ---------------------------------------------------------------------------
   - Scanne TOUT le marché disponible (Deriv) : forex, métaux, indices, crypto,
     indices synthétiques — regroupé par famille
   - 3 portées : marché entier / familles / sélection (cartes de paires)
   - Intervalle 15 min (ou 5/30/60), mêmes options que l'onglet Analyse
   - Filtres anti-bruit : confiance, R/R, ATR, jour de semaine, heures ouvrées
   - Signaux validés -> journal (alertes seules, aucune position automatique) +
     notification + Telegram ; rapports journalier 19:01 et hebdomadaire
     dimanche 19:00 (Telegram + notification + archivage), calculés sur le journal
   - API : window.SMC_MARKET (contrôlable par le HTML et par la console)
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.SMC_MARKET) return;

  const LS_ON = 'smc_market_on', LS_LOG = 'smc_market_log', LS_SEL = 'smc_market_sel',
    LS_REP = 'smc_market_reports';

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
    list.forEach((s) => { if (s.code && s.name) DERIV_MAP[s.name] = s.code; });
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
    mtf: 'h1m15', rr: 3, conf: 55, entry: 'market', auto: 'both',
    every: 15, maxPos: 3, filterATR: false, weekdaysOnly: true, hoursOnly: false,
    sessions: [7, 22], scopeLimit: 120,
    scanMode: 'cascade',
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

  /* Distance minimale de stop exigée (mise en cache).
     Politique retenue : le SL reste celui de l'Order Block ; on ne recadre plus
     après coup — on REFUSE le setup si son stop est sous ce plancher. */
  const _stopFloor = new Map();
  async function stopFloor(symbol, price) {
    const key = symbol;
    if (_stopFloor.has(key)) return _stopFloor.get(key);
    const floor = price * 0.001;             // plancher local : 0,1 % du prix
    _stopFloor.set(key, floor);
    return floor;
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
    else if (syn.conf < cfg.conf) o.reason = 'confiance ' + syn.conf + '% < ' + cfg.conf + '%';
    else if (!(lv.rrNum >= cfg.rr)) o.reason = 'R/R ' + lv.rrNum.toFixed(2) + ' < ' + cfg.rr;
    else if (stopDist < floor) o.reason = 'SL trop serré (' + stopDist.toPrecision(4) + ' < plancher broker ' + floor.toPrecision(4) + ')';
    else if (cfg.filterATR && ap < 0.05) o.reason = 'volatilité trop faible (ATR ' + ap.toFixed(3) + '%)';
    else o.ok = true;
    return o;
  }

  /* ── Mode cascade : setup dédoublonné (smc-cascade.js) → alerte de scan ──── */
  /* Un setup sorti de la cascade a déjà passé les seuils (conf, R/R, SMC_DECIDE).
     Ici on le met au format du journal du scan, puis le plancher de SL et le
     filtre ATR du scan s'appliquent comme en mode classique. */
  function cascadeToHit(sig, symObj) {
    const C = window.SMC_CASCADE;
    const labels = (sig.styles || []).map((k) => (C && typeof C.styleLabel === 'function') ? C.styleLabel(k) : String(k));
    const o = {
      ts: Date.now(), id: S.scanId + '-' + (sig.sym || symObj.name),
      symbol: symObj.name, sym: symObj.name, code: symObj.code, family: familyOf(symObj),
      signal: sig.signal, conf: sig.conf,
      entry: sig.en, sl: sig.sl, tp: sig.tp, rr: sig.rrNum, rrTxt: sig.rr, price: sig.en,
      styles: labels, stylesText: labels.join(' + '),
      confirmed: !!sig.confirmed, mergedCount: sig.mergedCount || labels.length,
      cascade: true, atr: sig.atr != null ? sig.atr : null,
      ok: true, reason: '',
    };
    return o;
  }
  function applyScanGuards(o, cfg, floor) {
    const stopDist = Math.abs(o.entry - o.sl);
    o.stopDist = stopDist; o.stopFloor = floor;
    if (stopDist < floor) { o.ok = false; o.reason = 'SL trop serré (' + stopDist.toPrecision(4) + ' < plancher broker ' + floor.toPrecision(4) + ')'; return o; }
    if (cfg.filterATR && o.atr != null && o.atr < 0.05) { o.ok = false; o.reason = 'volatilité trop faible (ATR ' + o.atr.toFixed(3) + '%)'; }
    return o;
  }

  /* Boucle de scan ────────────────────────────── */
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
      const hits = [];
      for (const symObj of list) {
        S.progress.symbol = symObj.name;
        try {
          const useCascade = cfg.scanMode !== 'classic' && window.SMC_CASCADE && typeof window.SMC_CASCADE.analyze === 'function';
          if (useCascade) {
            const cr = await window.SMC_CASCADE.analyze(symObj.name, {
              minRR: cfg.rr, minConf: cfg.conf, delayMs: 250,
              atrFn: (c) => atrPct(c),
            });
            for (const sig of (cr.deduped || [])) {
              const o = cascadeToHit(sig, symObj);
              const floor = await stopFloor(symObj.name, o.entry);
              applyScanGuards(o, cfg, floor);
              logPush(o);
              if (!o.ok) continue;
              hits.push(o);
              // alertes seules : le signal est tracé au journal, mais PAS comme position
              if (window.SMC_JOURNAL) {
                try { window.SMC_JOURNAL.record(o, { source: 'scan', sendResult: null }); } catch (e) { }
              }
              if (window.notify) try { window.notify('SMC Scan', o.symbol + ' ' + o.signal + ' · ' + o.stylesText + ' · ' + o.conf + '% R/R ' + o.rr.toFixed(2)); } catch (e) { }
              // mêmes règles d'envoi que la cascade : corrélation + garde-fou IA + type de trade
              if (typeof window.SMC_CASCADE.sendIfValidated === 'function') {
                try {
                  const r = await window.SMC_CASCADE.sendIfValidated(Object.assign({}, sig, { atr: o.atr }), 'scan');
                  o.sent = r.sent; o.why = r.why; o.validated = r.validated !== false; o.note = r.note || '';
                } catch (e) { o.why = e.message || 'envoi échoué'; o.validated = true; }
              }
            }
          } else {
            const o = await analyseSymbol(symObj, cfg);
            logPush(o);
            if (o.ok) {
              hits.push(o);
              // alertes seules : le signal est tracé au journal, mais PAS comme position
              if (window.SMC_JOURNAL) {
                try { window.SMC_JOURNAL.record(o, { source: 'scan', sendResult: null }); } catch (e) { }
              }
              if (window.notify) try { window.notify('SMC Scan', o.symbol + ' ' + o.signal + ' ' + o.conf + '% R/R ' + o.rr.toFixed(2)); } catch (e) { }
              if (typeof tgSend === 'function') {
                tgSend('📡 *Scan marché*\n' + o.symbol + ' — *' + o.signal + '* (' + o.conf + '%)\nEntrée ' + num(o.entry) + ' · SL ' + num(o.sl) + ' · TP ' + num(o.tp) + '\nR/R ' + o.rr.toFixed(2));
              }
            }
          }
        } catch (e) { S.progress.errors++; }
        S.progress.done++;
        if (S.progress.done % 3 === 0) paint();
      }
      closed = true;
      S.last = { ts: Date.now(), n: list.length, hits: hits.length, ms: Date.now() - t0, errors: S.progress.errors };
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
  /* Calculés sur le journal (smc_trades) : positions validées et suivies. */
  function buildReport(kind) {
    let list = [];
    try { list = JSON.parse(localStorage.getItem('smc_trades')) || []; } catch (e) { }
    const now = Date.now(), since = kind === 'hebdo' ? now - 7 * 864e5 : now - 864e5;
    const closed = list.filter((t) => t.status === 'closed' && (t.closedAt || 0) >= since);
    const pnl = closed.reduce((s, t) => s + ((t.pnl && t.pnl.dollars) || 0), 0);
    const win = closed.filter((t) => t.result === 'tp').length;
    const loss = closed.filter((t) => t.result === 'sl').length;
    const open = list.filter((t) => t.status === 'open' || t.status === 'pending').length;
    const bySym = {};
    closed.forEach((t) => { const k = t.instrument || '?'; bySym[k] = (bySym[k] || 0) + ((t.pnl && t.pnl.dollars) || 0); });
    const top = Object.entries(bySym).sort((a, b) => b[1] - a[1]);
    const lines = [
      '📊 ' + (kind === 'hebdo' ? 'RAPPORT HEBDOMADAIRE' : 'RAPPORT JOURNALIER') + ' — ' + new Date(now).toLocaleDateString('fr-FR'),
      '',
      'Trades clos : ' + closed.length + ' · Gagnants : ' + win + ' · Perdants : ' + loss,
      'Winrate : ' + ((win + loss) ? ((win / (win + loss)) * 100).toFixed(0) : '0') + ' %',
      'P&L net : ' + (pnl >= 0 ? '+' : '') + pnl.toFixed(2) + ' €',
      'Positions suivies : ' + open,
      '',
      'Par instrument :',
      ...(top.length ? top.slice(0, 10).map(([k, v]) => '• ' + k + ' : ' + (v >= 0 ? '+' : '') + v.toFixed(2)) : ['• aucun trade clos sur la période']),
      '',
      'Signaux du scan : ' + S.results.filter((r) => r.ok && r.ts >= since).length + ' validés (alertes).',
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
        const typ = r.stylesText ? ' · <span style="font-size:10px;background:#3d6fb4;color:#fff;padding:1px 7px;border-radius:8px">' + escapeHtml(r.stylesText) + (r.confirmed ? ' ✅' : '') + '</span>' : '';
        const sent = r.ok ? ' · <b>validé</b>' : (r.reason ? ' · <span style="opacity:.6">' + escapeHtml(r.reason) + '</span>' : '');
        const src = (r.srcEntry ? 'E:' + escapeHtml(r.srcEntry) + ' SL:' + escapeHtml(r.srcSL || '—') + ' TP:' + escapeHtml(r.srcTP || '—') : '');
        const slInfo = (r.stopDist != null || src) ? '<br><span style="font-size:11px;opacity:.7">' + (r.stopDist != null ? 'SL ' + Number(r.stopDist).toPrecision(3) + (r.stopFloor ? ' / plancher ' + Number(r.stopFloor).toPrecision(3) : '') : '') + (r.atr ? ' · ATR ' + (+r.atr).toFixed(2) + '%' : '') + (src ? ' · ' + src : '') + '</span>' : '';
        return '<div class="row"><span><span class="tag ' + tag + '">' + escapeHtml(r.signal || '—') + '</span>' + escapeHtml(r.symbol) + typ + ' · ' + escapeHtml(r.conf) + '%' + sent + slInfo + '</span>' +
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
    version: '2.1', cfg: CFG, saveCfg, loadMarket, byFamily, familyOf,
    start, stop, running, scanOnce, state: S, paint,
    isSessionOpen, atrPct,
    cascadeToHit, applyScanGuards, analyseSymbol,
    reportNow: (kind) => deliverReport(kind || 'jour'), buildReport,
    results: () => S.results,
  };

  /* Relance après rechargement si le scan était actif */
  document.addEventListener('DOMContentLoaded', () => {
    let wasOn = false; try { wasOn = localStorage.getItem(LS_ON) === '1'; } catch (e) { }
    setInterval(reportScheduler, 30000);
    if (wasOn) setTimeout(() => { try { start(); } catch (e) { } }, 4000);
    paint();
  });
})();
