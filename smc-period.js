/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · PÉRIODE LIBRE DE TÉLÉCHARGEMENT
   ---------------------------------------------------------------------------
   Les champs « Bougies » acceptent désormais un texte libre :
     - un nombre de bougies : 2000, 4000… (comportement historique) ;
     - une période : « 6 mois », « 2 ans », « 90 jours », « 52 semaines »,
       « 24 h », « 1 an »… convertie en bougies SELON LE TIMEFRAME
       (2 ans ≈ 730 bougies D1, 17 520 H1 → plafonnées à 5 000).
   Zéro perte : un nombre reste un nombre ; une période illisible retombe
   sur la valeur par défaut au lieu de bloquer.

   API : window.SMC_PERIOD
     parse(text)              -> {mode:'bars'|'days', value} | null
     barsFor(text, tf, def)   -> nombre de bougies pour ce TF (200..5000)
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_PERIOD) return;

  const TF_SEC = { M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400 };
  /* j=1 jour ; h=1/24 ; s/sem=7 ; m/mois=30 ; a/an=365 ; b=bougies */
  const UNITS = [
    { re: /^(?:a|ans|an|y|yr|yrs|year|years|ann[eé]e?s?)$/i, days: 365 },
    { re: /^(?:mois|m|month|months|mo)$/i, days: 30 },
    { re: /^(?:s|sem|semaine|semaines|w|week|weeks)$/i, days: 7 },
    { re: /^(?:j|jr|jour|jours|d|day|days)$/i, days: 1 },
    { re: /^(?:h|heure|heures|hour|hours)$/i, days: 1 / 24 },
    { re: /^(?:b|bougies?|bar|bars|candles?)$/i, bars: true },
  ];

  function parse(text) {
    const t = String(text == null ? '' : text).trim().toLowerCase().replace(',', '.');
    if (!t) return null;
    if (/^[0-9]+$/.test(t)) return { mode: 'bars', value: parseInt(t, 10) };
    const m = t.match(/^([0-9]+(?:\.[0-9]+)?)\s*([a-zà-ÿ]+)$/);
    if (!m) return null;
    const n = parseFloat(m[1]);
    if (!Number.isFinite(n) || n <= 0) return null;
    for (const u of UNITS) {
      if (u.re.test(m[2])) {
        if (u.bars) return { mode: 'bars', value: Math.round(n) };
        return { mode: 'days', value: n * u.days };
      }
    }
    return null;
  }

  function barsFor(text, tf, def) {
    const p = parse(text);
    const fallback = Math.max(200, Math.min(5000, +def || 2000));
    if (!p) return fallback;
    if (p.mode === 'bars') return Math.max(200, Math.min(5000, p.value));
    const sec = TF_SEC[tf] || 3600;
    return Math.max(200, Math.min(5000, Math.ceil(p.value * 86400 / sec)));
  }

  W.SMC_PERIOD = { parse, barsFor };
  console.info('[SMC] périodes libres actives (ex. « 6 mois », « 2 ans », « 90 jours », 4000)');
})();
