# Risk Engine — calcul du volume selon le risque choisi (Phase 4).
# Règles du cahier des charges (§9) :
#   - risque = montant fixe OU pourcentage de l'equity ;
#   - volume = risque autorisé / perte estimée pour une unité de volume ;
#   - respect strict de volume_min / volume_max / volume_step du broker ;
#   - refus si le volume minimal dépasse le risque maximal autorisé ;
#   - ne JAMAIS augmenter le risque pour rendre un ordre acceptable.
import math
from dataclasses import dataclass


@dataclass(frozen=True)
class SymbolSpec:
    """Spécifications réelles du symbole — à alimenter depuis le compte, jamais en dur."""
    symbol_id: int
    digits: int
    tick_size: float        # variation minimale de prix
    tick_value: float       # valeur monétaire d'un tick pour 1.0 lot (devise du compte)
    volume_min: float
    volume_max: float
    volume_step: float


class RiskError(Exception):
    pass


def risk_amount(mode, value, equity):
    """mode 'fixed' → montant ; mode 'percent' → equity × value/100."""
    if mode == 'fixed':
        amount = float(value)
    elif mode == 'percent':
        if equity is None or equity <= 0:
            raise RiskError('equity invalide pour le risque en pourcentage')
        amount = float(equity) * float(value) / 100.0
    else:
        raise RiskError("mode de risque inconnu : %s (attendu 'fixed' ou 'percent')" % mode)
    if amount <= 0:
        raise RiskError('le risque autorisé doit être strictement positif')
    return amount


def _snap_down(volume, step):
    if step <= 0:
        return volume
    steps = math.floor(volume / step + 1e-9)
    return round(steps * step, 10)


def volume_for_risk(amount, entry, stop, spec):
    """Calcule le volume autorisé. Retourne un dict :
    {'ok': bool, 'volume': float|None, 'loss_per_lot': float, 'reason': str|None}
    Aucune exception pour un refus métier : la raison est retournée à l'appelant.
    """
    entry, stop = float(entry), float(stop)
    distance = abs(entry - stop)
    if distance <= 0:
        return {'ok': False, 'volume': None, 'loss_per_lot': 0.0,
                'reason': 'STOP_INVALIDE : le stop est égal au prix d entrée'}
    if spec.tick_size <= 0 or spec.tick_value <= 0:
        return {'ok': False, 'volume': None, 'loss_per_lot': 0.0,
                'reason': 'SPEC_INVALIDE : tick_size/tick_value du symbole manquants'}
    ticks = distance / spec.tick_size
    loss_per_lot = ticks * spec.tick_value
    if loss_per_lot <= 0:
        return {'ok': False, 'volume': None, 'loss_per_lot': loss_per_lot,
                'reason': 'SPEC_INVALIDE : perte par lot nulle'}
    raw = float(amount) / loss_per_lot
    volume = _snap_down(raw, spec.volume_step)

    if volume < spec.volume_min:
        loss_min = loss_per_lot * spec.volume_min
        if loss_min > float(amount):
            return {'ok': False, 'volume': None, 'loss_per_lot': loss_per_lot,
                    'reason': 'RISQUE_MIN_DEPASSE : le plus petit volume autorisé (%s) '
                              'risquerait %s > %s' % (spec.volume_min, loss_min, amount)}
        return {'ok': True, 'volume': spec.volume_min, 'loss_per_lot': loss_per_lot,
                'reason': 'VOLUME_MIN_APPLIQUE'}
    if volume > spec.volume_max:
        loss_max = loss_per_lot * spec.volume_max
        if loss_max > float(amount):
            return {'ok': False, 'volume': None, 'loss_per_lot': loss_per_lot,
                    'reason': 'RISQUE_MIN_DEPASSE : le volume maximal autorisé (%s) '
                              'risquerait %s > %s' % (spec.volume_max, loss_max, amount)}
        return {'ok': True, 'volume': spec.volume_max, 'loss_per_lot': loss_per_lot,
                'reason': 'VOLUME_MAX_APPLIQUE'}
    return {'ok': True, 'volume': volume, 'loss_per_lot': loss_per_lot, 'reason': None}
