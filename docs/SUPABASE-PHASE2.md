# Supabase — Phase 2 : configuration (guide utilisateur)

**Projet :** `btydimykqqslcxtylxow` → https://btydimykqqslcxtylxow.supabase.co
**Schéma :** `supabase/schema.sql` (20 tables, RLS activé partout, trigger de profil)

## Étapes à suivre (10 minutes)

1. Ouvrir https://supabase.com/dashboard → projet → **SQL Editor** → **New query**.
2. Coller **tout** le contenu de `supabase/schema.sql` → **Run**.
3. Vérifier avec la requête de contrôle en bas du fichier : 20 tables, `rowsecurity = true` partout.
4. **Authentication → Providers → Email** : activer (Email/Password).
5. **Authentication → Users → Add user** : créer ton compte (email + mot de passe).
   Le trigger `handle_new_user` crée automatiquement la ligne dans `profiles`.
6. Transmettre à l'agent : confirmation que le script a tourné + l'email du compte créé.

## Ce qui est déjà en place (côté code, à venir)

- **Phase 3** : bouton d'export du localStorage en JSON (Réglages) puis import
  Supabase authentifié — sauvegarde obligatoire avant import.
- **Phase 4** : `smc-store.js` (localStorage = cache, Supabase = source de vérité),
  clé publishable saisie dans **Réglages** (jamais commitée), Realtime sur
  `trading_signals`.

## Sécurité (rappels non négociables)

- La clé **publishable/anon** est conçue pour le navigateur **à condition que RLS
  soit actif** — c'est le cas (20/20 tables).
- La clé **service_role** et le **mot de passe PostgreSQL** ne quittent JAMAIS
  Supabase : jamais dans le dépôt, jamais dans le JS de GitHub Pages, jamais
  transmis à l'agent. Les écritures partagées (candles, instruments) passeront par
  des Edge Functions qui, seules, utilisent service_role.
- Aucune table ne contient de mécanisme d'ordre : le schéma décrit analyses,
  signaux et journal manuel, conformément au cahier des charges (§3.2, §13-R5).
