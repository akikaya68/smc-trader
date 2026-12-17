/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · MT5 LINK · initialiseur v1.0.0
   Ce fichier DOIT être inclus APRÈS le <script> principal du site
   (juste avant </body>), à la suite de <script src="mt5-link.js"></script>.

   Rôle : garantir que le panneau MT5 et le suivi sont bien ceux du nouveau
   pont (mt5-link.js), même si le site déclare encore ses anciennes fonctions
   (initMT5, mtOrder, mtTrack…).
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  // Diagnostic : identifie la fonction qui lève l'exception de démarrage
  function installErrorBeacon() {
    window.addEventListener('unhandledrejection', (e) => {
      const r = e.reason;
      window.__SMC_LAST_ERROR__ = {
        msg: (r && r.message) || String(r),
        stack: (r && r.stack) || '',
        at: new Date().toISOString(),
      };
      console.error('[SMC] exception non gérée :', window.__SMC_LAST_ERROR__.msg, (r && r.stack || '').split('\n')[1] || '');
    });
  }
  installErrorBeacon();

  function patchLegacy() {
    if (!window.MT5Link) return false;
    // BLINDAGE : l'ancien initMT5() plantait (il cherche les champs du panneau MT5
    // d'origine, remplacé par #mtl-root) et coupait le fil de init() : tous les
    // boutons listés après lui (analyse, réglages, qualité, risque…) restaient
    // sans écouteur. On le neutralise AVANT que le script du site ne définisse
    // le moteur interactif, sans perdre les boutons existants.
    if (typeof window.initMT5 === 'function') {
      try { window.initMT5 = function () { }; } catch (e) { }
    }
    window.initMT5 = function () { };
    window.mtRefresh = async function () {
      if (typeof window.mtlRefresh === 'function') await window.mtlRefresh(false);
    };
    window.mtOrder = async function () {
      if (typeof window.toast === 'function') window.toast('Utilise les onglets « Achat / Vente » ou « En attente » du panneau MT5', 'warn');
    };
    // L'ancien suivi écrivait des résultats au format « positionId » inconnu :
    // le nouveau client assure lui-même le suivi (endpoint /snapshot).
    var legacyTrack = window.mtTrack;
    window.mtTrack = async function () {
      if (typeof window.mtlRefresh === 'function') await window.mtlRefresh(false);
      return;
    };
    void legacyTrack;
    return true;
  }

  // ⚠️ CRUCIAL : patchLegacy() doit s'exécuter IMMÉDIATEMENT au chargement de ce
  // script (qui est placé après le script principal mais AVANT DOMContentLoaded),
  // sinon initMT5() s'exécute avant notre neutralisation et lève une exception.
  patchLegacy();
  window.__SMC_INITMT5_PATCHED__ = true;

  /* ── INTERRUPTEUR MT5 : affichage ──────────────────────────────────────
     MT5 désactivé : onglet et bouton masqués, source MT5 retirée du calculateur.
     Le blocage réel des appels est dans mt5-link.js (api). */
  function mt5On() {
    try { return localStorage.getItem('smc_mt5_enabled') === '1'; } catch (e) { return false; }
  }
  function applyMt5Switch() {
    const on = mt5On();
    if (document.body) document.body.classList.toggle('mt5-off', !on);
    if (!document.getElementById('mt5-switch-css')) {
      const st = document.createElement('style');
      st.id = 'mt5-switch-css';
      st.textContent = 'body.mt5-off [data-p="mt5"], body.mt5-off #p-mt5, body.mt5-off #an-send { display: none !important; }';
      document.head.appendChild(st);
    }
    if (!on) {
      try {
        // store() écrit les chaînes brutes (sans guillemets) ; l'ancienne
        // comparaison avec JSON.stringify('mt5') ne matchait donc jamais et
        // l'écriture de repli stockait '"deriv"', illisible pour load().
        const src = String(localStorage.getItem('smc_calc_source') || '').replace(/"/g, '');
        if (src === 'mt5') localStorage.setItem('smc_calc_source', 'deriv');
      } catch (e) { }
      const sel = document.getElementById('cal-source');
      const opt = sel && sel.querySelector('option[value="mt5"]');
      if (opt) { if (sel.value === 'mt5') sel.value = 'deriv'; opt.remove(); }
    }
  }

  /* Commandes de console : SMC_MT5.enable() / SMC_MT5.disable() (rechargent la page) */
  window.SMC_MT5 = {
    enabled: mt5On,
    enable() { localStorage.setItem('smc_mt5_enabled', '1'); location.reload(); },
    disable() { localStorage.removeItem('smc_mt5_enabled'); location.reload(); },
  };

  ready(function () {
    patchLegacy();
    applyMt5Switch();
    // (Re)construit et re-lie le panneau si besoin (idempotent).
    var root = document.getElementById('mtl-root');
    if (!root) {
      var panel = document.getElementById('p-mt5');
      if (panel) {
        root = document.createElement('div');
        root.id = 'mtl-root';
        panel.innerHTML = '';
        panel.appendChild(root);
      }
    }
    if (root && typeof window.mtlBindUI === 'function') window.mtlBindUI();
    if (typeof window.mtlConfigured === 'function' && window.mtlConfigured() && mt5On() && typeof window.mtlRefresh === 'function') {
      window.mtlRefresh(false);
    }
  });
})();
