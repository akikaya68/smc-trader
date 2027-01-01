# Configuration mono-utilisateur SMC TRADER PRO CFD.
# Secrets LUS depuis l'environnement ou un fichier .env — JAMAIS dans le dépôt
# ni dans GitHub Pages. Un seul cTrader ID : celui du propriétaire du VPS.
import ipaddress
import os
from dataclasses import dataclass

class ConfigError(Exception):
    pass

LIVE_CONFIRMATION = 'I_UNDERSTAND_REAL_MONEY'

@dataclass(frozen=True)
class Config:
    client_id: str
    client_secret: str
    environment: str            # 'demo' | 'live'
    redirect_uri: str = ''
    access_token: str = ''
    refresh_token: str = ''
    account_id: int = 0
    allow_live: bool = False

def load_env_file(path):
    """Parse un fichier .env minimal (CLÉ=VALEUR, # commentaires). Retourne un dict.

    Encodage utf-8-sig : tolère le BOM écrit par PowerShell 5.1 (Out-File -Encoding utf8).
    """
    out = {}
    if not os.path.exists(path):
        return out
    with open(path, encoding='utf-8-sig') as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith('#') or '=' not in line:
                continue
            key, _, value = line.partition('=')
            out[key.strip().lstrip('\ufeff')] = value.strip().strip('"').strip("'")
    return out

def load_config(env=None, env_file=None):
    """Construit la Config depuis un dict (tests) ou l'environnement + .env optionnel."""
    e = dict(env) if env is not None else {}
    if env is None:
        here = os.path.dirname(os.path.abspath(__file__))
        e.update(load_env_file(env_file or os.path.join(here, '.env')))
        e.update({k: v for k, v in os.environ.items() if k.startswith('CTRADER_') or k.startswith('SMC_')})
    cfg = Config(
        client_id=e.get('CTRADER_CLIENT_ID', ''),
        client_secret=e.get('CTRADER_CLIENT_SECRET', ''),
        environment=(e.get('CTRADER_ENV') or 'demo').strip().lower(),
        redirect_uri=e.get('CTRADER_REDIRECT_URI', ''),
        access_token=e.get('CTRADER_ACCESS_TOKEN', ''),
        refresh_token=e.get('CTRADER_REFRESH_TOKEN', ''),
        account_id=int(e.get('CTRADER_ACCOUNT_ID') or 0),
        allow_live=e.get('SMC_ALLOW_LIVE', '') == LIVE_CONFIRMATION,
    )
    validate(cfg)
    return cfg

def validate(cfg):
    if not cfg.client_id or not cfg.client_secret:
        raise ConfigError('CTRADER_CLIENT_ID et CTRADER_CLIENT_SECRET sont requis (fichier .env, jamais dans le dépôt).')
    if cfg.environment not in ('demo', 'live'):
        raise ConfigError("CTRADER_ENV doit valoir 'demo' ou 'live'.")
    if cfg.environment == 'live' and not cfg.allow_live:
        raise ConfigError(
            "Compte RÉEL bloqué : définir SMC_ALLOW_LIVE=I_UNDERSTAND_REAL_MONEY pour autoriser "
            "explicitement l'environnement réel. Le démo ne nécessite rien."
        )

def host_for(cfg):
    """Hôte cTrader correspondant à l'environnement — import SDK paresseux (tests sans SDK)."""
    from ctrader_open_api import EndPoints
    return (EndPoints.PROTOBUF_DEMO_HOST if cfg.environment == 'demo'
            else EndPoints.PROTOBUF_LIVE_HOST, EndPoints.PROTOBUF_PORT)


@dataclass(frozen=True)
class Mt5McpConfig:
    """Connexion au serveur MCP MetaTrader 5 (données WellTrade, lecture seule)."""
    transport: str = 'stdio'      # 'stdio' (local Windows) | 'http' (serveur distant)
    command: str = ''             # commande du serveur MCP local, ex 'uv run mt5mcp'
    url: str = ''                 # endpoint HTTP du serveur MCP distant
    read_only: bool = True
    preset: str = 'generic'       # 'generic' | 'cloudmeru' (noms d'outils du serveur)


MT5_MCP_PRESETS = ('generic', 'cloudmeru')


def load_mt5_config(env=None, env_file=None):
    e = dict(env) if env is not None else {}
    if env is None:
        here = os.path.dirname(os.path.abspath(__file__))
        e.update(load_env_file(env_file or os.path.join(here, '.env')))
        e.update({k: v for k, v in os.environ.items() if k.startswith('MT5_')})
    transport = (e.get('MT5_MCP_TRANSPORT') or 'stdio').strip().lower()
    if transport not in ('stdio', 'http'):
        raise ConfigError("MT5_MCP_TRANSPORT doit valoir 'stdio' ou 'http'.")
    cfg = Mt5McpConfig(transport=transport,
                       command=e.get('MT5_MCP_COMMAND', '').strip(),
                       url=e.get('MT5_MCP_URL', '').strip(),
                       read_only=(e.get('MT5_MCP_READ_ONLY', '1') != '0'),
                       preset=(e.get('MT5_MCP_PRESET') or 'generic').strip().lower())
    if cfg.preset not in MT5_MCP_PRESETS:
        raise ConfigError("MT5_MCP_PRESET doit valoir 'generic' ou 'cloudmeru'.")
    if transport == 'stdio' and not cfg.command:
        raise ConfigError('MT5_MCP_COMMAND requis pour le transport stdio.')
    if transport == 'http' and not cfg.url:
        raise ConfigError('MT5_MCP_URL requis pour le transport http.')
    return cfg


@dataclass(frozen=True)
class Mt5BridgeConfig:
    """Serveur HTTP du pont WellTrade (lecture seule) exposant les bougies MT5 à l'UI.

    Par défaut écoute uniquement sur 127.0.0.1. Une adresse privée RFC1918/ULA
    est permise uniquement avec MT5_BRIDGE_ALLOW_REMOTE=1; les adresses publiques
    et les interfaces wildcard sont toujours refusées.
    """
    host: str = '127.0.0.1'
    port: int = 8787
    origins: tuple = ('https://akikaya68.github.io',)
    allow_private: bool = False


def load_mt5_bridge_config(env=None, env_file=None):
    e = dict(env) if env is not None else {}
    if env is None:
        here = os.path.dirname(os.path.abspath(__file__))
        e.update(load_env_file(env_file or os.path.join(here, '.env')))
        e.update({k: v for k, v in os.environ.items() if k.startswith('MT5_BRIDGE_')})
    host = (e.get('MT5_BRIDGE_HOST') or '127.0.0.1').strip()
    try:
        port = int(e.get('MT5_BRIDGE_PORT') or 8787)
    except ValueError:
        raise ConfigError('MT5_BRIDGE_PORT doit être un entier.')
    if not (1 <= port <= 65535):
        raise ConfigError('MT5_BRIDGE_PORT hors bornes (1-65535).')
    remote = (e.get('MT5_BRIDGE_ALLOW_REMOTE') or '').strip() == '1'
    loopback = host.lower() == 'localhost'
    private = False
    if not loopback:
        try:
            address = ipaddress.ip_address(host)
            loopback = address.is_loopback
            private = (address.is_private and not address.is_unspecified
                       and not address.is_multicast and not address.is_link_local
                       and not address.is_reserved)
        except ValueError:
            pass
    if not loopback and (not private or not remote):
        raise ConfigError(
            'MT5_BRIDGE_HOST refusé : utilisez une adresse loopback, ou une adresse '
            'IP privée avec MT5_BRIDGE_ALLOW_REMOTE=1. Les adresses publiques, '
            'wildcard et noms DNS distants sont interdits.')
    origins = tuple(o.strip().rstrip('/')
                    for o in (e.get('MT5_BRIDGE_ORIGINS') or
                              'https://akikaya68.github.io').split(',') if o.strip())
    return Mt5BridgeConfig(host=host, port=port, origins=origins,
                           allow_private=remote and not loopback)
