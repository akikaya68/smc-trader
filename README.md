# SMC PRO TRADER

Application web (PWA) d'analyse multi-timeframe **Smart Money Concepts (SMC)** avec gestion du risque, journal de trading et exécution assistée via MetaTrader 5.

## Fonctionnalités

- Analyse SMC multi-timeframe (H1 + M15) avec seuil de confiance réglable
- Scan du marché et backtest multi-timeframe (`smc-backtest-mtf.js`, `smc-mtf-engine.js`)
- Confirmation par corrélation (`smc-correlation.js`) : verdict « confirmé / contredit » mesuré sur les données, modes `off`, `info`, `filter`
- Niveaux et décisions (`smc-levels.js`, `smc-decide.js`)
- Journal de trading (`smc-journal-honest.js`) : positions, ordres en attente, annulations
- Pont MT5 (`mt5-link.js`, `mt5-link-init.js`) : connexion sécurisée par clé API, aucune donnée d'identification dans l'URL
- Alertes et confirmation OUI/NON via Telegram avant tout envoi d'ordre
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
3. **Pont MT5** : URL du tunnel + clé API

Aucune clé n'est stockée dans le code : tout est saisi dans l'interface et conservé en local.

## Tests

```bash
node --test tests/
```

## Documentation

- [ACTUALISATION.md](ACTUALISATION.md) : corrections et décisions récentes
- [SECURITY-REVIEW.md](SECURITY-REVIEW.md) : revue de sécurité
- [ROADMAP.html](ROADMAP.html) : feuille de route

## Avertissement

Outil d'aide à la décision à but personnel. Le trading comporte un risque de perte en capital. Vérifiez toujours chaque ordre avant confirmation.
