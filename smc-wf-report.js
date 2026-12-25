/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · RAPPORT DE VALIDATION (walk-forward OOS en un clic)
   ---------------------------------------------------------------------------
   La seule preuve de rentabilité qui vaille : des performances hors
   échantillon (OOS), mises bout à bout, sur un jeu de données figé.
   Cette carte enchaîne, pour CHAQUE instrument indiqué :
     - le gel des TF nécessaires (D1, H4, H1, M15, M5 — une seule fois) ;
     - le walk-forward IS/OOS sur les 3 styles de la cascade
       (Tendance de fond D1+H4+H1, Intraday H1+M15, Scalping H1+M15+M5) ;
   puis produit un tableau de synthèse : verdict par style et verdict global
   par instrument.

   RÈGLE D'HONNÊTÉ (identique à smc-walkforward.js) : sous le seuil de trades
   OOS choisi (100 par défaut — 50 et 30 exploratoires), aucun verdict de
   rentabilité — seulement « données insuffisantes ».
   Un edge OOS positif reste exploratoire : ce n'est pas une garantie.

   API : window.SMC_WF_REPORT { STYLES, MIN_OOS_TRADES, cellVerdict, summarize }
   Dépend : SMC_DATASET, SMC_WF (smc-walkforward.js).
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_WF_REPORT) return;

  const STYLES = [
    { key: 'd1h4h1', label: 'Tendance de fond', tfs: ['D1', 'H4', 'H1'] },
    { key: 'h1m15', label: 'Intraday', tfs: ['H1', 'M15'] },
    { key: 'h1m15m5', label: 'Scalping', tfs: ['H1', 'M15', 'M5'] },
  ];
  const MIN_OOS_TRADES = 100;

  /* Pur : classe le résultat walk-forward d'un style (seuil du rapport :
     minOosTrades, 100 par défaut). */
  function cellVerdict(r) {
    if (!r || r.error) return { k: 'err', emoji: '⛔' };
    const seuil = Math.max(10, +r.minOosTrades || MIN_OOS_TRADES);
    if (!Number.isFinite(+r.oosTrades) || r.oosTrades < seuil) return { k: 'insufficient', emoji: '⚠️' };
    if (r.oosTotalR > 0) return { k: 'pass', emoji: '✅' };
    return { k: 'fail', emoji: '❌' };
  }

  /* Pur : agrège les rapports {symbol, style, oosTrades, oosTotalR, oosWinRate, error}
     en lignes par instrument avec verdict global. */
  function summarize(reports) {
    const bySym = new Map();
    for (const r of reports || []) {
      if (!r || !r.symbol) continue;
      if (!bySym.has(r.symbol)) bySym.set(r.symbol, { symbol: r.symbol, styles: {}, minOos: 0 });
      const c = cellVerdict(r);
      bySym.get(r.symbol).minOos = Math.max(bySym.get(r.symbol).minOos, Math.max(10, +r.minOosTrades || MIN_OOS_TRADES));
      bySym.get(r.symbol).styles[r.style] = {
        k: c.k, emoji: c.emoji,
        oosTrades: Number.isFinite(+r.oosTrades) ? +r.oosTrades : 0,
        oosTotalR: Number.isFinite(+r.oosTotalR) ? +r.oosTotalR : 0,
        oosWinRate: Number.isFinite(+r.oosWinRate) ? +r.oosWinRate : 0,
        error: r.error || null,
      };
    }
    const rows = Array.from(bySym.values()).map((row) => {
      let best = null;
      for (const s of STYLES) {
        const c = row.styles[s.key];
        if (c && c.k === 'pass' && (!best || c.oosTotalR > best.oosTotalR)) best = Object.assign({ style: s.label }, c);
      }
      if (best) row.verdict = { k: 'pass', text: 'Edge OOS : ' + best.style + ' (' + best.oosTrades + ' tr, +' + best.oosTotalR.toFixed(2) + ' R)' };
      else if (Object.values(row.styles).some((c) => c.k === 'insufficient')) row.verdict = { k: 'insufficient', text: 'Données insuffisantes (< ' + (row.minOos || MIN_OOS_TRADES) + ' trades OOS)' };
      else row.verdict = { k: 'fail', text: 'Aucun edge OOS démontré' };
      return row;
    }).sort((a, b) => a.symbol.localeCompare(b.symbol));
    const counts = { pass: 0, insufficient: 0, fail: 0, err: 0 };
    for (const row of rows) counts[row.verdict.k]++;
    return { rows, counts };
  }

  async function freezeNeeded(sym, tfs, count) {
    for (const tf of tfs) {
      if (W.SMC_DATASET.has(sym, tf)) continue;
      const res = await W.SMC_DATASET.freeze([sym], tf, count);
      if (!res[0] || !res[0].ok) throw new Error('gel impossible : ' + sym + ' ' + tf + ' — ' + ((res[0] && res[0].why) || 'raison inconnue'));
    }
  }

  /* ── UI : carte injectée dans l'onglet Backtest, sous la carte walk-forward ── */
  function injectCard() {
    const panel = typeof document !== 'undefined' && document.getElementById('p-backtest');
    if (!panel || document.getElementById('wfr-card')) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'wfr-card';
    card.innerHTML = `
      <h2>📋 Rapport de validation (OOS · 3 styles)</h2>
      <p class="hint">Enchaîne le walk-forward IS/OOS sur chaque instrument × les 3 styles de la cascade, sur le jeu de données figé (gel automatique des TF manquants). Verdict bloqué sous ${MIN_OOS_TRADES} trades OOS. Un edge OOS positif reste exploratoire — pas une garantie. Peut prendre plusieurs minutes : la progression s'affiche instrument par instrument.</p>
      <div class="grid3">
        <div class="field" style="grid-column:1/-1"><label for="wfr-syms">Instruments (séparés par des virgules)</label><input id="wfr-syms" type="text" placeholder="ex. EUR/USD, Volatility 75 Index, Range Break 200 Index"></div>
        <div class="field"><label for="wfr-count">Bougies à geler / TF</label>
          <select id="wfr-count"><option>1000</option><option selected>2000</option><option>5000</option></select></div>
        <div class="field"><label for="wfr-folds">Fenêtres OOS</label>
          <select id="wfr-folds"><option>3</option><option selected>4</option><option>6</option></select></div>
        <div class="field"><label for="wfr-minoos">Verdict OOS minimum (trades)</label>
          <select id="wfr-minoos"><option selected>100 — honnête</option><option>50</option><option>30 — exploratoire</option></select></div>
        <div class="field"><label for="wfr-bal">Balance</label><input id="wfr-bal" type="number" value="1000"></div>
        <div class="field"><label for="wfr-risk">Risque / trade (%)</label><input id="wfr-risk" type="number" value="0.5" step="0.1"></div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        <button class="btn primary" id="wfr-run">▶️ Générer le rapport</button>
        <button class="btn" id="wfr-audit" disabled>🤖 Faire auditer par Agnes</button>
        <button class="btn" id="wfr-export" disabled>⬇️ Exporter le rapport (JSON)</button>
      </div>
      <div id="wfr-progress" class="hint" style="margin-top:6px"></div>
      <div id="wfr-out" style="margin-top:10px"></div>`;
    panel.appendChild(card);

    const $ = (id) => document.getElementById(id);
    const sym = $('bt-symbol') && $('bt-symbol').value;
    const wfSyms = $('wf-syms') && $('wf-syms').value;
    if (wfSyms && !$('wfr-syms').value) $('wfr-syms').value = wfSyms;
    else if (sym && !$('wfr-syms').value) $('wfr-syms').value = sym;

    let lastReport = null;

    function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

    function renderSummary(rep) {
      const cell = (c) => {
        if (!c) return '<td>—</td>';
        if (c.k === 'err') return `<td>⛔ ${esc(c.error || 'erreur')}</td>`;
        return `<td>${c.emoji} ${c.oosTrades} tr · ${c.oosTotalR >= 0 ? '+' : ''}${c.oosTotalR.toFixed(2)} R · ${(c.oosWinRate * 100).toFixed(0)}%</td>`;
      };
      const vColor = { pass: 'var(--ok, #1a7f37)', insufficient: 'inherit', fail: 'var(--err, #b42318)' };
      return `
        <table style="width:100%;border-collapse:collapse;font-size:13px">
          <tr style="text-align:left"><th>Instrument</th><th>Tendance de fond (D1+H4+H1)</th><th>Intraday (H1+M15)</th><th>Scalping (H1+M15+M5)</th><th>Verdict global</th></tr>
          ${rep.rows.map((row) => `
            <tr>
              <td><strong>${esc(row.symbol)}</strong></td>
              ${cell(row.styles.d1h4h1)}${cell(row.styles.h1m15)}${cell(row.styles.h1m15m5)}
              <td style="color:${vColor[row.verdict.k]}">${row.verdict.k === 'pass' ? '✅' : row.verdict.k === 'insufficient' ? '⚠️' : '❌'} ${esc(row.verdict.text)}</td>
            </tr>`).join('')}
        </table>
        <p class="hint" style="margin-top:6px">${rep.counts.pass} instrument(s) avec edge OOS positif · ${rep.counts.insufficient} insuffisant(s) · ${rep.counts.fail} sans edge · ${rep.counts.err} en erreur.</p>
        ${rep.details}
        <p class="hint" style="margin-top:8px">⚠️ Ces verdicts portent sur le jeu figé indiqué, avec les coûts configurés. Ils ne préjugent pas des résultats futurs : mets le jeu de données à jour et relance avant chaque décision.</p>`;
    }

    function renderDetail(r) {
      if (r.error) return `<p class="hint">⛔ ${esc(r.symbol)} · ${esc(r.styleLabel)} : ${esc(r.error)}</p>`;
      return `
        <table style="width:100%;border-collapse:collapse;font-size:12px">
          <tr style="text-align:left"><th colspan="8">${esc(r.symbol)} · ${esc(r.styleLabel)} — ${r.oosTrades} trades OOS · total ${r.oosTotalR >= 0 ? '+' : ''}${(+r.oosTotalR).toFixed(2)} R</th></tr>
          <tr style="text-align:left"><th>Fenêtre OOS</th><th>Choix IS</th><th>Trades IS</th><th>Exp. IS (R)</th><th>Trades OOS</th><th>Réussite OOS</th><th>Exp. OOS (R)</th><th>Total OOS (R)</th></tr>
          ${(r.report.rows || []).map((w) => `<tr><td>${w.oosFrom} → ${w.oosTo}</td><td>${w.chosen}</td><td>${w.is.n}</td><td>${(+w.is.expectancyR).toFixed(3)}</td><td>${w.oos.n}</td><td>${(w.oos.winRate * 100).toFixed(0)}%</td><td>${(+w.oos.expectancyR).toFixed(3)}</td><td>${(+w.oos.totalR).toFixed(2)}</td></tr>`).join('')}
        </table>`;
    }

    $('wfr-run').addEventListener('click', async () => {
      const syms = $('wfr-syms').value.split(',').map((s) => s.trim()).filter(Boolean);
      if (!syms.length) { $('wfr-progress').textContent = 'Indique au moins un instrument (ex. EUR/USD, Volatility 75 Index).'; return; }
      $('wfr-run').disabled = true;
      $('wfr-export').disabled = true;
      $('wfr-out').textContent = '';
      const count = +$('wfr-count').value, folds = +$('wfr-folds').value, bal = +$('wfr-bal').value, riskPct = +$('wfr-risk').value;
      const minOos = +String($('wfr-minoos').value).split(' ')[0] || MIN_OOS_TRADES;
      const reports = [];
      try {
        for (const s of syms) {
          $('wfr-progress').textContent = '[' + (reports.length + 1) + '/' + syms.length + '] ' + s + ' : gel des données…';
          const tfs = Array.from(new Set(STYLES.flatMap((st) => st.tfs)));
          await freezeNeeded(s, tfs, count);
          for (const st of STYLES) {
            $('wfr-progress').textContent = '[' + (reports.length + 1) + '/' + syms.length + '] ' + s + ' : walk-forward ' + st.label + '…';
            try {
              const report = await W.SMC_WF.run({ symbol: s, mode: st.key, folds, bal, riskPct, minOos });
              reports.push({ symbol: s, style: st.key, styleLabel: st.label, oosTrades: report.oosTrades, oosTotalR: report.oosTotalR, oosWinRate: report.oosWinRate, report });
            } catch (e) {
              reports.push({ symbol: s, style: st.key, styleLabel: st.label, error: (e && e.message) || String(e) });
            }
          }
        }
        const sum = summarize(reports);
        sum.details = '<details style="margin-top:8px"><summary style="cursor:pointer">Détail par fenêtre OOS</summary>' +
          reports.map(renderDetail).join('<div style="height:8px"></div>') + '</details>';
        lastReport = { generatedAt: new Date().toISOString(), count, folds, bal, riskPct, minOosTrades: minOos, reports, summary: sum.rows.map((r) => ({ symbol: r.symbol, styles: r.styles, verdict: r.verdict })) };
        $('wfr-progress').textContent = 'Rapport terminé (' + syms.length + ' instrument(s) × 3 styles).';
        $('wfr-out').innerHTML = renderSummary(sum);
        $('wfr-export').disabled = false;
        $('wfr-audit').disabled = !(W.AGNES_ENGINE && W.AGNES_CONFIG && W.AGNES_CONFIG.hasKey && W.AGNES_CONFIG.hasKey());
      } catch (e) {
        $('wfr-progress').textContent = 'Erreur : ' + ((e && e.message) || e);
      }
      $('wfr-run').disabled = false;
    });

    /* Audit consultatif du rapport par Agnes : n'influence aucun verdict de la
       plateforme, respecte le plafond d'appels et le délai maximal (45 s). */
    $('wfr-audit').addEventListener('click', async () => {
      const E = W.AGNES_ENGINE;
      const out = $('wfr-audit-out') || $('wfr-out');
      if (!E || !lastReport) return;
      const CFG = W.AGNES_CONFIG;
      if (!CFG || !CFG.hasKey() || !CFG.canCall().ok) { $('wfr-progress').textContent = 'Audit Agnes indisponible : clé absente ou plafond quotidien atteint (consultatif — le rapport reste valable).'; return; }
      $('wfr-audit').disabled = true;
      $('wfr-progress').textContent = 'Agnes analyse le rapport (second avis, jusqu\'à 45 s)…';
      try {
        let rec = null;
        try {
          rec = await Promise.race([
            E.auditWalkForward(lastReport),
            new Promise((r) => setTimeout(() => r(null), 45000)),
          ]);
        } catch (e) { }
        if (!rec || !rec.ok || !rec.record || !rec.record.analysis) {
          $('wfr-progress').textContent = 'Agnes indisponible ou trop lente : aucun second avis (jamais bloquant).';
        } else {
          const A = rec.record.analysis;
          const list = (xs) => (xs && xs.length ? '<ul style="margin:4px 0;padding-left:18px">' + xs.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '<p class="hint">(aucun)</p>');
          if (!$('wfr-audit-out')) {
            const d = document.createElement('div');
            d.id = 'wfr-audit-out';
            card.appendChild(d);
          }
          $('wfr-audit-out').innerHTML = `
            <div class="card" style="margin-top:8px">
              <strong>🤖 Second avis Agnes — ${esc(A.assessment)} · ${esc(A.recommendation)}</strong>
              <p style="margin:6px 0"><em>Points favorables :</em></p>${list(A.strengths)}
              <p style="margin:6px 0"><em>Points à examiner :</em></p>${list(A.weaknesses)}
              <p style="margin:6px 0"><em>Contradictions :</em></p>${list(A.contradictions)}
              <p style="margin:6px 0"><em>Risques identifiés :</em></p>${list(A.risk_observations)}
              <p class="hint" style="margin-top:6px">${esc(A.limitations || '')} (Avis consultatif — ne constitue pas une validation.)</p>
            </div>`;
          $('wfr-progress').textContent = 'Second avis Agnes ajouté sous le rapport.';
        }
      } finally {
        $('wfr-audit').disabled = false;
      }
    });

    $('wfr-export').addEventListener('click', () => {
      if (!lastReport) return;
      const blob = new Blob([JSON.stringify(lastReport, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'smc-validation-' + new Date().toISOString().slice(0, 10) + '.json';
      a.click(); URL.revokeObjectURL(a.href);
    });
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }

  W.SMC_WF_REPORT = { STYLES, MIN_OOS_TRADES, cellVerdict, summarize };
  console.info('[SMC] rapport de validation prêt : verdict OOS par instrument × 3 styles');
})();
