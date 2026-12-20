/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · IA LOCALE — apprentissage des erreurs et propositions
   ---------------------------------------------------------------------------
   Objectif : apprendre des erreurs réelles enregistrées dans le journal
   (smc_trades) — signaux perdants, SL touchés, TP ratés, sources qui
   sous-performent — et PROPOSER des solutions concrètes.

   IA LOCALE = sans réseau, sans clé API, sans modèle externe :
   - statistiques déterministes calculées ICI, à partir du journal réel ;
   - aucune donnée ne quitte le navigateur ;
   - aucune règle du moteur n'est modifiée automatiquement : chaque proposition
     porte la mention « à valider en backtest/walk-forward » et reste un conseil.

   RÈGLES D'HONNÊTETÉ :
   - sous MIN_TOTAL trades clôturés (20) : aucun rapport, seulement
     « données insuffisantes » ;
   - une dimension avec moins de MIN_SAMPLE trades (30) est marquée
     « échantillon insuffisant » — aucune conclusion, aucune proposition dessus ;
   - le journal ne mesure pas le MAE/MFE : impossible d'affirmer qu'un SL était
     « trop serré » au-delà du résultat — le module ne le fait pas ;
   - les BE sont exclus des winrates (même convention que les Stats) ;
   - un écart constaté n'est pas une causalité : les propositions décrivent une
     TENDANCE mesurée, jamais une vérité.

   API : window.LOCAL_LEARNER { MIN_SAMPLE, MIN_TOTAL, analyze, render,
        setStatus, findings, resetFindings }
   Dépend : localStorage (smc_trades, smc_local_findings).
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.LOCAL_LEARNER) return;

  const MIN_SAMPLE = 30;
  const MIN_TOTAL = 20;
  const FINDINGS_KEY = 'smc_local_findings';

  const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } };
  const r2 = (v) => Math.round(v * 100) / 100;
  const num = (x) => (x === null || x === undefined || x === '' ? NaN : +x);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function rOf(t) {
    if (Number.isFinite(num(t.R))) return num(t.R);
    const exit = num(t.exitPrice), entry = num(t.entry);
    const risk = Math.abs(entry - num(t.sl));
    if (!Number.isFinite(exit) || !(risk > 0)) return NaN;
    return r2(((exit - entry) * (t.direction === 'buy' ? 1 : -1)) / risk);
  }

  function group(items, keyFn) {
    const m = {};
    for (const x of items) {
      const k = keyFn(x);
      if (k == null || k === '') continue;
      (m[k] = m[k] || []).push(x.R);
    }
    const out = {};
    for (const k of Object.keys(m)) {
      const rs = m[k];
      const base = { n: rs.length, wins: rs.filter((r) => r > 0).length,
                     sumR: r2(rs.reduce((s, r) => s + r, 0)) };
      base.avgR = rs.length ? r2(base.sumR / rs.length) : 0;
      base.wr = base.n ? Math.round(base.wins / base.n * 100) : 0;
      if (rs.length < MIN_SAMPLE) base.insufficient = true;
      out[k] = base;
    }
    return out;
  }

  const confBucket = (c) => (c == null || !Number.isFinite(num(c))) ? null
    : num(c) < 60 ? '<60' : num(c) < 70 ? '60-69' : num(c) < 80 ? '70-79' : '80+';
  const rrBucket = (t) => {
    const rr = num(t.rr);
    if (!Number.isFinite(rr) || rr <= 0) return null;
    return rr < 1.5 ? '<1.5' : rr < 3 ? '1.5-3' : '≥3';
  };

  function analyze(rawTrades) {
    const all = Array.isArray(rawTrades) ? rawTrades : [];
    const closed = all.filter((t) => t.status === 'closed' && t.result !== 'cancel');
    const excluded = {
      be: all.filter((t) => t.status === 'closed' && t.result === 'be').length,
      cancel: all.filter((t) => t.result === 'cancel' || t.status === 'refused').length,
      open: all.filter((t) => t.status !== 'closed').length,
    };
    const scored = closed
      .filter((t) => t.result === 'tp' || t.result === 'sl')
      .map((t) => ({ t, R: rOf(t) }))
      .filter((x) => Number.isFinite(x.R));

    const report = {
      generatedAt: Date.now(),
      total: all.length, closed: closed.length, scored: scored.length, excluded,
      insufficient: scored.length < MIN_TOTAL,
      dims: {}, proposals: [],
    };
    if (report.insufficient) return report;

    report.dims.bySource = group(scored, (x) => x.t.source || 'manuel');
    report.dims.byDirection = group(scored, (x) => x.t.direction);
    report.dims.byInstrument = group(scored, (x) => x.t.instrument);
    report.dims.byConf = group(scored.filter((x) => confBucket(x.t.conf)), (x) => confBucket(x.t.conf));
    report.dims.byRR = group(scored.filter((x) => rrBucket(x.t)), (x) => rrBucket(x.t));

    const P = (id, severity, title, stat, action) =>
      report.proposals.push({ id, severity, title, stat, action, validated: false, ts: Date.now() });

    const weakKeys = (dims, label) => {
      for (const k of Object.keys(dims)) {
        const b = dims[k];
        if (b.insufficient) continue;
        if (b.wr < 40 && b.avgR < 0)
          P('weak:' + label + ':' + k, 'warn',
            '« ' + k + ' » perd régulièrement',
            b.n + ' trades · winrate ' + b.wr + '% · R moyen ' + b.avgR,
            label === 'source'
              ? 'Réduire ou désactiver cette source de signaux après validation en backtest/walk-forward.'
              : 'Retirer cet élément de la sélection après validation en backtest/walk-forward.');
      }
    };
    weakKeys(report.dims.bySource, 'source');
    weakKeys(report.dims.byInstrument, 'instrument');

    const low = report.dims.byConf['<60'], mid = report.dims.byConf['60-69'];
    const strong = report.dims.byConf['80+'];
    const weakConf = (low && !low.insufficient) ? low : (mid && !mid.insufficient) ? mid : null;
    if (weakConf && strong && !strong.insufficient && strong.wr - weakConf.wr >= 15) {
      P('conf-filter', 'info',
        'Les signaux à faible confiance performent nettement moins',
        'conf ' + (weakConf === low ? '<60' : '60-69') + ' : ' + weakConf.wr + '% (' + weakConf.n + ') vs conf 80+ : ' + strong.wr + '% (' + strong.n + ')',
        'Relever le seuil de confiance minimale (Réglages → filtres), à valider en backtest/walk-forward.');
    }

    const rrHi = report.dims.byRR['≥3'], rrMid = report.dims.byRR['1.5-3'];
    if (rrHi && rrMid && !rrHi.insufficient && !rrMid.insufficient && rrMid.wr - rrHi.wr >= 15) {
      P('rr-high', 'info',
        'Les TP très ambitieux (R≥3) atteignent beaucoup moins souvent',
        'R≥3 : ' + rrHi.wr + '% (' + rrHi.n + ') vs R 1.5-3 : ' + rrMid.wr + '% (' + rrMid.n + ')',
        'Envisager un TP resserré ou une sortie partielle — à valider impérativement en walk-forward.');
    }

    const buy = report.dims.byDirection.buy, sell = report.dims.byDirection.sell;
    if (buy && sell && !buy.insufficient && !sell.insufficient && Math.abs(buy.wr - sell.wr) >= 20) {
      const good = buy.wr > sell.wr ? 'ACHAT' : 'VENTE';
      P('dir-bias', 'info',
        'Asymétrie de réussite entre les directions',
        'ACHAT : ' + buy.wr + '% (' + buy.n + ') · VENTE : ' + sell.wr + '% (' + sell.n + ')',
        'Étudier un filtre de direction favorable à ' + good + ' — à valider en backtest (le biais peut être un artefact de marché).');
    }

    if (closed.length >= MIN_TOTAL && excluded.be / closed.length >= 0.35) {
      P('be-heavy', 'info',
        'Beaucoup de sorties break-even',
        excluded.be + ' BE sur ' + closed.length + ' clôturées (' + Math.round(excluded.be / closed.length * 100) + '%)',
        'Revoir les paliers de break-even (30 % / 60 % du chemin vers le TP) — à valider en backtest.');
    }

    return report;
  }

  function findings() { return load(FINDINGS_KEY, []); }
  function setStatus(id, status) {
    const f = findings(), i = f.findIndex((x) => x.id === id);
    if (i >= 0) { f[i].status = status; f[i].ts = Date.now(); store(FINDINGS_KEY, f); }
    return f;
  }
  function remember(report) {
    const f = findings();
    for (const p of report.proposals || []) {
      if (f.some((x) => x.id === p.id)) continue;
      f.push({ id: p.id, title: p.title, stat: p.stat, action: p.action,
               severity: p.severity, status: 'new', ts: Date.now() });
    }
    store(FINDINGS_KEY, f.slice(-100));
    return f;
  }
  function resetFindings() { store(FINDINGS_KEY, []); }

  function bucketTable(dims) {
    const keys = Object.keys(dims);
    if (!keys.length) return '<div class="empty">Aucune dimension</div>';
    return keys.map((k) => {
      const b = dims[k];
      const cell = b.insufficient
        ? k + ' — échantillon insuffisant (' + b.n + ')'
        : '<b>' + esc(k) + '</b> · ' + b.n + ' trades · WR ' + b.wr + '% · R moy ' + b.avgR + ' · ΣR ' + b.sumR;
      return '<div class="row" style="border:0;padding:4px 0"><span>' + cell + '</span></div>';
    }).join('');
  }

  function render(el, report) {
    if (!el) return null;
    const rep = report || analyze(load('smc_trades', []));
    remember(rep);
    const f = findings();
    let html = '';
    if (rep.insufficient) {
      html = '<div class="empty">Données insuffisantes : ' + rep.scored + ' trades clôturés évalués (minimum ' + MIN_TOTAL + '). '
           + 'Continue de journaliser — aucune conclusion ne sera inventée.</div>';
    } else {
      html += '<div class="hint">' + rep.scored + ' trades clôturés évalués · '
            + rep.excluded.be + ' BE et ' + rep.excluded.cancel + ' annulées exclus · '
            + rep.proposals.length + ' proposition(s)</div>';
      html += '<h3>📌 Propositions</h3>';
      html += rep.proposals.length ? rep.proposals.map((p) => {
        const known = f.find((x) => x.id === p.id);
        const st = known ? known.status : 'new';
        const tag = st === 'kept' ? '<span class="tag bull">RETENUE</span>'
                  : st === 'dismissed' ? '<span class="tag bear">ÉCARTÉE</span>' : '';
        return '<div class="trade ' + (p.severity === 'warn' ? 'sl' : '') + '">'
          + '<div class="t1"><span>' + esc(p.title) + '</span>' + tag + '</div>'
          + '<div class="hint">' + esc(p.stat) + '</div>'
          + '<div class="hint">→ ' + esc(p.action) + '</div>'
          + '<div class="hint">⚠️ Proposition statistique — ne modifie rien automatiquement. Valide-la en backtest/walk-forward avant tout changement.</div>'
          + (st === 'new' ? '<button class="btn" onclick="LOCAL_LEARNER.setStatusAndRender(\'' + p.id + '\',\'kept\')">Retenir</button> '
                          + '<button class="btn bad" onclick="LOCAL_LEARNER.setStatusAndRender(\'' + p.id + '\',\'dismissed\')">Écarter</button>' : '')
          + '</div>';
      }).join('') : '<div class="empty">Aucun schéma d\'erreur significatif détecté sur ces données (c\'est une bonne nouvelle).</div>';
      html += '<h3>📊 Par source</h3>' + bucketTable(rep.dims.bySource);
      html += '<h3>📊 Par confiance</h3>' + bucketTable(rep.dims.byConf);
      html += '<h3>📊 Par R planifié</h3>' + bucketTable(rep.dims.byRR);
      html += '<h3>📊 Par direction</h3>' + bucketTable(rep.dims.byDirection);
      html += '<h3>📊 Par instrument</h3>' + bucketTable(rep.dims.byInstrument);
      html += '<div class="hint">🧠 IA locale : statistiques calculées dans ton navigateur, à partir de ton journal uniquement. '
            + 'Aucune donnée envoyée, aucune règle modifiée automatiquement, pas un conseil financier.</div>';
    }
    el.innerHTML = html;
    return rep;
  }

  function setStatusAndRender(id, status, outEl) {
    setStatus(id, status);
    if (outEl) render(outEl);
  }

  W.LOCAL_LEARNER = { MIN_SAMPLE, MIN_TOTAL, analyze, render, findings, setStatus, remember, resetFindings, setStatusAndRender };
})();
