# SMC PRO TRADER

Application web (PWA) d'analyse multi-timeframe **Smart Money Concepts (SMC)** avec gestion du risque, journal de trading et suivi manuel des positions. **Aucune exécution automatique** : le signal est validé sur Telegram (OUI/NON), puis la position est passée à la main chez votre broker et suivie par l'application sur les bougies.

## Fonctionnalités

- Analyse SMC multi-timeframe (H1 + M15) avec seuil de confiance réglable
- Graphique en chandeliers après analyse, avec Order Blocks/Fair Value Gaps actifs et détection des Breaker Blocks (BB) / Inverse Fair Value Gaps (IFVG) après clôture au-delà de leur zone; tableau récapitulatif des concepts détectés par timeframe
- Scan du marché et backtest multi-timeframe (`smc-backtest-mtf.js`, `smc-mtf-engine.js`)
- Confirmation par corrélation (`smc-correlation.js`) : verdict « confirmé / contredit » mesuré sur les données, modes `off`, `info`, `filter`
- Niveaux et décisions (`smc-levels.js`, `smc-decide.js`)
- Journal de trading honnête (`smc-journal-honest.js`) : signaux, refus et positions suivies manuellement (`smc-track.js` sur les bougies)
- Cascade 3 styles (Tendance de fond / Intraday / Scalping) avec dédoublonnage et audit IA (`agnes-*.js`)
- Alertes et confirmation OUI/NON via Telegram avant tout suivi de position
- Données de cours via l'API Twelve Data, cotations via l'API Deriv (WebSocket)
- Installation en application (PWA) : `manifest.json`, `sw.js`, icônes 192/512

## Démarrage

L'application est 100 % statique : ouvrez `index.html` dans un navigateur, ou servez le dossier :

```bash
npx serve .
```

Puis configurez dans l'onglet **Réglages** :

1. **Twelve Data** : collez votre clé API
2. **Telegram** : bot token + chat ID (bouton « Tester »)

Aucune clé n'est incluse dans le code. Les clés saisies dans l'interface sont conservées dans le stockage local du navigateur (`localStorage`) : elles ne sont ni chiffrées ni protégées contre un script compromis sur la même origine. N'utilise pas un appareil partagé et révoque toute clé que tu soupçonnes exposée. Une architecture backend serait nécessaire pour protéger réellement les secrets des fournisseurs.

## Sécurité et limites

- Le pont Python est en lecture seule. Il écoute sur loopback par défaut; une écoute sur IP privée/VPN exige `MT5_BRIDGE_ALLOW_REMOTE=1`. Les IP publiques, wildcard et noms DNS distants sont refusés. Ne publie pas le port du pont sur Internet.
- Les backtests sont indicatifs : spreads, slippage, commissions et swaps historiques ne sont pas nécessairement représentés par les coûts configurés; les bougies OHLC ne reproduisent pas l'ordre intrabougie ni les remplissages du broker. Ils ne prouvent pas la rentabilité.
- Le schéma Supabase doit être appliqué à un projet de test puis validé avec les politiques RLS avant toute migration des données réelles.

## Tests

```bash
node --test tests/
```

## Documentation

- [ACTUALISATION.md](ACTUALISATION.md) : corrections et décisions récentes
- [SECURITY-REVIEW.md](SECURITY-REVIEW.md) : revue de sécurité
- [ROADMAP.html](ROADMAP.html) : feuille de route

Les rapports d'audit datés dans `docs/` décrivent l'état du dépôt à leur date et commit; ils sont historiques, pas une preuve de l'état actuel.

## Avertissement

Outil d'aide à la décision à but personnel. Le trading comporte un risque de perte en capital. Vérifiez toujours chaque ordre avant confirmation.
