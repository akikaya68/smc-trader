# Calendrier éco du pont WellTrade — /api/news.
# Relais du flux public ForexFactory (faireconomy.media), SANS clé API :
# le navigateur ne peut pas le lire directement (pas d'en-tête CORS chez
# l'hôte), mais le pont le peut — il a déjà le CORS pour la PWA.
# Lecture seule : GET uniquement, cache local 30 minutes.
import json
import threading
import time
import urllib.request

FEED_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json'
CACHE_TTL = 30 * 60  # secondes
TIMEOUT = 15

_lock = threading.Lock()
_cache = {'at': 0.0, 'events': None}


def fetch_feed(url=FEED_URL, timeout=TIMEOUT):
    """Télécharge le flux brut (injectable dans les tests)."""
    req = urllib.request.Request(url, headers={'User-Agent': 'SMCWelltradeBridge/1.0 (news relay)'})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        if resp.status != 200:
            raise RuntimeError('flux HTTP %s' % resp.status)
        return json.loads(resp.read().decode('utf-8'))


def normalize(raw):
    """Normalise le flux : liste d'événements triés par date.
    Champs : title, country, date (ISO), impact, forecast, previous."""
    out = []
    for e in raw or []:
        if not isinstance(e, dict) or not e.get('title') or not e.get('date'):
            continue
        out.append({
            'title': str(e.get('title'))[:120],
            'country': str(e.get('country') or '')[:4].upper(),
            'date': str(e.get('date')),
            'impact': str(e.get('impact') or 'Low').capitalize(),
            'forecast': str(e.get('forecast') or ''),
            'previous': str(e.get('previous') or ''),
        })
    out.sort(key=lambda x: x['date'])
    return out


def events(max_age=CACHE_TTL, fetcher=fetch_feed, now=time.time):
    """Événements en cache (30 min) ou re-téléchargés. Lève en cas d'échec."""
    with _lock:
        fresh = _cache['events'] is not None and (now() - _cache['at']) < max_age
        if not fresh:
            raw = fetcher()
            if not isinstance(raw, list):
                raise RuntimeError('flux inattendu (pas une liste)')
            _cache['events'] = normalize(raw)
            _cache['at'] = now()
        return list(_cache['events'])


def filter_events(evs, currencies=None, impacts=None, limit=60):
    """Filtre par devises (EUR, USD…) et impacts (High, Medium…), puis limite."""
    cur = {c.strip().upper() for c in (currencies or []) if c.strip()}
    imp = {i.strip().capitalize() for i in (impacts or []) if i.strip()}
    out = []
    for e in evs:
        if cur and e['country'] not in cur:
            continue
        if imp and e['impact'] not in imp:
            continue
        out.append(e)
    return out[:max(1, int(limit))]
