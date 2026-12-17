/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · MÉTRIQUES DE PROCESSUS (point 6 de l'audit)
   ---------------------------------------------------------------------------
   La rentabilité dépend autant de l'EXÉCUTION que du signal : un SL correct
   gâché par 20 bp de slippage change l'espérance. Ce module mesure, sans
   rien bloquer :

   - SLIPPAGE signal → exécution : écart (en points de base) entre le prix
     d'entrée voulu (s.en) et le prix réellement rempli par le pont MT5 ;
   - TAUX DE SUIVI : parmi les tentatives d'envoi automatique, combien ont
     été placées, refusées par le courtier, ou bloquées par les garde-fous ;
   - RAISONS DE REFUS : texte de refus agrégé, pour voir ce qui échoue.

   Les événements sont conservés en stockage local (ring buffer 500) — pas
   de serveur, pas de télémétrie.

   API : window.SMC_PROCMETRICS { record, aggregate, clear, report }
     aggregate(records) -> cœur pur, testable hors navigateur
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.__SMC_PROCMETRICS__) return;
  W.__SMC_PROCMETRICS__ = true;

  const KEY = 'smc_procmetrics';
  const CAP = 500;

  function all() { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { return []; } }
  function push(ev) {
    const list = all();
    list.push(Object.assign({ ts: Date.now() }, ev));
    while (list.length > CAP) list.shift();
    try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (e) { }
  }

  function record(type, data) {
    if (!type) return;
    push(Object.assign({ type: String(type) }, data && typeof data === 'object' ? data : {}));
  }

  /* Cœur pur : agrège la liste d'événements en métriques. */
  function aggregate(records) {
    const rs = (records || []).filter((r) => r && r.type === 'exec');
    const placed = rs.filter((r) => r.outcome === 'placed');
    const refused = rs.filter((r) => r.outcome === 'refused');
    const blocked = rs.filter((r) => r.outcome === 'blocked');
    const errors = rs.filter((r) => r.outcome === 'error');
    const slips = placed
      .map((r) => (Number.isFinite(+r.intended) && +r.intended > 0 && Number.isFinite(+r.fill))
        ? Math.abs(+r.fill - +r.intended) / +r.intended * 10000 : null)
      .filter((v) => v != null)
      .sort((a, b) => a - b);
    const q = (p) => slips.length ? slips[Math.min(slips.length - 1, Math.floor(p * slips.length))] : null;
    const refusReasons = {};
    for (const r of refused) {
      const why = String(r.reason || 'inconnue').slice(0, 80);
      refusReasons[why] = (refusReasons[why] || 0) + 1;
    }
    const attempts = rs.length;
    return {
      attempts,
      placed: placed.length,
      refused: refused.length,
      blocked: blocked.length,
      errors: errors.length,
      followRate: attempts ? placed.length / attempts : null,
      slippage: slips.length ? { n: slips.length, avgBp: slips.reduce((s, v) => s + v, 0) / slips.length, p50Bp: q(0.5), p90Bp: q(0.9), maxBp: slips[slips.length - 1] } : null,
      refusReasons,
    };
  }

  function clear() { try { localStorage.removeItem(KEY); } catch (e) { } }

  function report() { return aggregate(all()); }

  /* Enrobe autoSend (chargé après smc-riskguard.js, donc voit ce qui passe
     les garde-fous ; les blocages du garde-fou sont comptés par lui-même). */
  function wrapAutoSend() {
    const legacy = W.autoSend;
    if (typeof legacy !== 'function' || W.__SMC_PM_WRAP__) return false;
    W.__SMC_PM_WRAP__ = true;
    W.autoSend = async function (s) {
      const intended = s && Number(s.en);
      const sym = s && s.sym, sig = s && s.signal;
      let res = null;
      try { res = await legacy.apply(this, arguments); }
      catch (e) {
        record('exec', { sym, signal: sig, intended: Number.isFinite(intended) ? intended : null, outcome: 'error', reason: String(e && e.message || e).slice(0, 120) });
        throw e;
      }
      // Détection du résultat : le journal MT5 n'est écrit qu'en cas de succès.
      const j = (function () { try { return JSON.parse(localStorage.getItem('smc_trades')) || []; } catch (e) { return []; } })();
      const lastJ = j[0];
      const justPlaced = lastJ && sym && lastJ.instrument === sym && String(lastJ.mtOrder || '') !== '' &&
        (!lastJ.openedAt || Date.now() - lastJ.openedAt < 30000);
      if (justPlaced) {
        record('exec', {
          sym, signal: sig,
          intended: Number.isFinite(intended) ? intended : null,
          fill: Number.isFinite(+lastJ.entry) ? +lastJ.entry : null,
          pending: !!lastJ.pending,
          outcome: 'placed',
        });
      } else {
        record('exec', { sym, signal: sig, intended: Number.isFinite(intended) ? intended : null, outcome: 'refused', reason: 'refus courtier ou filtre MT5 (voir toast)' });
      }
      return res;
    };
    return true;
  }

  /* ── UI : carte dans l'onglet Statistiques ──────────────────────────────── */
  function injectCard() {
    if (typeof document === 'undefined' || document.getElementById('pm-card')) return;
    const panel = document.getElementById('p-stats');
    if (!panel) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'pm-card';
    card.innerHTML = `
      <h2>📏 Qualité d'exécution</h2>
      <p class="hint">Mesure ce qui se passe entre le signal et le marché : slippage réel (en points de base), taux d'ordres placés, refus. 500 derniers événements, stockage local uniquement.</p>
      <div id="pm-out" style="margin-top:8px"></div>
      <div style="margin-top:8px"><button class="btn" id="pm-refresh">Actualiser</button><button class="btn bad" id="pm-clear">Effacer l'historique</button></div>`;
    panel.appendChild(card);
    const $ = (id) => document.getElementById(id);
    function fmt(v, unit) { return v == null ? '—' : (Math.round(v * 10) / 10) + (unit || ''); }
    function render() {
      const m = report();
      $('pm-out').innerHTML = `
        <div class="grid2">
          <div class="field"><label>Tentatives d'envoi</label><input readonly value="${m.attempts}"></div>
          <div class="field"><label>Placés / refusés / bloqués</label><input readonly value="${m.placed} / ${m.refused} / ${m.blocked}"></div>
          <div class="field"><label>Taux de placement</label><input readonly value="${m.followRate == null ? '—' : (m.followRate * 100).toFixed(0) + '%'}"></div>
          <div class="field"><label>Slippage moyen (bp)</label><input readonly value="${m.slippage ? fmt(m.slippage.avgBp) : '—'}"></div>
          <div class="field"><label>Slippage médian (bp)</label><input readonly value="${m.slippage ? fmt(m.slippage.p50Bp) : '—'}"></div>
          <div class="field"><label>Slippage p90 (bp)</label><input readonly value="${m.slippage ? fmt(m.slippage.p90Bp) : '—'}"></div>
        </div>
        ${Object.keys(m.refusReasons).length ? '<p class="hint">Refus : ' + Object.entries(m.refusReasons).map(([k, v]) => k + ' ×' + v).join(' · ') + '</p>' : ''}`;
    }
    render();
    $('pm-refresh').addEventListener('click', render);
    $('pm-clear').addEventListener('click', () => { if (confirm('Effacer les métriques d\'exécution ?')) { clear(); render(); } });
    setInterval(render, 30000);
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }

  function boot() { wrapAutoSend(); }
  boot();

  W.SMC_PROCMETRICS = { record, aggregate, clear, report, CAP };
  console.info('[SMC] métriques de processus actives (slippage, taux de placement, refus)');
})();
