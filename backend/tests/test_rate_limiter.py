import unittest
from ctrader.rate_limiter import RateLimiter

class FakeClock:
    def __init__(self): self.t = 1000.0
    def __call__(self): return self.t
    def advance(self, dt): self.t += dt

class TestRateLimiter(unittest.TestCase):
    def test_sous_la_limite_pas_d_attente(self):
        c = FakeClock(); rl = RateLimiter(5, max_burst=5, clock=c)
        for _ in range(5):
            self.assertEqual(rl.reserve(), 0.0)

    def test_depassement_impose_delai(self):
        c = FakeClock(); rl = RateLimiter(5, max_burst=5, clock=c)
        for _ in range(5):
            rl.reserve()
        d = rl.reserve()
        self.assertGreater(d, 0.19)   # 1/5 s après le premier créneau

    def test_le_temps_libere_la_fenetre(self):
        c = FakeClock(); rl = RateLimiter(5, max_burst=5, clock=c)
        for _ in range(5):
            rl.reserve()
        c.advance(0.21)
        self.assertEqual(rl.delay(), 0.0)

    def test_limites_officielles(self):
        self.assertEqual(RateLimiter(50).rps, 50.0)   # général
        self.assertEqual(RateLimiter(5).rps, 5.0)     # historique

if __name__ == '__main__':
    unittest.main()
