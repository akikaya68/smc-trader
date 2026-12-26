# SMC TRADER PRO — AUDIT ARCHITECTURAL v2.0 — PHASE 1 (lecture seule)

**Date** : 26/12/2026 · **Périmètre** : dépôt `akikaya68/smc-trader` main @ `981ccbd` (PR #119 fusionnée) + backend Python + documentation Engineering.
**Cadre** : cahier des charges v2.0 (Engineering/docs/SMC_TRADER_PRO_CDC_v2.0.md, décision D-008) — préparation de l'architecture multi-intelligence FIE / MSIE / SMC → Confluence → Final Decision Engine.
**Méthode** : lecture seule, aucun code modifié. Chaque constat est sourcé (fichier, taille, ligne quand pertinent). Les points incertains sont marqués **[À VÉRIFIER]**.

---

## 1. Ce qui existe réellement

| Composant | Fichier(s) | Taille | État vérifié |
|---|---|---|---|
| Moteur de décision unique | `smc-decide.js` | 112 l. | Actif — analyse/scan/backtest partagent `decide()` : niveaux → cohérence OB premium/discount → sens → confiance → R/R → qualité → plancher broker |
| Moteur SMC | `smc-*.js` + logique analyse (`analyzeTF`, `synthesize`, `levels`, `qualityCheck`) | — | Actif — structure, OB, FVG, liquidité, premium/discount, MTF (4 combinaisons TF) |
| Risk Management Engine | `smc-riskguard.js` (261 l.) + `backend/engine/risk.py` + `smc-sizing.js` | 261 l. | Actif, indépendant et **bloquant** — `audit()` sans effet de bord, halt persisté (`smc_rg_halted`), raisons nommées (drawdown_halt/drawdown_total/daily_loss/max_trades/correlated), limites cumulatives du jour ; depuis PR #118, `riskPreCheck()` s'exécute **avant** tout appel Agnes (M4) |
| Corrélation | `smc-correlation.js` | 505 l. | Actif — gate : un signal contredit par la corrélation est bloqué |
| Calendrier économique | `smc-news.js` + `backend/news.py` (cache 30 min, fetch injectable) + endpoint `/api/news` | — | Actif — alerte High < 2 h, devises auto, sources pont→cache→direct |
| Corrélation → IA | `agnes-engine.js` (`verdictAllows`, `gateSend`, `riskPreCheck`, `blockSignal`) | — | Actif — 3 chemins d'envoi tous gated (journal, cascade, tg-an) |
| Cascade | `smc-cascade.js` | 410 l. | Actif — scan automatique, alertes Telegram par style |
| Sizing | `smc-sizing.js` | — | Actif — source unique du calcul de lot (D-004/D-005), plafond opt-in, refus « SL trop loin » |
| Backend pont | `backend/server.py` (GET `/api/health`, `/api/candles`, `/api/news`), `bridge.py`, `cli.py`, `config.py`, `engine/{orders,risk}.py`, `mt5/mcp_client.py`, `ctrader/` | — | Actif — CORS allowlist, GET uniquement |
| IA locale | `agnes-*.js` (engine, client, prompts, coach, workbench, performance) + `local-learner.js` + `smc-agnes-scorecard.js` | — | Actif — audit pré-envoi, apprentissage local (localStorage), plafond quotidien |
| Journal & validation | journal de trading, `smc-journal-report`, `smc-walkforward`, `smc-timemachine`, scorecard | — | Actif — traçabilité et backtests réels existants |
| Tests | 366 JS (`node --test`) + 105 backend (`unittest`) | — | Verts au 26/12 ; CI GitHub Actions verte (PR #118/#119) |
| Indicateurs techniques | `smc-strength.js` (RSI Wilder, Stoch, ADX, ATR%), `smc-pivots.js` | — | Actifs — **techniques**, pas du sentiment (voir §3) |

## 2. Ce qui fonctionne réellement

- La **boucle complète analyse → décision technique → risque → notification → journal** est opérationnelle et testée.
- Le **Final Decision Engine « v1 » existe de facto** : `SMC_DECIDE.decide()` (technique) + gate corrélation + RiskGuard bloquant + verdict Agnes. C'est un moteur mono-intelligence avec garde-fous, pas un moteur multi-intelligence.
- La **validation humaine** est déjà la règle : aucune exécution automatique (les ordres partent en manuel via MT5/téléphone) — conforme à la directive 11 du CDC v2.0.
- La **priorité du risque** est déjà structurelle : RiskGuard indépendant, consulté avant l'IA et la notification, impossible à contourner par les scores (directive 10 déjà satisfaite).
- La **sécurité des clés** est conforme : aucune clé dans le code ; relais backend avec CORS allowlist pour les API externes (directive 6 déjà satisfaite).

## 3. Ce qui est partiellement implémenté (par rapport au CDC v2.0)

| Bloc CDC v2.0 | État réel | Écart |
|---|---|---|
| SMC Analysis Engine (Moteur 3) | **Complet** | Aucun — à conserver tel quel (directive 3) |
| Risk Management Engine | **Complet** | Aucun — à conserver tel quel (directive 10) |
| FIE — pilier « calendrier » | Partiel via `smc-news.js`/`news.py` | Calendrier ≠ moteur : pas de valeurs publiées vs prévisions, pas de surprise économique, pas d'interprétation contextuelle |
| FIE — 6 autres piliers | **Absent** | Politique monétaire, macro, force des devises *fondamentale*, matières premières, géopolitique, obligataire : rien |
| MSIE — 6 piliers | **Absent** | Ni VIX, ni COT, ni AAII, ni OI/volume senti. ⚠️ `smc-strength.js` (RSI/Stoch/ADX) est du momentum **technique** : ne pas le présenter comme du sentiment (directive 7) |
| Confluence multi-intelligence | **Absent** | La matrice FIE×MSIE×SMC n'existe pas ; la corrélation actuelle est un gate inter-instruments, pas une confluence inter-moteurs |
| Statuts de décision (§20) | **Absent** | `SMC_DECIDE` renvoie `{ok, reason}` ; pas de `APPROVED_FOR_REVIEW / WAIT_CONFIRMATION / HOLD / BLOCKED / REJECTED / INSUFFICIENT_DATA` |
| Data Quality Engine | Partiel | Fraîcheur gérée pour les news (TTL 30 min) ; pas de statut `INSUFFICIENT_DATA` unifié ni de contrôle de provenance transversal |
| Data Ingestion Engine | Partiel | `news.py` est un bon patron (cache TTL, fetch injectable, normalisation) mais mono-source |
| Dashboards v2 (§23) | Partiel | Cartes existantes (news, strength, pivots, force) ; vues FIE/MSIE/Confluence/Decision Center absentes |

## 4. Ce qui manque

1. Les deux moteurs FIE et MSIE dans leur intégralité (14 piliers au total).
2. Le Multi-Intelligence Confluence Engine avec détection des dépendances entre sources (anti double comptage).
3. Le Final Decision Engine v2 (statuts, justifications, conditions de validation/invalidation, confiance décisionnelle).
4. Les sources de données externes : FRED, BLS, ECB, EIA, BEA, World Bank, CFTC, CBOE, AAII, GDELT — chacune à évaluer (quotas, clés, historique) en Phase 2.
5. Le Data Quality Engine transversal.
6. Les vues de tableau de bord 1, 2, 4 et 5.
7. La validation historique anti look-ahead pour les nouveaux moteurs.

## 5. Possibilités de réutilisation (constatées, pas encore décidées)

| CDC v2.0 | Réutilisable tel quel | Rôle proposé |
|---|---|---|
| Moteur 3 SMC | `analyzeTF/synthesize/levels/qualityCheck` + `smc-decide.js` | Inchangé — sortie indépendante vers la confluence |
| Risk Management Engine | `smc-riskguard.js`, `smc-sizing.js`, `engine/risk.py` | Inchangé — priorité absolue |
| Corrélation | `smc-correlation.js` | Entrée directe du Final Decision Engine (déjà branchée) |
| Data Ingestion | `backend/news.py` + `server.py` | **Patron d'ingestion** : un module backend par famille de sources, relais unique CORS-allowlist, clés côté serveur (directive 6) |
| Final Decision Engine v1 | `SMC_DECIDE.decide()` | Couche technique du moteur v2 — wrapper ajoutant les statuts §20 **sans toucher aux règles** (directive 3) |
| Journalisation (§24) | journal, scorecard, walk-forward, timemachine | Piste d'audit des décisions v2 déjà en place |
| Agnes | `agnes-engine.js` (quota protégé par `riskPreCheck`, M4) | Couche d'explication/synthèse locale — **jamais** décisionnaire |

## 6. Dépendances et points d'intégration

- `index.html` (monolithe ~8 000 l., dette M5.2) : point d'entrée unique des modules IIFE `smc-*.js` / `agnes-*.js`, scripts en fin de body — les nouveaux moteurs suivront la même convention + bump SW.
- `backend/server.py` : `make_handler(bridge, origins, news=None)` — l'ajout de familles de sources passera par ce même patron (paramètre injectable, testé).
- Pont Welltrade VPS : `/api/candles` alimente tout le technique ; MT5 reste manuel (téléphone).
- **`api_bot.py` mentionné dans le CDC v2.0 : n'existe PAS dans le dépôt** (recherche `find` : aucun fichier). L'envoi Telegram est côté frontend (`smc_jsent` / handlers inline). S'il existe sur le VPS hors dépôt, il est hors traçabilité git — **[À VÉRIFIER]** côté utilisateur ; sinon retirer la référence du CDC en Phase 2.
- Supabase : cloud optionnel (upsert unique D-004), l'app reste 100 % fonctionnelle hors ligne — les moteurs v2 devront respecter ce principe « local d'abord ».

## 7. Risques de régression identifiés

1. **Règles validées** : tout branchement dans `SMC_DECIDE` doit se faire par wrapper externe (statuts v2), jamais en modifiant `decide()` (directive 3).
2. **Quota Agnes** : déjà protégé (M4) ; la confluence v2 doit être calculée **avant** tout appel IA.
3. **Quotas des nouvelles API** : FRED/CFTC/AAII ont des limites — prévoir cache + dégradation `INSUFFICIENT_DATA` (§18), jamais de valeur fictive (directive 4).
4. **Tests** : base actuelle 366 JS + 105 backend, CI verte — chaque nouveau module arrive avec ses tests (convention établie).
5. **SW** : bump APP_SW_CACHE/CACHE_NAME à chaque modif UI (v24 actuel).
6. **Volumes** : ne pas confondre volume réel/tick/estimé selon la source Deriv/Welltrade (§9.4) — à qualifier par instrument en Phase 2.

## 8. Architecture cible proposée (cartographie, aucune décision technique prise)

```
FIE (fondamental) ──┐
                    ├─→ Multi-Intelligence Confluence ─→ Final Decision Engine v2
MSIE (sentiment) ───┤        (smc-confluence.js)          (statuts §20, wrapper
                    │                                      autour de SMC_DECIDE)
SMC (existant) ─────┘                                              │
Corrélation (existant) ────────────────────────────────────────────┤
                                                                   ▼
                                          RiskGuard (existant, PRIORITAIRE, bloquant)
                                                                   │
                                                          Validation humaine
                                                                   │
                                                     Signal → confirmation → MT5 manuel
```

- Backend : nouveaux modules d'ingestion (`news.py` comme patron), endpoint par famille, clés côté serveur.
- Frontend : un module IIFE par moteur + une vue par onglet CDC (§23), tests dédiés chacun.
- Agnes : explication/synthèse en aval, jamais en amont de la décision.

## 9. Plan d'intégration (reprend les phases du CDC)

1. **Phase 2 — Conception** : choisir les sources (évaluation quotas/clés/historique §16), modéliser les objets (Bias, SentimentScore, ConfluenceResult, DecisionRecord), contrats des endpoints backend, matrice de compatibilité avec les modules existants.
2. **Phase 3 — Validation** : présentation des choix et risques → décision utilisateur.
3. **Phase 4** : Data Ingestion → Data Quality → FIE → MSIE → Fundamental Bias → Market Confidence (un module + tests à la fois, une PR chacun).
4. **Phase 5** : `smc-confluence.js` + wrapper statuts sur `SMC_DECIDE`, branchement corrélation + RiskGuard.
5. **Phase 6** : tests d'intégration + non-régression (suite complète + CI).
6. **Phase 7** : mode observation (les moteurs affichent leurs résultats **sans** modifier les signaux), comparaison sur plusieurs semaines, puis activation validée par l'utilisateur.

## 10. Critères de clôture de la Phase 1

- [x] Inventaire des modules vérifié par lecture directe (§1).
- [x] État réel vs CDC v2.0 établi (§3-4), sans invention.
- [x] Points de réutilisation identifiés avec sources (§5).
- [x] Risques de régression listés (§7).
- [x] Référence `api_bot.py` signalée comme inexistante dans le dépôt **[À VÉRIFIER]** (§6).
- [ ] **Validation de ce rapport par l'utilisateur** → ouvre la Phase 2 (conception, toujours sans modification de code).

---

*Audit réalisé en lecture seule le 26/12/2026 sur main @ 981ccbd. Aucune affirmation non vérifiable — les points incertains sont marqués [À VÉRIFIER]. Aucun fichier applicatif modifié.*
