import unittest
from engine.risk import SymbolSpec, RiskError, risk_amount, volume_for_risk

EURUSD = SymbolSpec(symbol_id=1, digits=5, tick_size=0.00001, tick_value=1.0,
                    volume_min=0.01, volume_max=100.0, volume_step=0.01)

class TestRiskEngine(unittest.TestCase):
    def test_cas_eurusd_100_usd_stop_20_pips(self):
        r = volume_for_risk(100.0, 1.17200, 1.17000, EURUSD)
        self.assertTrue(r['ok'])
        self.assertEqual(r['volume'], 0.5)

    def test_mode_pourcentage_equity(self):
        self.assertAlmostEqual(risk_amount('percent', 1, 10000), 100.0)
        self.assertEqual(risk_amount('fixed', 250, None), 250.0)

    def test_arrendissement_au_pas_de_volume(self):
        r = volume_for_risk(53.7, 1.17200, 1.17000, EURUSD)
        self.assertTrue(r['ok'])
        self.assertEqual(r['volume'], 0.26)  # arrondi au pas 0.01, jamais vers le haut

    def test_refus_si_volume_min_depasse_le_risque(self):
        r = volume_for_risk(5.0, 1.17200, 1.16200, EURUSD)  # 100 pips → 1000 USD/lot
        self.assertFalse(r['ok'])
        self.assertTrue(r['reason'].startswith('RISQUE_MIN_DEPASSE'))

    def test_volume_min_applique_si_risque_suffisant(self):
        r = volume_for_risk(20.0, 1.17200, 1.17000, EURUSD)  # raw 0.1 → ok, > min
        self.assertTrue(r['ok'])
        self.assertEqual(r['volume'], 0.1)

    def test_clamp_au_volume_max(self):
        spec = SymbolSpec(1, 5, 0.00001, 1.0, 0.01, 1.0, 0.01)
        r = volume_for_risk(5000.0, 1.17200, 1.17000, spec)  # raw 25 → max 1.0, perte 200 <= 5000
        self.assertTrue(r['ok'])
        self.assertEqual(r['volume'], 1.0)
        self.assertEqual(r['reason'], 'VOLUME_MAX_APPLIQUE')

    def test_stop_egal_a_l_entree_refuse(self):
        r = volume_for_risk(100.0, 1.172, 1.172, EURUSD)
        self.assertFalse(r['ok'])
        self.assertIn('STOP_INVALIDE', r['reason'])

    def test_mode_inconnu_refuse(self):
        with self.assertRaises(RiskError):
            risk_amount('double', 100, 10000)

if __name__ == '__main__':
    unittest.main()
