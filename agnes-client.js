/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · AGNES AI — CLIENT API (cahier des charges §4.3, §10, §11)
   ---------------------------------------------------------------------------
   Client unique vers l'API Agnes (format chat/completions compatible OpenAI —
   à confirmer avec la documentation officielle : cf. cahier des charges §3,
   la compatibilité OpenAI ne garantit pas tous les paramètres ; ce client
   n'utilise donc que le socle documenté : model + messages + max_tokens).

   - HTTPS uniquement, clé en en-tête Authorization (jamais dans l'URL).
   - Délai d'attente (AbortController) et plafonds gérés par AGNES_CONFIG.
   - Cache des analyses identiques (même prompt, TTL configurable).
   - Sélection automatique du modèle : l'application essaie le modèle
     configuré puis la chaîne de repli du fournisseur (modèle retiré → 404,
     quota → 429, timeout, erreur 5xx, réponse vide). Pas de relance du MÊME
     modèle ; Agnes ne doit jamais devenir un point de défaillance bloquant
     (§6). Toute erreur finale → {ok:false, why}.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.AGNES_CLIENT) return;

  const CFG = () => W.AGNES_CONFIG;
  const cache = new Map();
  let lastCallAt = 0;

  function fnv1a(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = (h * 0x01000193) >>> 0; }
    return ('0000000' + h.toString(16)).slice(-8) + str.length.toString(16);
  }
  function cacheKey(kind, system, user, model) { return kind + '|' + model + '|' + fnv1a(system + '\u0000' + user); }
  function cacheGet(k, ttl) {
    const e = cache.get(k);
    if (!e) return null;
    if (Date.now() - e.at > ttl) { cache.delete(k); return null; }
    return e.content;
  }
  function cacheSet(k, content) { cache.set(k, { at: Date.now(), content }); if (cache.size > 100) cache.delete(cache.keys().next().value); }
  function clearCache() { cache.clear(); }

  async function callChat(opts) {
    opts = opts || {};
    const c = CFG();
    if (!c) return { ok: false, why: 'agnes-config.js manquant', code: 'NO_CONFIG' };
    const gate = c.canCall();
    if (!gate.ok) return { ok: false, why: gate.why, code: 'GATED' };
    const conf = c.cfg();
    const hasImages = Array.isArray(opts.images) && opts.images.some((u) => typeof u === 'string' && u.slice(0, 5) === 'data:');
    /* L'application choisit le modèle : modèle configuré d'abord, puis la
       chaîne de repli du fournisseur (vision ou texte selon la tâche). Si
       autoModel est désactivé, le repli est coupé. */
    const chain = (typeof c.chainFor === 'function') ? c.chainFor(conf.provider, hasImages ? 'vision' : 'text') : [];
    const attempts = [conf.model].concat(chain.filter((m) => m && m !== conf.model));
    /* Appel avec images : ne gaspille pas une tentative sur un modèle texte —
       si une chaîne vision existe, elle constitue la liste d'essai. */
    let tryList;
    if (conf.autoModel === false) tryList = [conf.model];
    else if (hasImages && chain.length) tryList = chain.slice();
    else tryList = attempts;

    const kind = opts.kind || 'generic';
    const ck = cacheKey(kind, opts.system || '', opts.user || '', conf.model);
    if (conf.cacheTtlMs > 0 && !hasImages) {
      const hit = cacheGet(ck, conf.cacheTtlMs);
      if (hit != null) return { ok: true, content: hit, cached: true, model: conf.model };
    }
    const since = Date.now() - lastCallAt;
    if (lastCallAt && since < conf.minIntervalMs) {
      return { ok: false, why: 'intervalle minimum entre appels non respecté (réessaie dans ' + Math.ceil((conf.minIntervalMs - since) / 1000) + ' s)', code: 'RATE_LIMITED' };
    }

    const RETRYABLE = { HTTP_404: 1, HTTP_429: 1, TIMEOUT: 1, NETWORK: 1, EMPTY: 1, BAD_JSON: 1 };
    const retryable = (code) => !!RETRYABLE[code] || /^HTTP_5/.test(String(code));

    const userContent = hasImages
      ? [{ type: 'text', text: opts.user || '' }].concat(opts.images.filter((u) => typeof u === 'string' && u.slice(0, 5) === 'data:').map((u) => ({ type: 'image_url', image_url: { url: u } })))
      : (opts.user || '');

    let lastErr = null;
    for (let i = 0; i < tryList.length; i++) {
      const model = tryList[i];
      lastCallAt = Date.now();
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), conf.timeoutMs) : null;
      const t0 = Date.now();
      let res, data;
      try {
        res = await fetch(conf.baseUrl + '/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + c.getKey(),
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: opts.system || '' },
              { role: 'user', content: userContent },
            ],
            max_tokens: Math.max(256, Math.min(2048, +opts.maxTokens || 1024)),
            temperature: 0.2,
          }),
          signal: controller ? controller.signal : undefined,
        });
      } catch (e) {
        if (timer) clearTimeout(timer);
        const aborted = e && (e.name === 'AbortError' || /abort/i.test(String(e && e.message)));
        lastErr = { ok: false, why: aborted ? 'délai d\'attente dépassé (' + conf.timeoutMs + ' ms)' : 'réseau indisponible : ' + (e && e.message || e), code: aborted ? 'TIMEOUT' : 'NETWORK' };
        if (retryable(lastErr.code) && i < tryList.length - 1) continue;
        return lastErr;
      }
      if (timer) clearTimeout(timer);
      const latencyMs = Date.now() - t0;
      if (!res.ok) {
        let detail = '';
        try { const j = await res.json(); detail = j && (j.error && j.error.message || j.message) || ''; } catch (e) { }
        const code = res.status === 401 || res.status === 403 ? 'AUTH' : res.status === 429 ? 'HTTP_429' : 'HTTP_' + res.status;
        lastErr = { ok: false, why: 'HTTP ' + res.status + (detail ? ' : ' + String(detail).slice(0, 160) : '') + ' (modèle ' + model + ')', code, latencyMs };
        /* AUTH = clé invalide : inutile d'essayer d'autres modèles. */
        if (code !== 'AUTH' && i < tryList.length - 1) continue;
        return lastErr;
      }
      try { data = await res.json(); }
      catch (e) {
        lastErr = { ok: false, why: 'réponse non-JSON de l\'API', code: 'BAD_JSON', latencyMs };
        if (i < tryList.length - 1) continue;
        return lastErr;
      }
      const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (typeof content !== 'string' || !content.trim()) {
        lastErr = { ok: false, why: 'réponse vide de l\'API (modèle ' + model + ')', code: 'EMPTY', latencyMs };
        if (i < tryList.length - 1) continue;
        return lastErr;
      }
      const usage = data.usage || {};
      c.recordUsage(usage.prompt_tokens, usage.completion_tokens);
      if (conf.cacheTtlMs > 0 && !hasImages && i === 0) cacheSet(ck, content);
      return { ok: true, content, latencyMs, model, usage: { promptTokens: usage.prompt_tokens || 0, completionTokens: usage.completion_tokens || 0 }, attemptsTried: i + 1, fallbackUsed: i > 0 };
    }
    return lastErr || { ok: false, why: 'aucun modèle à essayer', code: 'NO_MODEL' };
  }

  /* Test de connexion (§13.1–13.2) : n'ouvre rien, ne touche à rien. */
  async function testConnection() {
    const t0 = Date.now();
    const r = await callChat({
      kind: 'test', system: W.AGNES_PROMPTS ? W.AGNES_PROMPTS.SYSTEM_TEST : 'Réponds uniquement par {"status":"PONG"}',
      user: 'Test de connexion SMC Trader Pro — réponds par le JSON demandé.',
      maxTokens: 64,
    });
    if (!r.ok) return r;
    let pong = false;
    try { pong = !!(W.AGNES_SCHEMAS.parseJsonLoose(r.content) || {}).status; } catch (e) { pong = /PONG/i.test(r.content); }
    return { ok: pong, why: pong ? '' : 'réponse inattendue du modèle', latencyMs: r.latencyMs || Date.now() - t0, model: r.model };
  }

  W.AGNES_CLIENT = { callChat, testConnection, clearCache, cacheKey, fnv1a };
})();
