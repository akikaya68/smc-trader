# Limiteur de débit — limites officielles cTrader Open API :
# 50 requêtes/s/connexion (général), 5 requêtes/s/connexion (historique).
# Pur et testable : horloge injectable, aucune dépendance réseau.
from collections import deque

class RateLimiter:
    """Fenêtre glissante : delay(now) = attente nécessaire avant la prochaine requête."""

    def __init__(self, rps, max_burst=None, clock=None):
        self.rps = max(0.001, float(rps))
        self.max = int(max_burst or max(1, round(self.rps)))
        self.window = deque()
        self.clock = clock or __import__('time').monotonic

    def delay(self, now=None):
        """Secondes à attendre avant d'envoyer (0 = immédiat). Ne réserve rien."""
        now = self.clock() if now is None else now
        self._evict(now)
        if len(self.window) < self.max:
            return 0.0
        return max(0.0, self.window[0] + 1.0 / self.rps - now)

    def reserve(self, now=None):
        """Réserve un créneau : retourne l'attente (0 si immédiat) et enregistre l'envoi."""
        now = self.clock() if now is None else now
        d = self.delay(now)
        self.window.append(now + d)
        return d

    def _evict(self, now):
        horizon = now - 3600.0
        while self.window and self.window[0] < horizon:
            self.window.popleft()
