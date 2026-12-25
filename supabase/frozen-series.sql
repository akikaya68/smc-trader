-- ═══════════════════════════════════════════════════════════════════════════
-- SMC Trader Pro · frozen_series : sauvegarde Supabase du jeu de bougies figé
-- À exécuter UNE fois dans le SQL Editor du projet Supabase (ou ré-exécutable,
-- le script est idempotent). Le jeu figé du walk-forward (smc-dataset.js)
-- reste stocké dans le navigateur ; cette table en est la sauvegarde en ligne,
-- par utilisateur (RLS : chacun ne voit que les siennes).
-- ═══════════════════════════════════════════════════════════════════════════

create table if not exists public.frozen_series (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  key        text not null,                    -- 'EUR/USD|H1' (symbole|timeframe)
  frozen_at  timestamptz,
  candles    jsonb not null,                   -- bougies fermées [{time,open,high,low,close,…}]
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.frozen_series enable row level security;
drop policy if exists "frozen_series_select_own" on public.frozen_series;
create policy "frozen_series_select_own" on public.frozen_series for select using (user_id = auth.uid());
drop policy if exists "frozen_series_insert_own" on public.frozen_series;
create policy "frozen_series_insert_own" on public.frozen_series for insert with check (user_id = auth.uid());
drop policy if exists "frozen_series_update_own" on public.frozen_series;
create policy "frozen_series_update_own" on public.frozen_series for update using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "frozen_series_delete_own" on public.frozen_series;
create policy "frozen_series_delete_own" on public.frozen_series for delete using (user_id = auth.uid());

-- Contrôle : la table existe et la RLS est active.
select tablename, rowsecurity from pg_tables
 where schemaname = 'public' and tablename = 'frozen_series';
