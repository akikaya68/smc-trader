# AUDIT TECHNIQUE — MIGRATION SUPABASE (Phase 1)

**Date :** 21 décembre 2026 · **Référence :** CAHIER DES CHARGES TECHNIQUE v1.0
**Nature :** audit en lecture seule, aucune modification fonctionnelle.
**Honnêteté :** ce rapport corrige les suppositions du cahier des charges contre la
réalité du dépôt `akikaya68/smc-trader`. Rien n'a été inventé : chaque affirmation est
vérifiable par un `grep` sur les fichiers cités.

---

## 1. Corrections au cahier des charges (réalité du dépôt)

| Le cahier suppose… | Réalité vérifiée |
|---|---|
| Backend Flask | **Aucun Flask** : backend Python stdlib (`http.server` — `backend/server.py`), CLI (`backend/cli.py`), pas de framework web |
| Base SQLite à migrer | **Aucun fichier SQLite** : la persistance est 100 % `localStorage` côté navigateur |
| `mt5-link.js` existe | **N'existe pas** : la partie MT5 réelle = `mt5-node/` (EA `SMCBridge.mq5` + serveur MCP Node) + pont `backend/bridge.py` / `server.py` |
| Migration des endpoints Flask | 2 endpoints seulement : `GET /api/health`, `GET /api/candles` |
| Exécution MT5 à désactiver | **Déjà garantie** : pont lecture seule, `MT5_MCP_READ_ONLY=1`, outil MCP `mt5_query` à liste fermée (aucun ordre possible), EA n'envoie rien |

Conséquence : la migration de données réelle porte sur le **localStorage**, pas sur
SQLite. C'est plus simple — mais cela implique une étape d'export/import à concevoir
(le localStorage vit dans le navigateur du VPS, il n'est pas versionné dans git).

## 2. Cartographie des modules (tous vérifiés présents à la racine)

- **Moteurs d'analyse** : `index.html` (moteur SMC inline : BOS/MSS, order blocks,
  FVG, liquidité, entrées/SL/TP), `smc-mtf-engine.js` + `smc-mtf-bg.js` (multi-TF),
  `smc-cascade.js` (cascade + dédoublonnage + filtre IA), `smc-correlation.js`,
  `smc-levels.js`, `smc-fixes.js`.
- **Décision & risque** : `smc-decide.js`, `smc-riskguard.js` (kill-switch, high-water
  mark), `smc-costs.js`, `smc-symbols.js` (41 indices Welltrade + Deriv).
- **Backtest** : `smc-backtest-mtf.js`, `smc-walkforward.js` + `smc-wf-report.js`,
  `smc-dataset.js` (jeux de données), `smc-agnes-scorecard.js`.
- **Journal & suivi** : `smc-track.js` (suivi auto des signaux), `smc-journal-honest.js`
  (résultats honnêtes, pas de rattrapage flat), `smc-journal-report.js`.
- **IA** : `local-learner.js` (apprend des erreurs du journal, 100 % local),
  `agnes-*.js` (coach IA distante optionnelle).
- **UI** : `index.html` (onglets Analyse/Photos/Backtest/Journal/Stats/IA locale/Réglages),
  `smc-market-ui.js`, `smc-market.js` (sources deriv/welltrade), `sw.js` (PWA),
  `manifest.json`, `ROADMAP.html`.
- **Backend** : `cli.py`, `server.py` (pont HTTP lecture seule), `bridge.py`,
  `config.py`, `ctrader/` (en pause), `mt5/` (client MCP), `mt5-node/` (EA + MCP Node),
  `tests/` (91 Python + 128 Node).

## 3. Inventaire complet du localStorage (données à migrer)

### Données métier (priorité migration)

| Clé | Contenu | Table Supabase cible |
|---|---|---|
| `smc_trades` | Journal des signaux/trades (cœur du projet) | `trading_signals` + `trade_journal` |
| `smc_history` | Historique d'analyse | `analysis_history` |
| `smc_reports` / `smc_market_reports` | Rapports d'analyse/scanner | `analysis_results` |
| `smc_an_picks` | Sélections du scanner | `analysis_results` |
| `smc_local_findings` | Décisions de l'IA locale (retenir/écarter) | `learner_findings` (table à créer, absente du cahier) |
| `smc_quality` | Filtrage qualité des signaux | `strategy_configs` |
| `smc_corr` | Paramètres corrélation | `strategy_configs` |
| `smc_costs` | Coûts/spreads | `strategy_configs` |
| `smc_ds_*` / `smc_ds_index` | Jeux de données backtest | `backtest_campaigns` / Storage |

### Réglages utilisateur

| Clé | Table Supabase cible |
|---|---|
| `smc_risk`, `smc_calc_risk`, `smc_calc_cap`, `smc_paper_cap`, `smc_rg_*` | `risk_settings` |
| `smc_an_scan_mode/limit/every`, `smc_auto_track`, `smc_market_on/sel` | `user_settings` |
| `smc_src`, `smc_market_cfg`, `smc_wt_url`, `smc_deriv_api`, `smc_calc_source` | `market_sources` + `user_settings` |
| `smc_telegram`, `smc_td_key`, OneSignal | `user_settings` (secrets côté Edge Functions, jamais en JS public) |

### Transitoires (à NE PAS migrer)

`smc_jsent`, `smc_tg_*`, `smc_yes_*`/`smc_no_*`, `smc_dark`, `smc_hwm` — cache/états
de session, régénérés à l'usage.

## 4. Sources de données de marché (état réel)

1. **Deriv** — connecteur WebSocket direct (fonctionne, API publique officielle).
2. **Welltrade** — via pont MT5 local (`http://127.0.0.1:8787` → serveur MCP Node ←
   EA `SMCBridge.mq5`). 41 indices intégrés. **Bloqué actuellement par le disque plein
   du VPS** (indépendant de Supabase).
3. **cTrader** — en pause (décision utilisateur), application Spotware en attente.

Le cahier est right : aucune API publique Welltrade fiable n'existe pour les
synthétiques ; la source Welltrade restera le pont MT5, relayé plus tard vers
`market_candles` dans Supabase par une Edge Function ou l'agent Node.

## 5. Garde-fous « aucune exécution » — vérifiés conformes au cahier

- Pont HTTP : GET uniquement, 2 endpoints, CORS liste blanche, garde non-local.
- Serveur MCP Node : liste fermée d'opérations (`copy_rates_from_pos`,
  `symbols_get`, `symbol_info`), lecture de fichiers, aucun ordre, aucun `eval`.
- EA SMCBridge : n'écrit que des fichiers JSON de bougies.
- Aucun code du dépôt n'envoie d'ordre BUY/SELL vers MT5 ; le cTrader (en pause)
  est le seul canal d'ordre existant et restera désactivé sans validation explicite.

## 6. Plan de migration (adapté au réel, sans perte)

- **Phase 2 (Supabase)** : créer les 19 tables du cahier **+ 1 table manquante**
  (`learner_findings`) ; RLS sur toutes les tables privées ; `instruments` et
  `strategy_configs` en lecture partagée.
- **Phase 3 (données)** : écrire un **outil d'export localStorage → JSON** (bouton
  Réglages) puis un import vers Supabase — le localStorage n'étant pas accessible
  depuis le serveur. Sauvegarde obligatoire avant import (Règle 9).
- **Phase 4 (app)** : adapter les 14 usages `localStorage` de `index.html` via une
  couche de persistance unique (`smc-store.js` à créer : localStorage = cache,
  Supabase = source de vérité). Migration fichier par fichier, tests avant remplacement.
- **Phase 5 (marché)** : le pont MT5 restera la source ; une Edge Function relira les
  bougies et alimentera `market_candles` (fraîcheur horodatée, donnée périmée signalée).
- **Phase 6-7** : les moteurs ne changent pas (ils reçoivent déjà des bougies
  normalisées) ; validation non-régression = suites de tests actuelles (91 Python +
  128 Node) + backtests reproductibles sur dataset figé.

## 7. Ce que l'utilisateur doit créer côté Supabase (checklist)

1. Projet Supabase (région proche de l'utilisateur) → noter l'**URL du projet**.
2. Clé **anon** (publique, sûre avec RLS) → à me transmettre ; elle ira dans une
   constante de config de l'UI, jamais la clé `service_role` (qui ne quitte jamais
   Supabase/Edge Functions).
3. Auth : activer Email/Password (à minima) ; confirmer la politique de sessions.
4. Me confirmer si la base doit être mono-utilisateur (RLS simple) ou multi.

## 8. Critères de validation Phase 1

- [x] Tous les fichiers du projet examinés (section 2)
- [x] Dépendances identifiées (aucune npm côté client hors CDN ; backend stdlib)
- [x] Données « SQLite » recherchées → inexistantes ; localStorage cartographié (section 3)
- [x] API existantes identifiées (2 endpoints, section 1)
- [x] Moteurs d'analyse vérifiés (section 2)
- [x] Fonctions liées à l'exécution MT5 identifiées et déjà neutralisées (section 5)
- [x] Plan de migration sans perte établi (section 6)
