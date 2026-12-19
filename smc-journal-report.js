/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · RAPPORT NARRATIF DU JOURNAL
   ---------------------------------------------------------------------------
   Un texte toujours présent dans l'onglet Journal qui raconte, en français,
   quelles paires/indices se tradent le mieux avec quel style (Tendance de
   fond, Intraday, Scalping) — calculé UNIQUEMENT depuis le journal réel
   (smc_trades). Créatif dans la forme, honnête dans le fond :
   - chaque chiffre cité vient des données ; rien n'est inventé ;
   - sous MIN_SAMPLE (100) trades pour un couple style×instrument, la phrase
     signale « échantillon insuffisant » au lieu de conclure ;
   - le ton varie (rotation de gabarits) mais le contenu reste factuel ;
   - c'est de la statistique descriptive : ni prédiction, ni garantie.

   API : window.SMC_JOURNAL_REPORT { MIN_SAMPLE, buildReport, buildNarrative }
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_JOURNAL_REPORT) return;

  const MIN_SAMPLE = 100;
  const r2 = (v) => Math.round(v * 100) / 100;

  function rOf(t) {
    if (Number.isFinite(+t.R)) return +t.R;
    const exit = +t.exitPrice, entry = +t.entry;
    const risk = Math.abs(entry - (t.originalSl != null ? +t.originalSl : +t.sl));
    if (!Number.isFinite(exit) || !(risk > 0) || t.result === 'cancel') return NaN;
    return ((exit - entry) * (t.direction === 'buy' ? 1 : -1)) / risk;
  }

  function keyOf(t) {
    if (t.style) return String(t.style);
    return 'Type non spécifié';
  }

  /* Pur : statistiques par style et par instrument, avec garde d'échantillon. */
  function buildReport(trades) {
    const all = Array.isArray(trades) ? trades : [];
    const done = all.filter((t) => t && t.status === 'closed' && t.result !== 'cancel');
    const styles = {};
    for (const t of done) {
      const k = keyOf(t);
      const r = rOf(t);
      if (!Number.isFinite(r)) continue;
      const st = styles[k] = styles[k] || { n: 0, sumR: 0, wins: 0, instruments: {} };
      st.n++; st.sumR += r; if (r > 0) st.wins++;
      const inst = st.instruments[String(t.instrument || '?')] = st.instruments[String(t.instrument || '?')] || { n: 0, sumR: 0, wins: 0 };
      inst.n++; inst.sumR += r; if (r > 0) inst.wins++;
    }
    const out = { total: done.length, styles: {}, generatedAt: new Date().toISOString(), minSample: MIN_SAMPLE };
    for (const k of Object.keys(styles)) {
      const st = styles[k];
      const insts = Object.entries(st.instruments).map(([sym, v]) => ({
        sym, n: v.n, sumR: r2(v.sumR), winRate: r2(v.wins / v.n),
        insufficient: v.n < MIN_SAMPLE,
      })).sort((a, b) => b.sumR - a.sumR);
      out.styles[k] = {
        n: st.n, sumR: r2(st.sumR), winRate: r2(st.wins / st.n),
        insufficient: st.n < MIN_SAMPLE,
        best: insts[0] || null,
        worst: insts.length > 1 ? insts[insts.length - 1] : null,
        instruments: insts,
      };
    }
    const solid = Object.entries(out.styles).filter(([, s]) => !s.insufficient && s.n >= MIN_SAMPLE);
    solid.sort((a, b) => b[1].sumR - a[1].sumR);
    out.bestStyle = solid.length ? solid[0][0] : null;
    return out;
  }

  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const fmtR = (v) => (v >= 0 ? '+' : '') + v.toFixed(2) + ' R';
  const pct = (v) => Math.round(v * 100) + ' %';

  /* Pur : le texte narratif — créatif dans la tournure, factuel dans le fond. */
  function buildNarrative(trades) {
    const rep = buildReport(trades);
    if (!rep.total) {
      return 'Le journal est encore vide de positions clôturées : rien à raconter pour l\'instant. Trade, suis tes positions, et le rapport se construira tout seul — chiffres réels, jamais inventés.';
    }
    const tone = rep.total % 3;
    const parts = [];
    parts.push('📊 <strong>Rapport du journal</strong> — ' + rep.total + ' position(s) clôturée(s) analysée(s). ');

    const order = Object.entries(rep.styles).sort((a, b) => b[1].n - a[1].n);
    for (const [k, s] of order) {
      let line;
      if (s.insufficient) {
        line = '<strong>' + esc(k) + '</strong> : ' + s.n + ' trade(s) clôturé(s) — <em>échantillon insuffisant (sous ' + MIN_SAMPLE + '), aucune conclusion fiable</em>';
        if (s.best && s.best.sumR > 0) line += ', même si ' + esc(s.best.sym) + ' pointe à ' + fmtR(s.best.sumR) + ' sur ' + s.best.n + ' trade(s) — encourageant mais pas prouvé';
        line += '.';
      } else if (tone === 0) {
        line = '<strong>' + esc(k) + '</strong> : ' + s.n + ' trades, ' + pct(s.winRate) + ' de réussite, ' + fmtR(s.sumR) + ' au total. ';
        if (s.best) line += 'Ta star sur ce style : <strong>' + esc(s.best.sym) + '</strong> (' + fmtR(s.best.sumR) + ', ' + pct(s.best.winRate) + ' de réussite sur ' + s.best.n + ' trades). ';
        if (s.worst && s.worst.sumR < 0) line += 'À l\'inverse, <strong>' + esc(s.worst.sym) + '</strong> te coûte ' + fmtR(s.worst.sumR) + ' (' + s.worst.n + ' trades) : pourquoi insister ?';
      } else if (tone === 1) {
        line = 'En <strong>' + esc(k) + '</strong>, tu as enchaîné ' + s.n + ' trades pour ' + fmtR(s.sumR) + ' (' + pct(s.winRate) + ' de réussite). ';
        if (s.best) line += 'C\'est sur <strong>' + esc(s.best.sym) + '</strong> que ce style prend tout son sens : ' + fmtR(s.best.sumR) + ' capturés. ';
        if (s.worst && s.worst.sumR < 0) line += 'Mais <strong>' + esc(s.worst.sym) + '</strong> plombe le compte : ' + fmtR(s.worst.sumR) + ' sur ' + s.worst.n + ' trades — à surveiller de près.';
      } else {
        line = '<strong>' + esc(k) + '</strong> — bilan : ' + fmtR(s.sumR) + ' sur ' + s.n + ' trades (' + pct(s.winRate) + ' de réussite). ';
        if (s.best) line += 'Le duo gagnant : <strong>' + esc(s.best.sym) + '</strong> avec ' + fmtR(s.best.sumR) + ' sur ' + s.best.n + ' trades. ';
        if (s.worst && s.worst.sumR < 0) line += 'Le maillon faible : <strong>' + esc(s.worst.sym) + '</strong> (' + fmtR(s.worst.sumR) + ' sur ' + s.worst.n + ' trades).';
      }
      parts.push(line);
    }

    if (rep.bestStyle) {
      const b = rep.styles[rep.bestStyle];
      parts.push('👑 <strong>Ton terrain de jeu</strong> : c\'est en <strong>' + esc(rep.bestStyle) + '</strong> que ton journal dit le mieux ton savoir-faire (' + fmtR(b.sumR) + ' sur ' + b.n + ' trades). ');
      if (b.best && !b.best.insufficient) parts.push('Si tu veux te simplifier la vie : concentre ce style sur <strong>' + esc(b.best.sym) + '</strong>, c\'est là que tes données parlent le plus fort.');
    } else {
      parts.push('⏳ Aucun style n\'atteint encore ' + MIN_SAMPLE + ' trades : continue de remplir le journal — les conclusions viendront avec le volume.');
    }
    parts.push('<span class="hint">Statistique descriptive de ton journal — ni prédiction, ni garantie. Seule la validation walk-forward OOS fait foi.</span>');
    return parts.join('');
  }

  /* ── UI : carte en tête de l'onglet Journal, rafraîchie à chaque rendu ───── */
  function injectCard() {
    const panel = typeof document !== 'undefined' && document.getElementById('p-journal');
    if (!panel || document.getElementById('journal-report-card')) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'journal-report-card';
    card.innerHTML = '<h2>🧾 Rapport du journal — qui trade le mieux, avec quel style ?</h2><div id="journal-report-body" style="line-height:1.55"></div>';
    panel.insertBefore(card, panel.firstChild);
    refresh();
  }

  function readTrades() { try { return JSON.parse(localStorage.getItem('smc_trades')) || []; } catch (e) { return []; } }
  function refresh() {
    const body = document.getElementById('journal-report-body');
    if (body) body.innerHTML = buildNarrative(readTrades());
  }

  /* Recalcule à chaque rendu du journal (toutes les mises à jour passent par renderJournal). */
  function wrapRenderJournal() {
    if (typeof W.renderJournal !== 'function' || W.__SMC_JR_WRAP__) return;
    W.__SMC_JR_WRAP__ = true;
    const legacy = W.renderJournal;
    W.renderJournal = function () {
      const out = legacy.apply(this, arguments);
      try { refresh(); } catch (e) { }
      return out;
    };
    return true;
  }

  function boot() {
    if (typeof document === 'undefined') return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
    wrapRenderJournal();
  }
  boot();

  W.SMC_JOURNAL_REPORT = { MIN_SAMPLE, buildReport, buildNarrative };
  console.info('[SMC] rapport narratif du journal prêt (chiffres réels, échantillons sous ' + MIN_SAMPLE + ' signalés)');
})();
