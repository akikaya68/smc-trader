import os
import unittest
from config import Config, ConfigError, LIVE_CONFIRMATION, load_config, load_env_file, load_mt5_config, validate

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


class TestEnvFileEncoding(unittest.TestCase):
    def test_bom_from_powershell_tolerated(self):
        import tempfile
        fd, path = tempfile.mkstemp(suffix='.env')
        with os.fdopen(fd, 'wb') as f:
            f.write('\ufeffMT5_MCP_COMMAND=uv run mt5mcp\nMT5_MCP_TRANSPORT=stdio\n'.encode('utf-8'))
        try:
            e = load_env_file(path)
            self.assertEqual(e.get('MT5_MCP_COMMAND'), 'uv run mt5mcp')
            self.assertEqual(e.get('MT5_MCP_TRANSPORT'), 'stdio')
            cfg = load_mt5_config(e)
            self.assertEqual(cfg.command, 'uv run mt5mcp')
        finally:
            os.unlink(path)

    def test_crlf_tolerated(self):
        import tempfile
        fd, path = tempfile.mkstemp(suffix='.env')
        with os.fdopen(fd, 'wb') as f:
            f.write(b'MT5_MCP_COMMAND=uv run mt5mcp\r\nMT5_MCP_READ_ONLY=1\r\n')
        try:
            e = load_env_file(path)
            cfg = load_mt5_config(e)
            self.assertEqual(cfg.command, 'uv run mt5mcp')
            self.assertTrue(cfg.read_only)
        finally:
            os.unlink(path)


class TestMt5Preset(unittest.TestCase):
    def test_preset_par_defaut_generic(self):
        cfg = load_mt5_config({'MT5_MCP_COMMAND': 'x', 'MT5_MCP_TRANSPORT': 'stdio'})
        self.assertEqual(cfg.preset, 'generic')

    def test_preset_cloudmeru_lu(self):
        cfg = load_mt5_config({'MT5_MCP_COMMAND': 'x', 'MT5_MCP_TRANSPORT': 'stdio',
                               'MT5_MCP_PRESET': 'cloudmeru'})
        self.assertEqual(cfg.preset, 'cloudmeru')

    def test_preset_inconnu_refuse(self):
        with self.assertRaises(ConfigError):
            load_mt5_config({'MT5_MCP_COMMAND': 'x', 'MT5_MCP_TRANSPORT': 'stdio',
                             'MT5_MCP_PRESET': 'nimporte'})
