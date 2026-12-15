-- ============================================================
-- Phase 31: faster RLS check on public.cells
-- ============================================================
-- Why: the phase-2 policy checks
--     cue_id IN (SELECT c.id FROM cues c JOIN rundowns r … JOIN profiles p
--                WHERE p.id = auth.uid())
-- That subquery is uncorrelated, so for every statement on cells Postgres
-- builds a hash of EVERY cue the team owns — all rundowns, trashed cues
-- included — before it can check even one row. Writing one duplicated cue's
-- cells therefore costs time proportional to the whole team's cue count
-- (this is the step that made duplicateCuesWithIds much slower than
-- insertCueAt, which writes no cells).
--
-- New policy: the same rule, written as a correlated EXISTS that looks up the
-- row's own cue by primary key, and auth.uid() wrapped in (select …) so it is
-- evaluated once per statement instead of once per row. Cost now grows with
-- the number of cells touched, not with the size of the team's data.
--
-- Access is unchanged: a cell is visible/writable when its cue belongs to a
-- rundown of the caller's team (one profile per user, profiles.id =
-- auth.uid()). Same command (ALL), same roles (default: public), USING is
-- also the INSERT/UPDATE check, exactly as before. Nested RLS on cues,
-- rundowns and profiles still applies inside the check, as before.
--
-- No functions are created, so there is nothing to grant or revoke; the
-- security-definer share/collab RPCs bypass RLS and are not affected.
-- Uses only existing indexes: cues primary key, rundowns primary key,
-- profiles primary key, cells unique (cue_id, column_id).
--
-- Safe to re-run. The app works with either policy (no code depends on it).
--
-- Rollback (restores the phase-2 policy verbatim):
--   begin;
--   drop policy if exists "team members can manage cells" on public.cells;
--   create policy "team members can manage cells"
--     on public.cells for all
--     using (
--       cue_id in (
--         select c.id from public.cues c
--         join public.rundowns r on r.id = c.rundown_id
--         join public.profiles p on p.team_id = r.team_id
--         where p.id = auth.uid()
--       )
--     );
--   commit;
-- ============================================================

begin;

drop policy if exists "team members can manage cells" on public.cells;

create policy "team members can manage cells"
  on public.cells for all
  using (
    exists (
      select 1
      from public.cues c
      join public.rundowns r on r.id = c.rundown_id
      join public.profiles p on p.team_id = r.team_id
      where c.id = cells.cue_id
        and p.id = (select auth.uid())
    )
  );

commit;
