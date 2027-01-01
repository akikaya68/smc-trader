# Tests du socle sentiment MSIE : parsing COT, percentile/changement, cache,
# instrument hors couverture, VIX sans clé honnête, endpoint HTTP loopback.
import json
import unittest
import urllib.request

from sentiment import COT_MAP, cot_history, parse_cot, percentile_rank, sentiment_data
from server import make_server


def cot_row(date, lng, sht, oi=1000):
    return {'report_date_as_yyyy_mm_dd': date + 'T00:00:00.000',
            'noncomm_positions_long_all': str(lng),
            'noncomm_positions_short_all': str(sht),
            'open_interest_all': str(oi)}


def fake_cot_rows(n=60):
    # nets décroissants 100 -> -4900 : le dernier (le plus récent) est le plus bas
    return [cot_row('2026-%02d-%02d' % (12 - i // 30, max(1, 25 - i % 28)),
                    1000 + 10 * (n - i), 900 + 10 * (n - i) + 100 + 10 * i)
            for i in range(n)]


class TestParseCot(unittest.TestCase):
    def test_net_computed_and_sorted_desc(self):
        rows = parse_cot([cot_row('2026-12-21', 219442, 302521),
                          cot_row('2026-12-14', 210000, 290000)])
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]['net'], -83079, 'net = long - short (vérifié API 26/12)')
        self.assertGreater(rows[0]['date'], rows[1]['date'], 'tri desc')

    def test_invalid_rows_dropped(self):
        rows = parse_cot([{'report_date_as_yyyy_mm_dd': '2026-12-21T00:00:00.000'},
                          cot_row('2026-12-14', 'abc', 10),
                          cot_row('2026-12-07', 10, 20)])
        self.assertEqual(len(rows), 1)


class TestPercentile(unittest.TestCase):
    def test_extremes(self):
        self.assertEqual(percentile_rank(10, [1, 2, 3, 10]), 100.0)
        self.assertEqual(percentile_rank(0, [1, 2, 3]), 0.0)
        self.assertIsNone(percentile_rank(1, []))


class TestCotHistory(unittest.TestCase):
    def tearDown(self):
        import fundamental as f
        f._cache.clear()

    def test_unknown_symbol_honest(self):
        out = sentiment_data('BTCUSD', api_key='', fetcher=lambda u, timeout=15: (_ for _ in ()).throw(AssertionError('réseau')))
        self.assertEqual(out['sources']['cot']['status'], 'INSUFFICIENT_DATA')
        self.assertIn('couverture', out['sources']['cot']['reason'])

    def test_full_history_facts(self):
        def fetcher(url, timeout=15):
            self.assertIn('contract_market_name=EURO%20FX', url)
            return json.dumps(fake_cot_rows())
        out = sentiment_data('EURUSD', api_key='', fetcher=fetcher)
        cot = out['sources']['cot']
        self.assertEqual(cot['status'], 'ok')
        self.assertEqual(cot['contract'], 'EURO FX')
        self.assertEqual(cot['weeks'], 60)
        self.assertEqual(cot['percentile'], 100.0, 'net le plus haut de l historique')
        self.assertGreater(cot['change'], 0, 'le net monte sur ces données')
        self.assertIn('mardi', cot['note'], 'décalage de publication documenté')
        self.assertEqual(out['status'], 'ok', 'COT seul suffit')

    def test_cache_hit(self):
        import fundamental as f
        calls = []
        f._cache.clear()

        def fetcher(url, timeout=15):
            calls.append(1)
            return json.dumps(fake_cot_rows(5))
        cot_history('EURUSD', fetcher, now=lambda: 1000.0)
        cot_history('EURUSD', fetcher, now=lambda: 2000.0)
        self.assertEqual(len(calls), 1, 'servi du cache (TTL 12 h)')

    def test_failure_marked_insufficient(self):
        def failing(url, timeout=15):
            raise RuntimeError('down')
        s = sentiment_data('XAUUSD', api_key='', fetcher=failing)
        self.assertEqual(s['sources']['cot']['status'], 'INSUFFICIENT_DATA')
        self.assertEqual(s['sources']['cot']['contract'], 'GOLD')


class TestVix(unittest.TestCase):
    def test_no_key_is_honest(self):
        out = sentiment_data('EURUSD', api_key='', fetcher=lambda u, timeout=15: json.dumps(fake_cot_rows(2)))
        self.assertEqual(out['sources']['vix']['status'], 'INSUFFICIENT_DATA')
        self.assertIn('FRED_API_KEY', out['sources']['vix']['reason'])

    def test_vix_with_key(self):
        import fundamental as f
        f._cache.clear()
        fred_json = json.dumps({'observations': [{'date': '2026-12-24', 'value': '14.2'},
                                                 {'date': '2026-12-23', 'value': '13.9'}]})

        def fetcher(url, timeout=15):
            self.assertIn('VIXCLS', url)
            return fred_json
        out = sentiment_data('EURUSD', api_key='k', fetcher=fetcher)
        v = out['sources']['vix']
        self.assertEqual(v['status'], 'ok')
        self.assertEqual(v['value'], 14.2)
        self.assertIn('S&P 500', v['note'], 'limite du VIX rappelée (CDC 9.1)')


class TestCoverage(unittest.TestCase):
    def test_nine_instruments_covered(self):
        for sym in ['EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'AUDUSD', 'USDCAD', 'NZDUSD', 'XAUUSD', 'XAGUSD']:
            self.assertIn(sym, COT_MAP)


class TestEndpoint(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        class FakeSentiment:
            def sentiment_data(self, symbol=''):
                return sentiment_data(symbol, api_key='',
                                      fetcher=lambda u, timeout=15: json.dumps(fake_cot_rows(3)))

        srv = make_server(None, '127.0.0.1', 0, origins=['http://localhost'], sentiment=FakeSentiment())
        cls.base = 'http://127.0.0.1:%d' % srv.server_address[1]
        import threading
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        cls.srv = srv

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def test_sentiment_endpoint(self):
        with urllib.request.urlopen(self.base + '/api/sentiment?symbol=EURUSD', timeout=10) as r:
            payload = json.loads(r.read().decode('utf-8'))
        self.assertEqual(payload['symbol'], 'EURUSD')
        self.assertIn('cot', payload['sources'])

    def test_health_lists_sentiment(self):
        with urllib.request.urlopen(self.base + '/api/health', timeout=10) as r:
            payload = json.loads(r.read().decode('utf-8'))
        self.assertIn('/api/sentiment', payload['endpoints'])


if __name__ == '__main__':
    unittest.main()
