/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · WALK-FORWARD IS/OOS (point 2 de l'audit)
   ---------------------------------------------------------------------------
   Un backtest global optimise ses paramètres sur TOUTES les données : le
   résultat mesure la mémoire, pas l'edge. Le walk-forward corrige cela :
   - le jeu de données est FIGÉ (smc-dataset.js) — même bougies à chaque run ;
   - les données sont découpées en fenêtres successives : sur chaque fenêtre,
     le « meilleur » mode d'entrée est choisi sur la partie in-sample (IS),
     puis appliqué tel quel à la partie out-of-sample (OOS) qui suit ;
   - seules les performances OOS, mises bout à bout, disent quelque chose.

   RÈGLE D'HONNÊTETÉ : sous le seuil de trades OOS cumulés (100 par défaut —
   50 et 30 possibles, explicitement exploratoires), aucun verdict n'est
   affiché — seulement « données insuffisantes ».

   API : window.SMC_WF
     computeStats(trades)            -> {n, winRate, expectancyR, pf, maxDDPct, totalR}
     buildFolds(total, nFolds)       -> [{isStart, oosStart, oosEnd}] (indices)
     pickBest(isRuns, minTrades)     -> meilleur {entryMode, stats}
     run(cfg)                        -> rapport complet (async)
   Dépend : SMC_DATASET (données), SMC_COSTS (coûts), simulateMTF (moteur).
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_WF) return;

  const TF_OF = { d1h4h1: ['D1', 'H4', 'H1'], h4h1: ['H4', 'H1'], h1m15: ['H1', 'M15'], h1m15m5: ['H1', 'M15', 'M5'], h4h1m5: ['H4', 'H1', 'M5'] };
  const ENTRY_MODES = ['edge', 'mid', 'ote'];
  const MIN_OOS_TRADES = 100;

  function computeStats(trades) {
    const ts = (trades || []).filter((t) => t && Number.isFinite(+t.R));
    const n = ts.length;
    const wins = ts.filter((t) => t.R > 0);
    const gp = wins.reduce((s, t) => s + t.R, 0);
    const gl = ts.filter((t) => t.R <= 0).reduce((s, t) => s + Math.abs(t.R), 0);
    let eq = 0, peak = 0, maxDD = 0;
    for (const t of ts) { eq += t.R; peak = Math.max(peak, eq); maxDD = Math.max(maxDD, peak - eq); }
    return {
      n,
      winRate: n ? wins.length / n : 0,
      expectancyR: n ? (gp - gl) / n : 0,
      pf: gl > 0 ? gp / gl : (gp > 0 ? Infinity : 0),
      maxDDR: maxDD,
      totalR: gp - gl,
    };
  }

  /* Fenêtres ancrées : l'OOS avance, l'IS englobe tout l'historique avant lui. */
  function buildFolds(total, nFolds, start) {
    nFolds = Math.max(1, Math.min(10, +nFolds || 4));
    start = Math.max(100, +start || 100);
    const usable = total - start;
    if (usable < nFolds * 50) return [];
    const seg = Math.floor(usable / nFolds);
    const folds = [];
    for (let k = 0; k < nFolds; k++) {
      const oosStart = start + k * seg;
      const oosEnd = k === nFolds - 1 ? total : oosStart + seg;
      folds.push({ isStart: 0, oosStart, oosEnd });
    }
    return folds;
  }

  /* Choix de la config IS : il faut un minimum de trades IS pour départager
     les modes d'entrée — 5 (le moteur SMC est très filtrant : 30 était
     inatteignable sur ~1 500 bougies et bloquait l'OOS systématiquement).
     Le verdict final reste de toute façon gardé par le seuil OOS. */
  function pickBest(isRuns, minTrades) {
    minTrades = Math.max(5, +minTrades || 5);
    let best = null;
    for (const r of isRuns) {
      if (!r.stats || r.stats.n < minTrades) continue;
      if (!best || r.stats.expectancyR > best.stats.expectancyR) best = r;
    }
    return best;
  }

  /* Libellés des compteurs de rejet du moteur (smc-backtest-mtf.js) :
     quand un jeu figé donne 0 trade, la ligne « Pourquoi aucun trade »
     montre où les setups sont morts, sans deviner. */
  const GATE_LABEL = {
    window: 'fenêtre multi-TF insuffisante',
    signal: 'aucun signal SMC (ATTENDRE)',
    conf: 'confiance sous le minimum',
    levels: 'niveaux SL/TP indisponibles',
    rr: 'R/R sous le minimum',
    zone: 'aucune zone OB alignée (entrée limite)',
    side: 'entrée limite du mauvais côté du prix',
    risk: 'distance de risque (SL) nulle',
    decide: 'filtre de décision refusé',
    corr: 'corrélation contradictoire',
  };
  function gateLine(gates) {
    if (!gates) return '';
    const top = Object.entries(gates)
      .filter(([k, v]) => v > 0 && GATE_LABEL[k])
      .sort((a, b) => b[1] - a[1]);
    return top.map(([k, v]) => GATE_LABEL[k] + ' ×' + v).join(' · ');
  }

  function sliceByTime(arr, cutoffTime) {
    let last = -1;
    for (let i = 0; i < arr.length; i++) { if (arr[i].time <= cutoffTime) last = i; else break; }
    return last < 0 ? [] : arr.slice(0, last + 1);
  }

  async function run(cfg) {
    cfg = cfg || {};
    const DS = W.SMC_DATASET, COSTS = W.SMC_COSTS;
    if (!DS) throw new Error('smc-dataset.js manquant');
    if (typeof W.simulateMTF !== 'function') throw new Error('smc-backtest-mtf.js manquant');
    const mode = cfg.mode || 'h1m15';
    const tfs = TF_OF[mode];
    if (!tfs) throw new Error('Mode multi-TF inconnu : ' + mode);
    const symbol = cfg.symbol;
    const baseTf = tfs[tfs.length - 1];
    const base = DS.get(symbol, baseTf);
    if (!base || base.length < 300) throw new Error('Jeu de données insuffisant pour ' + symbol + ' ' + baseTf + ' — clique « Geler le jeu de données » (le lancement gèle aussi automatiquement)');
    const series = {};
    for (const tf of tfs) {
      const c = DS.get(symbol, tf);
      if (!c) throw new Error('Jeu de données manquant : ' + symbol + ' ' + tf);
      series[tf] = c;
    }
    const costs = COSTS ? COSTS.loadCfg() : null;
    const folds = buildFolds(base.length, cfg.folds);
    if (!folds.length) throw new Error('Pas assez de bougies figées pour ' + (cfg.folds || 4) + ' fenêtres (≥ ' + (100 + (cfg.folds || 4) * 50) + ')');
    /* Seuil de verdict : 100 trades OOS par défaut (validation honnête).
       50 ou 30 restent possibles mais sont explicitement exploratoires. */
    const minOos = Math.max(10, +cfg.minOos || MIN_OOS_TRADES);

    const entryModes = cfg.entryModes || ENTRY_MODES;
    const common = {
      bal: +cfg.bal || 1000,
      riskPct: +cfg.riskPct || 1,
      minConf: +cfg.minConf || 55,
      minRR: +cfg.minRR || 2,
      costs,
    };

    const rows = [];
    for (const fold of folds) {
      const oosStartT = base[fold.oosStart].time;
      const oosEndT = base[fold.oosEnd - 1].time + 1;
      const isSeries = {}, oosSeries = {};
      for (const tf of tfs) {
        isSeries[tf] = sliceByTime(series[tf], oosStartT - 1);
        oosSeries[tf] = series[tf].slice(0, fold.oosEnd);
      }
      const isRuns = [];
      for (const em of entryModes) {
        let stats = null, gates = null;
        try {
          const raw = W.simulateMTF(isSeries, mode, em, common);
          stats = computeStats(raw.trades);
          gates = raw.gates || null;
        } catch (e) { stats = { n: 0, error: String(e && e.message || e) }; }
        isRuns.push({ entryMode: em, stats, gates });
      }
      const best = pickBest(isRuns, cfg.minIsTrades);
      let oos = { n: 0, winRate: 0, expectancyR: 0, pf: 0, maxDDR: 0, totalR: 0 };
      let oosGates = null;
      if (best) {
        const raw = W.simulateMTF(oosSeries, mode, best.entryMode, common);
        oosGates = raw.gates || null;
        const all = raw.trades
          .filter((t) => t.entryTime == null || t.entryTime >= oosStartT);
        oos = computeStats(all);
      }
      rows.push({
        fold: rows.length + 1,
        oosFrom: new Date(oosStartT * 1000).toISOString().slice(0, 10),
        oosTo: new Date((oosEndT - 1) * 1000).toISOString().slice(0, 10),
        chosen: best ? best.entryMode : '—',
        is: best ? best.stats : { n: 0, expectancyR: 0 },
        oos,
        gates: oosGates || (best ? best.gates : (isRuns[0] && isRuns[0].gates) || null),
      });
    }

    let oosTotalR = 0, oosN = 0, wins = 0, gp = 0, gl = 0;
    let eq = 0, peak = 0, maxDD = 0;
    for (const r of rows) {
      oosN += r.oos.n; oosTotalR += r.oos.totalR;
      wins += Math.round(r.oos.n * r.oos.winRate);
      gp += r.oos.totalR > 0 ? r.oos.totalR : 0;
      gl += r.oos.totalR < 0 ? -r.oos.totalR : 0;
    }
    const verdict = oosN < minOos
      ? 'DONNÉES INSUFFISANTES — ' + oosN + ' trades OOS sur ' + minOos + ' requis : aucun verdict de rentabilité possible.'
      : (oosTotalR > 0 ? 'Edge OOS positif sur ce jeu figé (' + oosN + ' trades' + (minOos < MIN_OOS_TRADES ? ', seuil exploratoire ' + minOos : '') + ') — reste exploratoire, pas une garantie.' : 'Aucun edge OOS démontré (' + oosN + ' trades OOS).');
    const agg = {};
    for (const r of rows) for (const [k, v] of Object.entries(r.gates || {})) agg[k] = (agg[k] || 0) + v;
    return {
      symbol, mode, folds: rows.length, minOosTrades: minOos,
      oosTrades: oosN, oosTotalR, oosWinRate: oosN ? wins / oosN : 0,
      pf: gl > 0 ? gp / gl : (gp > 0 ? Infinity : 0),
      rows, verdict, ok: oosN >= minOos && oosTotalR > 0,
      gates: agg,
      gateLine: oosN === 0 ? gateLine(agg) : '',
    };
  }

  /* ── UI : carte injectée dans l'onglet Backtest ─────────────────────────── */
  function injectCard() {
    const panel = typeof document !== 'undefined' && document.getElementById('p-backtest');
    if (!panel || document.getElementById('wf-card')) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'wf-card';
    card.innerHTML = `
      <h2>🧪 Walk-forward (validation honnête)</h2>
      <p class="hint">Optimisation sur le passé (IS), verdict sur des données jamais vues (OOS). Sélection des instruments comme le backtest : Mode (individuel / famille / groupe) + Instrument. La <b>🌐 Cascade 3 styles</b> rejoue Tendance de fond, Intraday et Scalping sur le même jeu figé (gel des 5 TF) et donne un verdict par style — le style Swing n'est pas rejoué en walk-forward ni dans le rapport de validation : seuls ces 3 styles reçoivent un verdict. Utilise exclusivement le jeu de données figé. Le gel est <b>incrémental</b> : la deuxième fois, le téléchargement (pont Welltrade ou WebSocket Deriv) reprend là où il s'était arrêté — seules les bougies manquantes sont récupérées, et un téléchargement interrompu ne détruit jamais l'existant. Au lancement, les séries de plus de 24 h sont mises à jour automatiquement. Chaque série modifiée est <b>synchronisée automatiquement vers Supabase</b> (connexion cloud requise), et un stock local vide se restaure automatiquement depuis le cloud au démarrage. Sous le seuil de trades OOS choisi (100 par défaut — 50 et 30 sont exploratoires), aucun verdict n'est affiché.</p>
      <div class="grid2">
        <div class="field"><label for="wf-scope">Mode</label>
          <select id="wf-scope">
            <option value="single" selected>🎯 Individuel — 1 instrument</option>
            <option value="family">📁 Famille — une catégorie</option>
            <option value="group">☑️ Groupe — sélection libre</option>
          </select></div>
        <div class="field" id="wf-sym-wrap"><label for="wf-symbol">Instrument</label><select id="wf-symbol"></select></div>
        <div class="field" id="wf-fam-wrap" hidden><label for="wf-family">Famille</label><select id="wf-family"></select></div>
      </div>
      <div class="field" id="wf-grp-wrap" hidden>
        <label>Instruments (<span id="wf-count">0</span>)</label>
        <div class="groups" id="wf-groups"></div>
        <div style="margin-top:6px"><button class="btn" id="wf-all">Tout cocher</button><button class="btn" id="wf-none">Tout décocher</button></div>
      </div>
      <div class="grid3">
        <div class="field"><label for="wf-mode">Combinaison</label>
          <select id="wf-mode">
            <option value="cascade" selected>🌐 Cascade 3 styles</option>
            <option value="d1h4h1">D1 + H4 + H1 (Tendance de fond)</option>
            <option value="h4h1">H4 + H1</option>
            <option value="h1m15">H1 + M15 (Intraday)</option>
            <option value="h1m15m5">H1 + M15 + M5 (Scalping)</option>
            <option value="h4h1m5">H4 + H1 + M5</option>
          </select></div>
        <div class="field"><label for="wf-count">Bougies à geler / TF (ou période libre)</label>
          <input id="wf-count" type="text" value="2000" placeholder="2000 · 6 mois · 2 ans · 90 jours">
          <p class="hint">Nombre de bougies ou période : « 6 mois », « 2 ans », « 90 jours » — convertie en bougies pour chaque TF (plafond 5 000).</p></div>
        <div class="field"><label for="wf-folds">Fenêtres OOS</label>
          <select id="wf-folds"><option>3</option><option selected>4</option><option>6</option></select></div>
        <div class="field"><label for="wf-minoos">Verdict OOS minimum (trades)</label>
          <select id="wf-minoos"><option selected>100 — honnête</option><option>50</option><option>30 — exploratoire</option></select></div>
        <div class="field"><label for="wf-bal">Balance (€)</label><input id="wf-bal" type="number" value="1000"></div>
        <div class="field"><label for="wf-risk">Risque / trade (%)</label><input id="wf-risk" type="number" value="1" step="0.1"></div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        <button class="btn" id="wf-freeze">🧊 Geler le jeu de données</button>
        <button class="btn primary" id="wf-run">▶️ Lancer le walk-forward</button>
        <button class="btn" id="wf-export">⬇️ Exporter (JSON)</button>
        <button class="btn" id="wf-import">⬆️ Importer</button>
        <button class="btn" id="wf-cloud-push">☁️ Vers Supabase</button>
        <button class="btn" id="wf-cloud-pull">☁️ Depuis Supabase</button>
        <input id="wf-file" type="file" accept=".json" hidden>
      </div>
      <div id="wf-stock" class="hint" style="margin-top:6px"></div>
      <div id="wf-out" style="margin-top:10px"></div>`;
    panel.appendChild(card);

    const $ = (id) => document.getElementById(id);
    /* Sélection des instruments comme le backtest (Mode + Instrument) :
       individuel / famille / groupe, à la place du champ texte à virgules. */
    /* Catalogue du walk-forward : suit la source — synthétiques Welltrade
       inclus en Mix ou Welltrade (gel routé par le pont via getCandles).
       Garde typeof : le harnais de tests charge ce module seul. */
    let CATS = (typeof SYMBOLS === 'object' && SYMBOLS) || {};
    try {
      const src = (typeof anSource === 'function') ? anSource() : 'mix';
      const wt = (typeof WT_SYMBOLS === 'object' && WT_SYMBOLS) || [];
      if (wt.length && (src === 'mix' || src === 'welltrade')) {
        CATS = Object.assign({}, CATS, { 'Welltrade — Synthétiques': wt.slice() });
      }
    } catch (e) { }
    $('wf-symbol').innerHTML = Object.entries(CATS).map(([cat, list]) =>
      `<optgroup label="${cat.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))}">${list.map((s) => `<option>${String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))}</option>`).join('')}</optgroup>`).join('');
    $('wf-family').innerHTML = Object.keys(CATS).map((k) => `<option>${String(k).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))}</option>`).join('');
    $('wf-groups').innerHTML = Object.entries(CATS).map(([cat, list]) =>
      `<h4>${String(cat).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))}</h4>${list.map((s) => `<label class="chip"><input type="checkbox" class="wf-cb" value="${String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))}"> ${String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))}</label>`).join('')}`).join('');
    const btSym = $('bt-symbol') && $('bt-symbol').value;
    if (btSym) $('wf-symbol').value = btSym;
    const wfCount = () => { $('wf-count').textContent = document.querySelectorAll('.wf-cb:checked').length; };
    document.querySelectorAll('.wf-cb').forEach((cb) => cb.addEventListener('change', wfCount));
    wfCount();
    const syncScope = () => {
      const m = $('wf-scope').value;
      $('wf-sym-wrap').hidden = m !== 'single';
      $('wf-fam-wrap').hidden = m !== 'family';
      $('wf-grp-wrap').hidden = m !== 'group';
    };
    $('wf-scope').addEventListener('change', syncScope);
    syncScope();
    $('wf-all').addEventListener('click', () => { document.querySelectorAll('.wf-cb').forEach((c) => { c.checked = true; }); wfCount(); });
    $('wf-none').addEventListener('click', () => { document.querySelectorAll('.wf-cb').forEach((c) => { c.checked = false; }); wfCount(); });
    function syms() {
      const m = $('wf-scope').value || 'single';
      if (m === 'single') return [$('wf-symbol').value].filter(Boolean);
      if (m === 'family') return CATS[$('wf-family').value] || [];
      return [...document.querySelectorAll('#wf-groups .wf-cb:checked')].map((c) => c.value);
    }
    /* Cascade 3 styles = Tendance de fond + Intraday + Scalping rejoués sur le
       même jeu figé ; union des TF à geler, verdict par style. */
    const CASCADE_STYLES = [['fond', 'd1h4h1'], ['intraday', 'h1m15'], ['scalping', 'h1m15m5']];
    const CASCADE_TFS = ['D1', 'H4', 'H1', 'M15', 'M5'];
    const STYLE_LABEL = { fond: 'Tendance de fond', intraday: 'Intraday', scalping: 'Scalping' };
    /* Gel multi-TF : SMC_DATASET.freeze ne gèle qu'un TF à la fois — la
       version d'origine passait un tableau et produisait une clé invalide
       (« sym|H4,H1,M5 ») d'où « jeu de données insuffisant » au lancement.
       onRow (optionnel) journalise chaque série au fil du téléchargement :
       l'utilisateur voit la progression et la reprise en direct. */
    function fmtRow(r) {
      return r.sym + ' ' + r.tf + ' : ' + (r.ok
        ? (r.resumed ? 'reprise — +' + r.added + ' nouvelle(s) bougie(s), total ' + r.count : r.count + ' bougies')
        : 'ÉCHEC — ' + r.why);
    }
    async function freezeForMode(syms, tfs, countSpec, onRow) {
      const out = [];
      for (const tf of tfs) {
        /* Champ libre : nombre de bougies OU période (« 6 mois », « 2 ans »…)
           convertie en bougies pour CE TF (smc-period.js). */
        const cnt = W.SMC_PERIOD ? W.SMC_PERIOD.barsFor(countSpec, tf, 2000) : (Math.max(200, Math.min(5000, +countSpec || 2000)));
        const res = await W.SMC_DATASET.freeze(syms, tf, cnt);
        res.forEach((r) => { const row = Object.assign({ tf }, r); out.push(row); if (onRow) { try { onRow(row); } catch (e) { } } });
      }
      /* Synchronisation cloud automatique : seules les séries qui viennent de
         changer (nouvelles bougies ou nouvelle série) partent vers Supabase,
         sans clic — l'import continue là où le téléchargement s'est arrêté.
         Non connecté au cloud : tout reste local, sans erreur bloquante. */
      const changed = out.filter((r) => r.ok).map((r) => r.sym + '|' + r.tf);
      if (changed.length && W.SMC_CLOUD_DATASET && typeof W.SMC_CLOUD_DATASET.push === 'function') {
        try {
          const r = await W.SMC_CLOUD_DATASET.push(changed);
          if (r && r.ok && onRow) onRow(null, '☁️ Supabase : ' + r.count + ' série(s) synchronisée(s) automatiquement ✓');
        } catch (e) { /* cloud indisponible : la sauvegarde reste locale */ }
      }
      return out;
    }
    /* Séries périmées : dernier bougie fermée stockée de plus de 24 h —
       elles sont re-téléchargées automatiquement au lancement (le gel est
       incrémental : seul le manque est récupéré, l'existant est conservé). */
    const STALE_MS = 24 * 3600e3;
    function staleSeries(syms, tfs) {
      const stale = [];
      for (const s of syms) for (const tf of tfs) {
        if (!W.SMC_DATASET.has(s, tf)) continue;
        const c = W.SMC_DATASET.load(s, tf);
        const last = c && c.length ? +c[c.length - 1].time : 0;
        if (last && Date.now() - last * 1000 > STALE_MS) stale.push([s, tf]);
      }
      return stale;
    }
    function stock() {
      const st = W.SMC_DATASET.stats();
      $('wf-stock').textContent = st.length ? 'Jeu figé : ' + st.map((s) => s.key + ' (' + s.count + ' bougies, ' + new Date(s.frozenAt).toLocaleString() + ')').join(' · ') : 'Jeu figé : vide — clique sur « Geler le jeu de données » (ou lance directement le walk-forward : le gel est automatique).';
    }
    stock();
    /* Restauration automatique au démarrage : stock local vide mais des séries
       dans le cloud (après purge du Service Worker ou changement d'appareil)
       → elles reviennent sans aucune action de l'utilisateur. */
    try {
      if (!W.SMC_DATASET.stats().length && W.SMC_CLOUD_DATASET && typeof W.SMC_CLOUD_DATASET.pull === 'function') {
        W.SMC_CLOUD_DATASET.pull().then((r) => { if (r && r.ok) stock(); }).catch(() => { });
      }
    } catch (e) { }
    $('wf-freeze').addEventListener('click', async () => {
      const list = syms();
      if (!list.length) { $('wf-out').textContent = 'Choisis au moins un instrument (mode Individuel, Famille ou Groupe).'; return; }
      const mSelF = $('wf-mode').value || 'cascade';
      const isCascade = mSelF === 'cascade';
      $('wf-freeze').disabled = true;
      $('wf-out').textContent = 'Congélation en cours…';
      try {
        const tfs = isCascade ? CASCADE_TFS : TF_OF[mSelF];
        const lines = [];
        const res = await freezeForMode(list, tfs, $('wf-count').value, (r, msg) => { lines.push(msg || fmtRow(r)); $('wf-out').textContent = lines.join('\n'); });
        $('wf-out').textContent = lines.join('\n') || res.map(fmtRow).join('\n');
        stock();
      } catch (e) { $('wf-out').textContent = 'Erreur : ' + (e.message || e); }
      $('wf-freeze').disabled = false;
    });
    $('wf-run').addEventListener('click', async () => {
      const list = syms();
      if (!list.length) { $('wf-out').textContent = 'Choisis au moins un instrument (mode Individuel, Famille ou Groupe).'; return; }
      const mSel = $('wf-mode').value || 'cascade';
      const isCascade = mSel === 'cascade';
      $('wf-run').disabled = true;
      $('wf-out').textContent = 'Walk-forward en cours (peut prendre plusieurs minutes)' + (isCascade ? ' — cascade : 3 styles par instrument' : '') + '…';
      try {
        const tfs = isCascade ? CASCADE_TFS : TF_OF[mSel];
        const lines = [];
        const log = (r, msg) => { lines.push(msg || fmtRow(r)); $('wf-out').textContent = lines.join('\n'); };
        const missing = list.filter((s) => tfs.some((tf) => !W.SMC_DATASET.has(s, tf)));
        if (missing.length) {
          $('wf-out').textContent = 'Jeu figé incomplet : gel automatique de ' + missing.join(', ') + '…';
          await freezeForMode(missing, tfs, $('wf-count').value, log);
          stock();
        }
        /* Reprise automatique : les séries dont la dernière bougie fermée date
           de plus de 24 h sont étendues (gel incrémental — l'existant est
           conservé, seul le manque est téléchargé via le pont ou le WebSocket). */
        const stale = staleSeries(list, tfs);
        if (stale.length) {
          const staleSyms = [...new Set(stale.map(([s]) => s))];
          $('wf-out').textContent = (lines.length ? lines.join('\n') + '\n' : '') + 'Mise à jour de ' + stale.length + ' série(s) périmée(s) (> 24 h) : ' + staleSyms.join(', ') + '…';
          await freezeForMode(staleSyms, tfs, $('wf-count').value, log);
          stock();
        }
        const stillMissing = list.flatMap((s) => tfs.filter((tf) => !W.SMC_DATASET.has(s, tf)).map((tf) => s + ' ' + tf));
        if (stillMissing.length) throw new Error('gel impossible pour : ' + stillMissing.join(', ') + ' — vérifie l\'instrument et la connexion Deriv, puis réessaie');
        const folds = +$('wf-folds').value, bal = +$('wf-bal').value, riskPct = +$('wf-risk').value;
        const minOos = +String($('wf-minoos').value).split(' ')[0] || 100;
        const reports = [];
        for (const s of list) {
          if (isCascade) {
            for (const [key, mode] of CASCADE_STYLES) {
              const r = await run({ symbol: s, mode, folds, bal, riskPct, minOos });
              r.style = key;
              reports.push(r);
            }
          } else {
            reports.push(await run({ symbol: s, mode: mSel, folds, bal, riskPct, minOos }));
          }
        }
        const renderCard = (r) => `
          <div class="card" style="margin-top:8px">
            <strong>${r.symbol}${r.style ? ' · <span style="color:#3d6fb4">' + STYLE_LABEL[r.style] + '</span>' : ''} · ${r.mode} · ${r.folds} fenêtres</strong>
            <p style="margin:6px 0"><em>${r.verdict}</em></p>
            ${r.oosTrades === 0 && r.gateLine ? '<p class="hint" style="margin:4px 0">🔎 Pourquoi aucun trade — ' + r.gateLine + '</p>' : ''}
            <table style="width:100%;border-collapse:collapse;font-size:13px">
              <tr style="text-align:left"><th>Fenêtre OOS</th><th>Choix IS</th><th>Trades IS</th><th>Exp. IS (R)</th><th>Trades OOS</th><th>Réussite OOS</th><th>Exp. OOS (R)</th><th>Total OOS (R)</th></tr>
              ${r.rows.map((w) => `<tr><td>${w.oosFrom} → ${w.oosTo}</td><td>${w.chosen}</td><td>${w.is.n}</td><td>${(+w.is.expectancyR).toFixed(3)}</td><td>${w.oos.n}</td><td>${(w.oos.winRate * 100).toFixed(0)}%</td><td>${(+w.oos.expectancyR).toFixed(3)}</td><td>${(+w.oos.totalR).toFixed(2)}</td></tr>`).join('')}
            </table>
          </div>`;
        let html = '';
        if (isCascade) {
          const bySym = {};
          reports.forEach((r) => { (bySym[r.symbol] = bySym[r.symbol] || []).push(r); });
          html = Object.entries(bySym).map(([s, rs]) => {
            const okN = rs.filter((r) => r.ok).length;
            return `<p class="hint" style="margin-top:12px"><b>🌐 Cascade — ${s}</b> : ${okN}/3 style(s) validé(s) hors échantillon (sous le seuil OOS choisi — 100 par défaut, 50/30 exploratoires — pas de verdict, c'est voulu).</p>` + rs.map(renderCard).join('');
          }).join('');
        } else {
          html = reports.map(renderCard).join('');
        }
        $('wf-out').innerHTML = html;
      } catch (e) { $('wf-out').textContent = 'Erreur : ' + (e.message || e); }
      $('wf-run').disabled = false;
    });
    $('wf-export').addEventListener('click', () => {
      const json = W.SMC_DATASET.exportJSON();
      const blob = new Blob([json], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'smc-dataset-' + new Date().toISOString().slice(0, 10) + '.json';
      a.click(); URL.revokeObjectURL(a.href);
    });
    $('wf-import').addEventListener('click', () => $('wf-file').click());
    /* Sauvegarde/restauration du jeu figé dans Supabase (frozen_series, par
       utilisateur) — survit à la purge du Service Worker et change d'appareil. */
    $('wf-cloud-push').addEventListener('click', async () => {
      const api = W.SMC_CLOUD_DATASET;
      if (!api) { $('wf-out').textContent = 'Module cloud indisponible ( recharge la page ).'; return; }
      $('wf-cloud-push').disabled = true;
      $('wf-out').textContent = 'Sauvegarde du jeu figé vers Supabase…';
      const r = await api.push();
      $('wf-out').textContent = r.ok ? '☁️ ' + r.count + ' série(s) sauvegardée(s) dans Supabase ✓' : 'Cloud : ' + r.why;
      $('wf-cloud-push').disabled = false;
    });
    $('wf-cloud-pull').addEventListener('click', async () => {
      const api = W.SMC_CLOUD_DATASET;
      if (!api) { $('wf-out').textContent = 'Module cloud indisponible ( recharge la page ).'; return; }
      $('wf-cloud-pull').disabled = true;
      $('wf-out').textContent = 'Restauration du jeu figé depuis Supabase…';
      const r = await api.pull();
      $('wf-out').textContent = r.ok ? '☁️ ' + r.count + ' série(s) restaurée(s) depuis Supabase ✓' : 'Cloud : ' + r.why;
      if (r.ok) stock();
      $('wf-cloud-pull').disabled = false;
    });
    $('wf-file').addEventListener('change', (ev) => {
      const f = ev.target.files[0];
      if (!f) return;
      const fr = new FileReader();
      fr.onload = () => {
        try { const n = W.SMC_DATASET.importFromText(fr.result); stock(); $('wf-out').textContent = n + ' série(s) importée(s).'; }
        catch (e) { $('wf-out').textContent = 'Import refusé : ' + (e.message || e); }
      };
      fr.readAsText(f);
    });
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }

  W.SMC_WF = { computeStats, buildFolds, pickBest, run, gateLine, MIN_OOS_TRADES };
  console.info('[SMC] walk-forward IS/OOS prêt (verdict bloqué sous ' + MIN_OOS_TRADES + ' trades OOS)');
})();
