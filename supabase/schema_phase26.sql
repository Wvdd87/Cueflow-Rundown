-- ============================================================
-- PHASE 26 — Supabase keep-alive.
-- A single-row counter plus one RPC that bumps it. Called daily by
-- .github/workflows/supabase-keepalive.yml (POST /rest/v1/rpc/keepalive) so
-- the free-tier project gets a real database WRITE and isn't auto-paused.
-- Touches no app tables. The table is unreachable over REST (RLS on, no
-- policies, no grants); the only way in is the function below.
-- Verify:  select id, pinged_at, pings, now() - pinged_at as age from public.keepalive;
-- Run in the Supabase SQL editor for project uzdclslxchlzwzklfikx
-- ============================================================

create table if not exists public.keepalive (
  id         smallint     primary key default 1,
  pinged_at  timestamptz  not null default now(),
  pings      bigint       not null default 0,
  constraint keepalive_single_row check (id = 1)
);

insert into public.keepalive (id) values (1) on conflict (id) do nothing;

alter table public.keepalive enable row level security;

-- Supabase's default privileges grant table access to anon/authenticated on
-- every new public table; take them back. RLS with no policies already blocks
-- REST access, this makes it a hard no at the privilege level too.
revoke all on table public.keepalive from anon, authenticated;

create or replace function public.keepalive()
returns void
language sql
security definer
set search_path = ''
as $$
  update public.keepalive set pinged_at = now(), pings = pings + 1 where id = 1;
$$;

-- Postgres grants EXECUTE to PUBLIC by default, AND Supabase's default
-- privileges grant it explicitly to anon/authenticated. Revoke all three,
-- then grant back to anon only (the key the workflow uses).
revoke all on function public.keepalive() from public, anon, authenticated;
grant execute on function public.keepalive() to anon;

-- ------------------------------------------------------------
-- ROLLBACK (run manually if you ever remove the keep-alive):
--   drop function if exists public.keepalive();
--   drop table if exists public.keepalive;
-- ------------------------------------------------------------
