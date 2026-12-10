-- ============================================================
-- PHASE 28 — Hide cues (keep a cue without running it)
-- Run in the Supabase SQL editor for project uzdclslxchlzwzklfikx
-- ============================================================

-- A hidden cue keeps its number but is skipped by timing, the live show and
-- every read-only/show view. Hiding a group heading hides its children as one
-- unit (their own flag is kept, so unhiding the group restores them).
alter table public.cues
  add column if not exists hidden boolean not null default false;

-- Collaborators update cues through collab_update_cue(), which only applies
-- allow-listed keys. Recreated from phase 22 with 'hidden' added; otherwise
-- unchanged. (get_shared_rundown / get_collab_rundown / collab_get_rundown_cues
-- serialise whole cue rows, so they pick up the new column automatically.)
create or replace function public.collab_update_cue(p_token text, p_cue_id uuid, p_updates jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_link public.collaboration_links := public.collab_link_or_raise(p_token);
  v_allowed_keys text[] := array[
    'title','subtitle','cue_number','duration_ms','duration_mode','scripts',
    'not_final','start_type','start_time_override','auto_start',
    'background_color','locked','group_id','cue_type','hidden'
  ];
  v_key text;
  v_patch jsonb := '{}'::jsonb;
begin
  if not exists (select 1 from public.cues where id = p_cue_id and rundown_id = v_link.rundown_id) then
    raise exception 'Cue does not belong to this rundown';
  end if;
  for v_key in select jsonb_object_keys(p_updates) loop
    if v_key = any(v_allowed_keys) then
      v_patch := v_patch || jsonb_build_object(v_key, p_updates -> v_key);
    end if;
  end loop;

  update public.cues set
    title = coalesce(v_patch->>'title', title),
    subtitle = case when v_patch ? 'subtitle' then v_patch->>'subtitle' else subtitle end,
    cue_number = coalesce(v_patch->>'cue_number', cue_number),
    duration_ms = coalesce((v_patch->>'duration_ms')::int, duration_ms),
    duration_mode = coalesce(v_patch->>'duration_mode', duration_mode),
    scripts = coalesce(v_patch->'scripts', scripts),
    not_final = coalesce((v_patch->>'not_final')::boolean, not_final),
    start_type = coalesce(v_patch->>'start_type', start_type),
    start_time_override = case when v_patch ? 'start_time_override' then v_patch->>'start_time_override' else start_time_override end,
    auto_start = coalesce((v_patch->>'auto_start')::boolean, auto_start),
    background_color = case when v_patch ? 'background_color' then v_patch->>'background_color' else background_color end,
    locked = coalesce((v_patch->>'locked')::boolean, locked),
    group_id = case when v_patch ? 'group_id' then (v_patch->>'group_id')::uuid else group_id end,
    cue_type = coalesce(v_patch->>'cue_type', cue_type),
    hidden = coalesce((v_patch->>'hidden')::boolean, hidden),
    updated_at = now()
  where id = p_cue_id;
end;
$$;
grant execute on function public.collab_update_cue(text, uuid, jsonb) to anon, authenticated;

-- ── Rollback ────────────────────────────────────────────────────────────────
-- Re-run the collab_update_cue definition from schema_phase22.sql (it has no
-- 'hidden' key), then:
--   alter table public.cues drop column if exists hidden;
