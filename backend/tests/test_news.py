# Tests du relais calendrier /api/news : normalisation, cache 30 min,
# filtres devises/impacts, endpoint HTTP (loopback), rétro-compatibilité.
import json
import threading
import unittest
import urllib.request

from bridge import WelltradeBridge
from news import events, filter_events, normalize
from server import make_server


RAW = [
    {'title': 'Core PCE Price Index m/m', 'country': 'USD', 'date': '2026-12-23T08:30:00-05:00',
     'impact': 'High', 'forecast': '0.2%', 'previous': '0.3%'},
    {'title': 'CB Consumer Confidence', 'country': 'USD', 'date': '2026-12-22T10:00:00-05:00',
     'impact': 'Medium', 'forecast': '101.6', 'previous': '103.3'},
    {'title': 'German Bank Holiday', 'country': 'EUR', 'date': '2026-12-24T02:02:00-05:00',
     'impact': 'Holiday', 'forecast': '', 'previous': ''},
    {'title': '', 'country': 'XXX', 'date': '2026-12-25T00:00:00-05:00', 'impact': 'Low'},
]


class FakeNews:
    def __init__(self, evs=None, error=None):
        self.evs = evs if evs is not None else normalize(RAW)
        self.error = error
        self.calls = 0

    def events(self, max_age=1800, fetcher=None, now=None):
        if self.error:
            raise self.error
        self.calls += 1
        return self.evs


class TestNormalize(unittest.TestCase):
    def test_normalize_sorts_and_drops_invalid(self):
        evs = normalize(RAW)
        self.assertEqual(len(evs), 3)
        self.assertEqual([e['country'] for e in evs], ['USD', 'USD', 'EUR'], 'trié par date')
        self.assertEqual(evs[0]['impact'], 'Medium')

    def test_filter_by_currency_and_impact(self):
        evs = normalize(RAW)
        self.assertEqual(len(filter_events(evs, ['USD'], ['High'])), 1)
        self.assertEqual(len(filter_events(evs, ['eur'])), 1, 'devise insensible à la casse')
        self.assertEqual(len(filter_events(evs, [], [])), 3, 'sans filtre : tout')
        self.assertEqual(len(filter_events(evs, ['USD'], [], 1)), 1, 'limite')


class TestCache(unittest.TestCase):
    def test_events_cached_within_ttl(self):
        calls = []
        import news as news_mod
        news_mod._cache['events'] = None
        news_mod._cache['at'] = 0.0

        def fetcher(url=None, timeout=None):
            calls.append(1)
            return RAW

        t = [1000.0]
        events(fetcher=fetcher, now=lambda: t[0])
        events(fetcher=fetcher, now=lambda: t[0])
        self.assertEqual(len(calls), 1, 'deux appels à < 30 min : un seul téléchargement')
        t[0] += 31 * 60
        events(fetcher=fetcher, now=lambda: t[0])
        self.assertEqual(len(calls), 2, 'après 31 min : re-téléchargé')
        news_mod._cache['events'] = None

    def test_error_propagates(self):
        import news as news_mod
        news_mod._cache['events'] = None
        news_mod._cache['at'] = 0.0
        with self.assertRaises(RuntimeError):
            events(fetcher=lambda *a, **k: (_ for _ in ()).throw(RuntimeError('réseau')))
        news_mod._cache['events'] = None


class TestEndpoint(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fake = FakeNews()
        cls.httpd = make_server(WelltradeBridge(FakeMarketBridge()), '127.0.0.1', 0, ('https://akikaya68.github.io',), news=fake)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def _get(self, path, origin='https://akikaya68.github.io'):
        req = urllib.request.Request('http://127.0.0.1:%d%s' % (self.port, path), headers={'Origin': origin})
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, dict(r.headers), json.loads(r.read().decode('utf-8'))

    def test_news_ok_with_filters(self):
        status, headers, body = self._get('/api/news?currencies=USD&impact=High')
        self.assertEqual(status, 200)
        self.assertEqual(headers.get('Access-Control-Allow-Origin'), 'https://akikaya68.github.io')
        self.assertEqual(body['count'], 3, 'count = total brut')
        self.assertEqual(len(body['events']), 1)
        self.assertEqual(body['events'][0]['title'], 'Core PCE Price Index m/m')

    def test_health_lists_news_endpoint(self):
        status, _, body = self._get('/api/health')
        self.assertEqual(status, 200)
        self.assertIn('/api/news', body['endpoints'])

    def test_news_error_maps_to_502(self):
        fake = FakeNews(error=RuntimeError('réseau'))
        httpd = make_server(WelltradeBridge(FakeMarketBridge()), '127.0.0.1', 0, (), news=fake)
        port = httpd.server_address[1]
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        try:
            with self.assertRaises(urllib.error.HTTPError) as cm:
                urllib.request.urlopen('http://127.0.0.1:%d/api/news' % port, timeout=5)
            self.assertEqual(cm.exception.code, 502)
        finally:
            httpd.shutdown()
            httpd.server_close()

    def test_unknown_endpoint_message_updated(self):
        try:
            self._get('/api/inconnu')
            self.fail('devrait lever 404')
        except urllib.error.HTTPError as e:
            self.assertEqual(e.code, 404)


class FakeMarketBridge:
    def candles(self, symbol, tf, count):
        return []


if __name__ == '__main__':
    unittest.main()
