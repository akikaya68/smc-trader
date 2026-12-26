# SMC TRADER PRO — AUDIT COMPLET v2 — 26 décembre 2026

**Périmètre** : dépôt `akikaya68/smc-trader` main @ 3cf21f9 (PR #126 fusionnée), soit le cycle CDC v2.0 complet (PRs #120 → #126) + backend Python. Audit demandé après la livraison des 4 lots v2.0 (FIE, MSIE, Confluence, Final Decision Engine).

**Méthode** : vérifications réellement exécutées ce jour (syntaxe, tests, cohérence docs ↔ code, câblage backend, site en ligne). Chaque constat est sourcé. Mentions : [CONFIRMÉ] vérifié par exécution/grep/curl ; [DÉCISION] demande l'arbitrage de l'utilisateur.

---

## 1. Résultats des contrôles automatiques (tous exécutés ce jour)

| Contrôle | Résultat |
|---|---|
| Syntaxe JS (`node --check`, 47 modules) | **0 erreur** |
| Syntaxe Python (`py_compile` backend) | **OK** |
| Tests JS (`node --test`) | **392/392 verts** |
| Tests backend (`python3 -m unittest discover tests`) | **129 OK** |
| Cache service worker | `APP_SW_CACHE='v28'` (index.html:2046) = `CACHE_NAME 'smc-trader-v28'` (sw.js:7) — **cohérents** |
| Modules chargés dans index.html | Tous les smc-*.js / agnes-*.js / local-learner.js référencés — **0 module mort nouveau** |
| Endpoints backend ↔ frontend | `/api/health`, `/api/candles`, `/api/news`, `/api/fundamental`, `/api/sentiment` — **alignés des deux côtés** |
| Doublons d'`id` dans index.html | **0** |
| Doublons de fonctions dans le script inline | **0** |
| TODO/FIXME/XXX en suspens | **0** |
| Clé FRED littérale dans le dépôt | **0 occurrence** (jamais commitée) |
| Référence `api_bot.py` dans le CDC Engineering v2.0 | **aucune** (retirée lors de la rédaction, cf. D-009) |
| Câblage CLI backend (`backend/cli.py:137`) | `make_server(bridge, host, port, origins)` → defaults `make_handler(..., fundamental=None, sentiment=None)` utilisés : **les 2 nouveaux endpoints sont servis par le pont standard, aucun paramètre à ajouter** |
| Modules v2.0 ↔ Agnes (quota IA) | `smc-decide-v2.js`, `smc-confluence.js`, `smc-fundamental.js`, `smc-sentiment.js` : **0 appel Agnes** |
| Site en ligne (GitHub Pages) | `APP_SW_CACHE='v28'` servi ; `smc-decide-v2.js` HTTP 200 ; `smc-confluence.js` HTTP 200 — **v2.0 déployée et joignable** |

## 2. Contradictions, conflits, bugs : recherchés

| Domaine | Vérification | Verdict |
|---|---|---|
| Docs ↔ code | CDC v2.0 (Engineering) vs dépôt : 3 moteurs, matrice §14, statuts §20, 5 endpoints | **Aucune contradiction** |
| Statuts décisionnels | CDC §20 (6 statuts) vs `SMC_DECIDE2.statusOf` (6 statuts identiques, RiskGuard prioritaire) | **Alignés** |
| Matrice de confluence | CDC §14 (6 lignes) vs `SMC_CONFLUENCE.matrixLabel` (6 labels + INVALIDATE) | **Alignée** |
| Anti double comptage | CDC §14 (VIX partagé FIE × MSIE) vs règle de déclassement APPROVED → WAIT_CONFIRMATION (smc-decide-v2.js) | **Implémenté** |
| Sources de données | FRED (clé), ECB (sans clé), CFTC COT (sans clé) — librement accessibles, quotas respectés (cache TTL) | **Conforme** |
| Validation humaine | CDC §20 (APPROVED_FOR_REVIEW ≠ exécution) vs hook 👍/👎 `setHuman` | **Préservée** |
| RiskGuard | CDC Partie IX (priorité absolue) vs statut BLOCKED si `audit().ok === false` | **Préservé** |

**Conclusion : contradiction NON trouvée, conflit NON trouvé, bug NON trouvé dans le périmètre audité.**

## 3. Findings (points de vigilance, non-bugs)

### F1 — Tâches personnelles inchangées [CONFIRMÉ] · priorité HAUTE · côté utilisateur
- Token Supabase `sbp_...` toujours à révoquer (https://supabase.com/dashboard/account/tokens) — rappelé à chaque audit, aucune action côté dépôt possible.
- Tailles de contrat Welltrade : D-002 toujours ouverte côté VPS.

### F2 — `FRED_API_KEY` à installer sur le VPS [CONFIRMÉ] · priorité HAUTE · côté utilisateur
Sans la clé en variable d'environnement sur le pont Windows, `/api/fundamental` fonctionne en mode dégradé (ECB OK, FRED absent → biais métier marqué INSUFFICIENT_DATA). Clé validée en direct le 26/12, jamais commitée. Installation : variable `FRED_API_KEY` sur le VPS + redémarrage du pont.

### F3 — Biais fondamental limité aux métaux [CONFIRMÉ] · MOYENNE · évolution prévue
`backend/fundamental.py` ne calcule un biais 3-facteurs que pour XAUUSD/XAGUSD/EURUSD ; les autres instruments remontent INSUFFICIENT_DATA. Le mapping COT par instrument (9 instruments dans COT_MAP) est déjà en place côté sentiment — l'extension FIE instrument-par-instrument est le lot futur naturel.

### F4 — FIE/MSIE dépendent de la joignabilité du pont VPS [CONFIRMÉ] · INFO
Les cartes fondamentales et sentiment interrogent le pont ; en cas d'indisponibilité, messages d'erreur honnêtes affichés (pas de données fictives — conforme CDC §18). Le site PWA reste utilisable, seule la partie multi-intelligence est en attente.

### F5 — Phase 7 : mode observation en cours [CONFIRMÉ] · rappel
Le Final Decision Engine tourne en observation (statuts, journal `smc_decisions_v2`, validation humaine) sans aucune exécution automatique. Activation opérationnelle : décision utilisateur après ≥ 2 semaines d'observation, comme convenu.

### F6 — Monolithe index.html [CONFIRMÉ] · basse
~8 000 lignes avec 47 modules externes. Risque de maintenance identique aux audits précédents (D-004). Pas de régression ; chantier de découpage possible plus tard, sans urgence.

## 4. Récapitulatif

| Question | Réponse |
|---|---|
| Contradictions docs ↔ code | **Non trouvées** |
| Conflits entre modules (ids, fonctions, endpoints) | **Aucun** |
| Bugs (tests, syntaxe, câblage) | **Aucun** (392 JS + 129 Python verts) |
| Déploiement | v28 en ligne, modules v2.0 servus (HTTP 200) |
| Sécurité | Clé FRED absente du dépôt ; secrets non exposés |
| Actions requises | F1 (Supabase/Welltrade), F2 (clé FRED sur VPS), puis observation Phase 7 |

**Verdict : cycle v2.0 sain. Aucun défaut bloquant. Prochaine étape = observation Phase 7 puis décision d'activation.**

— Audit exécuté le 26/12, dépôt main @ 3cf21f9.
