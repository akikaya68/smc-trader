/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · CORRÉLATION : CONFIRMATION, EXPOSITION, MESURE
   ---------------------------------------------------------------------------
   1) CONFIRMATION (même règle en direct et en backtest)
      - Bougies FERMÉES de l'instrument et de chaque référence, sur l'unité
        d'entrée, alignées par horodatage. Rien après l'instant du signal.
      - Corrélation de Pearson entre les RENDEMENTS logarithmiques.
      - Significativité : au moins 30 rendements alignés et |t| >= 2, avec
        t = r·√((n−2)/(1−r²)). Force : |r| >= minCorr (0,6 par défaut).
      - Sens mesuré : la référence doit aller dans le sens de sign(r) × direction,
        sur la tendance récente (ln(clôture_réf / clôture_réf il y a k barres)).
      - Verdict : CONTREDIT si une référence contredit ; sinon CONFIRMÉ si une
        référence confirme ; sinon non confirmé, indisponible ou non applicable.
        Seul « confirmé » laisse passer le signal en mode filtre.

   2) EXPOSITION (avertissement seulement, jamais de blocage automatique)
      Un nouveau signal qui va dans le même sens qu'une position ou un ordre
      déjà ouvert sur un instrument fortement corrélé double le risque. Le
      module le signale ; c'est à l'utilisateur de décider (OUI / NON).

   3) MESURE
      Chaque trade né d'une validation garde son verdict de corrélation dans le
      journal (champ « corr »). statsText() donne le résultat par statut.

   Les paires par défaut sont des CANDIDATS : les statistiques décident.
   Les indices synthétiques (Volatility, Boom, Crash) sont générés
   indépendamment : aucune référence ne leur est proposée.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.SMC_CORR) return;

  const MIN_N = 30;          // rendements alignés minimum
  const T_MIN = 2;           // |t| minimal (≈ p < 0,05 bilatéral pour n ≥ 30)
  const TTL_MS = 5 * 60e3;   // cache des bougies pour la vérification en direct
  const EXEC_TTL_MS = 2 * 3600e3;   // délai de rattachement du verdict à l'exécution
  const TF_SEC = { M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400 };
  const TF_OF = {
    h4h1: ['H4', 'H1'], h1m15: ['H1', 'M15'], h1m15m5: ['H1', 'M15', 'M5'], h4h1m5: ['H4', 'H1', 'M5'],
  };
  const MODES = ['off', 'info', 'filter'];

  const DEFAULTS = { mode: 'info', minCorr: 0.6, lookback: 100, momentum: 10, expo: true, expoMin: 0.8 };

  /* Candidats économiquement motivés. Le signe et la force sont mesurés. */
  const DEFAULT_REFS = {
    'EUR/USD': ['GBP/USD', 'AUD/USD'],
    'GBP/USD': ['EUR/USD'],
    'AUD/USD': ['NZD/USD'],
    'NZD/USD': ['AUD/USD'],
    'USD/CHF': ['EUR/USD'],
    'USD/JPY': ['USD/CHF'],
    'EUR/GBP': ['EUR/USD', 'GBP/USD'],
    'EUR/JPY': ['EUR/USD', 'USD/JPY'],
    'GBP/JPY': ['GBP/USD', 'USD/JPY'],
    'XAU/USD': ['XAG/USD'],
    'XAG/USD': ['XAU/USD'],
    'BTC/USD': ['ETH/USD'],
    'ETH/USD': ['BTC/USD'],
    'SPX': ['NDX', 'DJI'],
    'NDX': ['SPX'],
    'DJI': ['SPX'],
    'DAX': ['STOXX50E', 'CAC'],
    'CAC': ['DAX'],
    'FTSE': ['STOXX50E'],
    'STOXX50E': ['DAX'],
  };

  const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } };
  const trades = () => load('smc_trades', []);
  const saveTrades = (list) => store('smc_trades', list);

  /* Réglages validés (une valeur absurde retombe sur le défaut) */
  function cfg() {
    const raw = load('smc_corr', {}) || {};
    const c = Object.assign({}, DEFAULTS);
    if (MODES.includes(raw.mode)) c.mode = raw.mode;
    const mc = Number(raw.minCorr);
    if (Number.isFinite(mc) && mc >= 0.1 && mc <= 0.95) c.minCorr = mc;
    const lb = Math.round(Number(raw.lookback));
    if (Number.isFinite(lb) && lb >= 40 && lb <= 500) c.lookback = lb;
    const mo = Math.round(Number(raw.momentum));
    if (Number.isFinite(mo) && mo >= 2 && mo <= 50) c.momentum = mo;
    c.expo = raw.expo !== false;
    const em = Number(raw.expoMin);
    if (Number.isFinite(em) && em >= 0.6 && em <= 0.95) c.expoMin = em;
    c.refs = raw.refs && typeof raw.refs === 'object' && !Array.isArray(raw.refs) ? raw.refs : {};
    return c;
  }

  /* Références d'un instrument : la configuration utilisateur prime, même vide ([] = désactivé) */
  function refsFor(symbol, c) {
    const refs = (c || cfg()).refs;
    if (Object.prototype.hasOwnProperty.call(refs, symbol)) {
      return Array.isArray(refs[symbol]) ? refs[symbol].slice() : [];
    }
    return (DEFAULT_REFS[symbol] || []).slice();
  }

  /* Bougies valides, triées, avec index horaire */
  function prepare(bars, dur) {
    const arr = (Array.isArray(bars) ? bars : [])
      .filter((b) => b && Number.isFinite(+b.time) && Number.isFinite(+b.close) && +b.close > 0)
      .map((b) => ({ time: +b.time, close: +b.close }))
      .sort((x, y) => x.time - y.time);
    return { arr, map: new Map(arr.map((b) => [b.time, b.close])), dur };
  }

  /* Index de la dernière bougie FERMÉE à l'instant `until` (time + durée <= until) */
  function lastClosed(arr, dur, until) {
    let lo = 0, hi = arr.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid].time + dur <= until) { ans = mid; lo = mid + 1; } else { hi = mid - 1; }
    }
    return ans;
  }

  /* Paires (instrument, référence) alignées sur les bougies fermées, du plus ancien au plus récent */
  function alignedPairs(A, R, until, lookback) {
    const pairs = [];
    for (let i = lastClosed(A.arr, A.dur, until); i >= 0 && pairs.length < lookback + 1; i--) {
      const t = A.arr[i].time;
      const cr = R.map.get(t);
      if (cr !== undefined) pairs.push({ t, ca: A.arr[i].close, cr });
    }
    return pairs.reverse();
  }

  /* Rendements logarithmiques, uniquement entre bougies consécutives */
  function returnsOf(pairs, dur) {
    const ra = [], rb = [];
    for (let i = 1; i < pairs.length; i++) {
      if (pairs[i].t - pairs[i - 1].t !== dur) continue;
      const a = Math.log(pairs[i].ca / pairs[i - 1].ca);
      const b = Math.log(pairs[i].cr / pairs[i - 1].cr);
      if (Number.isFinite(a) && Number.isFinite(b)) { ra.push(a); rb.push(b); }
    }
    return { ra, rb };
  }

  function pearson(x, y) {
    const n = Math.min(x.length, y.length);
    if (n < 2) return NaN;
    let mx = 0, my = 0;
    for (let i = 0; i < n; i++) { mx += x[i]; my += y[i]; }
    mx /= n; my /= n;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < n; i++) {
      const dx = x[i] - mx, dy = y[i] - my;
      sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
    }
    if (!(sxx > 0 && syy > 0)) return NaN;
    return sxy / Math.sqrt(sxx * syy);
  }

  /* Statistiques d'UNE paire. direction : +1 achat, -1 vente (n'affecte que le statut). */
  function evaluate(A, R, until, direction, c) {
    const pairs = alignedPairs(A, R, until, c.lookback);
    const { ra, rb } = returnsOf(pairs, A.dur);
    const out = { n: ra.length, r: NaN, t: NaN, mom: 0, status: 'insuffisant' };
    if (out.n < MIN_N) return out;
    const r = pearson(ra, rb);
    if (!Number.isFinite(r)) return out;
    out.r = r;
    out.t = Math.abs(r) >= 1 ? Infinity : r * Math.sqrt((out.n - 2) / (1 - r * r));
    if (Math.abs(r) < c.minCorr || Math.abs(out.t) < T_MIN) { out.status = 'faible'; }
    const k = c.momentum;
    if (pairs.length <= k) { if (out.status !== 'faible') out.status = 'insuffisant'; return out; }
    const last = pairs[pairs.length - 1], past = pairs[pairs.length - 1 - k];
    out.mom = Math.sign(Math.log(last.cr / past.cr));
    if (out.status === 'faible') return out;
    if (!Number.isFinite(out.mom) || out.mom === 0) { out.status = 'neutre'; return out; }
    out.status = out.mom === Math.sign(r) * direction ? 'confirme' : 'contredit';
    return out;
  }

  function fmtNum(x) { return Number.isFinite(x) ? x.toFixed(2).replace('.', ',') : '—'; }
  const symName = (x) => (typeof window.symLabel === 'function' ? window.symLabel(x) : String(x));
  const roundR = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);

  function labelFor(status, per) {
    if (status === 'na') return 'non applicable (aucune référence configurée pour cet instrument)';
    if (status === 'indisponible') return 'non vérifiable (références indisponibles : ' + per.map((p) => symName(p.symbol)).join(', ') + ')';
    if (status === 'confirme') {
      const p = per.find((x) => x.status === 'confirme');
      return 'confirmée par ' + symName(p.symbol) + ' (ρ ' + fmtNum(p.r) + ', n ' + p.n + ')';
    }
    if (status === 'contredit') {
      const p = per.find((x) => x.status === 'contredit');
      return 'contredite par ' + symName(p.symbol) + ' (ρ ' + fmtNum(p.r) + ') : la référence évolue à l’opposé';
    }
    const why = { faible: 'corrélation trop faible', insuffisant: 'données insuffisantes', neutre: 'pas de tendance nette', indisponible: 'indisponible' };
    return 'non confirmée · ' + per.map((p) => symName(p.symbol) + ' : ' + (p.status === 'faible' ? 'ρ ' + fmtNum(p.r) + ', ' : '') + (why[p.status] || p.status)).join(' ; ');
  }

  /* Verdict global. A : bougies préparées de l'instrument. refs : [{symbol, prep|null}] */
  function verdict(args) {
    const c = args.c || cfg();
    const refs = args.refs || [];
    if (!refs.length) return { status: 'na', pass: false, per: [], label: labelFor('na', []) };
    const per = refs.map((rf) => {
      if (!rf.prep || !rf.prep.arr.length) return { symbol: rf.symbol, status: 'indisponible', n: 0, r: NaN, mom: 0 };
      return Object.assign({ symbol: rf.symbol }, evaluate(args.A, rf.prep, args.until, args.direction, c));
    });
    const st = per.map((p) => p.status);
    let status;
    if (st.includes('contredit')) status = 'contredit';
    else if (st.includes('confirme')) status = 'confirme';
    else if (st.every((s) => s === 'indisponible')) status = 'indisponible';
    else status = 'non_confirme';
    return { status, pass: status === 'confirme', per, label: labelFor(status, per) };
  }

  /* Bougies récentes (cache 5 min) et unité d'entrée courante */
  const cache = new Map();
  async function loadBars(symbol, tf) {
    const key = symbol + '|' + tf;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.bars;
    const bars = await getCandles(symbol, tf, 200);
    cache.set(key, { at: Date.now(), bars });
    return bars;
  }

  function baseTfNow() {
    const sel = (document.getElementById('mtf') || {}).value || 'h1m15';
    const tfs = TF_OF[sel] || TF_OF.h1m15;
    return tfs[tfs.length - 1];
  }

  async function liveVerdict(symbol, direction, c) {
    c = c || cfg();
    const tf = baseTfNow(), dur = TF_SEC[tf];
    const A = prepare(await loadBars(symbol, tf), dur);
    const until = Math.floor(Date.now() / 1000);
    const refs = await Promise.all(refsFor(symbol, c).map(async (sym) => {
      try { return { symbol: sym, prep: prepare(await loadBars(sym, tf), dur) }; }
      catch (e) { return { symbol: sym, prep: null }; }
    }));
    return verdict({ A, refs, until, direction, c });
  }

  /* Porte pour le backtest : renvoie gate(instantSignal, direction) -> boolean */
  function gateFor(args) {
    const c = cfg();
    const A = prepare(args.bars, args.dur);
    const refs = (args.refs || []).map((r) => ({ symbol: r.symbol, prep: r.bars ? prepare(r.bars, args.dur) : null }));
    return function (until, direction) {
      return verdict({ A, refs, until, direction, c }).pass;
    };
  }

  /* Interrupteur MT5 : si MT5 est coupé, les positions viennent du journal (suivi manuel) */
  function mt5On() {
    try { return localStorage.getItem('smc_mt5_enabled') === '1'; } catch (e) { return false; }
  }

  /* ── EXPOSITION ─────────────────────────────────────────────────────────── */

  /* Positions et ordres ouverts : MT5 si connecté, sinon le journal local */
  async function openItems() {
    const mt = window.MT;
    const connected = mt5On() && !!(mt && typeof mt.call === 'function' && mt.cfg && (mt.cfg().url || mt.cfg().bridge));
    if (connected) {
      try {
        const [pos, ord] = await Promise.all([mt.call('/positions'), mt.call('/orders')]);
        return [...(pos || []), ...(ord || [])]
          .map((x) => ({ symbol: x.symbol, buy: /BUY/.test(String(x.type || '')) }))
          .filter((x) => x.symbol);
      } catch (e) { /* repli sur le journal */ }
    }
    return trades()
      .filter((t) => (t.status === 'open' || t.status === 'pending') && t.instrument)
      .map((t) => ({ symbol: t.instrument, buy: t.direction === 'buy' }));
  }

  /* Un nouveau signal double-t-il une exposition déjà ouverte ?
     Doublon : sign(ρ) × sens_nouveau × sens_ouvert > 0.
     Ex. achat EUR/USD + achat GBP/USD (ρ > 0) : doublon ; achat EUR/USD + vente GBP/USD : couverture. */
  async function exposureCheck(sig, c) {
    const dirNew = sig.signal === 'ACHAT' ? 1 : -1;
    const items = await openItems();
    const uniq = new Map();
    for (const it of items) uniq.set(it.symbol + '|' + it.buy, it);
    const conflicts = [], unchecked = [];
    const now = Math.floor(Date.now() / 1000), tf = baseTfNow(), dur = TF_SEC[tf];
    for (const it of uniq.values()) {
      const dirOpen = it.buy ? 1 : -1;
      if (it.symbol === sig.sym) {
        if (dirOpen === dirNew) conflicts.push({ s: it.symbol, dir: it.buy ? 'buy' : 'sell', same: true, r: 1, n: 0 });
        continue;
      }
      let A, R;
      try {
        A = prepare(await loadBars(sig.sym, tf), dur);
        R = prepare(await loadBars(it.symbol, tf), dur);
      } catch (e) { A = R = null; }
      if (!A || !R || !A.arr.length || !R.arr.length) { unchecked.push(it.symbol); continue; }
      const e = evaluate(A, R, now, dirNew, c);
      const significant = Number.isFinite(e.r) && e.n >= MIN_N && Math.abs(e.t) >= T_MIN && Math.abs(e.r) >= c.expoMin;
      if (significant && Math.sign(e.r) * dirNew * dirOpen > 0) {
        conflicts.push({ s: it.symbol, dir: it.buy ? 'buy' : 'sell', same: false, r: e.r, n: e.n });
      }
    }
    return { conflicts, unchecked };
  }

  function exposureLabel(ex) {
    const parts = ex.conflicts.map((x) => (x.same
      ? x.s + ' déjà ouvert dans le même sens'
      : x.s + ' ' + (x.dir === 'buy' ? 'achat' : 'vente') + ' (ρ ' + fmtNum(x.r) + ')'));
    let txt = '';
    if (parts.length) txt = 'exposition : ' + parts.join(', ') + ' · un second trade dans le même sens double le risque';
    if (ex.unchecked.length) txt += (txt ? ' · ' : '') + 'non vérifié : ' + ex.unchecked.join(', ');
    return txt;
  }

  /* ── MESURE ─────────────────────────────────────────────────────────────── */

  const STATUS_TXT = {
    confirme: 'confirmée', contredit: 'contredite', non_confirme: 'non confirmée',
    indisponible: 'non vérifiable', na: 'non applicable', off: 'désactivée',
  };

  /* Trades clôturés, groupés par statut de corrélation au moment de la validation */
  function journalStats() {
    const out = {};
    for (const t of trades()) {
      if (t.status !== 'closed' || !t.corr || !t.corr.status || t.result === 'cancel') continue;
      const g = out[t.corr.status] || (out[t.corr.status] = { n: 0, tp: 0, sl: 0, be: 0 });
      g.n++;
      if (t.result === 'tp') g.tp++; else if (t.result === 'sl') g.sl++; else g.be++;
    }
    return out;
  }

  function statsText() {
    const st = journalStats();
    const keys = Object.keys(st);
    if (!keys.length) return 'Aucun trade clôturé avec verdict de corrélation pour le moment.';
    return keys.map((k) => {
      const g = st[k];
      const wr = g.n ? Math.round((g.tp / g.n) * 100) : 0;
      return (STATUS_TXT[k] || k) + ' : ' + g.n + ' trade(s), ' + g.tp + ' gagnant(s) (' + wr + ' %)' +
        (g.n < MIN_N ? ' — moins de 30 trades : pas de conclusion' : '');
    }).join('\n');
  }

  /* Forme stockée d'un verdict (journal) */
  const compactRef = (p) => ({ s: p.symbol, st: p.status, r: roundR(p.r), n: p.n });

  /* ── Réglages : texte « EUR/USD: GBP/USD, AUD/USD » ↔ configuration ── */
  function parseRefsText(text) {
    const out = {};
    for (const raw of String(text || '').split(/\r?\n/)) {
      const line = raw.trim();
      const i = line.indexOf(':');
      if (!line || i < 0) continue;
      const sym = line.slice(0, i).trim();
      if (!sym) continue;
      out[sym] = line.slice(i + 1).split(',').map((s) => s.trim()).filter(Boolean);
    }
    return out;
  }

  function sameList(a, b) { return a.length === b.length && a.every((x, i) => x === b[i]); }

  /* Ne stocke que les écarts aux défauts. Un défaut retiré du texte devient [] (désactivé). */
  function diffRefs(parsed) {
    const refs = {};
    const syms = new Set([...Object.keys(DEFAULT_REFS), ...Object.keys(parsed)]);
    for (const sym of syms) {
      const want = parsed[sym] || [];
      if (sameList(want, DEFAULT_REFS[sym] || [])) continue;
      refs[sym] = want;
    }
    return refs;
  }

  function refsToText(c) {
    const syms = new Set([...Object.keys(DEFAULT_REFS), ...Object.keys(c.refs)]);
    return [...syms].sort().map((s) => ({ s, r: refsFor(s, c) })).filter((x) => x.r.length)
      .map((x) => x.s + ': ' + x.r.join(', ')).join('\n');
  }

  function buildCard() {
    if (document.getElementById('corr-card')) return true;
    const anchor = document.getElementById('gr-save');
    const host = anchor && anchor.closest ? anchor.closest('.card') : null;
    if (!host) return false;
    const c = cfg();
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'corr-card';
    card.innerHTML = `<h2>Confirmation par corrélation</h2>
      <div class="grid2">
        <div class="field"><label for="corr-mode">Mode</label>
          <select id="corr-mode">
            <option value="off">Désactivée</option>
            <option value="info">Informer (Telegram et journal)</option>
            <option value="filter">Filtrer (bloquer si non confirmée)</option>
          </select></div>
        <div class="field"><label for="corr-min">Force minimale |ρ|</label>
          <input id="corr-min" type="number" step="0.05" min="0.1" max="0.95" value="${c.minCorr}"></div>
      </div>
      <div class="field"><label for="corr-refs">Référence par instrument (une ligne : EUR/USD: GBP/USD, AUD/USD)</label>
        <textarea id="corr-refs" rows="7" style="width:100%;font-family:ui-monospace,monospace;font-size:12px"></textarea></div>
      <div class="grid2">
        <div class="field"><label><input type="checkbox" id="corr-expo"> Avertir si un signal double une exposition ouverte</label></div>
        <div class="field"><label for="corr-expo-min">Seuil d’exposition |ρ|</label>
          <input id="corr-expo-min" type="number" step="0.05" min="0.6" max="0.95" value="${c.expoMin}"></div>
      </div>
      <button class="btn" id="corr-save">Enregistrer</button>
      <button class="btn" id="corr-stats-btn">Résultats par statut</button>
      <p class="hint" id="corr-stats"></p>
      <p class="hint">Le sens et la force de chaque lien sont mesurés sur les dernières bougies fermées. Supprime une ligne pour désactiver un instrument. Les indices synthétiques n'ont pas de référence. L'avertissement d'exposition ne bloque jamais un signal.</p>`;
    host.after(card);
    const set = (id, fn) => { const e = document.getElementById(id); if (e) fn(e); };
    set('corr-mode', (e) => { e.value = c.mode; });
    set('corr-refs', (e) => { e.value = refsToText(c); });
    set('corr-expo', (e) => { e.checked = c.expo; });
    set('corr-save', (e) => { e.onclick = saveFromCard; });
    set('corr-stats-btn', (e) => { e.onclick = () => set('corr-stats', (o) => { o.textContent = statsText(); }); });
    return true;
  }

  function saveFromCard() {
    const val = (id) => { const e = document.getElementById(id); return e ? e.value : undefined; };
    const chk = (id) => { const e = document.getElementById(id); return e ? !!e.checked : true; };
    const mode = val('corr-mode');
    const min = Number(val('corr-min'));
    const c = cfg();
    const rawExpo = val('corr-expo-min');
    const expoMin = (rawExpo === undefined || rawExpo === '') ? c.expoMin : Number(rawExpo);
    if (!(min >= 0.1 && min <= 0.95)) {
      if (typeof toast === 'function') toast('Force minimale : valeur entre 0,10 et 0,95', 'err', 4000);
      return;
    }
    if (!(expoMin >= 0.6 && expoMin <= 0.95)) {
      if (typeof toast === 'function') toast('Seuil d’exposition : valeur entre 0,60 et 0,95', 'err', 4000);
      return;
    }
    store('smc_corr', {
      mode: MODES.includes(mode) ? mode : 'info',
      minCorr: min, lookback: c.lookback, momentum: c.momentum,
      expo: chk('corr-expo'), expoMin,
      refs: diffRefs(parseRefsText(val('corr-refs') || '')),
    });
    if (typeof toast === 'function') toast('Corrélation enregistrée ✓');
  }

  /* ── INTÉGRATION : confirmation + exposition avant Telegram / journal ───── */
  const blocked = new Map();     // signaux filtrés déjà journalisés (1 h)
  const verdictByKey = new Map(); // sym|signal -> verdict, retrouvé à l'exécution après OUI
  const legacySigToJournal = window.sigToJournal;

  window.sigToJournal = async function (s, source) {
    const c = cfg();
    if (typeof legacySigToJournal !== 'function' || !s || !s.sym) {
      return typeof legacySigToJournal === 'function' ? legacySigToJournal.call(this, s, source) : undefined;
    }
    // Copie : l'objet de l'appelant n'est jamais modifié
    const sig = Object.assign({}, s);
    delete sig.correlation;

    let corr = null;
    if (c.mode !== 'off') {
      const direction = sig.signal === 'ACHAT' ? 1 : -1;
      let v;
      try { v = await liveVerdict(sig.sym, direction, c); }
      catch (e) { v = { status: 'indisponible', pass: false, label: 'vérification impossible (' + (e && e.message || e) + ')', per: [] }; }
      corr = { status: v.status, pass: v.pass, label: v.label, refs: (v.per || []).map(compactRef) };
    }
    let ex = { conflicts: [], unchecked: [] };
    if (c.expo) {
      try { ex = await exposureCheck(sig, c); } catch (e) { ex = { conflicts: [], unchecked: [] }; }
    }
    const exTxt = exposureLabel(ex);
    if (corr || ex.conflicts.length || ex.unchecked.length) {
      sig.correlation = {
        status: corr ? corr.status : 'off',
        pass: corr ? corr.pass : true,
        label: (corr ? corr.label : 'désactivée') + (exTxt ? ' · ⚠️ ' + exTxt : ''),
        refs: corr ? corr.refs : [],
        expo: ex.conflicts.map((x) => ({ s: x.s, dir: x.dir, same: x.same, r: roundR(x.r), n: x.n })),
      };
    }

    if (c.mode === 'filter' && corr && !corr.pass) {
      const key = sig.sym + '|' + sig.signal, now = Date.now();
      if (blocked.has(key) && now - blocked.get(key) < 3600e3) return;
      blocked.set(key, now);
      if (window.SMC_JOURNAL && typeof window.SMC_JOURNAL.add === 'function') {
        window.SMC_JOURNAL.add('signal', { ...sig, source: source, reason: 'filtré par corrélation · ' + corr.label });
      }
      if (typeof toast === 'function') toast('Signal filtré (corrélation) · ' + sig.sym, 'warn', 4000);
      return;
    }
    if (sig.correlation) verdictByKey.set(sig.sym + '|' + sig.signal, { v: sig.correlation, at: Date.now() });
    return legacySigToJournal.call(this, sig, source);
  };

  /* Après OUI Telegram + CONFIRMER : le verdict suit l'ordre jusqu'au journal */
  let execVerdict = null;
  const legacyAutoSend = window.autoSend;
  if (typeof legacyAutoSend === 'function' && !window.__SMC_CORR_EXEC__) {
    window.autoSend = async function (s) {
      const prev = execVerdict;
      const hit = s && verdictByKey.get(s.sym + '|' + s.signal);
      execVerdict = (s && s.correlation) || (hit && Date.now() - hit.at < EXEC_TTL_MS ? hit.v : null);
      try { return await legacyAutoSend.apply(this, arguments); }
      finally { execVerdict = prev; }
    };
    window.__SMC_CORR_EXEC__ = true;
  }
  const legacyMtJournalAdd = window.mtJournalAdd;
  if (typeof legacyMtJournalAdd === 'function' && !window.__SMC_CORR_TRADE__) {
    window.mtJournalAdd = function (p) {
      const out = legacyMtJournalAdd.apply(this, arguments);
      if (execVerdict && p && p.orderId != null) {
        const list = trades();
        const t = list.find((x) => String(x.mtOrder) === String(p.orderId));
        if (t) {
          t.corr = { status: execVerdict.status, pass: !!execVerdict.pass, refs: execVerdict.refs || [], expo: execVerdict.expo || [] };
          saveTrades(list);
        }
      }
      return out;
    };
    window.__SMC_CORR_TRADE__ = true;
  }

  function boot() {
    if (buildCard()) return;
    let tries = 0;
    const t = setInterval(() => { if (buildCard() || ++tries > 40) clearInterval(t); }, 250);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.SMC_CORR = {
    DEFAULTS, DEFAULT_REFS, MIN_N, T_MIN, TF_SEC,
    cfg, refsFor, prepare, evaluate, verdict, liveVerdict, gateFor,
    exposureCheck, journalStats, statsText,
    pearson, labelFor, parseRefsText, diffRefs, refsToText,
  };
  console.info('[SMC] corrélation active — mode : ' + cfg().mode + ' · exposition : ' + (cfg().expo ? 'oui' : 'non'));
})();
