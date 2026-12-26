/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · CASCADE MULTI-STYLES (Tendance de fond → Intraday → Scalping)
   ---------------------------------------------------------------------------
   Logique demandée :
   1. Le même instrument est analysé automatiquement dans les 4 styles, du
      plus large au plus fin : Tendance de fond (D1+H4+H1) → Swing (H4+H1+M15)
      → Intraday (H1+M15) → Scalping (H1+M15+M5). Les bougies sont chargées UNE fois par TF et
      partagées entre les styles (pas de triple téléchargement).
   2. Avant affichage : les DOUBLONS sont vérifiés et comparés — un même
      setup vu par plusieurs styles est fusionné (styles listés, meilleurs
      niveaux : R/R max), et les signaux OPPOSÉS sur le même instrument
      (conflit entre styles) sont éliminés : seuls les bons setups passent.
   3. Alertes Telegram : un setup VALIDÉ est déterminé par ses conditions métier
      (confirmation SMC multi-styles + corrélation non contredite + garde-fou IA).
      Telegram n'est JAMAIS une condition : s'il n'est pas configuré, le setup
      reste validé (alerte locale) ; s'il est configuré, il reçoit le message
      avec le TYPE de trade : Tendance de fond / Intraday / Scalping — et
      « confirmé » quand plusieurs styles l'ont détecté.
   Jamais bloquant : si la corrélation est indisponible ou Agnes absente,
   le signal est affiché dans le rapport mais l'envoi suit les règles du
   garde-fou existant.

   API : window.SMC_CASCADE { STYLES, dedupeSignals, dedupeBacktest, analyze, run, styleLabel }
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.__SMC_CASCADE__) return;
  W.__SMC_CASCADE__ = true;

  const STYLES = {
    fond: { label: 'Tendance de fond', mode: 'd1h4h1', tfs: ['D1', 'H4', 'H1'] },
    swing: { label: 'Swing', mode: 'h4h1m15', tfs: ['H4', 'H1', 'M15'] },
    intraday: { label: 'Intraday', mode: 'h1m15', tfs: ['H1', 'M15'] },
    scalping: { label: 'Scalping', mode: 'h1m15m5', tfs: ['H1', 'M15', 'M5'] },
  };
  const ORDER = ['fond', 'swing', 'intraday', 'scalping'];
  const MERGE_TOLERANCE = 0.005;   // 0,5 % du prix : deux entrées plus proches = même setup
  const AUDIT_TIMEOUT_MS = 45000;

  function styleLabel(key) { return (STYLES[key] || {}).label || key; }

  /* ── Cœur pur : dédoublonnage et comparaison (testable) ──────────────────── */
  /* signals : [{sym, style, signal:'ACHAT'|'VENTE', en, sl, tp, rr, conf}]   */
  function dedupeSignals(signals, tolerancePct) {
    const tol = tolerancePct == null ? MERGE_TOLERANCE : tolerancePct;
    const valid = (signals || []).filter((s) => s && (s.signal === 'ACHAT' || s.signal === 'VENTE') && Number.isFinite(+s.en) && +s.en > 0);
    const groups = [];
    for (const s of valid) {
      let g = groups.find((g) => g[0].sym === s.sym && g[0].signal === s.signal
        && Math.abs(g[0].en - s.en) <= Math.max(g[0].en, s.en) * tol);
      if (g) g.push(s); else groups.push([s]);
    }
    const kept = [];
    for (let i = 0; i < groups.length; i++) {
      const other = groups.find((g, j) => j !== i && g[0].sym === groups[i][0].sym
        && g[0].signal !== groups[i][0].signal
        && Math.abs(g[0].en - groups[i][0].en) <= Math.max(g[0].en, groups[i][0].en) * tol);
      if (other) continue;   // conflit entre styles sur le même niveau : les deux tombent
      const g = groups[i].slice().sort((a, b) => (+b.rrNum || +b.rr || 0) - (+a.rrNum || +a.rr || 0));
      const best = g[0];
      kept.push(Object.assign({}, best, {
        styles: g.map((x) => x.style),
        confirmed: g.length > 1,
        mergedCount: g.length,
        conf: Math.max.apply(null, g.map((x) => +x.conf || 0)),
      }));
    }
    kept.sort((a, b) => (b.confirmed - a.confirmed) || ((+b.rrNum || 0) - (+a.rrNum || 0)));
    return kept;
  }

  function typeText(sig) {
    const labels = (sig.styles || []).map(styleLabel);
    return labels.length ? labels.join(' + ') : '—';
  }

  /* ── Cœur pur : dédoublonnage des trades de backtest entre styles ───────── */
  /* tradesByStyle : { style: [trade] } ; deux trades de styles différents,
     même sens, entrées rapprochées dans le temps = setup confirmé. */
  function dedupeBacktest(tradesByStyle, toleranceMs) {
    const styles = Object.keys(tradesByStyle || {});
    const per = {};
    for (const st of styles) {
      const ts = (tradesByStyle[st] || []).filter((t) => t && Number.isFinite(+t.R));
      per[st] = { n: ts.length, totalR: +ts.reduce((s, t) => s + t.R, 0).toFixed(2) };
    }
    const confirmed = [];
    for (let i = 0; i < styles.length; i++) {
      for (let j = i + 1; j < styles.length; j++) {
        for (const a of tradesByStyle[styles[i]] || []) {
          for (const b of tradesByStyle[styles[j]] || []) {
            if (a.direction !== b.direction) continue;
            if (!Number.isFinite(+a.entryTime) || !Number.isFinite(+b.entryTime)) continue;
            if (Math.abs(+a.entryTime - +b.entryTime) <= toleranceMs) confirmed.push({ styles: [styles[i], styles[j]], direction: a.direction, entryTime: a.entryTime, R: +((+a.R + +b.R) / 2).toFixed(2) });
          }
        }
      }
    }
    return { per, confirmedCount: confirmed.length, confirmed };
  }

  /* ── Analyse cascade d'un instrument (navigateur) ────────────────────────── */
  /* opts : { minRR, minConf, delayMs, stopFloor, atrFn } — les seuils passés
     explicitement (scanner du marché) priment sur les champs de l'onglet Analyse. */
  async function analyze(symbol, opts) {
    opts = opts || {};
    if (typeof W.getCandles !== 'function') throw new Error('moteur de données indisponible (getCandles non exposé)');
    const $v = (id, d) => { const e = (W.document && W.document.getElementById(id)) || null; const n = e ? +e.value : NaN; return Number.isFinite(n) ? n : d; };
    const minRR = opts.minRR != null && Number.isFinite(+opts.minRR) ? +opts.minRR : $v('an-rr', 3);
    const minConf = opts.minConf != null && Number.isFinite(+opts.minConf) ? +opts.minConf : $v('an-conf', 0);
    const delayMs = Number.isFinite(+opts.delayMs) ? Math.max(0, +opts.delayMs) : 150;
    const allTfs = ['D1', 'H4', 'H1', 'M15', 'M5'];
    const resByTf = {}, candlesByTf = {};
    for (const tf of allTfs) {
      try {
        const c = (await W.getCandles(symbol, tf, 200)).slice(0, -1);
        const r = W.analyzeTF ? W.analyzeTF(c) : null;
        if (r) { resByTf[tf] = r; candlesByTf[tf] = c; }
      } catch (e) { /* un TF manquant retire seulement les styles qui l'exigent */ }
      await new Promise((r) => setTimeout(r, delayMs));
    }
    const raw = [], diag = [];
    for (const key of ORDER) {
      const st = STYLES[key];
      const subset = {};
      const missing = [];
      for (const tf of st.tfs) { if (!resByTf[tf]) missing.push(tf); else subset[tf] = resByTf[tf]; }
      const label = styleLabel(key);
      if (missing.length || !W.synthesize) { diag.push({ key, label, note: 'données insuffisantes' + (missing.length ? ' (' + missing.join(', ') + ')' : '') }); continue; }
      const syn = W.synthesize(subset, st.mode);
      if (!syn) { diag.push({ key, label, note: 'synthèse indisponible' }); continue; }
      if (syn.signal === 'ATTENDRE') { diag.push({ key, label, note: 'ATTENDRE — direction non tranchée (conf ' + syn.conf + '%)' }); continue; }
      if (syn.conf < minConf) { diag.push({ key, label, note: syn.signal + ' : conf ' + syn.conf + '% < minimum ' + minConf + '%' }); continue; }
      const finest = st.tfs[st.tfs.length - 1];
      const candles = candlesByTf[finest];
      const px = candles && candles.length ? candles[candles.length - 1].close : null;
      if (px == null) { diag.push({ key, label, note: 'prix indisponible' }); continue; }
      const lv = W.levels ? W.levels(subset, syn, px) : null;
      if (!lv || !(lv.rrNum >= minRR)) { diag.push({ key, label, note: syn.signal + ' : R/R ' + (lv && Number.isFinite(lv.rrNum) ? lv.rrNum.toFixed(2) : '?') + ' < minimum ' + minRR }); continue; }
      if (W.smcInvalidation) {
        const inv = W.smcInvalidation(subset, syn, lv, px);
        if (inv) { diag.push({ key, label, note: syn.signal + ' invalidé : ' + inv }); continue; }
      }
      if (W.SMC_DECIDE) {
        const d = W.SMC_DECIDE.decide(subset, syn, px, W.SMC_DECIDE.settings({ mtf: st.mode, minRR, minConf, stopFloor: opts.stopFloor }));
        if (!d.ok) { diag.push({ key, label, note: syn.signal + ' refusé par le moteur : ' + d.reason }); continue; }
      }
      const atr = typeof opts.atrFn === 'function' ? opts.atrFn(candles) : null;
      raw.push({ sym: symbol, style: key, signal: syn.signal, en: lv.en, sl: lv.sl, tp: lv.tp, rr: lv.rr, rrNum: lv.rrNum, conf: syn.conf, atr });
      diag.push({ key, label, note: '✅ ' + syn.signal + ' retenu (conf ' + syn.conf + '% · R/R 1:' + (Number.isFinite(lv.rrNum) ? lv.rrNum.toFixed(2) : '?') + ')' });
    }
    return { symbol, raw, deduped: dedupeSignals(raw), diag };
  }

  /* ── Alerte Telegram : corrélation + IA ────────────────────────────────────
     RÈGLE DE VALIDATION : un setup est VALIDÉ par ses conditions métier —
     confirmation SMC (cascade, moteur de décision) + corrélation non contredite.
     Telegram n'est JAMAIS une condition : s'il est absent, le setup reste
     validé et l'alerte reste locale. S'il est présent et échoue, le setup
     reste validé également (seule l'alerte est perdue). */
  async function sendIfValidated(sig, source) {
    const out = { sig, sent: false, validated: true, why: '', note: '' };
    const src = source || 'cascade';
    try {
      if (W.SMC_CORR && typeof W.SMC_CORR.liveVerdict === 'function') {
        const v = await W.SMC_CORR.liveVerdict(sig.sym, sig.signal);
        if (v && v.status === 'contredit') { out.validated = false; out.why = 'corrélation contredite'; return out; }
        if (v) sig.correlation = v.label || v.status;
      }
    } catch (e) { /* corrélation indisponible : les autres filtres s'appliquent */ }
    const CFG = W.AGNES_CONFIG, E = W.AGNES_ENGINE;
    if (E && typeof E.riskPreCheck === 'function') {
      try { if (await E.riskPreCheck(sig, src)) { out.validated = false; out.why = 'risque refusé (RiskGuard)'; return out; } } catch (e) { /* garde-fou indisponible : les autres filtres s'appliquent */ }
    }
    const gateOn = CFG && CFG.cfg().gateTelegram !== false;
    if (gateOn && CFG.hasKey() && CFG.canCall().ok && E) {
      let rec = null;
      try {
        rec = await Promise.race([
          E.auditSignal(sig, { source: src, timeframe: sig.styles.join('+'), mtfTrend: W.__SMC_TREND_TEXT__ || '', styles: sig.styles.map(styleLabel), mergedCount: sig.mergedCount != null ? sig.mergedCount : sig.styles.length }),
          new Promise((r) => setTimeout(() => r(null), AUDIT_TIMEOUT_MS)),
        ]);
      } catch (e) { }
      if (rec && rec.status === 'ok' && E.verdictAllows(rec.analysis) === false) {
        out.validated = false;
        out.why = 'Agnes : ' + rec.analysis.assessment;
        return out;
      }
    }
    if (typeof W.tgCfg !== 'function' || !(W.tgCfg() || {}).token || !(W.tgCfg() || {}).chatId) {
      out.note = 'Telegram non configuré — alerte locale seulement';
      return out;
    }
    const types = typeText(sig);
    const head = '📡 *' + (src === 'cascade' ? 'CASCADE' : 'SCAN CASCADE') + ' — ' + (sig.sym || '?') + '* · Type : *' + types + '*' + (sig.confirmed ? ' · ✅ Setup confirmé (' + sig.mergedCount + ' styles)' : '');
    const ok = await W.tgSendSignal(sig, src, head);
    out.sent = !!ok;
    if (!ok) out.why = 'envoi Telegram échoué';
    return out;
  }

  /* ── Backtest cascade : les 4 styles sur le même instrument, bougies partagées ── */
  const BT_SEC = { M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400 };
  const BT_TOLERANCE_SEC = 7200;   // même instant de marché à ±2 h entre styles

  async function runBacktest(symbol, opts) {
    const o = opts || {};
    const $ = (id) => (W.document && W.document.getElementById(id)) || {};
    const count = Math.min(5000, o.count || (+$('bt-n').value || 2000));
    const bal = o.bal || (+$('bt-bal').value || 1000);
    const riskPct = o.riskPct || (+$('bt-risk').value || 1);
    const minConf = o.minConf || (+$('bt-minconf').value || 55);
    const minRR = o.minRR || (+$('bt-rr').value || 2);
    if (typeof W.loadSeries !== 'function') throw new Error('Moteur de backtest multi-TF indisponible');
    const candles = {};
    for (const tf of ['D1', 'H4', 'H1', 'M15', 'M5']) {
      candles[tf] = (await W.loadSeries(symbol, [tf], Math.min(5000, Math.max(60, Math.round(count * (300 / BT_SEC[tf]) * 3)))))[tf];
      await new Promise((r) => setTimeout(r, 200));
    }
    const costs = (W.SMC_COSTS && W.SMC_COSTS.loadCfg) ? W.SMC_COSTS.loadCfg() : undefined;
    const runs = {}, tradesByStyle = {};
    for (const key of ORDER) {
      const st = STYLES[key];
      const series = {};
      for (const tf of st.tfs) series[tf] = candles[tf];
      const r = W.simulateMTF(series, st.mode, 'edge', { minConf, minRR, bal, riskPct, costs });
      runs[key] = r;
      tradesByStyle[key] = r.trades;
    }
    const dedup = dedupeBacktest(tradesByStyle, BT_TOLERANCE_SEC);
    return { symbol, runs, tradesByStyle, dedup, candles };
  }

  function summarizeRun(r) {
    const ts = r.trades;
    const wins = ts.filter((t) => t.R > 0);
    const gp = wins.reduce((s, t) => s + t.R, 0);
    const gl = -ts.filter((t) => t.R <= 0).reduce((s, t) => s + t.R, 0);
    return {
      n: ts.length,
      wr: ts.length ? (wins.length / ts.length) * 100 : 0,
      R: +ts.reduce((s, t) => s + t.R, 0).toFixed(2),
      pf: gl > 0 ? +(gp / gl).toFixed(2) : (gp > 0 ? '∞' : 0),
      final: +r.final.toFixed(2),
    };
  }

  /* ── UI : carte cascade dans l'onglet Backtest ───────────────────────────── */
  function ensureBtBox() {
    if (typeof document === 'undefined') return null;
    const panel = document.getElementById('p-backtest');
    if (!panel) return null;
    let el = document.getElementById('bt-cascade');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'bt-cascade';
    el.className = 'card';
    el.style.marginTop = '10px';
    el.innerHTML = `
      <h2>🌐 Cascade 4 styles (backtest)</h2>
      <p class="hint">Rejoue le même instrument dans les 4 styles — Tendance de fond (D1+H4+H1) → Swing (H4+H1+M15) → Intraday (H1+M15) → Scalping (H1+M15+M5) — avec les paramètres ci-dessus. Les bougies sont chargées une seule fois par TF. Les doublons entre styles sont comparés : seuls les setups confirmés par au moins 2 styles sont listés comme « confirmés ».</p>
      <button class="btn" id="bt-cascade-run">🌐 Lancer la cascade (4 styles)</button>
      <div id="bt-cascade-out" class="hint" style="margin-top:8px">Utilise les réglages du backtest (instrument, bougies, confiance, R/R, balance, risque).</div>`;
    panel.appendChild(el);
    const btn = document.getElementById('bt-cascade-run');
    if (btn && !btn.dataset.cascadeWired) {
      btn.dataset.cascadeWired = '1';
      btn.addEventListener('click', async () => {
        const out = document.getElementById('bt-cascade-out');
        const sym = (document.getElementById('bt-symbol') || {}).value;
        if (!sym) { if (out) out.textContent = 'Choisis d\'abord un instrument.'; return; }
        btn.disabled = true;
        if (out) out.textContent = 'Cascade backtest en cours : Tendance de fond → Intraday → Scalping…';
        try {
          const res = await runBacktest(sym);
          renderBt(res, out);
        } catch (e) { if (out) out.textContent = 'Cascade backtest indisponible : ' + (e.message || e); }
        btn.disabled = false;
      });
    }
    return el;
  }

  function renderBt(res, out) {
    const lines = ORDER.map((k) => {
      const s = summarizeRun(res.runs[k]);
      return '<div style="margin:3px 0"><b>' + esc(styleLabel(k)) + '</b> : ' + s.n + ' trades · WR ' + s.wr.toFixed(1) + '% · R total ' + s.R
        + ' · PF ' + s.pf + ' · balance finale ' + s.final + ' €</div>';
    }).join('');
    const conf = res.dedup.confirmed.map((c) => '<div style="margin:2px 0">✅ ' + esc(c.direction.toUpperCase())
      + ' — ' + esc(styleLabel(c.styles[0])) + ' + ' + esc(styleLabel(c.styles[1]))
      + ' — entrée ' + esc(new Date(c.entryTime * 1000).toISOString().replace('T', ' ').slice(0, 16))
      + ' — R moyen ' + c.R + '</div>').join('');
    out.innerHTML = lines
      + '<div style="margin-top:8px"><b>Setups confirmés (détection dans ≥ 2 styles, ±2 h) : '
      + res.dedup.confirmedCount + '</b></div>'
      + (conf || '<div class="hint">Aucun setup confirmé par plusieurs styles sur cette période.</div>')
      + '<p class="hint">Un setup « confirmé » n\'est pas une garantie de rentabilité : la preuve reste la validation walk-forward hors échantillon (onglet Validation).</p>';
  }

  /* ── UI : carte dans l'onglet Analyse + exécution automatique ────────────── */
  function box() { return typeof document !== 'undefined' ? document.getElementById('cascade-box') : null; }
  function ensureBox() {
    const report = typeof document !== 'undefined' ? document.getElementById('report') : null;
    if (!report) return null;
    let el = box();
    if (!el) {
      el = document.createElement('div');
      el.id = 'cascade-box';
      el.style.cssText = 'margin-top:10px';
      el.innerHTML = `
      <div style="border:1px solid var(--blue,#3b82f6);border-radius:12px;padding:10px 12px">
        <div class="small"><b>🌐 Cascade 4 styles</b> — Tendance de fond → Swing → Intraday → Scalping</div>
        <div id="cascade-out" class="hint" style="margin-top:6px">Lance une analyse : la cascade s'exécute automatiquement, dédoublonne les setups ; un setup est validé par ses conditions (confirmation SMC + corrélation non contredite) — Telegram n'est qu'une alerte optionnelle, jamais une condition.</div>
        <div style="margin-top:6px"><button class="btn" id="cascade-run">🌐 Relancer la cascade</button></div>
      </div>`;
      report.appendChild(el);
    }
    const btn = document.getElementById('cascade-run');
    if (btn && !btn.dataset.cascadeWired) {
      btn.dataset.cascadeWired = '1';
      btn.addEventListener('click', () => {
        const sym = (document.getElementById('symbol') || {}).value;
        if (sym) run(sym, el);
      });
    }
    return el;
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  function render(res, out) {
    const el = out || box();
    if (!el) return;
    const outEl = el.querySelector('#cascade-out');
    if (!outEl) return;
    const styleColor = (k) => (k === 'fond' ? '#3d6fb4' : k === 'intraday' ? '#d9a21b' : '#8e6fd6');
    const styleBadge = (k) => '<span style="background:' + styleColor(k) + ';color:#fff;font-size:10px;font-weight:600;padding:1px 7px;border-radius:8px;margin-left:6px;vertical-align:middle">' + esc(styleLabel(k)) + '</span>';
    const diagHtml = (res.diag || []).map((d) => '<div style="margin:2px 0">· <b>' + esc(d.label) + '</b> : ' + esc(d.note) + '</div>').join('');
    if (!res.raw.length) {
      outEl.innerHTML = '<div style="margin-bottom:4px"><b>Aucun setup retenu — détail par style :</b></div>' + (diagHtml || 'Aucun setup détecté dans les 4 styles (ou confiance minimale non atteinte).');
      return;
    }
    const num = (v) => (Number.isFinite(+v) ? (+v).toFixed(2) : '—');
    const setupCard = (s) => {
      const badge = s.confirmed
        ? '<span class="tag bull" style="margin-left:6px">✅ confirmé (' + s.mergedCount + ' styles)</span>'
        : '<span class="tag" style="margin-left:6px;background:#6b768622;color:#6b7686">style unique</span>';
      const validated = s.validated !== false;
      const status = s.sent
        ? '<div class="hint" style="margin-top:4px;color:var(--green,#22c55e)">✅ setup validé · 📤 envoyé sur Telegram</div>'
        : !validated
          ? '<div class="hint down" style="margin-top:4px">écarté : ' + esc(s.why) + '</div>'
          : '<div class="hint" style="margin-top:4px;color:var(--green,#22c55e)">✅ setup validé · alerte locale' + (s.note ? ' (' + esc(s.note) + ')' : '') + '</div>'
            + (s.why ? '<div class="hint down" style="margin-top:2px">Telegram : ' + esc(s.why) + '</div>' : '');
      return '<div style="border:1px solid var(--line,#2a2f3a);border-radius:10px;padding:8px 10px;margin:6px 0">'
        + '<div style="display:flex;align-items:center;flex-wrap:wrap;gap:4px"><b style="font-size:14px">' + esc(s.signal) + '</b>'
        + '<span style="color:var(--dim,#8b93a3)">· ' + esc(s.sym || '') + '</span>'
        + (s.styles || []).map(styleBadge).join('') + badge + '</div>'
        + '<div class="pr" style="margin:6px 0 2px"><div>Entrée<b class="mono">' + esc(num(s.en)) + '</b></div>'
        + '<div>SL<b class="mono">' + esc(num(s.sl)) + '</b></div>'
        + '<div>TP<b class="mono">' + esc(num(s.tp)) + '</b></div>'
        + '<div>R/R<b class="mono">' + esc(Number.isFinite(+s.rrNum) ? '1:' + (+s.rrNum).toFixed(2) : (s.rr || '—')) + '</b></div></div>'
        + '<div class="hint">confiance ' + esc(s.conf != null ? s.conf : '—') + '%</div>'
        + status + '</div>';
    };
    outEl.innerHTML = (res.deduped.length ? '<div style="margin-bottom:4px"><b>' + res.deduped.length + ' setup' + (res.deduped.length > 1 ? 's' : '') + ' retenu' + (res.deduped.length > 1 ? 's' : '') + ' (après dédoublonnage) :</b></div>' + res.deduped.map(setupCard).join('')
      : '<div style="margin-bottom:4px"><b>Tous les setups détectés étaient en conflit entre styles : rien n\'est retenu.</b></div>')
      + '<details style="margin-top:8px"><summary class="hint" style="cursor:pointer">Détail par style (' + (res.diag || []).length + ')</summary><div style="margin:6px 0 0 8px">' + (diagHtml || '—') + '</div></details>';
  }

  async function run(symbol, outEl) {
    const el = outEl || ensureBox();
    if (!el) return null;
    const outEl2 = el.querySelector('#cascade-out');
    if (outEl2) outEl2.textContent = 'Cascade en cours : Tendance de fond → Intraday → Scalping…';
    let res;
    try { res = await analyze(symbol); }
    catch (e) { if (outEl2) outEl2.textContent = 'Cascade indisponible : ' + (e.message || e); return null; }
    for (const s of res.deduped) {
      const r = await sendIfValidated(s);
      s.sent = r.sent; s.why = r.why; s.validated = r.validated !== false; s.note = r.note || '';
    }
    render(res, el);
    return res;
  }

  /* Exécution automatique après chaque analyse SMC (comme la confluence). */
  function wrapRenderReport() {
    if (typeof W.renderReport !== 'function' || W.__SMC_CASCADE_WRAP__) return;
    W.__SMC_CASCADE_WRAP__ = true;
    const legacy = W.renderReport;
    W.renderReport = function (res, syn, lv, price, sym) {
      const out = legacy.apply(this, arguments);
      try { run(sym); } catch (e) { }
      return out;
    };
  }

  function boot() {
    wrapRenderReport();
    ensureBox();
    ensureBtBox();
  }
  boot();

  W.SMC_CASCADE = { STYLES, ORDER, MERGE_TOLERANCE, AUDIT_TIMEOUT_MS, BT_TOLERANCE_SEC, dedupeSignals, dedupeBacktest, analyze, run, sendIfValidated, runBacktest, summarizeRun, styleLabel, typeText };
  console.info('[SMC] cascade 4 styles prête (fond → swing → intraday → scalping, dédoublonnage, backtest, Telegram conditionné)');
})();
