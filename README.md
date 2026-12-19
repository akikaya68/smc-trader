# SMC PRO TRADER

Application web (PWA) d'analyse multi-timeframe **Smart Money Concepts (SMC)** avec gestion du risque, journal de trading et suivi manuel des positions. **Aucune exécution automatique** : le signal est validé sur Telegram (OUI/NON), puis la position est passée à la main chez votre broker et suivie par l'application sur les bougies.

## Fonctionnalités

- Analyse SMC multi-timeframe (H1 + M15) avec seuil de confiance réglable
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
