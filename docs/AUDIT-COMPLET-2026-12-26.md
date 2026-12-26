# SMC TRADER PRO — AUDIT COMPLET — 26 décembre 2026

**Périmètre** : dépôt `akikaya68/smc-trader` main @ 3f7e38e (PR #116 fusionnée) + backend Python. Audit demandé après le cycle Model Engineering complet (Phases 4-7) et les PRs #114-#116.

**Méthode** : vérifications réellement exécutées (syntaxe, chargement des modules, cohérence des endpoints, précache du service worker, doublons, tests). Chaque constat est sourcé. Les mentions : [CONFIRMÉ] vérifié par exécution/grep, [OBSERVATION] comportement par design à confirmer, [DÉCISION] demande l'arbitrage de l'utilisateur.

---

## 1. Résultats des contrôles automatiques (tous exécutés ce jour)

| Contrôle | Résultat |
|---|---|
| Syntaxe JS (`node --check` sur les 44 modules) | **0 erreur** |
| Syntaxe Python (`py_compile` backend) | **OK** |
| Tests JS | **368/368 verts** |
| Tests backend | **105 OK** |
| Cache service worker | `APP_SW_CACHE='v23'` (index.html:2046) = `CACHE_NAME 'smc-trader-v23'` (sw.js:7) — **cohérents** |
| Précache SW | 5 fichiers déclarés, **5 présents** (aucune installation cassée) |
| Modules chargés dans index.html | **42/44** — exceptions : voir finding M1 |
| Doublons de fonctions dans le script inline | **0** |
| Doublons d'`id` dans index.html | **0** |
| TODO/FIXME/XXX en suspens | **0** |
| Endpoints backend ↔ frontend | `/api/health`, `/api/candles`, `/api/news` : **alignés des deux côtés** |
| CORS backend | allowlist par origine (`server.py:14-24`), GET/OPTIONS uniquement |
| manifest.json | valide, icônes 192/512 présentes |

## 2. Findings

### M1 — Deux modules morts dans le dépôt [CONFIRMÉ] · priorité MOYENNE · [DÉCISION]

`smc-market.js` (433 lignes, « Marketplace Scanner v2 ») et `smc-market-ui.js` (232 lignes) ne sont **chargés nulle part** : absent d'`index.html` (44 balises script vérifiées) et du précache du service worker. Conséquences :

- ~665 lignes de code mort transportées à chaque clone, jamais exécutées ;
- `tests/market-cascade.test.js` teste **du code mort** : une couverture verte qui ne protège aucune fonctionnalité réelle — contradiction avec l'esprit « rien n'est inventé ».

**Options** : (a) supprimer les 2 modules + le test (retrouvables dans l'historique git) ; (b) réintégrer le scanner au marché (nouveau chantier). Recommandation : (a), le scan actif vit désormais dans la cascade + le scan par lots.

### M2 — 13 exports sans référence hors de leur module [CONFIRMÉ] · INFO, pas une anomalie

`AGNES_COACH/VISION/WORKBENCH`, `SMC_AUTODL/JOURNAL_REPORT/LEVELS/MTF_BG/NEWS/PHOTO/PIVOTS/STRENGTH/TM/WF_REPORT` : zéro référence dans les autres fichiers. Vérifié : ce sont des **modules auto-bootables** (chaque `boot()` est appelé au chargement, carte UI auto-injectée) et l'export sert de poignée de contrôle (console + tests — tous les 13 sont testés). Les 13 sont bien chargés dans `index.html`. Aucune action ; documenté pour éviter un faux positif lors de prochains audits.

### M3 — Double notification Telegram possible pour un même setup [CONFIRMÉ par le code] · [OBSERVATION/DÉCISION]

Une analyse d'instrument déclenche **deux chemins d'envoi indépendants** :
1. le flux analyse → `sigToJournal(...,'analyse')` (index.html:1189) → message « SIGNAL » ;
2. le cascade automatique accroché au rendu (`wrapRenderReport`, smc-cascade.js:390-397) → `run()` → `sendIfValidated()` → un message « CASCADE » **par style** retenu.

Le même setup peut donc produire 2+ messages Telegram (un général + un par style). C'est conforme au cahier des charges cascade (alertes par style), mais si c'est bruyant, la déduplication croisée (clé `sym|signal` partagée avec `smc_jsent`) est une petite évolution. [DÉCISION : garder / dédupliquer]

### M4 — Un signal refusable par le RiskGuard consomme d'abord un appel Agnes [CONFIRMÉ] · MINEUR

Ordre d'exécution sur chaque envoi : corrélation → **audit Agnes (jusqu'à 45 s)** → `tgSendSignal` → **RiskGuard** (halt/limites, smc-riskguard.js:178). Un signal que le RiskGuard aurait refusé d'emblée peut donc dépenser un appel du plafond quotidien (40/jour). Le cache Agnes (15 min, même payload) amortit les répétitions. Optimisation possible : exécuter l'audit RiskGuard **avant** l'appel Agnes. Pas de bug, pure économie de quota. [DÉCISION optionnelle]

### M5 — Dettes confirmées, inchangées depuis l'audit du 21/12 [CONFIRMÉ]

1. **Token Supabase `sbp_...` toujours à révoquer** (https://supabase.com/dashboard/account/tokens) — rappel P0 utilisateur, non traité à ce jour.
2. `index.html` monolithique (~8 000 lignes) — l'extraction progressive existe (`smc-levels.js` exporte le moteur inline pour les tests), reste à poursuivre.
3. Pas de CI GitHub Actions — les 473 tests ne tournent qu'en local.
4. Pont Welltrade VPS : état dépendant de l'exploitation (hors code).
5. Tailles de contrat des synthétiques Welltrade non renseignées (D-002) — P&L approximatif sur ces instruments tant que l'action utilisateur n'est pas faite.

## 3. Contradictions recherchées et NON trouvées [CONFIRMÉ]

- **SW** : index v23 = sw v23 ; l'ancien audit mentionnait v6 — à jour.
- **Docs ↔ code** : README (2 dépôts), `DECISIONS.md` (6 décisions), les 5 livrables Phase 4-7 et l'addendum V-1 reflètent l'état réel du code (vérifications par échantillonnage : gateSend branché sur tg-an ✓, sizing unique ✓, 368 tests ✓).
- **Deux moteurs de sizing / deux chemins cloud** : résorbés (D-004/D-005, PR #115) — plus qu'un seul contrat d'upsert et un seul moteur de lot.
- **Couverture Agnes** : cascade, journal et analyse manuelle passent tous par le même gate (A-1 fermé).
- **Sécurité** : aucune clé dans le code ; clés uniquement en `localStorage` (risque documenté) ; CORS fermé par allowlist ; endpoints backend en lecture seule (GET).
- **Chargement** : chaque module consommé est chargé avant son usage (les gardes `typeof` protègent les usages optionnels).

## 4. Récapitulatif des actions

| # | Action | Qui | Priorité |
|---|---|---|---|
| M1 | Supprimer (ou réintégrer) smc-market + smc-market-ui + leur test | Moi, sur ton accord | Moyenne |
| M3 | Garder ou dédupliquer les messages Telegram général/cascade | Toi (décision), moi (code) | Faible |
| M4 | Passer le RiskGuard avant l'audit Agnes (économie de quota) | Moi, sur ton accord | Faible |
| M5.1 | Révoquer le token Supabase | **Toi** | **P0** |
| M5.4 | Renseigner les tailles de contrat Welltrade dans l'app | **Toi** | Haute |
| M5.3 | CI GitHub Actions (Node + Python sur chaque push) | Moi, sur ton accord | Moyenne |

---

## 5. Clôture des actions (même jour, PR #118 fusionnée sur main @ b9d11ff)

L'utilisateur a tranché (« vas-y ») : M1 et M4 appliqués, CI ajoutée, **M3 maintenu par décision**.

| # | Résolution | Vérification |
|---|---|---|
| M1 | **Appliqué** : `smc-market.js`, `smc-market-ui.js`, `tests/market-cascade.test.js` supprimés (−665 lignes). Le scan actif vit dans la cascade + le scan par lots. | Test dédié : absence des 3 fichiers ; `node --test tests/*.test.js` → 366/366 verts (5 nouveaux tests `tests/audit-fixes.test.js`, 7 tests du module mort retirés avec lui). |
| M3 | **Maintenu par décision** : les deux notifications sont de nature différente — le message général « SIGNAL » est interactif (OUI/NON), les messages « CASCADE » par style sont des alertes d'information. La déduplication viderait les alertes par style, qui ont de la valeur. Aucune modification. | — |
| M4 | **Appliqué** : nouvelle fonction `riskPreCheck(s, source)` dans `agnes-engine.js` (appelle `SMC_RISKGUARD.audit`, persiste le halt via `checkDrawdown`, refuse avec toast+notification+journal). Branchée **avant** `blockSignal`/audit Agnes sur les 3 chemins d'envoi : `wrapSigToJournal`, `smc-cascade.js sendIfValidated`, handler `tg-an` d'index.html. Fail-open si le module RiskGuard est absent. | Tests : refus sans appel réseau ni appel Agnes ; passthrough + persistance du halt ; fail-open ; ordre des gates vérifié par inspection des 3 chemins. |
| M5.3 | **Appliqué** : `.github/workflows/ci.yml` — 2 jobs (Node 22 : `node --test tests/*.test.js` ; Python 3.12 : `unittest` backend, working-directory backend), déclenchés sur push main + pull_request. | Premier run lancé automatiquement sur le merge de la PR #118 (commit b9d11ff). |
| Cache | Bump **v24** (`APP_SW_CACHE` index.html + `CACHE_NAME` sw.js). | Cohérence v24/v24 vérifiée. |

Restent ouverts (inchangés) : **M5.1 — révocation du token Supabase (P0, côté utilisateur)** et **M5.4 — tailles de contrat Welltrade à renseigner dans l'app (côté utilisateur)** ; M5.2 (monolithe) est une dette progressive sans urgence.

---

*Audit réalisé sur pièces le 26/12/2026 : exécutions réelles (tests, syntaxe, chargement), greps sourcés. Toute affirmation non vérifiable est marquée [À VÉRIFIER] — aucune dans ce rapport.*
