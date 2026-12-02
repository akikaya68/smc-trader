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

  function patchLegacy() {
    if (!window.MT5Link) return false;
    // Anciens appels : on les redirige vers le nouveau pont.
    window.initMT5 = function () {
      if (typeof window.mtlBindUI === 'function') window.mtlBindUI();
    };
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

  ready(function () {
    patchLegacy();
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
    if (typeof window.mtlConfigured === 'function' && window.mtlConfigured() && typeof window.mtlRefresh === 'function') {
      window.mtlRefresh(false);
    }
  });
})();
