# Data Ingestion Engine — socle sentiment MSIE — /api/sentiment (lot 4.2).
# Sources (D-009) :
#   - CFTC Commitments of Traders, rapport Legacy Futures Only
#     (dataset Socrata publicreporting.cftc.gov 6dca-aqww, sans clé).
#     Hebdomadaire : positions de référence du mardi, publication le vendredi
#     -> décalage >= 3 jours documenté, toujours reflété par la date du rapport.
#   - VIX via FRED (VIXCLS) — réutilise le cache et la clé FRED_API_KEY du
#     socle fondamental (fundamental.py, non modifié).
# Faits, pas de score final : la classification sentimentale est calculée côté
# frontend (lot 4.4). Aucune valeur inventée : INSUFFICIENT_DATA avec raison.
import json
import time

from fundamental import _cached, parse_fred  # cache stale-aware + parsing testés

COT_URL = 'https://publicreporting.cftc.gov/resource/6dca-aqww.json'
COT_TTL = 12 * 60 * 60       # 12 h : données hebdomadaires
VIX_TTL = 60 * 60            # 1 h, aligné sur le socle fondamental
COT_WEEKS = 60               # ~14 mois d'historique pour le percentile
TIMEOUT = 15

# Instrument -> contrat CFTC exact (vérifié sur l'API, 26/12/2026).
COT_MAP = {
    'EURUSD': 'EURO FX',
    'GBPUSD': 'BRITISH POUND STERLING',
    'USDJPY': 'JAPANESE YEN',
    'USDCHF': 'SWISS FRANC',
    'AUDUSD': 'AUSTRALIAN DOLLAR',
    'USDCAD': 'CANADIAN DOLLAR',
    'NZDUSD': 'NEW ZEALAND DOLLAR',
    'XAUUSD': 'GOLD',
    'XAGUSD': 'SILVER',
}


def fetch_url(url, timeout=TIMEOUT):
    import urllib.request
    req = urllib.request.Request(url, headers={
        'User-Agent': 'SMCWelltradeBridge/1.0 (sentiment relay)'})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        if resp.status != 200:
            raise RuntimeError('HTTP %s' % resp.status)
        return resp.read().decode('utf-8')


def parse_cot(raw, limit=COT_WEEKS):
    """Lignes Socrata -> [{'date','long','short','net','oi'}] triées desc.
    Le champ net n'existe pas dans le dataset : long - short."""
    out = []
    for r in raw or []:
        if not isinstance(r, dict) or not r.get('report_date_as_yyyy_mm_dd'):
            continue
        try:
            lng = float(r['noncomm_positions_long_all'])
            sht = float(r['noncomm_positions_short_all'])
            oi = float(r.get('open_interest_all') or 0)
        except (KeyError, TypeError, ValueError):
            continue
        out.append({
            'date': str(r['report_date_as_yyyy_mm_dd'])[:10],
            'long': lng, 'short': sht, 'net': lng - sht, 'oi': oi,
        })
    out.sort(key=lambda x: x['date'], reverse=True)
    return out[:max(1, int(limit))]


def percentile_rank(value, history):
    """Part (0-100) des valeurs d'historique <= value."""
    if not history:
        return None
    below = sum(1 for v in history if v <= value)
    return round(100.0 * below / len(history), 1)


def cot_history(symbol, fetcher=fetch_url, now=time.time):
    """Positionnement COT pour un instrument. Faits : net, changement,
    percentile 0-100 sur l'historique, décalage de publication."""
    sym = str(symbol or '').strip().upper()
    contract = COT_MAP.get(sym)
    if not contract:
        return {'status': 'INSUFFICIENT_DATA',
                'reason': 'instrument hors couverture COT (%s)' % (sym or 'vide')}

    def producer():
        url = ('%s?contract_market_name=%s&$order=report_date_as_yyyy_mm_dd DESC&$limit=%d'
               % (COT_URL, contract.replace(' ', '%20'), COT_WEEKS))
        return parse_cot(json.loads(fetcher(url)))

    try:
        rows, stale = _cached('cot:%s' % sym, COT_TTL, producer, now)
    except Exception as e:
        return {'status': 'INSUFFICIENT_DATA', 'reason': str(e), 'contract': contract}
    if not rows:
        return {'status': 'INSUFFICIENT_DATA', 'contract': contract,
                'reason': 'aucun rapport COT exploitable'}
    latest, prev = rows[0], (rows[1] if len(rows) > 1 else None)
    nets = [r['net'] for r in rows]
    return {'status': 'ok', 'contract': contract, 'stale': stale,
            'latest': latest, 'prevNet': prev['net'] if prev else None,
            'change': round(latest['net'] - prev['net'], 1) if prev else None,
            'percentile': percentile_rank(latest['net'], nets),
            'weeks': len(rows), 'note': 'positions de référence du mardi, publication vendredi'}


def vix(api_key=None, fetcher=fetch_url, now=time.time):
    """VIX (clôture) via FRED VIXCLS — même clé que le socle fondamental."""
    import fundamental as f
    key = (api_key if api_key is not None else f.os.environ.get('FRED_API_KEY', '')).strip()
    if not key:
        return {'status': 'INSUFFICIENT_DATA', 'reason': 'cle FRED absente (variable FRED_API_KEY)'}
    url = ('%s?series_id=VIXCLS&api_key=%s&file_type=json&sort_order=desc&limit=6'
           % (f.FRED_BASE, key))

    def producer():
        return parse_fred(json.loads(fetcher(url)))

    try:
        rows, stale = _cached('sentiment:vix', VIX_TTL, producer, now)
    except Exception as e:
        return {'status': 'INSUFFICIENT_DATA', 'reason': str(e)}
    if not rows:
        return {'status': 'INSUFFICIENT_DATA', 'reason': 'aucune observation VIX'}
    return {'status': 'ok', 'value': rows[0]['value'], 'date': rows[0]['date'],
            'stale': stale, 'note': 'VIX = options S&P 500, pas une mesure universelle (CDC 9.1)'}


def sentiment_data(symbol='', api_key=None, fetcher=fetch_url, now=time.time):
    """Payload /api/sentiment : positionnement COT + VIX, faits structurés."""
    sym = str(symbol or '').strip().upper()
    sources = {}
    try:
        sources['cot'] = cot_history(sym, fetcher, now)
    except Exception as e:
        sources['cot'] = {'status': 'INSUFFICIENT_DATA', 'reason': str(e)}
    try:
        sources['vix'] = vix(api_key, fetcher, now)
    except Exception as e:
        sources['vix'] = {'status': 'INSUFFICIENT_DATA', 'reason': str(e)}
    usable = any(s.get('status') == 'ok' for s in sources.values())
    return {'symbol': sym, 'ok': True,
            'status': 'ok' if usable else 'INSUFFICIENT_DATA',
            'sources': sources, 'asOf': int(now())}
