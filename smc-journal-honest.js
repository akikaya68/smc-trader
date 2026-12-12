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

  /* Remplace sigToJournal : ne crée plus de position "open" sans MT5 */
  window.sigToJournal = async function (s, source) {
    // l'envoi MT5 éventuel est géré par le scanner (SMC_MARKET). Ici on trace
    // uniquement ce qui reste : un signal non exécuté.
    const sent = load('smc_jsent', {}), now = Date.now();
    const key = s.sym + '|' + s.signal;
    if (sent[key] && now - sent[key] < 4 * 3600e3) return;
    sent[key] = now; save('smc_jsent', sent);
    if (typeof cloudSignal === 'function') { try { cloudSignal(s, source).catch(() => { }); } catch (e) { } }
    journalAdd('signal', { ...s, source: source, reason: 'envoi MT5 désactivé (alertes seules)' });
    if (typeof toast === 'function') toast('Signal enregistré (non tradé) · ' + s.sym, 'warn', 3000);
  };

  /* Le scanner appelle cette fonction après chaque envoi MT5 */
  window.SMC_JOURNAL = {
    record,
    add: journalAdd,
    openCount: () => trades().filter((t) => t.status === 'open').length,
    pendingCount: () => trades().filter((t) => t.status === 'pending').length,
    signalCount: () => trades().filter((t) => t.status === 'signal' || t.status === 'refused' || t.status === 'unknown').length,
    trades,
  };

  /* Affichage : ne plus compter signals et refus comme « en cours » */
  window.__SMC_JOURNAL_READY__ = true;
  console.info('[SMC] journal honnête actif : une position « en cours » = une position réelle MT5');
})();
