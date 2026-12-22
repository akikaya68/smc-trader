/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · AGNES AI — INTERFACE (cahier des charges §8)
   ---------------------------------------------------------------------------
   - Onglet « 🤖 Agnes AI » : état de connexion, modèle, consommation, stats
     par évaluation, historique complet des analyses (§12).
   - Dans l'onglet Analyse : carte « SECOND OPINION — AGNES AI », visuellement
     distincte (bord violet), ajoutée au rapport du signal + bouton manuel
     « Demander un second avis » (événement métier, jamais sur les prix §11).
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.AGNES_UI) return;

  const AGNES_STYLE = 'border:1px solid #8b5cf6;border-radius:12px;padding:10px 12px;margin-top:10px;background:rgba(139,92,246,.06)';
  const badge = (a) => {
    const map = { SUPPORTIVE: 'var(--green, #22c55e)', MIXED: '#eab308', CRITICAL: 'var(--red, #ef4444)', INSUFFICIENT_DATA: '#94a3b8' };
    return '<span style="border:1px solid ' + (map[a] || '#888') + ';color:' + (map[a] || '#888') + ';border-radius:999px;padding:1px 8px;font-size:12px;font-weight:700">' + a + '</span>';
  };

  function assessmentCard(rec) {
    const A = rec.analysis;
    const list = (t, xs) => '<div style="margin:4px 0"><b>' + t + '</b>' + (xs && xs.length
      ? '<ul style="margin:2px 0 4px 18px">' + xs.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>'
      : '<div class="hint">—</div>') + '</div>';
    return '<div style="' + AGNES_STYLE + '">'
      + '<div class="small" style="margin-bottom:4px">🤖 SECOND OPINION — AGNES AI · ' + badge(A.assessment)
      + ' · ' + (rec.model || '') + ' · ' + (rec.latencyMs != null ? rec.latencyMs + ' ms' : '')
      + (rec.usage ? ' · ' + (rec.usage.promptTokens + rec.usage.completionTokens) + ' tokens' : '') + '</div>'
      + list('Arguments favorables', A.strengths)
      + list('Points faibles', A.weaknesses)
      + list('Contradictions', A.contradictions)
      + list('Risques identifiés', A.risk_observations)
      + list('Informations manquantes', A.missing_information)
      + '<div><b>Recommandation :</b> ' + A.recommendation + '</div>'
      + '<div class="hint" style="margin-top:4px">Limites : ' + esc(A.limitations || '—') + ' · Avis consultatif, jamais une autorisation d\'exécution.</div>'
      + '</div>';
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  /* ── MISE EN SOMMEIL (comme Multi-TF et Calculateur) ──────────────────────
     Agnes AI est retiré de la navigation, de l'onglet Analyse et de Réglages :
     injectPanel() et injectAnalyzeCard() ne créent plus aucun élément. Le
     moteur (agnes-config/engine/client) reste chargé mais inactif : sans clé
     configurée, le garde-fou Telegram ne bloque rien et les cartes satellites
     (coach, workbench, scorecard) restent muettes faute de panneau p-agnes.
     Pour réactiver : passer DORMANT à false. */
  const DORMANT = true;

  /* ── Onglet dédié ────────────────────────────────────────────────────────── */
  function injectPanel() {
    if (DORMANT) return;
    if (typeof document === 'undefined' || document.getElementById('p-agnes')) return;
    const nav = document.querySelector('nav');
    const anchorPanel = document.getElementById('p-settings');
    if (!nav || !anchorPanel) return;
    const btn = document.createElement('button');
    btn.dataset.p = 'agnes';
    btn.textContent = '🤖 Agnes AI';
    const settingsBtn = nav.querySelector('[data-p="settings"]');
    nav.insertBefore(btn, settingsBtn || null);
    const section = document.createElement('section');
    section.className = 'panel';
    section.id = 'p-agnes';
    anchorPanel.parentNode.insertBefore(section, anchorPanel);
    const conn = document.createElement('div');
    conn.className = 'card';
    conn.style.borderColor = '#8b5cf6';
    anchorPanel.insertBefore(conn, anchorPanel.firstChild);
    conn.innerHTML = `
      <div class="card" style="border-color:#8b5cf6">
        <h2>🔌 Connexion IA</h2>
        <p class="hint">Une seule clé API suffit : choisis un fournisseur, Base URL et Modèle se pré-remplissent (« Personnalisé » les laisse saisir). Tous parlent le même format (chat/completions compatible OpenAI). La clé reste dans ce navigateur, jamais dans le code.</p>
        <div class="grid2">
          <div class="field"><label for="agn-key">Clé API (stockée dans ce navigateur uniquement)</label><input id="agn-key" type="password" placeholder="sk-…"></div>
          <div class="field"><label for="agn-provider">Fournisseur</label><select id="agn-provider"></select></div>
          <div class="field"><label for="agn-model">Modèle</label><input id="agn-model" type="text" placeholder="agnes-2.5-flash"></div>
          <div class="field"><label for="agn-url">Base URL</label><input id="agn-url" type="text"></div>
          <div class="field"><label for="agn-cap">Plafond d'appels / jour</label><input id="agn-cap" type="number" min="1" max="500"></div>
          <div class="field"><label><input type="checkbox" id="agn-on"> Agnes activée</label></div>
          <div class="field"><label><input type="checkbox" id="agn-automodel"> Modèle choisi par l'application (repli automatique si un modèle ne répond pas)</label></div>
          <div class="field"><label><input type="checkbox" id="agn-tggate"> Bloquer l'envoi Telegram si la corrélation contredit ou si Agnes rejette</label></div>
          <div class="field"><label>&nbsp;</label>
            <button class="btn primary" id="agn-save">Enregistrer</button>
            <button class="btn" id="agn-test">Tester la connexion</button></div>
        </div>
        <p class="hint" id="agn-provider-hint">Si le test échoue avec une erreur réseau alors que la clé est correcte, le fournisseur bloque les appels directs depuis un navigateur (CORS) : essaie Groq, OpenRouter ou Gemini, qui les acceptent.</p>
        <p class="hint" id="agn-state"></p>
      </div>
      `;
    section.innerHTML = `
      <div class="card" style="border-color:#8b5cf6">
        <h2>🤖 Agnes AI — Second avis consultatif</h2>
        <p class="hint">Agnes analyse et critique les signaux du moteur SMC. Elle ne décide rien et n'exécute rien. Le trading continue normalement même si Agnes est indisponible.</p>
        <p class="hint">Connexion, fournisseur et clé API : onglet <b>Réglages → Connexion IA</b>.</p>
      </div>
      <div class="card"><h2>Consommation & statistiques</h2><div id="agn-usage" class="hint"></div></div>
      <div class="card"><h2>Historique des analyses</h2><div id="agn-history"></div>
        <div style="margin-top:8px"><button class="btn bad" id="agn-clear">Effacer l'historique</button></div></div>`;
    const $ = (id) => document.getElementById(id);
    const C = W.AGNES_CONFIG, E = W.AGNES_ENGINE;
    function loadCfg() {
      const c = C.cfg();
      const sel = $('agn-provider');
      sel.innerHTML = Object.entries(C.PROVIDERS).map(([k, p]) => '<option value="' + k + '">' + p.label + '</option>').join('');
      sel.value = c.provider || 'agnes';
      $('agn-model').value = c.model;
      $('agn-url').value = c.baseUrl;
      $('agn-cap').value = c.dailyCap;
      $('agn-on').checked = c.enabled;
      $('agn-automodel').checked = c.autoModel !== false;
      $('agn-tggate').checked = c.gateTelegram !== false;
      $('agn-key').value = C.getKey() || '';
    }
    $('agn-provider').addEventListener('change', () => {
      const p = C.PROVIDERS[$('agn-provider').value];
      if (!p) return;
      if (p.baseUrl) { $('agn-url').value = p.baseUrl; $('agn-model').value = p.model; }
    });
    function renderState() {
      const has = C.hasKey(), on = C.cfg().enabled, c = C.cfg();
      const chain = (typeof C.chainFor === 'function') ? C.chainFor(c.provider, 'text').filter((m) => m !== c.model) : [];
      $('agn-state').textContent = !on ? 'Agnes est désactivée.' : !has
        ? 'Aucune clé API : colle ta clé Agnes ci-dessus. Sans clé, SMC Trader Pro fonctionne normalement (Agnes reste silencieuse).'
        : 'Prête — modèle ' + c.model + (c.autoModel !== false && chain.length ? ' · repli automatique : ' + chain.join(' → ') : '')
          + '. La clé reste dans ce navigateur et ne part que vers ' + c.baseUrl + '.';
    }
    function renderUsage() {
      const s = E.stats();
      const t = s.today || { count: 0, tokensIn: 0, tokensOut: 0 };
      $('agn-usage').innerHTML = 'Aujourd\'hui : ' + t.count + ' appel(s), ' + t.tokensIn + '+' + t.tokensOut + ' tokens · Analyses valides : ' + s.ok + '/' + s.total
        + (s.avgLatencyMs != null ? ' · latence moyenne ' + s.avgLatencyMs + ' ms' : '')
        + '<br>SUPPORTIVE : ' + (s.by.SUPPORTIVE || 0) + ' · MIXED : ' + (s.by.MIXED || 0) + ' · CRITICAL : ' + (s.by.CRITICAL || 0) + ' · INSUFFICIENT_DATA : ' + (s.by.INSUFFICIENT_DATA || 0);
    }
    function renderHistory() {
      const list = E.analyses().slice(0, 30);
      if (!list.length) { $('agn-history').innerHTML = '<p class="hint">Aucune analyse encore enregistrée. Les signaux valides en reçoivent une automatiquement, ou demande-en une depuis l\'onglet Analyse.</p>'; return; }
      $('agn-history').innerHTML = list.map((r) => {
        const when = new Date(r.createdAt).toLocaleString();
        if (r.status !== 'ok') {
          return '<details style="margin:6px 0;border-bottom:1px solid var(--line);padding-bottom:6px"><summary>' + when + ' — ' + esc(r.instrument || '?') + ' · <span class="down">' + r.status + '</span></summary><div class="hint">' + esc(r.error || '') + '</div></details>';
        }
        const A = r.analysis;
        const kindLabel = r.kind && r.kind !== 'signal_audit' ? ' · ' + esc(r.kind) : '';
        return '<details style="margin:6px 0;border-bottom:1px solid var(--line);padding-bottom:6px"><summary>' + when + ' — ' + esc(r.instrument || '?') + kindLabel + ' · ' + badge(A.assessment) + ' · ' + A.recommendation + '</summary>' + assessmentCard(r) + '</details>';
      }).join('');
    }
    /* Détection du fournisseur d'après la clé collée : une clé sk-or-…
       doit partir vers OpenRouter, gsk_… vers Groq, AIza… vers Gemini —
       sinon l'appellerait avec la clé du mauvais service (401 AUTH). */
    const KEY_PROVIDERS = [
      { prefix: 'sk-or-', provider: 'openrouter' },
      { prefix: 'gsk_', provider: 'groq' },
      { prefix: 'AIza', provider: 'gemini' },
    ];
    function syncKeyProvider() {
      const key = ($('agn-key').value || '').trim();
      const hit = KEY_PROVIDERS.find((p) => key.indexOf(p.prefix) === 0);
      if (!hit) return false;
      if ((C.cfg().provider || '') === hit.provider) return false;
      C.setKey(key);
      C.applyProvider(hit.provider);
      loadCfg();
      const lbl = (C.PROVIDERS[hit.provider] || {}).label || hit.provider;
      $('agn-state').textContent = '🔁 Clé « ' + hit.prefix + '… » détectée : fournisseur basculé sur ' + lbl + '. Enregistre puis teste la connexion.';
      return true;
    }
    $('agn-key').addEventListener('change', syncKeyProvider);
    $('agn-save').addEventListener('click', () => {
      syncKeyProvider();
      C.setKey($('agn-key').value);
      C.saveCfg({
        provider: $('agn-provider').value,
        model: $('agn-model').value.trim(),
        baseUrl: $('agn-url').value.trim(),
        dailyCap: +$('agn-cap').value || C.DEFAULTS.dailyCap,
        enabled: $('agn-on').checked,
        autoModel: $('agn-automodel').checked,
        gateTelegram: $('agn-tggate').checked,
      });
      loadCfg(); renderState(); renderUsage();
      if (W.toast) W.toast('Configuration Agnes enregistrée ✓');
    });
    $('agn-test').addEventListener('click', async () => {
      syncKeyProvider();
      C.setKey($('agn-key').value);
      $('agn-state').textContent = 'Test en cours…';
      const r = await W.AGNES_CLIENT.testConnection();
      $('agn-state').textContent = r.ok
        ? '✅ Connexion OK (' + (r.latencyMs || '?') + ' ms, modèle ' + r.model + ').'
        : '❌ ' + (r.why || 'échec du test') + ((r.code === 'AUTH' || /401|403/.test(r.why || '')) ? ' — vérifie que le fournisseur correspond à ta clé (clé sk-or-… = OpenRouter, gsk_… = Groq, AIza… = Gemini).' : '');
    });
    $('agn-clear').addEventListener('click', () => { if (confirm('Effacer tout l\'historique Agnes ?')) { E.clearHistory(); renderHistory(); renderUsage(); } });
    loadCfg(); renderState(); renderUsage(); renderHistory();
    document.addEventListener('agnes:analysis', () => { renderUsage(); renderHistory(); });
  }

  /* ── Carte « second opinion » dans l'onglet Analyse ─────────────────────── */
  function injectAnalyzeCard() {
    if (DORMANT) return;
    if (typeof document === 'undefined') return;
    const report = document.getElementById('report');
    if (!report || document.getElementById('agn-signal-card')) return;
    const wrap = document.createElement('div');
    wrap.id = 'agn-signal-card';
    wrap.innerHTML = `
      <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn" id="agn-ask" style="border-color:#8b5cf6">🤖 Demander un second avis (Agnes AI)</button>
      </div>
      <div id="agn-signal-out"></div>`;
    report.appendChild(wrap);
    const $ = (id) => document.getElementById(id);
    $('agn-ask').addEventListener('click', async () => {
      const E = W.AGNES_ENGINE, C = W.AGNES_CONFIG;
      if (!E || !C) return;
      if (!C.hasKey()) { $('agn-signal-out').innerHTML = '<div class="hint down">Renseigne d\'abord ta clé API dans Réglages → Connexion IA.</div>'; return; }
      const gate = C.canCall();
      if (!gate.ok) { $('agn-signal-out').innerHTML = '<div class="hint down">' + esc(gate.why) + '</div>'; return; }
      const sigVal = ($('sig-val') || {}).textContent || '';
      const signal = sigVal.includes('ACHAT') ? 'ACHAT' : sigVal.includes('VENTE') ? 'VENTE' : null;
      const en = parseFloat((($('l-en') || {}).textContent || '').replace(/[^\d.]/g, ''));
      const sl = parseFloat((($('l-sl') || {}).textContent || '').replace(/[^\d.]/g, ''));
      const tp = parseFloat((($('l-tp') || {}).textContent || '').replace(/[^\d.]/g, ''));
      if (!signal || !Number.isFinite(en) || !Number.isFinite(sl)) {
        $('agn-signal-out').innerHTML = '<div class="hint down">Aucun signal valide affiché : lance d\'abord une analyse SMC.</div>'; return;
      }
      const sym = (($('symbol') || {}).value) || '';
      const structureEl = $('structure');
      $('agn-signal-out').innerHTML = '<div class="hint">🤖 Agnes analyse le signal…</div>';
      const rec = await E.auditSignal(
        { sym, signal, en, sl, tp, rr: parseFloat((($('l-rr') || {}).textContent || '').replace(/[^\d.]/g, '')), conf: null },
        { source: 'analyse-manuelle', timeframe: ($('mtf') || {}).value, structure: structureEl ? structureEl.textContent.slice(0, 1200) : '',
          mtfTrend: W.__SMC_TREND_TEXT__ || '' },
      );
      $('agn-signal-out').innerHTML = rec && rec.status === 'ok' ? assessmentCard(rec)
        : '<div class="hint down">Second avis indisponible : ' + esc((rec && rec.error) || 'erreur inconnue') + ' — le flux SMC n\'est pas affecté.</div>';
    });
    document.addEventListener('agnes:analysis', () => {
      const out = $('agn-signal-out');
      const last = W.AGNES_ENGINE.analyses()[0];
      if (out && last && last.status === 'ok' && /Agnes analyse le signal/.test(out.textContent)) {
        out.innerHTML = assessmentCard(last);
      }
    });
  }

  function boot() {
    if (typeof document === 'undefined') return;
    if (DORMANT) { console.info('[SMC] Agnes AI en sommeil : onglet, carte second avis et connexion Réglages désactivés'); return; }
    const run = () => { injectPanel(); injectAnalyzeCard(); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
    else run();
  }

  W.AGNES_UI = { boot, assessmentCard, esc };

  /* Auto-démarrage : agnes-engine.js appelle aussi AGNES_UI.boot(), mais il se
     charge AVANT ce fichier — à ce moment AGNES_UI n'existe pas encore et
     l'appel était perdu : l'onglet et la carte second avis n'étaient jamais
     injectés. boot() est idempotent (injectPanel repère déjà p-agnes). */
  boot();
})();
