# Order Execution — validateur, machine à états et anti-doublon (Phase 5, parties pures).
# Règles du cahier des charges (§8, §9.3, §16) :
#   - SL du bon côté du prix, TP du bon côté, distances minimales du broker ;
#   - un ordre envoyé n'est pas un ordre exécuté : états distincts, « Position ouverte »
#     uniquement après confirmation d'exécution par cTrader ;
#   - identifiant de traçabilité par signal (clientOrderId) pour éviter les doublons
#     lors d'une reconnexion ou d'une réponse perdue ;
#   - un ordre au résultat incertain doit être réconcilié, jamais renvoyé aveuglément.
ORDER_TYPES = ('MARKET', 'LIMIT', 'STOP', 'STOP_LIMIT', 'MARKET_RANGE')
SIDES = ('BUY', 'SELL')


class ValidationError(Exception):
    pass


def validate_signal(sig, min_distance=0.0):
    """Valide la cohérence d'un signal {side, entry, stop, tp, type?}.

    Retourne {'ok': bool, 'errors': [str]}. Ne calcule pas le volume (Risk Engine).
    """
    errors = []
    side = str(sig.get('side', '')).upper()
    if side not in SIDES:
        errors.append('SIDE_INVALIDE : %r (attendu BUY ou SELL)' % sig.get('side'))
        return {'ok': False, 'errors': errors}
    otype = str(sig.get('type', 'MARKET')).upper()
    if otype not in ORDER_TYPES:
        errors.append('TYPE_INVALIDE : %r' % sig.get('type'))
    try:
        entry, stop, tp = float(sig['entry']), float(sig['stop']), float(sig['tp'])
    except (KeyError, TypeError, ValueError):
        return {'ok': False, 'errors': ['NIVEAUX_MANQUANTS : entry/stop/tp requis et numériques']}
    if entry <= 0:
        errors.append('ENTRY_INVALIDE : prix <= 0')
    if side == 'BUY':
        if stop >= entry:
            errors.append('STOP_DU_MAUVAIS_COTE : pour un BUY, le SL doit être sous l entrée')
        if tp <= entry:
            errors.append('TP_DU_MAUVAIS_COTE : pour un BUY, le TP doit être au-dessus de l entrée')
    else:
        if stop <= entry:
            errors.append('STOP_DU_MAUVAIS_COTE : pour un SELL, le SL doit être au-dessus de l entrée')
        if tp >= entry:
            errors.append('TP_DU_MAUVAIS_COTE : pour un SELL, le TP doit être sous l entrée')
    if min_distance > 0 and entry > 0 and abs(entry - stop) < min_distance:
        errors.append('DISTANCE_MIN : |entrée - SL| = %s < minimum broker %s'
                      % (abs(entry - stop), min_distance))
    if otype in ('LIMIT', 'STOP') and sig.get('price') is None and entry <= 0:
        errors.append('PRIX_MANQUANT : %s exige un prix de déclenchement' % otype)
    return {'ok': not errors, 'errors': errors}


EXECUTION_STATES = ('CREATED', 'SENT', 'ACCEPTED', 'EXECUTED', 'PARTIAL', 'REJECTED',
                    'CANCELLED', 'EXPIRED')

# Transitions autorisées : un ordre envoyé n'est jamais rétrogradé, un état final est final.
_TRANSITIONS = {
    'CREATED': ('SENT', 'CANCELLED'),
    'SENT': ('ACCEPTED', 'REJECTED', 'CANCELLED', 'EXPIRED'),
    'ACCEPTED': ('EXECUTED', 'PARTIAL', 'REJECTED', 'CANCELLED', 'EXPIRED'),
    'PARTIAL': ('EXECUTED', 'PARTIAL', 'CANCELLED', 'REJECTED'),
}


class ExecutionOrder:
    """Machine à états d'un ordre + traçabilité du signal d'origine."""

    def __init__(self, client_order_id, signal_id):
        if not client_order_id or not signal_id:
            raise ValueError('client_order_id et signal_id requis')
        self.client_order_id = str(client_order_id)
        self.signal_id = signal_id
        self.state = 'CREATED'
        self.history = [('CREATED', None)]

    def transition(self, new_state, detail=None):
        if new_state not in EXECUTION_STATES:
            raise ValidationError('état inconnu : %r' % new_state)
        allowed = _TRANSITIONS.get(self.state, ())
        if new_state not in allowed:
            raise ValidationError('transition interdite : %s → %s'
                                  % (self.state, new_state))
        if new_state == 'PARTIAL' and self.state == 'PARTIAL':
            pass  # exécution partielle supplémentaire : autorisée
        self.state = new_state
        self.history.append((new_state, detail))
        return self.state

    @property
    def is_open_confirmed(self):
        """« Position ouverte » uniquement après exécution confirmée (règle §8.4)."""
        return self.state in ('EXECUTED', 'PARTIAL')

    @property
    def is_final(self):
        return self.state in ('EXECUTED', 'REJECTED', 'CANCELLED', 'EXPIRED')

    @property
    def is_uncertain(self):
        """Envoyé sans réponse : doit être réconcilié, jamais renvoyé aveuglément."""
        return self.state in ('CREATED', 'SENT')


class OrderTracker:
    """Anti-doublon : un signal → un seul clientOrderId, jamais deux envois."""

    def __init__(self):
        self._by_signal = {}
        self._orders = {}

    def register(self, signal_id, client_order_id):
        """Associe un signal à son clientOrderId. Refuse un second ordre pour le même signal."""
        if signal_id in self._by_signal:
            existing = self._by_signal[signal_id]
            raise ValidationError(
                'DOUBLON_BLOQUE : le signal %s a déjà le clientOrderId %s'
                % (signal_id, existing.client_order_id))
        order = ExecutionOrder(client_order_id, signal_id)
        self._by_signal[signal_id] = order
        self._orders[client_order_id] = order
        return order

    def get_by_signal(self, signal_id):
        return self._by_signal.get(signal_id)

    def get(self, client_order_id):
        return self._orders.get(client_order_id)

    def uncertain_orders(self):
        """Ordres au résultat incertain → à réconcilier (ProtoOAReconcileReq) au retour."""
        return [o for o in self._orders.values() if o.is_uncertain]
