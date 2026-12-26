# Data Ingestion Engine — socle fondamental FIE — /api/fundamental.
# Sources du premier lot (D-009) :
#   - FRED (api.stlouisfed.org) : rendements US, pente, taux réel, VIX,
#     macro mensuelle. Clé API gratuite en variable d'environnement
#     FRED_API_KEY — jamais dans le code ni le dépôt (directive 6 CDC v2.0).
#   - ECB Data Portal (data-api.ecb.europa.eu) : taux de change de référence
#     EUR, sans clé, format csvdata.
# Lecture seule : GET uniquement. Cache par série. Aucune valeur inventée :
# donnée absente/périmée -> statut explicite INSUFFICIENT_DATA avec raison.
import csv
import io
import json
import os
import threading
import time
import urllib.request

FRED_BASE = 'https://api.stlouisfed.org/fred/series/observations'
ECB_BASE = 'https://data-api.ecb.europa.eu/service/data/EXR'
FRED_TTL = 60 * 60        # 1 h : séries lentes (§4 conception)
ECB_TTL = 6 * 60 * 60     # 6 h : taux de référence quotidiens
TIMEOUT = 15

# Séries FRED retenues (lot 4.1) — piliers CDC 6.1, 6.2, 6.6 + VIX (9.1).
FRED_SERIES = {
    'DGS2': {'label': 'Rendement US 2 ans', 'unit': '%', 'freq': 'daily'},
    'DGS10': {'label': 'Rendement US 10 ans', 'unit': '%', 'freq': 'daily'},
    'T10Y2Y': {'label': 'Pente 10 ans - 2 ans', 'unit': '%', 'freq': 'daily'},
    'DFII10': {'label': 'Taux réel US 10 ans (TIPS)', 'unit': '%', 'freq': 'daily'},
    'VIXCLS': {'label': 'VIX (clôture)', 'unit': 'idx', 'freq': 'daily'},
    'FEDFUNDS': {'label': 'Taux directeur FED (effectif)', 'unit': '%', 'freq': 'monthly'},
    'UNRATE': {'label': 'Chômage US', 'unit': '%', 'freq': 'monthly'},
    'CPIAUCSL': {'label': 'CPI US (indice)', 'unit': 'idx', 'freq': 'monthly'},
}
# Devises de référence ECB (EXR/D.<CCY>.EUR.SP00.A) — pilier 6.3.
ECB_CURRENCIES = ['USD', 'GBP', 'JPY', 'CHF', 'AUD', 'CAD', 'NZD']

_lock = threading.Lock()
_cache = {}  # clé -> {'at': float, 'data': ...}


def fetch_url(url, timeout=TIMEOUT):
    """Télécharge une URL (injectable dans les tests)."""
    req = urllib.request.Request(url, headers={
        'User-Agent': 'SMCWelltradeBridge/1.0 (fundamental relay)'})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        if resp.status != 200:
            raise RuntimeError('HTTP %s' % resp.status)
        return resp.read().decode('utf-8')


def _cached(key, ttl, producer, now=time.time):
    """Cache générique par clé. Retourne (data, stale). Ne lève pas : en cas
    d'échec réseau, sert le cache périmé avec stale=True si disponible."""
    with _lock:
        entry = _cache.get(key)
        if entry and (now() - entry['at']) < ttl:
            return entry['data'], False
    try:
        data = producer()
    except Exception as e:
        if entry:
            return entry['data'], True
        raise
    with _lock:
        _cache[key] = {'at': now(), 'data': data}
    return data, False


def parse_fred(raw, limit=6):
    """Observations FRED JSON -> [{'date','value'}] triées desc, '.' écarté."""
    obs = (raw or {}).get('observations') or []
    out = []
    for o in obs:
        if not isinstance(o, dict):
            continue
        v = str(o.get('value') or '').strip()
        if v in ('', '.'):
            continue
        try:
            out.append({'date': str(o.get('date')), 'value': float(v)})
        except ValueError:
            continue
    out.sort(key=lambda x: x['date'], reverse=True)
    return out[:max(1, int(limit))]


def parse_ecb_csv(text):
    """csvdata ECB -> {'<CCY>': {'rate','date'}} pour la dernière observation."""
    rows = list(csv.DictReader(io.StringIO(text or '')))
    if not rows or 'OBS_VALUE' not in rows[0] or 'TIME_PERIOD' not in rows[0]:
        raise RuntimeError('csvdata ECB inattendu')
    r = rows[0]
    return {'rate': float(r['OBS_VALUE']), 'date': str(r['TIME_PERIOD'])}


def fred_series(api_key=None, fetcher=fetch_url, now=time.time):
    """Toutes les séries FRED curatées. statut 'ok' ou 'INSUFFICIENT_DATA'."""
    key = (api_key if api_key is not None else os.environ.get('FRED_API_KEY', '')).strip()
    out = {}
    if not key:
        return {'status': 'INSUFFICIENT_DATA',
                'reason': 'cle FRED absente (variable FRED_API_KEY)'}
    for sid, meta in FRED_SERIES.items():
        url = ('%s?series_id=%s&api_key=%s&file_type=json&sort_order=desc&limit=6'
               % (FRED_BASE, sid, key))
        try:
            data, stale = _cached('fred:%s' % sid, FRED_TTL,
                                  lambda u=url: parse_fred(json.loads(fetcher(u))), now)
        except Exception as e:
            out[sid] = dict(meta, status='INSUFFICIENT_DATA', reason=str(e), history=[])
            continue
        last = data[0] if data else None
        out[sid] = dict(meta,
                        status='INSUFFICIENT_DATA' if not last else 'ok',
                        reason='' if last else 'aucune observation exploitable',
                        value=last['value'] if last else None,
                        date=last['date'] if last else None,
                        stale=stale, history=data)
    return {'status': 'ok', 'series': out}


def ecb_rates(fetcher=fetch_url, now=time.time):
    """Taux de référence EUR vs devises ECB. statut par devise."""
    out = {}
    for ccy in ECB_CURRENCIES:
        url = '%s/D.%s.EUR.SP00.A?lastNObservations=1&format=csvdata' % (ECB_BASE, ccy)
        try:
            data, stale = _cached('ecb:%s' % ccy, ECB_TTL,
                                  lambda u=url: parse_ecb_csv(fetcher(u)), now)
        except Exception as e:
            out[ccy] = {'status': 'INSUFFICIENT_DATA', 'reason': str(e)}
            continue
        out[ccy] = {'status': 'ok', 'rate': data['rate'], 'date': data['date'],
                    'stale': stale}
    usable = any(v.get('status') == 'ok' for v in out.values())
    return {'status': 'ok' if usable else 'INSUFFICIENT_DATA',
            'reason': '' if usable else 'aucune devise ECB disponible',
            'rates': out}


def bias_data(symbol='', api_key=None, fetcher=fetch_url, now=time.time):
    """Payload /api/fundamental : indicateurs structurés + fraîcheur.
    Le score de biais est calculé côté frontend (lot 4.3) — ici, les faits."""
    sym = str(symbol or '').strip().upper()
    sources = {}
    try:
        sources['fred'] = fred_series(api_key, fetcher, now)
    except Exception as e:
        sources['fred'] = {'status': 'INSUFFICIENT_DATA', 'reason': str(e)}
    try:
        sources['ecb'] = ecb_rates(fetcher, now)
    except Exception as e:
        sources['ecb'] = {'status': 'INSUFFICIENT_DATA', 'reason': str(e)}
    usable = any(v.get('status') == 'ok' for v in sources.values())
    return {'symbol': sym, 'ok': True,
            'status': 'ok' if usable else 'INSUFFICIENT_DATA',
            'sources': sources, 'asOf': int(now())}
