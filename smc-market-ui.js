/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · MARKET SCANNER UI  (dépend de smc-market.js)
   Panneau : portée (marché / familles / sélection), intervalle, options = Analyse,
   filtre de volatilité / week-end, rapports journalier et hebdomadaire.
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
        <div class="field"><label for="mk-scanmode">Mode de scan</label>
          <select id="mk-scanmode"><option value="cascade" selected>🌐 Cascade 3 styles</option><option value="classic">Classique (1 réglage TF)</option></select></div>
      </div>
      <div class="grid3">
        <div class="field" id="mk-mtf-wrap"><label for="mk-mtf">Timeframes (mode classique)</label>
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
      <p class="hint"><b>🌐 Cascade 3 styles</b> (par défaut) : chaque actif scanné est analysé dans les 3 styles — Tendance de fond (D1+H4+H1) → Intraday (H1+M15) → Scalping (H1+M15+M5) — avec les mêmes seuils que le scan (confiance, R/R). Les doublons entre styles sont fusionnés (type de trade listé, meilleurs niveaux) et les conflits de sens éliminés. L'envoi Telegram suit les mêmes règles que la cascade : corrélation + garde-fou IA, avec le type de trade. Mode « Classique » : un seul réglage de timeframes, comme avant. La cascade est plus lente (5 TF par actif) : réduis la limite par scan si besoin.</p>
    `;
    host.insertBefore(card, host.firstChild);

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
    set('mk-scanmode', cfg.scanMode || 'cascade');
    set('mk-rr', cfg.rr); set('mk-conf', cfg.conf); set('mk-scope', cfg.scopeLimit);
    $('mk-atr').checked = !!cfg.filterATR; $('mk-week').checked = !!cfg.weekdaysOnly;

    const toggleBlocks = () => {
      $('mk-families-wrap').hidden = $('mk-mode').value !== 'families';
      $('mk-select-wrap').hidden = $('mk-mode').value !== 'selection';
      const mtfWrap = $('mk-mtf-wrap');
      if (mtfWrap) mtfWrap.hidden = ($('mk-scanmode').value || 'cascade') !== 'classic';
    };
    toggleBlocks();
    $('mk-mode').onchange = () => { toggleBlocks(); if ($('mk-mode').value === 'selection') renderSymbols(); M.saveCfg(read()); };
    $('mk-scanmode').onchange = () => { toggleBlocks(); M.saveCfg(read()); };
    ['mk-every', 'mk-mtf', 'mk-rr', 'mk-conf', 'mk-scope'].forEach((id) => {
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
    $('mk-rep-d').onclick = () => M.reportNow('jour');
    $('mk-rep-w').onclick = () => M.reportNow('hebdo');

    // premier chargement du marché → familles + sélection
    M.loadMarket(false).then(() => { fillFamilies(); renderSymbols(); M.paint(); }).catch(() => { });
  }

  function read() {
    return {
      mode: $('mk-mode').value, every: +$('mk-every').value, mtf: $('mk-mtf').value,
      scanMode: $('mk-scanmode') ? $('mk-scanmode').value : 'cascade',
      rr: +$('mk-rr').value || 2, conf: +$('mk-conf').value || 55,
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

  ready(function () {
    build();
    rebindOrphans();
    if (window.SMC_MARKET) window.SMC_MARKET.paint();
  });
})();
