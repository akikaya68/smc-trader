/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · JOURNAL HONNÊTE (suivi manuel)
   ---------------------------------------------------------------------------
   RÈGLE (une seule source de vérité = le journal, rempli par l'humain) :
     • signal validé sur Telegram (OUI) ou « Valider et suivre » ->
                            position suivie par smc-track.js sur les bougies ;
     • signal non tradé  -> trade marqué 'signal' (jamais 'open'),
                            clairement étiqueté « signal (non tradé) » ;
     • envoi refusé (garde-fou) -> ligne de type « refusé » avec le motif.
   Aucune position « open » n'est jamais créée automatiquement : la prise de
   position est une décision humaine (broker à la main), l'application suit.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.__SMC_JOURNAL_HONEST__) return;
  window.__SMC_JOURNAL_HONEST__ = true;

  const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } };

  /* Le site stocke le journal sous 'smc_trades' */
  function trades() { return load('smc_trades', []); }
  function saveTrades(list) { save('smc_trades', list); }

  /* Ajoute une entrée au journal en respectant la règle d'honnêteté.
     kind : 'refused' | 'signal' */
  const MODE_LABEL = {
    d1h4h1: 'Tendance de fond', h4h1: 'Tendance de fond (H4+H1)',
    h1m15: 'Intraday', h1m15m5: 'Scalping', h4h1m5: 'H4+H1+M5',
  };
  function modeLabel(mode) { return MODE_LABEL[mode] || null; }
  /* Type de trade d'un signal (Tendance de fond / Intraday / Scalping) :
     style explicite > styles de la cascade > sélecteur multi-TF courant.
     Utilisé par journalAdd ET par smc-track.recordFromSignal — toute
     position validée porte ainsi son type. */
  function typeOf(s) {
    if (!s) return null;
    if (s.style) return String(s.style);
    if (Array.isArray(s.styles) && s.styles.length) {
      return s.styles.map((k) => (window.SMC_CASCADE && typeof window.SMC_CASCADE.styleLabel === 'function') ? window.SMC_CASCADE.styleLabel(k) : String(k)).join(' + ');
    }
    if (s.styleLabel) return String(s.styleLabel);
    const mtfEl = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById('mtf') : null;
    if (mtfEl && mtfEl.value && mtfEl.value !== 'single') return modeLabel(mtfEl.value);
    return null;
  }
  function sessionOf(ts) {
    const h = new Date(ts).getUTCHours();
    if (h >= 22 || h < 7) return 'Asie';
    if (h < 12) return 'Londres';
    if (h < 16) return 'Londres/New York';
    if (h < 21) return 'New York';
    return 'Fin de journée';
  }
  function journalAdd(kind, data) {
    const list = trades();
    const openedAt = Date.now();
    const mtfEl = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById('mtf') : null;
    const style = typeOf(data);
    const tf = data.tf || data.timeframe || (mtfEl && mtfEl.value !== 'single' ? mtfEl.value : null);
    const base = {
      id: Date.now() + Math.random(),
      instrument: data.sym,
      direction: data.direction || (String(data.signal).indexOf('ACHAT') >= 0 ? 'buy' : 'sell'),
      entry: +(data.entry || data.en || 0),
      sl: +(data.sl || 0),
      tp: +(data.tp || 0),
      capital: +load('smc_paper_cap', 1000),
      risk: +load('smc_risk', { risk: 1 }).risk || 1,
      beMoved: false,
      openedAt,
      session: sessionOf(openedAt),
      hourUtc: new Date(openedAt).getUTCHours(),
      style,
      tf,
      source: data.source || 'scan',
      conf: data.conf || 0,
      rr: data.rr || 0,
      pnl: { pips: 0, dollars: 0 },
      // verdict de corrélation structuré (statut, références, expositions) : mesurable plus tard
      corr: data.correlation ? { status: data.correlation.status, pass: !!data.correlation.pass,
        refs: data.correlation.refs || [], expo: data.correlation.expo || [] } : null,
    };
    if (kind === 'refused') {
      Object.assign(base, {
        status: 'refused',
        size: '—',
        reason: data.reason || 'refusé',
        label: 'refusé',
      });
    } else {
      Object.assign(base, {
        status: 'signal',           // signal seul : PAS une position
        size: '—',
        reason: data.reason || 'signal non tradé',
        label: 'signal (non tradé)',
      });
    }
    list.unshift(base);
    saveTrades(list);
    if (typeof renderJournal === 'function') { try { renderJournal(); } catch (e) { } }
    return base;
  }

  /* Point d'entrée unique : décide QUOI écrire dans le journal.
     Appelé par l'analyse, le scan et toute autre source de signal. */
  function record(sig, context) {
    context = context || {};
    const st = context.sendResult;
    if (!st) {
      // aucun envoi tenté : on trace le signal sans prétendre qu'il est ouvert
      return journalAdd('signal', { ...sig, source: context.source, reason: 'signal non tradé' });
    }
    if (st.ok) {
      return journalAdd('signal', { ...sig, source: context.source, reason: st.why || 'signal non tradé' });
    }
    return journalAdd('refused', { ...sig, source: context.source, reason: st.why || 'refusé' });
  }

  /* ─────────────────────────────────────────────────────────────────────────
     Telegram d'abord : si Telegram est configuré, le signal est ENVOYÉ SUR
     TELEGRAM (validation OUI/NON). Aucune position n'est ouverte sans cette
     validation humaine. Sans Telegram : « alertes seules » (journal).
     ───────────────────────────────────────────────────────────────────────── */
  function telegramReady() {
    try {
      const c = (typeof tgCfg === 'function') ? tgCfg() : load('smc_telegram', {});
      return !!(c && c.token && c.chatId);
    } catch (e) { return false; }
  }

  /* Libellé de corrélation ajouté au journal (rempli par smc-correlation.js) */
  function corrTxt(s) { return s.correlation && s.correlation.label ? ' · corrélation : ' + s.correlation.label : ''; }

  /* Remplace sigToJournal : ne crée jamais de position « open » automatiquement */
  window.sigToJournal = async function (s, source) {
    const sent = load('smc_jsent', {}), now = Date.now();
    const key = s.sym + '|' + s.signal;
    if (sent[key] && now - sent[key] < 4 * 3600e3) return;
    sent[key] = now; save('smc_jsent', sent);
    if (typeof cloudSignal === 'function') { try { cloudSignal(s, source).catch(() => { }); } catch (e) { } }

    if (telegramReady() && typeof window.tgSendSignal === 'function') {
      // Validation humaine obligatoire : ici, seulement la demande sur Telegram.
      let ok = false;
      try { ok = !!(await window.tgSendSignal(s, source)); } catch (e) { ok = false; }
      if (ok) {
        journalAdd('signal', { ...s, source: source, reason: 'envoyé sur Telegram · en attente de ta validation (20 min)' + corrTxt(s) });
        if (typeof toast === 'function') toast('Signal envoyé sur Telegram : en attente de ta validation ✓', 'ok', 4500);
        return;
      }
      // Échec d'envoi : on libère le verrou anti-doublon pour permettre un nouvel essai
      delete sent[key]; save('smc_jsent', sent);
      journalAdd('signal', { ...s, source: source, reason: 'Telegram indisponible · signal non envoyé' });
      if (typeof toast === 'function') toast('Signal non envoyé : Telegram indisponible', 'err', 4000);
      return;
    }

    journalAdd('signal', { ...s, source: source, reason: 'alertes seules (Telegram non configuré)' + corrTxt(s) });
    if (typeof toast === 'function') toast('Signal enregistré (non tradé) · ' + s.sym, 'warn', 3000);
  };

  /* Complète les types manquants des anciennes entrées quand le tf (mode
     multi-TF) le permet — jamais inventé au-delà. */
  function backfillTypes() {
    const list = trades();
    let changed = false;
    for (const t of list) {
      if (!t.style && t.tf && MODE_LABEL[t.tf]) { t.style = MODE_LABEL[t.tf]; changed = true; }
    }
    if (changed) saveTrades(list);
    return changed;
  }

  window.SMC_JOURNAL = {
    record,
    add: journalAdd,
    typeOf,
    modeLabel,
    openCount: () => trades().filter((t) => t.status === 'open').length,
    signalCount: () => trades().filter((t) => t.status === 'signal' || t.status === 'refused').length,
    trades,
  };
  backfillTypes();

  /* Affichage : ne plus compter signaux et refus comme « en cours » */
  window.__SMC_JOURNAL_READY__ = true;
  console.info('[SMC] journal honnête actif : une position « en cours » = une position validée et suivie');
})();
