import unittest
from mt5.mcp_client import (TOOLS_PRESETS, build_candles_args, HttpTransport,
                            McpClient, McpError, Mt5Market, normalize_candles)

class FakeTransport:
    def __init__(self, script):
        self.script = list(script)
        self.sent = []

    def send(self, payload):
        self.sent.append(payload)
        if 'id' not in payload:
            return None  # notification : aucune réponse attendue
        if self.script:
            return self.script.pop(0)
        return {'jsonrpc': '2.0', 'id': payload['id'], 'result': {}}

    def close(self): pass

def init_ok():
    return {'jsonrpc': '2.0', 'id': 1, 'result': {'serverInfo': {'name': 'mt5'}}}

class TestHandshake(unittest.TestCase):
    def test_initialize_envoie_protocol_et_notification(self):
        t = FakeTransport([init_ok()])
        c = McpClient(t)
        r = c.initialize()
        self.assertTrue(c.initialized)
        self.assertEqual(r['serverInfo']['name'], 'mt5')
        self.assertEqual(t.sent[0]['method'], 'initialize')
        self.assertEqual(t.sent[0]['params']['protocolVersion'], '2024-11-05')
        self.assertEqual(t.sent[1]['method'], 'notifications/initialized')

    def test_erreur_mcp_propagee(self):
        t = FakeTransport([{'jsonrpc': '2.0', 'id': 1,
                            'error': {'code': -32601, 'message': 'méthode inconnue'}}])
        c = McpClient(t)
        with self.assertRaises(McpError):
            c.initialize()

class TestOutils(unittest.TestCase):
    def test_list_tools(self):
        t = FakeTransport([init_ok(),
            {'jsonrpc': '2.0', 'id': 2, 'result': {'tools': [
                {'name': 'get_candles', 'description': 'bougies MT5'}]}}])
        c = McpClient(t); c.initialize()
        tools = c.list_tools()
        self.assertEqual(tools[0][0], 'get_candles')

    def test_call_tool_parse_le_texte_json(self):
        t = FakeTransport([init_ok(),
            {'jsonrpc': '2.0', 'id': 2, 'result': {'content': [
                {'type': 'text', 'text': '[{"time":1,"open":1,"high":2,"low":0.5,"close":1.5}]'}]}}])
        c = McpClient(t); c.initialize()
        r = c.call_tool('get_candles', {'symbol': 'V75', 'timeframe': 'M5', 'count': 10})
        self.assertEqual(len(r), 1)
        self.assertEqual(t.sent[-1]['method'], 'tools/call')

    def test_outil_en_erreur(self):
        t = FakeTransport([init_ok(),
            {'jsonrpc': '2.0', 'id': 2, 'result': {'isError': True,
                'content': [{'type': 'text', 'text': 'symbole inconnu'}]}}])
        c = McpClient(t); c.initialize()
        with self.assertRaises(McpError):
            c.call_tool('get_candles', {})

    def test_erreur_metier_sans_isError_est_propagee(self):
        t = FakeTransport([init_ok(),
            {'jsonrpc': '2.0', 'id': 2, 'result': {'content': [
                {'type': 'text', 'text': '{"error": "aucune donnée pour \'FX Vol 20\'"}'}]}}])
        c = McpClient(t); c.initialize()
        with self.assertRaises(McpError) as ctx:
            c.call_tool('mt5_query', {})
        self.assertIn('aucune donnée', str(ctx.exception))

class TestNormalisation(unittest.TestCase):
    def test_format_metatrader5_complet(self):
        rows = [{'time': 200, 'open': 1.1, 'high': 1.2, 'low': 1.0, 'close': 1.15, 'tick_volume': 10},
                {'time': 100, 'open': 1.0, 'high': 1.1, 'low': 0.9, 'close': 1.1, 'tick_volume': 5}]
        out = normalize_candles(rows)
        self.assertEqual([x['time'] for x in out], [100, 200])
        self.assertEqual(out[0]['volume'], 5.0)

    def test_cles_abregees_et_wrapper(self):
        rows = {'rates': [{'t': 1, 'o': 2, 'h': 3, 'l': 1, 'c': 2.5, 'v': 7}]}
        out = normalize_candles(rows)
        self.assertEqual(out[0]['open'], 2.0)

    def test_format_inconnu_refuse_avec_extrait(self):
        with self.assertRaises(McpError) as ctx:
            normalize_candles('pas des bougies')
        self.assertIn('pas des bougies', str(ctx.exception))

    def test_liste_de_listes_positionnelle_mt5(self):
        rows = [[200, 1.1, 1.2, 1.0, 1.15, 10], [100, 1.0, 1.1, 0.9, 1.1, 5]]
        out = normalize_candles(rows)
        self.assertEqual([x['time'] for x in out], [100, 200])
        self.assertEqual(out[0]['volume'], 5.0)
        self.assertEqual(out[1]['close'], 1.15)

    def test_format_en_colonnes(self):
        cols = {'time': [1, 2], 'open': [1.0, 1.1], 'high': [1.2, 1.3],
                'low': [0.9, 1.0], 'close': [1.1, 1.2], 'tick_volume': [5, 8]}
        out = normalize_candles(cols)
        self.assertEqual(len(out), 2)
        self.assertEqual(out[0]['open'], 1.0)
        self.assertEqual(out[1]['volume'], 8.0)

    def test_wrapper_imbrique_result_data(self):
        rows = {'result': {'data': [{'time': 1, 'open': 1, 'high': 2,
                                     'low': 0.5, 'close': 1.5}]}}
        out = normalize_candles(rows)
        self.assertEqual(out[0]['close'], 1.5)

    def test_wrapper_pandas_split(self):
        rows = {'columns': ['time', 'open', 'high', 'low', 'close', 'volume'],
                'index': [0, 1],
                'data': [[1, 1.0, 1.2, 0.9, 1.1, 5], [2, 1.1, 1.3, 1.0, 1.2, 8]]}
        out = normalize_candles(rows)
        self.assertEqual(len(out), 2)
        self.assertEqual(out[1]['high'], 1.3)

    def test_texte_avec_json_prefixe(self):
        out = normalize_candles('Résultat MT5: [{"time":1,"open":1,"high":2,"low":0.5,"close":1.5}]')
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]['close'], 1.5)

class TestMt5Market(unittest.TestCase):
    def test_candles_bout_en_bout(self):
        candles = '[{"time":1,"open":1,"high":2,"low":0.5,"close":1.5,"tick_volume":3}]'
        t = FakeTransport([init_ok(),
            {'jsonrpc': '2.0', 'id': 2, 'result': {'content': [{'type': 'text', 'text': candles}]}}])
        m = Mt5Market(McpClient(t))
        out = m.candles('Volatility 75 Index', 'M5', 100)
        self.assertEqual(out[0]['close'], 1.5)

class TestPresetCloudmeru(unittest.TestCase):
    def test_preset_cloudmeru_utilise_mt5_query(self):
        self.assertEqual(TOOLS_PRESETS['cloudmeru']['candles'], 'mt5_query')

    def test_args_generic(self):
        args = build_candles_args('get_candles', 'FX Vol 20', 'M5', 100)
        self.assertEqual(args, {'symbol': 'FX Vol 20', 'timeframe': 'M5', 'count': 100})

    def test_args_cloudmeru_copy_rates_sans_execute(self):
        args = build_candles_args('mt5_query', 'FX Vol 20', 'M5', 100)
        self.assertEqual(args['operation'], 'copy_rates_from_pos')
        self.assertNotIn('mt5_execute', str(args))

    def test_candles_bout_en_bout_cloudmeru(self):
        rates = '{"data": [{"time": 1, "open": 1, "high": 2, "low": 0.5, "close": 1.5, "tick_volume": 3}]}'
        t = FakeTransport([init_ok(),
            {'jsonrpc': '2.0', 'id': 2, 'result': {'content': [{'type': 'text', 'text': rates}]}}])
        m = Mt5Market(McpClient(t), tools=TOOLS_PRESETS['cloudmeru'])
        out = m.candles('FX Vol 20', 'M5', 100)
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]['close'], 1.5)
        self.assertEqual(t.sent[-1]['params']['name'], 'mt5_query')
        self.assertEqual(t.sent[-1]['params']['arguments']['operation'], 'copy_rates_from_pos')

class TestHttpTransport(unittest.TestCase):
    def test_url_requise(self):
        with self.assertRaises(McpError):
            HttpTransport('')

if __name__ == '__main__':
    unittest.main()
