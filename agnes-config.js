/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · AGNES AI — CONFIGURATION (cahier des charges §4.3, §10, §11)
   ---------------------------------------------------------------------------
   Agnes AI est un moteur CONSULTATIF : aucune autorité d'exécution, jamais
   d'ordre envoyé, jamais de modification des décisions des moteurs existants.

   Sécurité :
   - la clé API n'est JAMAIS écrite dans le code ni dans les fichiers ; elle
     vit dans le stockage local de CE navigateur uniquement (le site est
     statique : pas de backend pour la porter côté serveur — limitation
     documentée dans SECURITY-REVIEW.md) ;
   - communication HTTPS uniquement ;
   - limitation des appels : intervalle minimum + plafond quotidien.

   Coûts : compteur d'appels et de tokens du jour, plafond configurable.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.AGNES_CONFIG) return;

  const CFG_KEY = 'agnes_cfg';
  const KEY_STORE = 'agnes_key';
  const USAGE_KEY = 'agnes_usage';
  const DEFAULTS = {
    enabled: true,
    provider: 'agnes',
    gateTelegram: true,
    baseUrl: 'https://apihub.agnes-ai.com/v1',
    model: 'agnes-2.5-flash',
    timeoutMs: 30000,
    minIntervalMs: 20000,
    dailyCap: 40,
    cacheTtlMs: 15 * 60000,
    autoModel: true,
  };

  /* Fournisseurs avec offre gratuite compatible OpenAI (à vérifier côté
     éditeur : quotas susceptibles d'évoluer). « custom » = saisie manuelle. */
  const PROVIDERS = {
    agnes: { label: 'Agnes AI', baseUrl: 'https://apihub.agnes-ai.com/v1', model: 'agnes-2.5-flash' },
    gemini: { label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash' },
    groq: { label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
    mistral: { label: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-small-latest' },
    openrouter: { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openrouter/free' },
    deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    huggingface: { label: 'Hugging Face', baseUrl: 'https://router.huggingface.co/v1', model: 'meta-llama/Llama-3.3-70B-Instruct' },
    cerebras: { label: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1', model: 'llama-3.3-70b' },
    together: { label: 'Together AI', baseUrl: 'https://api.together.xyz/v1', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
    xai: { label: 'xAI (Grok)', baseUrl: 'https://api.x.ai/v1', model: 'grok-3-mini' },
    custom: { label: 'Personnalisé', baseUrl: '', model: '' },
  };

  /* Chaînes de modèles par fournisseur : l'application choisit le modèle
     elle-même et enchaîne les replis si un modèle ne répond pas (404 modèle
     retiré, 429 quota, timeout, erreur 5xx, réponse vide). `vision:true` =
     capable de lire des images (onglet Photos). Offres gratuites à vérifier
     côté éditeur : disponibilité et quotas évoluent. */
  const MODEL_CHAINS = {
    agnes: [{ model: 'agnes-2.5-flash' }],
    gemini: [
      { model: 'gemini-2.5-flash', vision: true },
      { model: 'gemini-flash-latest', vision: true },
      { model: 'gemini-2.0-flash', vision: true },
    ],
    groq: [
      { model: 'meta-llama/llama-4-scout-17b-16e-instruct', vision: true },
      { model: 'llama-3.3-70b-versatile' },
    ],
    mistral: [
      { model: 'pixtral-12b-2409', vision: true },
      { model: 'mistral-small-latest' },
    ],
    /* OpenRouter : chaînes vérifiées par tests réels (clé utilisateur,
       décembre 2026) — llama-3.3-70b:free a DISPARU du catalogue ; texte OK
       sur openrouter/free (routeur) + Nemotron ; vision OK sur Gemma 4
       (lecture réelle de chandeliers), les autres vision gratuits existent
       mais saturés au moment du test (429/503 temporaires → le repli absorbe). */
    openrouter: [
      { model: 'openrouter/free' },
      { model: 'nvidia/nemotron-3.5-lightning:free' },
      { model: 'nvidia/nemotron-3-ultra-550b-a55b:free' },
      { model: 'google/gemma-4-26b-a4b-it:free', vision: true },
      { model: 'google/gemma-4-31b-it:free', vision: true },
      { model: 'nvidia/nemotron-3.5-super-vl:free', vision: true },
    ],
    deepseek: [{ model: 'deepseek-chat' }],
    huggingface: [{ model: 'meta-llama/Llama-3.3-70B-Instruct' }],
    cerebras: [{ model: 'llama-3.3-70b' }],
    together: [{ model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' }],
    xai: [{ model: 'grok-3-mini' }],
    custom: [],
  };

  /* Modèles candidats pour une tâche : 'text' = toute la chaîne,
     'vision' = seulement les modèles capables de lire des images. */
  function chainFor(provider, kind) {
    const chain = MODEL_CHAINS[provider] || [];
    const list = kind === 'vision' ? chain.filter((m) => m.vision) : chain;
    return list.map((m) => m.model);
  }

  function lsGet(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }

  function cfg() {
    const raw = lsGet(CFG_KEY, {}) || {};
    const out = Object.assign({}, DEFAULTS);
    if (PROVIDERS[raw.provider]) out.provider = raw.provider;
    if (typeof raw.baseUrl === 'string' && /^https:\/\/[a-z0-9.-]+/i.test(raw.baseUrl)) out.baseUrl = raw.baseUrl.replace(/\/+$/, '');
    if (typeof raw.model === 'string' && raw.model.trim()) out.model = raw.model.trim();
    const num = (v, d, min, max) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : d; };
    out.timeoutMs = num(raw.timeoutMs, DEFAULTS.timeoutMs, 5000, 120000);
    out.minIntervalMs = num(raw.minIntervalMs, DEFAULTS.minIntervalMs, 0, 600000);
    out.dailyCap = num(raw.dailyCap, DEFAULTS.dailyCap, 1, 500);
    out.cacheTtlMs = num(raw.cacheTtlMs, DEFAULTS.cacheTtlMs, 0, 86400000);
    out.enabled = raw.enabled !== false;
    out.gateTelegram = raw.gateTelegram !== false;
    out.autoModel = raw.autoModel !== false;
    return out;
  }
  function saveCfg(patch) {
    const merged = Object.assign({}, cfg(), patch || {});
    if (merged.provider && PROVIDERS[merged.provider] && merged.provider !== 'custom') {
      merged.baseUrl = PROVIDERS[merged.provider].baseUrl;
      merged.model = PROVIDERS[merged.provider].model;
    }
    lsSet(CFG_KEY, merged);
    return cfg();
  }

  /* Sélection d'un fournisseur : retourne la config à enregistrer. */
  function applyProvider(provider) {
    if (!PROVIDERS[provider]) return cfg();
    const base = { provider, enabled: cfg().enabled };
    if (provider !== 'custom') { base.baseUrl = PROVIDERS[provider].baseUrl; base.model = PROVIDERS[provider].model; }
    return saveCfg(base);
  }

  function getKey() { try { return localStorage.getItem(KEY_STORE) || ''; } catch (e) { return ''; } }
  function setKey(k) {
    const v = String(k || '').trim();
    try { if (v) localStorage.setItem(KEY_STORE, v); else localStorage.removeItem(KEY_STORE); } catch (e) { }
    return !!v;
  }
  function hasKey() { return !!getKey(); }

  function today() { return new Date().toISOString().slice(0, 10); }
  function usage() {
    const u = lsGet(USAGE_KEY, null);
    return u && u.date === today() ? u : { date: today(), count: 0, tokensIn: 0, tokensOut: 0 };
  }
  function recordUsage(tokensIn, tokensOut) {
    const u = usage();
    u.count += 1;
    u.tokensIn += Math.max(0, +tokensIn || 0);
    u.tokensOut += Math.max(0, +tokensOut || 0);
    lsSet(USAGE_KEY, u);
    return u;
  }
  function canCall() {
    const c = cfg();
    if (!c.enabled) return { ok: false, why: 'Agnes AI désactivée dans les réglages' };
    if (!hasKey()) return { ok: false, why: 'clé API absente (Réglages → Connexion IA)' };
    const u = usage();
    if (u.count >= c.dailyCap) return { ok: false, why: 'plafond quotidien atteint (' + c.dailyCap + ' appels)' };
    return { ok: true };
  }

  W.AGNES_CONFIG = { DEFAULTS, KEY_STORE, PROVIDERS, MODEL_CHAINS, chainFor, cfg, saveCfg, applyProvider, getKey, setKey, hasKey, usage, recordUsage, canCall };
  console.info('[AGNES] configuration chargée — modèle : ' + cfg().model + ', plafond : ' + cfg().dailyCap + '/jour');
})();
