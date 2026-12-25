/* smc-backup.js — Point 5/6 : sauvegarde anti-purge locale.
 *
 * Copie toutes les clés smc_* du localStorage vers IndexedDB (base
 * dédiée « smc-trader-backup », store « snapshot », un enregistrement
 * « last ») :
 *   - au chargement : si le localStorage a été purgé (clés absentes)
 *     et qu'une sauvegarde existe, les clés manquantes sont restaurées
 *     puis la page se recharge une fois pour repeindre l'interface ;
 *   - toutes les heures, et 60 s après chaque changement (via store()).
 *
 * N'écrase jamais l'existant (seules les clés absentes sont restaurées)
 * et fonctionne sans aucune connexion cloud. Exposé : window.SMC_BACKUP.
 */
(function () {
  'use strict';
  const W = window;

  const IDB_NAME = 'smc-trader-backup', STORE = 'snapshot';
  const EXCLUDE = new Set(['smc_set_sync_at']);
  const idb = (typeof indexedDB !== 'undefined') ? indexedDB : (W.indexedDB || null);

  let dbp = null;
  function open() {
    if (!idb) return Promise.reject(new Error('IndexedDB indisponible'));
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      try {
        const r = idb.open(IDB_NAME, 1);
        r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE); };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      } catch (e) { rej(e); }
    });
    return dbp;
  }

  async function withDb(fn) {
    try {
      const db = await open();
      return await fn(db);
    } catch (e) { return null; }
  }

  function snapshot() {
    const o = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.indexOf('smc_') === 0 && !EXCLUDE.has(k)) o[k] = localStorage.getItem(k);
      }
    } catch (e) { /* localStorage indisponible : snapshot vide */ }
    return o;
  }

  async function save() {
    const r = await withDb(async (db) => {
      const s = snapshot();
      const n = Object.keys(s).length;
      if (!n) return 0;
      await new Promise((res, rej) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(s, 'last');
        tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
      });
      W.SMC_BACKUP.lastSavedAt = new Date().toISOString();
      return n;
    });
    return r == null ? 0 : r;
  }

  async function restore() {
    const r = await withDb(async (db) => {
      const snap = await new Promise((res, rej) => {
        const tx = db.transaction(STORE, 'readonly');
        const rq = tx.objectStore(STORE).get('last');
        tx.oncomplete = () => res(rq.result || null); tx.onerror = () => rej(tx.error);
      });
      if (!snap || typeof snap !== 'object') return 0;
      let n = 0;
      try {
        for (const k of Object.keys(snap)) {
          if (localStorage.getItem(k) == null) { localStorage.setItem(k, String(snap[k])); n++; }
        }
      } catch (e) { return 0; }
      return n;
    });
    return r == null ? 0 : r;
  }

  let timer = null;
  function soon() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { save(); }, 60000);
  }

  W.SMC_BACKUP = { save, restore, snapshot, soon, lastSavedAt: null };

  /* Auto-démarrage : restauration si purgé (recharge une fois si besoin),
     puis sauvegarde initiale et horaire. */
  if (typeof setTimeout === 'function') {
    restore().then((n) => {
      if (n > 0) {
        try { setTimeout(() => { location.reload(); }, 800); } catch (e) { }
      } else { save(); }
    });
    if (typeof setInterval === 'function') setInterval(() => { save(); }, 3600 * 1000);
  }
})();
