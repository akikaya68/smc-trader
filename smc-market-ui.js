/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · MARKET SCANNER UI  (dépend de smc-market.js)
   Panneau : portée (marché / familles / sélection), intervalle, options = Analyse,
   filtre de volatilité / week-end, envoi MT5 (marché ou limit), journal MT5,
   rapports journalier et hebdomadaire.
   Chargé APRÈS le script principal du site.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  /* Filet de sécurité : si le script principal s'est arrêté en cours d'init()
     (une erreur dans un handler coupe les lignes suivantes), plusieurs boutons
     n'ont aucun écouteur. On les rebranche ici vers les fonctions globales du site. */
  function rebindOrphans() {
    const bind = (id, fn) => {
      const el = document.getElementById(id);
      if (!el || typeof fn !== 'function') return false;
      // un bouton "orphelin" n'a ni onclick ni listener détectable : on (re)lie sans risque
      el.onclick = (ev) => { try { fn(ev); } catch (e) { console.error(id, e); if (window.toast) window.toast(id + ' : ' + e.message, 'err'); } };
      return true;
    };
    // Analyse / réglages / journal
    bind('analyze', () => window.runAnalysis && window.runAnalysis());
    bind('q-save', () => {
      const v = {
        maxRR: +document.getElementById('q-maxrr').value || 5.1,
        minStop: +document.getElementById('q-minstop').value || 0,
        maxStop: +document.getElementById('q-maxstop').value || 3,
      };
      localStorage.setItem('smc_quality', JSON.stringify(v));
      if (window.toast) window.toast('Filtres enregistrés ✓');
    });
    bind('gr-save', () => {
      const v = {
        risk: +document.getElementById('gr-risk').value || 1,
        dailyMaxPct: +document.getElementById('gr-daily').value || 2,
      };
      localStorage.setItem('smc_risk', JSON.stringify(v));
      if (window.toast) window.toast('Gestion du risque enregistrée ✓');
    });
    bind('sync', () => window.syncPrices && window.syncPrices());
    bind('new-trade', () => { const f = document.getElementById('form'); if (f) f.hidden = !f.hidden; });
    bind('f-cancel', () => { const f = document.getElementById('form'); if (f) f.hidden = true; });
    bind('f-save', () => window.saveForm && window.saveForm());
    bind('save-an', () => {
      if (!window.lastAnalysis) return window.toast && window.toast('Aucune analyse', 'warn');
      const h = JSON.parse(localStorage.getItem('smc_history') || '[]');
      h.unshift(window.lastAnalysis);
      localStorage.setItem('smc_history', JSON.stringify(h.slice(0, 100)));
      window.toast && window.toast('Analyse sauvegardée ✓');
    });
    bind('an-send', () => window.anSend && window.anSend());
  }

  function build() {
    // désactiver l'ancien scanner (il partage les identifiants sc-*) : le marché est géré par SMC_MARKET
    const legacy = document.getElementById('sc-toggle');
    if (legacy) { legacy.disabled = true; legacy.textContent = 'Remplacé par le scan du marché'; }
    const host = $('p-scan');
    if (!host || $('mk-scan-card')) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'mk-scan-card';
    card.innerHTML = `
      <h2>Scan du marché (Marketplace Scanner)</h2>
      <div class="grid3">
        <div class="field"><label for="mk-mode">Portée</label>
          <select id="mk-mode">
            <option value="market">Tout le marché</option>
            <option value="families">Par famille</option>
            <option value="selection">Ma sélection</option>
          </select></div>
        <div class="field"><label for="mk-every">Intervalle</label>
          <select id="mk-every"><option value="5">5 min</option><option value="15" selected>15 min</option><option value="30">30 min</option><option value="60">60 min</option></select></div>
        <div class="field"><label for="mk-mtf">Timeframes (comme Analyse)</label>
          <select id="mk-mtf"><option value="h4h1">H4 + H1</option><option value="h1m15" selected>H1 + M15</option><option value="h1m15m5">H1 + M15 + M5</option><option value="h4h1m5">H4 + H1 + M5</option></select></div>
      </div>
      <div id="mk-families-wrap" class="field" hidden><label>Familles</label><div class="groups" id="mk-families"></div></div>
      <div id="mk-select-wrap" class="field" hidden><label>Sélection de paires</label>
        <input id="mk-search" placeholder="filtrer (ex. EUR, Volatility, Gold)">
        <div class="groups" id="mk-symbols" style="max-height:240px;overflow:auto"></div>
        <button class="btn" id="mk-sel-all">Tout</button><button class="btn" id="mk-sel-none">Rien</button></div>
      <div class="grid2">
        <div class="field"><label for="mk-rr">R/R minimum</label><input id="mk-rr" type="number" value="2" min="0.5" step="0.1"></div>
        <div class="field"><label for="mk-conf">Confiance minimum (%)</label><input id="mk-conf" type="number" value="55" min="30" max="95" step="1"></div>
      </div>
      <div class="grid2">
        <div class="field"><label for="mk-auto">Envoi MT5</label>
          <select id="mk-auto"><option value="journal">Journal seulement (alertes)</option><option value="both" selected>Journal + MT5</option></select></div>
        <div class="field"><label for="mk-entry">Type d'entrée</label>
          <select id="mk-entry"><option value="market" selected>Position instantanée</option><option value="limit">Position en attente (limit)</option></select></div>
      </div>
      <div class="grid3">
        <div class="field"><label for="mk-max">Positions MT5 max</label><input id="mk-max" type="number" value="3" min="1" max="50" step="1"></div>
        <div class="field"><label for="mk-vol">Volume (si calcul impossible)</label><input id="mk-vol" type="number" value="0.01" min="0.01" step="0.01"></div>
        <div class="field"><label for="mk-scope">Limite par scan</label><input id="mk-scope" type="number" value="120" min="5" step="5"></div>
      </div>
      <div class="grid2">
        <label class="chip"><input type="checkbox" id="mk-atr"> Exiger une volatilité minimale</label>
        <label class="chip"><input type="checkbox" id="mk-week"> Week-ends fermés</label>
      </div>
      <div class="hint" id="mk-market-count" style="margin:6px 0"></div>
      <button class="btn primary" id="mk-toggle">▶️ Démarrer le scan du marché</button>
      <button class="btn" id="mk-once">🎯 Scanner maintenant</button>
      <p class="hint" id="mk-state">Inactif</p>
      <p class="hint">Chaque 15 min : tout le marché (ou familles / sélection), mêmes règles que l'onglet Analyse. Les signaux valides entrent au journal et, si choisi, partent vers MT5 en position instantanée ou en attente. Filtres anti-bruit : confiance, R/R, volatilité, week-end.</p>
    `;
    host.insertBefore(card, host.firstChild);

    const cardJ = document.createElement('div');
    cardJ.className = 'card';
    cardJ.id = 'mk-journal-card';
    cardJ.innerHTML = `<h2>Journal MT5 (temps réel)</h2>
      <div id="mk-journal"><div class="empty">Non synchronisé</div></div>
      <button class="btn" id="mk-sync">🔄 Synchroniser maintenant</button>`;
    host.appendChild(cardJ);

    const cardR = document.createElement('div');
    cardR.className = 'card';
    cardR.id = 'mk-report-card';
    cardR.innerHTML = `<h2>Rapports</h2>
      <p class="hint">Journalier : <b>19 h 01</b> · Hebdomadaire : <b>dimanche 19 h 00</b> (horloge du VPS, Telegram + notification).</p>
      <button class="btn" id="mk-rep-d">📅 Rapport journalier maintenant</button>
      <button class="btn" id="mk-rep-w">🗓️ Rapport hebdomadaire maintenant</button>
      <pre id="mk-report" style="white-space:pre-wrap;font:12px ui-monospace,monospace;background:var(--card2);border-radius:8px;padding:8px;max-height:260px;overflow:auto;margin-top:8px"></pre>`;
    host.appendChild(cardR);

    // piège : les anciens boutons du panneau peuvent réécrire leurs champs
    wire();
  }

  function wire() {
    const M = window.SMC_MARKET;
    if (!M) return;
    const cfg = M.cfg();
    const set = (id, v) => { const e = $(id); if (e) e.value = v; };
    set('mk-mode', cfg.mode); set('mk-every', cfg.every); set('mk-mtf', cfg.mtf);
    set('mk-rr', cfg.rr); set('mk-conf', cfg.conf); set('mk-auto', cfg.auto);
    set('mk-entry', cfg.entry); set('mk-max', cfg.maxPos); set('mk-vol', cfg.vol); set('mk-scope', cfg.scopeLimit);
    $('mk-atr').checked = !!cfg.filterATR; $('mk-week').checked = !!cfg.weekdaysOnly;

    const toggleBlocks = () => {
      $('mk-families-wrap').hidden = $('mk-mode').value !== 'families';
      $('mk-select-wrap').hidden = $('mk-mode').value !== 'selection';
    };
    toggleBlocks();
    $('mk-mode').onchange = () => { toggleBlocks(); if ($('mk-mode').value === 'selection') renderSymbols(); M.saveCfg(read()); };
    ['mk-every', 'mk-mtf', 'mk-rr', 'mk-conf', 'mk-auto', 'mk-entry', 'mk-max', 'mk-vol', 'mk-scope'].forEach((id) => {
      $(id).onchange = () => { M.saveCfg(read()); };
    });
    ['mk-atr', 'mk-week'].forEach((id) => { $(id).onchange = () => { M.saveCfg(read()); }; });

    $('mk-families').onchange = () => {
      const fams = [...document.querySelectorAll('.mk-fam:checked')].map((c) => c.value);
      M.saveCfg({ families: fams });
    };
    $('mk-search').oninput = () => renderSymbols();
    $('mk-sel-all').onclick = () => { document.querySelectorAll('.mk-sym').forEach((c) => { c.checked = true; }); saveSelection(); };
    $('mk-sel-none').onclick = () => { document.querySelectorAll('.mk-sym').forEach((c) => { c.checked = false; }); saveSelection(); };
    $('mk-symbols').onchange = saveSelection;

    $('mk-toggle').onclick = () => {
      if (M.running()) { M.stop(); $('mk-toggle').textContent = '▶️ Démarrer le scan du marché'; }
      else { M.start(); $('mk-toggle').textContent = '⏹ Arrêter le scan'; }
    };
    $('mk-once').onclick = () => { M.saveCfg(read()); M.scanOnce(); };
    $('mk-sync').onclick = async () => {
      const r = await M.syncJournal();
      renderJournal(r && r.data ? r : M.journal());
    };
    $('mk-rep-d').onclick = () => M.reportNow('jour');
    $('mk-rep-w').onclick = () => M.reportNow('hebdo');

    // premier chargement du marché → familles + sélection
    M.loadMarket(false).then(() => { fillFamilies(); renderSymbols(); M.paint(); }).catch(() => { });
  }

  function read() {
    return {
      mode: $('mk-mode').value, every: +$('mk-every').value, mtf: $('mk-mtf').value,
      rr: +$('mk-rr').value || 2, conf: +$('mk-conf').value || 55,
      auto: $('mk-auto').value, entry: $('mk-entry').value,
      maxPos: +$('mk-max').value || 3, vol: +$('mk-vol').value || 0.01,
      scopeLimit: +$('mk-scope').value || 120,
      filterATR: $('mk-atr').checked, weekdaysOnly: $('mk-week').checked,
      families: [...document.querySelectorAll('.mk-fam:checked')].map((c) => c.value),
    };
  }

  function fillFamilies() {
    const M = window.SMC_MARKET, box = $('mk-families');
    if (!M || !box) return;
    const list = (M.state && null) || null;
    M.loadMarket(false).then((all) => {
      const groups = M.byFamily(all);
      const cfg = M.cfg();
      const order = ['Forex', 'Métaux', 'Crypto', 'Indices US', 'Indices Europe', 'Matières premières', 'Synthétiques', 'Autres'];
      box.innerHTML = order.filter((f) => groups[f]).map((f) =>
        `<label class="chip"><input type="checkbox" class="mk-fam" value="${esc(f)}" ${(cfg.families || []).includes(f) ? 'checked' : ''}> ${esc(f)} (${groups[f].length})</label>`).join('');
    }).catch(() => { });
    void list;
  }

  function renderSymbols() {
    const M = window.SMC_MARKET, box = $('mk-symbols');
    if (!M || !box) return;
    const q = ($('mk-search').value || '').toLowerCase();
    M.loadMarket(false).then((all) => {
      const groups = M.byFamily(all);
      const sel = new Set(M.cfg().symbols || []);
      const order = ['Forex', 'Métaux', 'Crypto', 'Indices US', 'Indices Europe', 'Matières premières', 'Synthétiques', 'Autres'];
      box.innerHTML = order.filter((f) => groups[f]).map((f) => {
        const items = groups[f].filter((s) => !q || s.name.toLowerCase().includes(q));
        if (!items.length) return '';
        return `<div class="group-cat"><div class="group-cat-title">${esc(f)} <button class="btn mk-fam-all" data-fam="${esc(f)}">tout</button></div><div class="group-items">` +
          items.map((s) => `<label class="group-item"><input type="checkbox" class="mk-sym" value="${esc(s.name)}" ${sel.has(s.name) ? 'checked' : ''}> ${esc(s.name)}</label>`).join('') + '</div></div>';
      }).join('');
      box.querySelectorAll('.mk-fam-all').forEach((b) => {
        b.onclick = () => {
          const fam = b.dataset.fam;
          const cbs = [...box.querySelectorAll('.group-cat')].filter((g) => g.querySelector('.group-cat-title').textContent.startsWith(fam))[0];
          if (!cbs) return;
          const list = [...cbs.querySelectorAll('.mk-sym')];
          const allOn = list.every((c) => c.checked);
          list.forEach((c) => { c.checked = !allOn; });
          saveSelection();
        };
      });
    }).catch(() => { });
  }
  function saveSelection() {
    const sel = [...document.querySelectorAll('.mk-sym:checked')].map((c) => c.value);
    if (window.SMC_MARKET) window.SMC_MARKET.saveCfg({ symbols: sel });
  }

  function renderJournal(data) {
    const box = $('mk-journal'); if (!box) return;
    const j = (data && data.positions) ? data : (window.SMC_MARKET ? window.SMC_MARKET.journal() : {});
    if (!j || (!j.positions && !j.orders)) { box.innerHTML = '<div class="empty">Non synchronisé</div>'; return; }
    const acc = j.account || {};
    const pos = (j.positions || []).map((p) => `<div class="row"><span>${esc(p.symbol)} · ${p.volume} lot ${p.type === 'BUY' ? '🟢' : '🔴'}</span><span class="mono ${p.profit >= 0 ? 'up' : 'down'}">${(p.profit >= 0 ? '+' : '') + (+p.profit).toFixed(2)}</span></div>`).join('');
    const ord = (j.orders || []).map((o) => `<div class="row"><span>⏳ ${esc(o.symbol)} · ${o.type}</span><span class="mono">${o.price}</span></div>`).join('');
    const closed = (j.deals || []).filter((d) => d.entry === 1).slice(-8).reverse().map((d) =>
      `<div class="row"><span>${esc(d.symbol)} · ${(d.reason || '').toUpperCase()}</span><span class="mono ${d.profit >= 0 ? 'up' : 'down'}">${(d.profit >= 0 ? '+' : '') + (+d.profit).toFixed(2)}</span></div>`).join('');
    box.innerHTML = `<div class="hint">Compte ${esc(acc.login || '—')} · ${esc(acc.server || '')} · solde ${acc.balance != null ? acc.balance.toFixed(2) : '—'} · maj ${new Date(j.updatedAt || Date.now()).toLocaleTimeString('fr-FR')}</div>` +
      (pos || '<div class="empty">Aucune position MT5</div>') + (ord ? '<h2 style="margin-top:10px">En attente</h2>' + ord : '') +
      (closed ? '<h2 style="margin-top:10px">Dernières clôtures</h2>' + closed : '');
  }

  ready(function () {
    build();
    rebindOrphans();
    // resynchronisation douce toutes les 60 s quand l'onglet Scan est ouvert
    setInterval(async () => {
      if (!window.SMC_MARKET) return;
      if (!document.getElementById('p-scan') || !document.getElementById('p-scan').classList.contains('on')) return;
      const r = await window.SMC_MARKET.syncJournal();
      if (r && r.data) renderJournal(r);
    }, 60000);
    if (window.SMC_MARKET) window.SMC_MARKET.paint();
  });
})();
