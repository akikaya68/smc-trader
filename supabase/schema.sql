-- ============================================================================
-- SMC TRADER PRO — Schéma Supabase (Phase 2)
-- À exécuter dans : Dashboard Supabase → SQL Editor → New query → Run
-- Version : 1.0 · 21 décembre 2026
--
-- Principe (cahier des charges §10, §13) :
--   - RLS partout : chaque utilisateur ne voit QUE ses données.
--   - Aucune exécution de trading : ce schéma ne contient aucun mécanisme
--     d'ordre ; les tables décrivent analyses, signaux et journal manuel.
--   - Tables partagées (instruments, market_candles…) : lecture pour les
--     utilisateurs authentifiés, écriture réservée au service_role
--     (Edge Functions) — aucune policy d'écriture côté client.
-- ============================================================================

-- ── Extensions ──────────────────────────────────────────────────────────────
create extension if not exists "pgcrypto";

-- ── profiles ────────────────────────────────────────────────────────────────
create table if not exists public.profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id,
          coalesce(new.raw_user_meta_data->>'display_name',
                   split_part(coalesce(new.email, 'trader'), '@', 1)))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

alter table public.profiles enable row level security;
create policy "profiles_select_own" on public.profiles
  for select using (id = auth.uid());
create policy "profiles_insert_own" on public.profiles
  for insert with check (id = auth.uid());
create policy "profiles_update_own" on public.profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

-- ── Table privée : gabarit (user_id not null, RLS own-only) ────────────────
-- Chaque table privée ci-dessous suit ce schéma : user_id default auth.uid(),
-- policies select/insert/update/delete limitées à auth.uid().

-- ── user_settings (clé/valeur flexible) ─────────────────────────────────────
create table if not exists public.user_settings (
  id         bigserial primary key,
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  key        text not null,
  value      jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  unique (user_id, key)
);

-- ── instruments (partagée : lecture authentifiée, écriture service_role) ────
create table if not exists public.instruments (
  id            bigserial primary key,
  name          text not null unique,          -- nom EXACT chez le fournisseur
  market_type   text not null default 'synthetic',  -- synthetic | forex | metal | crypto
  description   text,
  source        text not null default 'welltrade',  -- deriv | welltrade | manual
  timeframes    text[] not null default '{M1,M5,M15,M30,H1,H4,D1}',
  digits        integer,
  contract_size numeric,
  tick_value    numeric,
  tick_size     numeric,
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);

-- ── market_sources (partagée : configuration des sources de données) ───────
create table if not exists public.market_sources (
  id         bigserial primary key,
  name       text not null unique,             -- deriv | welltrade-bridge | manual
  kind       text not null,                    -- websocket | http-bridge | mcp | manual
  endpoint   text,
  enabled    boolean not null default true,
  status     text not null default 'unknown',  -- ok | stale | down | unknown
  updated_at timestamptz not null default now()
);

-- ── market_candles (partagée, fraîcheur horodatée, écriture service_role) ──
create table if not exists public.market_candles (
  id         bigserial primary key,
  symbol     text not null,
  timeframe  text not null,
  ts         timestamptz not null,             -- ouverture de la bougie
  open       double precision not null,
  high       double precision not null,
  low        double precision not null,
  close      double precision not null,
  volume     double precision not null default 0,
  source     text not null default 'welltrade',
  fetched_at timestamptz not null default now(),
  unique (symbol, timeframe, ts)
);
create index if not exists idx_candles_lookup
  on public.market_candles (symbol, timeframe, ts desc);

-- ── market_quotes (partagée) ────────────────────────────────────────────────
create table if not exists public.market_quotes (
  id     bigserial primary key,
  symbol text not null,
  ts     timestamptz not null default now(),
  bid    double precision,
  ask    double precision,
  source text not null default 'welltrade'
);
create index if not exists idx_quotes_lookup
  on public.market_quotes (symbol, ts desc);

-- ── analysis_results ────────────────────────────────────────────────────────
create table if not exists public.analysis_results (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  instrument text not null,
  timeframe  text not null,
  engine     text not null default 'smc',      -- smc | mtf | cascade | correlation
  score      numeric,
  result     jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_anres_user on public.analysis_results (user_id, created_at desc);

-- ── analysis_history ────────────────────────────────────────────────────────
create table if not exists public.analysis_history (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  instrument text not null,
  timeframe  text,
  summary    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_anhist_user on public.analysis_history (user_id, created_at desc);

-- ── trading_signals ─────────────────────────────────────────────────────────
create table if not exists public.trading_signals (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  instrument    text not null,
  direction     text not null check (direction in ('ACHAT', 'VENTE')),
  timeframe     text not null,
  entry         numeric,
  sl            numeric,
  tp            numeric,
  rr            numeric,
  confidence    numeric,
  justification text,
  status        text not null default 'nouveau'
                check (status in ('nouveau','en_attente','accepte','refuse',
                                  'trade_manuel','non_execute','resultat_renseigne','expire')),
  source        text,                          -- deriv | welltrade | deriv+welltrade | scan
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists idx_signals_user on public.trading_signals (user_id, created_at desc);

-- ── signal_events (traçabilité de chaque changement d'état) ─────────────────
create table if not exists public.signal_events (
  id        uuid primary key default gen_random_uuid(),
  signal_id uuid not null references public.trading_signals(id) on delete cascade,
  user_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  event     text not null,
  payload   jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_sigev_signal on public.signal_events (signal_id, created_at desc);

-- ── strategy_configs (globales lisibles + privées modifiables) ──────────────
create table if not exists public.strategy_configs (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references auth.users(id) on delete cascade,  -- null = partagée
  name       text not null,
  engine     text not null default 'smc',
  params     jsonb not null default '{}'::jsonb,
  enabled    boolean not null default true,
  created_at timestamptz not null default now(),
  unique (user_id, name)
);

-- ── backtest_campaigns ──────────────────────────────────────────────────────
create table if not exists public.backtest_campaigns (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name       text not null,
  instrument text not null,
  timeframe  text not null,
  params     jsonb not null default '{}'::jsonb,
  runs       integer not null default 1,
  status     text not null default 'en_attente',
  created_at timestamptz not null default now()
);
create index if not exists idx_btcamp_user on public.backtest_campaigns (user_id, created_at desc);

-- ── backtest_results ────────────────────────────────────────────────────────
create table if not exists public.backtest_results (
  id         uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.backtest_campaigns(id) on delete cascade,
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  run_index  integer not null default 1,
  metrics    jsonb not null default '{}'::jsonb,  -- winrate, profit_factor, drawdown, trades…
  created_at timestamptz not null default now()
);
create index if not exists idx_btres_camp on public.backtest_results (campaign_id, run_index);

-- ── correlation_results ─────────────────────────────────────────────────────
create table if not exists public.correlation_results (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  instruments text[] not null,
  timeframe  text not null,
  matrix     jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- ── risk_settings (une ligne par utilisateur) ───────────────────────────────
create table if not exists public.risk_settings (
  user_id   uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  settings  jsonb not null default '{}'::jsonb,  -- capital, risk_pct, max_daily_loss…
  updated_at timestamptz not null default now()
);

-- ── trade_journal (saisie MANUELLE après exécution sur MT5 Mobile) ──────────
create table if not exists public.trade_journal (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  signal_id  uuid references public.trading_signals(id) on delete set null,
  instrument text not null,
  direction  text check (direction in ('ACHAT', 'VENTE')),
  entry      numeric,
  sl         numeric,
  tp         numeric,
  rr         numeric,
  lots       numeric,
  opened_at  timestamptz,
  closed_at  timestamptz,
  pnl        numeric,
  status     text not null default 'nouveau',
  notes      text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_journal_user on public.trade_journal (user_id, created_at desc);

-- ── performance_stats ───────────────────────────────────────────────────────
create table if not exists public.performance_stats (
  id          bigserial primary key,
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  period      text not null,                    -- day | week | month | all
  scope_key   text not null default 'global',   -- global | instrument:FX Vol 20 | tf:M5 …
  stats       jsonb not null default '{}'::jsonb,  -- theorique vs reel DISTINGUES
  computed_at timestamptz not null default now(),
  unique (user_id, period, scope_key)
);

-- ── notifications ───────────────────────────────────────────────────────────
create table if not exists public.notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind       text not null default 'signal',   -- signal | trend | invalidation | expiry
  title      text not null,
  body       text,
  read       boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists idx_notif_user on public.notifications (user_id, created_at desc);

-- ── system_logs ─────────────────────────────────────────────────────────────
create table if not exists public.system_logs (
  id         bigserial primary key,
  user_id    uuid references auth.users(id) on delete cascade,
  level      text not null default 'info',     -- info | warn | error
  event      text not null,
  payload    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- ── learner_findings (IA locale — absente du cahier v1.0, ajoutée) ──────────
create table if not exists public.learner_findings (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  dimension  text not null,                    -- source | conf | rr | direction | instrument…
  finding    jsonb not null default '{}'::jsonb,
  decision   text not null default 'surveille' check (decision in ('retenir','ecarter','surveille')),
  stats      jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============================================================================
-- RLS — activation + policies
-- ============================================================================

do $$
declare
  t text;
  private_tables text[] := array[
    'user_settings','analysis_results','analysis_history','trading_signals',
    'signal_events','backtest_campaigns','backtest_results','correlation_results',
    'risk_settings','trade_journal','performance_stats','notifications',
    'system_logs','learner_findings'];
begin
  foreach t in array private_tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_select_own', t);
    execute format('create policy %I on public.%I for select using (user_id = auth.uid())',
                   t || '_select_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert_own', t);
    execute format('create policy %I on public.%I for insert with check (user_id = auth.uid())',
                   t || '_insert_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_update_own', t);
    execute format('create policy %I on public.%I for update using (user_id = auth.uid()) with check (user_id = auth.uid())',
                   t || '_update_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete_own', t);
    execute format('create policy %I on public.%I for delete using (user_id = auth.uid())',
                   t || '_delete_own', t);
  end loop;
end $$;

-- Tables partagées : lecture pour les authentifiés, écriture service_role seulement.
alter table public.instruments     enable row level security;
alter table public.market_sources  enable row level security;
alter table public.market_candles  enable row level security;
alter table public.market_quotes   enable row level security;
alter table public.strategy_configs enable row level security;

create policy "instruments_read" on public.instruments
  for select to authenticated using (true);
create policy "market_sources_read" on public.market_sources
  for select to authenticated using (true);
create policy "market_candles_read" on public.market_candles
  for select to authenticated using (true);
create policy "market_quotes_read" on public.market_quotes
  for select to authenticated using (true);
create policy "strategy_configs_read_global" on public.strategy_configs
  for select to authenticated using (user_id is null or user_id = auth.uid());
create policy "strategy_configs_write_own" on public.strategy_configs
  for insert to authenticated with check (user_id = auth.uid());
create policy "strategy_configs_update_own" on public.strategy_configs
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "strategy_configs_delete_own" on public.strategy_configs
  for delete to authenticated using (user_id = auth.uid());

-- ============================================================================
-- Vérification (à exécuter après le script) :
--   select tablename, rowsecurity from pg_tables
--    where schemaname = 'public' order by tablename;
--   → 22 lignes, rowsecurity = true partout (20 du schéma + trades/signals de compatibilité).
-- ============================================================================

-- ============================================================================
-- Tables de compatibilité (ajoutées après audit — 21 décembre 2026)
-- Le module cloud existant de l'app (Réglages → URL/clé Supabase) attend
-- `trades` (journal synchronisé) et `signals` (signaux poussés).
-- ============================================================================

create table if not exists public.trades (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id         text not null,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table public.trades enable row level security;
create policy "trades_select_own" on public.trades for select using (user_id = auth.uid());
create policy "trades_insert_own" on public.trades for insert with check (user_id = auth.uid());
create policy "trades_update_own" on public.trades for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "trades_delete_own" on public.trades for delete using (user_id = auth.uid());

create table if not exists public.signals (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  sym        text not null,
  signal     text not null,
  conf       numeric,
  entry      numeric,
  sl         numeric,
  tp         numeric,
  rr         text,
  source     text,
  created_at timestamptz not null default now()
);
alter table public.signals enable row level security;
create policy "signals_select_own" on public.signals for select using (user_id = auth.uid());
create policy "signals_insert_own" on public.signals for insert with check (user_id = auth.uid());

-- ── frozen_series (jeu de bougies figé du walk-forward, par utilisateur) ────
-- Sauvegarde du dataset du walk-forward (smc-dataset.js) : une ligne par
-- série « SYMBOLE|TF ». RLS : chacun ne voit et n'écrit que les siennes.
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
drop policy if exists "frozen_series_update_own" on public.frozen_series for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "frozen_series_update_own" on public.frozen_series for update using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "frozen_series_delete_own" on public.frozen_series for delete using (user_id = auth.uid());
create policy "frozen_series_delete_own" on public.frozen_series for delete using (user_id = auth.uid());

-- ── device_settings (réglages synchronisés, point 2) ───────────────────────
-- Chaque utilisateur ne voit que ses propres réglages ; l'app pousse
-- automatiquement les clés smc_* (hors réglages par appareil : URL du pont,
-- pont actif, configuration cloud elle-même) et les restaure au démarrage.
create table if not exists public.device_settings (
  user_id    uuid not null references auth.users(id) on delete cascade,
  key        text not null,
  value      text,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

alter table public.device_settings enable row level security;

create policy "Lecture de ses réglages"
  on public.device_settings for select
  using (auth.uid() = user_id);

create policy "Insertion de ses réglages"
  on public.device_settings for insert
  with check (auth.uid() = user_id);

create policy "Mise à jour de ses réglages"
  on public.device_settings for update
  using (auth.uid() = user_id);
