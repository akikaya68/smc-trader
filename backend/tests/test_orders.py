import unittest
from engine.orders import (ExecutionOrder, OrderTracker, ValidationError,
                           validate_signal)

class TestValidateSignal(unittest.TestCase):
    def test_buy_long_valide(self):
        r = validate_signal({'side': 'BUY', 'entry': 1.172, 'stop': 1.170, 'tp': 1.178})
        self.assertTrue(r['ok'], r)

    def test_sell_long_valide(self):
        r = validate_signal({'side': 'SELL', 'entry': 1.172, 'stop': 1.174, 'tp': 1.166})
        self.assertTrue(r['ok'], r)

    def test_stop_mauvais_cote(self):
        r = validate_signal({'side': 'BUY', 'entry': 1.172, 'stop': 1.174, 'tp': 1.178})
        self.assertFalse(r['ok'])
        self.assertTrue(any('STOP_DU_MAUVAIS_COTE' in e for e in r['errors']))

    def test_tp_mauvais_cote(self):
        r = validate_signal({'side': 'SELL', 'entry': 1.172, 'stop': 1.174, 'tp': 1.180})
        self.assertFalse(r['ok'])
        self.assertTrue(any('TP_DU_MAUVAIS_COTE' in e for e in r['errors']))

    def test_distance_minimale_broker(self):
        r = validate_signal({'side': 'BUY', 'entry': 1.172, 'stop': 1.1719, 'tp': 1.178},
                            min_distance=0.0005)
        self.assertFalse(r['ok'])
        self.assertTrue(any('DISTANCE_MIN' in e for e in r['errors']))

    def test_sens_inconnu_refuse(self):
        r = validate_signal({'side': 'HOLD', 'entry': 1, 'stop': 0.9, 'tp': 1.2})
        self.assertFalse(r['ok'])
        self.assertTrue(any('SIDE_INVALIDE' in e for e in r['errors']))

    def test_type_inconnu_refuse(self):
        r = validate_signal({'side': 'BUY', 'entry': 1.172, 'stop': 1.170, 'tp': 1.178,
                             'type': 'ICEBERG'})
        self.assertFalse(r['ok'])
        self.assertTrue(any('TYPE_INVALIDE' in e for e in r['errors']))

    def test_niveaux_manquants(self):
        r = validate_signal({'side': 'BUY'})
        self.assertFalse(r['ok'])
        self.assertTrue(any('NIVEAUX_MANQUANTS' in e for e in r['errors']))

class TestStateMachine(unittest.TestCase):
    def test_cycle_nominal(self):
        o = ExecutionOrder('cid-1', 'sig-1')
        o.transition('SENT')
        o.transition('ACCEPTED')
        o.transition('EXECUTED')
        self.assertTrue(o.is_open_confirmed)
        self.assertTrue(o.is_final)

    def test_position_ouverte_pas_avant_confirmation(self):
        o = ExecutionOrder('cid-1', 'sig-1')
        o.transition('SENT')
        self.assertFalse(o.is_open_confirmed)
        o.transition('ACCEPTED')
        self.assertFalse(o.is_open_confirmed)

    def test_transition_interdite(self):
        o = ExecutionOrder('cid-1', 'sig-1')
        with self.assertRaises(ValidationError):
            o.transition('EXECUTED')  # CREATED → EXECUTED interdit

    def test_etat_final_fige(self):
        o = ExecutionOrder('cid-1', 'sig-1')
        o.transition('SENT')
        o.transition('REJECTED')
        with self.assertRaises(ValidationError):
            o.transition('SENT')

    def test_partiel_puis_complet(self):
        o = ExecutionOrder('cid-1', 'sig-1')
        o.transition('SENT')
        o.transition('ACCEPTED')
        o.transition('PARTIAL', '2/5 lots')
        o.transition('EXECUTED')
        self.assertEqual([h[0] for h in o.history], ['CREATED', 'SENT', 'ACCEPTED', 'PARTIAL', 'EXECUTED'])

    def test_incertitude_apres_envoi(self):
        o = ExecutionOrder('cid-1', 'sig-1')
        self.assertTrue(o.is_uncertain)
        o.transition('SENT')
        self.assertTrue(o.is_uncertain)
        o.transition('ACCEPTED')
        self.assertFalse(o.is_uncertain)

class TestAntiDoublon(unittest.TestCase):
    def test_meme_signal_refuse_deux_fois(self):
        t = OrderTracker()
        t.register('sig-42', 'cid-A')
        with self.assertRaises(ValidationError):
            t.register('sig-42', 'cid-B')

    def test_recherche_par_signal_et_par_cid(self):
        t = OrderTracker()
        o = t.register('sig-42', 'cid-A')
        self.assertIs(t.get_by_signal('sig-42'), o)
        self.assertIs(t.get('cid-A'), o)
        self.assertIsNone(t.get('cid-inconnu'))

    def test_ordres_incertifies_pour_reconciliation(self):
        t = OrderTracker()
        a = t.register('sig-1', 'cid-1')
        b = t.register('sig-2', 'cid-2')
        a.transition('SENT')
        b.transition('SENT')
        b.transition('ACCEPTED')
        self.assertEqual([o.client_order_id for o in t.uncertain_orders()], ['cid-1'])

if __name__ == '__main__':
    unittest.main()
