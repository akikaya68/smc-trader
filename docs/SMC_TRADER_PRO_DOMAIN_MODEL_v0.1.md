# SMC TRADER PRO — DOMAIN MODEL v0.1

> Mission Model Engineering · Phase 4 — Domain Modeling
> Date : 2026-12-26 · Périmètre : `main` à f7a243b (PR #112 fusionnée)
> **Statut du document : modèle extrait du code réel. Chaque propriété citée est sourcée (fichier:ligne). Rien n'est inventé ; les concepts implicites et absents sont explicitement marqués.**
> Phases 1–3 (Reverse Engineering, Architecture, Data Flow) : partiellement couvertes par `docs/AUDIT-COMPLET-2026-12-21.md` et les audits de PR ; le présent document les assume comme acquis là où il s'y réfère.

---

## 1. Méthode

Chaque concept ci-dessous a été confronté au code réel : construction de l'objet, écriture, lecture, transitions. Trois catégories :

- **[CONFIRMÉ]** — l'objet et ses propriétés existent dans le code, avec références ;
- **[IMPLICITE]** — le concept est utilisé dans le code mais jamais nommé comme entité (pas de structure dédiée, conventions de champs éparpillées) ;
- **[ABSENT]** — le concept paraîtrait nécessaire au modèle mais n'existe nulle part (ni structure, ni usage).

Aucune classe « métier » n'existe en tant que telle : l'application est en JavaScript non typé, les objets sont des littéraux. Le modèle ci-dessous **documente ce qui est réellement persisté et échangé**, il n'introduit aucun code.

---

## 2. Diagramme de classes métier (concept réel)

```mermaid
classDiagram
    class Instrument {
        [CONFIRME] symbol: string
        [CONFIRME] categorie: forex|metal|indice|synthetique
        [CONFIRME] contractSize: number
        [CONFIRME] pipSize: number
        [IMPLICITE] devise cotee (quote currency)
    }
    class Candle {
        [CONFIRME] epoch-time: number
        [CONFIRME] open: number
        [CONFIRME] high: number
        [CONFIRME] low: number
        [CONFIRME] close: number
        [CONFIRME] granularity TF: M5..D1
    }
    class Setup {
        [CONFIRME] signal: ACHAT|VENTE|ATTENDRE
        [CONFIRME] conf: number 0..100
        [CONFIRME] lv_en-lv_sl-lv_tp: niveaux
        [CONFIRME] rrNum: number
        [CONFIRME] obUsed: OrderBlock_ref
        [CONFIRME] inval: bool invalidation SMC
    }
    class Signal {
        [CONFIRME] sym-signal-en-sl-tp-conf-rr-rrNum-source
        [CONFIRME] correlation: verdict
        [CONFIRME] stage Telegram: pending-refused-expired
        [IMPLICITE] dedup sym|signal 1h smc_jsent
    }
    class Trade {
        [CONFIRME] id-instrument-direction-entry-sl-tp
        [CONFIRME] size-capital-risk
        [CONFIRME] status: pending-open-signal-refused-closed
        [CONFIRME] result: tp-sl-be-timeout-cancel-expired
        [CONFIRME] beMoved-beStage-sl0-risk0
        [CONFIRME] pnl-pips-dollars
        [CONFIRME] source-conf-corr-backtest-tf
    }
    class RiskProfile {
        [CONFIRME] smc_risk risk_pct-dailyMaxPct
        [CONFIRME] smc_riskguard maxDDPct-maxTradesPerDay-blockCorrelated
        [CONFIRME] smc_quality maxRR-minStop-maxStop
        [CONFIRME] smc_calc_cap-smc_calc_risk-smc_calc_cur
        [CONFIRME] smc_account_currency SMC_FX
    }
    class CorrelationResult {
        [CONFIRME] status-pass-label-refs
        [CONFIRME] expo conflits d exposition
        [CONFIRME] mode filter|warn|off
    }
    class RiskGuardVerdict {
        [CONFIRME] ok: bool
        [CONFIRME] blocks: code-why
        [CONFIRME] codes: drawdown_halt-drawdown_total-daily_loss-max_trades-correlated
    }
    class Learning {
        [CONFIRME] Evidence compteurs hyp n-tp-sl-be
        [CONFIRME] Lesson outcome-R-causes
        [CONFIRME] Milestone conclusions z-test
        [CONFIRME] Instinct trigger-action-confidence
        [CONFIRME] Finding proposition id-statut
    }
    Instrument "1" --> "*" Candle : cote
    Instrument "1" --> "*" Setup : analyse
    Setup ..> OrderBlock : utilise 1 optionnel
    Setup --> Signal : publie
    Signal --> Trade : validation utilisateur
    RiskGuardVerdict --> Signal : bloque avant publication
    RiskProfile --> Trade : dimensionne
    CorrelationResult --> Signal : confirme ou filtre
    Trade --> Learning : alimente
    Instrument --> Trade : cote la position
```

---

## 3. Concepts confirmés, propriétés sourcées

### 3.1 `Instrument` [CONFIRMÉ — implicite dans le code]

Aucune classe : un instrument est une **chaîne de caractères** (ex. `EUR/USD`, `XAU/USD`, `Volatility 75 Index`) avec deux fonctions de convention locale :

- `contractSize(sym)` — index.html:1653 : XAU=100, XAG=5000, forex 6 lettres=100000, **sinon 1** (« indices, synthétiques, crypto : à vérifier chez ton broker ») ;
- `pipSize(sym)` — index.html (utilisée pour le P&L en pips, index.html:1391) ;
- catégories : map `SYMBOLS` (index.html:581) + `WT_SYMBOLS` (synthétiques Welltrade, smc-photo.js:160) ;
- devise cotée : `SMC_FX.quoteCurrency(sym)` (smc-fx.js) — convention `BASE/QUOTE`.

**[ABSENT]** : aucune entité persistée d'instrument (pas de table), pas de taille de contrat vérifiée par broker, pas de devise cotée enregistrée — tout repose sur des conventions de nommage.

### 3.2 `Candle` [CONFIRMÉ]

Bougie normalisée : `{time (epoch s), open, high, low, close}` (index.html:817, smc-track.js:169-174). Granularités TF : M5, M15, H1, H4, D1 (`TF_SEC`, smc-track.js). Sources : Deriv, pont Welltrade `/api/candles`, Twelve Data (`smc_td_key`).

**[ABSENT]** : pas de stockage persistant de bougies — tout est re-téléchargé à l'usage.

### 3.3 `Setup` / analyse SMC [CONFIRMÉ]

Produit par le moteur d'analyse (index.html:1081) :

```
{ en, sl, tp, rr: "1:x.xx", rrNum: |tp-en|/|en-sl|, inval, obUsed }
```

- `conf` : score de confirmation (index.html:1052, plafonné 95) ;
- invalidation structurelle : CHoCH contre le biais, clôture au-delà du point structurel opposé (index.html:1085+) ;
- qualité : `qualityCheck` sur `smc_quality {maxRR:5.1, minStop:0.1, maxStop:3}` (index.html:2317) ;
- backtest/walk-forward : mêmes concepts, évalués sur historique (`smc-backtest-mtf.js`, `smc-walkforward.js`, `smc-timemachine.js` Monte Carlo).

### 3.4 `Signal` [CONFIRMÉ]

```
{ sym, signal: 'ACHAT'|'VENTE', en, sl, tp, conf, rr, rrNum, source, correlation? }
```

(source : index.html:671, smc-correlation.js:457-478). Cycle de vie **côté Telegram** (`tgState.stage`, index.html:671-684) :

```mermaid
stateDiagram-v2
    [*] --> pending : tgSendSignal (exp 20 min)
    pending --> refused : utilisateur refuse
    pending --> expired : délai dépassé
    pending --> validated : OUI + saisie du risque
    validated --> journalisé : recordFromSignal
    refused --> [*]
    expired --> [*]
```

Déduplication : clé `sym|signal`, fenêtre `DUP_MS` (`smc_jsent`, index.html:1671). Le corollaire : **aucun ordre n'est jamais envoyé automatiquement à MT5** — la publication passe toujours par une validation humaine (Telegram OUI, ou `sigToJournal` en position papier).

### 3.5 `Trade` (entrée du journal) [CONFIRMÉ]

Véritable agrégat du domaine. Formes confirmées à la création :

- manuelle (index.html:1653) : `{id, instrument, direction, entry, sl, tp, size, capital, risk, status:'open', beMoved, openedAt}` ;
- papier (index.html:1683) : ajoute `source, conf, pnl:{pips,dollars}` ;
- suivi auto (smc-track.js:215-224) : ajoute `sl0, risk0, tf, style, corr, reason, status:'pending'` ;
- backtest (index.html:1362) : `{status:'closed', result, exitPrice, closedAt, pnl, backtest:true, size:'0.01'}`.

Clôture `closeTrade` (index.html:1395) : `status:'closed'`, `closedAt`, `exitPrice`, `result`, `pnl` recalculée via `pnlOf` (index.html:1391 : pips + « dollars » — en réalité **devise du compte**, voir §5 risques).

**Statuts confirmés** (`status`) : `pending`, `open`, `signal`, `refused`, `unknown`, `closed` (index.html:1535, 1955 ; smc-track.js:163).
**Résultats confirmés** (`result`) : `tp`, `sl`, `be`, `timeout`, `cancel`, `expired` (index.html:1266, 1362, 1395 ; smc-track.js:103).

Cycle de vie :

```mermaid
stateDiagram-v2
    [*] --> pending : signal validé (suivi auto)
    [*] --> open : saisie manuelle / papier
    [*] --> signal : setup journalisé en attente de décision
    pending --> open : setEntry (prix d entrée réel validé)
    pending --> refused : setup non pertinent (index:1515)
    open --> closed : closeTrade tp/sl/be OU suivi auto
    open --> open : BE progressif (beStage 1→2, sl déplacé)
    closed --> [*]
    note right of closed
        result ∈ tp-sl-be-timeout-cancel-expired
        backtest=true ⇒ jamais compté comme évidence réelle
    end note
```

Règle break-even progressive **[CONFIRMÉ]** (index.html:1408-1421) : à 30 % du chemin vers le TP → stop à −50 % du risque (`beStage=1`) ; à 60 % → stop à l'entrée (`beStage=2`, `beMoved=true`).

**[ABSENT]** dans le journal : MAE/MFE (documenté comme impossible à mesurer — local-learner.js §règles d'honnêteté), frais/spread réels, identifiant d'ordre MT5 (`mtOrder` existe comme **drapeau booléen** « position gérée manuellement sur MT5, ne pas suivre » — smc-track.js:163 — pas comme référence d'ordre).

### 3.6 `RiskProfile` [CONFIRMÉ — fragmenté]

Aucune entité unique : le risque est réparti en **cinq sources disjointes**, cohérentes depuis l'audit du 2026-12-26 (PR #112) :

| Clé | Contenu | Usage |
|---|---|---|
| `smc_risk` | `{risk (%/trade), dailyMaxPct}` | journal, scan, RiskGuard, agents IA |
| `smc_riskguard` | `{enabled, maxDDPct:10, blockCorrelated, maxTradesPerDay:6}` | garde-fous d'envoi de signaux |
| `smc_quality` | `{maxRR:5.1, minStop:0.1, maxStop:3}` | filtre qualité des setups |
| `smc_calc_cap` / `smc_calc_risk` / `smc_calc_cur` | capital, risque, devise du calculateur | calcul arrière-plan |
| `smc_account_currency` (+ `smc_fx_rates`) | devise du compte, taux BCE 24 h | conversion sizing (smc-fx.js) |

**[IMPLICITE]** : la notion de « RiskProfile unifié » n'existe pas — un même concept est stocké en 5 endroits. Cohérence assurée par convention, pas par construction.

### 3.7 `CorrelationResult` [CONFIRMÉ]

smc-correlation.js:457-478 : `{status, pass, label, refs[], expo:[{s, dir, same, r, n}]}`. Modes : `filter` (bloque le signal), `warn`, `off`. Verdict retrouvé à l'exécution après validation Telegram (`verdictByKey`, smc-correlation.js:486).

### 3.8 `RiskGuardVerdict` [CONFIRMÉ]

smc-riskguard.js:92-136 : `{ok, blocks:[{code, why}]}`. Codes nommés : `drawdown_halt`, `drawdown_total`, `daily_loss`, `max_trades`, `correlated`. Bloque l'**envoi** de signaux, jamais des trades déjà ouverts.

### 3.9 `Learning` (IA locale — agrégats confirmés)

Quatre agrégats persistés, alimentés uniquement par les trades **réels** (`backtest=true` exclu, BE neutre) :

| Agrégat | Clé | Contenu confirmé |
|---|---|---|
| Evidence | `smc_learner_evidence` | compteurs `hyp{id:{n,tp,sl,be,other}}`, `seen[]` (anti-doublon), `out` global |
| Lesson | `smc_learner_lessons` | `{outcome, R, causes[], note}` par trade |
| Milestone | `smc_learner_milestones` | conclusions z-test (|z|≥2, n≥30) chaque 100 trades réels |
| Instinct | `smc_local_instincts` | `{trigger, action, confidence (Laplace), n, wins, losses}` ×4 dimensions ; `apply()` = avis, jamais un filtre |

### 3.10 Supabase (persistance cloud) [CONFIRMÉ — pont, pas source dominante]

smc-store.js : « localStorage = cache rapide ; Supabase = source de vérité pour le journal, l'historique d'analyse et les trouvailles de l'IA locale ». Collecte `smc_*` complète, lignes `{user_id, id, data, updated_at}`. **[À VÉRIFIER]** : l'usage réel côté VPS (déploiement, clés) — le document ne tranche pas entre le principe affiché et la pratique effective.

---

## 4. Concepts implicites et absents (synthèse)

| Concept | Statut | Détail |
|---|---|---|
| Order Block / FVG / BOS / CHoCH / Sweep | **[IMPLICITE]** | calculés à la volée par le moteur (index.html:1075-1090, smc-mtf-engine.js), jamais persistés en tant qu'entités |
| Premium / Discount | **[IMPLICITE]** | zones calculées dans l'analyse, non modélisées |
| `TradeJournal` en tant qu'agrégat | **[IMPLICITE]** | le journal est un tableau JSON plat `smc_trades` ; l'« agrégat » n'existe que par conventions de statuts |
| Position MT5 réelle | **[ABSENT]** | l'app ne connaît pas le compte MT5 ; `mtOrder` est un simple drapeau ; la saisie MT5 est 100 % manuelle (choix fondamental, préservé) |
| Frais / spread / swap réels | **[ABSENT]** | P&L théorique uniquement |
| Multi-comptes / multi-devises de capital | **[ABSENT]** | une seule devise de compte, un seul capital de référence |
| Identité utilisateur | **[IMPLICITE]** | `user_id` uniquement dans les lignes Supabase, jamais dans le domaine local |

---

## 5. Problèmes et risques identifiés (constats, pas corrections)

1. **`pnlOf` parle en « dollars »** (index.html:1391 : `dollars`) alors que le capital peut être en EUR/GBP (devise de compte réelle depuis PR #111/#112). Le champ est un nom, pas une conversion : le P&L du journal est dans la devise du capital saisi, sans conversion au clôture. *Risque : confusion comptable à l'export.* **[À DÉCIDER]** : renommer ou convertir à la clôture.
2. **RiskProfile fragmenté en 5 clés** (§3.6) : cohérence par convention. *Risque : divergence silencieuse si un module écrit sans lire les autres.* Mitigation existante : `CONFIG_KEYS` (export/import) complète.
3. **`size` stocké en chaîne** (`String(size)`, index.html:1683, smc-track.js:216) alors que le calcul utilise `+t.size` (index.html:1392). *Risque faible* : parsing silencieux ; à confirmer qu'aucun consommateur ne fait de comparaison de chaînes. **[À VÉRIFIER]**.
4. **Deux chemins de création de trade** (formulaire manuel vs `sigToJournal`/`recordFromSignal`) avec des ensembles de champs différents (§3.5). *Risque : les rapports statistiques traitent des champs parfois absents* — mitigé par des lectures défensives (`t.pnl?.dollars||0`, index.html:1432).
5. **Instrument sans entité** : `contractSize` retourne 1 par défaut pour indices/synthétiques avec un commentaire « à vérifier » (index.html:1652). *Risque : P&L erroné sur ces instruments.* C'est un choix documenté, pas un bug, mais il limite la fiabilité du P&L.

---

## 6. Recommandations (phase 5+, aucune appliquée)

1. Rester sur des littéraux JS, mais **figer les schémas** dans un document de contrats (`docs/DATA_CONTRACTS.md`) — prérequis naturel de la Phase 5 (Data & API Modeling).
2. Corriger le nommage `dollars` → `pnl.account` ou convertir via `SMC_FX` à la clôture (décision utilisateur requise).
3. Unifier progressivement le `RiskProfile` : une clé canonique `smc_risk` lue par tous, les autres clés comme vues spécialisées.
4. Ne pas introduire de classes ni de TypeScript : l'architecture modulaire IIFE + tests harnais fonctionne ; le modèle documentaire suffit à ce stade.

---

## 7. Critères de fin de phase (Domain Modeling)

- [x] Concepts métier extraits du code réel, avec références fichier:ligne
- [x] Distinction implémenté / implicite / absent
- [x] Diagramme de classes (Mermaid) et cycles de vie (Mermaid)
- [x] Règles métier confirmées (BE progressif, déduplication, garde-fous, honnêteté IA)
- [x] Risques et points à décision listés (§5)
- [ ] Validation de l'utilisateur sur les 2 points **[À DÉCIDER]** (§5.1, §5.5) — **bloque le passage à la Phase 5**

---

*Document généré sans modification du code source. Aucun fichier applicatif n'a été touché ; ce document vit dans `docs/`.*
