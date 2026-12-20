# Market Data — conversions et fenêtres de requêtes (Phase 3).
# Règles du tutoriel officiel « Attain symbol data » :
#   - prix relatifs Open API en 1/100000e, à arrondir aux décimales du symbole ;
#   - trendbar : low + deltas, puis /100000 ;
#   - ticks historiques : fenêtres de 7 jours maximum (604800000 ms) ;
#   - abonnement live : ProtoOASubscribeSpotsReq AVANT ProtoOASubscribeLiveTrendbarReq.
PRICE_SCALE = 100000
TICK_WINDOW_MAX_MS = 604800000  # 7 jours

# ProtoOATrendbarPeriod — valeurs vérifiées dans le SDK officiel 0.9.2.
TRENDBAR_PERIODS = {
    'M1': 1, 'M2': 2, 'M3': 3, 'M4': 4, 'M5': 5,
    'M10': 6, 'M15': 7, 'M30': 8,
    'H1': 9, 'H4': 10, 'H12': 11,
    'D1': 12, 'W1': 13, 'MN1': 14,
}

_PERIOD_SECONDS = {
    'M1': 60, 'M2': 120, 'M3': 180, 'M4': 240, 'M5': 300,
    'M10': 600, 'M15': 900, 'M30': 1800,
    'H1': 3600, 'H4': 14400, 'H12': 43200,
    'D1': 86400, 'W1': 604800, 'MN1': 2592000,
}


def relative_to_price(relative, digits):
    """Convertit un prix relatif Open API en prix réel arrondi aux décimales du symbole."""
    return round(relative / PRICE_SCALE, int(digits))


def trendbar_to_ohlc(tb, digits):
    """ProtoOATrendbar → bougie OHLC réelle (low + deltas, puis /100000)."""
    low = tb.low
    return {
        'open': relative_to_price(low + tb.deltaOpen, digits),
        'high': relative_to_price(low + tb.deltaHigh, digits),
        'low': relative_to_price(low, digits),
        'close': relative_to_price(low + tb.deltaClose, digits),
        'volume': getattr(tb, 'volume', 0),
        'timestamp': getattr(tb, 'utcTimestampInMinutes', 0) * 60,
    }


def period_seconds(tf):
    if tf not in _PERIOD_SECONDS:
        raise ValueError('timeframe inconnu : %s' % tf)
    return _PERIOD_SECONDS[tf]


def chunk_windows(from_ms, to_ms, tf, max_bars=3000):
    """Découpe [from_ms, to_ms] en fenêtres respectant la limite de barres par requête.

    Contraintes officielles de distance from/to selon la période — on reste
    conservateur en limitant chaque requête à max_bars bougies.
    """
    step = period_seconds(tf) * 1000
    span = max(0, int(to_ms) - int(from_ms))
    window = max(step, max_bars * step)
    out = []
    start = int(from_ms)
    while start <= int(to_ms):
        end = min(int(to_ms), start + window)
        out.append((start, end))
        start = end + 1
    return out


def tick_windows(from_ms, to_ms):
    """Découpe une plage en fenêtres ≤ 7 jours (limite officielle des ticks historiques)."""
    out = []
    start = int(from_ms)
    while start <= int(to_ms):
        end = min(int(to_ms), start + TICK_WINDOW_MAX_MS)
        out.append((start, end))
        start = end + 1
    return out


def spot_to_prices(event, digits_by_symbol):
    """ProtoOASpotEvent → {'symbolId', 'bid', 'ask'} en prix réels (champs optionnels)."""
    digits = int(digits_by_symbol.get(event.symbolId, 5))
    out = {'symbolId': event.symbolId}
    if event.HasField('bid'):
        out['bid'] = relative_to_price(event.bid, digits)
    if event.HasField('ask'):
        out['ask'] = relative_to_price(event.ask, digits)
    return out
