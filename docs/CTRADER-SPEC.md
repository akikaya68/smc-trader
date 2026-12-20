# Cahier des charges technique — Intégration Deriv cTrader Open API dans SMC TRADER PRO CFD

Version : 1.0 — 20 décembre 2026
Projet : SMC TRADER PRO CFD
Plateforme : application Web GitHub Pages
Connecteur d'exécution cible : cTrader Open API de Spotware
Broker : Deriv, sous réserve de l'éligibilité du compte
Mode d'exécution : hybride — analyse automatique, validation humaine, exécution contrôlée.

> Document de référence permanent du projet (référencé par la section 19). Il décrit une architecture
> technique, pas un conseil financier. Aucune fonction de trading réel n'est active dans l'application
> actuelle : le journal est du paper trading tant que ce connecteur n'est pas construit et validé.

## 1. Objectif général

Permettre à SMC TRADER PRO de communiquer directement avec un compte Deriv cTrader, sans MetaTrader 5,
sans Expert Advisor, sans pont MT5.

L'application devra pouvoir :
- récupérer les comptes cTrader démo et réel autorisés ;
- consulter les instruments CFD disponibles ;
- recevoir les prix et données de marché ;
- analyser les marchés avec les modules SMC TRADER PRO ;
- préparer les ordres BUY et SELL ;
- calculer le volume selon le risque choisi ;
- demander la validation de l'utilisateur ;
- envoyer les ordres via cTrader Open API ;
- surveiller, modifier et fermer les positions ;
- enregistrer toutes les opérations dans le journal de trading.

Principe fondamental : Deriv cTrader sera le connecteur d'exécution ; SMC TRADER PRO conservera la
responsabilité de l'analyse, des décisions de risque, de la validation et de l'expérience utilisateur.

## 2. Sources techniques officielles

| Source | Utilisation |
| --- | --- |
| [Spotware GitHub](https://github.com/spotware) | Catalogue des dépôts officiels |
| [OpenApiPy](https://github.com/spotware/OpenApiPy) | SDK Python officiel (Twisted, Protobuf) — base du connecteur backend |
| [openapi-proto-messages](https://github.com/spotware/openapi-proto-messages) | Référence des messages Protobuf officiels — à vérifier avant chaque mise à jour |
| [OpenAPI.Net](https://github.com/spotware/OpenAPI.Net) | Référence d'architecture (.NET) ; le code de production restera en Python |
| [Documentation Open API](https://help.ctrader.com/open-api/) | Auth, autorisations, symboles, prix, ordres, positions, limites de requêtes |
| [Portail Open API](https://openapi.ctrader.com/) | Enregistrement et approbation de l'application |
| Espace client Deriv | Activation et vérification du compte cTrader |

Choix technique recommandé : Python avec le SDK `ctrader-open-api` de Spotware, Protobuf, backend
persistant. Le SDK utilise Twisted (modèle asynchrone) : la boucle d'événements devra cohabiter
proprement avec le serveur HTTP.

## 3. Architecture générale (cinq couches)

| Couche | Responsabilité |
| --- | --- |
| Frontend SMC TRADER PRO | Interface, réglages, validation et affichage |
| Backend API | Authentification, orchestration, sécurité et logique métier |
| cTrader Connector | Connexion Open API et communication avec Deriv cTrader |
| Trading Engine | Risque, ordres, positions, surveillance et synchronisation |
| Database | Comptes liés, configurations, signaux, opérations et journal |

### 3.1 Frontend — GitHub Pages

Le frontend existant sera conservé autant que possible. Nouvel onglet **cTrader** (remplacement
progressif de l'ancien onglet MT5 dans la version CFD) :

- Connexion / déconnexion du compte cTrader.
- Sélection du compte démo ou réel.
- Affichage du broker et du type de compte.
- Solde, equity, marge disponible et marge utilisée.
- Liste des instruments CFD accessibles.
- Prix Bid / Ask et spread.
- Positions ouvertes et ordres en attente.
- Boutons BUY, SELL, modifier et fermer.
- Affichage des signaux en attente de validation.
- État de la connexion API.
- Historique des ordres et opérations.

Le frontend ne devra **jamais** contenir le `CLIENT_SECRET`, les jetons OAuth ou les clés privées.

### 3.2 Backend — Python (arborescence cible, à adapter au dépôt réel)

```text
smc-trader-pro/
├── frontend/                 (index.html, js/ctrader-*.js, css/)
├── backend/
│   ├── app.py  config.py  database.py
│   ├── ctrader/   (connector, auth, accounts, symbols, market_data, orders, positions, history, events)
│   ├── engine/    (risk_engine, execution_engine, order_validator, account_manager, position_manager, reconciliation)
│   ├── security/  (token_manager, encryption, permissions)
│   └── services/  (telegram_service, journal_service, notification_service)
├── tests/         (test_auth, test_symbols, test_risk, test_orders, test_execution)
├── requirements.txt
└── .env.example
```

## 4. Authentification et connexion Deriv cTrader

### 4.1 Prérequis (audit de compatibilité)

- Deriv propose bien cTrader dans l'espace client du compte.
- Le compte cTrader démo peut être activé.
- Les instruments CFD souhaités sont accessibles.
- Le compte réel est disponible si l'utilisateur souhaite l'utiliser.
- Spotware approuve l'application Open API.

### 4.2 Enregistrement de l'application Spotware

Portail : https://openapi.ctrader.com — connexion avec un cTrader ID, création de l'application,
présentation de SMC TRADER PRO, soumission, approbation, URL de redirection HTTPS, récupération des
identifiants. Spotware exige l'approbation avant toute intégration hors Playground.

### 4.3 OAuth 2.0

Flux : Utilisateur → SMC TRADER PRO → Backend SMC → redirection OAuth cTrader → autorisation →
retour URL HTTPS → échange du code contre Access Token + Refresh Token → comptes autorisés →
connexion au compte sélectionné.

Deux niveaux d'autorisation : application, puis compte de trading. Jetons gérés et chiffrés côté
serveur. Le code d'autorisation cTrader expire en **une minute** — échange immédiat. Permissions
limitées au strict nécessaire (lecture, puis trading après autorisation).

## 5. Connexion technique à cTrader Open API

- SDK Python officiel OpenApiPy, messages Google Protobuf.
- TCP/Protobuf backend ↔ cTrader ; WebSocket ou SSE backend ↔ frontend ; événements asynchrones.

### 5.2 Environnements — séparation obligatoire DÉMO / RÉEL

| Environnement | Utilisation |
| --- | --- |
| cTrader Demo | Développement et tests |
| cTrader Live | Trading réel après validation |
| Backend local | Développement initial |
| Backend HTTPS | Déploiement permanent |

Démo : jetons distincts, identifiant de compte distinct, historique séparé, **aucun ordre vers le
réel**. Réel : autorisation distincte, jetons distincts, confirmation explicite avant activation,
limites de risque indépendantes. Le passage Démo → Réel est une action explicite (avertissement +
confirmation) ; le backend contrôle l'environnement **au moment de chaque ordre**, pas seulement à la
connexion.

### 5.3 Limites de requêtes

50 requêtes/s/connexion (non historiques) ; 5 requêtes/s/connexion (historiques). Le connecteur
intègrera file d'attente, limiteur de débit, délais de reprise et gestion d'erreurs.

## 6. Market Data

Liste des instruments, caractéristiques, Bid/Ask, spread, OHLC historique, temps réel, ticks,
abonnement/désabonnement, marchés fermés et interruptions. Abonnements cotations + trendbars (le spot
doit être souscrit avant les trendbars).

Timeframes visés : M1–M5, M10/M15/M30, H1–H4, H6/H8/H12, D1/W1/MN1 — disponibilité effective selon
l'API ; périodes manquantes reconstruites après validation d'exactitude.

**Règle importante** : une bougie en formation n'est jamais une bougie clôturée ; les signaux
dépendant d'une clôture attendent la confirmation.

## 7. Symbol Manager

Découverte automatique des instruments réellement disponibles sur le compte Deriv cTrader : nom,
identifiant API, classe d'actif, devises, décimales, tick size / tick value, taille de lot, volumes
min/max/incrément, conditions de trading, heures de marché, restrictions. Données affichées issues du
compte et du broker — aucune valeur codée en dur. Disponibilité vérifiée **par compte** (démo ≠ réel).

## 8. Order Execution

### 8.1 Types d'ordres : MARKET, LIMIT, STOP, STOP_LIMIT, MARKET_RANGE (disponibilité vérifiée par symbole/compte).
### 8.2 Directions : BUY, SELL.
### 8.3 Protections : SL/TP initiaux, modifications, Break Even, Trailing (si pris en charge),
fermeture totale/partielle, annulation des ordres en attente.

### 8.4 États d'un ordre (l'envoi ≠ exécution)

Demande créée → envoyée → acceptée → exécutée → exécution partielle → rejetée → annulée/expirée.
L'application n'affiche « Position ouverte » qu'après **confirmation réelle** d'exécution.

### 8.5 Traçabilité : identifiant unique par signal validé ; `clientOrderId` quand disponible ;
association ordre ↔ signal pour éviter les doublons (reconnexion, réponse perdue).

## 9. Risk Engine — calcul automatique du volume

Le volume n'est **jamais** calculé à partir d'une valeur standard supposée.

- Risque par opération : montant fixe (devise du compte) **ou** pourcentage du capital — choix dans
  l'app ou via Telegram.
- Pourcentage : `Risque = Equity × Pourcentage / 100`.
- Volume = `Risque autorisé / Perte estimée pour une unité de volume`, adapté aux spécifications
  exactes (distance entrée–SL, tick size, tick value, devise du compte, conversions) et validé par
  les calculs de marge/perte de cTrader.

Règles de sécurité : refus sous le volume minimal ; respect du pas et du volume max ; contrôle de
marge ; recalcul au prix réellement exécutable ; refus si le volume minimal dépasse le risque maximal
(**jamais** augmenter le risque pour rendre un ordre acceptable) ; SL du bon côté ; distances
minimales broker respectées.

## 10. Intégration avec les modules SMC TRADER PRO

Le connecteur n'alimente pas/remplace pas les moteurs d'analyse : il fournit les données et reçoit
leurs signaux (Analyse, SMC Engine, Correlation Engine, Risk Engine, Telegram, Journal, Stats,
Backtest). La logique de décision reste séparée de la logique d'exécution — changer de broker ne
réécrit pas les stratégies.

Workflow : Market Data → Analyse SMC → Risk Engine → **Validation utilisateur** → Confirmation finale
(volume, SL, TP, risque estimé) → Execution Engine → Réconciliation → Journal et statistiques.

## 11. Telegram

Canal de notification et de validation, **pas** le moteur d'exécution. Workflow : signal envoyé →
Oui/Non → Non = archivé refusé → Oui = choix du risque → calcul du volume → récapitulatif final →
confirmation → envoi → résultat réel dans l'app et Telegram.

Une validation expirée n'est **jamais** exécutée ; un ancien bouton Telegram ne peut pas déclencher un
ordre après expiration ou changement du signal.

## 12. Position Manager et synchronisation

Synchronisation cTrader ↔ SMC TRADER PRO : positions ouvertes, identifiants, sens, prix d'ouverture,
volume, SL/TP, P&L flottant, swap, commissions, ordres en attente, historique.
`ProtoOAReconcileReq` + événements d'exécution pour comparer l'état connu à l'état réel.
**Si l'utilisateur ferme une position directement sur cTrader, le journal est immédiatement mis à
jour** — ne jamais supposer qu'une position existe parce qu'elle est dans la base.

## 13. Sécurité

| Élément | Exigence |
| --- | --- |
| Client Secret | Backend uniquement |
| Access / Refresh Token | Chiffrés en base |
| HTTPS | Obligatoire |
| OAuth | Flux officiel cTrader |
| Accès API | Permissions minimales |
| Démo / Réel | Isolation stricte |
| Historique | Traçabilité complète |
| Confirmation | Obligatoire avant exécution |
| Sessions | Expiration et révocation |
| Journal de sécurité | Actions enregistrées |

Protections : ordres dupliqués, signaux expirés, prix obsolètes, spread, marge, nombre de positions,
risque quotidien, perte totale, blocage en cas de perte de connexion, ordres non réconciliés.

**Kill Switch** : bloque immédiatement les nouvelles entrées, suspend les validations automatiques,
empêche l'envoi de nouveaux ordres, **conserve** la surveillance des positions existantes. Il ne ferme
pas les positions ouvertes, sauf fonction séparée de fermeture d'urgence déclenchée explicitement.

## 14. Paiements — indépendant du trading

API de trading cTrader ≠ opérations financières du portefeuille Deriv ≠ services privés du broker.
Cette intégration Open API **ne garantit pas** l'accès aux dépôts/retraits Deriv. Aucune fonction de
dépôt/retrait sans API officiellement autorisée par Deriv (confirmation écrite requise).

## 15. Base de données

PostgreSQL recommandée pour le déploiement permanent. Tables : users, ctrader_connections,
ctrader_accounts, ctrader_symbols, market_data, trading_signals, risk_calculations, trade_orders,
open_positions, trade_history, execution_events, audit_logs, app_settings. Tokens chiffrés ; aucune
donnée sensible dans les réponses API au frontend.

## 16. Tests et critères d'acceptation

Connexion OAuth · liste des comptes · isolation démo/réel · symboles · prix en direct · historique ·
calcul du risque · BUY/SELL démo · LIMIT/STOP · modification SL/TP · fermeture (totale/partielle) ·
reconnexion réconciliée · Telegram · Kill Switch · journal.

Tests de sécurité obligatoires : perte de connexion pendant l'envoi, réponse retardée, double clic,
ordre rejeté, exécution partielle, prix modifié entre validation et exécution, jeton expiré,
changement accidentel de compte, dépassement de risque, perte de connexion avec position ouverte.
**Un ordre au résultat incertain est vérifié par réconciliation avant toute nouvelle tentative —
jamais de renvoi aveugle.**

## 17. Plan de développement par phases

1. **Phase 1 — Audit de compatibilité** (priorité immédiate) : Deriv cTrader, compte démo,
   instruments, accès Open API, enregistrement Spotware. Livrable : rapport de compatibilité.
2. **Phase 2 — Connecteur Python** : OpenApiPy, `ctrader_connector.py`, OAuth, compte démo, comptes
   et symboles. Livrable : connecteur fonctionnel en lecture.
3. **Phase 3 — Market Data** : prix temps réel, OHLC, timeframes, Symbol Manager. Livrable : données
   cTrader exploitables par SMC TRADER PRO.
4. **Phase 4 — Risk Engine** : montant fixe / pourcentage, volume, conversions, marge. Livrable :
   calculateur de risque validé.
5. **Phase 5 — Exécution démo** : BUY/SELL, Market/Limit/Stop, SL/TP, modification, fermeture,
   réconciliation. Livrable : exécution CFD démo contrôlée.
6. **Phase 6 — Interface Web** : onglet cTrader, comptes, positions, boutons. Livrable : intégration
   frontend/backend.
7. **Phase 7 — Telegram** : signal, validation, risque, confirmation, retour. Livrable : workflow complet.
8. **Phase 8 — Sécurité et tests avancés** : charge raisonnable, reconnexion, doublons, audit.
   Livrable : rapport de validation.
9. **Phase 9 — Activation réelle** : autorisation réelle, contrôles renforcés, paramètres
   conservateurs, confirmation manuelle. Livrable : version réelle après validation explicite.

## 18. Conditions techniques de livraison

- Aucun code MT5, aucun EA, aucun pont MT5.
- Aucune clé privée dans GitHub Pages.
- Aucun ordre sans validation de l'utilisateur.
- Aucun résultat de trading inventé.
- Données réelles de Deriv cTrader.
- Démo et réels séparés.
- Stratégies indépendantes du connecteur.
- Opérations financières indépendantes des ordres CFD.
- Toute mise à jour des protocoles Spotware est contrôlée.

## 20. Décisions de réalisation (figées)

Recommandées : Frontend GitHub Pages · Backend Python · SDK OpenApiPy · Protobuf · OAuth 2.0 ·
PostgreSQL · HTTPS + WebSocket · cTrader Open API · Broker Deriv (sous réserve) · validation
utilisateur obligatoire.

Exclus : MetaTrader 5 · Expert Advisor · pont MT5 · API Deriv Options pour simuler des CFD · accès
direct non autorisé au portefeuille Deriv.

## 21. Première étape concrète — audit de compatibilité (Phase 1)

1. Deriv cTrader apparaît-il dans l'espace client ? (Oui / Non / Je ne sais pas encore)
2. Un compte démo cTrader a-t-il pu être activé ? (Oui / Non / Pas encore vérifié)
3. Un compte réel cTrader est-il proposé ? (Oui / Non / Pas encore vérifié)
4. Les instruments souhaités sont-ils visibles ? (Oui / Non / Pas encore vérifié)

Recommandation : ne pas modifier `index.html` et les modules existants avant la fin de l'audit ;
construire ensuite un connecteur Python isolé, testé en démo, puis l'intégrer proprement.


## 22. Rapport d'audit de compatibilité (Phase 1) — 2026-12-20

| Question | Réponse |
| --- | --- |
| 1. Deriv cTrader apparaît-il dans l'espace client ? | **Oui** |
| 2. Compte démo cTrader activé ? | **Oui** |
| 3. Compte réel cTrader proposé ? | **Oui** |
| 4. Instruments souhaités visibles sur cTrader ? | Pas encore vérifié |

**Conclusion** : compatibilité confirmée aux 3/4 — la Phase 2 (connecteur Python en lecture) peut démarrer. La question 4 sera tranchée par le connecteur lui-même : sa première fonction est de lister les symboles réellement disponibles sur le compte démo.

**Actions côté utilisateur (en parallèle de la Phase 2)** :
1. Vérifier visuellement la liste des instruments CFD dans cTrader (question 4).
2. Enregistrer l'application sur le [portail Spotware](https://openapi.ctrader.com/) (cTrader ID, description SMC TRADER PRO, URL de redirection HTTPS) et récupérer `CLIENT_ID` / `CLIENT_SECRET` — le secret restera côté backend (`.env` sur le VPS), jamais dans le dépôt ni dans GitHub Pages.
3. À décider avant la Phase 6 : hébergement du backend (VPS recommandé — GitHub Pages ne sert que le frontend statique).

## 23. Décision mono-utilisateur (20 décembre 2026)

L'application cTrader ne servira que le cTrader ID du propriétaire : pas de gestion multi-utilisateurs,
pas de partage de compte, pas d'inscription. Conséquences techniques :

- Configuration unique lue depuis `backend/.env` sur le VPS (CLIENT_ID/CLIENT_SECRET, jetons, compte).
- Pas de table `users` ni de gestion de sessions multi-comptes ; le flux OAuth ne concerne qu'un compte.
- Séparation démo/réel maintenue : `CTRADER_ENV=demo` par défaut, environnement réel refusé tant que
  `SMC_ALLOW_LIVE=I_UNDERSTAND_REAL_MONEY` n'est pas posé explicitement dans le `.env`.
- Aucun secret ne doit circuler dans la conversation ni être commité ; `.env` est ignoré par git.

## 24. Phase 2 — connecteur Python en lecture (livrée)

Structure : `backend/` (hors GitHub Pages, jamais exposée au frontend statique).

- `backend/config.py` — configuration mono-utilisateur, lecture `.env` + environnement, garde-fou
  environnement réel (`SMC_ALLOW_LIVE=I_UNDERSTAND_REAL_MONEY` requis pour `live`).
- `backend/ctrader/auth.py` — OAuth 2.0 officiel : URL d'autorisation (client_id public uniquement),
  échange de code (valide ~1 min) et renouvellement des jetons, via urllib standard.
- `backend/ctrader/rate_limiter.py` — limiteur de débit à fenêtre glissante : 50 req/s général,
  5 req/s historique (limites officielles), horloge injectable pour les tests.
- `backend/ctrader/connector.py` — machine à états de lecture : auth application → comptes autorisés
  → auth compte → liste des symboles. Garde-fou : en environnement démo, tout compte renvoyé comme
  réel est signalé et ignoré. Imports SDK paresseux (tests sans Twisted ni réseau).
- `backend/cli.py` — commandes VPS : `auth-url`, `token <CODE>`, `accounts`, `symbols [ACCOUNT_ID]`.
- `backend/tests/` — 15 tests unitaires (config, OAuth, limiteur de débit) sans dépendance réseau.

Reste à l'utilisateur : créer le compte démo dans l'espace Deriv cTrader, vérifier les instruments
(audit question 4), enregistrer l'application sur https://openapi.ctrader.com/ puis exécuter le flux
OAuth depuis un VPS. Aucun ordre n'est envoyé à ce stade : Phase 2 = lecture uniquement.


### 24.1 Conformité aux tutoriels officiels (relecture 2026-12-20)

Vérifié contre les tutoriels « Proxies and endpoints », « Establish a connection »,
« App and account authentication » et « Attain symbol data » :

- **URL d'autorisation** : URI officiel `https://id.ctrader.com/my/settings/openapi/grantingaccess/`
  avec `scope=trading` et `product=web` (recommandé par la doc) — `auth.py` aligné et testé.
- **Endpoints** : `demo.ctraderapi.com:5035` / `live.ctraderapi.com:5035` (Protobuf uniquement sur 5035)
  — conformes à notre connecteur ; TCP joignable depuis l'environnement de développement (vérifié).
- **Heartbeat** : `ProtoHeartbeatEvent` envoyé toutes les 10 s via une boucle Twisted, démarré après
  l'authentification application et arrêté proprement à la déconnexion (exigence officielle).
- **Jetons** : access token ~30 jours (2 628 000 s), refresh token sans expiration — le renouvellement
  HTTP (`grant_type=refresh_token`) est déjà implémenté dans `auth.py`.
- **Données de marché (Phase 3, à venir)** : trendbars en format relatif (low /10⁵ puis deltas),
  abonnement spots AVANT l'abonnement aux trendbars live, ticks historiques limités à 1 semaine par
  requête, P&L non réalisé via `ProtoOAGetPositionUnrealizedPnLReq` (≤ 50 req/s, rafraîchissement
  conseillé toutes les 2-3 s) — ces règles encadreront l'implémentation Phase 3.

## 25. Phases 3 et 4 — Market Data et Risk Engine (code livré, validation API en attente)

L'approbation Spotware de l'application étant en attente, la Phase 3 (Market Data) et la Phase 4
(Risk Engine) sont livrées en **modules purs testables hors réseau**, à brancher sur la connexion
dès l'activation de l'application.

- `backend/ctrader/market_data.py` — conversion des prix relatifs (/100 000, arrondi aux décimales
  du symbole), trendbar → OHLC (low + deltas), fenêtres de requêtes trendbars (limite conservatrice
  de barres par requête), fenêtres de ticks ≤ 7 jours (limite officielle), conversion des évènements
  spot (bid/ask optionnels). Périodes `ProtoOATrendbarPeriod` vérifiées dans le SDK : M1-M30, H1, H4,
  H12, D1, W1, MN1 — tous les TF SMC (M5, M15, H1, H4, D1) sont disponibles ; H2/H6/H8 n'existent
  pas dans l'API (l'analyse SMC ne les utilise pas).
- `backend/ctrader/connector.py` — évènements `PROTO_OA_SPOT_EVENT` convertis et transmis via le
  callback `on_spot` ; décimales par symbole mémorisées depuis la liste des symboles.
- `backend/engine/risk.py` — Risk Engine : montant fixe ou pourcentage d'equity, volume =
  risque / perte par lot (distance ÷ tick_size × tick_value), arrondi **au pas de volume vers le
  bas** (jamais d'augmentation du risque), application des limites min/max du broker, refus motivé
  (`RISQUE_MIN_DEPASSE`, `STOP_INVALIDE`, `SPEC_INVALIDE`) sans jamais forcer un ordre acceptable.

**Tests** : 29 tests Python (dont 14 nouveaux pour Market Data et Risk Engine). Le calcul de marge et
la conversion de devise inter-comptes seront branchés à la Phase 5 (exécution), avec les données
réelles du compte. Rappel : aucun ordre n'est envoyé ; ce code ne fait que préparer lecture et calcul.

## 26. Phase 5 — Exécution démo : fondations pures livrées

`backend/engine/orders.py` — aucune connexion requise ; branchera les messages
ProtoOAExecutionOrderReq / ProtoOAExecutionEvent lors du test démo :

- **Validateur de signaux** (`validate_signal`) : sens BUY/SELL, SL du bon côté du prix,
  TP du bon côté, distance minimale broker (stops level), type d'ordre parmi
  MARKET / LIMIT / STOP / STOP_LIMIT / MARKET_RANGE, niveaux numériques présents.
- **Machine à états d'exécution** (`ExecutionOrder`) : CREATED → SENT → ACCEPTED →
  EXECUTED / PARTIAL, avec REJECTED / CANCELLED / EXPIRED ; transitions interdites refusées
  (`ValidationError`), état final figé ; « Position ouverte » affichée uniquement après
  EXECUTED/PARTIAL (règle §8.4 du cahier des charges).
- **Anti-doublon** (`OrderTracker`) : un signal → un seul `clientOrderId` ; tout second
  enregistrement du même signal est bloqué (`DOUBLON_BLOQUE`) ; les ordres au résultat
  incertain (CREATED/SENT sans réponse) sont listés par `uncertain_orders()` pour la
  réconciliation `ProtoOAReconcileReq` — jamais renvoyés aveuglément (règle §16).

**Tests** : 46 tests Python (17 nouveaux : validateur 8, machine à états 6, anti-doublon 3).
Reste à brancher sur l'API réelle (en attente d'activation Spotware) : envoi des requêtes
d'ordre, gestion des ProtoOAExecutionEvent, modifications SL/TP, fermetures, réconciliation.
