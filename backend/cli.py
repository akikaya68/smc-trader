# CLI mono-utilisateur — à exécuter sur le VPS avec le fichier backend/.env.
# Usage :
#   python3 cli.py auth-url                 → URL d'autorisation à ouvrir dans le navigateur
#   python3 cli.py token <CODE>             → échange le code (expire en ~1 min) contre les jetons
#   python3 cli.py accounts                 → liste les comptes autorisés (démo/réel selon .env)
#   python3 cli.py symbols [ACCOUNT_ID]     → liste les symboles du compte authentifié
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
    print(__doc__)
    return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
