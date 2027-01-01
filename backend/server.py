# Serveur HTTP du pont WellTrade — expose les bougies MT5 à l'interface.
# Lecture seule par construction : deux endpoints GET, aucun ordre, aucune écriture.
# CORS restreint à une liste d'origines explicite (MT5_BRIDGE_ORIGINS).
import ipaddress
import json
import socket
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from bridge import BridgeError
import news as news_mod
import fundamental as fundamental_mod
import sentiment as sentiment_mod

MAX_BODY = 0  # aucun corps attendu : GET uniquement


def make_handler(bridge, origins=(), news=None, fundamental=None, sentiment=None):
    allowed = {str(o).strip().rstrip('/') for o in origins if str(o).strip()}

    class BridgeHandler(BaseHTTPRequestHandler):
        server_version = 'SMCWelltradeBridge/1.0'
        protocol_version = 'HTTP/1.1'

        def _cors(self):
            origin = self.headers.get('Origin')
            if origin and (not allowed or origin.rstrip('/') in allowed):
                self.send_header('Access-Control-Allow-Origin', origin.rstrip('/'))
                self.send_header('Vary', 'Origin')

        def _json(self, code, obj):
            body = json.dumps(obj).encode('utf-8')
            self.send_response(code)
            self._cors()
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self):
            self.send_response(204)
            self._cors()
            self.send_header('Access-Control-Allow-Methods', 'GET, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type')
            self.send_header('Content-Length', '0')
            self.end_headers()

        def do_GET(self):
            u = urlparse(self.path)
            if u.path == '/api/health':
                self._json(200, {'ok': True, 'source': 'welltrade-mt5',
                                 'read_only': True,
                                 'endpoints': ['/api/health', '/api/candles', '/api/news', '/api/fundamental', '/api/sentiment']})
                return
            if u.path == '/api/sentiment':
                q = parse_qs(u.query)
                symbol = (q.get('symbol') or [''])[0]
                try:
                    payload = (sentiment or sentiment_mod).sentiment_data(symbol)
                except Exception as e:
                    self._json(502, {'error': 'sentiment indisponible : %s' % e})
                    return
                self._json(200, payload)
                return
            if u.path == '/api/fundamental':
                q = parse_qs(u.query)
                symbol = (q.get('symbol') or [''])[0]
                try:
                    payload = (fundamental or fundamental_mod).bias_data(symbol)
                except Exception as e:
                    self._json(502, {'error': 'fondamental indisponible : %s' % e})
                    return
                self._json(200, payload)
                return
            if u.path == '/api/news':
                q = parse_qs(u.query)
                currencies = (q.get('currencies') or [''])[0].split(',')
                impacts = (q.get('impact') or [''])[0].split(',')
                limit = (q.get('limit') or ['60'])[0]
                try:
                    evs = (news or news_mod).events()
                except Exception as e:
                    self._json(502, {'error': 'calendrier indisponible : %s' % e})
                    return
                self._json(200, {'count': len(evs),
                                 'events': news_mod.filter_events(evs, currencies, impacts, limit)})
                return
            if u.path == '/api/candles':
                q = parse_qs(u.query)
                symbol = (q.get('symbol') or [''])[0]
                tf = (q.get('tf') or [''])[0]
                count = (q.get('count') or ['300'])[0]
                try:
                    candles = bridge.candles(symbol, tf, count)
                except BridgeError as e:
                    self._json(400, {'error': str(e)})
                    return
                except Exception as e:
                    self._json(502, {'error': 'pont MT5 : %s' % e})
                    return
                self._json(200, {'symbol': symbol, 'tf': tf.upper(),
                                 'count': len(candles), 'candles': candles})
                return
            self._json(404, {'error': 'endpoint inconnu (endpoints : /api/health, /api/candles, /api/news)'})

        def log_message(self, fmt, *args):
            pass

    return BridgeHandler


def make_server(bridge, host, port, origins=(), news=None, fundamental=None,
                sentiment=None, allow_private=False):
    address = None
    if host.lower() != 'localhost':
        try:
            address = ipaddress.ip_address(host)
        except ValueError:
            raise ValueError('le pont HTTP ne peut écouter que sur loopback ou une IP privée')
        private = (address.is_private and not address.is_unspecified
                   and not address.is_multicast and not address.is_link_local
                   and not address.is_reserved)
        if not address.is_loopback and not private:
            raise ValueError('le pont HTTP refuse les adresses publiques et wildcard')
        if private and not address.is_loopback and not allow_private:
            raise ValueError('une IP privée exige MT5_BRIDGE_ALLOW_REMOTE=1')
    server_class = ThreadingHTTPServer
    bind_address = (host, port)
    if address and address.version == 6:
        class IPv6ThreadingHTTPServer(ThreadingHTTPServer):
            address_family = socket.AF_INET6
        server_class = IPv6ThreadingHTTPServer
        bind_address = (host, port, 0, 0)
    return server_class(bind_address,
                        make_handler(bridge, origins, news, fundamental, sentiment))
