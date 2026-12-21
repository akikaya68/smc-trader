# AUDIT COMPLET — SMC TRADER PRO

**Date :** 21 décembre 2026 · **Branche auditée :** `main` (après PR #57)
**Vérifications exécutées pendant l'audit :** `node --test` 156/156 · backend `python3 -m unittest` 91/91 · `node --check` sur tous les JS et le script inline de `index.html` · scan de secrets · revue des endpoints backend.

---

## 1. Périmètre et méthode

Audit statique et dynamique du dépôt complet : inventaire, revue de code des modules critiques (données, exécution, sécurité, persistance), exécution des suites de tests, scan automatisé des secrets, vérification de la surface d'API backend. Aucune modification de comportement pendant l'audit (hors chantier parallèle documenté en §8).

## 2. Inventaire et architecture

**Front (GitHub Pages, HTML/JS vanilla, ~7 966 lignes de JS + `index.html` ~8 000 lignes) :**

| Domaine | Modules |
|---|---|
| Données de marché | Deriv WebSocket (public), Twelve Data (clé), pont Welltrade MT5 (backend requis), `smc-symbols.js` (41 synthétiques Welltrade) |
| Moteur SMC | inline `index.html` : `analyzeTF` → `synthesize` → `levels` ; `smc-mtf-engine.js`, `smc-levels.js`, `smc-decide.js` |
| Cascade | `smc-cascade.js` — **4 styles** : Tendance de fond (D1+H4+H1) → Swing (H4+H1+M15) → Intraday (H1+M15) → Scalping (H1+M15+M5), bougies partagées, dédoublonnage, conflits éliminés |
| Qualité | `smc-walkforward.js`, `smc-wf-report.js`, `smc-backtest-mtf.js`, `smc-costs.js`, `smc-dataset.js` |
| Risque | `smc-riskguard.js`, filtres qualité (R/R max, stop min/max), gestion du risque (risque %, plafond journalier) |
| Journal & stats | `smc-track.js`, `smc-journal-honest.js`, `smc-journal-report.js` |
| IA locale | `local-learner.js` : leçon par trade, hypothèses testées par **test z (p<0,05)** à chaque 100 trades réels, **Conseil des agents** (Historique, Risque, Régime, Mémoire) |
| Photos | `smc-photo.js` : OCR local (Tesseract.js wasm) identifiant instrument + timeframe, sans API ; `agnes-vision.js` (API externe, optionnel) |
| Cloud | `smc-store.js` : export/import + Realtime Supabase |
| Divers | OneSignal, Telegram, `sw.js` (cache hors ligne, network-first) |

**Backend (`backend/`, Python, lecture seule) :** `server.py` n'expose que `GET /api/health` et `GET /api/candles` — **aucun POST, aucun endpoint d'ordre**. `engine/orders.py` est un validateur pur (cohérence SL/TP, anti-doublon) sans envoi réseau. cTrader : en pause (décision antérieure).

**Tests :** 20 suites Node (`tests/`, harnais `vm` sans DOM) + 91 tests Python. **Total vérifié : 156/156 + 91/91.**

## 3. Sécurité

- **Scan de secrets : aucun secret committé** (token Supabase perso, clés API : rien dans le dépôt). La clé **publishable** Supabase n'est pas committée non plus — saisie par l'utilisateur dans Réglages (bonne pratique).
- **RLS Supabase** : 22/22 tables couvertes (73 policies), vérifié en Phase 2.
- **Surface backend minimale** : GET only, CORS restreint à l'origine GitHub Pages, lecture seule confirmée dans le code et la réponse `/api/health`.
- **Aucune exécution d'ordre** : conforme au cahier des charges §3.2 — le front ne contient aucun appel d'ordre ; le backend ne peut qu'exposer des bougies.
- **Point de vigilance** : le token d'accès Management Supabase communiqué en conversation doit être **révoqué** (rappel récurrent non encore actionné).

## 4. Données de marché

- **Deriv WebSocket** : source par défaut, publique, sans clé. Quota mensuel surveillé (`AN_AUTO.monthlyLimit`).
- **Twelve Data** : clé utilisateur requise, fallback.
- **Pont Welltrade MT5** : **HORS LIGNE** — le VPS est à court d'espace disque ; le dossier a été supprimé après un échec d'extraction. Phase 5 (bougies → `market_candles`) bloquée en attendant la restauration. La procédure de restauration a été fournie (ZIP main + `.env` sauvegardé, Node portable).
- **Fraîcheur** : horodatage des bougies conservé ; le cahier des charges §10 (donnée périmée signalée) est respecté dans les rapports.

## 5. Qualité et tests

- 156/156 Node, 91/91 Python — le rituel complet est exécuté avant **chaque** déploiement (PRs #33→#57).
- Harnais `vm` isolant : les modules sont testés sans DOM ni réseau, les fonctions pures (déduplication, z-test, OCR parsing, pondérations) sont couvertes.
- **Aucune CI** (pas de `.github/workflows`) : les tests ne tournent que lorsque l'agent déploie. Recommandation P1 : GitHub Actions lançant `node --test` + `python -m unittest` à chaque push.

## 6. Conformité au cahier des charges (§13, non-négociables)

| Règle | Statut |
|---|---|
| 1. Ne pas supprimer de fonctionnalité sans validation | ✅ migrations par PR + tests de non-régression |
| 2. Ne jamais inventer de résultats | ✅ les moteurs refusent de conclure sans échantillon (learner, council, OCR) |
| 3. Jamais de simulé présenté comme réel | ✅ backtests marqués, exclus de l'évidence réelle |
| 4. Pas de nouvelle stratégie sans validation | ✅ conclusions advisories ; walk-forward avant changement |
| 5. Jamais d'exécution auto MT5 | ✅ vérifié : aucun chemin d'ordre, backend GET-only |
| 6. Architecture modulaire | ✅ 27 modules JS à responsabilité unique |
| 7. Tester avant de remplacer | ✅ rituel 156+91 systématique |
| 8. Fichiers complets à l'actualisation | ✅ PRs avec fichiers entiers |
| 9. Sauvegarde avant migration | ✅ export JSON (Réglages → Cloud) + backups `.env` |
| 10. Documenter | ✅ `docs/` (audit Supabase, phases, CTRADER, MT5-MCP) + présent rapport |

## 7. Risques et dettes techniques (honnêtes)

1. **Pont Welltrade à terre** (VPS disque plein) — impact : pas de données Welltrade réelles ; la source Deriv reste fonctionnelle. Blocage externe, hors code.
2. **Pas de CI** — la régression ne serait détectée qu'au prochain déploiement manuel.
3. **`index.html` monolithique** (~8 000 lignes) — le moteur SMC est inline, testé par extraction de code dans les tests (fragile mais fonctionnel). Un extract progressif vers un module `smc-engine.js` serait bénéfique, sans casser les tests existants.
4. **Service worker** : cache versionné (`v6`, network-first) — une mise à jour peut nécessiter Ctrl+F5 sur les appareils déjà visités.
5. **Recherche auto systématique au démarrage** (nouveau comportement demandé) : chaque chargement de page lance un premier cycle ~20 s après le boot sur « Tout le marché » (plafond par défaut : 20 instruments). Le quota Deriv est surveillé mais l'utilisateur doit garder le plafond à un niveau raisonnable.
6. **Agnes (API externe)** : modules optionnels, inactifs sans clé — aucune dépendance bloquante.
7. **Supabase Phase 5** (bougies dans `market_candles`) : non démarrée, dépend du pont.

## 8. Chantier livré pendant l'audit

Conformément à la demande, le déploiement inclut : portée « Tout le marché » par défaut, recherche auto **à chaque démarrage** (intervalle 1 h par défaut), cascade **4 styles** (ajout du style **Swing** H4+H1+M15, bougies partagées — aucun téléchargement supplémentaire). Tests mis à jour et étendus (156/156).

## 9. Recommandations prioritaires

1. **P0 — Utilisateur** : révoquer le token Supabase Management ; libérer l'espace disque du VPS puis restaurer le pont (procédure déjà fournie).
2. **P1 — CI GitHub Actions** : tests Node + Python sur chaque push.
3. **P2 — Phase 5 Supabase** dès que le pont est restauré (bougies Welltrade → `market_candles`).
4. **P2 — Extraction du moteur SMC** inline vers `smc-engine.js` (réduction du monolithe, tests plus directs).
5. **P3 — Agent Corrélation** dans le Conseil (les données multi-instruments existent déjà via `smc-correlation.js`).

---

*Audit réalisé sur pièces : code, tests exécutés, scan automatisés. Toute affirmation non vérifiable est marquée comme telle.*
