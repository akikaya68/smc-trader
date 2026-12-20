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
| Cloudmeru/MetaTrader-5-MCP-Server | **Accès en lecture seule par conception** (FastMCP) | ✅ par conception | Candidat n°1 pour notre usage (données uniquement) |
| vincentwongso/mt5-trading-mcp | Couche **consentement/audit** configurable, porteuse d'ordres | Configurable | Intéressant si exécution un jour ; garde humaine intégrée |
| ariadng/metatrader-mcp-server | Conçu pour tourner sur VPS Windows, connexion distante | Non vérifié | Utile si le backend est sur un autre serveur |
| Qoyyuum/mcp-metatrader5-server | Données + trading + historique | Non vérifié | Vérifier qu'un mode lecture seule existe |
| ali-rajabpour/metatrader-mcp | Captures de graphiques + données | Non vérifié | Bonus visuel pour l'onglet Photos |
| P7AC1D/mt5-mcp | Installation en service Windows | Non vérifié | Complexité d'installation supérieure |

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
