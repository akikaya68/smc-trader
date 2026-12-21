/* smc-store.js — Phase 3/4 : pont de données localStorage ⇄ Supabase.
 *
 * Principes (cahier des charges §13) :
 *   - localStorage = cache rapide ; Supabase = source de vérité pour le journal,
 *     l'historique d'analyse et les trouvailles de l'IA locale.
 *   - Aucun résultat inventé : l'import ne pousse que ce qui existe réellement
 *     et rapporte les compteurs exacts (poussés / attendus / erreurs).
 *   - Lecture seule côté trading : ce module ne touche à aucune exécution.
 *
 * Exposé : window.SMC_STORE
 */
(function () {
  'use strict';
  const W = window;

  const DECISION = { kept: 'retenir', dismissed: 'ecarter', new: 'surveille' };

  function dimensionOf(id) {
    const parts = String(id || '').split(':');
    return parts.length >= 2 ? parts[1] : 'general';
  }

  /* Collecte une sauvegarde JSON de toutes les clés smc_* du localStorage. */
  function collectBackup(load) {
    const data = {};
    for (let i = 0; i < W.localStorage.length; i++) {
      const k = W.localStorage.key(i);
      if (k && k.indexOf('smc_') === 0) data[k] = load(k);
    }
    return { version: 1, exported_at: new Date().toISOString(), data };
  }

  /* Journal → table `trades` (module cloud existant de l'app). */
  function tradesRows(trades, userId) {
    return (trades || []).map((t) => ({
      user_id: userId, id: String(t.id), data: t,
      updated_at: new Date().toISOString(),
    }));
  }

  /* Historique d'analyse → table `analysis_history`. */
  function historyRows(history, userId) {
    return (history || []).map((a) => ({
      user_id: userId,
      instrument: String(a.sym || 'inconnu'),
      timeframe: a.tf || null,
      summary: a,
      created_at: a.ts ? new Date(a.ts).toISOString() : new Date().toISOString(),
    }));
  }

  /* Trouvailles IA locale → table `learner_findings`. */
  function findingsRows(findings, userId) {
    return (findings || []).map((f) => ({
      user_id: userId,
      dimension: dimensionOf(f.id),
      finding: f,
      decision: DECISION[f.status] || 'surveille',
      stats: { severity: f.severity || null, title: f.title || null },
      updated_at: f.ts ? new Date(f.ts).toISOString() : new Date().toISOString(),
    }));
  }

  /* Import complet avec vérification d'intégrité.
   * opts : { sb, userId, getTrades, getHistory, getFindings }
   * Retour : { trades, history, findings, errors[] } — compteurs réels. */
  async function importAll(opts) {
    const { sb, userId, getTrades, getHistory, getFindings } = opts;
    const out = { trades: 0, history: 0, findings: 0, errors: [] };

    const trades = tradesRows(getTrades(), userId);
    if (trades.length) {
      const { error } = await sb.from('trades').upsert(trades, { onConflict: 'user_id,id' });
      if (error) out.errors.push('trades : ' + error.message);
      else out.trades = trades.length;
    }

    const history = historyRows(getHistory(), userId);
    if (history.length) {
      const { error } = await sb.from('analysis_history').insert(history);
      if (error) out.errors.push('analysis_history : ' + error.message);
      else out.history = history.length;
    }

    const findings = findingsRows(getFindings(), userId);
    if (findings.length) {
      const { error } = await sb.from('learner_findings').insert(findings);
      if (error) out.errors.push('learner_findings : ' + error.message);
      else out.findings = findings.length;
    }

    return out;
  }

  /* Realtime : le journal se synchronise en direct sur tous les appareils. */
  function subscribeTrades(sb, onChange) {
    const ch = sb.channel('smc-trades-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'trades' },
          () => { try { onChange(); } catch (e) { /* jamais bloquer le canal */ } })
      .subscribe();
    return () => { try { sb.removeChannel(ch); } catch (e) { /* noop */ } };
  }

  W.SMC_STORE = { collectBackup, tradesRows, historyRows, findingsRows, importAll,
                  subscribeTrades, dimensionOf, DECISION };
})();
