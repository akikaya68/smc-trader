# Tests CLI : les commandes WellTrade-MT5 doivent fonctionner sans identifiants cTrader.
import io
import unittest
from contextlib import redirect_stdout
from unittest import mock

import cli


class TestCliMt5Commands(unittest.TestCase):
    def run_main(self, argv, env=None):
        out = io.StringIO()
        with mock.patch.dict('os.environ', env or {}, clear=True), \
             redirect_stdout(out):
            code = cli.main(argv)
        return code, out.getvalue()

    def test_serve_needs_no_ctrader_credentials(self):
        code, out = self.run_main(['serve'], env={'MT5_MCP_COMMAND': 'noop',
                                                  'MT5_MCP_TRANSPORT': 'stdio',
                                                  'MT5_BRIDGE_HOST': '8.8.8.8',
                                                  'MT5_BRIDGE_ALLOW_REMOTE': '1'})
        self.assertEqual(code, 1)
        self.assertIn('MT5_BRIDGE_HOST refusé', out)
        self.assertNotIn('CTRADER_CLIENT_ID', out)

    def test_serve_without_mt5_config_fails_cleanly(self):
        code, out = self.run_main(['serve'])
        self.assertEqual(code, 1)
        self.assertIn('MT5_MCP_COMMAND', out)

    def test_mt5_tools_needs_no_ctrader_credentials(self):
        code, out = self.run_main(['mt5-tools'])
        self.assertEqual(code, 1)
        self.assertNotIn('CTRADER_CLIENT_ID', out)


if __name__ == '__main__':
    unittest.main()
