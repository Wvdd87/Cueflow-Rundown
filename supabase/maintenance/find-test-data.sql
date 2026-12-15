-- ============================================================
-- READ-ONLY: find data that browser-test runs left in this project.
-- Run in the Supabase SQL editor. Nothing here changes data.
-- See docs/import.md → "Removing test data that older runs left in production".
--
-- Before tests/e2e/run.mjs existed, the Playwright specs signed up throwaway
-- accounts as <prefix>.<number>@gmail.com (now <prefix>.<number>@example.com,
-- against a separate test project only). Every prefix ever used is listed below;
-- tests/e2e/target.test.mjs fails if a spec uses a prefix missing from this list.
-- example.com is a reserved domain, so no real user can have such an address.
-- pdfgrab, pdfseed, probe and probeenter were one-off (uncommitted) probe scripts.
-- ============================================================

create temporary view test_accounts as
select id, email, created_at
from auth.users
where email ~ '^(actionfb|autoc|cr|exp\.test|focusctx|follow|groupcolor|hide|hs\.test|importui|live\.test|p4\.test|p4e\.test|p4mv\.test|p5\.test|p6\.test|p7\.test|pdfgrab|pdfseed|probe|probeenter|probespace|runshow|scriptbreaks|scriptexport|scriptsize|scriptw|sh2\.test|share\.test|todo4\.test|todo5\.test|todo6\.test|todo60\.test|todo61\.test|todo62\.test|todo63\.test|todo64\.test|todo64c\.test|todo65\.test|todo7\.test|todo74|todo74b|todo77|todo8\.test|todo9\.test|tpl\.test|trash\.test|verify)\.[0-9]+@(gmail|example)\.com$';

-- 1. The accounts and what each one owns
select a.email, a.id as user_id, a.created_at,
       (select count(*) from public.teams t where t.owner_id = a.id)       as teams_owned,
       (select count(*) from public.events e where e.created_by = a.id)    as events_created,
       (select count(*) from public.rundowns r where r.created_by = a.id)  as rundowns_created
from test_accounts a
order by a.created_at;

-- 2. Teams, events and rundowns that deleting these users will remove (cascade)
select 'team' as kind, t.id, t.name, null::uuid as team_id from public.teams t where t.owner_id in (select id from test_accounts)
union all
select 'event', e.id, e.name, e.team_id from public.events e where e.team_id in (select id from public.teams where owner_id in (select id from test_accounts))
union all
select 'rundown', r.id, r.name, r.team_id from public.rundowns r where r.team_id in (select id from public.teams where owner_id in (select id from test_accounts))
order by kind, name;

-- 3. SAFETY: must return 0 rows before deleting anything.
--    a) a test team that has a member who is NOT a test account
select 'team has a real member' as problem, t.id as team_id, p.id as member_id
from public.teams t
join public.profiles p on p.team_id = t.id
where t.owner_id in (select id from test_accounts)
  and p.id not in (select id from test_accounts)
union all
--    b) a test account that created events/rundowns in a team it does not own
--       (the user delete would fail: created_by does not cascade)
select 'event in a foreign team', e.id, e.created_by from public.events e
where e.created_by in (select id from test_accounts)
  and e.team_id not in (select id from public.teams where owner_id in (select id from test_accounts))
union all
select 'rundown in a foreign team', r.id, r.created_by from public.rundowns r
where r.created_by in (select id from test_accounts)
  and r.team_id not in (select id from public.teams where owner_id in (select id from test_accounts));

-- 4. Storage files that will NOT cascade: delete these folders in Storage → cell-attachments first
select o.name as storage_path
from storage.objects o
where o.bucket_id = 'cell-attachments'
  and split_part(o.name, '/', 1) in (
    select r.id::text from public.rundowns r
    where r.team_id in (select id from public.teams where owner_id in (select id from test_accounts))
  )
order by o.name;
