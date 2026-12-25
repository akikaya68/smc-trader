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

## Déploiement d'une nouvelle version (ZIP de `main`)
Double-clique sur `deploy-latest.bat` **depuis le dossier de l'application** :
1. télécharge le ZIP de `main` (ou passe `-ZipPath` pour un ZIP local)
2. **sauvegarde `.env` et `backend\data`** avant toute copie, puis les restaure
3. arrête le pont, copie les nouveaux fichiers, relance le pont
4. affiche l'état final : quelle version (une par PR) est déployée ou manquante

### Vérifier sans déployer
```powershell
.\vps\deploy-latest.ps1 -CheckOnly
```
affiche la liste des versions présentes / manquantes sur ce VPS.

### Une seule fois, côté Supabase
Exécuter `supabase\frozen-series.sql` dans le SQL Editor du projet
(https://supabase.com/dashboard/project/btydimykqqslcxtylxow/sql/new).
