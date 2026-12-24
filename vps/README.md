# VPS — Pont Welltrade (MT5)

Scripts pour le VPS Windows (déploiement par ZIP).

## Démarrage manuel
Double-clique sur `run-bridge.bat` — le pont écoute sur `http://127.0.0.1:8787`.
S'il s'arrête (crash, MT5 fermé), il **redémarre tout seul** après 5 secondes.

## Auto-démarrage au démarrage du PC
Double-clique sur `install-autostart.bat` **une seule fois** :
- crée la tâche planifiée « SMC Bridge Welltrade » (lancement à chaque ouverture de session)
- le pont démarre donc automatiquement après chaque redémarrage du VPS
- le relance automatiquement s'il s'arrête

## Arrêt
Double-clique sur `stop-bridge.bat`.

## Vérification
```powershell
Invoke-RestMethod "http://127.0.0.1:8787/api/health"
```
