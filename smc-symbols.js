/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · NOMS DES INSTRUMENTS ET RÉSOLUTION DES CODES DERIV
   ---------------------------------------------------------------------------
   1) Affichage : les indices réels affichent leur nom ET leur code,
      « S&P 500 (SPX) ». Les synthétiques affichent leur nom et leur code Deriv.
      Les valeurs internes restent les codes du catalogue (SPX, R_75…), donc les
      menus, la corrélation et le journal ne changent pas de comportement.
   2) Résolution : après le chargement de la liste de symboles de ton compte Deriv,
      chaque instrument est rattaché au code que Deriv propose réellement :
        nom exact → nom normalisé → code d'origine → variante connue (BOOM300 → BOOM300N).
      Un instrument que le compte ne propose pas est marqué « indisponible »,
      et son analyse est refusée avant tout appel réseau, avec la raison.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.SMC_SYMBOLS) return;

  /* Codes d'origine de la table statique, capturés avant toute mise à jour par Deriv */
  const STATIC = Object.assign({}, DERIV_MAP);

  /* Noms usuels des indices réels (valeurs internes inchangées) */
  const IDX_LABEL = {
    SPX: 'S&P 500', NDX: 'Nasdaq 100', DJI: 'Dow Jones 30', DAX: 'DAX 40', CAC: 'CAC 40',
    FTSE: 'FTSE 100', STOXX50E: 'Euro Stoxx 50', AEX: 'AEX Amsterdam', GDAXI: 'DAX 40 (Xetra)',
    HSI: 'Hang Seng', N225: 'Nikkei 225', AS51: 'ASX 200', SSMI: 'SMI Suisse',
  };
  /* Variantes de code connues de Deriv, utilisées seulement si le compte les propose */
  const ALIASES = { BOOM300: ['BOOM300N'], CRASH300: ['CRASH300N'] };

  const KNOWN = new Set(Object.values(SYMBOLS).reduce((a, b) => a.concat(b), []));
  const REAL = new Set(Object.keys(IDX_LABEL).filter((s) => KNOWN.has(s)));
  const SYNTH = new Set(SYMBOLS['Synthétiques'] || []);
  const resolved = {};          // symbole -> { code, how } | null (indisponible) ; absent = pas encore résolu
  const unresolved = [];

  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const avail = () => window.DERIV_AVAILABLE || {};            // code -> nom Deriv

  /* Libellé affiché : « Nom (CODE) » pour les indices, « Nom (code Deriv) » pour les synthétiques */
  function symLabel(sym) {
    if (!sym) return '';
    let base = sym;
    if (REAL.has(sym)) base = IDX_LABEL[sym] + ' (' + sym + ')';
    else if (SYNTH.has(sym) && resolved[sym]) base = sym + ' (' + resolved[sym].code + ')';
    if (resolved[sym] === null) base += ' ⚠️ indisponible';
    return base;
  }

  /* Rattache un symbole du catalogue à un code proposé par le compte */
  function resolveOne(sym, a) {
    for (const code of Object.keys(a)) if (a[code] === sym) return { code, how: 'nom' };
    const want = norm(sym);
    for (const code of Object.keys(a)) if (norm(a[code]) === want) return { code, how: 'nom normalisé' };
    const st = STATIC[sym];
    if (st && a[st]) return { code: st, how: 'code' };
    for (const alt of ALIASES[st] || ALIASES[sym] || []) if (a[alt]) return { code: alt, how: 'variante' };
    return null;
  }

  function resolveAll() {
    const a = avail();
    if (!Object.keys(a).length) return false;           // liste Deriv pas encore reçue
    unresolved.length = 0;
    for (const cat of Object.keys(SYMBOLS)) {
      for (const sym of SYMBOLS[cat]) {
        const r = resolveOne(sym, a);
        if (r) { DERIV_MAP[sym] = r.code; resolved[sym] = r; }
        else { resolved[sym] = null; unresolved.push(sym); }
      }
    }
    window.DERIV_BROKEN = unresolved.slice();
    return true;
  }

  /* Affichage des menus : la valeur reste le code, seul le texte change */
  function relabelDom(root) {
    const doc = root || document;
    if (typeof doc.querySelectorAll !== 'function') return;
    doc.querySelectorAll('option').forEach((o) => {
      const v = o.hasAttribute('value') ? o.value : o.textContent.trim();
      if (!KNOWN.has(v)) return;
      if (!o.hasAttribute('value')) o.setAttribute('value', v);
      const want = symLabel(v);
      if (o.textContent !== want) o.textContent = want;
    });
    doc.querySelectorAll('input[type="checkbox"][value]').forEach((inp) => {
      const v = inp.value;
      if (!KNOWN.has(v)) return;
      const t = inp.nextSibling;
      if (t && t.nodeType === 3) {
        const want = ' ' + symLabel(v);
        if (t.textContent !== want) t.textContent = want;
      }
    });
  }

  /* Journal : première cellule de chaque ligne (instrument) */
  function relabelTradeSpans(root) {
    const doc = root || document;
    if (typeof doc.querySelectorAll !== 'function') return;
    doc.querySelectorAll('#p-journal .trade .t1 > span:first-child').forEach((s) => {
      const v = s.textContent.trim();
      if (!KNOWN.has(v)) return;
      const want = symLabel(v);
      if (s.textContent !== want) s.textContent = want;
    });
  }

  function refreshAll() {
    relabelDom(document);
    relabelTradeSpans(document);
  }

  /* Après la liste Deriv : résolution, puis mise à jour des libellés */
  const legacyLoad = window.loadDerivSymbols;
  window.loadDerivSymbols = async function () {
    const r = typeof legacyLoad === 'function' ? await legacyLoad.apply(this, arguments) : undefined;
    try {
      if (resolveAll()) {
        const ok = Object.keys(resolved).filter((s) => resolved[s]).length;
        console.info('[SMC] symboles résolus : ' + ok + ' · indisponibles sur ce compte : ' + (unresolved.join(', ') || 'aucun'));
        refreshAll();
      }
    } catch (e) { console.warn('[SMC] résolution des symboles : ' + (e && e.message || e)); }
    return r;
  };

  /* Bougies : un instrument indisponible est refusé sans appel réseau, avec la raison */
  const legacyCandles = window.derivCandles;
  function friendly(sym, detail) {
    const code = DERIV_MAP[sym] || sym;
    return '« ' + symLabel(sym) + ' » : le compte Deriv ne propose pas ce symbole (code essayé : ' + code + ').' +
      (detail ? ' Détail Deriv : ' + detail + '.' : '') + ' Il est ignoré par l’analyse.';
  }
  window.derivCandles = async function (symbol, tf, count) {
    if (Object.keys(avail()).length && Object.prototype.hasOwnProperty.call(resolved, symbol) && resolved[symbol] === null) {
      throw new Error(friendly(symbol));
    }
    try {
      return await legacyCandles.apply(this, arguments);
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (/invalid|InvalidSymbol|not.?offered|symbol/i.test(msg) && !/rate|quota|limit|trop/i.test(msg)) {
        throw new Error(friendly(symbol, msg));
      }
      throw e;
    }
  };

  /* Message Telegram : même nom et code que l'écran */
  const legacySignalText = window.tgSignalText;
  if (typeof legacySignalText === 'function') {
    window.tgSignalText = function (s) {
      return legacySignalText.call(this, Object.assign({}, s, { sym: symLabel(s && s.sym) }));
    };
  }

  /* Les menus se mettent à jour à chaque rendu (liste par famille, sélecteurs reconstruits) */
  let pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    setTimeout(() => { pending = false; relabelDom(document); }, 0);
  }
  const target = document.body || document.documentElement;
  if (target && typeof MutationObserver === 'function') {
    new MutationObserver(schedule).observe(target, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refreshAll);
  else refreshAll();

  window.symLabel = symLabel;
  window.SMC_SYMBOLS = {
    symLabel, resolveAll, resolved: () => Object.assign({}, resolved), unresolved: () => unresolved.slice(),
    relabelDom, relabelTradeSpans, friendly, STATIC, IDX_LABEL,
  };
  console.info('[SMC] noms des instruments : ' + Object.keys(IDX_LABEL).length + ' indices réels libellés');
})();
