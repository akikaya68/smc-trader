# Actualisation SMC PRO TRADER — index corrigé et modules

## Contenu
- `index.html` : version corrigée fournie (référence). Non modifiée.
- `smc-journal-honest.js` : actualisé (Telegram et journal MT5).
- `smc-fixes.js` : actualisé (intégration Telegram ↔ MT5).
- `tests/` : suite de non-régression (`node --test tests/telegram-journal.test.js`, etc.).

Les autres modules sont identiques au ZIP précédent. `mt5-link.js`, `mt5-link-init.js`,
`smc-decide.js` et `smc-levels.js` sont compatibles avec l'index corrigé et n'ont pas été modifiés.

## Défauts corrigés
1. **Aucun ordre après un OUI Telegram.** `autoSend` utilisait `MAX_OPEN_AUTO` et `DUP_MS`,
   jamais déclarés. Ils sont désormais définis (`smc-fixes.js`).
2. **Telegram contourné.** `smc-journal-honest.js` remplaçait `sigToJournal` et n'envoyait
   jamais la demande OUI/NON. La fonction envoie maintenant la demande quand Telegram est
   configuré. Sans Telegram, le comportement « alertes seules » est inchangé.
3. **Symboles synthétiques refusés par Telegram** (`R_75`, `1HZ…` : underscore non fermé en
   Markdown). Les `_` sont échappés, et un message rejeté part en texte brut.
4. **Ordre LIMIT journalisé comme position ouverte** (défaut A3 de SECURITY-REVIEW, réintroduit
   par le chemin OUI Telegram). Il reste « en attente » jusqu'au remplissage, puis passe en
   « position ouverte ». Un ordre annulé ou expiré est clôturé comme « annulé ».
5. **Lot exécuté différent du lot affiché.** CONFIRMER recalculait le lot. Si le solde ou le cours
   avaient changé, un autre lot partait. Le lot affiché fait désormais foi : tout écart bloque
   l'envoi et le motif est envoyé sur Telegram.
6. **Échec silencieux.** Si `autoSend` ne place rien (doublon, limite de positions, perte
   journalière, réponse MT5 indéterminée), la raison est envoyée sur Telegram.

## Décisions à confirmer
- `MAX_OPEN_AUTO = 3` : limite de positions et d'ordres pour l'envoi automatique (valeur du scanner).
- `DUP_MS = 4 h` : délai avant de renvoyer le même signal (valeur du journal et du scanner).

## Confirmation par corrélation (intégrée)
Fichier : `smc-correlation.js`. Une seule règle pour le direct et le backtest.
- Rendements logarithmiques sur les 100 dernières bougies fermées de l'unité d'entrée (M15 en mode H1+M15),
  alignés par horodatage. Rien après l'instant du signal (testé : une bougie future ne change pas le verdict).
- Significativité : au moins 30 rendements, |t| ≥ 2. Force : |ρ| ≥ 0,6 (réglable).
- Sens mesuré, pas supposé : la référence doit aller dans le sens de sign(ρ) × direction, sur 10 bougies.
- Verdict global : « contredit » si une référence contredit, sinon « confirmé » si une confirme.
- Modes : `off`, `info` (défaut : affiche le verdict sur Telegram et dans le journal, ne bloque rien),
  `filter` (ne transmet que les signaux confirmés).
- Réglages : carte « Confirmation par corrélation » dans l'onglet Réglages.
- Backtest : case « Comparer SMC seul et SMC + corrélation », tableau comparatif et verdict par mode d'entrée.
  Un instrument sans référence n'entre pas dans le comparatif.

Paires par défaut : candidats seulement (forex, croisées, métaux, crypto, indices US et européens).
Le sens et la force sont mesurés sur les données, pas imposés par la paire.
Indices synthétiques : aucune référence. Ils sont générés indépendamment les uns des autres ;
si tu ajoutes des paires, attends-toi à un verdict « non significatif ».

Modifications hors module dans `index.html` : (1) la balise `smc-correlation.js` après `smc-fixes.js` ;
(2) le seuil « Confiance minimum (%) » de l'onglet Analyse passe de 0 à 60. Le reste est identique à la version fournie.

Seuil de confiance : minimum inclus. Une confiance égale au seuil est acceptée, partout (Analyse, Scan,
backtest) : 60 % accepte 60 % et refuse 59 %.

## Exposition et mesure (ajouté)
- **Exposition** : avant chaque envoi, le module compare le nouveau signal aux positions et ordres MT5 ouverts.
  Un doublon est signalé quand sign(ρ) × sens_nouveau × sens_ouvert > 0 et |ρ| ≥ 0,8 (réglable, 0,60 à 0,95).
  Exemple : achat EUR/USD + achat GBP/USD (ρ > 0) = doublon. Achat EUR/USD + vente GBP/USD = couverture, non signalée.
  L'avertissement n'ajoute aucun blocage : le signal part avec la mention « exposition », c'est l'utilisateur qui décide.
  Hypothèse : les symboles MT5 sont les noms de l'application (`mt5Sym` est une identité dans l'index).
  Si le broker utilise d'autres noms, les symboles sont signalés « non vérifié » au lieu d'être ignorés en silence.
- **Journal** : chaque ligne de signal et chaque trade exécuté après OUI garde son verdict dans le champ `corr`
  (statut, références, ρ, n, expositions). Le verdict suit l'ordre jusqu'au trade exécuté.
- **Mesure** : la carte Réglages affiche « Résultats par statut » : trades clôturés, gagnants, par statut
  (confirmée, contredite, non vérifiable...). Moins de 30 trades : aucune conclusion affichée.

## Hors périmètre
- **Scanner `smc-market.js`.** Non chargé par `index.html`, donc inactif. S'il était activé, il
  enverrait des ordres MT5 directement (mode `both` par défaut), sans validation Telegram.
  Il ne doit pas être activé sans décision explicite.

## Limites connues
- Corrélation : la fenêtre de 100 bougies suit le régime récent. Une corrélation peut disparaître
  sans prévenir. Le comparatif du backtest est simulé en échantillon, sans coûts, et les deux variantes
  sont simulées séparément : filtrer un setup change les trades suivants, donc le nombre de trades peut
  augmenter. Une amélioration sur un petit échantillon peut être du hasard.
- Corrélation en direct : chaque signal demande les bougies de l'instrument et de ses références
  (cache de 5 minutes). Avec Twelve Data, cela consomme du quota.
- Le format de réponse du pont (`/trade`, `/risk/calculate`, `/history`, `/orders`) est supposé
  conforme au client `mt5-link.js`. À valider sur le pont réel.
- Entrée, SL et TP ne sont pas revérifiés au moment de CONFIRMER. La fenêtre d'approbation est de
  20 minutes : au-delà, la demande expire.
- Le suivi des réponses Telegram ne fonctionne que si la page reste ouverte (interrogation
  toutes les 10 secondes).
- Un montant saisi négatif (`-10`) est lu comme `10`. Le récapitulatif affiche la valeur retenue
  avant CONFIRMER.

## Tests exécutés
- `node --test tests/deriv-websocket.test.js` : 2/2
- `node --test tests/telegram-journal.test.js` : 28/28 (scénarios Telegram, lots, journal MT5)
- `node --test tests/mt5-link-integration.test.js` : 1/1 (client `mt5-link.js` réel, pont HTTP simulé)
- Les 9 modules se chargent dans l'ordre de `index.html` sans erreur.
- Sur les modules d'origine, 14 tests Telegram/journal échouent : la suite détecte les défauts.

## Vérification à faire avant mise en production (compte démo)
1. Telegram configuré : analyser un setup → la demande OUI/NON arrive.
2. OUI → 1 % → CONFIRMER : un ordre démo part au lot affiché, et la confirmation arrive.
3. NON : aucun ordre.
4. Symbole synthétique (`R_75`) : la demande arrive.
5. Ordre LIMIT : apparaît en « en attente », puis en « position ouverte » au remplissage.
6. Telegram non configuré : aucun ordre, uniquement des alertes.
