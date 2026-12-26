/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · IA LOCALE — INSTINCTS (format « instinct » d'ECC, MIT)
   ---------------------------------------------------------------------------
   Portage du format instinct d'ECC (github.com/affaan-m/ECC) à l'IA locale :
   chaque leçon tirée du journal devient une règle VÉRIFIABLE et persistée —
   { trigger, action, confidence, source, timestamp } — dont la confiance est
   recalculée à chaque trade réel (gain → elle monte, perte → elle descend).

   RÈGLES D'HONNÊTETÉ (les mêmes que local-learner.js) :
   - seuls les trades RÉELS comptent : les backtests sont exclus ;
   - sous MIN_N trades réels (10), un instinct reste « échantillon
     insuffisant » : il est affiché mais n'influence aucun conseil ;
   - la confiance est un taux de réussite lissé de Laplace (wins+1)/(n+2) :
     un instinct n'est jamais à 0 % ou 100 %, il ne prétend pas trancher ;
   - les BE sont neutres (ni gain ni perte) ;
   - apply() n'est PAS un filtre : il renvoie un avis informatif, jamais un
     blocage — la décision reste celle du moteur SMC et de l'utilisateur ;
   - un instinct décrit une TENDANCE mesurée sur le journal, pas une vérité.

   100 % local : localStorage uniquement, aucune donnée envoyée.
   API : window.LOCAL_INSTINCTS { MIN_N, learnFromTrades, all, apply, render,
          reset, confidenceOf }
   Dépend : localStorage (smc_trades, smc_local_instincts).
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.LOCAL_INSTINCTS) return;

  const KEY = 'smc_local_instincts';
  const MIN_N = 10;
  const SEEN_MAX = 2000;

  const num = (x) => (x === null || x === undefined || x === '' ? NaN : +x);
  const r2 = (v) => Math.round(v * 100) / 100;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } };

  function rOf(t) {
    if (Number.isFinite(num(t.R))) return num(t.R);
    const exit = num(t.exitPrice), entry = num(t.entry);
    const risk = Math.abs(entry - num(t.sl));
    if (!Number.isFinite(exit) || !(risk > 0)) return NaN;
    return r2(((exit - entry) * (t.direction === 'buy' ? 1 : -1)) / risk);
  }
  const confBucket = (c) => (c == null || !Number.isFinite(num(c))) ? null
    : num(c) < 60 ? '<60' : num(c) < 70 ? '60-69' : num(c) < 80 ? '70-79' : '80+';
  const rrBucket = (t) => {
    const rr = num(t.rr);
    if (!Number.isFinite(rr) || rr <= 0) return null;
    return rr < 1.5 ? '<1.5' : rr < 3 ? '1.5-3' : '≥3';
  };

  const KIND_LABEL = {
    instrument: 'Instrument', direction: 'Direction',
    conf: 'Confiance', rr: 'R/R planifié',
  };

  /* Confiance = lissage de Laplace : jamais 0 %, jamais 100 %. */
  function confidenceOf(inst) {
    if (!inst || !Number.isFinite(inst.n)) return null;
    return r2((inst.wins + 1) / (inst.n + 2) * 100);
  }

  function blankInstinct(kind, key) {
    return { id: 'inst:' + kind + ':' + key, kind, key, n: 0, wins: 0, losses: 0,
             be: 0, sumR: 0, trigger: '', action: '', source: 'journal',
             created: Date.now(), updated: Date.now() };
  }

  function db() {
    const d = load(KEY, null);
    if (d && d.v === 1 && d.inst && Array.isArray(d.seen)) return d;
    return { v: 1, seen: [], inst: {} };
  }
  function saveDb(d) { store(KEY, d); }

  function texts(kind, key, inst) {
    const conf = confidenceOf(inst);
    const stat = inst.n + ' trade(s) réel(s) · WR ' + Math.round(inst.n ? inst.wins / inst.n * 100 : 0)
      + ' % · R moyen ' + r2(inst.n ? inst.sumR / inst.n : 0);
    const trigger = kind === 'instrument' ? 'Envisager un trade sur ' + key
      : kind === 'direction' ? 'Prendre une position ' + (key === 'buy' ? 'ACHAT' : 'VENTE')
      : kind === 'conf' ? 'Trade avec confiance ' + key + ' %'
      : 'Trade avec R/R planifié ' + key;
    let action;
    if (conf < 40) action = 'Vigilance : ' + stat + '. Tendance défavorable mesurée — envisager d’écarter ou de réduire la taille, après validation backtest/walk-forward.';
    else if (conf < 55) action = 'Prudence : ' + stat + '. Proche de l’équilibre — aucune conclusion fiable.';
    else action = 'Contexte favorable selon le journal : ' + stat + '.';
    return { trigger, action };
  }

  /* Apprend (idempotent) sur une liste de trades du journal. */
  function learnFromTrades(rawTrades) {
    const all = Array.isArray(rawTrades) ? rawTrades : [];
    const d = db();
    let changed = false;
    for (const t of all) {
      if (!t || t.backtest) continue;
      if (t.status !== 'closed') continue;
      const out = t.result;
      if (['tp', 'sl', 'be'].indexOf(out) < 0) continue;
      const tid = String(t.id);
      if (d.seen.indexOf(tid) >= 0) continue;
      const R = rOf(t);
      const keys = [
        ['instrument', t.instrument || null],
        ['direction', t.direction || null],
        ['conf', confBucket(t.conf)],
        ['rr', rrBucket(t)],
      ];
      for (const [kind, key] of keys) {
        if (key == null || key === '') continue;
        const id = 'inst:' + kind + ':' + key;
        const inst = d.inst[id] || (d.inst[id] = blankInstinct(kind, key));
        inst.n += 1;
        if (out === 'tp') inst.wins += 1;
        else if (out === 'sl') inst.losses += 1;
        else inst.be += 1;
        if (Number.isFinite(R)) inst.sumR = r2(inst.sumR + R);
        const tx = texts(kind, key, inst);
        inst.trigger = tx.trigger;
        inst.action = tx.action;
        inst.updated = Date.now();
        changed = true;
      }
      d.seen.push(tid);
      if (d.seen.length > SEEN_MAX) d.seen = d.seen.slice(-SEEN_MAX);
    }
    if (changed) saveDb(d);
    return allInstincts();
  }

  function allInstincts() {
    const d = db();
    return Object.keys(d.inst).map((id) => {
      const inst = Object.assign({}, d.inst[id]);
      inst.confidence = confidenceOf(inst);
      inst.status = inst.n >= MIN_N ? 'actif' : 'insuffisant';
      return inst;
    }).sort((a, b) => a.confidence - b.confidence || b.n - a.n);
  }

  /* Avis informatif sur un trade CANDIDAT (pas un filtre, pas un blocage). */
  function apply(trade) {
    const t = trade || {};
    const keys = [
      ['instrument', t.instrument || null],
      ['direction', t.direction || null],
      ['conf', confBucket(t.conf)],
      ['rr', rrBucket(t)],
    ];
    const matched = [];
    for (const inst of allInstincts()) {
      if (inst.status !== 'actif') continue;
      if (keys.some(([kind, key]) => kind === inst.kind && key != null && String(key) === String(inst.key))) {
        matched.push({ id: inst.id, kind: inst.kind, key: inst.key,
                       confidence: inst.confidence, action: inst.action });
      }
    }
    let advice = 'Aucun instinct actif ne concerne ce trade — l’IA locale ne conclut rien (pas assez de données ou profil neutre).';
    const weakest = matched.slice().sort((a, b) => a.confidence - b.confidence)[0];
    if (matched.length) {
      const list = matched.map((m) => KIND_LABEL[m.kind] + ' « ' + m.key + ' » ' + m.confidence + '%').join(' · ');
      if (weakest.confidence < 40) advice = 'Vigilance renforcée — ' + list + '. ' + weakest.action;
      else if (matched.every((m) => m.confidence >= 55)) advice = 'Contexte statistiquement favorable selon le journal — ' + list + '.';
      else advice = 'Signaux mitigés — ' + list + '.';
    }
    return { matched, advice };
  }

  function reset() { store(KEY, { v: 1, seen: [], inst: {} }); }

  /* ── UI : carte dans l'onglet 🧠 IA locale ─────────────────────────────── */
  function render(el) {
    if (!el) return null;
    const list = allInstincts();
    const active = list.filter((i) => i.status === 'actif');
    const tag = (i) => i.status === 'actif'
      ? (i.confidence < 40 ? '<span class="tag bear">DÉFAVORABLE</span>'
        : i.confidence >= 55 ? '<span class="tag bull">FAVORABLE</span>'
        : '<span class="tag">NEUTRE</span>')
      : '<span class="tag">ÉCHANTILLON INSUFFISANT</span>';
    let html = '<div class="hint">' + list.length + ' instinct(s) appris du journal · ' + active.length
      + ' actif(s) (≥ ' + MIN_N + ' trades réels) · confiance = réussite lissée de Laplace, recalculée à chaque trade.</div>';
    html += list.length ? list.map((i) =>
      '<div class="trade ' + (i.status === 'actif' && i.confidence < 40 ? 'sl' : '') + '">'
      + '<div class="t1"><span>' + esc(KIND_LABEL[i.kind] || i.kind) + ' · ' + esc(i.key) + '</span>'
      + '<span class="hint">confiance ' + i.confidence + '%</span>' + tag(i) + '</div>'
      + '<div class="hint">⚠ ' + esc(i.trigger) + ' → ' + esc(i.action) + '</div>'
      + '</div>').join('')
      : '<div class="empty">Aucun instinct encore appris — journalise des trades réels et clique « Mettre à jour ».</div>';
    html += '<div class="hint">🧠 Instincts de l’IA locale : règles statistiques issues de TON journal uniquement, format inspiré d’ECC (MIT). '
      + 'apply() ne bloque jamais — avis informatif, décision au moteur SMC et à toi. Pas un conseil financier.</div>';
    el.innerHTML = html;
    return list;
  }

  function injectCard() {
    if (typeof document === 'undefined') return false;
    const panel = document.getElementById('p-learner');
    if (!panel || document.getElementById('instincts-card')) return false;
    const card = document.createElement('div');
    card.id = 'instincts-card';
    card.innerHTML = '<h2>🧬 Instincts de l’IA locale</h2>'
      + '<p class="hint">Chaque leçon du journal devient une règle vérifiable (déclencheur → action → confiance). '
      + 'La confiance monte avec les gains réels, descend avec les pertes, et sous ' + MIN_N + ' trades un instinct ne conclut rien.</p>'
      + '<button class="btn" id="instincts-run">🔄 Mettre à jour les instincts</button> '
      + '<button class="btn bad" id="instincts-reset">🧹 Tout effacer</button>'
      + '<div id="instincts-out" style="margin-top:8px"><div class="empty">Clique sur « Mettre à jour les instincts » — 100 % local, rien n’est envoyé.</div></div>';
    panel.appendChild(card);
    const $ = (id) => document.getElementById(id);
    function run() {
      learnFromTrades(load('smc_trades', []));
      render($('instincts-out'));
      if (W.toast) W.toast('Instincts mis à jour depuis le journal ✓', 'ok');
    }
    $('instincts-run').addEventListener('click', run);
    $('instincts-reset').addEventListener('click', () => {
      reset();
      $('instincts-out').innerHTML = '<div class="empty">Instincts effacés — clique « Mettre à jour » pour réapprendre depuis le journal.</div>';
      if (W.toast) W.toast('Instincts de l’IA locale effacés', 'warn');
    });
    return true;
  }

  function boot() {
    if (typeof document === 'undefined') return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }
  boot();

  W.LOCAL_INSTINCTS = { MIN_N, learnFromTrades, all: allInstincts, apply, render, reset, confidenceOf };
  console.info('[SMC] instincts de l’IA locale : règles apprises du journal, confiance recalculée à chaque trade réel');
})();
