/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · RÉCONCILIATION JOURNAL ↔ MT5 (point 5 de l'audit)
   ---------------------------------------------------------------------------
   Le journal vit dans le stockage local du navigateur : il peut mentir
   (onglet fermé pendant une clôture, purge, bug de suivi). La seule source
   de vérité est le serveur MT5. Ce module compare les deux et signale :

   - STALE  : position clôturée chez MT5 mais encore « open » dans le journal
              (correction proposée : clôture + P&L réel du serveur) ;
   - FANTÔME : trade « open » du journal introuvable côté MT5 (ordre jamais
              passé, ou hors de la fenêtre consultée) ;
   - ORPHELIN : position MT5 réelle sans aucune ligne dans le journal
              (trade passé à la main ou suivi perdu).

   Aucune suppression automatique : les corrections proposées sont appliquées
   une par une, après clic.

   API : window.SMC_RECONCILE { diff, run, applyFix }
     diff(journal, snapshot)  -> cœur pur, testable hors navigateur
       snapshot = { positions:[], deals:[], orders:[] } (format pont MT5)
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_RECONCILE) return;

  const buyOf = (x) => /BUY/.test(String(x && x.type));
  const idOf = (x) => String(x && (x.positionId != null ? x.positionId : x.id != null ? x.id : x.ticket));

  /* Cœur pur : compare le journal (smc_trades) à un instantané du serveur. */
  function diff(journal, snapshot) {
    const snap = snapshot || {};
    const positions = snap.positions || [];
    const deals = snap.deals || [];
    const journal_ = Array.isArray(journal) ? journal : [];

    // Positions serveur regroupées par positionId, avec P&L réalisé des deals de sortie
    const server = new Map();
    for (const p of positions) {
      server.set(idOf(p), { id: idOf(p), symbol: p.symbol, buy: buyOf(p), closed: false, realized: null, entry: p.price, closePrice: null });
    }
    const byPos = new Map();
    for (const d of deals) {
      const pid = d && d.positionId != null ? String(d.positionId) : null;
      if (!pid) continue;
      let rec = server.get(pid);
      if (!rec) { rec = { id: pid, symbol: d.symbol, buy: /BUY/.test(String(d.type)), closed: false, realized: 0, entry: null, closePrice: null, dealsOnly: true }; server.set(pid, rec); byPos.set(pid, rec); }
      const profit = Number(d.profit);
      if (Number(d.entry) === 0) { rec.entry = d.price != null ? d.price : rec.entry; }
      else if (Number(d.entry) === 1) {
        rec.closed = true;
        if (Number.isFinite(profit)) rec.realized = (rec.realized || 0) + profit;
        if (d.price != null) rec.closePrice = d.price;
      }
    }

    const rows = [];
    const seen = new Set();
    for (const t of journal_) {
      const pid = t && (t.mtPos != null ? String(t.mtPos) : t.mtOrder != null ? String(t.mtOrder) : null);
      if (!pid) { rows.push({ kind: 'SANS_MT5', trade: t, why: 'aucun identifiant MT5 (trade saisi à la main ?)' }); continue; }
      const s = server.get(pid);
      if (!s) {
        if (t.status === 'open' || t.status === 'pending') rows.push({ kind: 'FANTOME', trade: t, why: 'journal « ' + t.status + ' » mais introuvable sur le serveur MT5 (fenêtre consultée ou ordre jamais passé)' });
        continue;
      }
      seen.add(pid);
      if (s.closed && t.status === 'open') {
        rows.push({ kind: 'STALE', trade: t, server: s, why: 'clôturé chez MT5 (P&L ' + (Number.isFinite(s.realized) ? s.realized.toFixed(2) : '?') + ') mais encore « open » dans le journal', fix: { id: t.id, status: 'closed', result: 'mt5', closedAt: Date.now(), pnl: { pips: t.pnl && t.pnl.pips || 0, dollars: Number.isFinite(s.realized) ? s.realized : 0 } } });
      } else if (!s.closed && t.status === 'closed') {
        rows.push({ kind: 'STALE_CLOSED', trade: t, server: s, why: 'toujours ouverte chez MT5 mais « closed » dans le journal', fix: { id: t.id, status: 'open' } });
      }
    }
    for (const [pid, s] of server) {
      if (!seen.has(pid)) rows.push({ kind: 'ORPHELIN', server: s, why: 'position MT5 réelle (' + s.symbol + ' ' + (s.buy ? 'buy' : 'sell') + (s.closed ? ', clôturée' : ', ouverte') + ') absente du journal' });
    }
    const summary = rows.reduce((m, r) => { m[r.kind] = (m[r.kind] || 0) + 1; return m; }, {});
    return { ok: true, rows, summary, checked: { journal: journal_.length, serverPositions: positions.length, deals: deals.length } };
  }

  /* Récupère l'instantané serveur et applique diff(). */
  async function run(days) {
    const mt = W.MT;
    if (!mt || typeof mt.call !== 'function') throw new Error('Pont MT5 non connecté');
    const since = Date.now() - Math.max(1, +days || 30) * 86400e3;
    const [positions, hist] = await Promise.all([
      mt.call('/positions'),
      mt.call('/history', { method: 'POST', body: JSON.stringify({ since }) }),
    ]);
    return diff(loadTrades(), { positions: positions || [], deals: (hist && hist.deals) || [], orders: (hist && hist.orders) || [] });
  }

  function loadTrades() { try { return JSON.parse(localStorage.getItem('smc_trades')) || []; } catch (e) { return []; } }
  function saveTrades(list) { try { localStorage.setItem('smc_trades', JSON.stringify(list)); } catch (e) { } }

  /* Applique une correction STALE (ne supprime jamais, ne touche qu'au statut). */
  function applyFix(row) {
    if (!row || !row.fix || row.fix.id == null) return false;
    const list = loadTrades();
    const t = list.find((x) => String(x.id) === String(row.fix.id));
    if (!t) return false;
    if (row.fix.status === 'closed') {
      t.status = 'closed'; t.result = row.fix.result || 'mt5'; t.closedAt = row.fix.closedAt || Date.now();
      t.pnl = row.fix.pnl || t.pnl || { pips: 0, dollars: 0 };
      t.label = 'Réconcilié avec MT5';
    } else if (row.fix.status === 'open') {
      t.status = 'open'; t.result = null; t.closedAt = null;
      t.label = 'Rétabli : position toujours ouverte chez MT5';
    }
    saveTrades(list);
    if (typeof W.renderJournal === 'function') { try { W.renderJournal(); } catch (e) { } }
    return true;
  }

  /* ── UI : carte dans l'onglet Journal ───────────────────────────────────── */
  function injectCard() {
    if (typeof document === 'undefined' || document.getElementById('rec-card')) return;
    const panel = document.getElementById('p-journal');
    if (!panel) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'rec-card';
    card.innerHTML = `
      <h2>🔎 Réconciliation MT5 (source de vérité)</h2>
      <div class="grid2">
        <div class="field"><label for="rec-days">Fenêtre (jours)</label><input id="rec-days" type="number" min="1" max="365" value="30"></div>
        <div class="field"><label>&nbsp;</label><button class="btn primary" id="rec-run">Comparer au serveur MT5</button></div>
      </div>
      <div id="rec-out" style="margin-top:8px"></div>`;
    panel.appendChild(card);
    const $ = (id) => document.getElementById(id);
    let last = null;
    $('rec-run').addEventListener('click', async () => {
      $('rec-out').textContent = 'Interrogation du serveur MT5…';
      try {
        last = await run(+$('rec-days').value);
        render();
      } catch (e) { $('rec-out').textContent = 'Erreur : ' + (e.message || e); }
    });
    function render() {
      if (!last) return;
      const s = last.summary;
      const total = Object.values(s).reduce((a, b) => a + b, 0);
      if (!total) { $('rec-out').innerHTML = '<p class="hint">✅ Journal et serveur MT5 concordent (' + last.checked.journal + ' lignes de journal, ' + last.checked.serverPositions + ' positions serveur).</p>'; return; }
      $('rec-out').innerHTML =
        '<p class="hint">Écarts trouvés : ' + Object.entries(s).map(([k, v]) => k + '×' + v).join(', ') + '</p>' +
        last.rows.map((r, i) => {
          const t = r.trade;
          const head = r.kind + (t ? ' — ' + (t.instrument || '?') + ' ' + (t.direction || '') : ' — ' + (r.server && r.server.symbol || '?'));
          const btn = r.fix ? '<button class="btn" data-i="' + i + '">Corriger</button>' : '';
          return '<div class="trade"><div class="t1"><span>' + head + '</span>' + btn + '</div><div class="hint">' + r.why + '</div></div>';
        }).join('');
      $('rec-out').querySelectorAll('button[data-i]').forEach((b) => {
        b.addEventListener('click', () => {
          if (applyFix(last.rows[+b.dataset.i])) { last.rows.splice(+b.dataset.i, 1); render(); if (W.toast) W.toast('Correction appliquée ✓'); }
        });
      });
    }
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }

  W.SMC_RECONCILE = { diff, run, applyFix };
  console.info('[SMC] réconciliation MT5 prête (aucune suppression automatique)');
})();
