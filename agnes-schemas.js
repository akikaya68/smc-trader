/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · AGNES AI — SCHÉMAS & VALIDATION (cahier des charges §7, §10)
   ---------------------------------------------------------------------------
   Toute réponse d'Agnes est validée AVANT affichage ou enregistrement.
   Une réponse mal formée, incomplète ou contenant des valeurs hors énumération
   est rejetée (statut INVALID) — jamais affichée comme un avis valide.

   Protection contre les injections de prompts (§10) : les chaînes renvoyées
   par le modèle sont nettoyées (caractères de contrôle supprimés, longueur
   plafonnée) avant tout affichage dans le DOM ou Telegram.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.AGNES_SCHEMAS) return;

  const ASSESSMENTS = ['SUPPORTIVE', 'MIXED', 'CRITICAL', 'INSUFFICIENT_DATA'];
  const RECOMMENDATIONS = ['CONSISTENT', 'REVIEW_REQUIRED', 'INSUFFICIENT_DATA'];
  const REQUIRED = ['analysis_id', 'signal_id', 'assessment', 'strengths', 'weaknesses',
    'contradictions', 'risk_observations', 'missing_information', 'recommendation', 'limitations'];
  const MAX_LIST = 12;
  const MAX_STR = 600;

  /* Nettoyage : caractères de contrôle hors tabulation/retour, longueur plafonnée. */
  function cleanText(s, max) {
    if (s == null) return '';
    let out = String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
    max = max || MAX_STR;
    if (out.length > max) out = out.slice(0, max) + '…';
    return out;
  }
  function cleanList(v, maxItems) {
    if (!Array.isArray(v)) return [];
    return v.slice(0, maxItems || MAX_LIST).map((x) => cleanText(x)).filter(Boolean);
  }

  /* Extraction du JSON d'une réponse de chat (gère les blocs ```json). */
  function parseJsonLoose(text) {
    const raw = String(text == null ? '' : text).trim();
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenced ? fenced[1] : raw;
    const start = candidate.indexOf('{'), end = candidate.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('aucun objet JSON trouvé dans la réponse');
    return JSON.parse(candidate.slice(start, end + 1));
  }

  /* Validation du schéma de réponse (§7). Retourne {ok, value} ou {ok:false, errors}. */
  function validateAnalysis(obj) {
    const errors = [];
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, errors: ['réponse non-objet'] };
    for (const f of REQUIRED) if (obj[f] === undefined || obj[f] === null) errors.push('champ manquant : ' + f);
    if (errors.length) return { ok: false, errors };
    if (!ASSESSMENTS.includes(obj.assessment)) errors.push('assessment invalide : ' + String(obj.assessment));
    if (!RECOMMENDATIONS.includes(obj.recommendation)) errors.push('recommendation invalide : ' + String(obj.recommendation));
    if (errors.length) return { ok: false, errors };
    const value = {
      analysis_id: cleanText(obj.analysis_id, 80),
      signal_id: cleanText(obj.signal_id, 80),
      assessment: obj.assessment,
      strengths: cleanList(obj.strengths),
      weaknesses: cleanList(obj.weaknesses),
      contradictions: cleanList(obj.contradictions),
      risk_observations: cleanList(obj.risk_observations),
      missing_information: cleanList(obj.missing_information),
      recommendation: obj.recommendation,
      limitations: cleanText(obj.limitations, 800),
    };
    return { ok: true, value };
  }

  W.AGNES_SCHEMAS = { ASSESSMENTS, RECOMMENDATIONS, REQUIRED, cleanText, cleanList, parseJsonLoose, validateAnalysis };
})();
