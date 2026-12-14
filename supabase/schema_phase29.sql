-- ============================================================
-- Phase 29: CSV / XLSX import — one transactional RPC
-- ============================================================
-- The browser parses the file and builds the whole rundown (ids included);
-- this function validates it and writes it in ONE transaction, so an import
-- either lands completely or not at all.
--
--  * security invoker  → runs as the calling user: every insert still goes
--                         through the normal row-level-security policies.
--  * idempotent        → payload.rundown.id is the client's idempotency key.
--                         A repeat call with the same id (double click, retry
--                         after a lost response) returns the existing rundown
--                         instead of creating a second one.
--  * capped            → payload size and row counts are checked here too, not
--                         only in the browser.
--  * Only `authenticated` may execute it (revoked from public and anon).
--
-- Payload shape (all ids are client-generated uuids):
-- {
--   "rundown": { "id", "name", "event_id" | null },
--   "columns": [ { "id", "name", "col_type", "position", "width", "options", "option_colors" } ],
--   "cues":    [ { "id", "position", "cue_type", "group_id", "title", "subtitle",
--                  "start_type", "start_time_override", "duration_ms", "duration_mode",
--                  "scripts", "not_final" } ],
--   "cells":   [ { "cue_id", "column_id", "content" } ],
--   "notes":   [ { "cue_id", "content" } ]
-- }
--
-- Rollback:
--   drop function if exists public.import_rundown(jsonb);
-- ============================================================

create or replace function public.import_rundown(payload jsonb)
returns uuid
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  uid        uuid := auth.uid();
  v_team     uuid;
  v_rid      uuid;
  v_name     text;
  v_event    uuid;
  v_owner    uuid;
  n_cues     int;
  n_cols     int;
  n_cells    int;
  n_notes    int;
begin
  if uid is null then
    raise exception 'Not signed in' using errcode = '28000';
  end if;

  -- ── Shape + size caps ────────────────────────────────────────────────
  if payload is null or jsonb_typeof(payload) <> 'object' then
    raise exception 'Invalid import payload' using errcode = '22023';
  end if;
  if octet_length(payload::text) > 8 * 1024 * 1024 then
    raise exception 'Import is too large (max 8 MB of data)' using errcode = '54000';
  end if;
  if jsonb_typeof(payload -> 'rundown') <> 'object'
     or jsonb_typeof(coalesce(payload -> 'columns', '[]')) <> 'array'
     or jsonb_typeof(coalesce(payload -> 'cues', '[]')) <> 'array'
     or jsonb_typeof(coalesce(payload -> 'cells', '[]')) <> 'array'
     or jsonb_typeof(coalesce(payload -> 'notes', '[]')) <> 'array' then
    raise exception 'Invalid import payload' using errcode = '22023';
  end if;

  n_cues  := jsonb_array_length(coalesce(payload -> 'cues', '[]'));
  n_cols  := jsonb_array_length(coalesce(payload -> 'columns', '[]'));
  n_cells := jsonb_array_length(coalesce(payload -> 'cells', '[]'));
  n_notes := jsonb_array_length(coalesce(payload -> 'notes', '[]'));
  if n_cues = 0 then
    raise exception 'Nothing to import' using errcode = '22023';
  end if;
  if n_cues > 500 then
    raise exception 'Too many cues (max 500)' using errcode = '54000';
  end if;
  if n_cols > 50 then
    raise exception 'Too many columns (max 50)' using errcode = '54000';
  end if;
  if n_cells > n_cues * n_cols or n_notes > n_cues then
    raise exception 'Invalid import payload' using errcode = '22023';
  end if;

  -- ── Who / where ──────────────────────────────────────────────────────
  select team_id into v_team from profiles where id = uid;
  if v_team is null then
    raise exception 'No team for this user' using errcode = '42501';
  end if;

  v_rid   := (payload #>> '{rundown,id}')::uuid;
  v_name  := btrim(coalesce(payload #>> '{rundown,name}', ''));
  v_event := nullif(payload #>> '{rundown,event_id}', '')::uuid;
  if v_rid is null then
    raise exception 'Missing import key' using errcode = '22023';
  end if;
  if length(v_name) = 0 or length(v_name) > 200 then
    raise exception 'Rundown name must be 1–200 characters' using errcode = '22023';
  end if;
  if v_event is not null and not exists (
    select 1 from events where id = v_event and team_id = v_team
  ) then
    raise exception 'Event not found' using errcode = '42501';
  end if;

  -- ── Idempotency: same key → same rundown ─────────────────────────────
  select created_by into v_owner from rundowns where id = v_rid;
  if found then
    if v_owner = uid then
      return v_rid;
    end if;
    raise exception 'Import key already used' using errcode = '23505';
  end if;

  -- ── Validate rows before writing anything ────────────────────────────
  if exists (
    select 1 from jsonb_to_recordset(coalesce(payload -> 'columns', '[]'))
      as c(id uuid, name text, col_type text, width int, options jsonb, option_colors jsonb)
    where c.id is null
       or length(btrim(coalesce(c.name, ''))) not between 1 and 200
       or c.col_type not in ('richtext', 'dropdown')
       or coalesce(c.width, 0) not between 60 and 2000
       or (c.options is not null and jsonb_typeof(c.options) <> 'array')
       or (c.options is not null and jsonb_array_length(c.options) > 500)
       or (c.option_colors is not null and jsonb_typeof(c.option_colors) <> 'object')
  ) then
    raise exception 'Invalid column in import' using errcode = '22023';
  end if;

  if exists (
    select 1 from jsonb_to_recordset(payload -> 'cues')
      as q(id uuid, cue_type text, group_id uuid, title text, subtitle text,
           start_type text, start_time_override text, duration_ms bigint,
           duration_mode text, scripts jsonb)
    where q.id is null
       or q.cue_type not in ('cue', 'heading')
       or q.start_type not in ('soft', 'hard')
       or (q.start_type = 'hard' and (q.start_time_override is null
           or q.start_time_override !~ '^[0-2][0-9]:[0-5][0-9]:[0-5][0-9]$'))
       or coalesce(q.duration_ms, -1) not between 0 and 86400000
       or q.duration_mode not in ('manual', 'auto')
       or length(coalesce(q.title, '')) > 20000
       or length(coalesce(q.subtitle, '')) > 20000
       or jsonb_typeof(coalesce(q.scripts, '[]')) <> 'array'
       or length(coalesce(q.scripts, '[]')::text) > 400000
       or (q.cue_type = 'heading' and q.group_id is not null)
  ) then
    raise exception 'Invalid cue in import' using errcode = '22023';
  end if;

  -- Groups may only point at a heading in this same import.
  if exists (
    select 1 from jsonb_to_recordset(payload -> 'cues') as q(id uuid, group_id uuid)
    where q.group_id is not null
      and not exists (
        select 1 from jsonb_to_recordset(payload -> 'cues') as h(id uuid, cue_type text)
        where h.id = q.group_id and h.cue_type = 'heading'
      )
  ) then
    raise exception 'Invalid group in import' using errcode = '22023';
  end if;

  -- Cells / notes may only reference cues and columns from this import.
  if exists (
    select 1 from jsonb_to_recordset(coalesce(payload -> 'cells', '[]'))
      as x(cue_id uuid, column_id uuid, content text)
    where length(coalesce(x.content, '')) > 100000
       or not exists (select 1 from jsonb_to_recordset(payload -> 'cues') as q(id uuid) where q.id = x.cue_id)
       or not exists (select 1 from jsonb_to_recordset(coalesce(payload -> 'columns', '[]')) as c(id uuid) where c.id = x.column_id)
  ) or exists (
    select 1 from jsonb_to_recordset(coalesce(payload -> 'notes', '[]'))
      as x(cue_id uuid, content text)
    where length(coalesce(x.content, '')) > 100000
       or not exists (select 1 from jsonb_to_recordset(payload -> 'cues') as q(id uuid) where q.id = x.cue_id)
  ) then
    raise exception 'Invalid cell in import' using errcode = '22023';
  end if;

  -- ── Write (RLS applies to every statement) ───────────────────────────
  -- A key used in another team is invisible here (RLS), so the lookup above
  -- misses it and the primary key catches it instead.
  begin
    insert into rundowns (id, name, team_id, event_id, created_by)
    values (v_rid, v_name, v_team, v_event, uid);
  exception when unique_violation then
    raise exception 'Import key already used' using errcode = '23505';
  end;

  insert into columns (id, rundown_id, name, col_type, position, width, options, option_colors)
  select c.id, v_rid, btrim(c.name), c.col_type, coalesce(c.position, 0), c.width, c.options, c.option_colors
  from jsonb_to_recordset(coalesce(payload -> 'columns', '[]'))
    as c(id uuid, name text, col_type text, position int, width int, options jsonb, option_colors jsonb);

  -- One statement: the group_id self-references are checked at its end.
  insert into cues (id, rundown_id, position, cue_type, group_id, title, subtitle,
                    start_type, start_time_override, duration_ms, duration_mode,
                    scripts, not_final)
  select q.id, v_rid, coalesce(q.position, 0), q.cue_type, q.group_id,
         coalesce(q.title, ''), q.subtitle, q.start_type,
         case when q.start_type = 'hard' then q.start_time_override end,
         q.duration_ms::int, q.duration_mode, coalesce(q.scripts, '[]'),
         coalesce(q.not_final, false)
  from jsonb_to_recordset(payload -> 'cues')
    as q(id uuid, position int, cue_type text, group_id uuid, title text, subtitle text,
         start_type text, start_time_override text, duration_ms bigint, duration_mode text,
         scripts jsonb, not_final boolean)
  order by q.position;

  insert into cells (cue_id, column_id, content)
  select x.cue_id, x.column_id, x.content
  from jsonb_to_recordset(coalesce(payload -> 'cells', '[]'))
    as x(cue_id uuid, column_id uuid, content text);

  insert into private_notes (cue_id, user_id, content)
  select x.cue_id, uid, x.content
  from jsonb_to_recordset(coalesce(payload -> 'notes', '[]'))
    as x(cue_id uuid, content text);

  return v_rid;
end;
$$;

revoke all on function public.import_rundown(jsonb) from public;
revoke all on function public.import_rundown(jsonb) from anon;
grant execute on function public.import_rundown(jsonb) to authenticated;

-- ============================================================
-- Verification checklist (run in the SQL Editor after applying)
-- ============================================================
-- 1. Runs as the caller, with a pinned search_path:
--      select prosecdef, proconfig from pg_proc where proname = 'import_rundown';
--      → prosecdef = false   (false = SECURITY INVOKER)
--      → proconfig = {"search_path=public, pg_temp"}
--
-- 2. Only signed-in users may call it:
--      select has_function_privilege('anon',          'public.import_rundown(jsonb)', 'execute') as anon,
--             has_function_privilege('authenticated', 'public.import_rundown(jsonb)', 'execute') as authenticated,
--             has_function_privilege('public',        'public.import_rundown(jsonb)', 'execute') as public;
--      → anon = false, authenticated = true, public = false
--
-- 3. Grants list (no PUBLIC / anon rows expected):
--      select grantee, privilege_type from information_schema.routine_privileges
--      where routine_schema = 'public' and routine_name = 'import_rundown';
--
-- 4. anon is refused even if it tries:
--      begin; set local role anon; select public.import_rundown('{}'::jsonb); rollback;
--      → ERROR: permission denied for function import_rundown
--
-- 5. An authenticated role without a user (no JWT) is refused by the function:
--      begin; set local role authenticated; select public.import_rundown('{}'::jsonb); rollback;
--      → ERROR: Not signed in
