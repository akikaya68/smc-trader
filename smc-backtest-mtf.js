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
          open = { ...pending, entryPrice: pending.entry, entryTime: c.time };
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
          const price = slHit ? open.sl : open.tp;
          const r = (Math.abs(price - open.entryPrice) / Math.abs(open.entryPrice - open.slRisk)) *
            (res === 'tp' ? 1 : -1);
          trades.push({ direction: open.direction, result: res, rr: open.rrComp, R: r,
                        entry: open.entryPrice, exit: price, time: c.time });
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
      pending = { direction: syn.signal === 'ACHAT' ? 'buy' : 'sell', entry, sl: lv.sl, tp: lv.tp,
                  slRisk: lv.sl, rrComp, riskMoney: bal * opts.riskPct / 100, i, conf: syn.conf };
    }
    if (open) {
      const lastPx = base[base.length - 1].close;
      const buy = open.direction === 'buy';
      const r = ((buy ? lastPx - open.entryPrice : open.entryPrice - lastPx) / Math.abs(open.entryPrice - open.sl));
      trades.push({ direction: open.direction, result: 'expired', rr: open.rrComp, R: r,
                    entry: open.entryPrice, exit: lastPx, time: base[base.length - 1].time });
    }
    return { trades, equity: eq, final: bal, bal0: opts.bal };
  }

  async function runBacktestMTF() {
    const btn = $('bt-run');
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

      const rows = [], errors = [];
      const byEntry = { edge: { n: 0, R: 0 }, mid: { n: 0, R: 0 }, ote: { n: 0, R: 0 } };
      for (let i = 0; i < list.length; i++) {
        status('Backtest multi-TF ' + (i + 1) + '/' + list.length + ' · ' + list[i]);
        btn.textContent = '⏳ ' + (i + 1) + '/' + list.length;
        try {
          const series = await loadSeries(list[i], tfs, n);
          const perMode = {};
          const lastSim = {};
          for (const em of ENTRY_MODES) {
            const r = simulateMTF(series, mode === 'single' ? 'h1m15' : mode, em,
              { minConf: minC, minRR, bal, riskPct: risk });
            lastSim[em] = r.trades.slice(-400);   // garde-fou mémoire
            const wins = r.trades.filter((t) => t.R > 0);
            const gp = wins.reduce((s, t) => s + t.R, 0);
            const gl = -r.trades.filter((t) => t.R <= 0).reduce((s, t) => s + t.R, 0);
            perMode[em] = {
              n: r.trades.length,
              wr: r.trades.length ? (wins.length / r.trades.length) * 100 : 0,
              R: r.trades.reduce((s, t) => s + t.R, 0),
              pf: gl > 0 ? gp / gl : (gp > 0 ? Infinity : 0),
              final: r.final,
            };
            byEntry[em].n += perMode[em].n;
            byEntry[em].R += perMode[em].R;
          }
          // évaluation prop firm sur le meilleur mode (calculé après la boucle)
          rows.push({ symbol: list[i], perMode, tfs, tradesRaw: {
            edge: lastSim.edge, mid: lastSim.mid, ote: lastSim.ote } });
        } catch (e) { errors.push({ symbol: list[i], error: e.message }); }
        if (i < list.length - 1) await sleep(120);
      }
      // référentiel MT5 réel pour juger la fidélité du backtest
      let real = null;
      try { real = await loadMT5Reality(Math.max(30, Math.round(n / 4))); } catch (e) { real = null; }
      let bestMode = 'edge', bestR2 = -Infinity;
      for (const em of ENTRY_MODES) if (byEntry[em].R > bestR2) { bestR2 = byEntry[em].R; bestMode = em; }
      // ── évaluation PROPFIRM sur le meilleur mode d'entrée
      const propRules = {
        profitTarget: +($('pf-target') || {}).value || 10,
        maxDailyLoss: +($('pf-daily') || {}).value || 5,
        maxTotalDrawdown: +($('pf-dd') || {}).value || 10,
        minTradingDays: +($('pf-days') || {}).value || 3,
        maxLosingStreak: +($('pf-streak') || {}).value || 0,
      };
      for (const r of rows) {
        const tr = (r.tradesRaw && r.tradesRaw[bestMode]) || [];
        r.prop = evaluatePropFirm(tr, bal, risk, propRules);
      }
      renderMTF(rows, { tfs, mode, minC, minRR, bal, risk, errors, expected: list.length, byEntry, best: bestMode, real, propRules });
      toast('Backtest multi-TF terminé ✓ (' + rows.length + ' instrument' + (rows.length > 1 ? 's' : '') + ')');
    } catch (e) { toast('Erreur : ' + e.message, 'err', 5000); }
    finally { status(null); btn.disabled = false; btn.textContent = '▶️ Lancer le backtest'; }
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
    return '<tr><td>' + esc(r.symbol) + '</td>' +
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

/* ═══════════════ RÈGLES PROPFIRM ═══════════════════════════════
   Un instrument peut être rentable en R et échouer en prop firm :
   - une seule journée à -5 % et le compte est perdu
   - un drawdown de 12 % alors que la limite est 10 %
   - l'objectif atteint trop tard (jours de trading minimum)
   On simule donc le compte jour par jour, exactement comme une prop firm. */
const PROP_DEFAULT={
  profitTarget:10,      // objectif de profit en % du capital initial
  maxDailyLoss:5,       // perte journalière maximale en %
  maxTotalDrawdown:10,  // drawdown total maximal en %
  minTradingDays:3,     // nombre minimal de jours de trading
  maxLosingStreak:0,    // 0 = pas de limite (certaines firmes limitent les pertes consécutives)
};

function dayKey(ts){
  const d=new Date(ts*1000);
  return d.getUTCFullYear()+'-'+String(d.getUTCMonth()+1).padStart(2,'0')+'-'+String(d.getUTCDate()).padStart(2,'0');
}

/* Évalue un jeu de trades contre les règles prop firm.
   trades : [{R, time, result}], capital initial, risque par trade en % */
function evaluatePropFirm(trades, capital, riskPct, rules){
  const R=Object.assign({},PROP_DEFAULT,rules||{});
  if(!trades||!trades.length)return{status:'NO_DATA',reason:'aucun trade simulé'};

  const riskFraction=riskPct/100;
  let bal=capital, peak=capital, worstDD=0, worstDDPct=0;
  let dayStartBal=capital, worstDaily=0, worstDailyKey=null;
  let days=new Set(), streak=0, worstStreak=0;
  let breachedDaily=null, breachedTotal=null;
  let targetHitAt=null;

  // regrouper les trades par jour dans l'ordre chronologique
  const sorted=trades.slice().sort((a,b)=>a.time-b.time);

  for(const t of sorted){
    const k=dayKey(t.time);
    days.add(k);
    if(k!==worstDailyKey){ /* nouveau jour */ }
    if(dayStartBal===undefined)dayStartBal=bal;

    // un nouveau jour remet le compteur journalier à zéro
    if(worstDailyKey!==k){
      if(worstDailyKey!==null){
        const ddl=(dayStartBal-bal)/capital*100;
        if(ddl>worstDaily)worstDaily=ddl;
      }
      worstDailyKey=k;
      dayStartBal=bal;
    }

    const pnl=t.R*bal*riskFraction;
    bal+=pnl;
    if(pnl<0){streak++;if(streak>worstStreak)worstStreak=streak;}
    else streak=0;

    // Ce modèle ne suit que les soldes après clôture, pas l'equity flottante.
    const eqPoint=bal;
    if(eqPoint>peak)peak=eqPoint;
    const ddPct=(peak-eqPoint)/peak*100;
    if(ddPct>worstDDPct){worstDDPct=ddPct;worstDD=peak-eqPoint;}

    // franchissement des limites
    const dailyLossPct=(dayStartBal-bal)/capital*100;
    if(breachedDaily===null&&dailyLossPct>R.maxDailyLoss)breachedDaily=k;
    if(breachedTotal===null&&worstDDPct>R.maxTotalDrawdown)breachedTotal=k;
    if(targetHitAt===null&&(bal-capital)/capital*100>=R.profitTarget)targetHitAt=k;
  }
  // dernière journée
  if(worstDailyKey!==null){
    const ddl=(dayStartBal-bal)/capital*100;
    if(ddl>worstDaily)worstDaily=ddl;
  }

  const profitPct=(bal-capital)/capital*100;
  const fail=[];
  if(breachedDaily)fail.push('perte journalière > '+R.maxDailyLoss+' % le '+breachedDaily);
  if(breachedTotal)fail.push('drawdown total > '+R.maxTotalDrawdown+' % (max atteint '+worstDDPct.toFixed(1)+' %) le '+breachedTotal);
  if(R.maxLosingStreak>0&&worstStreak>R.maxLosingStreak)fail.push(worstStreak+' pertes consécutives (limite '+R.maxLosingStreak+')');
  if(targetHitAt===null)fail.push('objectif de +'+R.profitTarget+' % jamais atteint (final '+profitPct.toFixed(1)+' %)');
  if(days.size<R.minTradingDays)fail.push(days.size+' jours de trading (minimum '+R.minTradingDays+')');

  const status=fail.length?'FAIL':'UNVERIFIED';
  if(!fail.length)fail.push('non vérifiable : equity flottante intrajournalière et coûts d’exécution absents');
  return {
    status, risks:fail,
    profitPct, finalBal:bal, days:days.size,
    worstDaily:worstDaily, worstTotalDD:worstDDPct,
    worstStreak, targetHitAt,
    headroomDaily:R.maxDailyLoss-worstDaily,
    headroomTotal:R.maxTotalDrawdown-worstDDPct,
    rules:R,
  };
}

/* Évaluation rapide pour l'affichage : verdict court */
/* exposition globale (module IIFE) pour les tests et les autres modules */
try {
  window.evaluatePropFirm = evaluatePropFirm;
  window.propVerdict = propVerdict;
} catch (e) {}

function propVerdict(ev){
  if(!ev||ev.status==='NO_DATA')return{sym:'—',cls:'',txt:'—'};
  if(ev.status==='PASS')return{cls:'up',txt:'PASS (+'+ev.profitPct.toFixed(1)+' %)'};
  if(ev.status==='UNVERIFIED')return{cls:'',txt:'NON VÉRIFIABLE'};
  return{cls:'down',txt:'FAIL'};
}

function renderMTF(rows, meta) {
    // Le conteneur du site s'appelle 'bt-results' (et il est masqué à l'origine)
    const box = $('bt-results') || $('bt-res');
    if (!box) return;
    box.hidden = false;
    let best = 'edge', bestR = -Infinity;
    for (const em of ENTRY_MODES) if (meta.byEntry[em].R > bestR) { bestR = meta.byEntry[em].R; best = em; }
    const rowHtml = rows.map((r) => {
      // verdict prop firm
      const pv = r.prop ? r.prop : null;
      const propCell = pv
        ? (pv.status === 'PASS'
            ? '<td class="mono up"><b>PASS</b> +' + pv.profitPct.toFixed(1) + '%</td>'
            : pv.status === 'UNVERIFIED'
              ? '<td class="mono"><b>NON VÉRIFIABLE</b></td>'
              : '<td class="mono down"><b>FAIL</b> ' + (pv.risks && pv.risks[0] ? pv.risks[0].slice(0, 34) : '') + '</td>')
        : '<td class="mono">—</td>';
      const cells = ENTRY_MODES.map((em) => {
        const m = r.perMode[em];
        const cls = m.R > 0 ? 'up' : 'down';
        return '<td class="mono ' + cls + '">' + m.n + ' · ' + m.wr.toFixed(0) + '% · ' + (m.R >= 0 ? '+' : '') + m.R.toFixed(1) + 'R</td>';
      }).join('');
      return '<tr><td>' + r.symbol + '</td>' + cells + propCell + '</tr>';
    }).join('');
    const tot = ENTRY_MODES.map((em) => {
      const v = meta.byEntry[em];
      return '<td class="mono ' + (v.R > 0 ? 'up' : 'down') + '"><b>' + v.n + ' · ' + (v.R >= 0 ? '+' : '') + v.R.toFixed(1) + 'R</b></td>';
    }).join('');
    const propRows = rows.filter((r) => r.prop);
    const propTot = propRows.length;
    box.innerHTML = `
      <div class="card"><h2>Backtest multi-timeframe · ${meta.tfs.join(' + ')}</h2>
        <div class="hint">Mêmes règles que l'onglet Analyse (analyzeTF → synthesize → levels → qualityCheck).
        Chaque cellule : trades · winrate · R cumulés. Indication brute : spread, slippage, commissions et swap historiques ne sont pas modélisés.</div>
        <table style="width:100%;border-collapse:collapse;margin-top:8px;font-size:12px">
          <thead><tr><th style="text-align:left">Instrument</th>
            <th>bord (edge)</th><th>milieu 50%</th><th>OTE 62%</th><th>Prop firm</th></tr></thead>
          <tbody>${rowHtml || '<tr><td colspan="5" class="empty">aucun résultat</td></tr>'}</tbody>
          <tfoot><tr style="border-top:2px solid var(--line)"><td><b>TOTAL</b></td>${tot}</tr></tfoot>
        </table>
        <p class="hint">Meilleur mode d'entrée sur cet échantillon : <b>${best}</b> (${bestR >= 0 ? '+' : ''}${bestR.toFixed(1)}R).</p>
        ${meta.errors.length ? '<p class="hint down">' + meta.errors.length + ' erreur(s) : ' + meta.errors.map((e) => e.symbol).join(', ') + '</p>' : ''}
      </div>
      <div class="card" id="prop-firm-card">
        <h2>Échecs simulés prop firm · ${propRows.filter((r) => r.prop.status === 'FAIL').length} / ${propTot} instruments</h2>
        <div class="hint">Simulation jour par jour du compte avec les règles : objectif +${(meta.propRules || {}).profitTarget} %,
        perte journalière max. ${(meta.propRules || {}).maxDailyLoss} %, drawdown total max. ${(meta.propRules || {}).maxTotalDrawdown} %,
        minimum ${(meta.propRules || {}).minTradingDays} jours${(meta.propRules || {}).maxLosingStreak ? ', ' + meta.propRules.maxLosingStreak + ' pertes consécutives max.' : ''}.
        Un PASS n’est pas émis : les données ne contiennent ni equity flottante intrajournalière ni coûts d’exécution.</div>
        <div class="scroll" style="margin-top:8px"><table class="tbl">
          <tr><th>Instrument</th><th>Verdict</th><th>Profit final</th><th>Jours</th><th>Pire journée</th><th>Marge journalière</th><th>Pire drawdown</th><th>Marge DD</th><th>Motif / limite</th></tr>
          ${rows.map((r) => {
            const p = r.prop;
            if (!p) return '';
            const verdictClass = p.status === 'PASS' ? 'up' : p.status === 'FAIL' ? 'down' : '';
            return '<tr><td>' + esc(r.symbol) + '</td>' +
              '<td><b class="' + verdictClass + '">' + p.status + '</b></td>' +
              '<td class="mono ' + (p.profitPct >= 0 ? 'up' : 'down') + '">' + (p.profitPct >= 0 ? '+' : '') + p.profitPct.toFixed(1) + ' %</td>' +
              '<td class="mono">' + p.days + '</td>' +
              '<td class="mono ' + (p.worstDaily > ((meta.propRules || {}).maxDailyLoss || 5) ? 'down' : 'up') + '">-' + p.worstDaily.toFixed(1) + ' %</td>' +
              '<td class="mono ' + (p.headroomDaily >= 0 ? 'up' : 'down') + '">' + p.headroomDaily.toFixed(1) + ' %</td>' +
              '<td class="mono ' + (p.worstTotalDD > ((meta.propRules || {}).maxTotalDrawdown || 10) ? 'down' : 'up') + '">' + p.worstTotalDD.toFixed(1) + ' %</td>' +
              '<td class="mono ' + (p.headroomTotal >= 0 ? 'up' : 'down') + '">' + p.headroomTotal.toFixed(1) + ' %</td>' +
              '<td class="hint">' + esc((p.risks || []).join(' · ').slice(0, 110)) + '</td></tr>';
          }).join('')}
        </table></div>
      </div>`;
    // comparaison avec les trades réels du compte MT5
    try {
      if (typeof renderRealityBox === 'function') {
        box.innerHTML += renderRealityBox(box, meta.real, rows, { best: meta.best || best, tfs: meta.tfs });
      }
    } catch (e) { /* comparateur non bloquant */ }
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
      window.__SMC_ENTRY_MODES__ = ENTRY_MODES;
      window.__SMC_TF_OF__ = TF_OF;
    } catch (e) { }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
