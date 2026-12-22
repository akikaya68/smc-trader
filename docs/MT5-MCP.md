# MT5 MCP — données de marché WellTrade via MetaTrader 5

Objectif : recevoir les données de marché des synthétiques **WellTrade** (bougies, prix)
dans SMC TRADER PRO via un serveur **MCP MetaTrader 5**, pour alimenter l'analyse SMC
et générer les signaux. **Lecture seule** : les signaux sont produits par nos moteurs,
pas par le serveur MCP ; aucun ordre n'est envoyé par ce canal.

## Architecture

```
Terminal MT5 WellTrade (Windows, connecté à ton compte — démo d'abord)
        ↓  bibliothèque Python officielle MetaTrader5
Serveur MCP MT5 (même machine Windows)
        ↓  stdio (local) ou HTTP (distant, ex. VPS Windows exposé)
Backend SMC TRADER PRO  →  backend/mt5/mcp_client.py
        ↓
Moteurs SMC (analyse, cascade, suivi journal) → SIGNAUX
```

## Configuration (backend/.env)

```
MT5_MCP_TRANSPORT=stdio          # stdio (local Windows) ou http (serveur distant)
MT5_MCP_COMMAND=uv run mt5mcp    # commande de lancement du serveur MCP (transport stdio)
# MT5_MCP_URL=https://ton-vps/mcp  # endpoint HTTP (transport http)
MT5_MCP_READ_ONLY=1              # 1 = lecture seule strictement conseillée
```

## Utilisation (sur la machine où le serveur MCP est joignable)

```bash
python3 cli.py mt5-tools                          # liste des outils du serveur MCP
python3 cli.py mt5-candles "Volatility 75 Index" M5 300   # bougies WellTrade
```

## Audit des serveurs MCP MT5 existants (audit statique — à compléter par revue de code avant choix)

Audit basé sur les descriptions publiques des projets (décembre 2026). Aucun choix définitif
n'est fait : **revue du code source obligatoire** avant d'installer quoi que ce soit à côté
du terminal de trading.

| Projet | Particularité | Lecture seule ? | Remarques |
| --- | --- | --- | --- |
| Cloudmeru/MetaTrader-5-MCP-Server | **Revue de code v0.6.3 faite** (voir section dédiée) | ⚠️ partiellement : `mt5_query`/`mt5_analyze` oui, `mt5_execute` non | Adopté pour les données via `MT5_MCP_PRESET=cloudmeru` — ne JAMAIS appeler `mt5_execute` |
| vincentwongso/mt5-trading-mcp | Couche **consentement/audit** configurable, porteuse d'ordres | Configurable | Intéressant si exécution un jour ; garde humaine intégrée |
| ariadng/metatrader-mcp-server | Conçu pour tourner sur VPS Windows, connexion distante | Non vérifié | Utile si le backend est sur un autre serveur |
| Qoyyuum/mcp-metatrader5-server | Données + trading + historique | Non vérifié | Vérifier qu'un mode lecture seule existe |
| ali-rajabpour/metatrader-mcp | Captures de graphiques + données | Non vérifié | Bonus visuel pour l'onglet Photos |
| P7AC1D/mt5-mcp | Installation en service Windows | Non vérifié | Complexité d'installation supérieure |

## Revue de code Cloudmeru/MetaTrader-5-MCP-Server v0.6.3 (faite, verdict)

Clone audit ligne par ligne (FastMCP v3, ~7 200 lignes Python, Windows uniquement, MIT).

**Ce qui est réellement protégé :**

- `mt5_query` et `mt5_analyze` sont de vrais outils de données : l'opération demandée est
  validée contre une **liste blanche fermée** d'opérations MT5 de lecture
  (`src/mt5_mcp/handlers.py` : `copy_rates_from_pos`, `copy_rates_range`, `copy_ticks_*`,
  `symbol_info`, `symbols_get`, `account_info`, `order_calc_margin/profit`, etc.) — aucun
  envoi d'ordre n'est possible par ces deux outils.
- Le transport `stdio` (défaut) ne dialogue qu'avec un seul client local : c'est le mode
  que nous utilisons. Le mode `http` (`--transport http`) existe mais ne doit **jamais**
  être exposé sans authentification.

**La faille honnête : `mt5_execute`.**

- Le troisième outil, `mt5_execute`, exécute du code Python arbitraire via `exec()`
  (`src/mt5_mcp/executor.py`, `exec(code_obj, namespace)`).
- Sa « protection » est une blocklist de **sous-chaînes** (`order_send`, `__import__`,
  `subprocess`…) : trivialement contournable, par exemple en reconstruisant les noms
  dynamiquement (`getattr(builtins, '__' + 'imp' + 'ort' + '__')`).
- Le namespace d'exécution ne désactive pas les builtins : Python ajoute automatiquement
  `__builtins__` complet au `exec()`, donc `open()`, `eval` et `__import__` (via getattr)
  sont disponibles — vérifié expérimentalement pendant cette revue.
- En pratique, un client MCP (ou du code injecté via lui) peut donc atteindre le vrai
  module `MetaTrader5` et **envoyer des ordres réels**, malgré le « read-only by design »
  du README, qui est sur-affirmé pour cet outil.

**Notre mitigation (appliquée dans le code) :**

- Le backend n'appelle **que** `mt5_query` avec l'opération `copy_rates_from_pos`
  (adaptateur `backend/mt5/mcp_client.py::build_candles_args`), jamais `mt5_execute`.
- `MT5_MCP_PRESET=cloudmeru` dans `.env` choisit ces noms d'outils (`TOOLS_PRESETS`).
- Transport `stdio` local uniquement, une seule instance du backend comme client.
- Le pont HTTP (`cli.py serve`) reste lecture seule et n'expose aucun outil d'ordre.

## Serveur MCP Node (alternative sans Python — recommandée si pip bloque)

Si l'installation Python échoue sur la machine (installeurs Windows en erreur 1603),
le dépôt embarque une **alternative 100 % Node sans dépendance** :

- `mt5-node/SMCBridge.mq5` — Expert Advisor à installer **dans le terminal MT5** :
  il exporte les bougies (41 symboles Welltrade par défaut, périodes et fréquence
  réglables — `InpTFs = "M5,M15,H1,H4"` par défaut) en fichiers
  `smc_<Symbole>_<TF>.json` (ex. `smc_FX_Vol_20_M5.json`) dans le dossier commun
  MT5 (`%APPDATA%\MetaQuotes\Terminal\Common\Files`). Lecture seule : aucun ordre.
  L'ancien fichier mono-période `smc_<Symbole>.json` reste lu par compatibilité.
- `mt5-node/mcp-server.js` — serveur MCP stdio en Node pur (JSON-RPC 2.0, zéro
  dépendance) qui lit ces fichiers et expose l'outil `mt5_query` (opérations
  `copy_rates_from_pos`, `symbols_get`, `symbol_info` — liste fermée, aucune
  écriture, aucune exécution de code). Compatible avec `MT5_MCP_PRESET=cloudmeru`.

### Installation sur le VPS (PowerShell, Node par ZIP portable)

```powershell
# 1) Node.js par ZIP (pas d'installeur MSI)
cd $HOME\Desktop
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Invoke-WebRequest -Uri "https://nodejs.org/dist/v22.14.0/node-v22.14.0-win-x64.zip" -OutFile node.zip
Expand-Archive node.zip -DestinationPath $HOME\node -Force

# 2) Récupérer la dernière version du code (ZIP main)
Invoke-WebRequest -Uri "https://github.com/akikaya68/smc-trader/archive/refs/heads/main.zip" -OutFile smc-main.zip
Expand-Archive smc-main.zip -DestinationPath . -Force
# (conserver le .env existant : sauvegarder avant si besoin)

# 3) .env — attention : slashs, PAS de backslashes (shles les mangerait)
# MT5_MCP_COMMAND=C:/Users/AdmVps/node/node-v22.14.0-win-x64/node.exe C:/Users/AdmVps/Desktop/smc-trader/backend/mt5-node/mcp-server.js
# MT5_MCP_PRESET=cloudmeru
# MT5_MCP_TRANSPORT=stdio
# MT5_MCP_READ_ONLY=1

# 4) Tester le serveur seul :
& "C:\Users\AdmVps\node\node-v22.14.0-win-x64\node.exe" "C:\Users\AdmVps\Desktop\smc-trader\backend\mt5-node\mcp-server.js"
#   (aucune sortie = normal ; Ctrl+C)

# 5) Tester via le backend (une fois l'EA installé et attaché) :
cd $HOME\Desktop\smc-trader\backend
python cli.py mt5-tools
python cli.py mt5-candles "FX Vol 20" M5 50
python cli.py serve
```

### Installation de l'EA SMCBridge dans MT5

1. Terminal MT5 WellTrade → **Fichier > Ouvrir le dossier de données** → `MQL5\Experts\`
   → y copier `mt5-node/SMCBridge.mq5`.
2. Ouvrir MetaEditor (F4), ouvrir le fichier, **Compiler (F7)** — « 0 errors » attendu.
3. Retour au terminal : Navigateur → Experts → glisser **SMCBridge** sur n'importe quel
   graphique ; onglet Entrées : vérifier la liste des symboles et les périodes
   (`InpTFs`, M5+M15+H1+H4 par défaut — la cascade 4 styles a besoin de M5, M15,
   H1, H4 et D1 ; ajouter D1 à `InpTFs` pour le style « Tendance de fond ») ;
   cocher « Autoriser les modifications des paramètres » n'est pas requis —
   l'EA n'a besoin d'aucune permission de trading.
4. Vérifier dans `%APPDATA%\MetaQuotes\Terminal\Common\Files` que les `smc_*.json`
   apparaissent (10 s max après attachement).

## Installation sur le VPS Windows (WellTrade + pont)

Python 3.15 est trop récent pour le package pip `MetaTrader5` (il supporte en pratique
jusqu'à 3.12/3.13) : installer **Python 3.12 côte à côte** puis créer un venv dédié.

```powershell
# 1) Python 3.12 côte à côte (n'écrase pas 3.15)
winget install Python.Python.3.12

# 2) venv dédié + serveur MCP Cloudmeru
cd $HOME\Desktop\smc-trader\backend
py -3.12 -m venv .venv-mt5
.\.venv-mt5\Scripts\pip install mt5-mcp MetaTrader5

# 3) .env : pointer vers ce venv (adapter le chemin du venv affiché par step 2)
Add-Content .env "`nMT5_MCP_PRESET=cloudmeru"
Add-Content .env ("`nMT5_MCP_COMMAND=" + (Resolve-Path .\.venv-mt5\Scripts\python.exe).Path + " -m mt5_mcp")

# 4) Terminal MT5 WellTrade OUVERT et connecté, puis tests :
py -3.12 cli.py mt5-tools
py -3.12 cli.py mt5-candles "FX Vol 20" M5 50
python cli.py serve        # pont HTTP 127.0.0.1:8787 pour l'UI
```

Dans l'UI : Ctrl+Shift+R, onglet Analyse, « Source des prix » = Welltrade, un indice de
la liste (ex. FX Vol 20). Si les tests 4) échouent, vérifier que le terminal MT5 est
ouvert et que l'indice existe tel quel dans le Market Watch.


## Prérequis côté machine Windows

1. Terminal **MT5 WellTrade** installé, connecté (compte **démo** d'abord) ;
2. Python + la bibliothèque officielle `MetaTrader5` (pip) ;
3. Le serveur MCP choisi, lancé localement (`stdio`) ou exposé en HTTPS (`http`, avec
   authentification — ne jamais exposer un MCP MT5 sans auth sur Internet).

## Limites honnêtes

- La bibliothèque `MetaTrader5` ne fonctionne que **sur Windows**, terminal ouvert et
  connecté en permanence ;
- Le backend ne peut pas joindre le serveur MCP si la machine Windows est éteinte :
  les signaux WellTrade s'arrêtent avec elle ;
- Ce canal fournit des **données** ; l'exécution automatique reste du ressort du
  connecteur cTrader (Phases 1-5 livrées) ou, à défaut, d'une saisie manuelle chez
  WellTrade avec le lot calculé en arrière-plan.

## Pont WellTrade → interface (`cli.py serve`)

Le client MCP ci-dessus est branché à l'UI par un petit serveur HTTP **lecture seule** :

```
UI (GitHub Pages, source « Welltrade — pont MT5 »)
   ↓  GET /api/candles?symbol=…&tf=M5&count=300
Pont HTTP (backend/server.py, cli.py serve) — CORS sur liste d'origines
   ↓
Client MCP (backend/mt5/mcp_client.py) → serveur MCP MT5 → terminal WellTrade
```

- Endpoints : `GET /api/health` (état), `GET /api/candles` (bougies normalisées
  `{time,open,high,low,close}`, time en secondes epoch) ;
- Timeframes acceptés : M1 M5 M15 M30 H1 H4 D1 W1 MN1 ; count borné à 1-1000 ;
- Configuration : `MT5_BRIDGE_HOST` (127.0.0.1 par défaut), `MT5_BRIDGE_PORT` (8787),
  `MT5_BRIDGE_ORIGINS` (CORS) ; toute écoute non-locale exige `MT5_BRIDGE_ALLOW_REMOTE=1`
  et doit être placée derrière HTTPS ;
- Côté UI : Réglages → « Pont Welltrade (MT5) » → URL du pont, puis choisir la source
  « Welltrade — pont MT5 ». Les noms d'instruments doivent correspondre au Market Watch
  du terminal MT5 (ex. `Volatility 75 Index` tel qu'affiché chez Welltrade).
