/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · JOURNAL HONNÊTE (aligné sur MT5)
   ---------------------------------------------------------------------------
   PROBLÈME CORRIGÉ (constaté sur ton compte) :

   1) Le journal créait une position « papier » de statut "open" dès qu'un
      signal passait, MÊME SANS ENVOI vers MT5. Résultat : des positions
      « en cours » dans le Journal alors que MetaTrader ne recevait rien.
      Déclencheurs : le réglage `sc-auto` (ancien panneau) était sur "off",
      et le nouveau moteur (SMC_MARKET) ignorait totalement sigToJournal.

   2) La taille affichée était fausse : contractSize() renvoie 1 pour les
      synthétiques/crypto, d'où « 2500 lots » sur EUR/USD et « 0.01 » sur
      Volatility 75. Elle n'a aucun rapport avec le lot réellement envoyé.

   NOUVELLE RÈGLE (une seule source de vérité = MT5) :
     • envoi MT5 RÉUSSI  -> trade journal status 'open' avec le VRAI ticket,
                            le VRAI volume et le VRAI prix d'exécution ;
     • envoi MT5 REFUSÉ  -> aucun trade « ouvert » ; ligne de type « refusé » ;
     • aucun envoi (alertes seules) -> trade marqué 'signal' (pas 'open'),
                            clairement étiqueté « signal, non tradé » ;
     • clôture -> synchronisée depuis l'historique MT5 (P&L réel).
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
     kind : 'mt5' (position réelle) | 'pending' (ordre limit réel) | 'refused' | 'signal' */
  function journalAdd(kind, data) {
    const list = trades();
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
      openedAt: Date.now(),
      source: data.source || 'scan',
      conf: data.conf || 0,
      rr: data.rr || 0,
      pnl: { pips: 0, dollars: 0 },
      // verdict de corrélation structuré (statut, références, expositions) : mesurable plus tard
      corr: data.correlation ? { status: data.correlation.status, pass: !!data.correlation.pass,
        refs: data.correlation.refs || [], expo: data.correlation.expo || [] } : null,
    };
    if (kind === 'mt5') {
      Object.assign(base, {
        status: 'open',             // VRAIE position ouverte chez MT5
        size: String(data.volume),
        mtOrder: data.ticket ? String(data.ticket) : null,
        mtPos: data.ticket ? String(data.ticket) : null,
        executedAt: Date.now(),
        label: 'MT5 · position ouverte',
      });
    } else if (kind === 'pending') {
      Object.assign(base, {
        status: 'pending',          // ordre en attente réel chez MT5
        size: String(data.volume),
        mtOrder: data.ticket ? String(data.ticket) : null,
        mtPos: null,
        pending: true,
        executedAt: Date.now(),
        label: 'MT5 · ordre limit en attente',
      });
    } else if (kind === 'refused') {
      Object.assign(base, {
        status: 'refused',
        size: '—',
        reason: data.reason || 'refusé par MT5',
        label: 'MT5 · refusé',
      });
    } else if (kind === 'unknown') {
      Object.assign(base, {
        status: 'unknown',
        size: '—',
        mtOrder: data.ticket ? String(data.ticket) : null,
        reason: data.reason || 'résultat MT5 indéterminé — vérifier le terminal avant tout nouvel envoi',
        label: 'MT5 · résultat indéterminé',
      });
    } else {
      Object.assign(base, {
        status: 'signal',           // signal seul : PAS une position
        size: '—',
        reason: data.reason || 'envoi MT5 désactivé',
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
    const st = context.sendResult;   // retour de sendSignal() du scanner
    if (!st) {
      // aucun envoi tenté : on trace le signal sans prétendre qu'il est ouvert
      return journalAdd('signal', { ...sig, source: context.source, reason: 'envoi MT5 désactivé' });
    }
    if (st.ambiguous) {
      return journalAdd('unknown', { ...sig, ticket: st.ticket, source: context.source, reason: st.why });
    }
    if (st.ok) {
      if (st.pending) return journalAdd('pending', { ...sig, volume: st.volume, ticket: st.ticket, source: context.source });
      return journalAdd('mt5', { ...sig, volume: st.volume, ticket: st.ticket, entry: st.price || sig.entry, source: context.source });
    }
    return journalAdd('refused', { ...sig, source: context.source, reason: st.why || 'refusé' });
  }

  /* ─────────────────────────────────────────────────────────────────────────
     ACTUALISATION (index corrigé) — Telegram et journal
     • sigToJournal : si Telegram est configuré, le signal est ENVOYÉ SUR
       TELEGRAM (validation OUI/NON puis saisie du risque). Aucun ordre MT5
       n'est envoyé depuis l'analyse sans cette validation humaine.
       Sans Telegram : comportement « alertes seules » inchangé.
     • mtJournalAdd : un ordre LIMIT accepté est journalisé « en attente »
       (et non « position ouverte »). syncPending() le fait passer en « open »
       au remplissage, ou le clôt s'il est annulé ou expiré.
     ───────────────────────────────────────────────────────────────────────── */
  function telegramReady() {
    try {
      const c = (typeof tgCfg === 'function') ? tgCfg() : load('smc_telegram', {});
      return !!(c && c.token && c.chatId);
    } catch (e) { return false; }
  }

  /* Libellé de corrélation ajouté au journal (rempli par smc-correlation.js) */
  function corrTxt(s) { return s.correlation && s.correlation.label ? ' · corrélation : ' + s.correlation.label : ''; }

  /* Remplace sigToJournal : ne crée jamais de position « open » sans MT5 */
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
        if (typeof toast === 'function') toast('Signal envoyé sur Telegram : validation et risque requis avant MT5 ✓', 'ok', 4500);
        return;
      }
      // Échec d'envoi : on libère le verrou anti-doublon pour permettre un nouvel essai
      delete sent[key]; save('smc_jsent', sent);
      journalAdd('signal', { ...s, source: source, reason: 'Telegram indisponible · aucun ordre envoyé' });
      if (typeof toast === 'function') toast('Signal non envoyé : Telegram indisponible', 'err', 4000);
      return;
    }

    journalAdd('signal', { ...s, source: source, reason: 'alertes seules (Telegram non configuré)' + corrTxt(s) });
    if (typeof toast === 'function') toast('Signal enregistré (non tradé) · ' + s.sym, 'warn', 3000);
  };

  /* Ordre LIMIT accepté par MT5 : statut « en attente », jamais « position ouverte ».
     Les ordres au marché gardent le comportement d'origine (suivi par mtTrack). */
  const legacyMtJournalAdd = window.mtJournalAdd;
  window.mtJournalAdd = function (p) {
    if (!p || !p.pending) {
      return typeof legacyMtJournalAdd === 'function' ? legacyMtJournalAdd.apply(this, arguments) : undefined;
    }
    journalAdd('pending', { sym: p.sym, direction: p.direction, entry: p.en, sl: p.sl, tp: p.tp, volume: p.vol, ticket: p.orderId, source: 'telegram' });
  };

  /* Suivi des ordres LIMIT en attente : même logique que mtTrack (inline), appliquée
     au statut « pending ». Au remplissage, le trade passe en « open » et mtTrack prend
     le relais pour la clôture. Un pont injoignable ne modifie rien. */
  async function syncPending() {
    const mt = window.MT;
    if (!mt || typeof mt.call !== 'function') return { ok: false, changed: 0 };
    const waiting = trades().filter((t) => t.status === 'pending' && t.mtOrder);
    if (!waiting.length) return { ok: true, changed: 0 };
    let orders, hist;
    try {
      const since = Math.min(...waiting.map((t) => +t.openedAt || Date.now())) - 60000;
      [orders, hist] = await Promise.all([
        mt.call('/orders'),
        mt.call('/history', { method: 'POST', body: JSON.stringify({ since }) }),
      ]);
    } catch (e) { return { ok: false, changed: 0 }; }
    const pendIds = new Set((orders || []).map((o) => String(o.id)));
    const hOrd = new Map(((hist && hist.orders) || []).map((o) => [String(o.ticket), o]));
    const deals = (hist && hist.deals) || [];
    // Lecture et écriture SANS await entre les deux : aucune course avec mtTrack
    const list = trades(); let changed = 0;
    for (const t of list) {
      if (t.status !== 'pending' || !t.mtOrder) continue;
      if (pendIds.has(String(t.mtOrder))) continue;   // encore en attente chez MT5
      const ho = hOrd.get(String(t.mtOrder));
      if (!ho) continue;                              // historique pas encore à jour : on attend
      if (ho.state === 'filled' && ho.positionId) {
        const fill = deals.find((d) => String(d.positionId) === String(ho.positionId) && Number(d.entry) === 0);
        t.status = 'open'; t.mtPos = String(ho.positionId); t.pending = false;
        if (fill) t.entry = fill.price;
        t.executedAt = Date.now(); t.label = 'MT5 · position ouverte';
      } else {
        t.status = 'closed'; t.result = 'cancel'; t.closedAt = Date.now(); t.pnl = { pips: 0, dollars: 0 };
        if (typeof notify === 'function') { try { notify('Ordre non exécuté', t.instrument + ' — annulé ou expiré'); } catch (e) { } }
      }
      changed++;
    }
    if (changed) {
      saveTrades(list);
      if (typeof renderJournal === 'function') { try { renderJournal(); } catch (e) { } }
    }
    return { ok: true, changed };
  }
  setTimeout(() => { syncPending(); }, 8000);
  setInterval(() => { if (document.visibilityState !== 'hidden') syncPending(); }, 60 * 1000);

  /* Le scanner appelle cette fonction après chaque envoi MT5 */
  window.SMC_JOURNAL = {
    record,
    add: journalAdd,
    openCount: () => trades().filter((t) => t.status === 'open').length,
    pendingCount: () => trades().filter((t) => t.status === 'pending').length,
    signalCount: () => trades().filter((t) => t.status === 'signal' || t.status === 'refused' || t.status === 'unknown').length,
    trades,
    syncPending,
  };

  /* Affichage : ne plus compter signals et refus comme « en cours » */
  window.__SMC_JOURNAL_READY__ = true;
  console.info('[SMC] journal honnête actif : une position « en cours » = une position réelle MT5');
})();
