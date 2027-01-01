# Tests du pont WellTrade : validation, mapping bougies, serveur HTTP (loopback).
import json
import threading
import unittest
import urllib.request

from bridge import BridgeError, WelltradeBridge, to_ui_candle
from config import ConfigError, load_mt5_bridge_config
from server import make_server


class FakeMarket:
    def __init__(self, candles=None, error=None):
        self.data = candles if candles is not None else []
        self.error = error
        self.calls = []

    def candles(self, symbol, tf, count):
        if self.error:
            raise self.error
        self.calls.append((symbol, tf, count))
        return self.data[:count]


def sample_ms():
    return [{'time': 1700000000000 + i * 300000, 'open': 1 + i * 0.001, 'high': 1.002 + i * 0.001,
             'low': 0.999 + i * 0.001, 'close': 1.001 + i * 0.001, 'volume': 10 + i}
            for i in range(10)]


class TestBridgeValidation(unittest.TestCase):
    def test_rejects_empty_symbol(self):
        with self.assertRaises(BridgeError):
            WelltradeBridge(FakeMarket()).candles('', 'M5', 10)

    def test_rejects_invalid_tf(self):
        with self.assertRaises(BridgeError):
            WelltradeBridge(FakeMarket()).candles('X', 'H2', 10)

    def test_accepts_all_mt5_tfs(self):
        m = FakeMarket(sample_ms())
        b = WelltradeBridge(m)
        for tf in ('M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN1'):
            self.assertEqual(len(b.candles('Volatility 75 Index', tf, 5)), 5)

    def test_count_clamped(self):
        m = FakeMarket(sample_ms())
        WelltradeBridge(m).candles('X', 'M5', 99999)
        self.assertEqual(m.calls[-1][2], 1000)

    def test_count_invalid(self):
        with self.assertRaises(BridgeError):
            WelltradeBridge(FakeMarket()).candles('X', 'M5', 'abc')

    def test_mcp_error_propagates_server_maps_502(self):
        from mt5.mcp_client import McpError
        b = WelltradeBridge(FakeMarket(error=McpError('boom')))
        with self.assertRaises(McpError):
            b.candles('X', 'M5', 10)


class TestCandleMapping(unittest.TestCase):
    def test_ms_time_converted_to_seconds(self):
        out = WelltradeBridge(FakeMarket(sample_ms())).candles('X', 'M5', 10)
        self.assertEqual(out[0]['time'], 1700000000)
        self.assertIsInstance(out[0]['time'], int)

    def test_iso_time_converted(self):
        out = WelltradeBridge(FakeMarket([{'time': '2024-01-15T10:30:00Z', 'open': 1,
                                           'high': 2, 'low': 0.5, 'close': 1.5}])).candles('X', 'M1', 1)
        self.assertEqual(out[0]['time'], 1705314600)

    def test_ui_keys_exact(self):
        out = WelltradeBridge(FakeMarket(sample_ms())).candles('X', 'M5', 3)
        for k in out:
            self.assertEqual(sorted(k), ['close', 'high', 'low', 'open', 'time'])

    def test_malformed_rows_skipped(self):
        raw = [{'time': 1700000000, 'open': 1, 'high': 2, 'low': 0.5, 'close': 1.5},
               'garbage', {'time': None, 'open': 1, 'high': 2, 'low': 0.5, 'close': 1.5}]
        out = WelltradeBridge(FakeMarket(raw)).candles('X', 'M5', 10)
        self.assertEqual(len(out), 1)

    def test_price_is_last_known_close(self):
        b = WelltradeBridge(FakeMarket(sample_ms()))
        self.assertAlmostEqual(b.price('X'), 1.001)


class TestServer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = make_server(WelltradeBridge(FakeMarket(sample_ms())),
                                '127.0.0.1', 0, ['https://akikaya68.github.io'])
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def get(self, path, origin='https://akikaya68.github.io'):
        req = urllib.request.Request('http://127.0.0.1:%d%s' % (self.port, path))
        if origin:
            req.add_header('Origin', origin)
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, dict(r.headers), json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, dict(e.headers), json.loads(e.read())

    def test_health(self):
        code, _, body = self.get('/api/health')
        self.assertEqual(code, 200)
        self.assertTrue(body['ok'])
        self.assertTrue(body['read_only'])

    def test_candles_ok(self):
        code, _, body = self.get('/api/candles?symbol=Volatility%2075%20Index&tf=M5&count=4')
        self.assertEqual(code, 200)
        self.assertEqual(body['count'], 4)
        self.assertEqual(body['candles'][0]['time'], 1700000000)

    def test_candles_bad_tf_400(self):
        code, _, body = self.get('/api/candles?symbol=X&tf=H2')
        self.assertEqual(code, 400)
        self.assertIn('timeframe', body['error'])

    def test_unknown_endpoint_404(self):
        code, _, _ = self.get('/api/nope')
        self.assertEqual(code, 404)

    def test_cors_allows_listed_origin(self):
        _, headers, _ = self.get('/api/health')
        self.assertEqual(headers.get('Access-Control-Allow-Origin'), 'https://akikaya68.github.io')

    def test_cors_blocks_unknown_origin(self):
        _, headers, _ = self.get('/api/health', origin='https://evil.example')
        self.assertIsNone(headers.get('Access-Control-Allow-Origin'))


class TestBridgeConfig(unittest.TestCase):
    def test_default_loopback(self):
        cfg = load_mt5_bridge_config({})
        self.assertEqual(cfg.host, '127.0.0.1')
        self.assertEqual(cfg.port, 8787)

    def test_remote_private_requires_explicit_flag(self):
        with self.assertRaises(ConfigError):
            load_mt5_bridge_config({'MT5_BRIDGE_HOST': '192.168.1.20'})
        cfg = load_mt5_bridge_config({'MT5_BRIDGE_HOST': '192.168.1.20',
                                      'MT5_BRIDGE_ALLOW_REMOTE': '1'})
        self.assertEqual(cfg.host, '192.168.1.20')
        self.assertTrue(cfg.allow_private)

    def test_public_and_wildcard_addresses_are_always_refused(self):
        for host in ('0.0.0.0', '8.8.8.8', '::'):
            with self.subTest(host=host), self.assertRaises(ConfigError):
                load_mt5_bridge_config({'MT5_BRIDGE_HOST': host,
                                        'MT5_BRIDGE_ALLOW_REMOTE': '1'})
        for host in ('0.0.0.0', '8.8.8.8'):
            with self.subTest(bind_host=host), self.assertRaises(ValueError):
                make_server(None, host, 0)
        with self.assertRaises(ValueError):
            make_server(None, '192.168.1.20', 0)

    def test_private_dns_name_is_refused(self):
        with self.assertRaises(ConfigError):
            load_mt5_bridge_config({'MT5_BRIDGE_HOST': 'bridge.internal',
                                    'MT5_BRIDGE_ALLOW_REMOTE': '1'})

    def test_port_invalid(self):
        with self.assertRaises(ConfigError):
            load_mt5_bridge_config({'MT5_BRIDGE_PORT': 'abc'})

    def test_origins_custom(self):
        cfg = load_mt5_bridge_config({'MT5_BRIDGE_ORIGINS': 'https://a.example/, https://b.example'})
        self.assertEqual(cfg.origins, ('https://a.example', 'https://b.example'))


if __name__ == '__main__':
    unittest.main()
