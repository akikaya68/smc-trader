import unittest
from config import Config, ConfigError, LIVE_CONFIRMATION, load_config, validate

class TestConfig(unittest.TestCase):
    def test_demo_ok_sans_live(self):
        cfg = load_config(env={'CTRADER_CLIENT_ID': 'id', 'CTRADER_CLIENT_SECRET': 'sec'})
        self.assertEqual(cfg.environment, 'demo')
        self.assertFalse(cfg.allow_live)

    def test_live_sans_confirmation_bloque(self):
        with self.assertRaises(ConfigError):
            validate(Config('id', 'sec', 'live'))

    def test_live_avec_confirmation_ok(self):
        cfg = load_config(env={'CTRADER_CLIENT_ID': 'id', 'CTRADER_CLIENT_SECRET': 'sec',
                               'CTRADER_ENV': 'live', 'SMC_ALLOW_LIVE': LIVE_CONFIRMATION})
        self.assertTrue(cfg.allow_live)

    def test_secret_manquant_refuse(self):
        with self.assertRaises(ConfigError):
            load_config(env={'CTRADER_CLIENT_ID': 'id'})

    def test_env_inconnu_refuse(self):
        with self.assertRaises(ConfigError):
            load_config(env={'CTRADER_CLIENT_ID': 'id', 'CTRADER_CLIENT_SECRET': 's',
                             'CTRADER_ENV': 'staging'})

    def test_load_env_file(self):
        import os, tempfile
        fd, path = tempfile.mkstemp()
        try:
            with os.fdopen(fd, 'w') as f:
                f.write('# commentaire\nCTRADER_ENV="demo"\nCTRADER_ACCOUNT_ID=12345\n\n')
            d = load_config.__globals__['load_env_file'](path)
            self.assertEqual(d['CTRADER_ENV'], 'demo')
            self.assertEqual(d['CTRADER_ACCOUNT_ID'], '12345')
        finally:
            os.unlink(path)

if __name__ == '__main__':
    unittest.main()
