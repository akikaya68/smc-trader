/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · AGNES AI — WORKBENCH phases 5–6
   ---------------------------------------------------------------------------
   - Strategy Researcher (§5.4) : examine les règles DÉTERMINISTES du moteur
     SMC et les résultats mesurés, identifie ambiguïtés et risques de
     surapprentissage, propose des HYPOTHÈSES assorties d'un protocole de
     validation. Aucune hypothèse n'est appliquée au moteur sans validation
     walk-forward mesurée — c'est encodé dans le prompt ET dans l'interface.
   - Code Auditor (§5.5) : outil développeur — relecture de code (Python,
     JavaScript, MQL5, SQL). Agnes ne modifie JAMAIS les fichiers de
     production ; la sortie reste des observations.

   API : window.AGNES_WORKBENCH { buildStrategyPayload, buildCodePayload, MAX_CODE_CHARS }
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.AGNES_WORKBENCH) return;

  const MAX_CODE_CHARS = 8000;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d == null ? null : d; }

  /* ── Payload stratégie (§5.4) : règles non négociables + mesures réelles ── */
  function buildStrategyPayload(opts) {
    opts = opts || {};
    const perf = opts.performance || null;
    return {
      strategy: {
        name: 'SMC Multi-Timeframe',
        engine: 'déterministe : analyzeTF → synthesize → levels → qualityCheck / SMC_DECIDE',
        rules_editable: false,
      },
      rules: {
        mtf_mode: String(opts.mtf || 'h1m15'),
        minRR: num(opts.minRR, 2),
        minConfidencePct: num(opts.minConf, 55),
        riskPerTradePct: num(opts.riskPct, 1),
        dailyMaxLossPct: num(opts.dailyMaxPct, 2),
        totalMaxDrawdownPct: num(opts.maxDdPct, 10),
        correlatedExposure: 'refusée (garde-fou dur)',
        entryModesTested: ['edge', 'mid', 'ote'],
      },
      performance: perf ? {
        n: perf.n, winRate: perf.winRate, profitFactor: perf.profitFactor,
        expectancy: perf.expectancy, net: perf.net, maxDrawdown: perf.maxDrawdown,
        byInstrument: perf.byInstrument, byDirection: perf.byDirection,
        notes: perf.notes,
      } : null,
      walkForward: opts.walkForward ? {
        oosTrades: num(opts.walkForward.oosTrades),
        oosTotalR: num(opts.walkForward.oosTotalR),
        profitFactor: num(opts.walkForward.pf),
        verdict: String(opts.walkForward.verdict || '').slice(0, 300),
      } : null,
      notes: [
        'Les règles du moteur ne peuvent pas être modifiées par Agnes.',
        'Toute hypothèse d\'amélioration doit être validée : backtest sur jeu figé + walk-forward hors échantillon (≥ 100 trades OOS) avant toute intégration.',
      ],
    };
  }

  /* ── Payload audit de code (§5.5) : code du développeur, plafonné ── */
  function buildCodePayload(language, code, context) {
    const src = String(code || '');
    const truncated = src.length > MAX_CODE_CHARS;
    return {
      language: String(language || 'javascript').slice(0, 20),
      context: String(context || '').slice(0, 400),
      truncated,
      code: truncated ? src.slice(0, MAX_CODE_CHARS) : src,
    };
  }

  async function runAndDisplay(out, promise) {
    out.innerHTML = '<div class="hint">🤖 Agnes analyse…</div>';
    try {
      const res = await promise;
      if (res && res.ok && res.record) {
        out.innerHTML = W.AGNES_UI.assessmentCard(res.record);
      } else {
        const why = res && res.record && res.record.status === 'invalid'
          ? 'réponse invalide rejetée : ' + res.record.error
          : (res && (res.why || res.record && res.record.error)) || 'erreur inconnue';
        out.innerHTML = '<div class="hint down">Indisponible : ' + esc(why) + ' — le flux SMC n\'est pas affecté.</div>';
      }
    } catch (e) {
      out.innerHTML = '<div class="hint down">Erreur : ' + esc(e.message || e) + '</div>';
    }
  }

  function gate(out) {
    const C = W.AGNES_CONFIG;
    if (!C) { out.innerHTML = '<div class="hint down">agnes-config.js manquant.</div>'; return null; }
    if (!C.hasKey()) { out.innerHTML = '<div class="hint down">Renseigne d\'abord ta clé API (carte de configuration ci-dessus).</div>'; return null; }
    const g = C.canCall();
    if (!g.ok) { out.innerHTML = '<div class="hint down">' + esc(g.why) + '</div>'; return null; }
    return C;
  }

  /* ── UI : trois cartes ajoutées à l'onglet Agnes AI ─────────────────────── */
  function injectCards() {
    if (typeof document === 'undefined' || document.getElementById('agn-wb')) return;
    const panel = document.getElementById('p-agnes');
    if (!panel) return;
    const cards = document.createElement('div');
    cards.id = 'agn-wb';
    const style = 'border:1px solid #8b5cf6';
    cards.innerHTML = `
      <div class="card" style="${style}">
        <h2>📈 Performance Analyst</h2>
        <p class="hint">Analyse de tes résultats RÉELS du journal (winrate, profit factor, expectancy, drawdown, par instrument et par sens). Les statistiques sont calculées par la plateforme — Agnes n'invente aucun chiffre.</p>
        <button class="btn primary" id="agn-perf-run">Analyser mes performances réelles</button>
        <div id="agn-perf-out" style="margin-top:8px"></div>
      </div>
      <div class="card" style="${style}">
        <h2>🔬 Strategy Researcher</h2>
        <p class="hint">Examen des règles déterministes du moteur SMC et de leurs résultats : ambiguïtés, risques de surapprentissage, hypothèses d'amélioration assorties d'un protocole de validation. Rien n'est appliqué au moteur sans validation walk-forward mesurée.</p>
        <button class="btn primary" id="agn-strat-run">Analyser la stratégie et ses résultats</button>
        <div id="agn-strat-out" style="margin-top:8px"></div>
      </div>
      <div class="card" style="${style}">
        <h2>🧑‍💻 Code Auditor (outil développeur)</h2>
        <p class="hint">Relecture de code (Python, JavaScript, MQL5, SQL) : erreurs potentielles, sécurité, exceptions, régressions, performance. Agnes ne modifie jamais les fichiers de production — sortie en observations uniquement. 8 000 caractères max.</p>
        <div class="grid2">
          <div class="field"><label for="agn-code-lang">Langage</label>
            <select id="agn-code-lang"><option value="javascript">JavaScript</option><option value="python">Python</option><option value="mql5">MQL5</option><option value="sql">SQL</option></select></div>
          <div class="field"><label for="agn-code-ctx">Contexte (facultatif)</label><input id="agn-code-ctx" type="text" placeholder="ex. module de risque, moteur de niveaux"></div>
        </div>
        <div class="field"><label for="agn-code-src">Code à relire</label><textarea id="agn-code-src" rows="8" style="width:100%;font-family:monospace"></textarea></div>
        <button class="btn primary" id="agn-code-run">Auditer le code</button>
        <div id="agn-code-out" style="margin-top:8px"></div>
      </div>`;
    panel.appendChild(cards);
    const $ = (id) => document.getElementById(id);

    $('agn-perf-run').addEventListener('click', async () => {
      if (!gate($('agn-perf-out'))) return;
      await runAndDisplay($('agn-perf-out'), W.AGNES_PERF.analyze());
    });

    $('agn-strat-run').addEventListener('click', async () => {
      const out = $('agn-strat-out');
      if (!gate(out)) return;
      const P = W.AGNES_PROMPTS, E = W.AGNES_ENGINE;
      const perfMod = W.AGNES_PERF;
      const val = (id, d) => { const el = $(id); return el && el.value !== '' ? el.value : d; };
      const perf = perfMod.computePerformance(perfMod.readJournal());
      const payload = buildStrategyPayload({
        mtf: val('mtf', 'h1m15'),
        minRR: val('an-rr', 2), minConf: val('an-conf', 55),
        riskPct: val('bt-risk', 1),
        dailyMaxPct: (JSON.parse(localStorage.getItem('smc_risk') || '{}') || {}).dailyMaxPct,
        maxDdPct: W.SMC_RISKGUARD ? W.SMC_RISKGUARD.cfg().maxDDPct : 10,
        performance: perf.n ? perf : null,
      });
      await runAndDisplay(out, E.request('strategy', {
        system: P.SYSTEM_STRATEGY,
        user: P.buildStrategyUser(payload),
        payload,
        instrument: 'STRATEGY',
      }));
    });

    $('agn-code-run').addEventListener('click', async () => {
      const out = $('agn-code-out');
      if (!gate(out)) return;
      const src = $('agn-code-src').value;
      if (!src.trim()) { out.innerHTML = '<div class="hint down">Colle d\'abord le code à relire.</div>'; return; }
      const P = W.AGNES_PROMPTS, E = W.AGNES_ENGINE;
      const payload = buildCodePayload($('agn-code-lang').value, src, $('agn-code-ctx').value);
      await runAndDisplay(out, E.request('code_audit', {
        system: P.SYSTEM_CODE,
        user: P.buildCodeUser(payload),
        payload,
        instrument: 'CODE/' + payload.language,
      }));
    });
  }

  function boot() {
    if (typeof document === 'undefined') return;
    const run = injectCards;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
    else run();
  }
  boot();

  W.AGNES_WORKBENCH = { buildStrategyPayload, buildCodePayload, MAX_CODE_CHARS };
  console.info('[AGNES] workbench phases 5-6 prêt (Performance Analyst, Strategy Researcher, Code Auditor)');
})();
