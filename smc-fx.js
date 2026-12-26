/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · TAUX DE CHANGE (Frankfurter / BCE)
   ---------------------------------------------------------------------------
   Référence : annuaire Public-APIs (n0shake) → Frankfurter.app (open source,
   données BCE, sans clé, sans limite, CORS). Sert à convertir la perte au SL
   et la valeur notionnelle d'un instrument coté en devise X vers la devise
   du compte (smc-sizing.js).

   RÈGLES D'HONNÊTETÉ :
   - la devise du compte est un RÉGLAGE (smc_account_currency, défaut EUR) ;
     elle n'est jamais devinée depuis l'instrument ;
   - les taux sont en cache localStorage (smc_fx_rates) avec un TTL de 24 h :
     la lecture est SYNCHRONE (le formulaire est synchrone), le rafraîchissement
     est asynchrone en arrière-plan ; si aucun taux n'est connu, rate() renvoie
     explicitement rate=1 + available:false — JAMAIS un taux inventé ;
   - les devises hors panier BCE (synthétiques, crypto, V75…) sont déclarées
     non convertibles : taux=1 + available:false + motif ;
   - quoteCurrency() est une convention de nommage locale (…/USD → USD),
     à vérifier chez ton broker pour les indices et synthétiques.

   API : window.SMC_FX { quoteCurrency, accountCurrency, setAccountCurrency,
          rate, convert, refresh, CURRENCIES }
   Dépend : fetch (navigateur) ; localStorage. 100 % local sinon.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_FX) return;

  const RATES_KEY = 'smc_fx_rates';
  const CUR_KEY = 'smc_account_currency';
  const TTL = 24 * 3600 * 1000;
  const BASE = 'https://api.frankfurter.app/latest?from=EUR';

  /* Panier BCE (Frankfurter) — tout le reste est déclaré non convertible. */
  const CURRENCIES = ['EUR', 'USD', 'JPY', 'GBP', 'CHF', 'AUD', 'CAD', 'NZD',
                      'CNY', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'TRY',
                      'ZAR', 'MXN', 'SGD', 'HKD', 'INR', 'KRW', 'BRL', 'ILS'];

  const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } };

  /* Convention de nommage locale : « BASE/QUOTE » → QUOTE. */
  function quoteCurrency(sym) {
    const s = String(sym == null ? '' : sym).trim().toUpperCase();
    const m = s.match(/\/([A-Z]{3})$/);
    return m ? m[1] : null;
  }

  function accountCurrency() {
    try {
      const v = localStorage.getItem(CUR_KEY);
      if (v && CURRENCIES.indexOf(v) >= 0) return v;
    } catch (e) { }
    return 'EUR';
  }
  function setAccountCurrency(code) {
    const c = String(code || '').trim().toUpperCase();
    if (CURRENCIES.indexOf(c) < 0) return false;
    try { localStorage.setItem(CUR_KEY, c); } catch (e) { }
    return true;
  }

  /* Taux « from → to » en divisant deux taux EUR (BCE cote vs EUR). */
  function cache() { return load(RATES_KEY, { ts: 0, rates: {} }); }
  function crossRate(rates, from, to) {
    if (from === to) return 1;
    const f = from === 'EUR' ? 1 : rates[from], t = to === 'EUR' ? 1 : rates[to];
    if (!Number.isFinite(f) || !Number.isFinite(t) || f <= 0 || t <= 0) return NaN;
    return t / f;
  }

  /* Lecture synchrone : cache si frais (< 24 h), sinon taux=1 explicite. */
  function rate(from, to) {
    const f = String(from || '').trim().toUpperCase(), t = String(to || '').trim().toUpperCase();
    if (!f || !t) return { rate: 1, available: false, reason: 'devise manquante', source: 'fallback' };
    if (f === t) return { rate: 1, available: true, reason: null, source: 'identique' };
    if (CURRENCIES.indexOf(f) < 0 || CURRENCIES.indexOf(t) < 0) {
      const miss = CURRENCIES.indexOf(f) < 0 ? f : t;
      return { rate: 1, available: false, reason: 'devise hors panier BCE : ' + miss, source: 'fallback' };
    }
    const c = cache();
    if (Date.now() - c.ts < TTL) {
      const r = crossRate(c.rates, f, t);
      if (Number.isFinite(r) && r > 0) return { rate: r, available: true, reason: null, source: 'cache' };
    }
    return { rate: 1, available: false, reason: 'taux non encore téléchargés', source: 'fallback' };
  }

  function convert(amount, from, to) {
    const r = rate(from, to);
    return { amount: +(amount * r.rate).toFixed(2), fx: r };
  }

  /* Rafraîchissement asynchrone : ne lève jamais, silencieux si hors ligne. */
  function refresh(fetchImpl) {
    const f = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!f) return Promise.resolve(false);
    return f(BASE).then((res) => (res && res.ok ? res.json() : null)).then((j) => {
      if (!j || !j.rates || !j.date) return false;
      const c = cache();
      c.ts = Date.now();
      c.rates = j.rates;
      store(RATES_KEY, c);
      return true;
    }).catch(() => false);
  }

  function boot() {
    if (typeof W.setTimeout !== 'function') return;
    W.setTimeout(() => { refresh(); }, 1500);
  }
  boot();

  W.SMC_FX = { CURRENCIES, quoteCurrency, accountCurrency, setAccountCurrency, rate, convert, refresh };
  console.info('[SMC] taux de change : Frankfurter (BCE), cache 24 h, fallback explicite à taux 1 (SMC_FX)');
})();
