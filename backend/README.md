# Backend SMC TRADER PRO CFD — connecteur cTrader (Phase 2, lecture)

Mono-utilisateur : ton cTrader ID uniquement. Aucun secret dans le dépôt.

## Installation (VPS, Python 3.10+)
```bash
cd backend
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env   # puis remplir CLIENT_ID / CLIENT_SECRET
```

## OAuth (une fois)
```bash
python3 cli.py auth-url          # ouvrir l'URL, autoriser, copier le CODE de redirection
python3 cli.py token <CODE>      # → coller accessToken/refreshToken dans .env
```

## Lecture (démo d'abord)
```bash
python3 cli.py accounts          # comptes autorisés (l'environnement démo ignore le réel)
python3 cli.py symbols           # symboles du compte (CTRADER_ACCOUNT_ID dans .env)
```

## Sécurité
- `CTRADER_ENV=demo` par défaut ; `live` refusé sans `SMC_ALLOW_LIVE=I_UNDERSTAND_REAL_MONEY`.
- Le backend contrôle l'environnement de chaque compte renvoyé (démo ignore les comptes réels).
- Limites de débit : 50 req/s (général), 5 req/s (historique) — limiteur intégré.

## Tests
```bash
python3 -m unittest discover tests -v
```
