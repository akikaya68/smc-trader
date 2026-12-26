/* ============================================================================
   SMC Photo Local — lecture locale des captures de graphique (sans API)
   ----------------------------------------------------------------------------
   Rôle : identifier l'instrument et le timeframe d'une photo de graphique
   directement dans le navigateur, par OCR embarqué (Tesseract.js, wasm
   client-side). Aucune image n'est envoyée à un service d'analyse : seul le
   moteur OCR (comme toute bibliothèque CDN du projet) est téléchargé une
   fois. Les valeurs identifiées préremplissent l'onglet Analyse, où le
   moteur SMC local fait le calcul réel sur les bougies.
   Honnêteté : l'OCR lit du texte — s'il ne trouve rien de fiable, il le dit
   et propose les candidats les plus proches au lieu d'inventer.
   ============================================================================ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;

  const CDN = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';

  /* Paires courantes MT5 (les synthétiques Welltrade viennent de WT_SYMBOLS). */
  const COMMON = ['EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'AUDUSD', 'USDCAD', 'NZDUSD',
    'EURGBP', 'EURJPY', 'GBPJPY', 'XAUUSD', 'XAGUSD', 'BTCUSD', 'ETHUSD'];

  function norm(s) {
    return String(s == null ? '' : s)
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  /* ── Timeframe lu sur l'image (pur, testable) ────────────────────────────
     Tokens exacts par mot (M5, 15m, H4…), TF le plus élevé gagne. Les formats
     purement numériques (60, 240) sont volontairement ignorés : ils entrent en
     collision avec les prix affichés sur le graphique. */
  const TF_RANK = { MN: 9, W1: 8, D1: 7, H4: 6, H1: 5, M30: 4, M15: 3, M5: 2, M1: 1 };
  const TF_RULES = [
    [/^(mn|month)$/, 'MN'],
    [/^(w1|weekly|1w)$/, 'W1'],
    [/^(d1|daily|1d)$/, 'D1'],
    [/^(h4|4h)$/, 'H4'],
    [/^(h1|1h)$/, 'H1'],
    [/^(m30|30m)$/, 'M30'],
    [/^(m15|15m)$/, 'M15'],
    [/^(m5|5m)$/, 'M5'],
    [/^(m1|1m)$/, 'M1'],
  ];

  function extractTf(text) {
    const t = norm(text);
    if (!t) return null;
    let best = null;
    for (const w of t.split(' ')) {
      for (const [re, tf] of TF_RULES) {
        if (re.test(w) && (!best || TF_RANK[tf] > TF_RANK[best])) best = tf;
      }
    }
    return best;
  }

  /* ── Distance de Levenshtein bornée (pur, testable) ────────────────────── */
  function levenshtein(a, b, cap) {
    if (a === b) return 0;
    const m = a.length, n = b.length;
    if (Math.abs(m - n) > cap) return cap + 1;
    let prev = new Array(n + 1), cur = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
      cur[0] = i;
      for (let j = 1; j <= n; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      const t = prev; prev = cur; cur = t;
    }
    return prev[n];
  }

  /* ── Meilleure correspondance d'instrument dans un texte OCR (pur) ─────── */
  function matchSymbol(text, list, threshold) {
    const th = threshold == null ? 0.72 : threshold;
    const t = norm(text);
    if (!t || !list || !list.length) return null;
    const words = t.split(' ');
    const grams = [];
    for (let i = 0; i < words.length; i++) {
      for (let len = 1; len <= 4 && i + len <= words.length; len++) {
        grams.push(words.slice(i, i + len).join(' '));
      }
    }
    let best = null;
    for (const sym of list) {
      const target = norm(sym);
      if (!target) continue;
      for (const g of grams) {
        if (Math.abs(g.length - target.length) > Math.max(4, target.length * 0.5)) continue;
        let score;
        if (g === target) score = 1;
        else {
          const d = levenshtein(g, target, Math.ceil(target.length * 0.45) + 2);
          score = 1 - d / Math.max(g.length, target.length);
        }
        if (!best || score > best.score) best = { symbol: sym, score: Math.round(score * 100) / 100, matched: g };
      }
    }
    return best && best.score >= th ? best : null;
  }

  /* ── Métadonnées complètes lues dans le texte OCR (pur) ────────────────── */
  function readMeta(text, symbols) {
    const list = (symbols && symbols.length ? symbols : []).concat(COMMON);
    return {
      tf: extractTf(text),
      symbol: matchSymbol(text, list),
    };
  }

  /* Timeframe → option multi-timeframe du formulaire d'analyse. */
  function tfToMtf(tf) {
    return { M5: 'h1m15m5', M15: 'h1m15', M30: 'h1m15', H1: 'h1m15', H4: 'h4h1', D1: 'h4h1', W1: 'h4h1', MN: 'h4h1' }[tf] || null;
  }

  /* ── OCR local (wasm navigateur) ───────────────────────────────────────── */
  let tessPromise = null;
  function ensureTesseract() {
    if (W.Tesseract) return Promise.resolve(W.Tesseract);
    if (tessPromise) return tessPromise;
    tessPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = CDN;
      s.onload = () => (W.Tesseract ? resolve(W.Tesseract) : reject(new Error('Tesseract introuvable après chargement')));
      s.onerror = () => reject(new Error('OCR indisponible : CDN inaccessible (hors ligne ?)'));
      document.head.appendChild(s);
    });
    return tessPromise;
  }

  function fileToCanvas(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const maxW = 1800;
        const k = Math.min(1, maxW / img.width);
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * k);
        c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image illisible')); };
      img.src = url;
    });
  }

  async function readImage(file) {
    const T = await ensureTesseract();
    const canvas = await fileToCanvas(file);
    const res = await T.recognize(canvas, 'eng');
    const text = (res && res.data && res.data.text) || '';
    let list = [];
    try { if (typeof SYMBOLS !== 'undefined' && SYMBOLS) list = list.concat(...Object.values(SYMBOLS)); } catch (e) { }
    try { if (typeof WT_SYMBOLS !== 'undefined' && WT_SYMBOLS) list = list.concat(WT_SYMBOLS); } catch (e) { }
    const meta = readMeta(text, list);
    return { name: file.name || 'photo', tf: meta.tf, symbol: meta.symbol, raw: text.slice(0, 400) };
  }

  /* ── UI ────────────────────────────────────────────────────────────────── */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  async function identify(files, outEl) {
    if (!outEl) return [];
    const list = Array.from(files || []);
    if (!list.length) { outEl.innerHTML = '<div class="empty">Aucune image sélectionnée.</div>'; return []; }
    outEl.innerHTML = '<div class="hint">Lecture locale en cours… (OCR embarqué, première utilisation : ~15 Mo de moteur téléchargés une fois)</div>';
    const results = [];
    lastResults = results;
    for (const f of list) {
      let r;
      try { r = await readImage(f); }
      catch (e) { r = { name: f.name || 'photo', error: e && e.message ? e.message : 'échec de lecture' }; }
      results.push(r);
      outEl.innerHTML = renderResults(results);
    }
    return results;
  }

  function renderResults(results) {
    return results.map((r, i) => {
      if (r.error) return '<div class="trade"><div class="t1">' + esc(r.name) + '</div><div class="hint">⚠️ ' + esc(r.error) + '</div></div>';
      const sym = r.symbol;
      const symTxt = sym
        ? '<b>' + esc(sym.symbol) + '</b> (correspondance ' + Math.round(sym.score * 100) + ' %, lu : « ' + esc(sym.matched) + ' »)'
        : 'instrument non identifié — saisis-le manuellement';
      const tfTxt = r.tf ? '<b>' + esc(r.tf) + '</b>' : 'timeframe non identifiable';
      const mtf = r.tf ? tfToMtf(r.tf) : null;
      return '<div class="trade">'
        + '<div class="t1"><span>📸 ' + esc(r.name) + '</span>' + (r.tf ? '<span class="tag">' + esc(r.tf) + '</span>' : '') + '</div>'
        + '<div class="hint">Instrument : ' + symTxt + '</div>'
        + '<div class="hint">Timeframe : ' + tfTxt + '</div>'
        + (r.raw ? '<div class="hint">Texte lu (extrait) : <code>' + esc(r.raw.slice(0, 160)) + '</code></div>' : '')
        + (sym ? '<button class="btn" onclick="SMC_PHOTO.applyResult(' + i + ')">Préremplir l\'onglet Analyse</button>' : '')
        + '</div>';
    }).join('');
  }

  function applyResult(i) {
    const r = lastResults[i];
    if (!r || !r.symbol) return null;
    const sym = r.symbol.symbol;
    const isWt = typeof WT_SYMBOLS !== 'undefined' && WT_SYMBOLS && WT_SYMBOLS.indexOf(sym) >= 0;
    if (isWt) {
      const wt = document.getElementById('an-wt-symbol');
      if (wt) wt.value = sym;
    } else {
      const sel = document.getElementById('symbol');
      if (sel && sel.options) {
        const opt = Array.prototype.find.call(sel.options, (o) => (o.value || o.textContent) === sym);
        if (opt) sel.value = opt.value || opt.textContent;
      }
    }
    const mtf = r.tf ? tfToMtf(r.tf) : null;
    if (mtf) { const sel = document.getElementById('mtf'); if (sel) sel.value = mtf; }
    try {
      const btn = document.querySelector('nav button[data-p="analyze"]');
      if (btn && btn.click) btn.click();
    } catch (e) { }
    const out = document.getElementById('phl-out');
    if (out) out.insertAdjacentHTML('afterbegin',
      '<div class="hint">✅ « ' + esc(sym) + ' »' + (r.tf ? ' (' + esc(r.tf) + ')' : '')
      + ' prérempli — le moteur SMC local calcule maintenant sur les bougies réelles dans l\'onglet Analyse.</div>');
    return { symbol: sym, tf: r.tf, mtf };
  }

  let lastResults = [];

  function boot() {
    const files = document.getElementById('phl-files');
    const run = document.getElementById('phl-run');
    const out = document.getElementById('phl-out');
    if (!out) return;
    if (run) run.addEventListener('click', async () => {
      lastResults = await identify(files && files.files, out);
    });
    if (files) files.addEventListener('change', () => { if (files.files && files.files.length) identify(files.files, out); });
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }

  W.SMC_PHOTO = { norm, extractTf, levenshtein, matchSymbol, readMeta, tfToMtf, readImage, identify, applyResult, COMMON,
    __setLastResults: (rs) => { lastResults = rs || []; } };
})();
