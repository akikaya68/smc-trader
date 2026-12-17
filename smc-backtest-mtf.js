/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · BACKTEST MULTI-TIMEFRAME (aligne sur l'onglet Analyse)
   ---------------------------------------------------------------------------
   PROBLÈME CORRIGÉ : l'ancien backtest du site analysait UNE SEULE unité de
   temps (`bt-tf`) puis appelait synthesize({[tf]:r}) — il ignorait donc
   complètement les combinaisons H4+H1, H1+M15, H4+H1+M5 de l'onglet Analyse.

   CE MODULE :
   - ajoute un sélecteur « Multi-timeframe » reprenant EXACTEMENT les modes de
     l'onglet Analyse (h4h1, h1m15, h1m15m5, h4h1m5) ;
   - charge chaque timeframe séparément puis rejoue les bougies dans l'ordre
     chronologique en ré-analysant **toutes les unités de temps** à chaque pas ;
   - utilise les mêmes fonctions que l'analyse : analyzeTF, synthesize, levels,
     qualityCheck — donc mêmes règles de décision ;
   - applique les 3 modes d'entrée validés par le backtest (edge / mid / ote)
     et compare leurs résultats dans le tableau.

   Remplace window.runBacktest uniquement si le sélecteur multi-TF est présent.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.__SMC_BT_MTF__) return;
  window.__SMC_BT_MTF__ = true;

  const $ = (id) => document.getElementById(id);
  const TF_SECONDS = { M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400 };
  const TF_OF = {
    h4h1: ['H4', 'H1'],
    h1m15: ['H1', 'M15'],
    h1m15m5: ['H1', 'M15', 'M5'],
    h4h1m5: ['H4', 'H1', 'M5'],
  };
  const ENTRY_MODES = ['edge', 'mid', 'ote'];

  /* Injecte le sélecteur multi-TF juste après le sélecteur d'unité de temps */
  function injectSelector() {
    if ($('bt-mtf')) return true;
    const anchor = $('bt-tf');
    if (!anchor) return false;
    const wrap = document.createElement('div');
    wrap.className = 'field';
    wrap.style.gridColumn = '1 / -1';
    wrap.innerHTML = `
      <label for="bt-mtf">Multi-timeframe (identique à Analyse)</label>
      <select id="bt-mtf">
        <option value="h4h1">H4 + H1 — tendance de fond</option>
        <option value="h1m15" selected>H1 + M15 — intraday</option>
        <option value="h1m15m5">H1 + M15 + M5 — scalping</option>
        <option value="h4h1m5">H4 + H1 + M5 — scalping</option>
        <option value="single">Une seule unité de temps (ancien mode)</option>
      </select>
      <p class="hint">Le backtest rejoue les bougies en ré-analysant toutes les unités de temps à chaque pas, exactement comme l'onglet Analyse.</p>`;
    anchor.closest('.grid3') ? anchor.closest('.grid3').after(wrap) : anchor.parentNode.after(wrap);
    if (window.SMC_CORR && !$('bt-corr')) {
      const cb = document.createElement('label');
      cb.className = 'field'; cb.style.gridColumn = '1 / -1';
      cb.innerHTML = '<input type="checkbox" id="bt-corr" checked> Comparer « SMC seul » et « SMC + corrélation » (calcul plus long)';
      wrap.after(cb);
    }
    return true;
  }

  /* Séries par timeframe + index chronologique commun */
  function alignSeries(seriesByTf, baseTf) {
    const base = seriesByTf[baseTf] || [];
    const out = { base, series: {} };
    for (const tf of Object.keys(seriesByTf)) {
      const arr = seriesByTf[tf] || [];
      const idx = new Map(arr.map((b, i) => [b.time, i]));
      out.series[tf] = { arr, idx };
    }
    return out;
  }

  function windowAt(aligned, tf, tBase, bars) {
    const s = aligned.series[tf];
    const duration = TF_SECONDS[tf];
    if (!s || !duration) return [];
    // En backtest, time est l'ouverture de la bougie. N'utiliser que les barres
    // dont la clôture est connue au moment du signal.
    let best = -1;
    for (let i = 0; i < s.arr.length; i++) {
      if (s.arr[i].time + duration <= tBase) best = i;
      else break;
    }
    if (best < 0) return [];
    return s.arr.slice(Math.max(0, best - bars + 1), best + 1);
  }

  async function loadSeries(symbol, tfs, count) {
    const unsupported = tfs.filter((tf) => !TF_SECONDS[tf]);
    if (unsupported.length) throw new Error('Timeframe non pris en charge par le backtest : ' + unsupported.join(', '));
    const out = {};
    for (const tf of tfs) {
      // le TF de base (le plus fin) porte le décompte ; les TF supérieurs ont besoin de moins de bougies
      const need = tf === tfs[tfs.length - 1] ? count : Math.max(60, Math.round(count * (TF_SECONDS[tfs[tfs.length - 1]] / TF_SECONDS[tf]) * 3));
      out[tf] = (await getCandles(symbol, tf, Math.min(5000, need))).slice(0, -1);
      await sleep(250);
    }
    return out;
  }

  function simulateMTF(seriesByTf, mode, entryMode, opts) {
    const tfs = Object.keys(seriesByTf);
    const baseTf = tfs[tfs.length - 1];
    if (!TF_SECONDS[baseTf]) throw new Error('Timeframe de base non pris en charge : ' + baseTf);
    const aligned = alignSeries(seriesByTf, baseTf);
    const base = aligned.base;
    const minConf = opts.minConf, minRR = opts.minRR;
    // Coûts d'exécution (spread/slippage en % du prix, commission en R) :
    // sans opts.costs, comportement strictement identique à l'ancien moteur.
    const cost = (opts.costs && window.SMC_COSTS) ? opts.costs : null;
    const trades = [];
    let pending = null, open = null, bal = opts.bal, eq = [bal];
    const START = 60;

    for (let i = START; i < base.length; i++) {
      const c = base[i];
      // 1) exécution du limit au retest
      if (pending) {
        const buy = pending.direction === 'buy';
        if (i - pending.i > 24) pending = null;
        else if (buy ? c.low <= pending.entry : c.high >= pending.entry) {
          const dirFill = buy ? 1 : -1;
          const entryPx = cost ? window.SMC_COSTS.adjustEntry(pending.entry, dirFill, cost) : pending.entry;
          open = { ...pending, entryPrice: entryPx, entryTime: c.time };
          pending = null;
        } else if (buy ? c.low <= pending.sl : c.high >= pending.sl) pending = null;
      }
      // 2) sortie
      if (open) {
        const buy = open.direction === 'buy';
        const slHit = buy ? c.low <= open.sl : c.high >= open.sl;
        const tpHit = buy ? c.high >= open.tp : c.low <= open.tp;
        if (slHit || tpHit) {
          const res = slHit ? 'sl' : 'tp';          // pessimiste
          const dirExit = buy ? 1 : -1;
          const level = slHit ? open.sl : open.tp;
          const price = cost ? window.SMC_COSTS.adjustExit(level, dirExit, cost) : level;
          const slRef = cost ? window.SMC_COSTS.adjustExit(open.slRisk, dirExit, cost) : open.slRisk;
          const riskDist = Math.abs(open.entryPrice - slRef);
          const r = (riskDist > 0 ? (Math.abs(price - open.entryPrice) / riskDist) * (res === 'tp' ? 1 : -1) : 0)
            - (cost ? (+cost.commissionR || 0) : 0);
          trades.push({ direction: open.direction, result: res, rr: open.rrComp, R: r,
                        entry: open.entryPrice, exit: price, time: c.time, entryTime: open.entryTime });
          bal += r * open.riskMoney;
          eq.push(bal);
          open = null;
        }
        continue;
      }
      if (pending) continue;
      // 3) analyse multi-TF à l'instant i
      const res = {};
      let ok = true;
      const signalTime = c.time + TF_SECONDS[baseTf];
      for (const tf of tfs) {
        const w = windowAt(aligned, tf, signalTime, 200);
        if (w.length < 30) { ok = false; break; }
        const r = analyzeTF(w);
        if (r) res[tf] = r;
      }
      if (!ok || Object.keys(res).length < tfs.length) continue;
      const syn = synthesize(res, mode);
      if (!syn || syn.signal === 'ATTENDRE' || syn.conf < minConf) continue;
      const lv = levels(res, syn, c.close);
      if (!lv || !(lv.rrNum > 0)) continue;
      if (lv.rrNum < minRR) continue;

      // zone de retest selon le mode d'entrée
      const last = res[baseTf];
      const zone = (last.obs || []).filter((o) => (syn.signal === 'ACHAT' ? o.type === 'bull' : o.type === 'bear'))
        .sort((a, b) => Math.abs(a.top - c.close) - Math.abs(b.top - c.close))[0];
      if (!zone) continue;
      const lo = Math.min(zone.top, zone.bottom), hi = Math.max(zone.top, zone.bottom);
      let entry;
      if (syn.signal === 'ACHAT') {
        entry = entryMode === 'edge' ? hi : entryMode === 'mid' ? (lo + hi) / 2 : lo + (hi - lo) * 0.62;
        if (entry >= c.close) continue;
      } else {
        entry = entryMode === 'edge' ? lo : entryMode === 'mid' ? (lo + hi) / 2 : lo + (hi - lo) * 0.38;
        if (entry <= c.close) continue;
      }
      const risk = Math.abs(entry - lv.sl);
      if (!risk) continue;
      const rrComp = Math.abs(lv.tp - entry) / risk;
      if (rrComp < minRR) continue;
      // DÉCISION PARTAGÉE : on rejoue le moteur unique avec les niveaux réellement
      // utilisés (entrée de zone selon le mode), pour que le backtest accepte
      // exactement les setups que l'Analyse et le Scan accepteraient.
      if (window.SMC_DECIDE) {
        const d = window.SMC_DECIDE.decide(res, syn, c.close, window.SMC_DECIDE.settings({
          mtf: mode === 'single' ? 'h1m15' : mode, minRR, minConf,
        }));
        if (!d.ok) continue;
        if (Math.abs(d.levels.sl - lv.sl) / Math.max(1e-9, lv.sl) > 0.02) continue;
      } else if (typeof qualityCheck === 'function' && qualityCheck(entry, lv.sl, lv.tp, rrComp, minRR)) continue;
      // CORRÉLATION (option) : le setup n'est retenu que si la référence le confirme à cet instant
      if (opts.corrGate && !opts.corrGate(signalTime, syn.signal === 'ACHAT' ? 1 : -1)) continue;
      pending = { direction: syn.signal === 'ACHAT' ? 'buy' : 'sell', entry, sl: lv.sl, tp: lv.tp,
                  slRisk: lv.sl, rrComp, riskMoney: bal * opts.riskPct / 100, i, conf: syn.conf };
    }
    if (open) {
      const lastPx = base[base.length - 1].close;
      const buy = open.direction === 'buy';
      const dirExp = buy ? 1 : -1;
      const exitPx = cost ? window.SMC_COSTS.adjustExit(lastPx, dirExp, cost) : lastPx;
      const riskExp = Math.abs(open.entryPrice - (cost ? window.SMC_COSTS.adjustExit(open.sl, dirExp, cost) : open.sl));
      const r = ((buy ? exitPx - open.entryPrice : open.entryPrice - exitPx) / (riskExp > 0 ? riskExp : 1))
        - (cost ? (+cost.commissionR || 0) : 0);
      trades.push({ direction: open.direction, result: 'expired', rr: open.rrComp, R: r,
                    entry: open.entryPrice, exit: exitPx, time: base[base.length - 1].time });
    }
    return { trades, equity: eq, final: bal, bal0: opts.bal };
  }

  /* Résumé commun aux variantes « seul » et « + corrélation » */
  function summarize(r) {
    const wins = r.trades.filter((t) => t.R > 0);
    const gp = wins.reduce((s, t) => s + t.R, 0);
    const gl = -r.trades.filter((t) => t.R <= 0).reduce((s, t) => s + t.R, 0);
    return {
      n: r.trades.length,
      wr: r.trades.length ? (wins.length / r.trades.length) * 100 : 0,
      R: r.trades.reduce((s, t) => s + t.R, 0),
      pf: gl > 0 ? gp / gl : (gp > 0 ? Infinity : 0),
      final: r.final,
    };
  }

  /* Références de corrélation, chargées sur la même unité de temps que l'instrument */
  async function loadRefs(symbol, tf, n) {
    const out = [];
    for (const name of window.SMC_CORR.refsFor(symbol)) {
      try { out.push({ symbol: name, bars: (await loadSeries(name, [tf], n))[tf] }); }
      catch (e) { out.push({ symbol: name, bars: null }); }
      await sleep(120);
    }
    return out;
  }

  async function runBacktestMTF() {
    const btn = $('bt-run');
    // Deux gestionnaires coexistent sur ce bouton (addEventListener du site +
    // onclick du module) : sans ce garde, chaque clic lançait deux backtests
    // simultanés (double chargement Deriv, double rendu).
    if (btn.disabled) return;
    btn.disabled = true; btn.textContent = '⏳ En cours…';
    try {
      if (!await derivConnect()) throw new Error('Connexion Deriv impossible');
      const mode = $('mtfMode') || $('bt-mtf').value;
      const modeSel = $('bt-mode').value;
      const list = modeSel === 'single' ? [$('bt-symbol').value]
        : modeSel === 'family' ? (SYMBOLS[$('bt-family').value] || [])
        : [...document.querySelectorAll('.bt-cb:checked')].map((c) => c.value);
      if (!list.length) throw new Error('Aucun instrument sélectionné');
      const singleTf = $('bt-tf').value;
      const tfs = mode === 'single' ? [singleTf] : TF_OF[mode];
      const n = Math.min(5000, +$('bt-n').value || 2000);
      const minC = +$('bt-minconf').value || 55, bal = +$('bt-bal').value || 1000;
      const risk = +$('bt-risk').value || 1, minRR = +$('bt-rr').value || 2;
      const modeKey = mode === 'single' ? 'h1m15' : mode;
      const compare = !!window.SMC_CORR && (!$('bt-corr') || $('bt-corr').checked);

      const rows = [], errors = [];
      const byEntry = { edge: { n: 0, R: 0 }, mid: { n: 0, R: 0 }, ote: { n: 0, R: 0 } };
      for (let i = 0; i < list.length; i++) {
        status('Backtest multi-TF ' + (i + 1) + '/' + list.length + ' · ' + list[i]);
        btn.textContent = '⏳ ' + (i + 1) + '/' + list.length;
        try {
          const series = await loadSeries(list[i], tfs, n);
          const baseTf = tfs[tfs.length - 1];
          const refs = compare ? await loadRefs(list[i], baseTf, n) : [];
          // Porte « SMC + corrélation » : seulement si au moins une référence a des données
          const gate = refs.some((r) => r.bars)
            ? window.SMC_CORR.gateFor({ bars: series[baseTf], dur: TF_SECONDS[baseTf], refs }) : null;
          const perMode = {};
          const tradesByMode = {}, corrTradesByMode = {};
          for (const em of ENTRY_MODES) {
            const raw = simulateMTF(series, modeKey, em,
              { minConf: minC, minRR, bal, riskPct: risk });
            perMode[em] = summarize(raw);
            tradesByMode[em] = raw.trades;
            byEntry[em].n += perMode[em].n;
            byEntry[em].R += perMode[em].R;
            if (gate) {
              const rawC = simulateMTF(series, modeKey, em,
                { minConf: minC, minRR, bal, riskPct: risk, corrGate: gate });
              perMode[em].corr = summarize(rawC);
              corrTradesByMode[em] = rawC.trades;
            }
          }
          rows.push({
            symbol: list[i], perMode, tfs, trades: tradesByMode, corrTrades: corrTradesByMode,
            refs: refs.map((r) => ({ symbol: r.symbol, ok: !!r.bars })),
            corrOn: !!gate,
          });
        } catch (e) { errors.push({ symbol: list[i], error: e.message }); }
        if (i < list.length - 1) await sleep(120);
      }
      // référentiel MT5 réel pour juger la fidélité du backtest
      let real = null;
      try { real = await loadMT5Reality(Math.max(30, Math.round(n / 4))); } catch (e) { real = null; }
      let bestMode = 'edge', bestR2 = -Infinity;
      for (const em of ENTRY_MODES) if (byEntry[em].R > bestR2) { bestR2 = byEntry[em].R; bestMode = em; }
      renderMTF(rows, { tfs, mode, minC, minRR, bal, risk, errors, expected: list.length, byEntry, best: bestMode, real, compare });
      toast('Backtest multi-TF terminé ✓ (' + rows.length + ' instrument' + (rows.length > 1 ? 's' : '') + ')');
    } catch (e) { toast('Erreur : ' + e.message, 'err', 5000); }
    finally { status(null); btn.disabled = false; btn.textContent = '▶️ Lancer le backtest'; }
  }

  /* ═══════════════ DIAGNOSTIC + SUGGESTIONS (cœur pur, testable) ═══════════════
     Analyse les trades d'un backtest et produit des pistes concrètes pour
     rendre l'espérance positive : winrate d'équilibre, asymétrie achat/vente,
     trades sans issue, série de pertes, coût des frais. Aucun conseil n'est
     affiché sans le chiffre qui le justifie. */
  function diagnose(trades, opts) {
    opts = opts || {};
    const ts = (trades || []).filter((t) => t && Number.isFinite(+t.R));
    const n = ts.length;
    const wins = ts.filter((t) => t.R > 0);
    const losses = ts.filter((t) => t.R <= 0);
    const grossR = wins.reduce((s, t) => s + t.R, 0);
    const lossR = -losses.reduce((s, t) => s + t.R, 0);
    const totalR = grossR - lossR;
    const wr = n ? wins.length / n : 0;
    const avgWinR = wins.length ? grossR / wins.length : 0;
    const avgLossR = losses.length ? lossR / losses.length : 0;
    const payoff = avgLossR > 0 ? avgWinR / avgLossR : (avgWinR > 0 ? Infinity : 0);
    const beWr = Number.isFinite(payoff) && payoff > 0 ? 1 / (1 + payoff) : null;
    const pf = lossR > 0 ? grossR / lossR : (grossR > 0 ? Infinity : 0);
    let consec = 0, maxConsec = 0;
    for (const t of ts) { consec = t.R > 0 ? 0 : consec + 1; maxConsec = Math.max(maxConsec, consec); }
    const side = { buy: { n: 0, R: 0 }, sell: { n: 0, R: 0 } };
    for (const t of ts) { const k = t.direction === 'buy' ? 'buy' : 'sell'; side[k].n++; side[k].R += t.R; }
    const results = { tp: 0, sl: 0, expired: 0 };
    for (const t of ts) results[t.result === 'tp' || t.result === 'sl' ? t.result : 'expired']++;
    // Drag des coûts : R net estimé si les coûts configurés s'appliquaient
    let costDragPct = null, netR = totalR;
    const COSTS = typeof window !== 'undefined' ? window.SMC_COSTS : null;
    const costs = opts.costs || (COSTS && COSTS.loadCfg());
    if (COSTS && costs && n) {
      netR = ts.reduce((s, t) => s + COSTS.applyToTrade(t, costs).R, 0);
      if (grossR - lossR > 0.5) costDragPct = Math.max(0, (totalR - netR) / totalR * 100);
    }
    const riskMoney = (+opts.bal || 1000) * (+opts.risk || 1) / 100;
    const m = { n, wr, avgWinR, avgLossR, payoff, beWr, pf, expectancyR: n ? totalR / n : 0, totalR, netR, maxConsec, side, results, costDragPct };

    const tips = [];
    const pct = (v) => (v * 100).toFixed(0) + ' %';
    if (n < 30) tips.push('Échantillon de ' + n + ' trade(s) : trop petit pour conclure. Gèle plus de bougies (smc-dataset) et/ou backteste plusieurs instruments avant tout jugement.');
    if (n >= 10 && beWr != null && wr < beWr)
      tips.push('Espérance négative : avec un gain moyen de ' + avgWinR.toFixed(2) + 'R contre une perte moyenne de ' + avgLossR.toFixed(2) + 'R, il faut ' + pct(beWr) + ' de réussite pour être à l\'équilibre — tu es à ' + pct(wr) + '. Deux leviers : gagner ' + ((beWr - wr) * 100).toFixed(0) + ' points de winrate (filtres plus stricts : confiance min, corrélation) ou viser un R/R moyen ≥ ' + (avgLossR / Math.max(0.2, avgWinR * wr / Math.max(wr, 0.01))).toFixed(1) + '.');
    if (pf > 0 && pf < 1 && n >= 10)
      tips.push('Profit factor ' + pf.toFixed(2) + ' (< 1) : les pertes absorbent les gains. Réduis le nombre de signaux pris (monte la confiance minimale) pour n\'éliminer que les setups faibles, plutôt que de couper les gagnants.');
    if (n >= 10 && side.buy.n >= 10 && side.sell.n >= 10) {
      const best = side.buy.R >= side.sell.R ? 'buy' : 'sell', worst = best === 'buy' ? 'sell' : 'buy';
      if (side[worst].R < 0 && side[best].R > 0)
        tips.push('Asymétrie nette : ' + (best === 'buy' ? 'ACHAT' : 'VENTE') + ' ' + side[best].R.toFixed(1) + 'R (' + side[best].n + ' trades) contre ' + (worst === 'buy' ? 'ACHAT' : 'VENTE') + ' ' + side[worst].R.toFixed(1) + 'R (' + side[worst].n + '). Sur cet échantillon, ne trader que le côté rentable et re-tester l\'autre plus tard.');
    }
    if (n >= 10 && results.expired / n > 0.3)
      tips.push((results.expired / n * 100).toFixed(0) + ' % des trades n\'atteignent ni TP ni SL (expirés) : TP trop loin pour l\'horizon. Essaie un TP intermédiaire (sortie partielle) ou un R/R cible plus court, et mesure l\'effet avec le walk-forward.');
    if (avgLossR > 1.1)
      tips.push('Perte moyenne de ' + avgLossR.toFixed(2) + 'R (> 1R) : tes SL glissent (spread, slippage, gap). Limite les entrées au marché sur instruments à spread large et privilégie les ordres limit dans la zone.');
    if (costDragPct != null && costDragPct > 15)
      tips.push('Les coûts d\'exécution consomment ' + costDragPct.toFixed(0) + ' % de ton R cumulé (' + totalR.toFixed(1) + 'R brut → ' + netR.toFixed(1) + 'R net). Réduis la fréquence (moins de trades de faible qualité) : chaque trade économisé garde sa commission.');
    if (n >= 10 && maxConsec >= 5)
      tips.push('Série maximale de ' + maxConsec + ' pertes consécutives : avec ' + (+opts.risk || 1) + ' % par trade, le creux est ≈ −' + ((1 - Math.pow(1 - (+opts.risk || 1) / 100, maxConsec)) * 100).toFixed(0) + ' %. Si ce creux dépasse ta tolérance, réduis le risque par trade — la psychologie, pas la stratégie, fait sauter les plans.');
    if (n >= 100 && m.expectancyR > 0 && pf >= 1.5)
      tips.push('Espérance positive in-sample (' + m.expectancyR.toFixed(2) + 'R/trade, PF ' + (pf === Infinity ? '∞' : pf.toFixed(2)) + ') : prochaine étape obligatoire = walk-forward IS/OOS sur le jeu figé pour vérifier que ça tient hors échantillon, avant tout montage de risque.');
    else if (n >= 30)
      tips.push('Ces chiffres sont calculés in-sample (le moteur a vu toutes les données) : valide-les par le walk-forward (onglet Backtest) — seul le hors-échantillon compte.');
    m.suggestions = tips;
    return m;
  }

  /* ═══════════════ RÉFÉRENTIEL MT5 RÉEL ═══════════════ */
/* Lit les deals réels du compte (via le pont) et en déduit, par instrument,
   le nombre de positions fermées, le winrate et le P&L. Sert de point de
   comparaison honnête : si le backtest s'en écarte, c'est lui qui a tort. */
async function loadMT5Reality(days){
  if (!window.MT || !MT.cfg || !MT.cfg().url) return null;
  let data;
  try {
    data = await MT.call('/history/orders?days=' + (days || 60));
  } catch (e) { return null; }
  const deals = (data && data.deals) || [];
  if (!deals.length) return null;

  // regrouper par positionId pour calculer le P&L de chaque position
  const byPos = new Map();
  for (const d of deals) {
    const pid = d.positionId || d.orderTicket || d.ticket;
    if (!byPos.has(pid)) byPos.set(pid, []);
    byPos.get(pid).push(d);
  }
  const perSymbol = new Map();
  let totalPnl = 0, totalClosed = 0;
  for (const [, ds] of byPos) {
    const opens = ds.filter((x) => x.entry === 0);
    const closes = ds.filter((x) => x.entry === 1);
    if (!closes.length) continue;
    const sym = (closes[0] || opens[0] || ds[0]).symbol;
    const pnl = closes.reduce((a, x) => a + (x.profit || 0) + (x.swap || 0) + (x.commission || 0) + (x.fee || 0), 0);
    if (!perSymbol.has(sym)) perSymbol.set(sym, { n: 0, win: 0, pnl: 0, vol: 0, reasons: {} });
    const rec = perSymbol.get(sym);
    rec.n += 1;
    if (pnl > 0) rec.win += 1;
    rec.pnl += pnl;
    const reason = (closes[closes.length - 1].reason || 'inconnu');
    rec.reasons[reason] = (rec.reasons[reason] || 0) + 1;
    totalPnl += pnl;
    totalClosed += 1;
  }
  const rows = [...perSymbol.entries()].map(([symbol, r]) => ({
    symbol, n: r.n, wr: r.n ? (r.win / r.n) * 100 : 0, pnl: r.pnl,
    avg: r.n ? r.pnl / r.n : 0, reasons: r.reasons,
  })).sort((a, b) => b.n - a.n);
  const first = Math.min(...deals.map((d) => d.time || 0));
  const last = Math.max(...deals.map((d) => d.time || 0));
  return { rows, totalPnl, totalClosed, deals: deals.length, first, last };
}

function fmtD(ts) {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' });
}

/* exposition globale : le module entier est une IIFE, donc ces fonctions
   doivent être attachées à window pour être appelées depuis l'extérieur. */
try {
  window.loadMT5Reality = loadMT5Reality;
  window.renderRealityBox = renderRealityBox;
  window.__SMC_BT_MTF_REALITY__ = true;
} catch (e) {}

function renderRealityBox(box, real, simRows, meta) {
  if (!real) {
    return '<div class="card"><h2>Référentiel MT5 réel</h2>' +
      '<div class="empty">Liaison MT5 non connectée — impossible de comparer avec le compte réel. ' +
      'Connecte-toi dans l\'onglet MT5 pour voir l\'écart entre le backtest et tes trades réels.</div></div>';
  }
  const simBySym = new Map();
  for (const r of simRows) {
    const best = r.perMode[meta.best];
    simBySym.set(r.symbol, best);
  }
  const lines = real.rows.slice(0, 15).map((r) => {
    const sim = simBySym.get(r.symbol);
    const simTxt = sim ? (sim.n + ' · ' + sim.wr.toFixed(0) + '%') : '—';
    const diff = sim ? (sim.wr - r.wr) : null;
    const diffCls = diff === null ? '' : (Math.abs(diff) <= 10 ? 'up' : 'down');
    return '<tr><td>' + esc(symName(r.symbol)) + '</td>' +
      '<td class="mono">' + r.n + ' · ' + r.wr.toFixed(0) + '%</td>' +
      '<td class="mono">' + simTxt + '</td>' +
      '<td class="mono ' + diffCls + '">' + (diff === null ? '—' : (diff >= 0 ? '+' : '') + diff.toFixed(0) + ' pts') + '</td>' +
      '<td class="mono ' + (r.pnl >= 0 ? 'up' : 'down') + '">' + (r.pnl >= 0 ? '+' : '') + r.pnl.toFixed(2) + ' $</td>' +
      '<td class="mono ' + (r.avg >= 0 ? 'up' : 'down') + '">' + (r.avg >= 0 ? '+' : '') + r.avg.toFixed(2) + ' $</td></tr>';
  }).join('');
  const simAvgWr = simRows.length
    ? simRows.reduce((a, r) => a + r.perMode[meta.best].wr, 0) / simRows.length : 0;
  const realAvgWr = real.rows.length
    ? real.rows.reduce((a, r) => a + r.wr, 0) / real.rows.length : 0;
  return `
  <div class="card"><h2>Backtest vs compte réel MT5</h2>
  <div class="hint">Le backtest doit ressembler au compte réel. Un écart de winrate supérieur à
  <b>10 points</b> signale un problème de règles ou de données (visible en rouge).</div>
  <div class="grid3" style="margin:10px 0">
    <div class="field"><label>Positions réelles fermées</label><b class="mono">${real.totalClosed}</b></div>
    <div class="field"><label>P&amp;L réel</label><b class="mono ${real.totalPnl >= 0 ? 'up' : 'down'}">${real.totalPnl >= 0 ? '+' : ''}${real.totalPnl.toFixed(2)} $</b></div>
    <div class="field"><label>Période</label><b class="mono">${fmtD(real.first)} → ${fmtD(real.last)}</b></div>
  </div>
  <div class="grid2" style="margin-bottom:10px">
    <div class="field"><label>Winrate moyen RÉEL</label><b class="mono">${realAvgWr.toFixed(1)} %</b></div>
    <div class="field"><label>Winrate moyen SIMULÉ (${meta.best})</label><b class="mono">${simAvgWr.toFixed(1)} %</b></div>
  </div>
  <div class="scroll"><table class="tbl">
  <tr><th>Instrument</th><th>Réel (n · wr)</th><th>Simulé (n · wr)</th><th>Écart wr</th><th>P&amp;L réel</th><th>Moyenne/trade</th></tr>
  ${lines}
  </table></div>
  <div class="hint" style="margin-top:8px">Deals MT5 analysés : ${real.deals}. Le backtest ne peut pas reproduire
  exactement le réel (exécution, spread, interventions manuelles) : on cherche la cohérence, pas l'égalité.</div>
  </div>`;
}

  const symName = (x) => (typeof window.symLabel === 'function' ? window.symLabel(x) : String(x));
  const sgnR = (v) => (v >= 0 ? '+' : '') + v.toFixed(1) + 'R';
  const ENTRY_LABEL = { edge: 'bord (edge)', mid: 'milieu 50%', ote: 'OTE 62%' };

  /* Comparatif : mêmes instruments, mêmes bougies, deux règles d'acceptation */
  function renderCorr(rows, meta) {
    const on = rows.filter((r) => r.corrOn);
    const cell = (b, c) => '<td class="mono">' + b.n + ' · ' + b.wr.toFixed(0) + '% · ' + sgnR(b.R) + '</td>' +
      '<td class="mono">' + c.n + ' · ' + c.wr.toFixed(0) + '% · ' + sgnR(c.R) + '</td>';
    const body = on.map((r) => {
      const refs = r.refs.map((x) => esc(symName(x.symbol)) + (x.ok ? '' : ' (indisponible)')).join(', ') || '—';
      return '<tr><td>' + esc(symName(r.symbol)) + '</td><td style="font-size:11px">' + refs + '</td>' +
        ENTRY_MODES.map((em) => cell(r.perMode[em], r.perMode[em].corr)).join('') + '</tr>';
    }).join('');
    const tot = {};
    for (const em of ENTRY_MODES) {
      tot[em] = { b: { n: 0, R: 0, wins: 0 }, c: { n: 0, R: 0, wins: 0 } };
      for (const r of on) {
        const b = r.perMode[em], c = b.corr;
        tot[em].b.n += b.n; tot[em].b.R += b.R; tot[em].b.wins += Math.round(b.wr * b.n / 100);
        tot[em].c.n += c.n; tot[em].c.R += c.R; tot[em].c.wins += Math.round(c.wr * c.n / 100);
      }
    }
    const totCells = ENTRY_MODES.map((em) => {
      const t = tot[em];
      const bw = t.b.n ? t.b.wins / t.b.n * 100 : 0, cw = t.c.n ? t.c.wins / t.c.n * 100 : 0;
      return '<td class="mono"><b>' + t.b.n + ' · ' + bw.toFixed(0) + '% · ' + sgnR(t.b.R) + '</b></td>' +
        '<td class="mono"><b>' + t.c.n + ' · ' + cw.toFixed(0) + '% · ' + sgnR(t.c.R) + '</b></td>';
    }).join('');
    const lines = ENTRY_MODES.map((em) => {
      const d = tot[em].c.R - tot[em].b.R;
      let msg;
      if (tot[em].c.n < 30) msg = 'échantillon trop petit (' + tot[em].c.n + ' trades) pour conclure';
      else if (d > 0) msg = 'la corrélation améliore le R total (' + sgnR(d) + ')';
      else msg = 'la corrélation ne l’améliore pas (' + sgnR(d) + ')';
      return '<p class="hint"><b>' + ENTRY_LABEL[em] + '</b> : ' + msg + '</p>';
    }).join('');
    return '<div class="card"><h2>SMC seul vs SMC + corrélation</h2>' +
      '<div class="hint">Seuls les instruments dont une référence a des données sont comparés. ' +
      'Chaque cellule : trades · winrate · R. Un signal filtré n’est pas un trade perdu : il n’est simplement pas pris.</div>' +
      '<table style="width:100%;border-collapse:collapse;margin-top:8px;font-size:12px"><thead><tr>' +
      '<th style="text-align:left">Instrument</th><th style="text-align:left">Référence(s)</th>' +
      '<th>bord seul</th><th>bord + corr.</th><th>milieu seul</th><th>milieu + corr.</th><th>OTE seul</th><th>OTE + corr.</th>' +
      '</tr></thead><tbody>' + body + '</tbody><tfoot><tr style="border-top:2px solid var(--line)">' +
      '<td><b>TOTAL</b></td><td></td>' + totCells + '</tr></tfoot></table>' + lines +
      '<p class="hint">Lecture prudente : sur un échantillon limité, une amélioration peut être due au hasard. ' +
      'Les deux variantes sont simulées séparément : filtrer un setup change l’état des suivants, donc le nombre de trades peut augmenter. '+
      'Ne passe en mode filtre que si l’amélioration se retrouve sur plusieurs périodes et plusieurs instruments.</p></div>';
  }

function renderMTF(rows, meta) {
    // Le conteneur du site s'appelle 'bt-results' (et il est masqué à l'origine)
    const box = $('bt-results') || $('bt-res');
    if (!box) return;
    box.hidden = false;
    let best = 'edge', bestR = -Infinity;
    for (const em of ENTRY_MODES) if (meta.byEntry[em].R > bestR) { bestR = meta.byEntry[em].R; best = em; }
    const rowHtml = rows.map((r) => {
      const cells = ENTRY_MODES.map((em) => {
        const m = r.perMode[em];
        const cls = m.R > 0 ? 'up' : 'down';
        return '<td class="mono ' + cls + '">' + m.n + ' · ' + m.wr.toFixed(0) + '% · ' + (m.R >= 0 ? '+' : '') + m.R.toFixed(1) + 'R</td>';
      }).join('');
      return '<tr><td>' + esc(symName(r.symbol)) + '</td>' + cells + '</tr>';
    }).join('');
    const tot = ENTRY_MODES.map((em) => {
      const v = meta.byEntry[em];
      return '<td class="mono ' + (v.R > 0 ? 'up' : 'down') + '"><b>' + v.n + ' · ' + (v.R >= 0 ? '+' : '') + v.R.toFixed(1) + 'R</b></td>';
    }).join('');
    box.innerHTML = `
      <div class="card"><h2>Backtest multi-timeframe · ${meta.tfs.join(' + ')}</h2>
        <div class="hint">Mêmes règles que l'onglet Analyse (analyzeTF → synthesize → levels → qualityCheck).
        Chaque cellule : trades · winrate · R cumulés. Indication brute : spread, slippage, commissions et swap historiques ne sont pas modélisés.</div>
        <table style="width:100%;border-collapse:collapse;margin-top:8px;font-size:12px">
          <thead><tr><th style="text-align:left">Instrument</th>
            <th>bord (edge)</th><th>milieu 50%</th><th>OTE 62%</th></tr></thead>
          <tbody>${rowHtml || '<tr><td colspan="4" class="empty">aucun résultat</td></tr>'}</tbody>
          <tfoot><tr style="border-top:2px solid var(--line)"><td><b>TOTAL</b></td>${tot}</tr></tfoot>
        </table>
        <p class="hint">Meilleur mode d'entrée sur cet échantillon : <b>${best}</b> (${bestR >= 0 ? '+' : ''}${bestR.toFixed(1)}R).</p>
        ${meta.errors.length ? '<p class="hint down">' + meta.errors.length + ' erreur(s) : ' + meta.errors.map((e) => e.symbol).join(', ') + '</p>' : ''}
      </div>`;
    // comparaison « SMC seul » / « SMC + corrélation » (instruments avec référence)
    if (rows.some((r) => r.corrOn)) box.innerHTML += renderCorr(rows, meta);
    // comparaison avec les trades réels du compte MT5
    try {
      if (typeof renderRealityBox === 'function') {
        box.innerHTML += renderRealityBox(box, meta.real, rows, { best: meta.best || best, tfs: meta.tfs });
      }
    } catch (e) { /* comparateur non bloquant */ }
    // détail position par position + diagnostic de rentabilité (en bas de page)
    try { renderTradeDetail(rows, meta, best); } catch (e) { /* détail non bloquant */ }
  }

  /* ═══════════════ DÉTAIL PAR POSITION + SUGGESTIONS ═══════════════ */
  function renderTradeDetail(rows, meta, best) {
    const box = $('bt-results');
    if (!box || !rows.length) return;
    const withTrades = rows.filter((r) => ENTRY_MODES.some((em) => (r.trades[em] || []).length || (r.corrTrades[em] || []).length));
    if (!withTrades.length) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'btd-card';
    card.innerHTML = `
      <h2>📋 Backtest poste par poste</h2>
      <div class="grid2">
        <div class="field"><label for="btd-symbol">Instrument</label><select id="btd-symbol">
          ${withTrades.map((r) => '<option value="' + esc(r.symbol) + '">' + esc(symName(r.symbol)) + '</option>').join('')}
        </select></div>
        <div class="field"><label for="btd-mode">Mode d'entrée</label><select id="btd-mode">
          <option value="edge">bord (edge)</option><option value="mid">milieu 50 %</option><option value="ote">OTE 62 %</option>
        </select></div>
        <div class="field"><label><input type="checkbox" id="btd-corr" ${rows.some((r) => r.corrOn) ? 'checked' : ''}> Version « SMC + corrélation »</label></div>
      </div>
      <div id="btd-tips"></div>
      <div id="btd-table" style="margin-top:10px"></div>
      <div style="margin-top:8px"><button class="btn" id="btd-csv">⬇️ Exporter en CSV</button></div>`;
    box.appendChild(card);
    const $ = (id) => document.getElementById(id);
    $('btd-mode').value = best || 'edge';
    function current() {
      const r = rows.find((x) => x.symbol === $('btd-symbol').value) || rows[0];
      const em = $('btd-mode').value;
      const useCorr = $('btd-corr').checked && r.corrOn;
      const trades = (useCorr ? r.corrTrades[em] : r.trades[em]) || [];
      return { trades: trades.slice().sort((a, b) => (b.entryTime || b.time) - (a.entryTime || a.time)), em, useCorr };
    }
    function money(rEur) { return (rEur >= 0 ? '+' : '') + rEur.toFixed(2) + ' ' + '€'; }
    function render() {
      const { trades, em, useCorr } = current();
      const riskMoney = (meta.bal || 1000) * (meta.risk || 1) / 100;
      const d = diagnose(trades, { bal: meta.bal, risk: meta.risk });
      $('btd-tips').innerHTML = `
        <div class="hint" style="margin-top:8px">
          <b>Diagnostic</b> — ${d.n} trade(s) · réussite ${(d.wr * 100).toFixed(0)} % · espérance ${d.expectancyR.toFixed(3)}R/trade
          · PF ${d.pf === Infinity ? '∞' : d.pf.toFixed(2)} · R cumulés ${d.totalR >= 0 ? '+' : ''}${d.totalR.toFixed(1)}R (${d.netR >= 0 ? '+' : ''}${d.netR.toFixed(1)}R après coûts estimés)
          ${d.beWr != null ? ' · équilibre à ' + (d.beWr * 100).toFixed(0) + ' % de réussite' : ''}
        </div>
        ${d.n ? '<ul class="hint" style="margin-top:6px">' + d.suggestions.map((s) => '<li>' + s + '</li>').join('') + '</ul>'
              : '<p class="hint">Aucun trade sur cette combinaison.</p>'}`;
      const shown = trades.slice(0, 300);
      $('btd-table').innerHTML = trades.length ? `
        <div class="scroll"><table style="width:100%;border-collapse:collapse;font-size:12px">
          <thead><tr><th style="text-align:left">Date d'entrée</th><th>Sens</th><th>Résultat</th><th>Entrée</th><th>Sortie</th><th>TP/SL atteint</th><th>R</th><th>P&L (${riskMoney} €/R)</th></tr></thead>
          <tbody>${shown.map((t) => {
            const up = t.R > 0;
            const dt = new Date(t.entryTime || t.time).toISOString().replace('T', ' ').slice(0, 16);
            const res = t.result === 'tp' ? 'TP' : t.result === 'sl' ? 'SL' : 'expiré';
            return '<tr><td class="mono">' + dt + '</td><td>' + (t.direction === 'buy' ? 'ACHAT' : 'VENTE') + '</td>' +
              '<td>' + res + '</td><td class="mono">' + (+t.entry).toPrecision(6) + '</td><td class="mono">' + (+t.exit).toPrecision(6) + '</td>' +
              '<td class="mono">' + (t.rr ? '1:' + (+t.rr).toFixed(1) : '—') + '</td>' +
              '<td class="mono ' + (up ? 'up' : 'down') + '">' + (t.R >= 0 ? '+' : '') + t.R.toFixed(2) + '</td>' +
              '<td class="mono ' + (up ? 'up' : 'down') + '">' + money(t.R * riskMoney) + '</td></tr>';
          }).join('')}</tbody>
        </table></div>
        ${trades.length > 300 ? '<p class="hint">300 premiers trades affichés sur ' + trades.length + ' — exporte en CSV pour la liste complète.</p>' : ''}`
        : '<p class="hint">Aucun trade sur cette combinaison.</p>';
    }
    $('btd-csv').addEventListener('click', () => {
      const { trades } = current();
      const riskMoney = (meta.bal || 1000) * (meta.risk || 1) / 100;
      const lines = ['date_entree,sens,resultat,entree,sortie,rr,R,pnl_eur'];
      for (const t of trades) {
        lines.push([new Date(t.entryTime || t.time).toISOString(), t.direction, t.result, t.entry, t.exit, t.rr || '', t.R, (t.R * riskMoney).toFixed(2)].join(','));
      }
      const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'backtest-positions-' + ($('btd-symbol').value || 'trades').replace(/\W+/g, '_') + '.csv';
      a.click(); URL.revokeObjectURL(a.href);
    });
    ['btd-symbol', 'btd-mode'].forEach((id) => $(id).addEventListener('change', render));
    $('btd-corr').addEventListener('change', render);
    render();
  }

  /* Remplacement du lanceur */
  function patch() {
    if (!injectSelector()) return false;
    const sel = $('bt-mtf');
    if (sel && !sel.dataset.wired) {
      sel.dataset.wired = '1';
      sel.onchange = () => {
        const single = sel.value === 'single';
        const tf = $('bt-tf');
        if (tf) tf.closest('.field').style.opacity = single ? '1' : '.5';
      };
    }
    window.runBacktest = runBacktestMTF;
  window.runBacktestMTF = runBacktestMTF;
    const btn = $('bt-run');
    if (btn && !btn.dataset.mtf) {
      btn.dataset.mtf = '1';
      // On remplace le gestionnaire du site : btn.onclick prime sur l'ancien
      // addEventListener('click', runBacktest) défini par index.html.
      btn.onclick = (e) => { if (e) e.preventDefault(); runBacktestMTF(); };
    }
    return true;
  }

  function boot() {
    if (!patch()) {
      let tries = 0;
      const t = setInterval(() => { if (patch() || ++tries > 40) clearInterval(t); }, 250);
    }
    console.info('[SMC] backtest multi-timeframe actif — modes H4+H1 / H1+M15 / H1+M15+M5 / H4+H1+M5');
    try {
      window.simulateMTF = simulateMTF;
      window.loadSeries = loadSeries;
      window.__SMC_RENDER_MTF__ = renderMTF;   // point de test du comparatif
      window.__SMC_DIAGNOSE__ = diagnose;      // point de test du diagnostic
      window.__SMC_ENTRY_MODES__ = ENTRY_MODES;
      window.__SMC_TF_OF__ = TF_OF;
    } catch (e) { }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
