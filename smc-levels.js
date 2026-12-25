/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · MOTEUR DE NIVEAUX SMC CONFORME (v2)
   ---------------------------------------------------------------------------
   Remplace levels() du site, qui plaçait le SL « bas de l'OB − 20 % de l'OB »
   sur le prix courant. Nouvelle logique (conforme au cours SMC) :

   ENTRÉE  : retour sur la trace institutionnelle — Order Block OU FVG
             non comblé, en retest (ordre limit). On ne poursuit pas le prix.
   SL      : invalidation de la structure
               achat  : min(bas OB, bas de la mèche du sweep) − 0,5 × ATR
               vente  : max(haut OB, haut de la mèche du sweep) + 0,5 × ATR
   TP      : prochaine zone de liquidité = prochain swing opposé ;
             à défaut, FVG opposé non comblé ; à défaut, entrée + 2 × risque.
             On retient la cible la plus proche qui reste ≥ 2R (filtre de sécurité).

   Marge de respiration : le SL est toujours posé par rapport aux EXTREMUMS
   (wicks), pas aux corps, et poussé d'un buffer ATR pour éviter les mèches.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.__SMC_LEVELS_V2__) return;
  window.__SMC_LEVELS_V2__ = true;

  const ATR_PERIOD = 14;
  const ATR_BUFFER = 0.5;   // « petit buffer, ex: 0.5 x ATR »
  const MIN_RR = 2;         // filtre de sécurité : 1:2 minimum

  function toHigh(b) { return b.h != null ? b.h : b.high; }
  function toLow(b) { return b.l != null ? b.l : b.low; }
  function toClose(b) { return b.c != null ? b.c : b.close; }
  function toOpen(b) { return b.o != null ? b.o : b.open; }

  function atr(c, n = ATR_PERIOD) {
    if (!c || c.length < n + 1) return 0;
    let s = 0;
    for (let i = c.length - n; i < c.length; i++) {
      const tr = Math.max(
        toHigh(c[i]) - toLow(c[i]),
        Math.abs(toHigh(c[i]) - toClose(c[i - 1])),
        Math.abs(toLow(c[i]) - toClose(c[i - 1]))
      );
      s += tr;
    }
    return s / n;
  }

  /* Détecte le balayage le plus récent et renvoie son extrême (pour le SL).
     On parcourt les niveaux du PLUS RÉCENT au plus ancien : c'est le dernier
     balayage qui définit l'invalidation, pas le plus vieux. L'extrême est la
     mèche de la bougie qui a balayé CE niveau (pas le max/min des 30 bougies). */
  function recentSweep(c, st) {
    if (!c || !st || !st.swings) return null;
    const last = toClose(c[c.length - 1]);
    const rec = c.slice(-30);
    // high balayé puis rejet (config vendeuse) : la mèche du sweep est au-dessus
    for (const h of st.swings.filter((s) => s.type === 'high').slice(-5).reverse()) {
      const piercers = rec.filter((x) => toHigh(x) > h.price);
      if (piercers.length && last < h.price) {
        return { type: 'bear', extreme: Math.max.apply(null, piercers.map(toHigh)), ref: h.price };
      }
    }
    // low balayé puis rejet (config acheteuse) : la mèche du sweep est en dessous
    for (const l of st.swings.filter((s) => s.type === 'low').slice(-5).reverse()) {
      const piercers = rec.filter((x) => toLow(x) < l.price);
      if (piercers.length && last > l.price) {
        return { type: 'bull', extreme: Math.min.apply(null, piercers.map(toLow)), ref: l.price };
      }
    }
    return null;
  }

  /* FVG : côté « entrée » = zone de retest NON MITIGÉE sous le prix (achat) ou
     au-dessus (vente) ; côté « cible » = déséquilibre opposé encore DEVANT le prix.
     (Corrige l'ancienne logique qui sélectionnait des FVG déjà comblés.) */
  function openFvg(c, side) {
    if (!c) return null;
    const last = toClose(c[c.length - 1]);
    for (let i = c.length - 3; i >= Math.max(2, c.length - 40); i--) {
      const a = c[i - 2], b = c[i];
      // FVG haussier ACTIF : le prix est AU-DESSUS du gap (il ne l'a pas retesté)
      if (side === 'buy' && toLow(b) > toHigh(a) && last > toLow(b)) {
        return { type: 'bull', top: toLow(b), bottom: toHigh(a) };
      }
      // FVG baissier ACTIF : le prix est EN DESSOUS du gap (il ne l'a pas retesté)
      if (side === 'sell' && toHigh(b) < toLow(a) && last < toHigh(b)) {
        return { type: 'bear', top: toLow(a), bottom: toHigh(b) };
      }
    }
    return null;
  }

  /* Construit entrée / SL / TP selon la structure.
     res   : { H4: analyzeTF(...), H1: ... }
     syn   : synthèse de direction
     price : dernier cours
     opts  : { minRR, atrBuffer, entryMode: 'limit'|'market' } */
  function buildLevels(res, syn, price, opts) {
    opts = opts || {};
    const minRR = +opts.minRR || MIN_RR;
    const buf = opts.atrBuffer != null ? +opts.atrBuffer : ATR_BUFFER;
    const tfs = Object.keys(res || {});
    if (!tfs.length) return null;
    const entryTf = res[tfs[tfs.length - 1]];          // TF d'entrée (le plus fin)
    const st = entryTf.st || null;
    const A = atr(entryTf._c || [], ATR_PERIOD) || 0;
    const candles = entryTf._c || [];
    const out = { sourceEntry: null, sourceSL: null, sourceTP: null, atr: A, rrNum: 0, rr: '—', inval: null };

    if (syn.signal === 'ACHAT') {
      // ── ENTRÉE : Order Block haussier SOUS le prix ET en zone DISCOUNT.
      //    (corrige le bug « acheter au sommet d'une zone premium »)
      const pd = entryTf.pd || null;
      const eq = pd && pd.eq != null ? pd.eq : null;
      const ob = (entryTf.obs || []).filter((o) => o.type === 'bull' && o.top < price
        && (eq == null || o.top <= eq))         // l'OB doit être sous l'équilibre (discount)
        .sort((a, b) => b.top - a.top)[0];
      const fvg = openFvg(candles, 'buy');
      if (ob) { out.en = ob.top; out.sourceEntry = 'OB'; }
      else if (fvg && (eq == null || fvg.top <= eq)) { out.en = fvg.top; out.sourceEntry = 'FVG'; }
      else if (eq != null && price > eq) { out.en = eq; out.sourceEntry = 'équilibre'; out.inval = 'achat en zone premium'; }
      else { out.en = price; out.sourceEntry = 'prix'; }

      // ── SL : invalidation = bas de l'OB / FVG, ou bas de la mèche du sweep
      let structural = ob ? ob.bottom : (fvg ? fvg.bottom : price);
      const sw = recentSweep(candles, st);
      if (sw && sw.type === 'bull') structural = Math.min(structural, sw.extreme);
      out.sourceSL = (sw && sw.type === 'bull') ? 'sweep+OB' : (ob ? 'OB' : 'FVG');
      const buffer = A * buf;
      out.sl = structural - buffer;
      const risk = out.en - out.sl;

      // ── TP : prochaine liquidité (swing haut), sinon FVG opposé, sinon 2R
      // ── TP : prochaine liquidité = dernier swing haut ENCORE DEVANT le prix
      //      (st.lastHigh est un objet swing : comparer .price, jamais l'objet).
      //      La liquidité n'est retenue que si elle offre ≥ minRR, sinon 2R :
      //      viser AU-DELÀ de la liquidité la plus proche, c'est laisser le prix
      //      rebondir dessus avant d'atteindre le TP.
      let target = null;
      const lh = st && st.lastHigh && st.lastHigh.price != null ? st.lastHigh.price : null;
      if (lh != null && lh > price && risk > 0 && (lh - out.en) / risk >= minRR) { target = lh; out.sourceTP = 'liquidité'; }
      if (!target) {
        const f2 = openFvg(candles, 'sell');
        if (f2 && f2.bottom > out.en && risk > 0 && (f2.bottom - out.en) / risk >= minRR) { target = f2.bottom; out.sourceTP = 'FVG'; }
      }
      const rr2 = out.en + risk * minRR;
      out.tp = target || rr2;
      if (!out.sourceTP) out.sourceTP = '2R';
      out.risk = risk;
      // Zone d'entrée exposée pour le contrôle d'invalidation SMC (smcInvalidation) :
      // le bloc (ou le FVG) qui sert d'entrée — une clôture au-delà de son bord
      // opposé invalide la demande.
      out.obUsed = ob ? { type: 'bull', top: ob.top, bottom: ob.bottom }
        : (fvg ? { type: 'bull', top: fvg.top, bottom: fvg.bottom } : null);
    } else if (syn.signal === 'VENTE') {
      // ── ENTRÉE : Order Block baissier AU-DESSUS du prix ET en zone PREMIUM.
      const pd = entryTf.pd || null;
      const eq = pd && pd.eq != null ? pd.eq : null;
      const ob = (entryTf.obs || []).filter((o) => o.type === 'bear' && o.bottom > price
        && (eq == null || o.bottom >= eq))        // l'OB doit être au-dessus de l'équilibre (premium)
        .sort((a, b) => a.bottom - b.bottom)[0];
      const fvg = openFvg(candles, 'sell');
      if (ob) { out.en = ob.bottom; out.sourceEntry = 'OB'; }
      else if (fvg && (eq == null || fvg.bottom >= eq)) { out.en = fvg.bottom; out.sourceEntry = 'FVG'; }
      else if (eq != null && price < eq) { out.en = eq; out.sourceEntry = 'équilibre'; out.inval = 'vente en zone discount'; }
      else { out.en = price; out.sourceEntry = 'prix'; }

      let structural = ob ? ob.top : (fvg ? fvg.top : price);
      const sw = recentSweep(candles, st);
      if (sw && sw.type === 'bear') structural = Math.max(structural, sw.extreme);
      out.sourceSL = (sw && sw.type === 'bear') ? 'sweep+OB' : (ob ? 'OB' : 'FVG');
      const buffer = A * buf;
      out.sl = structural + buffer;
      const risk = out.sl - out.en;

      // ── TP : prochaine liquidité = dernier swing bas ENCORE DEVANT le prix
      //      (objet swing → .price ; retenu seulement si ≥ minRR, sinon 2R).
      let target = null;
      const ll = st && st.lastLow && st.lastLow.price != null ? st.lastLow.price : null;
      if (ll != null && ll < price && risk > 0 && (out.en - ll) / risk >= minRR) { target = ll; out.sourceTP = 'liquidité'; }
      if (!target) {
        const f2 = openFvg(candles, 'buy');
        if (f2 && f2.top < out.en && risk > 0 && (out.en - f2.top) / risk >= minRR) { target = f2.top; out.sourceTP = 'FVG'; }
      }
      const rr2 = out.en - risk * minRR;
      out.tp = target || rr2;
      if (!out.sourceTP) out.sourceTP = '2R';
      out.risk = risk;
      // Zone d'entrée exposée pour le contrôle d'invalidation SMC (smcInvalidation) :
      // une clôture au-delà du bord opposé du bloc (ou FVG) invalide l'offre.
      out.obUsed = ob ? { type: 'bear', top: ob.top, bottom: ob.bottom }
        : (fvg ? { type: 'bear', top: fvg.top, bottom: fvg.bottom } : null);
    } else {
      out.en = price; out.sl = price * 0.99; out.tp = price * 1.01; out.risk = price * 0.01;
      out.sourceEntry = out.sourceSL = out.sourceTP = 'neutre';
    }

    const r = Math.abs(out.en - out.sl);
    out.rrNum = r > 0 ? Math.abs(out.tp - out.en) / r : 0;
    out.rr = r > 0 ? '1:' + out.rrNum.toFixed(2) : '—';
    return out;
  }

  /* Remplace levels() du site : mêmes arguments, nouvelle logique.
     On enrichit les analyses avec les bougies (nécessaires pour l'ATR). */
  const origAnalyzeTF = window.analyzeTF;
  if (typeof origAnalyzeTF === 'function') {
    window.analyzeTF = function (c) {
      const r = origAnalyzeTF.apply(this, arguments);
      if (r) r._c = c;              // bougies pour ATR / FVG / sweep
      return r;
    };
  }
  window.SMC_LEVELS = { buildLevels, atr, recentSweep, openFvg, ATR_BUFFER, MIN_RR };
  window.levels = function (res, syn, price) {
    const lv = buildLevels(res, syn, price, {});
    return lv || { en: price, sl: price * 0.99, tp: price * 1.01, rr: '—', rrNum: 0 };
  };
  console.info('[SMC] moteur de niveaux v2 : retest OB/FVG, SL structure + 0.5 ATR, TP liquidité ≥2R');
})();
