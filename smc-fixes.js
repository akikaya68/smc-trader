/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · CORRECTIFS D'INTÉGRATION v1
   1) checkSetup() : appelée par l'analyse par lot mais JAMAIS définie dans le site
      -> l'analyse « une famille complète » plantait. Implémentation alignée sur
      qualityCheck() (mêmes filtres que l'onglet Analyse).
   2) Risque unifié : smc_risk est la seule source (Réglages + analyse + scan).
   3) Garde-fou : refus d'un ordre dont le R/R réel (après recadrage broker)
      est inférieur au minimum configuré.
   Chargé après le script principal du site.
   4) Intégration Telegram ↔ MT5 : constantes manquantes (MAX_OPEN_AUTO, DUP_MS),
      échappement Markdown des symboles, signalement sur Telegram des ordres non envoyés,
      lot exécuté = lot affiché (blocage si le recalcul diffère).
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  if (window.__SMC_FIXES__) return;
  window.__SMC_FIXES__ = true;

  const load = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };

  /* ── 1) checkSetup manquant ─────────────────────────────────────────── */
  if (typeof window.checkSetup !== 'function') {
    window.checkSetup = function (lv, minRR, price) {
      // mêmes règles que qualité (smc_quality) + R/R minimum de l'analyse
      const q = load('smc_quality', { maxRR: 5.1, minStop: 0.1, maxStop: 3 });
      const en = lv && lv.en, sl = lv && lv.sl, tp = lv && lv.tp;
      if (!(en > 0) || !(sl > 0) || !(tp > 0)) {
        return { ok: false, lv, reason: 'niveaux invalides' };
      }
      const rr = Math.abs(en - sl) > 0 ? Math.abs(tp - en) / Math.abs(en - sl) : 0;
      if (rr < minRR) return { ok: false, lv, reason: 'R/R ' + rr.toFixed(2) + ' < ' + minRR };
      const sp = Math.abs(en - sl) / en * 100;
      if (rr > q.maxRR) {
        if (sp < q.minStop) return { ok: false, lv, reason: 'stop trop serré (' + sp.toFixed(3) + '%)' };
        return { ok: false, lv, reason: 'R/R ' + rr.toFixed(2) + ' > max ' + q.maxRR };
      }
      if (sp > q.maxStop) return { ok: false, lv, reason: 'stop trop large (' + sp.toFixed(2) + '%)' };
      // le prix doit être cohérent avec le sens (évite un TP du mauvais côté)
      const buy = tp > sl;
      if (buy && !(sl < en && en < tp)) return { ok: false, lv, reason: 'niveaux incohérents (achat)' };
      if (!buy && !(tp < en && en < sl)) return { ok: false, lv, reason: 'niveaux incohérents (vente)' };
      return { ok: true, lv };
    };
  }

  /* ── 4) Intégration Telegram ↔ MT5 (index corrigé) ─────────────────────────
     Ces correctifs ne modifient pas l'index : ils s'appliquent à l'exécution,
     après le script principal (les appels du site se résolvent au moment de
     l'appel, donc ils utilisent les versions corrigées).                      */

  // 4a) Constantes utilisées par l'index mais jamais déclarées. Sans elles,
  //     autoSend() levait « MAX_OPEN_AUTO is not defined » : aucun ordre ne
  //     partait après un OUI Telegram. Valeurs alignées sur le scanner (maxPos 3)
  //     et sur le journal (anti-doublon 4 h).
  if (typeof window.MAX_OPEN_AUTO !== 'number') window.MAX_OPEN_AUTO = 3;
  if (typeof window.DUP_MS !== 'number') window.DUP_MS = 4 * 3600e3;

  // 4b) Telegram en Markdown : un symbole comme R_75 ou 1HZ10V (underscore isolé)
  //     fait rejeter le message (« can't parse entities »). Les « _ » ne servent
  //     jamais de balisage dans nos messages : on les échappe. En dernier recours,
  //     le message part en texte brut plutôt que d'être perdu.
  const legacyTgApi = window.tgApi;
  if (typeof legacyTgApi === 'function' && !window.__SMC_TG_MD_FIX__) {
    window.tgApi = async function (method, payload) {
      let p = payload || {};
      if (method === 'sendMessage' && p.parse_mode === 'Markdown' && typeof p.text === 'string') {
        p = Object.assign({}, p, { text: p.text.replace(/_/g, '\\_') });
      }
      try { return await legacyTgApi.call(this, method, p); }
      catch (e) {
        if (method === 'sendMessage' && p.parse_mode && /parse entities|can't parse/i.test(String(e && e.message))) {
          const plain = Object.assign({}, p); delete plain.parse_mode;
          return legacyTgApi.call(this, method, plain);
        }
        throw e;
      }
    };
    window.__SMC_TG_MD_FIX__ = true;
  }

  // 4c) Compteurs de diagnostic (sans changer le comportement) : ordres /trade
  //     envoyés, messages Telegram émis, et dernier message d'erreur affiché.
  let tradeCalls = 0, tgSentCount = 0, lastToastMsg = '';
  if (window.MT && typeof window.MT.call === 'function' && !window.__SMC_TRADE_COUNTER__) {
    const origCall = window.MT.call;
    window.MT.call = function (path) {
      if (path === '/trade') tradeCalls++;
      return origCall.apply(this, arguments);
    };
    window.__SMC_TRADE_COUNTER__ = true;
  }
  if (typeof window.toast === 'function' && !window.__SMC_TOAST_TRACK__) {
    const legacyToast = window.toast;
    window.toast = function (msg) { lastToastMsg = String(msg || ''); return legacyToast.apply(this, arguments); };
    window.__SMC_TOAST_TRACK__ = true;
  }
  if (typeof window.tgSend === 'function' && !window.__SMC_TG_COUNT__) {
    const legacyTgSend = window.tgSend;
    window.tgSend = function () { tgSentCount++; return legacyTgSend.apply(this, arguments); };
    window.__SMC_TG_COUNT__ = true;
  }

  // 4d) Après un OUI Telegram puis CONFIRMER, autoSend() peut sortir sans rien
  //     envoyer (doublon récent, limite de positions, perte journalière, réponse
  //     indéterminée) et ne le signalait que dans l'application. Si aucun message
  //     de résultat n'est parti sur Telegram, on l'envoie avec la raison.
  const legacyAutoSend = window.autoSend;
  if (typeof legacyAutoSend === 'function' && !window.__SMC_AUTOSEND_WRAP__) {
    window.autoSend = async function (s) {
      const tradesBefore = tradeCalls, tgBefore = tgSentCount;
      lastToastMsg = '';
      const result = await legacyAutoSend.apply(this, arguments);
      if (s && s.telegramApproved && tgSentCount === tgBefore && typeof window.tgSend === 'function') {
        const detail = lastToastMsg ? ' Détail : ' + lastToastMsg : '';
        const verdict = tradeCalls === tradesBefore ? 'Aucun ordre envoyé.' : 'Résultat à confirmer.';
        await window.tgSend('⚠️ ' + verdict + ' ' + (s.sym || '') + ' — vérifie le terminal MT5 avant tout nouvel essai.' + detail);
      }
      return result;
    };
    window.__SMC_AUTOSEND_WRAP__ = true;
  }

  // 4e) Le lot approuvé est le lot exécuté. Le récapitulatif affiche un lot, mais
  //     CONFIRMER le recalculait : si le solde ou le cours avaient changé, un autre
  //     lot partait sans que l'utilisateur le voie. On mémorise le lot affiché, et
  //     tout écart au moment de CONFIRMER bloque l'envoi.
  const legacyPrepareRisk = window.tgPrepareRisk;
  if (typeof legacyPrepareRisk === 'function' && !window.__SMC_LOT_APPROVED__) {
    window.tgPrepareRisk = async function (st) {
      await legacyPrepareRisk.apply(this, arguments);
      if (typeof tgGetState !== 'function' || typeof tgSaveState !== 'function') return;
      const cur = tgGetState(st.id);
      if (cur && cur.preview && Number.isFinite(cur.preview.vol) && cur.riskRequest) {
        cur.riskRequest.expectedVol = cur.preview.vol;
        tgSaveState(st.id, cur);
      }
    };
    window.__SMC_LOT_APPROVED__ = true;
  }
  const legacyCalcVolume = window.calcVolume;
  if (typeof legacyCalcVolume === 'function' && !window.__SMC_LOT_CHECK__) {
    window.calcVolume = async function (sym, en, sl, tp, side, minRR, riskRequest) {
      const r = await legacyCalcVolume.apply(this, arguments);
      const expected = riskRequest && riskRequest.expectedVol;
      if (Number.isFinite(expected) && Math.abs(r.vol - expected) > 1e-9) {
        throw new Error('lot recalculé ' + r.vol + ' au lieu de ' + expected + ' affiché (solde ou prix modifiés) : ordre non envoyé, relance la demande');
      }
      return r;
    };
    window.__SMC_LOT_CHECK__ = true;
  }

  console.info('[SMC] correctifs chargés : checkSetup, risque unifié, garde-fou R/R');
})();
