# Pont WellTrade — validation des requêtes bougies et mise en forme pour l'UI.
# Le pont est STRICTEMENT en lecture : il interroge le serveur MCP MT5 (données de
# marché du terminal WellTrade) et ne connaît aucun outil d'ordre.
MT5_TFS = ('M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN1')
MAX_CANDLES = 1000


class BridgeError(Exception):
    """Requête invalide (symbole, timeframe, count) — réponse HTTP 400."""


def _epoch_seconds(t):
    """Convertit un temps MT5 (epoch s/ms, numérique ou ISO) en secondes entières."""
    if isinstance(t, (int, float)):
        v = float(t)
        return int(v / 1000.0) if v > 1e11 else int(v)
    s = str(t).strip()
    try:
        v = float(s)
        return int(v / 1000.0) if v > 1e11 else int(v)
    except ValueError:
        pass
    from datetime import datetime, timezone
    dt = datetime.fromisoformat(s.replace('Z', '+00:00'))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp())


def to_ui_candle(k):
    """Bougie MCP {time,open,high,low,close[,volume]} → format UI {time,open,high,low,close}."""
    return {'time': _epoch_seconds(k['time']),
            'open': float(k['open']), 'high': float(k['high']),
            'low': float(k['low']), 'close': float(k['close'])}


class WelltradeBridge:
    def __init__(self, market):
        self.market = market

    def candles(self, symbol, tf, count=300):
        symbol = str(symbol or '').strip()
        if not symbol:
            raise BridgeError('paramètre symbol requis')
        tf = str(tf or '').strip().upper()
        if tf not in MT5_TFS:
            raise BridgeError('timeframe invalide : %s (autorisés : %s)'
                              % (tf or '(vide)', ', '.join(MT5_TFS)))
        try:
            count = int(count)
        except (TypeError, ValueError):
            raise BridgeError('count doit être un entier')
        count = max(1, min(count, MAX_CANDLES))
        raw = self.market.candles(symbol, tf, count)
        if not isinstance(raw, list):
            raise BridgeError('le serveur MCP MT5 n\'a pas renvoyé de liste de bougies')
        out = []
        for k in raw:
            if not isinstance(k, dict) or None in (k.get('time'), k.get('open'),
                                                   k.get('high'), k.get('low'), k.get('close')):
                continue
            try:
                out.append(to_ui_candle(k))
            except (TypeError, ValueError):
                continue
        return out

    def price(self, symbol):
        """Dernier cours connu = close de la dernière bougie M1."""
        c = self.candles(symbol, 'M1', 1)
        return c[-1]['close'] if c else None
