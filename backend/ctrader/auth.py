# Authentification OAuth 2.0 cTrader (flux officiel) — backend uniquement.
# Le CLIENT_SECRET ne quitte jamais le serveur ; l'URL d'autorisation ne
# contient que le CLIENT_ID (public). Le code d'autorisation expire en ~1 min :
# l'échange doit être immédiat.
import json
import urllib.parse
import urllib.request

def build_auth_url(cfg, state=''):
    """URL d'autorisation à ouvrir par l'utilisateur (navigateur).

    URI officiel du tutoriel « App and account authentication » :
    https://id.ctrader.com/my/settings/openapi/grantingaccess/
    scope=trading (plein accès) ; product=web recommandé par la doc.
    """
    if not cfg.client_id:
        raise ValueError('client_id requis')
    params = {'client_id': cfg.client_id, 'redirect_uri': cfg.redirect_uri,
              'scope': 'trading', 'product': 'web'}
    if state:
        params['state'] = state
    return 'https://id.ctrader.com/my/settings/openapi/grantingaccess/?' + urllib.parse.urlencode(params)

def _token_request(cfg, params):
    params = dict(params, client_id=cfg.client_id, client_secret=cfg.client_secret)
    url = 'https://openapi.ctrader.com/apps/token?' + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={'User-Agent': 'smc-trader-pro/1.0'})
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode('utf-8'))
    if not isinstance(data, dict) or 'accessToken' not in data:
        raise RuntimeError('réponse de jeton inattendue : ' + json.dumps(data)[:200])
    return data

def exchange_code(cfg, code):
    """Échange le code OAuth (valide ~1 minute) contre les jetons. Retourne le JSON cTrader."""
    if not code:
        raise ValueError('code OAuth requis')
    return _token_request(cfg, {'grant_type': 'authorization_code', 'code': code,
                                'redirect_uri': cfg.redirect_uri})

def refresh_tokens(cfg, refresh_token):
    """Renouvelle les jetons. Retourne le JSON cTrader (accessToken, refreshToken, expiresIn…)."""
    if not refresh_token:
        raise ValueError('refresh_token requis')
    return _token_request(cfg, {'grant_type': 'refresh_token', 'refresh_token': refresh_token})
