/* ═══════════════════════════════════════════════════════════════════════════
   Backtest multi-timeframe des stratégies Scalping / Intraday / Swing.

   Le prototype précédent ne rejouait que le timeframe de confirmation,
   ignorait les biais/structures supérieurs et supposait des sorties fixes à
   -1R/+2R. Il produisait donc des statistiques qui ne représentaient pas les
   stratégies affichées. Ne pas publier ces résultats comme un backtest.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.__SMC_MTF_BT__) return;
  window.__SMC_MTF_BT__ = true;

  const unavailableReason = 'Backtest désactivé : le simulateur précédent ignorait les timeframes supérieurs et les prix réels d’exécution. Ses statistiques n’étaient pas fiables.';
  function unavailable() {
    throw new Error(unavailableReason);
  }

  window.SMC_MTF_BT = {
    available: false,
    unavailableReason,
    backtestStrategy: unavailable,
    backtestAll: unavailable,
  };
  console.warn('[SMC] backtest multi-timeframe désactivé : simulateur non représentatif');
})();
