/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · PIVOT POINTS (Classic, Fibonacci, Camarilla, Woodie)
   ---------------------------------------------------------------------------
   Portage de fxtt-mt5-pivot-points (ForexTradingTools, MIT) en JavaScript
   local : les niveaux de pivot journaliers, calculés depuis le High/Low/Close
   de la veille — des zones de réaction objectives qui complètent tes
   Order Blocks et FVG.

   4 MÉTHODES :
     Classic    PP=(H+L+C)/3 · R1=2PP−L · S1=2PP−H · R2=PP+(H−L) · S2=PP−(H−L)
                R3=H+2(PP−L) · S3=L−2(H−PP)
     Fibonacci  R1..R3 = PP ± 0,382 / 0,618 / 1,000 × (H−L)
     Camarilla  R1..R4 = C ± (H−L) × 1,1/12, /6, /4, /2 — très serrés, pour
                le scalping (les R4/S4 sont les niveaux de cassure)
     Woodie     PP=(H+L+2C)/4 — pondère la clôture, prisé en intraday

   HONNÊTETÉ : les pivots décrivent des niveaux QUE LES AUTRES REGARDENT
   aussi — ce sont des aimants, pas des signaux. La veille utilisée est la
   dernière bougie D1 COMPLÈTE (l'actuelle, en cours, est écartée).
   API : window.SMC_PIVOTS { compute, nearest, attach (auto) }
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_PIVOTS) return;

  const H = (b) => (b.h != null ? b.h : b.high);
  const L = (b) => (b.l != null ? b.l : b.low);
  const C = (b) => (b.c != null ? b.c : b.close);
  const R = (x) => (Number.isFinite(x) ? +x.toFixed(6) : null);

  function compute(day) {
    const out = { valid: false };
    if (!day) return out;
    const h = +H(day), l = +L(day), c = +C(day);
    if (!(h > 0) || !(l > 0) || !(c > 0) || h < l) return out;
    const range = h - l;
    const pp = (h + l + c) / 3;
    out.valid = true;
    out.day = { high: R(h), low: R(l), close: R(c) };
    out.classic = {
      pp: R(pp),
      r1: R(2 * pp - l), s1: R(2 * pp - h),
      r2: R(pp + range), s2: R(pp - range),
      r3: R(h + 2 * (pp - l)), s3: R(l - 2 * (h - pp)),
    };
    out.fibonacci = {
      pp: R(pp),
      r1: R(pp + 0.382 * range), s1: R(pp - 0.382 * range),
      r2: R(pp + 0.618 * range), s2: R(pp - 0.618 * range),
      r3: R(pp + 1.0 * range), s3: R(pp - 1.0 * range),
    };
    out.camarilla = {
      pp: R(pp),
      r1: R(c + range * 1.1 / 12), s1: R(c - range * 1.1 / 12),
      r2: R(c + range * 1.1 / 6), s2: R(c - range * 1.1 / 6),
      r3: R(c + range * 1.1 / 4), s3: R(c - range * 1.1 / 4),
      r4: R(c + range * 1.1 / 2), s4: R(c - range * 1.1 / 2),
    };
    const wpp = (h + l + 2 * c) / 4;
    out.woodie = {
      pp: R(wpp),
      r1: R(2 * wpp - l), s1: R(2 * wpp - h),
      r2: R(wpp + range), s2: R(wpp - range),
    };
    return out;
  }

  /* Niveau le plus proche du prix courant, toutes méthodes confondues. */
  function nearest(pivots, price) {
    if (!pivots || !pivots.valid || !Number.isFinite(+price)) return null;
    const flat = [];
    for (const method of ['classic', 'fibonacci', 'camarilla', 'woodie']) {
      for (const [k, v] of Object.entries(pivots[method] || {})) {
        if (Number.isFinite(v)) flat.push({ method, level: k, value: v, dist: Math.abs(v - +price) });
      }
    }
    flat.sort((a, b) => a.dist - b.dist);
    return flat[0] || null;
  }

  /* ── UI : carte dans l'onglet Analyse ──────────────────────────────────── */
  function injectCard() {
    if (typeof document === 'undefined' || document.getElementById('pv-card')) return;
    const panel = document.getElementById('p-analyze');
    if (!panel) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'pv-card';
    card.innerHTML = `
      <h2>📐 Pivot Points — les niveaux que tout le monde regarde</h2>
      <p class="hint">Classic, Fibonacci, Camarilla et Woodie, calculés depuis le High/Low/Close de la veille (dernière bougie D1 complète). Des aimants de prix objectifs qui complètent tes OB/FVG — pas des signaux.</p>
      <div class="grid2">
        <div class="field"><label for="pv-symbol">Instrument</label><select id="pv-symbol"></select></div>
        <div class="field"><label for="pv-price">Prix actuel (optionnel — surligne le niveau le plus proche)</label><input id="pv-price" type="number" step="any" placeholder="laisse vide pour ne rien surligner"></div>
      </div>
      <button class="btn" id="pv-run">📐 Calculer les pivots</button>
      <div id="pv-out" style="margin-top:8px"><div class="empty">Aucun pivot calculé pour l'instant.</div></div>`;
    panel.appendChild(card);
    const $ = (id) => document.getElementById(id);
    const symSel = $('pv-symbol');
    function fillSymbols() {
      symSel.innerHTML = '';
      const src = $('symbol');
      let names = [];
      if (src && src.options && src.options.length) {
        names = Array.from(src.options).map((o) => o.value || o.textContent).filter(Boolean);
      } else if (typeof SYMBOLS !== 'undefined' && SYMBOLS) {
        names = Object.values(SYMBOLS).flat();
      }
      const seen = new Set();
      for (const nm of names) {
        if (seen.has(nm)) continue;
        seen.add(nm);
        const opt = document.createElement('option');
        opt.value = nm; opt.textContent = nm;
        symSel.appendChild(opt);
      }
    }
    fillSymbols();
    $('pv-run').addEventListener('click', async () => {
      const out = $('pv-out'), btn = $('pv-run');
      fillSymbols();
      const sym = symSel.value;
      btn.disabled = true; btn.textContent = '📐 Calcul…';
      out.innerHTML = '<div class="empty">Chargement des bougies D1 ' + sym + '…</div>';
      try {
        const gc = (typeof W.getCandles === 'function') ? W.getCandles : (typeof getCandles === 'function' ? getCandles : null);
        if (!gc) throw new Error('source de bougies indisponible');
        const candles = await gc(sym, 'D1', 30);
        if (!candles || candles.length < 2) throw new Error('bougies D1 insuffisantes — télécharge des données D1 d\'abord');
        const full = candles.slice(0, -1);   /* l'actuelle (en cours) est écartée */
        const day = full[full.length - 1];
        const pv = compute(day);
        if (!pv.valid) throw new Error('bougie de veille invalide');
        const price = +$('pv-price').value;
        const near = nearest(pv, price);
        const rows = [
          ['Classic', pv.classic],
          ['Fibonacci', pv.fibonacci],
          ['Camarilla', pv.camarilla],
          ['Woodie', pv.woodie],
        ];
        const mark = (v) => (near && near.value === v ? ' ◀ proche' : '');
        out.innerHTML = '<p class="hint" style="margin:4px 0"><b>' + sym + '</b> · veille : H ' + pv.day.high + ' / L ' + pv.day.low + ' / C ' + pv.day.close + (near ? ' · niveau le plus proche de ' + price + ' : ' + near.method + ' ' + near.level + ' (' + near.value + ')' : '') + '</p>' +
          '<div class="scroll"><table class="tbl"><tr><th>Méthode</th><th>PP</th><th>R1/S1</th><th>R2/S2</th><th>R3/S3</th><th>R4/S4</th></tr>' +
          rows.map(([name, p]) => '<tr><th>' + name + '</th><td>' + p.pp + mark(p.pp) + '</td><td>' + (p.r1 == null ? '—' : p.r1 + mark(p.r1)) + '<br>' + (p.s1 == null ? '—' : p.s1 + mark(p.s1)) + '</td><td>' + (p.r2 == null ? '—' : p.r2 + mark(p.r2)) + '<br>' + (p.s2 == null ? '—' : p.s2 + mark(p.s2)) + '</td><td>' + (p.r3 == null ? '—' : p.r3 + mark(p.r3)) + '<br>' + (p.s3 == null ? '—' : p.s3 + mark(p.s3)) + '</td><td>' + (p.r4 == null ? '—' : p.r4 + mark(p.r4)) + '<br>' + (p.s4 == null ? '—' : p.s4 + mark(p.s4)) + '</td></tr>').join('') +
          '</table></div><p class="hint">Au-dessus du PP : les vendeurs perdent le contrôle sous chaque R ; en dessous : les acheteurs sous chaque S. Camarilla est très serré (scalping), ses R4/S4 sont des cassures.</p>';
      } catch (e) {
        out.innerHTML = '<div class="empty">⛔ ' + (e && e.message ? e.message : e) + '</div>';
      } finally {
        btn.disabled = false; btn.textContent = '📐 Calculer les pivots';
      }
    });
  }

  function boot() {
    if (typeof document === 'undefined') return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }
  boot();

  W.SMC_PIVOTS = { compute, nearest };
  console.info('[SMC] pivots : Classic / Fibonacci / Camarilla / Woodie depuis la veille D1');
})();
