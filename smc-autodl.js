/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · TÉLÉCHARGEMENT AUTOMATIQUE DES BOUGIES
   ---------------------------------------------------------------------------
   Zéro clic : au démarrage puis à intervalle régulier (30 min par défaut),
   chaque série suivie est vérifiée :
   - absente      → téléchargement complet (pont Welltrade ou WebSocket Deriv) ;
   - périmée      → SEULEMENT le manque (estimation + marge), fusion incrémentale ;
   - à jour       → rien (aucune requête inutile).
   Chaque série modifiée est ensuite poussée automatiquement vers Supabase
   (SMC_CLOUD_DATASET.push) — non connecté : tout reste local, sans erreur.

   Séries suivies : tout le jeu figé existant (smc-dataset.js) + l'instrument
   actif de l'onglet Analyse. Le stock local vide est de toute façon restauré
   automatiquement depuis le cloud au démarrage (synchronisation #74).

   API : window.SMC_AUTODL
     cfg(), setCfg(patch)          -> réglages {enabled, intervalMin, count}
     watched()                     -> symboles suivis
     plan(sym, tf, now)            -> {why:'missing'|'stale'|'fresh', count}
     tick(opts?)                   -> un passage complet (retour du bilan)
     status()                      -> {running, lastRun, lastResult}
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_AUTODL) return;

  const CFG_KEY = 'smc_autodl';
  const TFS = ['D1', 'H4', 'H1', 'M15', 'M5'];
  const TF_SEC = { M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400 };
  const MIN_FETCH = 150;
  const GAP_MS = 350;
  const DEFAULTS = { enabled: true, intervalMin: 30, count: 2000, period: '', symbols: [] };

  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  };

  function cfg() { return Object.assign({}, DEFAULTS, ls.get(CFG_KEY, {}) || {}); }
  function setCfg(patch) {
    const c = Object.assign(cfg(), patch || {});
    c.intervalMin = Math.max(5, Math.min(240, +c.intervalMin || 30));
    c.count = Math.max(200, Math.min(5000, +c.count || 2000));
    c.symbols = Array.isArray(c.symbols) ? c.symbols.map(String).filter(Boolean).slice(0, 50) : [];
    ls.set(CFG_KEY, c);
    schedule();
    render();
    return c;
  }

  /* Séries suivies : instruments épinglés (cfg.symbols) + jeu figé existant
     + instrument actif de l'Analyse. */
  function watched() {
    const syms = new Set();
    for (const s of (cfg().symbols || [])) if (s) syms.add(String(s));
    try { for (const s of W.SMC_DATASET.stats()) { const i = s.key.lastIndexOf('|'); if (i > 0) syms.add(s.key.slice(0, i)); } } catch (e) { }
    try {
      const el = typeof document !== 'undefined' && document.getElementById('symbol');
      const v = el && (el.value || (el.options && el.options[0] && el.options[0].value));
      if (v) syms.add(v);
    } catch (e) { }
    return [...syms];
  }

  /* Décision par série : la fraîcheur attendue est proportionnelle au TF
     (on ne re-télécharge que si ~3 bougies ou plus manquent).
     Historique voulu : champ libre — période (« 6 mois », « 2 ans »…) ou
     nombre de bougies — converti par TF (smc-period.js). */
  function wanted(sym, tf) {
    const c = cfg();
    if (W.SMC_PERIOD) return W.SMC_PERIOD.barsFor(c.period, tf, c.count);
    return Math.max(200, Math.min(5000, +c.count || 2000));
  }
  function plan(sym, tf, now) {
    const c = cfg();
    if (!W.SMC_DATASET || !W.SMC_DATASET.has(sym, tf)) return { why: 'missing', count: wanted(sym, tf) };
    const arr = W.SMC_DATASET.load(sym, tf) || [];
    const last = arr.length ? +arr[arr.length - 1].time : 0;
    if (!last) return { why: 'missing', count: wanted(sym, tf) };
    const missing = Math.ceil((now - last * 1000) / 1000 / (TF_SEC[tf] || 3600));
    if (missing < 3) return { why: 'fresh', count: 0 };
    return { why: 'stale', count: Math.max(MIN_FETCH, Math.min(5000, missing + 60)) };
  }

  let running = false, lastRun = null, lastResult = null, timer = null;

  async function tick(opts) {
    opts = opts || {};
    if (running) return null;
    if (!W.SMC_DATASET || typeof W.getCandles !== 'function') return null;
    if (!cfg().enabled && !opts.force) return null;
    const syms = watched();
    if (!syms.length) return null;
    running = true;
    try {
      const now = Date.now(), changed = [], lines = [];
      for (const sym of syms) {
        for (const tf of TFS) {
          const p = plan(sym, tf, now);
          if (p.why === 'fresh') continue;
          try {
            const res = await W.SMC_DATASET.freeze([sym], tf, p.count);
            const r = res && res[0];
            if (r && r.ok) {
              changed.push(sym + '|' + tf);
              lines.push(sym + ' ' + tf + ' : +' + r.added + ' bougie(s) (total ' + r.count + ')');
            } else if (r && r.why) {
              lines.push(sym + ' ' + tf + ' : échec — ' + r.why);
            }
          } catch (e) { lines.push(sym + ' ' + tf + ' : échec — ' + ((e && e.message) || e)); }
          if (GAP_MS) await new Promise((r2) => setTimeout(r2, GAP_MS));
        }
      }
      let cloud = null;
      if (changed.length && W.SMC_CLOUD_DATASET && typeof W.SMC_CLOUD_DATASET.push === 'function') {
        try {
          const r = await W.SMC_CLOUD_DATASET.push(changed);
          cloud = r && r.ok ? r.count + ' série(s) synchronisée(s) vers Supabase ✓'
            : (r && r.why ? 'Supabase : ' + r.why : null);
        } catch (e) { /* cloud indisponible : la sauvegarde reste locale */ }
      }
      lastRun = Date.now();
      lastResult = { at: lastRun, updated: changed.length, lines, cloud };
      render();
      return lastResult;
    } finally { running = false; }
  }

  function status() { return { running, lastRun, lastResult, cfg: cfg() }; }

  /* ── UI : carte dans Réglages ───────────────────────────────────────────── */
  function render() {
    const el = typeof document !== 'undefined' ? document.getElementById('adl-status') : null;
    if (!el) return;
    const c = cfg();
    if (!c.enabled) { el.textContent = 'Téléchargement automatique : désactivé.'; return; }
    const bits = ['Téléchargement automatique : actif (toutes les ' + c.intervalMin + ' min)'];
    if (lastRun) {
      bits.push('dernier passage ' + new Date(lastRun).toLocaleTimeString()
        + (lastResult && lastResult.updated ? ' · ' + lastResult.updated + ' série(s) mise(s) à jour' : ' · rien à mettre à jour'));
      if (lastResult && lastResult.cloud) bits.push(lastResult.cloud);
    } else {
      bits.push('premier passage au démarrage');
    }
    el.textContent = bits.join(' · ');
  }

  function injectCard() {
    const panel = typeof document !== 'undefined' && document.getElementById('p-settings');
    if (!panel || document.getElementById('adl-card')) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'adl-card';
    card.innerHTML = `
      <h2>⏬ Bougies : téléchargement automatique</h2>
      <p class="hint">Zéro clic : les séries du jeu figé (pont Welltrade ou WebSocket Deriv) sont complétées toutes les ${cfg().intervalMin} min — seul le manque est téléchargé — puis synchronisées vers Supabase (connexion cloud requise). Un stock local vide est restauré depuis le cloud au démarrage.</p>
      <label class="field"><input type="checkbox" id="adl-on"> Activer le téléchargement automatique</label>
      <div class="field"><label for="adl-period">Historique à télécharger (champ libre)</label>
        <input id="adl-period" type="text" value="${String(cfg().period || '').replace(/"/g, '&quot;')}" placeholder="2000 · 6 mois · 2 ans · 90 jours">
        <p class="hint">Nombre de bougies ou période : « 6 mois », « 2 ans », « 90 jours » — convertie en bougies pour chaque TF (plafond 5 000). Vide : 2000 bougies par TF.</p></div>
      <div class="field"><label for="adl-interval">Intervalle de vérification</label>
        <select id="adl-interval">
          <option value="15">Toutes les 15 min</option>
          <option value="30" selected>Toutes les 30 min</option>
          <option value="60">Toutes les heures</option>
        </select></div>
      <button class="btn" id="adl-now">🔄 Mettre à jour maintenant</button>
      <div class="hint" id="adl-status"></div>`;
    panel.appendChild(card);
    const on = document.getElementById('adl-on'), iv = document.getElementById('adl-interval');
    const c = cfg();
    on.checked = !!c.enabled;
    iv.value = String(c.intervalMin);
    on.addEventListener('change', () => { setCfg({ enabled: on.checked }); tick(); });
    iv.addEventListener('change', () => { setCfg({ intervalMin: +iv.value }); });
    const pe = document.getElementById('adl-period');
    if (pe) pe.addEventListener('change', () => { setCfg({ period: pe.value }); });
    document.getElementById('adl-now').addEventListener('click', () => tick({ force: true }));
    render();
  }

  function schedule() {
    if (timer) { try { clearInterval(timer); } catch (e) { } timer = null; }
    if (typeof setInterval !== 'function') return;
    const ms = Math.max(5, cfg().intervalMin) * 60e3;
    timer = setInterval(() => { tick().catch(() => { }); }, ms);
  }

  function boot() {
    if (typeof document !== 'undefined') {
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
      else injectCard();
    }
    schedule();
    if (typeof setTimeout === 'function') setTimeout(() => { tick().catch(() => { }); }, 45e3);
    console.info('[SMC] téléchargement automatique des bougies prêt (' + cfg().intervalMin + ' min)');
  }
  boot();

  W.SMC_AUTODL = { cfg, setCfg, watched, plan, tick, status };
})();
