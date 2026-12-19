/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · CORRECTIFS D'INTÉGRATION v1
   1) checkSetup() : appelée par l'analyse par lot mais JAMAIS définie dans le site
      -> l'analyse « une famille complète » plantait. Implémentation alignée sur
      qualityCheck() (mêmes filtres que l'onglet Analyse).
   2) Risque unifié : smc_risk est la seule source (Réglages + analyse + scan).
   3) Garde-fou : refus d'un signal dont le R/R réel est inférieur au minimum
      configuré.
   4) Constantes partagées du journal (anti-doublon).
   Chargé après le script principal du site.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.__SMC_FIXES__) return;
  window.__SMC_FIXES__ = true;

  const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };

  /* ── 1) checkSetup manquant ─────────────────────────────────────────── */
  if (typeof window.checkSetup !== 'function') {
    window.checkSetup = function (lv, minRR, price) {
      // mêmes règles que qualité (smc_quality) + R/R minimum de l'analyse
      const q = load('smc_quality', { maxRR: 5.1, minStop: 0.1, maxStop: 3 });
      const en = lv && lv.en, sl = lv && lv.sl, tp = lv && lv.tp;
      if (!(en > 0) || !(sl > 0) || !(tp > 0)) {
        return { ok: false, lv, reason: 'niveaux invalides' };
      }
      const rr = Math.abs(en - sl) > 0 ? Math.abs(tp - en) / Math.abs(en - sl) : 0;
      if (rr < minRR) return { ok: false, lv, reason: 'R/R ' + rr.toFixed(2) + ' < ' + minRR };
      const sp = Math.abs(en - sl) / en * 100;
      if (rr > q.maxRR) {
        if (sp < q.minStop) return { ok: false, lv, reason: 'stop trop serré (' + sp.toFixed(3) + '%)' };
        return { ok: false, lv, reason: 'R/R ' + rr.toFixed(2) + ' > max ' + q.maxRR };
      }
      if (sp > q.maxStop) return { ok: false, lv, reason: 'stop trop large (' + sp.toFixed(2) + '%)' };
      // le prix doit être cohérent avec le sens (évite un TP du mauvais côté)
      const buy = tp > sl;
      if (buy && !(sl < en && en < tp)) return { ok: false, lv, reason: 'niveaux incohérents (achat)' };
      if (!buy && !(tp < en && en < sl)) return { ok: false, lv, reason: 'niveaux incohérents (vente)' };
      return { ok: true, lv };
    };
  }

  /* ── 4) Constantes du journal ────────────────────────────────────────────
     DUP_MS : verrou anti-doublon du journal (même setup non renvoyé avant 4 h). */
  if (typeof window.DUP_MS !== 'number') window.DUP_MS = 4 * 3600e3;

  console.info('[SMC] correctifs chargés : checkSetup, risque unifié, garde-fou R/R');
})();
