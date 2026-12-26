/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · CALENDRIER ÉCO (fondamental)
   ---------------------------------------------------------------------------
   Demandé pour mélanger l'analyse TECHNIQUE (SMC) au FONDAMENTAL : avant
   d'entrer, savoir si une annonce à fort impact (taux, CPI, NFP…) arrive
   sur les devises de l'instrument.

   SOURCE : flux public hebdomadaire ForexFactory (faireconomy.media),
   sans clé API. Le navigateur ne peut PAS le lire directement (l'hôte
   n'envoie pas d'en-tête CORS) → on passe par TON pont Welltrade
   (backend /api/news, CORS déjà configuré pour la PWA), qui le relaie
   avec un cache de 30 minutes. Le flux direct est tenté en secours.

   HONNÊTETÉ : si aucun relais n'est joignable, la carte le dit — elle
   n'invente jamais d'événements. Aucune donnée personnelle n'est envoyée :
   le pont ne reçoit que des devises (EUR, USD…).

   API : window.SMC_NEWS { currenciesOf, upcoming, render, refresh, state }
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_NEWS) return;

  const LS_KEY = 'smc_news_cache';
  const TTL = 30 * 60 * 1000;

  /* « EUR/USD » → ['EUR','USD'] ; « FX Vol 20 » → [] (synthétique : pas de devises) ;
     « XAU/USD » → ['XAU','USD'] (l'or n'a pas d'annonces propres : USD pilote). */
  function currenciesOf(symbol) {
    const m = String(symbol || '').toUpperCase().match(/\b([A-Z]{3})\/([A-Z]{3})\b/);
    if (!m) return [];
    const out = [m[1], m[2]];
    if (out.includes('XAU') || out.includes('XAG')) return out.filter((c) => c !== 'XAU' && c !== 'XAG');
    return out;
  }

  function state() {
    try { return JSON.parse(localStorage.getItem(LS_KEY)) || {}; } catch (e) { return {}; }
  }
  function saveState(st) { try { localStorage.setItem(LS_KEY, JSON.stringify(st)); } catch (e) { } }

  /* Événements À VENIR seulement, triés, limités. */
  function upcoming(evs, now) {
    now = now == null ? Date.now() : now;
    const list = (evs || []).filter((e) => e && e.date && Date.parse(e.date) >= now - 30 * 60 * 1000);
    list.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    return list;
  }

  function bridgeUrl() {
    try {
      const auto = localStorage.getItem('smc_wt_url_auto');
      const saved = localStorage.getItem('smc_wt_url');
      return String(auto || saved || '').trim().replace(/\/+$/, '');
    } catch (e) { return ''; }
  }

  async function loadEvents(opts) {
    opts = opts || {};
    const cached = state();
    if (!opts.force && cached.at && cached.events && Date.now() - cached.at < TTL) {
      return { events: cached.events, from: 'cache' };
    }
    const base = bridgeUrl();
    if (base) {
      try {
        const r = await fetch(base + '/api/news?limit=200', { mode: 'cors' });
        if (r.ok) {
          const body = await r.json();
          if (body && Array.isArray(body.events)) {
            saveState({ at: Date.now(), events: body.events, via: 'pont' });
            return { events: body.events, from: 'pont' };
          }
        }
      } catch (e) { /* pont injoignable : on tente le direct */ }
    }
    const r = await fetch('https://nfs.faireconomy.media/ff_calendar_thisweek.json');
    if (!r.ok) throw new Error('flux HTTP ' + r.status);
    const raw = await r.json();
    if (!Array.isArray(raw)) throw new Error('flux inattendu');
    const evs = raw.map((e) => ({
      title: String(e.title || '').slice(0, 120),
      country: String(e.country || '').slice(0, 4).toUpperCase(),
      date: String(e.date || ''),
      impact: String(e.impact || 'Low'),
      forecast: String(e.forecast || ''),
      previous: String(e.previous || ''),
    })).filter((e) => e.title && e.date);
    saveState({ at: Date.now(), events: evs, via: 'direct' });
    return { events: evs, from: 'direct' };
  }

  const IMPACT = {
    High: { dot: '🔴', label: 'fort' },
    Medium: { dot: '🟠', label: 'moyen' },
    Low: { dot: '🟡', label: 'faible' },
    Holiday: { dot: '⚪', label: 'férié' },
  };

  function countdown(ms) {
    if (ms <= 0) return 'imminent';
    const m = Math.round(ms / 60000);
    if (m < 60) return 'dans ' + m + ' min';
    const h = Math.floor(m / 60), mm = m % 60;
    if (h < 48) return 'dans ' + h + ' h' + (mm ? ' ' + mm + ' min' : '');
    return 'dans ' + Math.round(h / 24) + ' j';
  }

  function renderRows(evs, now) {
    return evs.slice(0, 12).map((e) => {
      const im = IMPACT[e.impact] || IMPACT.Low;
      const dt = new Date(Date.parse(e.date));
      const local = dt.toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
      return '<tr><th>' + im.dot + ' ' + e.country + '</th><td>' + e.title +
        (e.forecast ? ' <small>(prév. ' + e.forecast + ' · préc. ' + (e.previous || '—') + ')</small>' : '') +
        '</td><td>' + local + '</td><td>' + countdown(Date.parse(e.date) - now) + '</td></tr>';
    }).join('');
  }

  async function refresh(outSel, symbol) {
    const out = typeof outSel === 'string' ? document.getElementById(outSel) : outSel;
    if (!out) return;
    out.innerHTML = '<div class="empty">Chargement du calendrier…</div>';
    try {
      const { events: evs, from } = await loadEvents();
      const cur = currenciesOf(symbol);
      const now = Date.now();
      const next = upcoming(cur.length ? evs.filter((e) => cur.includes(e.country)) : evs, now);
      const hi = next.filter((e) => e.impact === 'High');
      const head = cur.length
        ? 'Devises suivies : <b>' + cur.join(' + ') + '</b>' + (next.length ? ' · ' + next.length + ' événement(s) à venir' : ' · rien à venir cette semaine')
        : 'Synthétique : pas de devises — <b>tous</b> les événements à fort impact sont listés';
      const warn = hi.length && hi[0] && (Date.parse(hi[0].date) - now) < 2 * 3600 * 1000
        ? '<p class="hint" style="color:var(--red,#ef4444)">⚠️ Annonce à fort impact ' + countdown(Date.parse(hi[0].date)) + ' — les spreads et les slippages explosent autour des annonces : serre tes règles.</p>'
        : '';
      out.innerHTML = '<p class="hint" style="margin:4px 0">' + head + ' · via ' + (from === 'pont' ? 'ton pont' : 'flux direct') + '</p>' + warn +
        (next.length
          ? '<div class="scroll"><table class="tbl"><tr><th>Devise</th><th>Annonce</th><th>Heure locale</th><th>Quand</th></tr>' + renderRows(next, now) + '</table></div>'
          : '<div class="empty">Aucun événement à venir dans le flux de la semaine.</div>') +
        '<p class="hint">Fondamental = contexte, pas un signal. Le calendrier ne dit jamais quand entrer — il dit quand faire attention.</p>';
    } catch (e) {
      out.innerHTML = '<div class="empty">⛔ Calendrier indisponible (' + (e && e.message ? e.message : e) +
        '). Lance ton pont PC (bouton 🖥️ dans Réglages) — le flux éco passe par lui, le navigateur ne peut pas lire le flux directement.</div>';
    }
  }

  function injectCard() {
    if (typeof document === 'undefined' || document.getElementById('news-card')) return;
    const panel = document.getElementById('p-analyze');
    if (!panel) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'news-card';
    card.innerHTML = `
      <h2>📅 Fondamental — calendrier éco de la semaine</h2>
      <p class="hint">Les annonces à fort impact (taux, CPI, NFP…) déplacent les prix bien plus qu'un setup SMC. Cette carte mélange le fondamental à ton analyse technique : événements à venir pour les devises de l'instrument analysé, avec compte à rebours.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" id="news-run">📅 Voir les annonces à venir</button></div>
      <div id="news-out" style="margin-top:8px"><div class="empty">Clique pour charger la semaine (relais par ton pont, cache 30 min).</div></div>`;
    panel.insertBefore(card, panel.firstChild);
    document.getElementById('news-run').addEventListener('click', () => {
      const sym = (document.getElementById('symbol') || {}).value || '';
      refresh('news-out', sym);
    });
  }

  function boot() {
    if (typeof document === 'undefined') return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }
  boot();

  W.SMC_NEWS = { currenciesOf, upcoming, countdown, loadEvents, refresh, state };
  console.info('[SMC] calendrier éco : fondamental relais pont (cache 30 min), direct en secours');
})();
