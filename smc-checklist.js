/* ═══════════════════════════════════════════════════════════════════════════
   SMC Trader Pro · CHECK-LIST PRÉ-TRADE
   ---------------------------------------------------------------------------
   Portage de fxtt-mt5-strategy-checklist (ForexTradingTools, MIT) : avant
   d'enregistrer une position dans le journal, les règles du plan doivent
   être cochées UNE PAR UNE. La discipline est un composant du système, pas
   une intention.

   FONCTIONNEMENT :
     - 6 règles par défaut (éditables dans la carte, stockées en local) ;
     - « Enregistrer » est REFUSÉ tant qu'une règle active n'est pas cochée
       (le message dit laquelle manque) ;
     - après un enregistrement réussi, tout est décoché pour le prochain
       trade — on ne paie pas la discipline en gros ;
     - interrupteur : la check-list peut être désactivée (déconseillé), le
       refus disparaît alors — c'est explicite et visible.
   Aucune donnée envoyée : tout reste dans ton navigateur.
   API : window.SMC_CHECKLIST { gate, reset, rules, state }
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const W = typeof window !== 'undefined' ? window : globalThis;
  if (W.SMC_CHECKLIST) return;

  const LS_RULES = 'smc_checklist_rules';
  const LS_ON = 'smc_checklist_on';
  const DEFAULTS = [
    'Mon plan est écrit AVANT l\'entrée : sens, entrée, SL, TP.',
    'Le SL est placé (pas « mental ») et la perte max est calculée.',
    'Le R/R atteint mon minimum — je ne rattrape pas le prix.',
    'Aucune annonce à fort impact sur l\'instrument dans l\'heure (onglet 📅).',
    'Je respecte ma limite du jour — pas de trade de revanche.',
    'J\'accepte que ce trade puisse perdre : la taille est correcte.',
  ];

  function rules() {
    try {
      const v = JSON.parse(localStorage.getItem(LS_RULES));
      if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string' && x.trim())) return v;
    } catch (e) { }
    return DEFAULTS.slice();
  }
  function saveRules(list) {
    const clean = (list || []).map((s) => String(s).trim()).filter(Boolean);
    if (!clean.length) return false;
    localStorage.setItem(LS_RULES, JSON.stringify(clean));
    return true;
  }
  function enabled() {
    try { return localStorage.getItem(LS_ON) !== '0'; } catch (e) { return true; }
  }
  function setEnabled(on) {
    try { localStorage.setItem(LS_ON, on ? '1' : '0'); } catch (e) { }
  }

  let checked = new Set();

  /* Verdict : {ok, remaining, missing:[...]} — appelé par « Enregistrer ». */
  function gate() {
    if (!enabled()) return { ok: true, remaining: 0, missing: [], off: true };
    const r = rules();
    const missing = [];
    r.forEach((txt, i) => { if (!checked.has(i)) missing.push(txt); });
    return { ok: missing.length === 0, remaining: missing.length, missing, off: false };
  }
  function reset() { checked = new Set(); }

  /* ── UI : injection dans le formulaire « Nouvelle position » ───────────── */
  function injectCard() {
    if (typeof document === 'undefined') return false;
    const form = document.getElementById('form');
    if (!form || document.getElementById('cl-card')) return false;
    const sizeHint = document.getElementById('f-size');
    const card = document.createElement('div');
    card.id = 'cl-card';
    card.style.marginTop = '10px';
    card.innerHTML = `
      <label style="display:inline-flex;gap:6px;align-items:center"><input type="checkbox" id="cl-on" ${enabled() ? 'checked' : ''}> <b>Check-list pré-trade obligatoire</b></label>
      <div id="cl-list" style="margin:6px 0"></div>
      <details class="hint-fold"><summary>✏️ Modifier mes règles ▸</summary>
        <textarea id="cl-edit" style="width:100%;min-height:110px" placeholder="une règle par ligne"></textarea>
        <button class="btn" id="cl-save">Enregistrer les règles</button>
      </details>`;
    if (sizeHint && sizeHint.parentNode) sizeHint.parentNode.insertBefore(card, sizeHint);
    else form.appendChild(card);
    const $ = (id) => document.getElementById(id);
    function paint() {
      const list = $('cl-list');
      if (!list) return;
      list.innerHTML = '';
      rules().forEach((t, i) => {
        const lab = document.createElement('label');
        lab.style.cssText = 'display:flex;gap:6px;align-items:flex-start;margin:3px 0';
        const cb = document.createElement('input');
        cb.type = 'checkbox'; cb.className = 'cl-chk'; cb.dataset.i = String(i);
        cb.addEventListener('click', () => {
          if (cb.checked) checked.add(i); else checked.delete(i);
        });
        const span = document.createElement('span');
        span.style.fontSize = '13px';
        span.textContent = t;
        lab.appendChild(cb); lab.appendChild(span);
        list.appendChild(lab);
      });
      if (!$('cl-edit').value) $('cl-edit').value = rules().join('\n');
    }
    paint();
    $('cl-on').addEventListener('click', () => setEnabled($('cl-on').checked));
    $('cl-save').addEventListener('click', () => {
      if (saveRules($('cl-edit').value.split('\n'))) { reset(); paint(); if (W.toast) W.toast('Règles de check-list enregistrées ✓'); }
      else if (W.toast) W.toast('Au moins une règle non vide est requise', 'err', 4000);
    });
    return true;
  }

  function boot() {
    if (typeof document === 'undefined') return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCard);
    else injectCard();
  }
  boot();

  W.SMC_CHECKLIST = { gate, reset, rules, saveRules, enabled, setEnabled, DEFAULTS, state: () => ({ on: enabled(), checked: checked.size }) };
  console.info('[SMC] check-list pré-trade : les règles du plan doivent être cochées avant d\'enregistrer');
})();
