# Connecteur cTrader Open API (lecture) — Phase 2.
# Mono-utilisateur : le cTrader ID configuré dans le .env du VPS, rien d'autre.
# Flux : connexion TCP/Protobuf → auth application → auth compte → comptes/symboles.
# L'import du SDK est paresseux : les tests tournent sans Twisted ni réseau.
from ctrader.rate_limiter import RateLimiter

GENERAL_RPS = 50     # limite officielle hors historique
HISTORY_RPS = 5      # limite officielle historique

class CtraderConnector:
    """Machine à états de lecture sur un compte (démo ou réel selon la Config).

    Callbacks (à poser avant start) :
      on_accounts(accounts)  — liste des comptes autorisés (compte → ctidTraderAccountId…)
      on_symbols(symbols)    — liste des symboles du compte authentifié
      on_notice(text)        — progression / informations
      on_error(text)         — erreurs fatales
    """

    def __init__(self, cfg, on_accounts=None, on_symbols=None, on_notice=None, on_error=None,
                 on_spot=None):
        self.cfg = cfg
        self.on_accounts = on_accounts
        self.on_symbols = on_symbols
        self.on_spot = on_spot or (lambda p: None)
        self.on_notice = on_notice or (lambda t: None)
        self.on_error = on_error or (lambda t: None)
        self.limiter = RateLimiter(GENERAL_RPS)
        self.history_limiter = RateLimiter(HISTORY_RPS)
        self._client = None
        self._account_authed = False
        self._heartbeat = None
        self._digits_by_symbol = {}

    # ── SDK (imports paresseux) ─────────────────────────────────────────────
    def _sdk(self):
        from ctrader_open_api import Client, EndPoints, TcpProtocol
        return Client, EndPoints, TcpProtocol

    def _pb(self):
        from ctrader_open_api.messages.OpenApiMessages_pb2 import (
            ProtoOAApplicationAuthReq, ProtoOAGetAccountListByAccessTokenReq,
            ProtoOAAccountAuthReq, ProtoOASymbolsListReq)
        from ctrader_open_api.messages.OpenApiModelMessages_pb2 import ProtoOAPayloadType
        from ctrader_open_api.messages.OpenApiCommonMessages_pb2 import ProtoHeartbeatEvent
        return (ProtoOAApplicationAuthReq, ProtoOAGetAccountListByAccessTokenReq,
                ProtoOAAccountAuthReq, ProtoOASymbolsListReq, ProtoOAPayloadType,
                ProtoHeartbeatEvent)

    # ── Cycle de vie ────────────────────────────────────────────────────────
    def start(self):
        Client, EndPoints, TcpProtocol = self._sdk()
        from config import host_for
        host, port = host_for(self.cfg)
        self.on_notice('Connexion à %s:%s (%s)…' % (host, port, self.cfg.environment))
        self._client = Client(host, port, TcpProtocol)
        self._client.setConnectedCallback(lambda c: self._on_connected())
        self._client.setDisconnectedCallback(lambda c, r: self.on_error('Déconnecté (%s)' % (r,)))
        self._client.setMessageReceivedCallback(lambda _, m: self._on_message(m))
        self._client.startService()

    def stop(self):
        if self._heartbeat and self._heartbeat.running:
            self._heartbeat.stop()
        self._heartbeat = None
        if self._client:
            self._client.stopService()

    def _start_heartbeat(self):
        """Doc officielle : ProtoHeartbeatEvent toutes les 10 s pour garder la connexion."""
        from twisted.internet.task import LoopingCall
        if self._heartbeat is None:
            self._heartbeat = LoopingCall(self._send_heartbeat)
            self._heartbeat.start(10.0, now=False)

    def _send_heartbeat(self):
        (_, _, _, _, _, Heartbeat) = self._pb()
        if self._client:
            self._send(Heartbeat(timestamp=int(__import__('time').time() * 1000)))

    def _send(self, req):
        self.limiter.reserve()
        return self._client.send(req)

    # ── Machine à états ─────────────────────────────────────────────────────
    def _on_connected(self):
        (AppAuth, _, _, _, _, _) = self._pb()
        self.on_notice('Authentification de l’application…')
        self._start_heartbeat()
        self._send(AppAuth(clientId=self.cfg.client_id, clientSecret=self.cfg.client_secret))

    def _on_message(self, message):
        from ctrader_open_api import Protobuf
        (_, GetAccounts, AccountAuth, Symbols, PT, _) = self._pb()
        try:
            res = Protobuf.extract(message)
        except Exception:
            return
        pt = message.payloadType
        if pt == PT.PROTO_OA_APPLICATION_AUTH_RES:
            if not self.cfg.access_token:
                self.on_error('Aucun CTRADER_ACCESS_TOKEN — lance d’abord `cli.py token <CODE>`.')
                return
            self.on_notice('Récupération des comptes autorisés…')
            self._send(GetAccounts(accessToken=self.cfg.access_token))
        elif pt == PT.PROTO_OA_GET_ACCOUNT_LIST_BY_ACCESS_TOKEN_RES:
            accounts = [{'ctid': a.ctidTraderAccountId,
                         'isLive': bool(a.isLive),
                         'broker': a.brokerName,
                         'currency': a.currency,
                         'leverage': a.leverage} for a in res.ctidTraderAccount]
            self._guard_environment(accounts)
            if self.on_accounts:
                self.on_accounts(accounts)
        elif pt == PT.PROTO_OA_ACCOUNT_AUTH_RES:
            self._account_authed = True
            self.on_notice('Compte %s authentifié — liste des symboles…' % self.cfg.account_id)
            self._send(Symbols(ctidTraderAccountId=self.cfg.account_id, includeArchivedSymbols=False))
        elif pt == PT.PROTO_OA_SYMBOLS_LIST_RES:
            symbols = [{'id': s.symbolId, 'name': s.symbolName,
                        'digits': s.digits} for s in res.symbol]
            self._digits_by_symbol = {s.symbolId: s.digits for s in res.symbol}
            if self.on_symbols:
                self.on_symbols(symbols)
        elif pt == PT.PROTO_OA_SPOT_EVENT:
            from ctrader import market_data
            self.on_spot(market_data.spot_to_prices(res, self._digits_by_symbol))
        elif pt == PT.PROTO_OA_ERROR_RES:
            self.on_error('Erreur cTrader : %s (code %s)' % (res.errorCode, res.errorCode))

    def _guard_environment(self, accounts):
        """Séparation démo/réel : en environnement démo, tout compte live est refusé."""
        if self.cfg.environment == 'demo':
            live = [a for a in accounts if a['isLive']]
            if live:
                self.on_error('ENVIRONNEMENT DÉMO mais comptes RÉELS renvoyés (%s) — ignorés par sécurité.'
                              % ', '.join(str(a['ctid']) for a in live))
        else:
            demo = [a for a in accounts if not a['isLive']]
            if demo:
                self.on_notice('%d compte(s) démo renvoyé(s) en environnement réel — ignorés.' % len(demo))

    # ── Actions de lecture ──────────────────────────────────────────────────
    def request_symbols(self, account_id=None):
        """Authentifie le compte puis demande la liste des symboles."""
        (_, _, AccountAuth, _, _, _) = self._pb()
        acc = int(account_id or self.cfg.account_id)
        if not acc:
            self.on_error('CTRADER_ACCOUNT_ID requis pour lister les symboles.')
            return
        self.on_notice('Authentification du compte %s…' % acc)
        self._send(AccountAuth(ctidTraderAccountId=acc, accessToken=self.cfg.access_token))
