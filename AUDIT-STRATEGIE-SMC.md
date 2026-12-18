# AUDIT STRATÉGIQUE — MOTEUR SMC TRADER PRO

**Date :** 18 décembre 2026 · **Périmètre :** détection des concepts SMC, calcul de l'entrée, du SL et du TP · **Portée :** Analyse, Scan, Cascade, Backtest, Walk-forward (moteur unique partagé)

---

## 1. Méthode

Chaque brique du moteur a été relue et confrontée à la définition canonique des concepts SMC/ICT (structure de marché, cassures BOS/CHoCH, Order Blocks, Fair Value Gaps, balayages de liquidité, premium/discount). Trois niveaux de verdict :

- ✅ **Conforme** — la logique correspond à l'approche SMC ;
- 🔧 **Corrigé** — un écart réel a été trouvé et réparé (avec test de non-régression) ;
- ⚠️ **Limite documentée** — écart connu, conservé volontairement (impact faible ou changement trop invasif), à garder à l'esprit en lisant les résultats.

---

## 2. Chaîne de décision (vue d'ensemble)

```
Bougies (Deriv, 200/TF)
  └─ analyzeTF (par timeframe)
       ├─ swings()        pivots fractals (3 bougies de chaque côté)
       ├─ structure()     tendance + événements BOS / CHoCH
       ├─ orderBlocks()   dernière bougie opposée avant la cassure
       ├─ fvgs()          déséquilibres 3 bougies (actifs = non mitigés)
       ├─ premiumDiscount() range glissant 50 bougies, équilibre à 50 %
       └─ sweeps()        mèche au-delà d'un swing + clôture de retour
  └─ synthesize()         pondération multi-TF par style (ratio ≥ 1,4 requis)
  └─ levels() [v2]        ENTRÉE (retest OB/FVG en zone valide)
                          SL (invalidation structurelle + 0,5 × ATR)
                          TP (liquidité ≥ R/R min, sinon FVG opposé, sinon 2R)
  └─ SMC_DECIDE.decide()  règles communes Analyse = Scan = Backtest
```

---

## 3. Audit concept par concept

### 3.1 Swings (pivots fractals) — ✅ conforme, ⚠️ limites

Un swing haut exige que les 3 bougies de chaque côté aient un high strictement inférieur. C'est la définition fractale standard.

- ⚠️ **Égaux exclus** : deux plus hauts exactement identiques ne forment pas de pivot. En SMC, les *equal highs* sont précisément un réservoir de liquidité — ils sont toutefois captés par ailleurs (le sweep les détecte via `swings` voisins).
- ⚠️ **Retard structurel** : un pivot n'est confirmé que 3 bougies après son extrême. C'est le prix de la fiabilité fractale ; toute stratégie SMC backtestée honnêtement porte ce décalage.

### 3.2 Structure — BOS / CHoCH — ✅ conforme dans la logique, ⚠️ limites

- **BOS** (break of structure) : cassure d'un swing **dans le sens** de la tendance → continuation. **CHoCH** (change of character) : première cassure **contre** la tendance → alerte retournement. La logique du moteur est correcte : haut plus haut pendant une tendance baissière = CHoCH haussier ; haut plus haut pendant une tendance haussière = BOS. ✔
- ⚠️ **Pas de confirmation par clôture** : l'événement est daté au pivot fractal, pas à la bougie qui clôture au-delà du niveau. Un BOS « en mèche » peut donc être compté comme validé. SMC strict : exiger une clôture au-delà du niveau (MSS). À mettre sur la feuille de route.
- ⚠️ Le type d'événement est correct, mais l'événement est **notifié avec ~3 bougies de retard** (confirmation du pivot).

### 3.3 Order Blocks — ✅ conforme dans l'esprit, 🔧 + ⚠️

Définition appliquée : dernière bougie **opposée** (clôture baissière pour un OB haussier) dans les 10 bougies précédant la cassure de structure. Zone = corps opposé + mèche (`top` = ouverture de la bougie baissière, `bottom` = plus bas). C'est la définition usuelle.

- ✔ La sélection d'entrée (OB **sous le prix** pour un achat, le plus proche, **sous l'équilibre**) est conforme : on n'achète jamais un OB en zone premium.
- ⚠️ La fenêtre de 10 bougies remonte depuis le **sommet fractal** de la cassure ; sur une jambe impulsive très longue, la bougie d'origine peut être plus loin et un pullback tardif peut être pris à la place. Impact mesuré faible en pratique, à surveiller via le diagnostic.
- ⚠️ Pas de suivi de **mitigation daté** : un OB déjà visité puis dépassé reste éligible tant que le prix ne l'a pas traversé. Le filtre de côté (top < prix) exclut l'essentiel des cas pathologiques.

### 3.4 Fair Value Gaps — 🔧 CORRIGÉ (filtre inversé)

Détection : correcte (gap 3 bougies : `low(i) > high(i-2)` pour un FVG haussier).

- 🔧 **Bug corrigé** : le filtre « actifs » gardait l'**inverse** de la définition — un FVG haussier était jugé actif quand le prix était **en dessous** du gap (donc déjà traversé = comblé = invalidé) et les vrais gaps actifs (prix au-dessus, demande intacte) étaient jetés. L'affichage des FVG et les statistiques multi-TF montraient donc des zones mortes. Nouvelle règle : FVG haussier actif si le prix est **au-dessus** du gap ; baissier actif si le prix est **en dessous**. Testé.

### 3.5 Balayages de liquidité (sweeps) — ✅ conforme, 🔧 affiné

Définition appliquée : une mèche dépasse un swing (high ou low) et **clôture en retour** — exactement le « liquidity grab / stop hunt » SMC. ✔

- 🔧 Affiné : le moteur de niveaux parcourt désormais les niveaux balayés **du plus récent au plus ancien** (c'est le dernier balayage qui définit l'invalidation) et l'extrême retenu est la **mèche de la bougie qui a balayé le niveau**.

### 3.6 Premium / Discount — ✅ conforme

Range glissant sur 50 bougies, équilibre à 50 %, achat réservé au discount, vente au premium. Le contrôle est appliqué **à la fois** dans le scoring et dans la sélection des niveaux (un OB du mauvais côté de l'équilibre invalide le scénario). ✔

- ⚠️ Le range est glissant, pas le « dealing range » structurel (dernier haut/bas majeurs). Acceptable sur les TF d'exécution.

### 3.7 Pondération de direction (analyzeTF + synthesize) — ✅ documenté

Heuristique explicite : tendance +3, dernier événement +1, zone premium/discount +1, sweep +2 ; un TF ne vote « direction » que si le côté dominant pèse ≥ 1,3× l'autre. La synthèse multi-TF exige un ratio ≥ 1,4 entre biais haussier et baissier pondérés. Ces seuils sont volontairement conservateurs — ils expliquent la fréquence des `ATTENDRE`.

---

## 4. Entrée / SL / TP — audit détaillé (smc-levels v2)

### 4.1 ENTRÉE — ✅ conforme (retest, jamais de poursuite)

Achat : Order Block haussier **sous le prix**, le plus proche, **en discount** → limite au haut de l'OB. Fallback : FVG haussier actif en discount → limite au haut du gap. Fallback : équilibre, avec scénario marqué « invalide » si le prix est en premium. Vente symétrique. **Aucune entrée au marché en poursuite** sauf absence totale de zone (cas marginal documenté).

- 🔧 Corrigé via 3.4 : le fallback FVG sélectionnait des gaps comblés ; il prend désormais des gaps **actifs** côté retest.

### 4.2 STOP LOSS — ✅ conforme

SL = invalidation structurelle (bas de l'OB / du FVG, ou mèche du balayage si plus extrême) **− 0,5 × ATR(14)**. Le buffer ATR protège des mèches de retest ; la mèche du sweep prime comme extrême d'invalidation. C'est la pratique SMC standard. ✔

### 4.3 TAKE PROFIT — 🔧 BUG CRITIQUE CORRIGÉ

- 🔧 **Le bug** : le TP devait viser « le prochain swing opposé » (la liquidité). Or le code comparait un **objet swing à un nombre** (`st.lastHigh > out.en`) — comparaison toujours fausse en JavaScript. Résultat : **le TP n'a jamais utilisé la liquidité réelle** ; il retombait systématiquement sur 2R (ou sur un FVG, lui-même mal sélectionné — cf. 3.4).
- 🔧 **Nouvelle règle** (conforme SMC) :
  1. **Liquidité** : dernier swing haut (pour un achat) **encore devant le prix** — s'il offre ≥ R/R minimum, c'est le TP ;
  2. **FVG opposé actif** devant le prix, s'il offre ≥ R/R minimum ;
  3. **2R** sinon.
- 🔧 **Ne jamais dépasser la liquidité la plus proche** : l'ancienne logique prenait le plus *lointain* des deux (`max(liquidité, 2R)`), ce qui plaçait le TP **au-delà** d'un niveau de liquidité où le prix a de fortes chances de rebondir. Désormais la cible s'arrête sur la liquidité si elle est atteignable avec le R/R exigé.

**Impact attendu** : des TP réalistes (posés sur la liquidité plutôt que 2R fixes), donc un taux d'atteinte du TP plus élevé et des backtests plus fidèles — dans les deux sens : les résultats précédents étaient biaisés, les nouveaux doivent être revalidés (walk-forward).

### 4.4 Filtres de qualité communs (SMC_DECIDE) — ✅ conforme

Confiance minimale, R/R minimal, cohérence des niveaux (SL < entrée < TP), rejet des R/R aberrants (> 5,1 = suspect), stop ni trop serré ni trop large (0,1 %–3 % du prix), plancher broker optionnel. Un seul moteur de décision pour Analyse = Scan = Backtest. ✔

---

## 5. Récapitulatif des corrections

| # | Sévérité | Élément | Avant | Après |
|---|---|---|---|---|
| 1 | 🔴 Critique | TP | Comparaison objet/nombre → liquidité **jamais** utilisée ; TP = 2R fixe | Liquidité réelle (swing devant le prix) si ≥ R/R min, sinon FVG opposé, sinon 2R |
| 2 | 🔴 Critique | TP | `max(liquidité, 2R)` → TP au-delà de la liquidité proche | La cible **s'arrête** sur la liquidité la plus proche atteignable |
| 3 | 🟠 Majeur | FVG (filtre) | Gardait les gaps **comblés**, jetait les actifs | Garde les gaps non mitigés (prix au-dessus pour un bull, en dessous pour un bear) |
| 4 | 🟠 Majeur | Entrée FVG | Le fallback d'entrée sélectionnait des gaps comblés | Retest de gaps actifs uniquement |
| 5 | 🟡 Mineur | Sweep (SL) | Extrême = max/min des 30 bougies, niveau le plus ancien d'abord | Mèche du niveau balayé, niveaux parcourus du plus récent au plus ancien |

---

## 6. Limites connues et feuille de route (honnêteté)

1. **BOS/CHoCH sans confirmation de clôture** et notifiés ~3 bougies après l'extrême — prochaine évolution la plus utile.
2. **Pas de mitigation datée des Order Blocks** (un OB revisité reste éligible).
3. **Pas de killzones/sessions** : les instruments Deriv cotent 24/7, la saisonnalité horaire y est faible, mais un filtre de volatilité minimale serait utile sur les TF fins (M5).
4. **Gestion de position** : pas de breakeven à 1R ni de sortie partielle — pistes d'amélioration statistique importantes.
5. **Un backtest n'est pas une preuve** : après toute correction du moteur, revalider par **walk-forward hors échantillon** (onglet Validation, ≥ 100 trades OOS sur jeu figé) avant d'en tirer des conclusions de rentabilité.
6. Les coûts (spread, slippage, commission) sont appliqués dans le backtest — calibrer `smc-costs` par instrument pour rester honnête.

---

## 7. Vérifications

- `node --test tests/*.test.js` : **42/42** (dont 6 nouveaux : TP liquidité, repli 2R, entrée FVG actif, rejet FVG comblé, filtre `fvgs()`, extrême de sweep).
- Syntaxe vérifiée (`node --check`) sur `smc-levels.js` et le script inline d'`index.html`.

*Ce document remplace toute conclusion antérieure sur la qualité des niveaux calculés. Les résultats de backtests antérieurs à cette date ont été produits avec un TP biaisé (2R systématique) et des FVG inversés : à réexaminer.*
