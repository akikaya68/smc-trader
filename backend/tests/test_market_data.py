import unittest
from types import SimpleNamespace
from ctrader import market_data as md

class TestMarketData(unittest.TestCase):
    def test_conversion_prix_relatif(self):
        self.assertEqual(md.relative_to_price(117200, 5), 1.172)
        self.assertEqual(md.relative_to_price(155123, 3), 1.551)

    def test_trendbar_vers_ohlc(self):
        tb = SimpleNamespace(low=117000, deltaOpen=100, deltaHigh=300,
                             deltaClose=200, volume=42, utcTimestampInMinutes=29500000)
        c = md.trendbar_to_ohlc(tb, 5)
        self.assertEqual(c['open'], 1.171)
        self.assertEqual(c['high'], 1.173)
        self.assertEqual(c['low'], 1.17)
        self.assertEqual(c['close'], 1.172)
        self.assertEqual(c['volume'], 42)

    def test_periodes_smc_disponibles(self):
        for tf in ('M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN1'):
            self.assertIn(tf, md.TRENDBAR_PERIODS)

    def test_fenetres_trendbars_couvrant_la_plage(self):
        wins = md.chunk_windows(0, 3_600_000, 'M5', max_bars=10)
        self.assertTrue(wins[0][0] == 0)
        self.assertGreaterEqual(wins[-1][1], 3_600_000)
        for a, b in wins:
            self.assertLessEqual((b - a), 10 * 300 * 1000)

    def test_fenetres_ticks_max_7_jours(self):
        wins = md.tick_windows(0, 30 * 86400 * 1000)
        self.assertEqual(len(wins), 5)
        for a, b in wins:
            self.assertLessEqual(b - a, md.TICK_WINDOW_MAX_MS)

    def test_spot_bid_ask_optionnels(self):
        ev = SimpleNamespace(symbolId=3)
        ev.HasField = lambda f: f == 'bid'
        ev.bid = 117190
        out = md.spot_to_prices(ev, {3: 5})
        self.assertEqual(out['bid'], 1.1719)
        self.assertNotIn('ask', out)

if __name__ == '__main__':
    unittest.main()
