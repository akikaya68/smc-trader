import unittest
from unittest import mock
from config import Config
from ctrader import auth

class TestAuthUrl(unittest.TestCase):
    def test_url_contient_client_id_public_pas_de_secret(self):
        cfg = Config('mon-id', 'SECRET', 'demo', redirect_uri='https://vps.example/oauth')
        url = auth.build_auth_url(cfg)
        self.assertIn('https://id.ctrader.com/my/settings/openapi/grantingaccess/', url)
        self.assertIn('client_id=mon-id', url)
        self.assertIn('scope=trading', url)
        self.assertIn('product=web', url)
        self.assertNotIn('SECRET', url)

    def test_url_sans_client_id_refusee(self):
        with self.assertRaises(ValueError):
            auth.build_auth_url(Config('', 'sec', 'demo'))

    def test_exchange_code_requete_et_parse(self):
        cfg = Config('id', 'sec', 'demo', redirect_uri='https://vps.example/oauth')
        captured = {}
        class Resp:
            def __enter__(self): return self
            def __exit__(self, *a): pass
            def read(self):
                return b'{"accessToken":"AT","refreshToken":"RT"}'
        def fake_urlopen(req, timeout):
            captured['url'] = req.full_url
            return Resp()
        with mock.patch('urllib.request.urlopen', fake_urlopen):
            data = auth.exchange_code(cfg, 'LE_CODE')
        self.assertEqual(data['accessToken'], 'AT')
        self.assertIn('grant_type=authorization_code', captured['url'])
        self.assertIn('code=LE_CODE', captured['url'])
        self.assertIn('client_secret=sec', captured['url'])

    def test_refresh_tokens(self):
        cfg = Config('id', 'sec', 'demo')
        class Resp:
            def __enter__(self): return self
            def __exit__(self, *a): pass
            def read(self): return b'{"accessToken":"AT2","refreshToken":"RT2"}'
        with mock.patch('urllib.request.urlopen', lambda req, timeout: Resp()):
            data = auth.refresh_tokens(cfg, 'RT')
        self.assertEqual(data['accessToken'], 'AT2')

    def test_reponse_inattendue_refusee(self):
        cfg = Config('id', 'sec', 'demo')
        class Resp:
            def __enter__(self): return self
            def __exit__(self, *a): pass
            def read(self): return b'{"erreur":"x"}'
        with mock.patch('urllib.request.urlopen', lambda req, timeout: Resp()):
            with self.assertRaises(RuntimeError):
                auth.exchange_code(cfg, 'C')

if __name__ == '__main__':
    unittest.main()
