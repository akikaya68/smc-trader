# Audit sécurité et trading — SMC Trader

## Périmètre et méthode

Audit statique du dépôt tel qu'il est disponible dans ce worktree : interface web, calculs de risque, envoi d'ordres côté client, journal, simulateurs et intégration visible du pont MT5. Les constats ci-dessous décrivent le code client uniquement. Le service distant MT5, son authentification, ses contrôles d'autorisation, son CORS et son comportement d'exécution ne sont pas présents dans le dépôt et n'ont pas pu être vérifiés.

Aucun ordre n'a été envoyé et aucun compte, clé ou service de trading n'a été utilisé. L'audit ne constitue ni une validation de stratégie rentable, ni une recommandation d'investissement. Le dépôt ne contient pas de suite de tests automatisée dédiée; les vérifications sont locales et simulées.

## Constats corrigés

| ID | Gravité | Constat | Correction |
|---|---|---|---|
| A1 | ÉLEVÉE | Le scanner pouvait calculer la taille d'un ordre avec une valeur de repli ou des paramètres de risque non fiables. | `smc-market.js:141-177` exige une réponse complète de `/risk/calculate`, vérifie volume, risque et R/R, refuse un lot dont le risque dépasse le budget et bloque l'ordre si le calcul échoue. |
| A2 | ÉLEVÉE | Un timeout ou une réponse ambiguë après soumission pouvait conduire à une nouvelle tentative; le plafond du scanner ne comptait pas les ordres en attente. | `smc-market.js:180-222` compte positions et ordres, réserve la clé anti-doublon avant l'envoi, la conserve si le résultat est ambigu et ne la libère que sur refus explicite. |
| A3 | ÉLEVÉE | Les ordres LIMIT acceptés pouvaient être journalisés comme positions déjà ouvertes. | `smc-market.js:212` transmet l'état `pending`; `smc-journal-honest.js:74-112` distingue les positions, ordres en attente, refus et résultats indéterminés. |
| A4 | ÉLEVÉE | La limite de perte journalière pouvait se baser sur le journal local, qui n'est pas une source fiable de l'état réel du compte. | `index.html:1256-1284, 1653-1659` calcule le P&L depuis le snapshot MT5 (transactions clôturées, frais et P&L flottant); une donnée incomplète ou invalide bloque l'envoi. |
| A5 | ÉLEVÉE | Le prototype de backtest « 3 stratégies » affichait des résultats qui n'étaient pas produits par un rejeu historique fidèle. | `smc-mtf-backtest.js:14-22` désactive le prototype et expose une raison explicite; `index.html:2905-2915` affiche l'indisponibilité au lieu de statistiques synthétiques. |
| A6 | ÉLEVÉE | Le simulateur de conformité pouvait annoncer un résultat positif sans equity flottante intrajournalière; son panneau référençait aussi des compteurs non définis et pouvait interrompre le rendu. | Le simulateur et son scanner ont été retirés de l'application à la demande de l'utilisateur; aucun verdict de conformité n'est désormais affiché. |
| A7 | MOYENNE | L'alignement multi-timeframe risquait d'utiliser une bougie supérieure avant que sa clôture ne soit connue; la dernière bougie chargée pouvait être incomplète. | `smc-backtest-mtf.js:53-94, 135-148` exclut la dernière bougie potentiellement ouverte et ne consomme que des bougies dont l'heure de clôture est antérieure au signal. |
| A8 | MOYENNE | Le backtest principal affichait un Sharpe annualisé à partir de rendements par trade, sans série quotidienne; les coûts d'exécution absents n'étaient pas signalés. | `index.html:967-1020, 1000-1050` retire cette valeur non défendable et affiche les limites dans l'interface et l'export texte. |
| A9 | MOYENNE | Le client du pont acceptait des transports HTTP distants et des redirections, et l'absence de confirmation UI ne devait pas autoriser les actions sensibles. | `mt5-link.js:44-55, 87-115, 325-328` impose HTTPS distant (HTTP loopback seulement), refuse les redirections et échoue de façon fermée si la confirmation n'est pas disponible ou acceptée. |
| A10 | MOYENNE | Des symboles ou erreurs externes pouvaient être interpolés dans le DOM sans échappement à certains points d'affichage. | Les affichages concernés échappent les valeurs externes (`mt5-link.js:373-395, 412-457`; `smc-backtest-mtf.js:543-550`). Aucune XSS exploitable n'a été confirmée pendant cet audit. |
| A11 | MOYENNE | Après une fermeture du WebSocket Deriv, les requêtes en vol restaient en attente jusqu'au timeout et les souscriptions de ticks n'étaient pas restaurées après reconnexion. | `index.html:536-582, 1965-1972` rejette immédiatement les requêtes de la connexion fermée, nettoie leur état et resouscrit les ticks actifs à la reconnexion. Régression couverte par `tests/deriv-websocket.test.js`. |

## Risques résiduels et limites

- **Serveur MT5 non auditable ici — non vérifié.** Les contrôles côté client ne remplacent pas une validation serveur. Le pont doit vérifier l'authentification, les droits, les symboles, les volumes, les stops, les limites de risque et l'idempotence de chaque ordre.
- **Identifiants dans `localStorage` — risque moyen.** Les clés du pont et d'autres réglages sont conservés dans le navigateur (`mt5-link.js:10-34`). Tout script exécuté sur la même origine peut potentiellement les lire. Aucune vulnérabilité XSS exploitable n'a été établie; une politique CSP stricte, la réduction des scripts tiers et une gestion de secrets côté serveur sont à étudier.
- **Perte journalière approximative pour les positions reportées.** Le P&L flottant du snapshot représente le P&L courant, pas nécessairement la variation depuis l'equity au début de la journée pour une position ouverte la veille. Une limite stricte doit être appliquée côté serveur à partir d'une equity de référence journalière et couvrir les positions ouvertes.
- **Backtests non représentatifs des coûts réels.** Spread historique, slippage, commissions et swap ne sont pas modélisés. Les bougies OHLC ne donnent pas l'ordre exact des mouvements intrabougie; le code choisit le stop en cas d'ambiguïté, mais cela ne modélise pas les écarts de prix ni l'exécution réelle. Les résultats restent exploratoires et ne prouvent pas de rentabilité.
- **Aucune preuve de robustesse hors échantillon.** Pas de jeu de données figé, de séparation entraînement/test documentée, de validation walk-forward ni de comparaison à une référence indépendante constatés dans le dépôt.
- **Calculs instrumentaires.** Les tailles de contrat de certains actifs non-FX restent des hypothèses locales dans l'interface. Pour l'exécution, le calcul du pont MT5 est désormais requis; vérifier tout de même les spécifications du broker et la devise du compte.

## Vérifications effectuées

Contrôle syntaxique de tous les scripts JavaScript et du JavaScript intégré à `index.html`, vérification du manifeste et des références aux scripts locaux, `git diff --check`, et tests Node avec dépendances simulées pour la reconnexion WebSocket Deriv et les états de journal. Des tests ciblés antérieurs couvraient aussi les chemins de risque, doublons après timeout et protections de transport. Ces tests ne remplacent pas un test avec le service Deriv réel ou le pont MT5; aucun jeton ni ordre n'a été utilisé.

## Passe d'audit complémentaire (corrections B1–B6)

Nouvelle relecture statique complète du dépôt. Constats corrigés :

| ID | Gravité | Constat | Correction |
|---|---|---|---|
| B1 | MOYENNE | Le bouton « Lancer le backtest » portait deux gestionnaires (`addEventListener` du site + `onclick` du module multi-TF) : chaque clic lançait deux backtests simultanés, doublant les appels Deriv et épuisant le quota. | `smc-backtest-mtf.js` : garde anti-réentrée (`runBacktestMTF` refuse un lancement si le bouton est déjà occupé). |
| B2 | MOYENNE | `startTicker()` ne retirait jamais l'abonnement de ticks de l'instrument précédent : après un changement de symbole, deux flux écrivaient tour à tour dans l'affichage du prix. | `index.html` : l'ancien callback est retiré de `D.ticks` et la souscription est libérée (`forget`) au changement d'instrument et au basculement de source. |
| B3 | MOYENNE | `tcRun()` : la condition `!entry===entry` (toujours vraie) faisait écraser l'entrée saisie manuellement par la cotation live à chaque calcul TradeCalc. | `index.html` : pré-remplissage uniquement si l'entrée est absente (`entry !== entry`). |
| B4 | MINEURE | `renderInvalidations()` affichait les littéraux « (%d) » dans les titres des tableaux. | `index.html` : les comptages réels sont affichés. |
| B5 | MOYENNE | Le service worker était enregistré depuis une URL `blob:`, ce que les navigateurs refusent : `sw.js` n'était jamais actif, `notify()` restait suspendue sur `serviceWorker.ready` et le test de notification ne répondait jamais. De plus, son cache cache-first aurait figé l'application sur une version publiée. | `index.html` enregistre `./sw.js`; `sw.js` (cache v5) sert d'abord le réseau et n'utilise le cache que hors connexion, avec gestion des événements `push` et `notificationclick`. |
| B6 | MINEURE | `applyMt5Switch()` comparait la source du calculateur à `JSON.stringify('mt5')` alors que la valeur stockée est brute : le blocage de la source MT5 ne s'appliquait jamais, et l'écriture de repli stockait `"deriv"` avec guillemets. | `mt5-link-init.js` : comparaison tolérante aux guillemets et écriture brute. |

### Constats signalés sans correction (limites documentées)

- **Stratégie SWING du dashboard MTF : toujours NO_DATA.** `smc-mtf-engine.js` demande des bougies W1, or l'API Deriv plafonne la granularité à 86400 s (D1). Sans source weekly (ou agrégation D1 → W1 côté client), la stratégie Swing ne peut pas produire d'état exploitable depuis Deriv ; l'affichage honnête reste NO_DATA.
- **Perte journalière approximative pour les positions reportées** (cf. « Risques résiduels ») : inchangé, la limite stricte reste à appliquer côté serveur.
- **Formats de réponse du pont** (`/orders` : `id` vs `ticket`, `/history` : `orders`/`deals`) supposés conformes au client `mt5-link.js` ; à valider sur le pont réel.

### Vérifications de la passe

`node --check` sur les 15 modules et sur le JavaScript intégré à `index.html`, `node --test tests/deriv-websocket.test.js` (2/2), `git diff --check`. Aucun ordre envoyé, aucun jeton utilisé.

## Chantier rentabilité (points 1–6)

Refonte visant la *mesurabilité* de la rentabilité, pas sa promesse. Aucun de ces modules ne garantit un résultat : ils rendent les résultats vérifiables, coûteux à tricher et bloquants en cas de dérive.

| Point | Module | Apport |
|---|---|---|
| 1 | `smc-dataset.js` | Jeu de données figé : gel de l'historique (bougie ouverte exclue) en stockage local, export/import JSON. Deux exécutions du backtest voient les mêmes bougies ; les comparaisons de versions deviennent valides. |
| 2 | `smc-walkforward.js` | Validation walk-forward IS/OOS sur le jeu figé : le meilleur mode d'entrée est choisi in-sample puis appliqué tel quel à la fenêtre out-of-sample suivante. Verdict bloqué sous 100 trades OOS cumulés (« données insuffisantes »). |
| 3 | `smc-costs.js` | Coûts d'exécution (spread, slippage, commission en R) intégrés à `simulateMTF` via `opts.costs` : fills défavorables à l'entrée comme à la sortie, commission soustraite du R. Sans `opts.costs`, comportement antérieur strictement inchangé. |
| 4 | `smc-riskguard.js` | Garde-fous durs : drawdown total depuis le haut de compte (défaut −10 %) arrête tout envoi automatique jusqu'à reset manuel ; un signal qui double une exposition corrélée ouverte est refusé (plus un simple avertissement). |
| 5 | `smc-reconcile.js` | Réconciliation journal ↔ serveur MT5 : détecte les positions clôturées chez MT5 mais « open » dans le journal (correction proposée avec P&L réel), les trades fantômes et les positions orphelines. Aucune suppression automatique. |
| 6 | `smc-procmetrics.js` | Métriques de processus : slippage réel signal→exécution (moyenne, médiane, p90 en bp), taux de placement des ordres, refus par raison. 500 derniers événements, stockage local uniquement. |

### Limites persistantes (à lire avant toute conclusion)

- Le walk-forward reste exploratoire : le jeu figé provient de Deriv (D1 max, pas de weekly), les modèles de coûts sont des hypothèses prudentes et non l'historique réel du broker. Un verdict OOS positif n'est pas une garantie.
- Le plafonnement du drawdown repose sur le solde remonté par le pont MT5 ; si le pont est injoignable, le contrôle saute (comportement conservateur assumé côté journal, mais l'arrêt serveur reste la seule limite absolue).
- La réconciliation ne couvre que la fenêtre consultée (`/history` since) ; un trade plus ancien peut apparaître « fantôme » à tort.

## Intégration Agnes AI (cahier des charges v1.0 — phases 1 à 4)

Conformément à la feuille de route recommandée, livrent les phases 1–4 : audit, connexion API, Signal Auditor, interface et Telegram. Les phases 5–6 (Strategy Researcher, Performance Analyst, Code Auditor) restent à venir.

**Adaptation issue de l'audit (Phase 1)** : SMC Trader Pro est une application 100 % statique (GitHub Pages), sans backend Python. Les modules `agnes_*.py` du cahier des charges sont donc réalisés en JavaScript (`agnes-config.js`, `agnes-schemas.js`, `agnes-prompts.js`, `agnes-client.js`, `agnes-engine.js`, `agnes-ui.js`), mêmes responsabilités, mêmes frontières.

**Positionnement respecté (§3, §16)** : Agnes est consultative ; le moteur n'appelle jamais MT5 ni `autoSend`, ne modifie aucun signal et ne devient jamais un point de défaillance bloquant (l'analyse est déclenchée après l'enregistrement du signal, en tâche de fond ; toute erreur est silencieuse pour le flux de trading — testé).

| Exigence | Réalisation |
|---|---|
| Connexion API (§4.3) | `agnes-client.js` : `POST {baseUrl}/chat/completions`, modèle configurable (`agnes-2.5-flash` par défaut), timeout `AbortController`, HTTPS imposé par la config. Seuls `model`, `messages`, `max_tokens`, `temperature` sont utilisés — aucun paramètre non documenté (§3, avertissement compatibilité OpenAI). |
| Schéma de réponse (§7) | `agnes-schemas.js` : les 10 champs obligatoires, énumérations `assessment` et `recommendation`, réponses malformées → statut `INVALID`, jamais affichées comme un avis valide (testé). |
| Signal Auditor (§5.1) | `agnes-engine.js` `auditSignal` : payload assaini (symbole nettoyé, données sérialisées en JSON), corrélation transmise depuis SMC_CORR si disponible. |
| Correlation Analyst (§5.2) | `auditCorrelation` disponible ; les coefficients viennent exclusivement du moteur statistique — le prompt interdit à Agnes d'inventer ou recalculer un chiffre. |
| Interface (§8) | Onglet « 🤖 Agnes AI » (clé, modèle, base URL, plafond, test de connexion, consommation, stats par évaluation, historique complet) + carte « SECOND OPINION — AGNES AI » visuellement distincte (bord violet) dans l'onglet Analyse, avec bouton de demande manuelle. |
| Telegram (§9) | Après chaque analyse de signal, un message « 🤖 SECOND AVIS AGNES » séparé est envoyé si Telegram est configuré — mention explicite « ne constitue pas une autorisation d'exécution ». |
| Sécurité (§10) | Clé jamais dans le code ni la config exposée (testé), HTTPS, validation entrée/sortie, nettoyage anti-injection de prompts (données non fiables, instructions dans les champs ignorées et signalées), timeout, plafond quotidien + intervalle minimum, journalisation console des erreurs. |
| Coûts (§11) | Compteur appels/tokens du jour, plafond configurable, cache TTL 15 min des prompts identiques, analyse déclenchée uniquement par événement métier (signal valide ou demande manuelle), jamais sur les prix. |
| Enregistrement (§12) | 200 dernières analyses en stockage local : signal_id, instrument, timeframe, modèle, version du prompt, latence, statut, erreurs, consommation. Consultables indépendamment du journal MT5. |
| Tests (§13) | `tests/agnes.test.js` : 8 tests (schéma, JSON extrait de blocs markdown, anti-injection, clé/plafond/HTTPS, indisponibilité API non bloquante, réponse malformée rejetée, analyse valide enregistrée, format Telegram §9). Environnement réel : à valider avec une vraie clé en compte démo, sans ouverture de positions. |

### Limites persistantes (Agnes)

- **La clé API vit dans le stockage local du navigateur** : le site n'a pas de backend pour la porter côté serveur (§10 veut « aucun secret dans le JavaScript frontend » — la clé n'est pas dans le code, mais elle reste exposée à l'appareil). Ne pas utiliser une clé de production sur un appareil partagé ; une passerelle backend reste la cible à terme.
- **Compatibilité API à confirmer** : base URL et modèle selon le cahier des charges ; le test de connexion de l'onglet Agnes AI vérifie l'authentification réelle avant tout usage métier.
- Agnes reçoit uniquement les données du signal (§5.1) : jamais de clés, jamais d'accès au terminal MT5.

## Multi-TF : mise en sommeil du dashboard, service en arrière-plan

À la demande : l'onglet « Multi-TF » (dashboard des 3 stratégies Scalping / Intraday / Swing) est mis en sommeil — le bouton de navigation a été retiré, le panneau `p-mtf`, le moteur `smc-mtf-engine.js` et tout le code de backtest des 3 stratégies sont **conservés intacts** (réactivables en réajoutant le bouton `<button data-p="mtf">` dans la navigation). Aucune fonctionnalité supprimée.

Le moteur sert désormais l'onglet Analyse en arrière-plan via `smc-mtf-bg.js` :

- après chaque analyse SMC, la hiérarchie H4 (biais) → H1 (structure) → M15 (confirmation) est recalculée silencieusement — utile même quand l'utilisateur n'analyse qu'en H1+M15, car le biais H4 n'était pas visible ;
- une seule ligne discrète est ajoutée au rapport d'Analyse : conforme / opposée / en conflit avec le signal affiché (règle §6.1 du moteur : un TF inférieur ne renverse jamais le biais supérieur — conflit signalé) ;
- cache 5 min par instrument, erreurs silencieuses : l'Analyse n'est jamais bloquée ni ralentie (calcul asynchrone après le rendu) ;
- le verdict alimente le champ `multi_timeframe_trend` du payload Agnes AI (second avis enrichi).

Tests : `tests/rentability-core.test.js` couvre le cœur pur (alignement, opposition, conflit de hiérarchie, NO_DATA).

## Agnes AI — phases 5 et 6 (cahier des charges v1.0)

| Module | Exigence | Réalisation |
|---|---|---|
| `agnes-performance.js` | Performance Analyst (§5.6) | Statistiques calculées par la plateforme à partir du journal réel (`computePerformance`, cœur pur testé) : winrate, profit factor, expectancy, drawdown, gains/pertes moyens, par instrument, par sens, par mois. Aucune statistique inventée : trades clôturés sans P&L exclus et comptés, positions ouvertes non comptées, timeframe et conditions de marché signalés comme dimensions manquantes (jamais supposés). Le bouton refuse de lancer l'analyse sans trade clôturé chiffré. |
| `agnes-workbench.js` | Strategy Researcher (§5.4) | Payload = règles DÉTERMINISTES du moteur (`rules_editable: false`) + résultats mesurés + verdict walk-forward s'il existe. Le prompt exige : ambiguïtés, risques de surapprentissage, hypothèses assorties d'un protocole de validation (jeu figé + walk-forward ≥ 100 trades OOS). Aucune hypothèse n'est appliquée au moteur par l'interface. |
| `agnes-workbench.js` | Code Auditor (§5.5) | Outil développeur dans l'onglet Agnes AI : code collé (Python, JavaScript, MQL5, SQL), plafonné à 8 000 caractères, envoyé avec le prompt SYSTEM_CODE. Sortie = observations/suggestions uniquement — Agnes ne modifie jamais les fichiers de production (§16). |
| `agnes-engine.js` | — | Nouvelle requête générique `request(kind, …)` : même chemin de validation (schéma §7), d'enregistrement (§12) et de non-blocage (§6) pour tous les modules ; le Signal Auditor l'utilise désormais aussi. Types d'analyses distingués dans l'historique. |

Sécurité inchangée : clé hors code, HTTPS imposé, validation entrée/sortie, anti-injection de prompts (les payloads sont des données sérialisées, jamais des instructions), plafonds quotidiens et cache appliqués à tous les nouveaux appels.

Limites : le Strategy Researcher ne voit que ce qui lui est transmis (réglages courants + statistiques du journal + dernier verdict walk-forward s'il a été exécuté dans la session) ; le Code Auditor relit le code fourni, pas le dépôt entier.

## Garde-fou d'envoi Telegram + correction du gel multi-TF

**Envoi Telegram conditionné (à la demande)** : par défaut, un signal n'est plus envoyé si la corrélation le **contredit** explicitement (`status: 'contredit'`) ou si Agnes le rejette (`assessment` CRITICAL ou INSUFFICIENT_DATA). MIXED + REVIEW_REQUIRED reste envoyé, conformément à l'exemple §9 du cahier des charges. Réglage : case « Bloquer l'envoi Telegram… » de l'onglet Agnes AI (`gateTelegram`, actif par défaut). **Jamais bloquant (§6)** : corrélation sans référence (indices synthétiques, `na`), Agnes sans clé, en erreur ou trop lente (délai max 45 s) → le flux historique reprend normalement. Un signal bloqué ne quitte pas l'application : toast + notification + enregistrement du motif.

**Correction — gel multi-TF du walk-forward** : la carte passait un tableau de timeframes à `SMC_DATASET.freeze()` (qui gèle un TF par appel), produisant une clé invalide (`sym|H4,H1,M5`) et l'erreur « jeu de données insuffisant » au lancement. Désormais : gel TF par TF, et le bouton « Lancer le walk-forward » gèle automatiquement les séries manquantes avant de calculer, avec message d'erreur explicite si le gel échoue (instrument ou connexion Deriv).

Tests : 24/24 (`verdictAllows` pur, wrapper `sigToJournal` bloqué/autorisé selon le verdict de corrélation et le réglage).

## Cascade 3 styles — Tendance de fond → Intraday → Scalping

**Logique** : `smc-cascade.js` rejoue automatiquement le même instrument dans les trois styles, dans l'Analyse comme dans le Backtest, avec migration du plus large au plus fin : Tendance de fond (D1+H4+H1) → Intraday (H1+M15) → Scalping (H1+M15+M5). Les bougies sont chargées **une seule fois par TF** et partagées entre les styles (pas de triple téléchargement, respect du quota Deriv).

**Dédoublonnage avant affichage** (`dedupeSignals`, cœur pur testé) : un même setup détecté par plusieurs styles (entrées à ±0,5 % du prix) est fusionné — styles listés, niveaux du meilleur R/R conservés, confiance maximale ; badge « ✅ confirmé (n styles) ». Les signaux **opposés** détectés au même niveau (conflit entre styles) sont **tous éliminés** : seuls les setups sans contradiction passent.

**Envoi Telegram conditionné** : seul un setup dédoublonné est envoyé, et uniquement si la corrélation ne le contredit pas ET si le garde-fou IA (`AGNES_ENGINE.verdictAllows`) l'autorise — jamais CRITICAL ni INSUFFICIENT_DATA (§6-§9 du cahier des charges). Le message indique explicitement le **type de trade** : Tendance de fond / Intraday / Scalping (ou la combinaison), avec mention « setup confirmé » quand plusieurs styles l'ont détecté. Rappels : Agnes indisponible ou lente (45 s max) ne bloque que l'envoi, jamais l'analyse (§6) ; aucun appel API inutile — un signal dédoublonné = au plus un audit.

**Backtest cascade** : carte « 🌐 Cascade 3 styles » dans l'onglet Backtest, réutilise les paramètres du backtest (instrument, bougies, confiance, R/R, balance, risque) et le moteur `simulateMTF` (mode d'entrée « edge », coûts de `SMC_COSTS`). Compare les trades entre styles (même sens, entrées à ±2 h) et liste les setups confirmés par au moins 2 styles, avec résumé par style (trades, WR, R total, PF, balance finale). Un setup « confirmé » n'est pas une garantie : la preuve de rentabilité reste la validation walk-forward hors échantillon.

**Non-régression** : l'exécution est un wrapper de `renderReport` (chaîné après la confluence multi-TF en arrière-plan) ; le dashboard multi-TF reste en sommeil. Aucune fonction existante modifiée (§16). Tests : 34/34 (`dedupeSignals`, `dedupeBacktest`, `typeText`, styles, garde-fou `verdictAllows`).

**Mise à jour — D1 ajouté à la tendance de fond** : le style « Tendance de fond » couvre désormais **D1 + H4 + H1** (nouveau mode de pondération `d1h4h1` : D1 50 %, H4 30 %, H1 20 % — la direction du D1 prédomine, un H1 contradictoire seul ne renverse pas le biais). Entrée/SL/TP toujours calculés sur le TF le plus fin du style (H1). Le backtest cascade charge aussi le D1 une seule fois. Test dédié sur la pondération.

**Correction majeure — « données insuffisantes » de la cascade** : `getCandles` et `tgCfg` sont déclarés avec `const` dans le script inline d'`index.html` — en JavaScript, une `const` de niveau global existe dans l'environnement lexical mais **pas comme propriété de `window`**. Les modules qui y accédaient via `window.…` échouaient donc silencieusement : cascade (aucune bougie → « données insuffisantes » sur tous les styles), confluence multi-TF en arrière-plan (`smc-mtf-bg`, renvoyait `null`), gel des données du walk-forward (`smc-dataset`) et vérification Telegram d'Agnes (`agnes-engine`). Correction : exposition explicite `window.getCandles` / `window.tgCfg` dans le script inline + erreur explicite dans la cascade si le moteur de données est absent + test anti-régression source-level.

## Audit stratégique SMC (2026-12-18)

Audit complet du moteur (structure, OB, FVG, sweeps, premium/discount, entrée/SL/TP) — rapport détaillé dans **`AUDIT-STRATEGIE-SMC.md`**. Corrections : TP de liquidité (bug objet/nombre — le TP était toujours 2R et dépassait parfois la liquidité proche), FVG actifs (filtre inversé : les gaps comblés étaient gardés, les actifs jetés — impact aussi sur l'entrée FVG), sweep le plus récent avec mèche du niveau balayé. Tests : 42/42.

## Onglet Agnes AI — boot jamais appelé (ordre de chargement des scripts)

**Cause racine** : `agnes-engine.js` (chargé avant `agnes-ui.js`) appelle `W.AGNES_UI.boot()` au chargement du module, mais `AGNES_UI` n'existe pas encore à ce moment — l'appel était silencieusement perdu **depuis toujours** : le panneau `p-agnes`, le bouton de navigation 🤖 et la carte second avis n'étaient jamais injectés, d'où un onglet IA invisible dans le navigateur.

**Correction** : auto-démarrage idempotent de `boot()` à la fin de `agnes-ui.js` (après l'exposition de `W.AGNES_UI`). Idempotence garantie : `injectPanel` repère un éventuel `p-agnes` déjà présent avant d'injecter.

**Durcissement cascade** : le câblage du bouton de backtest cascade est blindé (`if (btn && !btn.dataset.cascadeWired)`) — un bouton manquant ne fait plus avorter l'installation du module.

**Test de démarrage** (`tests/boot-smoke.test.js`) : charge l'application entière (script inline + tous les modules, dans l'ordre réel de la page) dans un DOM simulé, déclenche DOMContentLoaded, et asserte que `AGNES_UI`/`AGNES_ENGINE`/`SMC_CASCADE` sont exposés, que `window.getCandles`/`window.tgCfg` existent, et que le panneau `p-agnes`, le bouton de nav 🤖 et la carte `agn-signal-card` sont bien injectés. Toute disparition future d'un onglet ou d'une carte fera échouer ce test.

## Suppression complète de MT5 (flux 100 % manuel)

**Décision** : tout ce qui reliait l'application à MetaTrader 5 est retiré. L'application ne passe plus aucun ordre et ne se connecte plus à aucun broker : le flux est **signal → Telegram (validation OUI/NON humaine) → enregistrement dans le journal → suivi des bougies par `smc-track.js`**. La prise de position reste une décision humaine, passée à la main chez le broker ; l'application ne fait qu'analyser, alerter et suivre.

**Modules supprimés** : `mt5-link.js`, `mt5-link-init.js` (pont tunnel + clé API), `smc-reconcile.js` (réconciliation journal↔serveur MT5), `smc-procmetrics.js` (métriques d'exécution serveur). Le service worker, `index.html` et tous les modules applicatifs ne référencent plus MT5 (vérifié par grep, 0 occurrence hors documentation historique).

**Flux Telegram repensé** :
- `tgSendSignal` (enrobée par `smc-riskguard.js`) reste la seule porte d'envoi ; le garde-fou drawdown est désormais calculé **depuis le journal** (`journalAccount()` : capital de référence + P&L réalisé + flottant estimé du suivi), plus aucune dépendance à un solde serveur ;
- réponse OUI → `tgAskRiskMode` (smc-track.js) : enregistrement dans le journal + message « Place-la à la main chez ton broker » — jamais d'ordre ;
- réponse NON / expiration → entrée « signal (non tradé) ».

**Garde-fous conservés et renforcés** : drawdown total avec haut de compte (halt + reset manuel uniquement), refus des signaux qui doublent une exposition corrélée, calculateur de risque = TradeCalc seul (sources Deriv/Welltrade). Le verdict de corrélation transite par les entrées du journal (aucune perte).

**Tests** : 44/44 — les tests `SMC_RECONCILE` et `SMC_PROCMETRICS` (modules supprimés) sont remplacés par des tests du journal honnête (`record`, `sigToJournal`, anti-doublon, jamais de position `open` automatique) et du garde-fou journal-based (drawdown, `wrapTgSendSignal` qui bloque pendant l'arrêt).

**Limite honnête** : la suppression de MT5 ne change rien à la performance de la stratégie — le seul indicateur de rentabilité qui vaille reste le walk-forward hors échantillon (OOS).

## Rapport de validation walk-forward (OOS · 3 styles) en un clic

**Objectif** : la seule preuve de rentabilité qui vaille est un verdict hors échantillon (OOS). Nouvelle carte **« 📋 Rapport de validation (OOS · 3 styles) »** dans l'onglet Backtest (`smc-wf-report.js`) : pour chaque instrument indiqué, elle gèle une fois les TF nécessaires (D1, H4, H1, M15, M5 — bougie ouverte exclue), enchaîne le walk-forward IS/OOS de `smc-walkforward.js` sur les **3 styles de la cascade** (Tendance de fond D1+H4+H1, Intraday H1+M15, Scalping H1+M15+M5), puis produit :
- un tableau de synthèse : par style, trades OOS / total R / réussite, avec verdict ✅ (edge OOS positif, ≥ 100 trades), ⚠️ (données insuffisantes — aucun verdict), ❌ (aucun edge) ou ⛔ (erreur de données) ;
- un verdict global par instrument (meilleur style positif, sinon insuffisant, sinon aucun edge) ;
- le détail par fenêtre OOS (repliable) et l'export JSON du rapport complet (daté, rejouable).

**Changements associés** : `smc-walkforward.js` accepte désormais le mode `d1h4h1` (TF_OF + option dans le sélecteur de la carte walk-forward existante) ; progression affichée instrument par instrument (le rapport peut prendre plusieurs minutes).

**Règle d'honnêteté** (identique au walk-forward) : sous 100 trades OOS cumulés, aucun verdict de rentabilité n'est affiché. Un edge OOS positif reste exploratoire et porte sur le jeu figé du moment : mettre le jeu de données à jour et relancer avant toute décision.

**Tests** : 48/48 — nouveau `tests/wf-report.test.js` : `SMC_WF.run` en mode `d1h4h1` (séquences D1/H4/H1 transmises au moteur), `cellVerdict` (erreur/insuffisant/pass/fail), `summarize` (verdict global par instrument, meilleur style par total R, précédence insuffisant, comptages).

## Agnes AI — enrichissement : journal dimensionné, contexte cascade, audit walk-forward

**Objectif** : rendre le second avis plus utile en lui donnant les données qui manquaient (PROMPT_VERSION 1.2).

**1. Journal dimensionné (`smc-journal-honest.js`)** — chaque entrée enregistre désormais `style` (label du style cascade ou déduit du sélecteur multi-TF), `tf` (mode multi-TF), `session` (Asie/Londres/Londres·New York/New York/Fin de journée, déduite de l'heure UTC) et `hourUtc`. Le Performance Analyst (`agnes-performance.js`) exploite ces dimensions : agrégations `byStyle`, `byTimeframe`, `bySession`, `byHourUtc` — la note « dimension non analysable » n'est ajoutée que si le journal ne porte vraiment pas la donnée (jamais devinée).

**2. Contexte cascade dans l'audit des signaux (`agnes-engine.js`, `smc-cascade.js`)** — le payload d'audit contient une section `cascade_context` : styles concernés (libellés), libellé principal, nombre de styles confirmés. Un setup confirmé par 3 styles n'est plus audité comme un signal isolé. Le wrapper `sigToJournal` transmet aussi le style/tf du signal au moteur.

**3. Audit du rapport de validation OOS (`agnes-engine.js`, `smc-wf-report.js`, `agnes-prompts.js`)** — nouveau prompt `SYSTEM_WF` dédié : Agnes lit le rapport walk-forward (résumé par instrument × style + configuration) et recherche les signes de sur-ajustement (espérance portée par une seule fenêtre, incohérences entre fenêtres, un seul mode d'entrée gagnant, échantillons trop petits, drawdown OOS). Bouton « 🤖 Faire auditer par Agnes » dans la carte du rapport, actif seulement si une clé est configurée et le plafond quotidien non atteint ; délai max 45 s ; avis consultatif affiché sous le rapport — **n'influence aucun verdict de la plateforme**.

**Honnêteté** : ces enrichissements rendent Agnes mieux informée, pas prédictive. La scorecard rétroactive (mesurer si les blocages d'Agnes ont été profitables) reste à faire et serait le prochain chantier le plus utile.

**Tests** : 53/53 — nouveaux : payload `cascade_context` (présent en cascade, absent sinon), payload walk-forward structuré et assaini, prompt `SYSTEM_WF` + version 1.2, dimensions style/tf/session/heure du journal et du Performance Analyst.

## Agnes AI — Coach d'exécution (SL/TP/BE) + Scorecard du filtre

**Objectif** : deux chantiers complémentaires — (1) mesurer si le garde-fou Agnes/corrélation sert à quelque chose, (2) faire apprendre à Agnes ce que le journal enregistre des décisions réelles (stops, take profits, break-even).

**1. Scorecard (`smc-agnes-scorecard.js`)** — chaque signal bloqué par le garde-fou (Agnes `CRITICAL`/`INSUFFICIENT_DATA` ou corrélation contredite, via le hook dans `AGNES_ENGINE.blockSignal`) est enregistré comme **trade fantôme** et rejoué sur les bougies suivantes (`evaluateGhost`) : entrée au toucher, sortie au premier niveau touché, **replay pessimiste** (SL et TP dans la même bougie = perte, règle identique au backtest). Carte « 📊 Scorecard » dans l'onglet Agnes : signaux bloqués, évalués, en attente, réussite des fantômes, total R « si pris », verdict par motif de blocage. **Aucun verdict sous 20 fantômes évalués** ; la scorecard mesure une tendance, pas une causalité (limite affichée).

**2. Coach (`agnes-coach.js`)** — nouveau payload d'apprentissage calculé **exclusivement depuis le journal** (`buildLearningPayload`, pur et testé) : répartition des résultats (tp/sl/be/timeout/cancel), R réalisé vs R planifié, pertes au-delà de −1 R (slippage/gap), TP pris avant le plan, sorties à BE (moved/not moved, échantillon gardé), sorties manuelles, signaux jamais déclenchés, agrégations par style/instrument/session/heure/confiance — toute dimension sous **100 trades** est marquée `insufficient` et ne donne lieu à aucune conclusion. Le prompt `SYSTEM_COACH` (PROMPT_VERSION 1.3) impose le classement explicite **AMÉLIORER / CHANGER / NE PAS TOUCHER**, chaque recommandation assortie de la statistique qui la fonde, l'interdiction d'inventer des chiffres, le respect de la limite MAE/MFE (le journal ne mesure pas l'excursion maximale : impossible de conclure qu'un stop était « trop serré » au-delà du résultat), et l'exigence de revalidation walk-forward avant tout changement de SL/TP/BE. Carte « 🎓 Coach Agnes » dans l'onglet Agnes.

**Honnêteté** : avec 5 100 trades l'échantillon est réel, mais Agnes reste descriptive — elle classe ce que tes données montrent, elle ne garantit rien ; toute recommandation de changement doit repasser par le rapport de validation OOS. La scorecard évalue les blocages **à venir** (et ceux enregistrés à partir de maintenant) : elle ne peut pas rejouer rétroactivement les signaux bloqués avant son installation.

**Tests** : 58/58 — nouveaux (`tests/agnes-learning.test.js`) : payload du Coach (résultats, BE insuffisant signalé, pertes > −1 R, TP anticipés, sorties manuelles, dimensions style), refus honnête sans données, replay fantôme (TP/SL/double touch pessimiste/vente/pending), verdicts de scorecard (échantillon insuffisant, trop strict / a évité des pertes, motifs), `recordBlocked` strict.

## Journal : type de trade obligatoire + rapport narratif par style

**1. Type de trade explicite (`smc-journal-honest.js`, `smc-track.js`, `index.html`)** — toute position validée porte désormais son type : `SMC_JOURNAL.typeOf(s)` (centralisé : style explicite > libellés des styles cascade > sélecteur multi-TF courant) alimente `journalAdd` ET `recordFromSignal` — les positions en attente, ouvertes et clôturées affichent un badge coloré (Tendance de fond / Intraday / Scalping) dans les quatre listes du journal. Anciennes entrées : complétées depuis le `tf` quand c'est un mode multi-TF non ambigu (jamais inventé au-delà — un `tf: 'M15'` isolé reste sans type).

**2. Rapport narratif (`smc-journal-report.js`)** — carte « 🧾 Rapport du journal » en tête de l'onglet Journal, recalculée à chaque rendu : un texte narratif (gabarits rotatifs pour varier le ton) qui nomme les paires/indices qui performent le mieux et le moins bien **par style**, chiffres réels à l'appui, plus un verdict « ton terrain de jeu » (meilleur style). Honnêteté : calculé exclusivement depuis `smc_trades` ; sous 100 trades pour un couple style×instrument, la phrase signale « échantillon insuffisant » au lieu de conclure ; statistique descriptive — ni prédiction, ni garantie (rappel affiché).

**Tests** : 62/62 — nouveaux (`tests/journal-report.test.js`) : `buildReport` (star/maillon faible par style, seuil 100), narrative (noms cités, insuffisant signalé, rappel walk-forward, journal vide = message honnête), `typeOf` (priorités et repli), backfill (mode multi-TF complété, tf ambigu jamais inventé).

## Audit de chargement des mises à jour

**Constat utilisateur** : après déploiement, impression que les mises à jour « ne chargeaient pas » — warnings et comportements déroutants au démarrage de la page.

**Méthode** : script d'audit hors dépôt qui charge l'inline + les 16 modules dans l'ordre réel de la page dans un DOM simulé, puis vérifie : erreurs de chargement, messages console, ids référencés introuvables, globals manquants, modules installés.

**Problème réel trouvé et corrigé** : le module `smc-mtf-backtest.js` — un kill-switch historique d'une époque où l'ancien simulateur était jugé non représentatif — était encore chargé. Il n'exposait que `SMC_MTF_BT.available=false` et écrivait à **chaque chargement** : `[SMC] backtest multi-timeframe désactivé : simulateur non représentatif` — un warning alarmant qui laissait croire que quelque chose était cassé, alors que le vrai moteur (`smc-backtest-mtf.js`, avec coûts, `simulateMTF`, diagnostic) tournait normalement depuis longtemps. Supprimé : le fichier, son tag script, et le code mort qui le référençait dans le dashboard multi-TF dormantes (bouton « Backtest des 3 stratégies », carte, fonctions `mtfBacktest`/`initMtfBt` — inaccessibles puisque le bouton de navigation de ce dashboard a été retiré, et inopérants sans leur moteur).

**Faux positifs écartés (vérifiés, rien à corriger)** : les ids `corr-card`, `track-card`, `p-agnes`, `journal-report-card`, `mtf-bg` sont créés dynamiquement par leurs modules (`card.id = '…'`) ; `SMC_FIXES` n'a jamais exposé ce nom (il installe `window.checkSetup`, `DUP_MS`, `window.__SMC_FIXES__`) ; `devicePixelRatio` et `Element.after` existent dans un vrai navigateur.

**Résultat après correction** : chargement 100 % silencieux — zéro erreur, zéro warning, tous les modules installés, tous les globals présents.

**Rappel** : si une page déployée semble ancienne, faire Ctrl+Shift+R (le service worker est network-first, mais le cache navigateur peut servir une vieille copie).

**Tests** : 62/62.

## Cascade : un seul message Telegram avec les niveaux

**Constat** : la cascade envoyait deux messages séparés — un en-tête « 📡 CASCADE — … · Type : … » puis le signal complet (entrée/SL/TP). Si le second échouait (erreur de parse Markdown côté Telegram, par exemple un caractère spécial dans le texte de corrélation), il ne restait que l'en-tête sans les niveaux.

**Correction** : `tgSendSignal(s, source, head)` accepte désormais un en-tête optionnel fusionné au message du signal ; la cascade l'utilise et n'envoie plus qu'**un seul message** contenant le type de trade + entrée + SL + TP + R/R + le clavier OUI/NON. Les autres appelants (analyse, journal) ne sont pas affectés (paramètre optionnel) ; le wrapper risque-guard transfère tous les arguments.

**Tests** : 62/62.

## Onglet 📸 Photos : lecture vision des graphiques

**Demande** : un onglet qui reçoit des photos de graphiques (plusieurs timeframes) et sort entrée / SL / TP comme l'onglet Analyse.

**Implémentation** (`agnes-vision.js`, `agnes-client.js`, `index.html`) :
- `agnes-client.callChat` accepte `opts.images` (data URLs) : le message user devient un contenu multimodal OpenAI-socle (`text` + `image_url`). Cache désactivé pour les appels vision (l'image n'entre pas dans la clé).
- `AGNES_VISION.normalizeVision` (pur, testé) : parse souple du JSON, signalborné à ACHAT/VENTE/ATTENDRE, niveaux obligatoirement numériques et positifs pour un signal directionnel (sinon refus honnête), confiance bornée 0-100, R/R recalculé localement depuis en/sl/tp.
- `AGNES_VISION.mergeVisionResults` (pur, testé) : le biais vient du TF le plus élevé qui tranche, les niveaux du TF le plus fin d'accord ; tout désaccord entre TF → ATTENDRE avec motif (jamais de signal contradictoire).
- Onglet « 📸 Photos » (nav + section `p-photos`) : upload multiple, choix de TF par image, analyse (1 requête IA par image), résultat consolidé + détail par image ; boutons Telegram (`tgSendSignal(s,'vision',head)`) et enregistrement journal (`SMC_TRACK.recordFromSignal`).

**Honnêteté (obligatoire)** : la vision IA lit des **pixels**, pas les bougies — ce n'est pas le moteur SMC calculé. Le prompt impose de refuser les images sans axe de prix exploitable (`readable:false`) au lieu d'inventer des niveaux. Résultat indicatif, jamais une garantie ; la référence reste l'analyse calculée. Requiert un modèle vision (ex. `gemini-2.0-flash`) ; les modèles texte-only renverront une erreur d'API explicite.

**Rendu Cascade corrigé** au passage : chaque setup retenu est désormais une carte lisible (direction + badges de style colorés + badge « confirmé (n styles) » + grille Entrée/SL/TP/R/R comme le journal + statut d'envoi), le détail par style est repliable (`<details>`).

**Tests** : 71/71 — nouveaux (`tests/vision.test.js`, 9) : normalisation (payload valide, JSON fence, signal invalide, image inexploitable, niveaux absents, chaîne illisible), fusion multi-TF (biais élevé + niveaux fin d'accord, conflit → ATTENDRE, rien d'exploitable, trois TF d'accord).

## 📸 Photos : détection automatique du timeframe

**Demande** : l'application doit identifier elle-même le timeframe des photos envoyées.

**Implémentation** (`agnes-vision.js`) : le modèle vision doit désormais lire le timeframe affiché sur le graphique (en-tête « 1D », « 4H », « 1h », « 15m », « 5m »…) et le rapporter dans le champ `tf` du JSON. `AGNES_VISION.normTf` (pur, testé) convertit les formats courants vers D1/H4/H1/M15/M5 ; formats inconnus (semainier « W1 », « ? », vide) → non détecté. Priorité : TF **lu sur l'image** > TF choisi par l'utilisateur > inconnu (affiché comme tel). Le sélecteur par image devient « Auto (détecté) » par défaut, conservé comme override. La fusion multi-TF utilise le TF détecté ; une image sans TF détectable reste exploitable (rang 0) mais sa source est affichée honnêtement sur la carte.

**Tests** : 75/75 — 4 nouveaux : conversions `normTf`, TF détecté prioritaire sur le choix, repli sur le choix puis « inconnu », fusion avec sources mixtes.

## IA : sélection automatique du modèle + repli en chaîne

**Demande** : le modèle doit être choisi par l'application et, si un modèle ne répond pas, un autre doit répondre (surtout en cascade et pour l'onglet Photos).

**Implémentation** (`agnes-config.js`, `agnes-client.js`, `agnes-ui.js`) :
- `AGNES_CONFIG.MODEL_CHAINS` : chaîne ordonnée de modèles par fournisseur, chaque entrée étant marquée `vision:true` ou non (offres gratuites à vérifier côté éditeur — disponibilité et quotas évoluent). Défaut Gemini porté de `gemini-2.0-flash` à `gemini-2.5-flash` (des sources signalent l'arrêt de 2.0 Flash en 2026).
- `AGNES_CONFIG.chainFor(provider, 'text'|'vision')` : la chaîne filtrée pour la tâche — les appels images n'essaient que des modèles vision.
- `agnes-client.callChat` : essaie le modèle configuré, puis enchaîne la chaîne sur erreurs **réessayables** (404 modèle retiré, 429 quota, timeout, réseau, 5xx, réponse vide). Une erreur **AUTH (401/403)** arrête tout — inutile d'essayer d'autres modèles avec une clé invalide. Pas de relance du même modèle. Résultat annoté `attemptsTried` / `fallbackUsed` / modèle réellement utilisé.
- `autoModel` (défaut **activé**) : l'application choisit ; désactivable par case à cocher dans Réglages → IA (« Modèle choisi par l'application »), qui coupe alors tout repli. L'état affiche la chaîne de repli.
- La cascade, le Coach, la scorecard et l'onglet Photos passent tous par `callChat` : ils héritent du repli sans modification.

**Honnêteté** : le repli reste chez le fournisseur configuré (une seule clé API est stockée) ; un repli multi-fournisseurs exigerait plusieurs clés. Les chaînes reflètent des informations tierces susceptibles d'évoluer — une erreur 404 sur un modèle retiré est justement le cas que le repli absorbe.

**Tests** : 81/81 — nouveaux (`tests/model-fallback.test.js`, 6) : chaînes par fournisseur (vision filtrée, texte complet, fournisseur sans vision, inconnu), repli 404 → modèle suivant (avec `fallbackUsed` et modèle servi), pas de repli si autoModel désactivé, AUTH sans nouvel essai, appel vision → chaîne vision, épuisement total → erreur honnête.

## OpenRouter : chaînes vérifiées par tests réels (clé utilisateur, 2026-12-19)

**Méthode** : clé OpenRouter fournie par l'utilisateur et testée depuis le sandbox (clé jamais écrite dans le dépôt, effacée du sandbox après test). Catalogue `/models` + appels `chat/completions` réels, dont un appel vision avec le format exact du client (`image_url` data-URL) et une image de chandeliers générée pour l'occasion.

**Constats** :
- L'ancien modèle de la chaîne `meta-llama/llama-3.3-70b-instruct:free` a **disparu** du catalogue d'OpenRouter — l'app aurait échoué sans le repli.
- Texte gratuits **vérifiés PASS** : `openrouter/free` (routeur), `nvidia/nemotron-3.5-lightning:free`, `nvidia/nemotron-3-ultra-550b-a55b:free`.
- Vision gratuit **vérifié PASS** : `google/gemma-4-26b-a4b-it:free` — lecture réelle de l'image de chandeliers (« graphique financier de type chandeliers japonais »). Les autres vision gratuits listés (`google/gemma-4-31b-it:free`, `nvidia/nemotron-3.5-super-vl:free`, nemotron-omni) existent mais étaient saturés au moment du test (429 amont Google / 503 Nvidia — temporaires).

**Changement** : `MODEL_CHAINS.openrouter` mis à jour (texte : routeur + 2 Nemotron ; vision : Gemma 4 ×2 + Nemotron VL), défaut du fournisseur porté à `openrouter/free`. Les quotas gratuits d'OpenRouter sont serrés (requêtes/minute et par jour) — les 429 sont précisément le cas que le repli en chaîne absorbe, et le plafond d'appels de l'app reste applicable.

**Tests** : 81/81.

## IA : détection automatique du fournisseur d'après la clé

**Constat** : une clé OpenRouter (`sk-or-…`) collée alors que le fournisseur stocké était un autre service partait vers la mauvaise base URL → 401 AUTH, et le repli s'arrête (par design : inutile d'essayer d'autres modèles avec une clé invalide).

**Correction** (`agnes-ui.js`) : le préfixe de la clé déclenche la bascule automatique du fournisseur (`sk-or-` → OpenRouter, `gsk_` → Groq, `AIza` → Gemini), à la modification du champ et avant « Enregistrer » / « Tester la connexion ». Le message d'échec AUTH rappelle désormais la correspondance préfixe ↔ fournisseur. CORS vérifié depuis l'origine du site : OpenRouter répond `access-control-allow-origin: *` — les appels navigateur sont autorisés.

**Tests** : 81/81.

## 📸 Photos : fiabilité des analyses multi-images

**Constat** : 6 images envoyées → « aucune image exploitable ». Causes trouvées dans le code et corrigées :
1. **Anti-rafale non respecté entre les images** : l'appel IA impose un intervalle minimum (20 s par défaut) ; la boucle envoyait les images l'une après l'autre → les appels 2..n étaient refusés localement (RATE_LIMITED) avant même de partir. Corrigé : espacement effectif entre chaque image + réessai unique après attente si un appel est bloqué.
2. **Modèle texte essayé sur les appels images** : avec la sélection automatique, le modèle configuré (parfois texte) était tenté en premier sur chaque image — un appel gaspillé par image. Corrigé : un appel avec images essaie directement la chaîne vision du fournisseur (si elle existe).
3. **Photos pleine taille** : une photo de téléphone en data-URL pèse plusieurs Mo. Corrigé : réduction côté navigateur (canvas, 1600 px max, JPEG 0,85) avant envoi, sans échec bloquant si canvas est indisponible.

**Conséquence d'usage honnête** : avec l'espacement anti-rafale, analyser 6 images prend environ 2 minutes (progression affichée « 3/6 : … ») et consomme 6 appels du plafond journalier. Les échecs par image restent listés individuellement avec leur raison exacte.

**Tests** : 81/81 (test client mis à jour : appel vision = chaîne vision directement).

## Scan du marché en mode Cascade 3 styles

**Demande** : le scan automatique de l'onglet Analyse n'analysait qu'un seul réglage de timeframes par actif ; il doit désormais exécuter la cascade complète (Tendance de fond D1+H4+H1 → Intraday H1+M15 → Scalping H1+M15+M5) sur chaque actif scanné, avec les mêmes conditions de scan (portée marché/familles/sélection, intervalle, seuils confiance et R/R du panneau).

**Changement** :
- `smc-market.js` : nouvelle option `scanMode` (défaut `cascade`, « Classique » = ancien comportement conservé). En mode cascade, chaque actif passe par `SMC_CASCADE.analyze` (bougies chargées une fois par TF, dédoublonnage : doublons fusionnés avec styles listés + meilleurs niveaux, conflits de sens éliminés). Les setups dédoublonnés passent ensuite les garde-fous propres au scan : plancher de SL et filtre ATR identiques au mode classique. Les alertes validées entrent au journal **avec leur type de trade** (styles fusionnés) et partent sur Telegram via les **mêmes règles que la cascade** : corrélation non contredite + garde-fou IA (`verdictAllows`), message avec type de trade et mention « confirmé ».
- `smc-cascade.js` : `analyze(symbol, opts)` accepte des seuils explicites (`minRR`, `minConf`), un délai par TF, un plancher de SL et une fonction ATR (le scanner passe les siens, les champs de l'onglet Analyse restent le défaut) ; `sendIfValidated(sig, source)` paramètre la source (`scan` vs `cascade`) pour une traçabilité honnête au journal.
- `smc-market-ui.js` : sélecteur « Mode de scan » (Cascade 3 styles par défaut / Classique), le choix de timeframes n'apparaît qu'en mode Classique.

**Limite assumée** : la cascade charge 5 TF par actif (contre 2-3 avant) — un scan complet est plus lent ; la limite par scan du panneau reste le réglage qui contrôle la durée. Le plafond d'appels IA journalier s'applique : seuls les setups dédoublonnés et validés déclenchent un audit.

**Tests** : 88/88 (nouveau `tests/market-cascade.test.js` : mode par défaut, typage des alertes, garde-fous SL/ATR, bout-en-bout scanOnce cascade journalisé + envoyé via les règles de la cascade, refus plancher de SL non envoyé, mode classic intact).

## Journal : bouton « Valider et suivre » réparé (régression W is not defined)

**Constat** : cliquer sur « ✅ Valider et suivre » dans l'onglet Journal ne faisait rien — aucun toast, aucune position créée, erreur silencieuse dans la console : `ReferenceError: W is not defined`.

**Cause** : `smc-track.js:219` référençait `W.SMC_JOURNAL` alors que ce module n'a jamais défini de variable `W` (il utilise `window.` directement). Introduit avec le chantier « type de trade obligatoire » (PR #16) : dès qu'un signal était validé, `recordFromSignal` plantait avant de créer la position. Passage inaperçu des tests car aucune couverture n'appelait `recordFromSignal` au niveau module.

**Correction** : `W.` → `window.` sur la ligne fautive. Reproduction complète dans un harnais (inline + modules + appel de `jSendSignal`) : le signal passe bien de `signal` à `pending` après correction.

**Tests** : 84/84 — nouveaux (`tests/track-record.test.js`, 3) : création d'une position pending depuis un signal, style rempli depuis `SMC_JOURNAL.typeOf` (régression ciblée), transformation du signal d'origine sans doublon.

## Audit des boutons : le scan cascade ne tournait pas en production (correctif)

**Découverte (nouveau harnais de boutons)** : en testant les boutons de l'app entière avant déploiement, le harnais a révélé que `smc-market.js` et `smc-market-ui.js` (le « Marketplace Scanner ») ne sont **chargés nulle part** — ni par `index.html`, ni dynamiquement. Le chantier « Scan du marché en mode Cascade » (section ci-dessus) avait donc modifié un module jamais exécuté en production. Le vrai scan automatique de l'onglet Analyse est le scanner **inline** : bouton « Recherche automatique » (`an-scan-toggle`) → `anAutoCycle()` → `runBatchAnalysis()`, avec ses propres portées (un instrument / famille / sélection / tout le marché).

**Correctif** : le mode cascade est porté là où l'app l'exécute réellement :
- Nouveau sélecteur « Mode de scan » dans la carte Recherche automatique : **🌐 Cascade 3 styles** (défaut, mémorisé) ou Classique (timeframes du formulaire, comportement historique intact).
- En mode cascade, `runBatchAnalysis` passe par `SMC_CASCADE.analyze` (D1+H4+H1 / H1+M15 / H1+M15+M5, dédoublonnage, conflits éliminés) avec les seuils de l'onglet Analyse (R/R, confiance) ; chaque setup retenu est journalisé via `sigToJournal` (garde-fou Telegram + IA inchangés) avec son **type de trade**, et le tableau de résultats affiche un badge de style (mention ✅ si confirmé par plusieurs styles).
- `smc-market.js` / `smc-market-ui.js` restent en l'état (code non chargé) — suppression à décider séparément ; leurs tests unitaires restent verts.

**Process durable adopté** : `tests/helpers/app.js` charge l'application entière (inline + modules, ordre réel de la page) dans un DOM simulé avec données Deriv déterministes, et `tests/ui-buttons.test.js` simule de vrais clics — Analyser, Relancer la cascade, Démarrer/Arrêter la recherche auto, scan cascade + classique, rapport, Valider et suivre, Retirer — avec les traitements asynchrones menés à leur terme. Ce test est relancé avant chaque déploiement ; un bouton mort est désormais intercepté avant la mise en ligne (il aurait attrapé le bug du bouton Journal de la PR #26 et ce scan fantôme).

**Tests** : 98/98 (7 nouveaux tests de boutons ; `node --check` inline et modules verts).

## cTrader : cahier des charges enregistré (documentation seule)

**Décision** : le cahier des charges « Intégration Deriv cTrader Open API » (v1.0, 2026-12-20) est enregistré comme référence permanente du projet dans [`docs/CTRADER-SPEC.md`](docs/CTRADER-SPEC.md). Aucun changement au code de l'application : l'audit de compatibilité (Phase 1) précède tout développement, et l'application actuelle reste en paper trading tant que le connecteur n'est pas construit et validé.

**Points d'architecture à trancher plus tard** (notés dans le document) : hébergement du backend Python (le VPS, pas GitHub Pages), enregistrement de l'application chez Spotware, éligibilité cTrader du compte Deriv.
## Suivi automatique des setups validés (plus de validation manuelle)

**Demande** : un signal déjà validé par les conditions (seuils confiance/R-R, cascade 3 styles, moteur de décision, garde-fous Telegram/IA) ne doit pas exiger un clic humain de plus pour être suivi. Il entre **directement au journal** comme position suivie.

**Comportement** :
- Dès qu'un setup est validé — analyse simple, scan classique ou scan cascade — la position est enregistrée automatiquement comme **ordre limite** (`pending`) : le suivi sur bougies fermées la déclenche (`pending → open`) quand le marché touche l'entrée, puis gère break-even, TP et SL exactement comme une position validée à la main. « Direct si le marché l'autorise » : si l'entrée est touchable immédiatement, la position s'ouvre dès la première bougie suivante.
- **Anti-doublon** : pas de seconde position pour le même instrument / sens / niveau (±0,2 %) dans les 24 h — relancer le scan ou attendre le cycle suivant ne duplique rien.
- **Interrupteur** : case « Suivi auto » dans la carte Recherche automatique (cochée par défaut, mémorisé). Décochée, les setups validés reviennent à l'ancien comportement : simples signaux à valider soi-même (« ✅ Valider et suivre » reste disponible dans les deux cas).
- Le bouton manuel et la validation Telegram restent fonctionnels ; la notification « Suivi auto » signale chaque position enregistrée.

**Honnêteté** : ces positions sont du **paper trading** (journal simulé, capital de référence `smc_paper_cap`) — aucun ordre réel n'est envoyé chez le broker. La conversion `pending → open` suit les bougies du flux de données ; une position en attente non déclenchée est annulée après 24 h (R = 0).

**Tests** : 101/101 (3 nouveaux tests de boutons : création automatique sans clic, anti-doublon au second cycle, interrupteur décoché = validation manuelle).

## Walk-forward : sélection des instruments comme le backtest + cascade 3 styles

**Demande** : le champ « Instruments (séparés par des virgules) » du Walk-forward devait ressembler aux paramètres du backtest (Mode + Instrument), pour faciliter une validation honnête avec les cascades.

**Changement** (`smc-walkforward.js`) :
- Le champ texte à virgules est remplacé par la même sélection que le backtest : **Mode** (Individuel / Famille / Groupe) avec liste déroulante d'instruments (mêmes familles, même catalogue), sélecteur de famille et cases à cocher « Groupe » avec compteur et Tout cocher/décocher. L'instrument du backtest préremplit le Walk-forward.
- Nouvelle combinaison **🌐 Cascade 3 styles** (par défaut) : gèle les 5 TF (D1, H4, H1, M15, M5) et rejoue le walk-forward pour Tendance de fond (D1+H4+H1), Intraday (H1+M15) et Scalping (H1+M15+M5) sur le même jeu figé. Résultats : un verdict **par style** (badge de style sur chaque carte) + résumé « Cascade — X/3 style(s) validé(s) hors échantillon » par instrument. La règle d'honnêteté est inchangée : sous 100 trades OOS par style, pas de verdict.
- Les anciennes combinaisons (D1+H4+H1, H4+H1, H1+M15, H1+M15+M5, H4+H1+M5) restent disponibles ; export/import du jeu figé inchangés.
- Défauts défensifs : sélection vide et combinaison inconnue retombent sur Individuel / Cascade (vérifié par le harnais, qui ne simule pas les options sélectionnées du HTML).

**Tests** : 102/102 (nouveau test de bout en bout dans le harnais de boutons : sélecteurs remplis comme le backtest, clic « Lancer le walk-forward » en cascade → verdicts par style affichés sans erreur). *Correction du registre : le total annoncé à la fusion de cette section était 102, pas 105 — erreur de compte rectifiée ici.*

## Chantier Phase 2 cTrader — connecteur Python en lecture

**Changement** : création de `backend/` (connecteur cTrader Open API, mono-utilisateur). Le backend
n'est PAS servi par GitHub Pages : il s'exécutera sur le VPS de l'utilisateur uniquement.

**Sécurité** :
- Aucun secret dans le dépôt : `.env.example` seul est commité ; `backend/.gitignore` exclut `.env`,
  `__pycache__/`, `*.pyc`.
- CLIENT_SECRET et jetons OAuth vivent uniquement dans `backend/.env` sur le VPS.
- Garde-fou live : `CTRADER_ENV=live` est refusé tant que `SMC_ALLOW_LIVE=I_UNDERSTAND_REAL_MONEY`
  n'est pas posé explicitement (testé : `tests/test_config.py`).
- Séparation démo/réel : en démo, tout compte marqué réel renvoyé par l'API est signalé et ignoré.
- OAuth : le secret ne figure jamais dans l'URL d'autorisation (testé) ; le code (valide ~1 min)
  est échangé côté serveur.
- Limites de débit officielles (50 req/s général, 5 req/s historique) encadrées par un limiteur
  à fenêtre glissante.
- Note d'environnement : le SDK épingle `pyOpenSSL==24.1.0`, incompatible avec `cryptography`
  récent ; `requirements.txt` force un couple cohérent (`pyopenssl>=26`, `cryptography>=44`,
  vérifié en sandbox).

**Tests** : 15 tests Python (`cd backend && python3 -m unittest discover tests -v`) + 102/102 tests
Node du frontend (le frontend n'est pas modifié dans ce chantier).

## Chantier Phases 3-4 cTrader — Market Data + Risk Engine

**Changement** : `backend/ctrader/market_data.py` (conversions prix/OHLC/fenêtres) et
`backend/engine/risk.py` (calcul de volume selon le risque choisi). Modules purs, aucun réseau.

**Sécurité** :
- Le Risk Engine n'augmente jamais le risque : arrondi au pas de volume vers le bas, refus motivé
  si le volume minimal du broker dépasse le risque autorisé (règle §9.3 du cahier des charges,
  testée).
- Les spécifications de symboles doivent venir du compte cTrader réel (proto SymbolById), jamais de
  valeurs codées en dur (le type `SymbolSpec` est à alimenter par le connecteur).
- Le contrôle de marge reste à brancher en Phase 5 avec les données réelles du compte ; aucun ordre
  n'est envoyable à ce stade.

**Tests** : 29 tests Python verts, 102/102 tests Node du frontend (frontend non modifié).

## Chantier Phase 5 cTrader — fondations d'exécution (parties pures)

**Changement** : `backend/engine/orders.py` (validateur de signaux, machine à états
d'exécution, anti-doublon par clientOrderId). Aucun réseau, aucun ordre envoyable.

**Sécurité** :
- Le SL du mauvais côté du prix ou une distance inférieure au minimum broker est refusé
  avant tout envoi (règle §9.3, testée).
- Un ordre ne peut pas être marqué « position ouverte » avant la confirmation d'exécution
  du backend cTrader (testé).
- Anti-doublon : un signal validé ne peut produire qu'un seul clientOrderId ; toute
  tentative de second envoi lève DOUBLON_BLOQUE (testé) — protège contre le double-clic
  sur la validation et contre le renvoi après perte de réponse.
- Les ordres incertains vont en file de réconciliation, jamais en renvoi aveugle (testé).
- Kill Switch et confirmations Telegram restent à implémenter (Phases 7-8) ; l'envoi
  d'ordres réel reste bloqué par la configuration (SMC_ALLOW_LIVE + activation Spotware).

**Tests** : 46 tests Python verts, 102/102 tests Node du frontend (frontend non modifié).

## Chantier Calculateur en arrière-plan

**Changement** : l'onglet « 🧮 Calculateur » est retiré de la navigation ; le moteur de calcul
de position (TradeCalc) reste chargé et passe en arrière-plan.

**Sécurité** :
- Le calcul se déclenche automatiquement quand un signal validé entre au journal (suivi auto ou
  validation manuelle) ; il utilise les préférences déjà enregistrées (capital, risque, source).
- Échec **silencieux** : si le service externe est injoignable, aucun lot n'est affiché et le
  suivi de position n'est JAMAIS bloqué (testé) — le calcul est une aide, pas une dépendance.
- Le panneau reste dans le DOM (masqué) : aucun id d'élément supprimé, aucun risque de
  référence cassée dans le code existant.
- Le remplissage réseau de la liste d'instruments au démarrage est supprimé (moins d'appels
  externes au chargement).

**Tests** : 104/104 (2 nouveaux : onglet retiré + panneau masqué + échec silencieux en null ;
suivi auto non bloqué par l'échec du calcul). Syntaxe inline vérifiée (node --check).

## Chantier MCP MT5 — données WellTrade (lecture seule)

**Changement** : `backend/mt5/mcp_client.py` (client MCP JSON-RPC 2.0 : transports stdio +
HTTP Streamable, handshake initialize, tools/list, tools/call, normalisation des bougies
MT5) ; CLI `mt5-tools` / `mt5-candles` ; config `MT5_MCP_*` ; `docs/MT5-MCP.md` (architecture
+ audit statique des serveurs existants).

**Sécurité** :
- Usage déclaré **lecture seule** : le module expose données de marché uniquement ; aucun
  outil d'ordre n'est appelé, `MT5_MCP_READ_ONLY=1` par défaut.
- Le serveur MCP MT5 tourne sur la machine Windows de l'utilisateur, à côté du terminal
  MT5 WellTrade ; nos identifiants restent dans le terminal, rien n'est transmis au dépôt.
- Transport distant (http) documenté avec avertissement explicite : ne jamais exposer un
  serveur MCP MT5 sans authentification sur Internet.
- Audit statique des serveurs communautaires consigné (docs/MT5-MCP.md) avec obligation de
  revue de code avant installation — aucun serveur tiers n'est ajouté aux dépendances.
- L'exécution d'ordres reste hors de ce canal (cTrader + garde-fous, ou saisie manuelle).

**Tests** : 56 tests Python verts (10 nouveaux : handshake MCP, erreurs, outils, normalisation
bougies MT5/abrégées, bout-en-bout Mt5Market, transport http) ; 104/104 tests Node (frontend
non modifié).

## Chantier Pont Welltrade-MT5 — serveur HTTP lecture seule pour l'UI

**Changement** : `backend/bridge.py` (validation symbole/TF/count, mapping bougies UI) ;
`backend/server.py` (endpoints GET `/api/health` et `/api/candles`, CORS sur liste
d'origines, aucune autre méthode) ; CLI `serve` ; config `MT5_BRIDGE_*` ; source
« Welltrade — pont MT5 » dans l'UI (URL du pont en Réglages + test de connexion).

**Sécurité** :
- Surface minimale : deux endpoints GET, aucun ordre, aucune écriture, aucun secret dans
  les réponses ; le pont expose uniquement des bougies de marché déjà visibles dans le
  terminal MT5 de l'utilisateur.
- Écoute **127.0.0.1 par défaut** ; toute écoute non-locale exige la variable
  `MT5_BRIDGE_ALLOW_REMOTE=1` (refus de démarrage sinon) et doit être derrière HTTPS.
- CORS restreint à `MT5_BRIDGE_ORIGINS` (défaut : https://akikaya68.github.io) ; les
  origines inconnues ne reçoivent aucun en-tête d'autorisation.
- Timeframes sur liste blanche, count borné (1-1000) : pas de requête arbitraire vers le
  serveur MCP.
- La source Welltrade dans l'UI ne change rien à l'exécution : les ordres restent hors de
  ce canal (saisie manuelle chez Welltrade avec lot calculé, ou cTrader avec garde-fous).

**Tests** : 77 tests Python verts (21 nouveaux : validation pont, mapping temps
epoch-ms/ISO, lignes malformées, serveur HTTP réel sur 127.0.0.1 avec CORS liste blanche
et blocage d'origine inconnue, config MT5_BRIDGE_* avec garde non-local) ; 104/104 Node ;
`node --check` inline OK.

## Revue de code Cloudmeru/MetaTrader-5-MCP-Server v0.6.3 — verdict et preset

**Changement** : revue complète du clone (`src/mt5_mcp/`) + adaptateur backend pour ce
serveur : `MT5_MCP_PRESET` (`generic` | `cloudmeru`) dans `config.py`, `TOOLS_PRESETS` et
`build_candles_args` dans `mt5/mcp_client.py` (appel de `mt5_query` avec l'opération
whitelistée `copy_rates_from_pos`, jamais `mt5_execute`), CLI et pont passés au preset,
docs/MT5-MCP.md (verdict détaillé + commandes d'installation VPS).

**Constats de sécurité (honnêteté)** :
- `mt5_query` / `mt5_analyze` : réellement read-only — liste blanche fermée d'opérations
  MT5 de lecture (handlers.py), aucun ordre possible par ces outils.
- `mt5_execute` : **exécution de code Python arbitraire** (`exec()`, executor.py) ; la
  blocklist de sous-chaînes est contournable et le namespace laisse les builtins complets
  (vérifié expérimentalement) → en pratique un client compromis peut atteindre le module
  `MetaTrader5` et envoyer des ordres. Le « read-only by design » du README est
  sur-affirmé pour cet outil.
- Mitigation retenue : le backend n'appelle que `mt5_query`/`copy_rates_from_pos` ;
  transport `stdio` local à client unique ; le pont HTTP n'expose aucun outil d'ordre ;
  ne jamais lancer le serveur en `--transport http` sans authentification.
- Python 3.15 (VPS utilisateur) trop récent pour le pip `MetaTrader5` → procédure
  documentée avec Python 3.12 côte à côte dans un venv dédié.

**Tests** : 89 tests Python verts (7 nouveaux : preset par défaut/lu/inconnu refusé,
arguments génériques vs Cloudmeru sans `mt5_execute`, bout-en-bout candles via `mt5_query`).

## Serveur MCP Node embarqué (mt5-node/) — alternative sans Python

**Changement** : `mt5-node/SMCBridge.mq5` (EA MT5 lecture seule : export des bougies
Welltrade en JSON dans le dossier commun MT5, aucun ordre) + `mt5-node/mcp-server.js`
(serveur MCP stdio Node pur, zéro dépendance : outil `mt5_query` avec liste fermée
d'opérations `copy_rates_from_pos`/`symbols_get`/`symbol_info`, lecture de fichiers
uniquement, aucune écriture, aucune exécution de code) + fix `StdioTransport.send`
(une notification MCP n'attend plus de réponse — évitait un blocage avec un vrai
serveur stdio).

**Sécurité** : surface minimale par construction — le serveur Node ne fait que
`fs.readFile`/`readdir` sur un dossier fixé par `MT5_FILES_DIR` ; pas d'`eval`, pas
d'exécution arbitraire (contrairement à `mt5_execute` de Cloudmeru) ; l'EA n'envoie
aucun ordre. Chemins Windows en `.env` : utiliser des `/` (shlex mange les `\`).

**Tests** : 91 Python verts (2 nouveaux : bout-en-bout client Python ↔ serveur Node réel,
tools/list) ; 128 Node verts (7 nouveaux : handshake, copy_rates, erreurs honnêtes
période/symbole/opération, symbols_get, sanitize) ; `node --check` inline OK.
