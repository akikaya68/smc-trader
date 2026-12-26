/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · GARDE-FOUS DURS (point 4 de l'audit)
   ---------------------------------------------------------------------------
   Aujourd'hui :
   - l'exposition corrélée (SMC_CORR.exposureCheck) ne fait qu'AVERTIR :
     un signal qui double une position corrélée part quand même.

   CE MODULE, chargé après le site, enrobe l'envoi Telegram des signaux
   (window.tgSendSignal) et BLOQUE l'envoi :
   1. Drawdown total : haut de compte (high-water mark) suivi en stockage
      local, calculé depuis le JOURNAL (capital de référence + P&L réalisé
      et flottant des positions suivies). Si (hwm - solde actuel) / hwm ≥
      maxDDPct (défaut 10 %), tout envoi est arrêté et ne reprend qu'après
      un reset manuel.
   2. Exposition corrélée : si le signal double une position ouverte (même
      instrument, ou instrument corrélé dans le même sens), l'envoi est
      refusé — plus un simple avertissement.

   API : window.SMC_RISKGUARD { cfg, status, resetHalt, checkDrawdown, audit }
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.__SMC_RISKGUARD__) return;
  W.__SMC_RISKGUARD__ = true;

  const CFG_KEY = 'smc_riskguard';
  const HWM_KEY = 'smc_rg_hwm';
  const HALT_KEY = 'smc_rg_halted';
  const DEFAULTS = { enabled: true, maxDDPct: 10, blockCorrelated: true, maxTradesPerDay: 6 };

  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  };

  function cfg() {
    const raw = ls.get(CFG_KEY, {}) || {};
    const maxDDPct = Number(raw.maxDDPct);
    return {
      enabled: raw.enabled !== false,
      blockCorrelated: raw.blockCorrelated !== false,
      maxDDPct: Number.isFinite(maxDDPct) && maxDDPct > 0 && maxDDPct <= 90 ? maxDDPct : DEFAULTS.maxDDPct,
      maxTradesPerDay: Number.isFinite(+raw.maxTradesPerDay) && +raw.maxTradesPerDay > 0 ? +raw.maxTradesPerDay : DEFAULTS.maxTradesPerDay,
    };
  }
  function saveCfg(c) { ls.set(CFG_KEY, c); }

  function status() {
    return { hwm: ls.get(HWM_KEY, null), halted: !!ls.get(HALT_KEY, false), cfg: cfg() };
  }
  function resetHalt() { ls.set(HALT_KEY, false); }
  function resetHwm(v) {
    const val = Number.isFinite(+v) && +v > 0 ? +v : null;
    if (val != null) ls.set(HWM_KEY, val);
    else try { localStorage.removeItem(HWM_KEY); } catch (e) { }
    ls.set(HALT_KEY, false);
  }

  /* Solde et P&L du jour, calculés depuis le journal (suivi manuel).
     Base = capital de référence du dernier trade (smc_paper_cap par défaut),
     P&L réalisé des trades clos + flottant estimé des positions ouvertes
     (prix courant du suivi, s'il existe). Retourne null si le journal est vide. */
  function journalAccount() {
    let list;
    try { list = JSON.parse(localStorage.getItem('smc_trades')) || []; } catch (e) { return null; }
    if (!list.length) return null;
    const cap = Number(list[0] && list[0].capital) ||
      (function () { try { return Number(JSON.parse(localStorage.getItem('smc_paper_cap')) || 1000); } catch (e) { return 1000; } })();
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    let pnlToday = 0;
    for (const t of list) {
      if (t.status === 'closed') {
        const d = Number(t.pnl && t.pnl.dollars) || 0;
        if ((t.closedAt || 0) >= dayStart.getTime()) pnlToday += d;
      } else if (t.status === 'open' && Number.isFinite(+t.currentPrice) && Number.isFinite(+t.entry)) {
        const dir = t.direction === 'buy' ? 1 : -1;
        const size = Number(t.size) || 0;
        const cs = (typeof W.contractSize === 'function') ? (Number(W.contractSize(t.instrument)) || 1) : 1;
        pnlToday += (+t.currentPrice - +t.entry) * dir * size * cs;
      }
    }
    const balance = cap + list.reduce((s, t) => s + (t.status === 'closed' ? (Number(t.pnl && t.pnl.dollars) || 0) : 0), 0);
    if (!(balance > 0)) return null;
    return { balance, pnl: pnlToday, currency: '' };
  }

  /* Retourne {ok, why, ddPct} — ok:false signifie « envoi refusé ». */
  async function checkDrawdown() {
    const c = cfg();
    if (!c.enabled) return { ok: true, skipped: 'désactivé' };
    if (ls.get(HALT_KEY, false)) return { ok: false, why: 'ARRÊT DE SÉCURITÉ : drawdown total maximal atteint — reset manuel requis (Réglages)' };
    const daily = journalAccount();
    if (!daily) return { ok: true, skipped: 'journal vide : solde indisponible' };
    let hwm = ls.get(HWM_KEY, null);
    if (!Number.isFinite(hwm) || hwm <= 0) { ls.set(HWM_KEY, daily.balance); return { ok: true, ddPct: 0, hwm: daily.balance }; }
    hwm = Math.max(hwm, daily.balance);
    ls.set(HWM_KEY, hwm);
    const ddPct = (hwm - daily.balance) / hwm * 100;
    if (ddPct >= c.maxDDPct) {
      ls.set(HALT_KEY, true);
      return { ok: false, why: 'ARRÊT DE SÉCURITÉ : drawdown total ' + ddPct.toFixed(1) + '% ≥ limite ' + c.maxDDPct + '% — plus aucun envoi avant reset manuel', ddPct };
    }
    return { ok: true, ddPct, hwm };
  }

  /* ── AUDIT PASS/BLOCK (inspiré de trader-risk, MIT) ───────────────────────
     Avant : chaque garde-fou renvoyait sa propre phrase, sans vue d'ensemble
     ni limites CUMULATIVES (des pertes OK une par une mais qui, ensemble,
     cassent la limite du jour, passaient).
     audit(signal) renvoie TOUTES les raisons nommées d'un refus :
       { ok, blocks: [{code, why}], warns: [], shouldHalt }
     Codes : drawdown_halt, drawdown_total, daily_loss, max_trades, correlated.
     audit est SANS EFFET DE BORD (ne bloque pas, ne fixe pas le haut de
     compte) : c'est l'appelant (wrapTgSendSignal) qui applique. */
  async function audit(signal) {
    const out = { ok: true, blocks: [], warns: [], shouldHalt: false };
    const c = cfg();
    if (!c.enabled) { out.warns.push({ code: 'disabled', why: 'garde-fous désactivés' }); return out; }
    const halt = ls.get(HALT_KEY, false);
    if (halt) {
      out.blocks.push({ code: 'drawdown_halt', why: 'ARRÊT DE SÉCURITÉ actif : drawdown total maximal atteint — reset manuel requis (Réglages)' });
    } else {
      const daily = journalAccount();
      if (daily) {
        const hwm = ls.get(HWM_KEY, null);
        if (Number.isFinite(hwm) && hwm > 0) {
          const ddPct = (hwm - daily.balance) / hwm * 100;
          if (ddPct >= c.maxDDPct) {
            out.blocks.push({ code: 'drawdown_total', why: 'drawdown total ' + ddPct.toFixed(1) + '% ≥ limite ' + c.maxDDPct + '%' });
            out.shouldHalt = true;
          }
        } else {
          out.warns.push({ code: 'hwm_unset', why: 'haut de compte non fixé — fixé au prochain envoi' });
        }
        /* LIMITE CUMULATIVE DU JOUR : perte du jour vs dailyMaxPct (Réglages SMC) */
        let dailyMaxPct = 2;
        try { const r = JSON.parse(localStorage.getItem('smc_risk')); if (r && Number.isFinite(+r.dailyMaxPct) && +r.dailyMaxPct > 0) dailyMaxPct = +r.dailyMaxPct; } catch (e) { }
        const dailyLimit = daily.balance * dailyMaxPct / 100;
        if (daily.pnl < 0 && -daily.pnl >= dailyLimit) {
          out.blocks.push({ code: 'daily_loss', why: 'perte du jour ' + daily.pnl.toFixed(2) + ' ≥ limite ' + dailyMaxPct + '% (' + dailyLimit.toFixed(2) + ')' });
        }
        /* NOMBRE DE TRADES DU JOUR */
        const maxTrades = Number.isFinite(+c.maxTradesPerDay) && +c.maxTradesPerDay > 0 ? +c.maxTradesPerDay : DEFAULTS.maxTradesPerDay;
        const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
        let nToday = 0;
        try {
          const list = JSON.parse(localStorage.getItem('smc_trades')) || [];
          for (const t of list) if ((t.openedAt || 0) >= dayStart.getTime()) nToday++;
        } catch (e) { }
        if (nToday >= maxTrades) {
          out.blocks.push({ code: 'max_trades', why: nToday + ' trades déjà ouverts aujourd\'hui ≥ limite ' + maxTrades });
        }
      } else {
        out.warns.push({ code: 'no_account', why: 'journal vide : solde indisponible — limites du jour non vérifiées' });
      }
    }
    if (c.blockCorrelated && W.SMC_CORR && typeof W.SMC_CORR.exposureCheck === 'function'
        && signal && signal.sym && signal.signal) {
      try {
        const ex = await W.SMC_CORR.exposureCheck(signal, W.SMC_CORR.cfg());
        if (ex && ex.conflicts && ex.conflicts.length) {
          out.blocks.push({ code: 'correlated', why: 'double une exposition corrélée ouverte (' +
            ex.conflicts.map((k) => k.s + ' ' + k.dir + (k.same ? ' [même instrument]' : ' ρ=' + (+k.r).toFixed(2))).join(', ') + ')' });
        }
      } catch (e) { /* corrélation non calculable : les autres garde-fous s'appliquent */ }
    }
    out.ok = out.blocks.length === 0;
    return out;
  }

  /* Enrobe l'envoi Telegram des signaux : appelé après smc-fixes.js et
     smc-correlation.js, donc voit les signaux qui ont passé leurs filtres. */
  function wrapTgSendSignal() {
    const legacy = W.tgSendSignal;
    if (typeof legacy !== 'function' || W.__SMC_RG_WRAP__) return false;
    W.__SMC_RG_WRAP__ = true;
    W.tgSendSignal = async function (s) {
      const c = cfg();
      if (c.enabled) {
        const a = await audit(s);
        if (a.shouldHalt) ls.set(HALT_KEY, true);
        if (!a.ok) {
          const why = 'Risque refusé : ' + a.blocks.map((b) => b.why).join(' · ') + '.';
          if (typeof W.notify === 'function') W.notify('Garde-fou', why);
          if (typeof W.toast === 'function') W.toast(why, 'err', 8000);
          if (W.SMC_JOURNAL) W.SMC_JOURNAL.record(s, { source: 'analyse', sendResult: { ok: false, ambiguous: false, why } });
          return false;
        }
      }
      return legacy.apply(this, arguments);
    };
    return true;
  }

  /* ── UI : carte dans l'onglet Réglages ──────────────────────────────────── */
  function injectCard() {
    if (typeof document === 'undefined' || document.getElementById('rg-card')) return;
    const panel = document.getElementById('p-settings');
    if (!panel) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'rg-card';
    const st = status();
    card.innerHTML = `
      <h2>🛑 Garde-fous durs</h2>
      <div class="grid2">
        <div class="field"><label><input type="checkbox" id="rg-on" ${st.cfg.enabled ? 'checked' : ''}> Activer les garde-fous durs</label></div>
        <div class="field"><label><input type="checkbox" id="rg-corr" ${st.cfg.blockCorrelated ? 'checked' : ''}> Refuser les signaux qui doublent une exposition corrélée</label></div>
        <div class="field"><label for="rg-dd">Drawdown total max (%)</label><input id="rg-dd" type="number" min="1" max="90" step="1" value="${st.cfg.maxDDPct}"></div>
        <div class="field"><label for="rg-trades">Trades max / jour</label><input id="rg-trades" type="number" min="1" max="50" step="1" value="${st.cfg.maxTradesPerDay}"></div>
        <div class="field"><label>Haut de compte suivi</label><input id="rg-hwm" type="text" readonly value="${st.hwm != null ? Number(st.hwm).toFixed(2) : '— (fixé au premier envoi)'}"></div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        <button class="btn primary" id="rg-save">Enregistrer</button>
        <button class="btn" id="rg-reset" ${st.halted ? '' : 'hidden'}>Débloquer l'arrêt de sécurité</button>
      </div>
      <p class="hint" id="rg-state" style="margin-top:6px"></p>`;
    panel.appendChild(card);
    const $ = (id) => document.getElementById(id);
    function renderState() {
      const s = status();
      $('rg-state').textContent = s.halted
        ? '⛔ ARRÊT ACTIF : drawdown total maximal atteint. Vérifie ton journal avant de débloquer — déblocage manuel uniquement.'
        : '✅ Surveil actif — drawdown total au-delà de ' + s.cfg.maxDDPct + '%, perte du jour au-delà de la limite (Réglages SMC) et plus de ' + s.cfg.maxTradesPerDay + ' trades/jour bloquent tout envoi automatique.';
    }
    renderState();
    $('rg-save').addEventListener('click', () => {
      const dd = Number($('rg-dd').value);
      if (!(dd > 0 && dd <= 90)) { if (W.toast) W.toast('Drawdown max : valeur entre 1 et 90', 'err', 4000); return; }
      const tr = Number($('rg-trades').value);
      if (!(tr > 0 && tr <= 50)) { if (W.toast) W.toast('Trades max / jour : valeur entre 1 et 50', 'err', 4000); return; }
      saveCfg({ enabled: $('rg-on').checked, blockCorrelated: $('rg-corr').checked, maxDDPct: dd, maxTradesPerDay: tr });
      renderState();
      if (W.toast) W.toast('Garde-fous enregistrés ✓');
    });
    $('rg-reset').addEventListener('click', () => {
      if (!confirm('Débloquer l\'arrêt de sécurité ? Le haut de compte sera réinitialisé au prochain envoi.')) return;
      resetHalt();
      $('rg-reset').hidden = true;
      renderState();
      if (W.toast) W.toast('Arrêt de sécurité débloqué (haut de compte re-fixé au prochain envoi)');
    });
    setInterval(() => {
      const s = status();
      $('rg-reset').hidden = !s.halted;
      renderState();
    }, 15000);
  }

  function boot() {
    wrapTgSendSignal();
    if (typeof document === 'undefined') return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }
  boot();

  W.SMC_RISKGUARD = { DEFAULTS, cfg, saveCfg, status, resetHalt, resetHwm, checkDrawdown, audit };
  console.info('[SMC] garde-fous durs : drawdown total ' + cfg().maxDDPct + '% + exposition corrélée ' + (cfg().blockCorrelated ? 'bloquante' : 'en avertissement'));
})();
