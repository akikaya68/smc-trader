/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · MT5 LINK · v1.0.0
   Liaison officielle entre le site GitHub Pages et le terminal MetaTrader 5
   du VPS (pont FastAPI : mt5_bridge.py).

   Publication : https://akikaya68.github.io/smc-trader/mt5-link.js
   Usage dans index.html (à placer AVANT le <script> principal) :
       <script src="mt5-link.js"></script>

   - Toute la configuration est stockée SUR CET APPAREIL (localStorage)
     sous la clé « smc_mt_link » : URL du pont + clé API + options.
   - Vérification obligatoire : l'URL du pont doit répondre /health avec
     la clé fournie. Si ce n'est pas le cas, aucun ordre n'est envoyé.
   - Connexion « coller le lien » : l'URL complète peut inclure la clé
     (#clé ou ?key=), ce qui permet une configurabilité en un seul copier-coller.
   - Ne bloque pas le chargement du site : le panneau MT5 s'initialise
     de façon indépendante et patiente jusqu'à ce que le DOM soit prêt.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  const LINK_VERSION = '1.0.0';
  const LS_CFG = 'smc_mt_link';          // configuration du pont (remplace smc_mt)
  const LS_AUTOSYNC = 'smc_mt_autosync'; // journal synchronisé ?
  const LS_STATE = 'smc_mt_state';       // cache d'état pour reprise instantanée
  const LS_MIGRATED = 'smc_mt_migrated'; // nouvelle tentative effacée

  /* ───────────────────────── Configuration ───────────────────────── */
  function readJSON(k, d) {
    try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); }
    catch (e) { return d; }
  }
  function writeJSON(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { }
  }

  function normalizeUrl(u) {
    let s = String(u || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    return s.replace(/\/+$/, '');
  }

  function assertSecureUrl(raw) {
    let url;
    try { url = new URL(raw); }
    catch (e) { throw new Error('URL du pont MT5 invalide'); }
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
      throw new Error('Le pont MT5 distant doit utiliser HTTPS pour protéger la clé API');
    }
    if (url.username || url.password) throw new Error('Ne place pas d’identifiants dans l’URL du pont MT5');
  }

  function parseEndpoint(raw) {
    // Accepte : https://pont   |  https://pont#clé  |  https://pont?key=clé
    let url = String(raw || '').trim();
    let key = '';
    if (!url) return { url: '', key: '' };
    const hash = url.indexOf('#');
    if (hash >= 0) { key = decodeURIComponent(url.slice(hash + 1).trim()); url = url.slice(0, hash); }
    const q = url.indexOf('?');
    if (q >= 0) {
      const params = new URLSearchParams(url.slice(q + 1));
      const k = params.get('key') || params.get('api_key') || params.get('apikey');
      if (k) key = k.trim();
      url = url.slice(0, q);
    }
    return { url: normalizeUrl(url), key: key };
  }

  /* INTERRUPTEUR MT5 : désactivé par défaut. Aucun appel au pont sans lui.
     Activer : window.SMC_MT5.enable() dans la console. Désactiver : window.SMC_MT5.disable(). */
  function mt5Enabled() {
    try { return localStorage.getItem('smc_mt5_enabled') === '1'; } catch (e) { return false; }
  }
  window.mt5Enabled = mt5Enabled;

  function cfg() {
    const c = readJSON(LS_CFG, null) || {};
    return {
      url: normalizeUrl(c.url || ''),
      key: String(c.key || '').trim(),
      name: c.name || '',
      autoRefresh: c.autoRefresh !== false,
      refreshSec: Math.max(15, Math.min(600, +c.refreshSec || 30)),
      magic: +c.magic || 20261202,
      maxPositions: +c.maxPositions || 5,
    };
  }
  function saveCfg(c) { writeJSON(LS_CFG, Object.assign(cfg(), c)); }
  function configured() { const c = cfg(); return !!(c.url && c.key); }

  /* ───────────────────────── Client HTTP ───────────────────────── */
  let lastError = '';
  let online = false;

  async function api(path, opts) {
    opts = opts || {};
    if (!mt5Enabled()) throw new Error('MT5 désactivé : aucun appel au pont.');
    const c = cfg();
    if (!c.url || !c.key) throw new Error('MT5 non configuré : renseigne l\'URL du pont et la clé dans « Réglages MT5 ».');
    assertSecureUrl(c.url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeout || 20000);
    let r;
    try {
      r = await fetch(c.url + path, {
        method: opts.method || 'GET',
        redirect: 'error',
        headers: {
          'X-API-Key': c.key,
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          // ngrok Free affiche une page d'avertissement dans un navigateur :
          // cet en-tête la neutralise (le CORS du pont l'autorise explicitement).
          'ngrok-skip-browser-warning': '69420',
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
        cache: 'no-store',
      });
    } catch (e) {
      clearTimeout(timer);
      online = false;
      lastError = (e && e.name === 'AbortError') ? 'Délai dépassé (pont injoignable)' : 'Pont injoignable : ' + (e.message || e);
      throw new Error(lastError);
    }
    clearTimeout(timer);
    let data = null;
    const text = await r.text();
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = { raw: text }; }
    if (!r.ok) {
      online = r.status !== 0;
      const msg = (data && (data.error || data.detail || data.message)) || ('HTTP ' + r.status);
      lastError = r.status === 401 ? 'Clé API refusée par le pont' : msg;
      throw new Error(lastError);
    }
    online = true;
    lastError = '';
    return data;
  }

  const MT5Link = {
    version: LINK_VERSION,
    cfg, saveCfg, configured,
    api,

    /* Connexion : vérifie le pont, récupère compte, marque comme connecté */
    async connect(rawUrl, key) {
      const parsed = rawUrl ? parseEndpoint(rawUrl) : { url: cfg().url, key: '' };
      const url = parsed.url || cfg().url;
      const k = (key || parsed.key || cfg().key || '').trim();
      if (!url) throw new Error('URL du pont manquante');
      if (!k) throw new Error('Clé API manquante');
      assertSecureUrl(url);
      saveCfg({ url, key: k });
      const h = await api('/health', { timeout: 15000 });
      saveCfg({ name: (h.account && (h.account.server + ' · ' + h.account.login)) || '' });
      _acct = h.account || null;
      _term = h.terminal || null;
      return h;
    },

    disconnect() { saveCfg({ url: '', key: '', name: '' }); online = false; },

    async test() {
      const t0 = performance.now();
      const h = await api('/health', { timeout: 15000 });
      return { health: h, ms: Math.round(performance.now() - t0) };
    },

    account: () => api('/account'),
    positions: () => api('/positions'),
    orders: () => api('/orders'),
    history: (since) => api('/history' + (since ? '?since=' + Math.floor(since / 1000) : '')),
    symbols: () => api('/symbols'),
    quotes: (symbols) => api('/quotes?symbols=' + encodeURIComponent(symbols.join(','))),
    snapshot: (since) => api('/snapshot' + (since ? '?since=' + Math.floor(since / 1000) : '')),

    /* Ouverture au marché */
    async market(p) {
      return api('/market', {
        method: 'POST',
        body: {
          symbol: p.symbol, side: p.side, volume: p.volume,
          sl: p.sl || 0, tp: p.tp || 0, comment: p.comment || 'SMC Web',
        },
      });
    },

    /* Ordre en attente (limit ou stop) */
    async pending(p) {
      return api('/pending', {
        method: 'POST',
        body: {
          symbol: p.symbol, side: p.side, kind: p.kind || 'limit', price: p.price,
          volume: p.volume, sl: p.sl || 0, tp: p.tp || 0,
          expiryMin: p.expiryMin || null, comment: p.comment || 'SMC Web',
        },
      });
    },

    /* Modification SL / TP d'une position ouverte */
    async modify(position, sl, tp) {
      const body = { stopLoss: sl === undefined ? undefined : sl, takeProfit: tp === undefined ? undefined : tp };
      if (position && typeof position === 'object') {
        if (position.ticket) body.ticket = +position.ticket;
        if (position.symbol) body.symbol = position.symbol;
        if (position.direction) body.direction = position.direction;
      } else if (position) body.ticket = +position;
      return api('/modify', { method: 'POST', body });
    },

    /* Modification du prix / SL / TP d'un ordre en attente */
    async modifyOrder(order, price, sl, tp) {
      return api('/modify', {
        method: 'POST',
        body: {
          orderId: +order.ticket, symbol: order.symbol,
          price: price === undefined ? undefined : price,
          stopLoss: sl === undefined ? undefined : sl,
          takeProfit: tp === undefined ? undefined : tp,
        },
      });
    },

    close: (ticket, volume) => api('/close', { method: 'POST', body: { ticket: +ticket, volume: volume || null } }),
    cancel: (ticket) => api('/cancel', { method: 'POST', body: { ticket: +ticket } }),
    breakeven: (ticket, offsetPips) => api('/breakeven', { method: 'POST', body: { ticket: +ticket, offsetPips: +offsetPips || 0 } }),
    trail: (ticket, distancePips, stepPips, activatePips) => api('/trail', {
      method: 'POST', body: { ticket: +ticket, distancePips: +distancePips, stepPips: +stepPips || 0, activatePips: +activatePips || 0 },
    }),
    partial: (ticket, pct) => api('/partial', { method: 'POST', body: { ticket: +ticket, percent: +pct } }),

    status() {
      return { configured: configured(), online, lastError, url: cfg().url, name: cfg().name };
    },
  };

  /* ───────────────────────── Compatibilité site existant ───────────────────────── */
  /* Le site d'origine appelle MT.call('/account-information'), MT.cfg(), etc.
     On fournit un objet MT compatible qui passe directement par HTTP. */
  const MTCompat = {
    get ready() { return null; },
    set ready(v) { },
    get ws() { return null; },
    set ws(v) { },
    cfg() {
      // MTCompat.cfg : objet {key, bridge, account} attendu par le code du site.
      // On lit la configuration à chaque appel (jamais mise en cache) car
      // l'utilisateur peut la saisir après le chargement de la page.
      const c = cfg();
      return { key: c.key, url: c.url, bridge: c.url, account: c.name };
    },
    async connect() {
      if (!configured()) throw new Error('MT5 non configuré');
      if (online) return true;
      const r = await MT5Link.test();
      return !!r;
    },
    async call(path, opts) {
      const body = opts && opts.body ? (typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body) : undefined;
      const map = {
        '/account-information': { path: '/account' },
        '/positions': { path: '/positions' },
        '/orders': { path: '/orders' },
        '/trade': { path: '/trade', method: 'POST', body },
        '/history': { path: '/history' + (body && body.since ? '?since=' + Math.floor(body.since / 1000) : '') },
        '/close': { path: '/close', method: 'POST', body },
        '/modify': { path: '/modify', method: 'POST', body },
        '/cancel': { path: '/cancel', method: 'POST', body },
      };
      const spec = map[path];
      if (!spec) {
        // Endpoints supplémentaires (backtest vs réel, invalidations…) :
        // on les relaie directement au pont au lieu de les refuser.
        if (/^\/(history\/orders|invalidations|candles|snapshot|symbol|size|breakeven|trail|partial|pending|orders|risk)/.test(path)) {
          const method = (opts && opts.method) || 'GET';
          const r2 = await api(path, { method, body: body });
          return r2;
        }
        throw new Error('action inconnue : ' + path);
      }
      const r = await api(spec.path, { method: spec.method, body: spec.body });
      if (path === '/trade' && r && r.success === false && r.stringCode) {
        return Object.assign({ success: false }, r);
      }
      return r;
    },
  };

  /* ───────────────────────── Migration : suppression de l'ancienne tentative ───────────────────────── */
  function migrate() {
    try {
      const marker = localStorage.getItem(LS_MIGRATED);
      if (!marker) {
        // 1. Efface l'ancienne configuration (tunnel trycloudflare « ponctuel » + clé)
        localStorage.removeItem('smc_mt');
        // 2. Efface les traces d'anciennes connexions (cloud/metaapi/bridge)
        ['smc_bridge', 'smc_metaapi', 'smc_mt_api', 'smc_api_key', 'smc_bridge_key', 'smc_mt_cloud']
          .forEach(k => localStorage.removeItem(k));
        localStorage.setItem(LS_MIGRATED, new Date().toISOString());
      }
    } catch (e) { /* stockage indisponible : rien à effacer */ }
  }

  /* ───────────────────────── Utilitaires UI ───────────────────────── */
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (v, cur) => (v == null ? '—' : (v >= 0 ? '' : '-') + Math.abs(v).toFixed(2) + (cur ? ' ' + esc(cur) : ''));
  const num = (v, d) => (v == null || v === '' || isNaN(+v) ? '—' : (+v).toFixed(d == null ? 2 : d));

  function toast(msg, type) {
    if (typeof window.toast === 'function') { try { window.toast(msg, type || 'ok', 3500); return; } catch (e) { } }
    let t = $('mtl-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'mtl-toast';
      t.style.cssText = 'position:fixed;z-index:99999;top:14px;left:50%;transform:translateX(-50%) translateY(-140%);'
        + 'background:#0e1116;color:#fff;padding:10px 16px;border-radius:10px;font:600 13px system-ui;'
        + 'transition:transform .25s;max-width:92vw;text-align:center;box-shadow:0 12px 30px rgba(0,0,0,.35)';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.background = type === 'err' ? '#d64545' : type === 'warn' ? '#d9a21b' : type === 'ok' ? '#1f9d63' : '#0e1116';
    t.style.color = type === 'warn' ? '#000' : '#fff';
    requestAnimationFrame(() => { t.style.transform = 'translateX(-50%) translateY(0)'; });
    clearTimeout(t._h);
    t._h = setTimeout(() => { t.style.transform = 'translateX(-50%) translateY(-140%)'; }, 3600);
  }

  function confirmDialog(message) {
    if (typeof window.confirm !== 'function') return false;
    try { return window.confirm(message) === true; } catch (e) { return false; }
  }

  /* ───────────────────────── État interne ───────────────────────── */
  let _acct = null;
  let _term = null;
  let _pos = [];
  let _ord = [];
  let _deals = [];
  let _lastSync = null;
  let _busy = false;
  let _timer = null;
  let _followTimer = null;
  let _sent = readJSON('smc_sent', {}) || {};
  const _follow = {}; // ticket -> options de suivi (trail/be) configurées ici

  function sym(s) {
    // noms côté site (EUR/USD) : affichage ; côté MT5 : nom du broker
    return s ? String(s) : '—';
  }

  function positionBar(entry, sl, tp, price, direction) {
    if (!entry || !sl || !tp || price == null) return '<div class="mtl-hint">SL ou TP absent : progression non calculable</div>';
    const d = direction === 'buy' ? 1 : -1;
    const move = (price - entry) * d, up = (tp - entry) * d, down = (sl - entry) * d;
    let pct = move >= 0 ? (up > 0 ? move / up * 100 : 0) : (down < 0 ? move / (-down) * 100 : 0);
    pct = Math.max(-100, Math.min(100, pct));
    const col = pct >= 0 ? '#1f9d63' : '#d64545';
    return '<div class="mtl-bar"><div class="mtl-bar-lbl"><span>SL</span><b style="color:' + col + '">' + (pct >= 0 ? '+' : '') + pct.toFixed(1) + ' %</b><span>TP</span></div>'
      + '<div class="mtl-bar-track"><div style="position:absolute;left:50%;top:0;bottom:0;width:1px;background:#9aa1ab"></div>'
      + '<div style="position:absolute;top:0;bottom:0;left:' + (pct >= 0 ? 50 : 50 + pct / 2) + '%;width:' + (Math.abs(pct) / 2) + '%;background:' + col + '"></div></div></div>';
  }

  function profitBadge(v, cur) {
    const cls = v >= 0 ? 'mtl-up' : 'mtl-down';
    return '<b class="' + cls + '">' + (v >= 0 ? '+' : '') + money(v, cur) + '</b>';
  }

  /* ───────────────────────── Rendu du panneau ───────────────────────── */
  function renderConn() {
    const el = $('mtl-conn');
    if (!el) return;
    const c = cfg();
    let cls = 'mtl-dot-err', txt = 'Non configuré';
    if (c.url && c.key) { cls = online ? 'mtl-dot-ok' : (lastError ? 'mtl-dot-err' : 'mtl-dot-warn'); txt = online ? 'Connecté' : (lastError ? 'Hors ligne' : '…'); }
    el.className = 'mtl-conn ' + cls;
    el.innerHTML = '<span class="mtl-dot"></span><span>' + esc(txt) + '</span>';
    // pastille globale du site (haut de page) : "MT5 · Connecté"
    const head = $('conn');
    if (head) { head.className = 'conn ' + (online ? 'ok' : (c.url && c.key ? 'err' : 'warn')); }
    const headTxt = $('conn-text');
    if (headTxt) headTxt.textContent = !(c.url && c.key) ? 'MT5 non lié' : (online ? 'MT5 lié' : 'MT5 hors ligne');
  }

  function renderAccount() {
    const box = $('mtl-account');
    if (!box) return;
    if (!_acct) { box.innerHTML = '<div class="mtl-empty">' + esc(lastError || 'Non connecté — renseigne l\'URL du pont et la clé.') + '</div>'; return; }
    const a = _acct;
    const cur = a.currency || '';
    box.innerHTML = '<div class="mtl-stats">'
      + '<div><span>Solde</span><b>' + money(a.balance, cur) + '</b></div>'
      + '<div><span>Equity</span><b>' + money(a.equity, cur) + '</b></div>'
      + '<div><span>Flottant</span><b class="' + (a.profit >= 0 ? 'mtl-up' : 'mtl-down') + '">' + (a.profit >= 0 ? '+' : '') + money(a.profit, cur) + '</b></div>'
      + '<div><span>Marge libre</span><b>' + money(a.margin_free, cur) + '</b></div>'
      + '<div><span>Levier</span><b>1:' + esc(a.leverage || '—') + '</b></div>'
      + '<div><span>Marge / niveau</span><b>' + money(a.margin, '') + ' / ' + (a.margin_level ? a.margin_level.toFixed(0) + '%' : '—') + '</b></div>'
      + '</div>'
      + '<div class="mtl-meta">' + esc(a.name || '') + ' · #' + esc(a.login) + ' · ' + esc(a.server)
      + ' · ' + (a.is_demo ? 'COMPTE DÉMO' : 'COMPTE RÉEL ⚠️') + (a.trade_allowed ? '' : ' · ⚠️ trading bloqué côté serveur') + '</div>'
      + (_term && _term.trade_allowed === false ? '<div class="mtl-warn">⚠️ « AutoTrading » est DÉSACTIVÉ dans le terminal MT5 du VPS : active le bouton Tout Auto (Ctrl+E).</div>' : '');
    const badge = $('mtl-last-sync');
    if (badge) badge.textContent = _lastSync ? 'Sync ' + new Date(_lastSync).toLocaleTimeString('fr-FR') : '';
  }

  function renderPositions() {
    const box = $('mtl-pos');
    if (!box) return;
    if (!_pos.length) { box.innerHTML = '<div class="mtl-empty">Aucune position ouverte sur MT5</div>'; return; }
    const cur = (_acct && _acct.currency) || '';
    box.innerHTML = _pos.map(p => {
      const ticketValue = Number(p.ticket);
      const ticket = Number.isSafeInteger(ticketValue) && ticketValue > 0 ? ticketValue : 0;
      const buy = p.type === 'BUY';
      return '<div class="mtl-trade">'
        + '<div class="mtl-t1"><span>' + esc(p.symbol) + ' · ' + esc(p.volume) + ' lot</span>' + dirTag(buy ? 'ACHAT' : 'VENTE', buy) + '</div>'
        + '<div class="mtl-grid4"><div>Ouverture<b>' + num(p.openPrice, 5) + '</b></div><div>Actuel<b>' + num(p.currentPrice, 5) + '</b></div><div>SL<b>' + (p.stopLoss ? num(p.stopLoss, 5) : '—') + '</b></div><div>TP<b>' + (p.takeProfit ? num(p.takeProfit, 5) : '—') + '</b></div></div>'
        + '<div class="mtl-row-pnl"><span>P&amp;L</span>' + profitBadge(p.profit, cur) + '</div>'
        + positionBar(p.openPrice, p.stopLoss, p.takeProfit, p.currentPrice, p.direction)
        + (ticket ? '<div class="mtl-cfg"><label>SL<input class="mtl-in" type="number" step="any" id="mtl-sl-' + ticket + '" value="' + num(p.stopLoss, 5) + '" placeholder="—"></label>'
        + '<label>TP<input class="mtl-in" type="number" step="any" id="mtl-tp-' + ticket + '" value="' + num(p.takeProfit, 5) + '" placeholder="—"></label>'
        + '<button class="mtl-btn" data-act="modsl" data-ticket="' + ticket + '">💾 Appliquer SL/TP</button>'
        + '<button class="mtl-btn" data-act="be" data-ticket="' + ticket + '">🛡 Point mort</button>'
        + '<button class="mtl-btn" data-act="trail" data-ticket="' + ticket + '">🎚 Suivi auto</button>'
        + '<button class="mtl-btn" data-act="half" data-ticket="' + ticket + '">½ Fermer</button>'
        + '<button class="mtl-btn mtl-btn-bad" data-act="close" data-ticket="' + ticket + '">✖ Fermer</button></div>' : '<div class="mtl-hint">Ticket MT5 invalide : actions désactivées</div>')
        + '</div>';
    }).join('');
  }

  function renderOrders() {
    const box = $('mtl-orders');
    if (!box) return;
    if (!_ord.length) { box.innerHTML = '<div class="mtl-empty">Aucun ordre en attente</div>'; return; }
    const labels = { BUY_LIMIT: 'LIMIT ACHAT', SELL_LIMIT: 'LIMIT VENTE', BUY_STOP: 'STOP ACHAT', SELL_STOP: 'STOP VENTE' };
    box.innerHTML = _ord.map(o => {
      const ticketValue = Number(o.ticket);
      const ticket = Number.isSafeInteger(ticketValue) && ticketValue > 0 ? ticketValue : 0;
      const buy = /BUY/.test(o.type);
      return '<div class="mtl-trade">'
        + '<div class="mtl-t1"><span>' + esc(o.symbol) + ' · ' + esc(o.volume) + ' lot</span>' + dirTag(labels[o.type] || o.type, buy) + '</div>'
        + '<div class="mtl-grid4"><div>Entrée<b>' + num(o.price, 5) + '</b></div><div>Actuel<b>' + num(o.priceCurrent, 5) + '</b></div><div>SL<b>' + (o.sl ? num(o.sl, 5) : '—') + '</b></div><div>TP<b>' + (o.tp ? num(o.tp, 5) : '—') + '</b></div></div>'
        + (ticket ? '<div class="mtl-cfg"><label>Prix<input class="mtl-in" type="number" step="any" id="mtl-px-' + ticket + '" value="' + num(o.price, 5) + '"></label>'
        + '<label>SL<input class="mtl-in" type="number" step="any" id="mtl-osl-' + ticket + '" value="' + num(o.sl, 5) + '"></label>'
        + '<label>TP<input class="mtl-in" type="number" step="any" id="mtl-otp-' + ticket + '" value="' + num(o.tp, 5) + '"></label>'
        + '<button class="mtl-btn" data-act="modord" data-ticket="' + ticket + '" data-symbol="' + esc(o.symbol) + '">💾 Appliquer</button>'
        + '<button class="mtl-btn mtl-btn-bad" data-act="cancel" data-ticket="' + ticket + '">✖ Annuler</button></div>' : '<div class="mtl-hint">Ticket MT5 invalide : actions désactivées</div>')
        + '</div>';
    }).join('');
  }

  function renderHistory() {
    const box = $('mtl-hist');
    if (!box) return;
    const closed = _deals.filter(d => d.entry === 1).sort((a, b) => b.time - a.time).slice(0, 12);
    if (!closed.length) { box.innerHTML = '<div class="mtl-empty">Aucun trade clôturé sur les dernières 24 h</div>'; return; }
    const cur = (_acct && _acct.currency) || '';
    box.innerHTML = closed.map(d => {
      const dc = `background:${d.reason === 'tp' ? 'rgba(31,157,99,.15);color:#1f9d63' : d.reason === 'sl' ? 'rgba(214,69,69,.15);color:#d64545' : 'rgba(154,161,171,.18);color:inherit'}`;
      return '<div class="mtl-hist-row"><span>' + esc(d.symbol) + ' · ' + num(d.volume, 2) + ' lot</span>'
        + '<span class="mtl-tag" style="' + dc + '">' + esc((d.reason || '').toUpperCase()) + '</span>'
        + profitBadge((d.profit || 0) + (d.swap || 0) + (d.commission || 0), cur)
        + '<span class="mtl-dim">' + new Date(d.time * 1000).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) + '</span></div>';
    }).join('');
  }

  function dirTag(txt, buy) {
    return '<span class="mtl-tag" style="' + (buy ? 'background:rgba(31,157,99,.15);color:#1f9d63' : 'background:rgba(214,69,69,.15);color:#d64545') + '">' + esc(txt) + '</span>';
  }

  /* ───────────────────────── Actions ───────────────────────── */
  function showResult(r, okMsg) {
    if (r && r.success) { toast(okMsg || 'Opération effectuée ✓', 'ok'); return true; }
    const msg = r ? ((r.message || r.error || r.stringCode || 'refus') + (r.comment ? ' — ' + r.comment : '')) : 'aucune réponse';
    toast('MT5 : ' + msg, 'err');
    return false;
  }

  async function act(actName, btn) {
    const ticket = +btn.dataset.ticket;
    try {
      if (actName === 'close') {
        if (!confirmDialog('Fermer la position #' + ticket + ' au marché ?')) return;
        const r = await MT5Link.close(ticket);
        showResult(r, 'Position fermée ✓');
      } else if (actName === 'half') {
        if (!confirmDialog('Fermer 50 % de la position #' + ticket + ' ?')) return;
        const r = await MT5Link.partial(ticket, 50);
        showResult(r, 'Moitié fermée ✓');
      } else if (actName === 'modsl') {
        const sl = $('mtl-sl-' + ticket).value;
        const tp = $('mtl-tp-' + ticket).value;
        const r = await MT5Link.modify(ticket, sl === '' ? 0 : +sl, tp === '' ? 0 : +tp);
        showResult(r, 'SL/TP mis à jour ✓');
      } else if (actName === 'be') {
        const r = await MT5Link.breakeven(ticket, 0);
        showResult(r, 'Stop mis au point mort ✓');
      } else if (actName === 'trail') {
        const on = !_follow[ticket];
        _follow[ticket] = on ? { distancePips: 20, stepPips: 2, activatePips: 0 } : null;
        toast(on ? 'Suivi automatique activé (# ' + ticket + ', 20 pips) ✓' : 'Suivi automatique désactivé', on ? 'ok' : 'warn');
        if (on) followTick();
      } else if (actName === 'cancel') {
        if (!confirmDialog('Annuler l\'ordre en attente #' + ticket + ' ?')) return;
        const r = await MT5Link.cancel(ticket);
        showResult(r, 'Ordre annulé ✓');
      } else if (actName === 'modord') {
        const px = $('mtl-px-' + ticket).value;
        const sl = $('mtl-osl-' + ticket).value;
        const tp = $('mtl-otp-' + ticket).value;
        const r = await MT5Link.modifyOrder(
          { ticket, symbol: btn.dataset.symbol === '—' ? null : btn.dataset.symbol },
          px === '' ? undefined : +px,
          sl === '' ? 0 : +sl,
          tp === '' ? 0 : +tp);
        showResult(r, 'Ordre modifié ✓');
      }
    } catch (e) { toast(e.message || String(e), 'err'); }
    await refresh(true);
  }

  /* Suivi régulier automatique : trailing stop pour les positions marquées */
  async function followTick() {
    for (const t of Object.keys(_follow)) {
      const f = _follow[t];
      if (!f) continue;
      const pos = _pos.find(p => String(p.ticket) === String(t));
      if (!pos) { delete _follow[t]; continue; }
      try {
        const r = await MT5Link.trail(+t, f.distancePips, f.stepPips, f.activatePips);
        if (r && r.success) { _lastSync = Date.now(); }
      } catch (e) { /* pont temporairement indisponible */ }
    }
  }

  /* ───────────────────────── Rafraîchissement ───────────────────────── */
  async function refresh(force) {
    if (_busy) return;
    _busy = true;
    try {
      const snap = await MT5Link.snapshot(Date.now() - 86400000);
      _acct = snap.account; _pos = snap.positions || []; _ord = snap.orders || []; _deals = snap.deals || [];
      _lastSync = Date.now();
      renderConn(); renderAccount(); renderPositions(); renderOrders(); renderHistory();
    } catch (e) {
      renderConn();
      renderAccount();
      if (force) toast(e.message || String(e), 'err');
    } finally {
      _busy = false;
      if (typeof window.mtlAfterRefresh === 'function') { try { window.mtlAfterRefresh({ account: _acct, positions: _pos, orders: _ord, deals: _deals }); } catch (e) { } }
    }
  }

  /* ───────────────────────── Formulaire d'ordre ───────────────────────── */
  function readForm() {
    const kind = $('mtl-kind').value; // market | limit | stop
    const d = {
      symbol: ($('mtl-sym').value || '').trim(),
      side: $('mtl-dir').value,
      kind: kind === 'market' ? 'market' : kind,
      volume: Math.max(0, +$('mtl-vol').value || 0),
      price: +$('mtl-price').value || 0,
      sl: +$('mtl-sl').value || 0,
      tp: +$('mtl-tp').value || 0,
      expiryMin: +$('mtl-exp').value || 0,
      comment: 'SMC Web',
    };
    return d;
  }

  async function sendOrder() {
    const d = readForm();
    if (!d.symbol) return toast('Symbole MT5 requis', 'warn');
    if (!(d.volume > 0)) return toast('Volume invalide', 'warn');
    if (d.kind !== 'market' && !(d.price > 0)) return toast('Prix (entrée) requis pour un ordre en attente', 'warn');
    if (d.sl && d.tp) {
      const ok = d.side === 'buy' ? (d.sl < (d.kind === 'market' ? Infinity : d.price) && d.tp > (d.kind === 'market' ? 0 : d.price))
        : (d.sl > (d.kind === 'market' ? 0 : d.price) && d.tp < (d.kind === 'market' ? Infinity : d.price));
      if (!ok) return toast('SL / TP incohérents avec le sens et l\'entrée', 'err');
    }
    const cfgNow = cfg();
    if (cfgNow.maxPositions && _pos.length >= cfgNow.maxPositions && d.kind === 'market') {
      if (!confirmDialog('Limite de ' + cfgNow.maxPositions + ' positions atteinte. Continuer quand même ?')) return;
    }
    const label = d.kind === 'market' ? ('au MARCHÉ ' + (d.side === 'buy' ? 'ACHAT' : 'VENTE'))
      : ((d.kind === 'limit' ? 'LIMIT ' : 'STOP ') + (d.side === 'buy' ? 'ACHAT' : 'VENTE') + ' @ ' + d.price);
    if (!confirmDialog('Envoyer un ordre sur MT5 ?\n\n' + d.symbol + ' — ' + label + ' — ' + d.volume + ' lot\nSL : ' + (d.sl || 'aucun') + ' · TP : ' + (d.tp || 'aucun') + '\nCompte : ' + (cfgNow.name || cfgNow.url))) return;
    const btn = $('mtl-send'); btn.disabled = true;
    try {
      let r;
      if (d.kind === 'market') r = await MT5Link.market(d);
      else r = await MT5Link.pending(Object.assign({}, d, { kind: d.kind }));
      if (showResult(r)) {
        if (typeof window.notify === 'function') { try { window.notify('MT5 · ordre ' + d.kind, d.symbol + ' ' + label + ' ' + d.volume); } catch (e) { } }
      }
    } catch (e) { toast(e.message || String(e), 'err'); }
    finally { btn.disabled = false; await refresh(true); }
  }

  /* ───────────────────────── Panneau HTML ───────────────────────── */
  const CSS = `
  .mtl-conn{font:600 12px system-ui;color:var(--dim,#6b6f76);display:inline-flex;align-items:center;gap:6px}
  .mtl-dot{width:8px;height:8px;border-radius:50%;background:#9aa1ab;display:inline-block}
  .mtl-conn.mtl-dot-ok .mtl-dot{background:#1f9d63}.mtl-conn.mtl-dot-warn .mtl-dot{background:#d9a21b}.mtl-conn.mtl-dot-err .mtl-dot{background:#d64545}
  .mtl-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
  .mtl-stats>div{background:var(--card2,#f0efea);border-radius:8px;padding:7px 9px;display:flex;flex-direction:column;gap:2px}
  .mtl-stats span{font-size:11px;color:var(--dim,#6b6f76);text-transform:uppercase;letter-spacing:.04em;font-weight:700}
  .mtl-stats b{font-size:13px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
  .mtl-meta{font-size:11.5px;color:var(--dim,#6b6f76);margin-top:8px;line-height:1.5}
  .mtl-warn{background:rgba(217,162,27,.15);border:1px solid #d9a21b;padding:8px 10px;border-radius:8px;margin-top:8px;font-size:12.5px}
  .mtl-trade{background:var(--card2,#f0efea);border-radius:8px;padding:10px;margin-bottom:8px;border-left:4px solid #2f6fd6}
  .mtl-t1{display:flex;justify-content:space-between;gap:8px;align-items:center;font-weight:700;margin-bottom:6px}
  .mtl-grid4{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;font-size:12px}
  .mtl-grid4>div{display:flex;flex-direction:column;gap:1px;color:var(--dim,#6b6f76)}
  .mtl-grid4 b{color:var(--ink,#0e1116);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px}
  .mtl-row-pnl{display:flex;justify-content:space-between;font-size:12px;margin-top:6px}
  .mtl-cfg{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;align-items:flex-end}
  .mtl-cfg label{font-size:10.5px;color:var(--dim,#6b6f76);font-weight:700;text-transform:uppercase}
  .mtl-in{width:92px;padding:6px 8px;border-radius:7px;border:1px solid var(--line,#e2e0d8);background:var(--card,#fff);color:var(--ink,#0e1116);font:600 12.5px ui-monospace,monospace}
  .mtl-btn{padding:7px 10px;border-radius:8px;border:1px solid var(--line,#e2e0d8);background:var(--card,#fff);color:var(--ink,#0e1116);font:600 12px system-ui;cursor:pointer}
  .mtl-btn-bad{border-color:#d64545;color:#d64545}
  .mtl-bar{margin-top:8px}
  .mtl-bar-lbl{display:flex;justify-content:space-between;font-size:11px;color:var(--dim,#6b6f76);font-family:ui-monospace,monospace}
  .mtl-bar-track{position:relative;height:8px;background:var(--line,#e2e0d8);border-radius:4px;margin-top:3px;overflow:hidden}
  .mtl-tag{display:inline-block;padding:1px 8px;border-radius:10px;font-size:11px;font-weight:700}
  .mtl-up{color:#1f9d63}.mtl-down{color:#d64545}
  .mtl-empty{text-align:center;color:var(--dim,#6b6f76);padding:14px;font-size:13px}
  .mtl-hint{font-size:11.5px;color:var(--dim,#6b6f76)}
  .mtl-hist-row{display:flex;gap:8px;align-items:center;justify-content:space-between;font-size:12px;padding:6px 2px;border-bottom:1px solid var(--line,#e2e0d8)}
  .mtl-hist-row:last-child{border-bottom:0}
  .mtl-dim{color:var(--dim,#6b6f76);font-size:11px}
  .mtl-head{display:flex;justify-content:space-between;align-items:center;gap:8px}
  .mtl-tabs{display:flex;gap:4px;margin-bottom:8px}
  .mtl-tabs button{flex:1;border:1px solid var(--line,#e2e0d8);background:var(--card2,#f0efea);padding:6px;border-radius:7px;font:600 12px system-ui;cursor:pointer;color:var(--dim,#6b6f76)}
  .mtl-tabs button.on{background:var(--ink,#0e1116);color:var(--bg,#f4f3ef);border-color:var(--ink,#0e1116)}
  `;

  function panelHTML() {
    return `
  <div class="mtl-head"><h2 style="margin:0">Connexion MT5 · Pont VPS</h2><span class="mtl-conn mtl-dot-err" id="mtl-conn"><span class="mtl-dot"></span><span>Non configuré</span></span></div>
  <div class="mtl-tabs" id="mtl-tabs">
    <button data-mtl="panel" class="on">Compte</button>
    <button data-mtl="mkt">Achat / Vente</button>
    <button data-mtl="pend">En attente</button>
    <button data-mtl="conn">Connexion</button>
  </div>

  <div data-mtl-panel="panel" class="mtl-pane">
    <div class="card"><h2>Compte</h2><div id="mtl-account"><div class="mtl-empty">Non connecté</div></div>
      <div style="display:flex;gap:6px;align-items:center;margin-top:8px">
        <button class="mtl-btn" id="mtl-refresh">🔄 Actualiser</button>
        <span class="mtl-dim" id="mtl-last-sync"></span>
      </div>
    </div>
    <div class="card"><h2>Positions ouvertes</h2><div id="mtl-pos"></div></div>
    <div class="card"><h2>Ordres en attente</h2><div id="mtl-orders"></div></div>
    <div class="card"><h2>Dernières clôtures (24 h)</h2><div id="mtl-hist"></div></div>
  </div>

  <div data-mtl-panel="mkt" class="mtl-pane" hidden>
    <div class="card"><h2>Ordre au marché (instantané)</h2>
      <div class="grid2">
        <div class="field"><label>Symbole MT5</label><input id="mtl-sym" placeholder="EURUSD"></div>
        <div class="field"><label>Sens</label><select id="mtl-dir"><option value="buy">🟢 Achat</option><option value="sell">🔴 Vente</option></select></div>
      </div>
      <div class="grid3">
        <div class="field"><label>Volume (lots)</label><input id="mtl-vol" type="number" value="0.01" step="0.01" min="0.01"></div>
        <div class="field"><label>Stop Loss</label><input id="mtl-sl" type="number" step="any" placeholder="optionnel"></div>
        <div class="field"><label>Take Profit</label><input id="mtl-tp" type="number" step="any" placeholder="optionnel"></div>
      </div>
      <input type="hidden" id="mtl-kind" value="market"><input type="hidden" id="mtl-price" value=""><input type="hidden" id="mtl-exp" value="">
      <p class="mtl-hint">L'entrée se fait au prix du marché (bid/ask). Le symbole doit correspondre au broker (ex. EURUSD, XAUUSD, Volatility 75 Index). Un clamp de sécurité ramène SL/TP à la distance minimale du symbole.</p>
      <button class="mtl-btn" id="mtl-pre">⬅ Préremplir depuis l'analyse</button>
      <button class="mtl-btn mtl-btn-bad" style="width:100%;margin-top:6px;padding:12px;font-size:14px" id="mtl-send">🚀 Envoyer (confirmation demandée)</button>
    </div>
  </div>

  <div data-mtl-panel="pend" class="mtl-pane" hidden>
    <div class="card"><h2>Position en attente (limit / stop)</h2>
      <div class="grid2">
        <div class="field"><label>Symbole MT5</label><input id="mtl-sym2" placeholder="XAUUSD"></div>
        <div class="field"><label>Sens</label><select id="mtl-dir2"><option value="buy">🟢 Achat</option><option value="sell">🔴 Vente</option></select></div>
      </div>
      <div class="grid3">
        <div class="field"><label>Type</label><select id="mtl-kind2"><option value="limit">Limit</option><option value="stop">Stop</option></select></div>
        <div class="field"><label>Prix d'entrée</label><input id="mtl-price2" type="number" step="any"></div>
        <div class="field"><label>Volume</label><input id="mtl-vol2" type="number" value="0.01" step="0.01" min="0.01"></div>
      </div>
      <div class="grid3">
        <div class="field"><label>Stop Loss</label><input id="mtl-sl2" type="number" step="any"></div>
        <div class="field"><label>Take Profit</label><input id="mtl-tp2" type="number" step="any"></div>
        <div class="field"><label>Expiration (min)</label><input id="mtl-exp2" type="number" step="1" placeholder="GTC"></div>
      </div>
      <p class="mtl-hint">Buy limit sous le prix, sell limit au-dessus ; buy stop au-dessus, sell stop en-dessous. Le pont refuse un niveau du mauvais côté du marché.</p>
      <button class="mtl-btn mtl-btn-bad" style="width:100%;padding:12px;font-size:14px" id="mtl-send2">📌 Placer l'ordre en attente</button>
    </div>
  </div>

  <div data-mtl-panel="conn" class="mtl-pane" hidden>
    <div class="card"><h2>Identifiants du pont</h2>
      <div class="field"><label>Lien complet du pont (URL + clé)</label><input id="mtl-linkin" placeholder="https://xxxx.trycloudflare.com#clé-api" autocomplete="off"></div>
      <div class="field"><label>…ou URL du pont</label><input id="mtl-url" placeholder="https://xxxx.trycloudflare.com"></div>
      <div class="field"><label>…et clé API</label><input id="mtl-key" type="password" placeholder="clé secrète" autocomplete="off"></div>
      <div class="grid3">
        <div class="field"><label>Suivi auto (s)</label><input id="mtl-sec" type="number" min="15" max="600" step="5"></div>
        <div class="field"><label>Magic</label><input id="mtl-magic" type="number" step="1"></div>
        <div class="field"><label>Max positions</label><input id="mtl-max" type="number" step="1" min="1" max="100"></div>
      </div>
      <button class="mtl-btn" id="mtl-connect">🔗 Se connecter</button>
      <button class="mtl-btn" id="mtl-test">🧪 Tester</button>
      <button class="mtl-btn mtl-btn-bad" id="mtl-reset">↺ Réinitialiser la liaison</button>
      <p class="mtl-hint" id="mtl-info"></p>
    </div>
    <div class="card"><h2>Où trouver le lien ?</h2>
      <p class="mtl-hint">Sur le VPS, le fichier <b>C:\\smc-link\\runtime\\bridge-url.txt</b> contient le lien complet à jour (URL + #clé). Copie-la ici, ou utilise « Se connecter » depuis l'accueil du site.</p>
    </div>
  </div>`;
  }

  function bindUI() {
    const root = $('mtl-root');
    if (!root) return;
    if ($('mtl-body')) { renderConn(); return; } // déjà construit
    root.insertAdjacentHTML('afterbegin', '<style>' + CSS + '</style>' + '<div id="mtl-body">' + panelHTML() + '</div>');

    document.querySelectorAll('#mtl-tabs button').forEach(b => {
      b.onclick = () => {
        document.querySelectorAll('#mtl-tabs button').forEach(x => x.classList.toggle('on', x === b));
        document.querySelectorAll('.mtl-pane').forEach(p => { p.hidden = p.dataset.mtlPanel !== b.dataset.mtl; });
      };
    });
    const c = cfg();
    $('mtl-url').value = c.url || '';
    $('mtl-key').value = c.key || '';
    $('mtl-sec').value = c.refreshSec;
    $('mtl-magic').value = c.magic;
    $('mtl-max').value = c.maxPositions;

    $('mtl-connect').onclick = async () => {
      const raw = ($('mtl-linkin').value || '').trim();
      const url = ($('mtl-url').value || '').trim();
      const key = ($('mtl-key').value || '').trim();
      saveCfg({ refreshSec: +$('mtl-sec').value || 30, magic: +$('mtl-magic').value || 20261202, maxPositions: +$('mtl-max').value || 5 });
      try {
        const h = await MT5Link.connect(raw || url, key);
        $('mtl-linkin').value = '';
        $('mtl-url').value = cfg().url; $('mtl-key').value = cfg().key;
        toast('Connecté à ' + ((h.account && h.account.server) || 'MT5') + ' ✓', 'ok');
        startAuto();
        await refresh(true);
        $('mtl-info').textContent = 'Connecté · ' + cfg().url;
      } catch (e) {
        $('mtl-info').textContent = 'Échec : ' + (e.message || e);
        toast('Connexion impossible : ' + (e.message || e), 'err');
        renderConn();
      }
    };
    $('mtl-test').onclick = async () => {
      try {
        const r = await MT5Link.test();
        toast('Pont OK en ' + r.ms + ' ms · ' + ((r.health.account && r.health.account.server) || '') + ' ✓', 'ok');
      } catch (e) { toast('Test échoué : ' + (e.message || e), 'err'); }
    };
    $('mtl-reset').onclick = () => {
      if (!confirmDialog('Supprimer la liaison MT5 enregistrée sur cet appareil ?')) return;
      MT5Link.disconnect(); $('mtl-url').value = ''; $('mtl-key').value = ''; $('mtl-linkin').value = '';
      _acct = null; _pos = []; _ord = []; _deals = []; renderConn(); renderAccount(); renderPositions(); renderOrders(); renderHistory();
      toast('Liaison réinitialisée', 'warn');
    };
    $('mtl-refresh').onclick = () => refresh(true);
    $('mtl-send').onclick = sendOrder;
    $('mtl-send2').onclick = async () => {
      const btn = $('mtl-send2');
      if (btn.disabled) return;
      btn.disabled = true;
      const d = {
        symbol: ($('mtl-sym2').value || '').trim(), side: $('mtl-dir2').value, kind: $('mtl-kind2').value,
        volume: +$('mtl-vol2').value || 0, price: +$('mtl-price2').value || 0,
        sl: +$('mtl-sl2').value || 0, tp: +$('mtl-tp2').value || 0,
        expiryMin: +$('mtl-exp2').value || 0, comment: 'SMC Web Pending',
      };
      try {
        if (!d.symbol) return toast('Symbole requis', 'warn');
        if (!(d.price > 0)) return toast('Prix d\'entrée requis', 'warn');
        if (!(d.volume > 0)) return toast('Volume invalide', 'warn');
        if (!confirmDialog('Placer un ordre ' + d.kind.toUpperCase() + ' ' + d.side.toUpperCase() + '\n\n' + d.symbol + ' @ ' + d.price + ' — ' + d.volume + ' lot\nSL : ' + (d.sl || 'aucun') + ' · TP : ' + (d.tp || 'aucun'))) return;
        const r = await MT5Link.pending(d);
        showResult(r, 'Ordre en attente placé ✓');
      } catch (e) { toast(e.message || String(e), 'err'); }
      finally { btn.disabled = false; await refresh(true); }
    };
    $('mtl-pre').onclick = () => {
      const a = window.lastAnalysis;
      if (!a) return toast('Lance d\'abord une analyse', 'warn');
      if (a.signal === 'ATTENDRE') return toast('Signal ATTENDRE : rien de fiable à préremplir', 'warn');
      $('mtl-sym').value = String(a.sym || '').replace('/', '');
      $('mtl-dir').value = a.signal === 'VENTE' ? 'sell' : 'buy';
      if (a.lv) {
        if (a.lv.sl) $('mtl-sl').value = a.lv.sl;
        if (a.lv.tp) $('mtl-tp').value = a.lv.tp;
      }
      toast('Champs préremplis : vérifie le prix avant d\'envoyer');
    };

    root.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-act]');
      if (!b || b.disabled) return;
      ev.preventDefault();
      b.disabled = true;
      act(b.dataset.act, b).finally(() => { b.disabled = false; });
    });

    renderConn(); renderAccount(); renderPositions(); renderOrders(); renderHistory();
  }

  /* ───────────────────────── Boucle de suivi ───────────────────────── */
  function startAuto() {
    if (!mt5Enabled()) {
      if (_timer) clearInterval(_timer);
      if (_followTimer) clearInterval(_followTimer);
      return;
    }
    if (_timer) clearInterval(_timer);
    const sec = cfg().refreshSec || 30;
    _timer = setInterval(() => { if (document.visibilityState !== 'hidden') refresh(false); }, sec * 1000);
    if (_followTimer) clearInterval(_followTimer);
    _followTimer = setInterval(followTick, Math.max(20, sec) * 1000);
  }

  function neutralizeLegacy() {
    // Le site d'origine contient encore : initMT5() (ancien panneau), mtRefresh(),
    // mtOrder(), mtTrack() (suivi ancien format bridge). On les neutralise ICI,
    // à l'exécution, car le client est chargé AVANT le script principal du site.
    window.initMT5 = function () { };
    window.mtRefresh = async function () { await refresh(false); };
    window.mtOrder = async function () { toast('Utilise le panneau MT5 (onglets Achat/Vente)', 'warn'); };
    // Suivi ancien format : le client assure lui-même le suivi (snapshot). On garde
    // mtTrack inactif pour ne jamais écrire de faux résultats dans le journal.
    window.mtTrack = async function () { };
    if (window.MT && typeof window.MT === 'object') {
      // IMPORTANT : window.MT === MTCompat (voir export ci-dessous). Il ne faut
      // SURTOUT PAS réassigner window.MT.call = wrapper : ce wrapper remplacerait
      // MTCompat.call lui-même et s'appellerait en boucle (Maximum call stack).
      // MTCompat.cfg/call sont déjà corrects : on ne fait rien ici.
    }
  }

  /* ───────────────────────── Export global ───────────────────────── */
  window.MT5Link = MT5Link;
  window.MT = MTCompat; // compatibilité avec le code du site (MT.call, MT.cfg…)
  window.mtlRefresh = refresh;
  window.mtlSendOrder = sendOrder;
  window.mtlBindUI = bindUI;
  window.mtlConfigured = configured;

  /* ───────────────────────── Démarrage ───────────────────────── */
  function boot() {
    try { migrate(); } catch (e) { }
    if ($('mtl-root')) bindUI();
    // Le panneau MT5 d'origine (ancienne liaison) est retiré dynamiquement s'il existe
    const legacy = document.getElementById('p-mt5');
    if (legacy && !$('mtl-root')) {
      legacy.innerHTML = '';
      const wrap = document.createElement('div');
      wrap.id = 'mtl-root';
      legacy.appendChild(wrap);
      bindUI();
    }
    renderConn();
    if (configured() && mt5Enabled()) {
      refresh(false).then(() => startAuto());
    }
    // Compatibilité : réaffiche quand l'utilisateur ouvre l'onglet MT5
    document.addEventListener('click', (ev) => {
      const b = ev.target.closest('nav button[data-p="mt5"]');
      if (b) setTimeout(() => { renderConn(); refresh(false); }, 60);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  // Neutralisation immédiate des fonctions mortes du site (ancien panneau MT5,
  // ancien envoi direct, ancien suivi). Les déclarations `function` du site sont
  // ensuite réassignables : le second script les remplace par nos versions.
  neutralizeLegacy();
})();
