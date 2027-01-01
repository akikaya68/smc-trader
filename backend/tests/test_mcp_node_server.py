import json
import os
import shutil
import tempfile
import unittest

from mt5.mcp_client import McpClient, Mt5Market, StdioTransport, TOOLS_PRESETS

NODE = shutil.which('node')
SERVER = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__)))), 'mt5-node', 'mcp-server.js')

FIXTURE = {'symbol': 'FX Vol 20', 'timeframe': 'M5', 'updated': 1700000000,
           'data': [{'time': 1700000000, 'open': 1.1, 'high': 1.2, 'low': 1.05,
                     'close': 1.15, 'tick_volume': 10}]}


@unittest.skipIf(NODE is None, 'node indisponible')
class TestServeurNodeReel(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='smc-mt5-')
        with open(os.path.join(self.dir, 'smc_FX_Vol_20.json'), 'w') as f:
            json.dump(FIXTURE, f)
        self.tr = StdioTransport([NODE, SERVER])
        self.tr._env_dir = self.dir

    def tearDown(self):
        self.tr.close()
        shutil.rmtree(self.dir, ignore_errors=True)

    def _client(self):
        import subprocess
        self.tr._ensure = lambda: None
        self.tr._proc = subprocess.Popen(
            [NODE, SERVER], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, text=True, bufsize=1,
            env={**os.environ, 'MT5_FILES_DIR': self.dir})
        return McpClient(self.tr)

    def test_bout_en_bout_client_python_serveur_node(self):
        market = Mt5Market(self._client(), tools=TOOLS_PRESETS['cloudmeru'])
        out = market.candles('FX Vol 20', 'M5', 100)
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]['close'], 1.15)

    def test_list_tools_expose_mt5_query(self):
        c = self._client()
        c.initialize()
        names = [n for n, _ in c.list_tools()]
        self.assertEqual(names, ['mt5_query'])

    def test_close_reaps_process_and_closes_pipes(self):
        self._client()
        proc = self.tr._proc
        self.tr.close()
        self.assertIsNotNone(proc.poll())
        self.assertTrue(proc.stdout.closed)
        self.assertIsNone(self.tr._proc)
