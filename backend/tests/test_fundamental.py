# Tests du socle fondamental FIE : parsing FRED/ECB, cache par série avec
# dégradation stale, clé absente -> INSUFFICIENT_DATA, endpoint HTTP loopback.
import json
import threading
import unittest
import urllib.request

from fundamental import (FRED_TTL, bias_data, ecb_rates, fred_series,
                         parse_ecb_csv, parse_fred)
from server import make_server


FRED_JSON = {'observations': [
    {'date': '2026-12-24', 'value': '4.21'},
    {'date': '2026-12-23', 'value': '.'},
    {'date': '2026-12-22', 'value': '4.18'},
    {'date': '2026-12-19', 'value': '4.15'},
    {'date': '2026-12-18', 'value': '4.14'},
    {'date': '2026-12-17', 'value': '4.13'},
    {'date': '2026-12-16', 'value': '4.12'},
]}

ECB_CSV = ('KEY,FREQ,CURRENCY_DENOM,TIME_PERIOD,OBS_VALUE,OBS_STATUS\n'
           'EXR.D.USD.EUR.SP00.A,D,USD,2026-12-24,1.0834,\n'
           'EXR.D.USD.EUR.SP00.A,D,USD,2026-12-23,1.0821,\n')


def fake_fetch(urls):
    def fetcher(url, timeout=15):
        if 'stlouisfed' in url:
            return json.dumps(FRED_JSON)
        return ECB_CSV
    return fetcher


class TestParseFRED(unittest.TestCase):
    def test_drops_missing_and_sorts_desc(self):
        out = parse_fred(FRED_JSON)
        self.assertEqual(len(out), 6, "'.' écarté, limite 6")
        self.assertEqual(out[0], {'date': '2026-12-24', 'value': 4.21})
        self.assertGreater(out[0]['date'], out[-1]['date'])

    def test_empty_and_invalid(self):
        self.assertEqual(parse_fred({}), [])
        self.assertEqual(parse_fred(None), [])
        self.assertEqual(parse_fred({'observations': [{'date': 'x', 'value': 'abc'}]}), [])


class TestParseECB(unittest.TestCase):
    def test_first_row_is_last_observation(self):
        d = parse_ecb_csv(ECB_CSV)
        self.assertEqual(d['rate'], 1.0834)
        self.assertEqual(d['date'], '2026-12-24')

    def test_unexpected_shape_raises(self):
        with self.assertRaises(RuntimeError):
            parse_ecb_csv('COL_A,COL_B\n1,2\n')


class TestFredSeries(unittest.TestCase):
    def test_missing_key_is_honest(self):
        out = fred_series(api_key='', fetcher=lambda u, timeout=15: (_ for _ in ()).throw(AssertionError('pas de réseau')))
        self.assertEqual(out['status'], 'INSUFFICIENT_DATA')
        self.assertIn('FRED_API_KEY', out['reason'])

    def test_series_ok_with_key(self):
        out = fred_series(api_key='k', fetcher=fake_fetch([]))
        self.assertEqual(out['status'], 'ok')
        dgs10 = out['series']['DGS10']
        self.assertEqual(dgs10['status'], 'ok')
        self.assertEqual(dgs10['value'], 4.21)
        self.assertEqual(dgs10['unit'], '%')
        self.assertFalse(dgs10['stale'])

    def test_fetch_failure_marks_series_insufficient(self):
        def failing(url, timeout=15):
            raise RuntimeError('network down')
        out = fred_series(api_key='k', fetcher=failing)
        self.assertEqual(out['series']['DGS2']['status'], 'INSUFFICIENT_DATA')
        self.assertEqual(out['series']['DGS2']['history'], [])


class TestCacheStale(unittest.TestCase):
    def test_cache_hit_then_stale_on_failure(self):
        import fundamental as f
        calls = []
        key = 'test:%s' % id(self)

        def producer():
            calls.append(1)
            return {'rate': 1.0834, 'date': '2026-12-24'}

        d1, stale1 = f._cached(key, FRED_TTL, producer, now=lambda: 1000.0)
        d2, stale2 = f._cached(key, FRED_TTL, producer, now=lambda: 1300.0)
        self.assertEqual(len(calls), 1, 'deuxième appel servi du cache')
        self.assertFalse(stale1)

        def broken():
            raise RuntimeError('down')

        d3, stale3 = f._cached(key, FRED_TTL, broken, now=lambda: 5000.0)
        self.assertTrue(stale3, 'cache périmé servi avec stale=True')
        self.assertEqual(d3['rate'], 1.0834)
        import time as t
        f._cached(key, FRED_TTL, broken, now=lambda: t.time())
        self.assertEqual(len(calls), 1)


class TestBiasData(unittest.TestCase):
    def setUp(self):
        import fundamental as f
        f._cache.clear()

    def test_payload_shape_without_fred_key(self):
        payload = bias_data('XAUUSD', api_key='', fetcher=fake_fetch([]))
        self.assertTrue(payload['ok'])
        self.assertEqual(payload['status'], 'ok', 'ECB seul suffit à un statut ok')
        self.assertEqual(payload['symbol'], 'XAUUSD')
        self.assertIn('ecb', payload['sources'])
        self.assertIn('fred', payload['sources'])
        self.assertEqual(payload['sources']['ecb']['rates']['USD']['rate'], 1.0834)

    def test_all_sources_down_is_insufficient(self):
        def failing(url, timeout=15):
            raise RuntimeError('down')
        payload = bias_data('EURUSD', api_key='', fetcher=failing)
        self.assertEqual(payload['status'], 'INSUFFICIENT_DATA')
        self.assertTrue(payload['ok'], 'endpoint ok, données insuffisantes')
        self.assertTrue(payload['sources']['fred']['reason'])


class TestEndpoint(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        class FakeFundamental:
            def bias_data(self, symbol=''):
                return bias_data(symbol, api_key='', fetcher=fake_fetch([]))

        srv = make_server(None, '127.0.0.1', 0, origins=['http://localhost'], fundamental=FakeFundamental())
        cls.base = 'http://127.0.0.1:%d' % srv.server_address[1]
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        cls.srv = srv

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def test_fundamental_endpoint(self):
        with urllib.request.urlopen(self.base + '/api/fundamental?symbol=XAUUSD', timeout=10) as r:
            payload = json.loads(r.read().decode('utf-8'))
        self.assertEqual(payload['symbol'], 'XAUUSD')
        self.assertEqual(payload['sources']['ecb']['rates']['USD']['rate'], 1.0834)

    def test_health_lists_new_endpoint(self):
        with urllib.request.urlopen(self.base + '/api/health', timeout=10) as r:
            payload = json.loads(r.read().decode('utf-8'))
        self.assertIn('/api/fundamental', payload['endpoints'])


if __name__ == '__main__':
    unittest.main()
