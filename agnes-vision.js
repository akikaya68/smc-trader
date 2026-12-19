/* ============================================================================
   Agnes Vision — lecture de graphiques en photo (analyse vision IA)
   ----------------------------------------------------------------------------
   Rôle : lire une ou plusieurs captures d'écran de graphiques (une par
   timeframe), demander au modèle vision du fournisseur IA configuré une
   lecture SMC honnête (tendance, structure, niveaux), puis consolider :
   le biais vient des TF élevés, les niveaux (entrée/SL/TP) du TF le plus fin
   qui est d'accord avec le biais.
   Honnêteté : l'IA lit des pixels — ce n'est PAS le moteur SMC calculé sur
   les bougies. Le résultat est indicatif, jamais une garantie. Requiert un
   modèle vision (ex. gemini-2.0-flash) configuré dans Réglages → IA.
   ============================================================================ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;

  const TF_RANK = { D1: 500, H4: 400, H1: 300, M15: 200, M5: 100 };
  const TFS = ['D1', 'H4', 'H1', 'M15', 'M5'];
  const SIGNALS = ['ACHAT', 'VENTE', 'ATTENDRE'];

  const SYSTEM =
    'Tu es un analyste SMC (Smart Money Concepts) rigoureux. On te donne une ' +
    'capture de graphique boursier. Tu la lis honnêtement : si l\'image est ' +
    'illisible, sans axe de prix exploitable ou trop pauvre, tu le dis au lieu ' +
    'd\'inventer. Tu réponds UNIQUEMENT avec un objet JSON valide, sans texte ' +
    'autour, au format exact : {"signal":"ACHAT|VENTE|ATTENDRE","en":nombre,' +
    '"sl":nombre,"tp":nombre,"conf":0-100,"trend":"texte court","style":' +
    '"Tendance de fond|Intraday|Scalping","notes":"texte court","tf":' +
    '"D1|H4|H1|M15|M5|?","readable":true}. ' +
    'Règles : en (entrée), sl (stop loss) et tp (take profit) sont des prix ' +
    'numériques lus sur l\'axe des prix ; sl doit protéger l\'entrée du côté ' +
    'contraire, tp du côté favorable ; conf reflète la qualité réelle de la ' +
    'lecture ; tf est le timeframe que tu LIS sur le graphique (en-tête ou ' +
    'barre d\'outils : « 1D », « 4H », « 1h », « 15m », « 5m »…) converti en ' +
    'D1, H4, H1, M15 ou M5 — mets "?" si aucun timeframe n\'est visible ou ' +
    'lisible ; si le graphique n\'offre aucun trade sérieux, mets ' +
    '"signal":"ATTENDRE" et readable à false si l\'image est inexploitable. ' +
    'N\'invente jamais de niveaux que tu ne peux pas lire sur l\'axe des prix.';

  function prompt(symbol, tf) {
    const auto = !tf || tf === 'AUTO';
    return 'Lis ce graphique' + (symbol ? ' de ' + symbol : '') +
      (auto ? '. Identifie toi-même le timeframe affiché sur l\'image et rapporte-le dans le champ tf.' : ' (timeframe attendu : ' + tf + '). Rapporte aussi le timeframe que tu lis sur l\'image dans le champ tf.') +
      ' Réponds uniquement avec le JSON demandé : signale la structure SMC visible ' +
      '(tendance, swing high/low, breaker, FVG, liquidité) dans notes, et propose ' +
      'entrée / stop loss / take profit cohérents avec ce qui est réellement visible.';
  }

  /* ── Conversion du timeframe lu sur l'image (pur, testable) ────────────── */
  function normTf(v) {
    const s = String(v == null ? '' : v).trim().toUpperCase();
    if (!s) return null;
    if (/^\?|^INCONNU|^N\/?A$/.test(s)) return null;
    if (/D|JOUR|DAY/.test(s) && !/M/.test(s)) return 'D1';
    if (/4\s*H|^H4$|240/.test(s)) return 'H4';
    if (/1\s*H(?!\d)|^H1$|^60$|H1\b/.test(s)) return 'H1';
    if (/15/.test(s)) return 'M15';
    if (/5/.test(s)) return 'M5';
    if (/M1\b|1\s*M(?!I)/.test(s)) return 'M5';
    return null;
  }

  /* ── Normalisation de la réponse du modèle (pur, testable) ─────────────── */
  function normalizeVision(raw, ctx) {
    ctx = ctx || {};
    let obj = raw;
    if (typeof raw === 'string') {
      const P = (W.AGNES_SCHEMAS && W.AGNES_SCHEMAS.parseJsonLoose) || null;
      try { obj = P ? P(raw) : JSON.parse(raw); } catch (e) { obj = null; }
    }
    if (!obj || typeof obj !== 'object') return { ok: false, why: 'réponse illisible (JSON attendu)', tf: ctx.tf || '', symbol: ctx.symbol || '' };
    const sig = String(obj.signal || '').toUpperCase();
    const signal = SIGNALS.indexOf(sig) >= 0 ? sig : 'ATTENDRE';
    const en = +obj.en, sl = +obj.sl, tp = +obj.tp;
    const finite = (v) => Number.isFinite(v) && v > 0;
    const readable = obj.readable !== false;
    if (!readable) return { ok: false, why: String(obj.notes || 'image jugée inexploitable par le modèle'), tf: ctx.tf || '', symbol: ctx.symbol || '', signal };
    if (signal !== 'ATTENDRE' && !(finite(en) && finite(sl) && finite(tp))) {
      return { ok: false, why: 'niveaux absents ou illisibles sur l\'axe des prix', tf: ctx.tf || '', symbol: ctx.symbol || '', signal };
    }
    let conf = Math.round(+obj.conf);
    if (!Number.isFinite(conf)) conf = 0;
    conf = Math.max(0, Math.min(100, conf));
    const hint = ctx.tf && ctx.tf !== 'AUTO' ? ctx.tf : '';
    const read = normTf(obj.tf);
    const tf = read || hint;
    const tfSource = read ? 'lu sur l\'image' : (hint ? 'choisi' : 'inconnu');
    let rrNum = null;
    if (finite(en) && finite(sl) && finite(tp) && signal !== 'ATTENDRE') {
      const risk = signal === 'VENTE' ? (sl - en) : (en - sl);
      const reward = signal === 'VENTE' ? (en - tp) : (tp - en);
      rrNum = risk > 0 && reward > 0 ? +(reward / risk).toFixed(2) : null;
    }
    return {
      ok: true, signal, en, sl, tp, rrNum, conf,
      trend: String(obj.trend || '').slice(0, 160),
      style: String(obj.style || '').slice(0, 40),
      notes: String(obj.notes || '').slice(0, 400),
      tf, tfSource, symbol: ctx.symbol || '',
    };
  }

  /* ── Consolidation multi-TF (pur, testable) ────────────────────────────── */
  function mergeVisionResults(list) {
    const items = (list || []).filter((r) => r && r.ok);
    if (!items.length) return { ok: false, why: 'aucune image exploitable', signal: 'ATTENDRE' };
    const byRank = (a, b) => (TF_RANK[b.tf] || 0) - (TF_RANK[a.tf] || 0);
    const directed = items.filter((r) => r.signal === 'ACHAT' || r.signal === 'VENTE').sort(byRank);
    if (!directed.length) return { ok: true, signal: 'ATTENDRE', conf: Math.max(0, ...items.map((r) => r.conf)), perTf: items };
    const bias = directed[0].signal;
    const agree = directed.filter((r) => r.signal === bias);
    const finest = agree.sort((a, b) => (TF_RANK[a.tf] || 0) - (TF_RANK[b.tf] || 0))[0];
    const disagreeing = directed.filter((r) => r.signal !== bias);
    const used = directed.map((r) => r.tf + ' ' + r.signal).join(', ');
    if (disagreeing.length) {
      return {
        ok: true, signal: 'ATTENDRE', conf: Math.min(finest.conf, directed[0].conf),
        why: 'conflit entre timeframes (' + used + ') — le TF élevé dit ' + bias + ', un TF plus fin contredit',
        perTf: items,
      };
    }
    return {
      ok: true, signal: bias, en: finest.en, sl: finest.sl, tp: finest.tp,
      rrNum: finest.rrNum, conf: Math.round(agree.reduce((s, r) => s + r.conf, 0) / agree.length),
      tf: finest.tf, trend: directed[0].trend, style: finest.style || directed[0].style,
      notes: 'biais ' + bias + ' venu de ' + directed[0].tf + ' · niveaux lus sur ' + finest.tf,
      perTf: items,
    };
  }

  /* ── Lecture d'un fichier image → data URL ─────────────────────────────── */
  function readImageFile(file) {
    return new Promise((resolve, reject) => {
      if (typeof FileReader === 'undefined') { reject(new Error('FileReader indisponible')); return; }
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(new Error('lecture du fichier impossible'));
      fr.readAsDataURL(file);
    });
  }

  /* Réduction côté navigateur : une photo de téléphone en data-URL pèse
     plusieurs Mo et ralentit (voire fait échouer) l'appel. Redimensionne
     à 1600 px max et ré-encode en JPEG si canvas est disponible. */
  function downscaleDataUrl(dataUrl, maxDim) {
    return new Promise((resolve) => {
      try {
        if (typeof Image === 'undefined' || typeof document === 'undefined') { resolve(dataUrl); return; }
        const img = new Image();
        img.onload = () => {
          try {
            const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
            if (scale >= 1) { resolve(dataUrl); return; }
            const cv = document.createElement('canvas');
            cv.width = Math.round(img.width * scale);
            cv.height = Math.round(img.height * scale);
            cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
            resolve(cv.toDataURL('image/jpeg', 0.85));
          } catch (e) { resolve(dataUrl); }
        };
        img.onerror = () => resolve(dataUrl);
        img.src = dataUrl;
      } catch (e) { resolve(dataUrl); }
    });
  }

  /* ── Analyse des images chargées ───────────────────────────────────────── */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function analyzeImages(items, onProgress) {
    const C = W.AGNES_CLIENT, CFG = W.AGNES_CONFIG;
    if (!C || typeof C.callChat !== 'function') throw new Error('client IA indisponible (agnes-client.js)');
    if (CFG && typeof CFG.canCall === 'function') {
      const gate = CFG.canCall();
      if (!gate.ok) throw new Error(gate.why || 'appel IA bloqué');
    }
    /* L'appel IA impose un intervalle minimum entre requêtes (anti-rafale,
       défaut 20 s) : respecter cet espacement ENTRE les images, sinon les
       appels 2..n sont refusés localement avant même de partir. */
    const interval = (CFG && typeof CFG.cfg === 'function') ? (+CFG.cfg().minIntervalMs || 0) : 0;
    const out = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (i > 0 && interval > 0) await sleep(interval + 500);
      if (onProgress) onProgress(it, i, items.length);
      let r;
      try {
        r = await C.callChat({ kind: 'vision', system: SYSTEM, user: prompt(it.symbol, it.tf), images: [it.dataUrl], maxTokens: 1024 });
      } catch (e) { r = { ok: false, why: (e && e.message) || String(e) }; }
      /* Si l'appel a été bloqué par l'anti-rafale, attendre puis réessayer une fois. */
      if (!r.ok && r.code === 'RATE_LIMITED') {
        await sleep(interval + 500);
        try {
          r = await C.callChat({ kind: 'vision', system: SYSTEM, user: prompt(it.symbol, it.tf), images: [it.dataUrl], maxTokens: 1024 });
        } catch (e) { r = { ok: false, why: (e && e.message) || String(e) }; }
      }
      if (!r.ok) { out.push({ ok: false, why: r.why || 'appel IA échoué', tf: it.tf, symbol: it.symbol }); continue; }
      out.push(normalizeVision(r.content, { symbol: it.symbol, tf: it.tf }));
    }
    return out;
  }

  /* ── UI ────────────────────────────────────────────────────────────────── */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function fmtP(v) { return Number.isFinite(+v) ? (+v).toFixed(2) : '—'; }
  function $(id) { return typeof document !== 'undefined' ? document.getElementById(id) : null; }

  function itemsFromUi() {
    const input = $('ph-files');
    const files = input && input.files ? Array.from(input.files) : [];
    return files.map((f, i) => ({
      file: f,
      tf: ($('ph-tf-' + i) || {}).value || 'AUTO',
      symbol: (($('ph-symbol') || {}).value || '').trim(),
    }));
  }

  function renderItems(items) {
    const box = $('ph-list');
    if (!box) return;
    if (!items.length) { box.innerHTML = '<div class="empty">Aucune image chargée</div>'; return; }
    box.innerHTML = items.map((it, i) =>
      '<div class="trade" style="margin:4px 0"><div class="t1"><span>🖼 ' + esc(it.file.name) + '</span>'
      + '<span class="field" style="margin:0"><label style="font-size:11px;margin-right:4px">Timeframe</label>'
      + '<select id="ph-tf-' + i + '" style="max-width:110px">'
      + '<option' + (it.tf === 'AUTO' ? ' selected' : '') + ' value="AUTO">Auto (détecté)</option>'
      + TFS.map((t) => '<option' + (t === it.tf ? ' selected' : '') + '>' + t + '</option>').join('')
      + '</select></span></div></div>'
    ).join('');
  }

  function resultCard(m) {
    const dirColor = m.signal === 'ACHAT' ? '#1f9d63' : m.signal === 'VENTE' ? '#d64545' : '#6b7686';
    return '<div style="border:1px solid var(--line,#2a2f3a);border-radius:10px;padding:8px 10px;margin:6px 0">'
      + '<div><b style="color:' + dirColor + '">' + esc(m.signal) + '</b>'
      + (m.tf ? '<span class="tag" style="margin-left:6px">' + esc(m.tf) + '</span>'
        + (m.tfSource && m.tfSource !== 'choisi' ? '<span class="hint" style="margin-left:4px">(' + esc(m.tfSource) + ')</span>' : '')
        : '<span class="hint" style="margin-left:6px">(TF inconnu)</span>')
      + (m.style ? '<span style="background:#3d6fb4;color:#fff;font-size:10px;font-weight:600;padding:1px 7px;border-radius:8px;margin-left:6px">' + esc(m.style) + '</span>' : '')
      + '<span style="color:var(--dim,#8b93a3);margin-left:6px">· ' + esc(m.symbol || 'instrument non précisé') + '</span></div>'
      + (m.ok && m.en != null
        ? '<div class="pr" style="margin:6px 0 2px"><div>Entrée<b class="mono">' + esc(fmtP(m.en)) + '</b></div>'
          + '<div>SL<b class="mono">' + esc(fmtP(m.sl)) + '</b></div>'
          + '<div>TP<b class="mono">' + esc(fmtP(m.tp)) + '</b></div>'
          + '<div>R/R<b class="mono">' + esc(m.rrNum != null ? '1:' + m.rrNum.toFixed(2) : '—') + '</b></div></div>'
          + '<div class="hint">confiance ' + esc(m.conf != null ? m.conf : 0) + '%</div>'
        : '<div class="hint down" style="margin-top:4px">' + esc(m.why || 'aucun niveau exploitable') + '</div>')
      + (m.trend ? '<div class="hint">Tendance : ' + esc(m.trend) + '</div>' : '')
      + (m.notes ? '<div class="hint">Notes : ' + esc(m.notes) + '</div>' : '')
      + '</div>';
  }

  function renderResults(list, merged) {
    const out = $('ph-result');
    if (!out) return;
    const perTf = (list || []).map((r) => resultCard(r.ok ? r : Object.assign({ ok: false }, r))).join('');
    out.innerHTML = '<div style="margin-bottom:6px"><b>Résultat consolidé</b></div>'
      + (merged && merged.ok && merged.en != null ? resultCard(merged) : '<div class="hint down" style="margin:4px 0">' + esc((merged && (merged.why || merged.signal)) || 'aucun trade retenu') + '</div>')
      + '<details style="margin-top:8px"><summary class="hint" style="cursor:pointer">Détail par image (' + (list || []).length + ')</summary><div style="margin:6px 0 0 8px">' + (perTf || '—') + '</div></details>'
      + '<p class="hint">⚠️ Lecture vision : l\'IA lit une image, pas les bougies. Résultat indicatif — jamais une garantie. La référence reste l\'analyse calculée de l\'onglet Analyse.</p>';
    W.__PH_LAST__ = merged;
  }

  async function run() {
    const state = $('ph-state');
    const items = itemsFromUi();
    if (!items.length) { if (state) state.textContent = 'Choisis d\'abord une ou plusieurs images.'; return; }
    if (!(W.AGNES_CONFIG && W.AGNES_CONFIG.hasKey && W.AGNES_CONFIG.hasKey())) {
      if (state) state.textContent = 'Aucune clé IA configurée — va dans Réglages → IA (onglet 🤖).';
      return;
    }
    const btn = $('ph-run');
    if (btn) btn.disabled = true;
    if (state) state.textContent = 'Lecture des ' + items.length + ' image(s) par l\'IA… (une requête par image, espacée de ' + Math.round(((W.AGNES_CONFIG && W.AGNES_CONFIG.cfg ? +W.AGNES_CONFIG.cfg().minIntervalMs : 0) || 0) / 1000) + ' s)';
    for (const it of items) {
      try { it.dataUrl = await readImageFile(it.file); } catch (e) { it.dataUrl = null; continue; }
      it.dataUrl = await downscaleDataUrl(it.dataUrl, 1600);
    }
    const usable = items.filter((it) => it.dataUrl);
    if (!usable.length) { if (state) state.textContent = 'Aucune image lisible.'; if (btn) btn.disabled = false; return; }
    let list;
    try {
      list = await analyzeImages(usable, (it, i, total) => { if (state) state.textContent = 'Analyse ' + (i + 1) + '/' + total + ' : ' + it.file.name + '…'; });
    } catch (e) {
      if (state) state.textContent = 'Analyse impossible : ' + (e.message || e);
      if (btn) btn.disabled = false;
      return;
    }
    const merged = mergeVisionResults(list);
    renderResults(list, merged);
    const okN = list.filter((r) => r.ok).length;
    const fails = list.filter((r) => !r.ok).map((r) => String(r.why || '').slice(0, 60));
    if (state) state.textContent = 'Terminé : ' + okN + '/' + list.length + ' image(s) exploitée(s).' + (fails.length ? ' Échecs : ' + fails.join(' | ') : '');
    if (btn) btn.disabled = false;
  }

  function sendTelegram() {
    const m = W.__PH_LAST__;
    if (!m || !m.ok || m.en == null) return;
    if (typeof W.tgSendSignal !== 'function') return;
    const s = { sym: m.symbol || 'graphique photo', signal: m.signal, en: m.en, sl: m.sl, tp: m.tp, conf: m.conf, rrNum: m.rrNum, rr: m.rrNum != null ? '1:' + m.rrNum.toFixed(2) : '—' };
    const head = '📸 *ANALYSE PHOTO' + (m.tf ? ' — ' + m.tf : '') + '*';
    W.tgSendSignal(s, 'vision', head);
  }

  function toJournal() {
    const m = W.__PH_LAST__;
    if (!m || !m.ok || m.en == null) return;
    if (W.SMC_TRACK && typeof W.SMC_TRACK.recordFromSignal === 'function') {
      W.SMC_TRACK.recordFromSignal({ sym: m.symbol || 'graphique photo', signal: m.signal, en: m.en, sl: m.sl, tp: m.tp, conf: m.conf, rr: m.rrNum != null ? '1:' + m.rrNum.toFixed(2) : null }, 'vision', null);
    }
  }

  function wireActions() {
    const st = $('ph-send-tg'), jr = $('ph-to-journal');
    if (st && !st.dataset.wired) { st.dataset.wired = '1'; st.addEventListener('click', sendTelegram); }
    if (jr && !jr.dataset.wired) { jr.dataset.wired = '1'; jr.addEventListener('click', toJournal); }
  }

  function boot() {
    const input = $('ph-files');
    if (input && !input.dataset.visionWired) {
      input.dataset.visionWired = '1';
      input.addEventListener('change', () => renderItems(itemsFromUi()));
    }
    const btn = $('ph-run');
    if (btn && !btn.dataset.visionWired) { btn.dataset.visionWired = '1'; btn.addEventListener('click', run); }
    wireActions();
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }

  W.AGNES_VISION = {
    SYSTEM, prompt, normTf, normalizeVision, mergeVisionResults, readImageFile, downscaleDataUrl,
    analyzeImages, TF_RANK, TFS,
  };
})();
