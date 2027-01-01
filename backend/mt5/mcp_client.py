# Client MCP (Model Context Protocol) pour MetaTrader 5 — données WellTrade.
# Le serveur MCP MT5 s'exécute sur la machine Windows où tourne le terminal
# MT5 WellTrade ; notre backend s'y connecte et ne consomme QUE des données
# de marché (bougies, tick, symboles). Aucun ordre n'est envoyé par ce module.
import json
import shlex
import subprocess
import urllib.request

PROTOCOL_VERSION = '2024-11-05'


class McpError(Exception):
    pass


class StdioTransport:
    """Transport local : le serveur MCP est lancé comme sous-processus (JSON-Ligne)."""

    def __init__(self, command):
        self.command = shlex.split(command) if isinstance(command, str) else list(command)
        if not self.command:
            raise McpError('MT5_MCP_COMMAND est vide : commande du serveur MCP requise')
        self._proc = None

    def _ensure(self):
        if self._proc is None or self._proc.poll() is not None:
            self._proc = subprocess.Popen(
                self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL, text=True, bufsize=1)

    def send(self, payload):
        self._ensure()
        try:
            self._proc.stdin.write(json.dumps(payload) + '\n')
            self._proc.stdin.flush()
            if 'id' not in payload:
                return None  # notification : le serveur ne répond pas
            line = self._proc.stdout.readline()
        except Exception as e:
            raise McpError('E/S vers le serveur MCP MT5 : %s' % e)
        if not line:
            raise McpError('le serveur MCP MT5 ne répond pas (processus terminé ?)')
        try:
            return json.loads(line)
        except ValueError:
            raise McpError('réponse MCP non-JSON : %s' % line[:120])

    def close(self):
        proc = self._proc
        if proc is None:
            return
        try:
            if proc.poll() is None:
                try:
                    proc.stdin.close()
                except BrokenPipeError:
                    pass
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
        finally:
            for stream in (proc.stdin, proc.stdout, proc.stderr):
                if stream is not None and not stream.closed:
                    stream.close()
            self._proc = None


class HttpTransport:
    """Transport Streamable HTTP (JSON-RPC en POST) — serveur MCP distant."""

    def __init__(self, url, timeout=30):
        if not url:
            raise McpError('MT5_MCP_URL est vide : endpoint HTTP du serveur MCP requis')
        self.url, self.timeout = url, timeout

    def send(self, payload):
        req = urllib.request.Request(
            self.url, data=json.dumps(payload).encode('utf-8'), method='POST',
            headers={'Accept': 'application/json, text/event-stream',
                     'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                body = resp.read().decode('utf-8')
        except Exception as e:
            raise McpError('HTTP vers le serveur MCP MT5 : %s' % e)
        ct = ''
        try:
            ct = (resp.headers.get('Content-Type') or '').lower()
        except Exception:
            pass
        if 'text/event-stream' in ct:
            for line in body.splitlines():
                if line.startswith('data:'):
                    return json.loads(line[5:].strip())
            raise McpError('flux SSE sans donnée JSON')
        try:
            return json.loads(body)
        except ValueError:
            raise McpError('réponse HTTP non-JSON : %s' % body[:120])

    def close(self):
        pass


class McpClient:
    """Client JSON-RPC 2.0 minimal : initialize → tools/list → tools/call."""

    def __init__(self, transport, client_name='smc-trader-pro'):
        self.transport = transport
        self.client_name = client_name
        self._id = 0
        self.initialized = False

    def _rpc(self, method, params=None, notify=False):
        if notify:
            self.transport.send({'jsonrpc': '2.0', 'method': method, 'params': params or {}})
            return None
        self._id += 1
        resp = self.transport.send({'jsonrpc': '2.0', 'id': self._id,
                                    'method': method, 'params': params or {}})
        if resp.get('id') != self._id:
            raise McpError('id de réponse MCP inattendu : %s' % json.dumps(resp)[:120])
        if 'error' in resp and resp['error']:
            raise McpError('erreur MCP %s : %s' % (resp['error'].get('code'),
                                                   resp['error'].get('message')))
        return resp.get('result')

    def initialize(self):
        result = self._rpc('initialize', {
            'protocolVersion': PROTOCOL_VERSION, 'capabilities': {},
            'clientInfo': {'name': self.client_name, 'version': '1.0'}})
        self._rpc('notifications/initialized', notify=True)
        self.initialized = True
        return result

    def list_tools(self):
        result = self._rpc('tools/list')
        return [(t.get('name'), t.get('description') or '') for t in (result or {}).get('tools', [])]

    def call_tool(self, name, arguments=None):
        result = self._rpc('tools/call', {'name': name, 'arguments': arguments or {}})
        if not isinstance(result, dict):
            raise McpError('réponse tools/call inattendue')
        if result.get('isError'):
            raise McpError('outil MCP en erreur : %s' % json.dumps(result)[:200])
        texts = []
        for part in result.get('content') or []:
            if part.get('type') == 'text':
                texts.append(part.get('text') or '')
        raw = '\n'.join(texts).strip()
        try:
            parsed = json.loads(raw)
        except ValueError:
            return raw
        if isinstance(parsed, dict) and parsed.get('error'):
            raise McpError('outil MCP en erreur : %s' % parsed['error'])
        return parsed


# ── Normalisation des bougies ────────────────────────────────────────────────
_ALIASES = {'time': ('time', 'timestamp', 'datetime', 't'),
            'open': ('open', 'o'), 'high': ('high', 'h'),
            'low': ('low', 'l'), 'close': ('close', 'c'),
            'volume': ('volume', 'tick_volume', 'real_volume', 'v')}


def _first(d, keys):
    for k in keys:
        if k in d and d[k] is not None:
            return d[k]
    return None


_WRAPPER_KEYS = ('rates', 'candles', 'data', 'result', 'bars', 'rows')


def _unwrap(data, depth=3):
    """Descend dans les enveloppes {'rates': …}, {'result': {'data': …}}…"""
    for _ in range(depth):
        if not isinstance(data, dict):
            return data
        for k in _WRAPPER_KEYS:
            if k in data:
                data = data[k]
                break
        else:
            return data
    return data


def _column_rows(d):
    """Convertit un format en colonnes {'time': […], 'open': […]} en lignes."""
    cols = {}
    for field, aliases in _ALIASES.items():
        for a in aliases:
            if isinstance(d.get(a), list):
                cols[field] = d[a]
                break
    if not {'time', 'open', 'high', 'low', 'close'} <= set(cols):
        return None
    n = min(len(v) for v in cols.values())
    return [{f: cols[f][i] for f in cols} for i in range(n)]


def _row_from_list(row):
    """Ligne positionnelle façon MetaTrader5 : [time, o, h, l, c, tick_volume…]."""
    if isinstance(row, (list, tuple)) and len(row) >= 5:
        return {'time': row[0], 'open': row[1], 'high': row[2],
                'low': row[3], 'close': row[4],
                'volume': row[5] if len(row) > 5 else 0}
    return None


def _json_from_text(text):
    """Extrait le premier objet/tableau JSON d'un texte (préfixe ou suffixe décoratif)."""
    for opener in ('[', '{'):
        i = text.find(opener)
        if i >= 0:
            try:
                value, _ = json.JSONDecoder().raw_decode(text[i:])
                return value
            except ValueError:
                continue
    return None


def normalize_candles(data):
    """Normalise diverses sortes d'outils MCP MT5 vers [{time,o,h,l,c,volume}].

    Accepte : liste de dicts (clés complètes MetaTrader5 ou abrégées o/h/l/c),
    liste de listes positionnelles [time,o,h,l,c,volume], format en colonnes
    {'time': […], 'open': […], …}, ou objet enveloppe {'rates'/'candles'/
    'data'/'result'/'bars'/'rows': …} (imbriqué). Trie par temps croissant.
    """
    original = data
    if isinstance(data, str):
        data = _json_from_text(data)
    if isinstance(data, dict):
        unwrapped = _unwrap(data)
        if isinstance(unwrapped, dict):
            rows = _column_rows(unwrapped)
        else:
            rows = unwrapped
    else:
        rows = data
    if isinstance(rows, dict):
        rows = _column_rows(rows)
    if not isinstance(rows, list):
        raise McpError('format de bougies non reconnu : %s'
                       % json.dumps(original, default=str)[:200])
    out = []
    for d in rows:
        if not isinstance(d, dict):
            d = _row_from_list(d)
            if d is None:
                continue
        t = _first(d, _ALIASES['time'])
        o, h = _first(d, _ALIASES['open']), _first(d, _ALIASES['high'])
        l, c = _first(d, _ALIASES['low']), _first(d, _ALIASES['close'])
        if None in (t, o, h, l, c):
            continue
        out.append({'time': t, 'open': float(o), 'high': float(h),
                    'low': float(l), 'close': float(c),
                    'volume': float(_first(d, _ALIASES['volume']) or 0)})
    out.sort(key=lambda x: x['time'])
    return out


class Mt5Market:
    """Données de marché WellTrade via le serveur MCP MT5 (lecture seule)."""

    def __init__(self, client, tools=None):
        self.client = client
        self.tools = tools or {'candles': 'get_candles', 'tick': 'get_tick',
                               'symbols': 'list_symbols'}

    def ensure_init(self):
        if not self.client.initialized:
            self.client.initialize()

    def candles(self, symbol, timeframe, count=300):
        self.ensure_init()
        args = build_candles_args(self.tools['candles'], symbol, timeframe, count)
        raw = self.client.call_tool(self.tools['candles'], args)
        return normalize_candles(raw)


TOOLS_PRESETS = {
    'generic': {'candles': 'get_candles', 'tick': 'get_tick', 'symbols': 'list_symbols'},
    'cloudmeru': {'candles': 'mt5_query', 'tick': 'mt5_query', 'symbols': 'mt5_query'},
}


def build_candles_args(tool, symbol, timeframe, count):
    """Arguments tools/call selon le nom d'outil du serveur MCP.

    - outil générique 'get_candles' : {'symbol', 'timeframe', 'count'}
    - outil 'mt5_query' (Cloudmeru) : opération read-only whitelistée
      copy_rates_from_pos, jamais mt5_execute.
    """
    if tool == 'mt5_query':
        return {'operation': 'copy_rates_from_pos', 'symbol': symbol,
                'parameters': {'timeframe': timeframe, 'start_pos': 0, 'count': count}}
    return {'symbol': symbol, 'timeframe': timeframe, 'count': count}
