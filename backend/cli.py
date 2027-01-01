# CLI mono-utilisateur — à exécuter sur le VPS avec le fichier backend/.env.
# Usage :
#   python3 cli.py auth-url                 → URL d'autorisation à ouvrir dans le navigateur
#   python3 cli.py token <CODE>             → échange le code (expire en ~1 min) contre les jetons
#   python3 cli.py accounts                 → liste les comptes autorisés (démo/réel selon .env)
#   python3 cli.py symbols [ACCOUNT_ID]     → liste les symboles du compte authentifié
#   python3 cli.py serve [HOST] [PORT]      → pont WellTrade-MT5 (HTTP lecture seule) pour l'UI
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from config import load_config, ConfigError
from ctrader import auth as ct_auth


def main(argv):
    if not argv:
        print(__doc__)
        return 2
    cmd, rest = argv[0], argv[1:]
    if cmd in ('mt5-tools', 'mt5-candles', 'serve'):
        cfg = None  # commandes WellTrade-MT5 : aucun identifiant cTrader requis
    else:
        try:
            cfg = load_config()
        except ConfigError as e:
            print('CONFIG : %s' % e)
            return 1
    if cmd == 'auth-url':
        print(ct_auth.build_auth_url(cfg))
        return 0
    if cmd == 'token':
        if not rest:
            print('usage : cli.py token <CODE_OAUTH>')
            return 2
        data = ct_auth.exchange_code(cfg, rest[0])
        print(json.dumps(data, indent=2))
        print('\nÀ enregistrer dans backend/.env (hors dépôt) :\n'
              'CTRADER_ACCESS_TOKEN=%s\nCTRADER_REFRESH_TOKEN=%s'
              % (data.get('accessToken', ''), data.get('refreshToken', '')))
        return 0
    if cmd in ('accounts', 'symbols'):
        from twisted.internet import reactor
        from ctrader.connector import CtraderConnector

        def on_accounts(accounts):
            print('Comptes autorisés (%s) :' % cfg.environment)
            for a in accounts:
                print('  - %s | %s | %s | levier 1:%s'
                      % (a['ctid'], 'RÉEL' if a['isLive'] else 'démo', a['broker'], a['leverage']))
            if cmd == 'accounts':
                connector.stop()
                reactor.callLater(0.5, reactor.stop)

        def on_symbols(symbols):
            print('%d symboles :' % len(symbols))
            for s in symbols[:200]:
                print('  - %s (%s) — %d décimales' % (s['name'], s['id'], s['digits']))
            if len(symbols) > 200:
                print('  … (+%d autres)' % (len(symbols) - 200))
            connector.stop()
            reactor.callLater(0.5, reactor.stop)

        def on_error(text):
            print('[ERREUR] %s' % text)
            reactor.callLater(0.5, reactor.stop)

        connector = CtraderConnector(cfg, on_accounts=on_accounts, on_symbols=on_symbols,
                                     on_error=on_error,
                                     on_notice=lambda t: print('[info] %s' % t))
        connector.start()
        if cmd == 'symbols':
            acc = int(rest[0]) if rest else cfg.account_id
            reactor.callLater(2.5, lambda: connector.request_symbols(acc))
        reactor.run()
        return 0
    if cmd == 'mt5-tools':
        from mt5.mcp_client import McpClient, McpError, StdioTransport, HttpTransport
        from config import load_mt5_config, ConfigError
        try:
            m = load_mt5_config()
        except ConfigError as e:
            print('CONFIG MT5 : %s' % e)
            return 1
        tr = StdioTransport(m.command) if m.transport == 'stdio' else HttpTransport(m.url)
        try:
            c = McpClient(tr)
            c.initialize()
            for name, desc in c.list_tools():
                print('- %s : %s' % (name, desc))
        except McpError as e:
            print('[ERREUR MCP] %s' % e)
            return 1
        finally:
            tr.close()
        return 0
    if cmd == 'mt5-candles':
        if len(rest) < 2:
            print('usage : cli.py mt5-candles <SYMBOLE> <TF> [N]  (ex : cli.py mt5-candles "Volatility 75 Index" M5 300)')
            return 2
        from mt5.mcp_client import McpClient, McpError, Mt5Market, TOOLS_PRESETS, StdioTransport, HttpTransport
        from config import load_mt5_config, ConfigError
        try:
            m = load_mt5_config()
        except ConfigError as e:
            print('CONFIG MT5 : %s' % e)
            return 1
        tr = StdioTransport(m.command) if m.transport == 'stdio' else HttpTransport(m.url)
        try:
            market = Mt5Market(McpClient(tr), tools=TOOLS_PRESETS[m.preset])
            out = market.candles(rest[0], rest[1].upper(), int(rest[2]) if len(rest) > 2 else 300)
            print('%d bougies reçues :' % len(out))
            for k in out[-10:]:
                print('  %s O=%s H=%s L=%s C=%s V=%s' % (k['time'], k['open'], k['high'], k['low'], k['close'], k['volume']))
        except (McpError, ValueError) as e:
            print('[ERREUR MCP] %s' % e)
            return 1
        finally:
            tr.close()
        return 0
    if cmd == 'serve':
        from bridge import WelltradeBridge
        from config import load_mt5_bridge_config, load_mt5_config
        from mt5.mcp_client import McpClient, StdioTransport, HttpTransport
        from server import make_server
        try:
            m = load_mt5_config()
            b = load_mt5_bridge_config()
        except Exception as e:
            print('CONFIG : %s' % e)
            return 1
        tr = StdioTransport(m.command) if m.transport == 'stdio' else HttpTransport(m.url)
        from mt5.mcp_client import Mt5Market, TOOLS_PRESETS
        bridge = WelltradeBridge(Mt5Market(McpClient(tr), tools=TOOLS_PRESETS[m.preset]))
        httpd = make_server(bridge, b.host, b.port, b.origins,
                            allow_private=b.allow_private)
        print('Pont WellTrade-MT5 en écoute sur http://%s:%d (lecture seule, CORS : %s)'
              % (b.host, b.port, ', '.join(b.origins) or '(aucune origine)'))
        print('Endpoints : /api/health · /api/candles?symbol=…&tf=M5&count=300')
        if b.host not in ('127.0.0.1', 'localhost', '::1'):
            print('ATTENTION : écoute non-locale — impose HTTPS (reverse proxy) devant ce pont.')
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            httpd.server_close()
            tr.close()
        return 0
    print(__doc__)
    return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
