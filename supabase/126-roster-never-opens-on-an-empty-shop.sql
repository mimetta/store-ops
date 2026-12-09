-- 126 — Roster never opens on a shop with nobody on it
--
-- 120 settled this: "Roster must not open on an empty shop. Open on the
-- person's home shop; for roles that see every shop, open on the shop with
-- the most people rostered this week, and never on a closed shop or one with
-- nobody there."
--
-- `roster_default_branch()` obeys it and was not the fault. When nothing is
-- rostered anywhere it returns NULL — deliberately, with a comment saying the
-- screen should say so — and the PAGE then did this:
--
--     (defaultBranch) ?? profile?.branch_id ?? (seesAll ? branches[0]?.id : null)
--
-- `branches[0]` is the first shop ALPHABETICALLY. So a manager with no home
-- shop, in a week nobody is rostered, landed on Central Chiang Mai and read
-- "Nobody is assigned to this shop yet" — the exact sentence 120 exists to
-- prevent, reached by a different route.
--
-- Found by the training probe's manager half, which had never run: it sat
-- after process.exit().
--
-- ── WHY THIS IS A MIGRATION AND NOT A ONE-LINE PAGE FIX ──────────────────
--
-- The page fix is real and comes with it, but deleting `branches[0]` alone
-- would leave the manager on NULL and an empty screen in a quiet week — true,
-- and not useful. The rule wants a shop with PEOPLE on it, and "which shop
-- has people" is a question the database should answer once rather than each
-- screen guessing.
--
-- So a third fallback: the shop with the most people ASSIGNED to it,
-- regardless of whether this week happens to be rostered. That shop shows a
-- roster grid with names and no shifts — which is "nothing planned yet", a
-- true and actionable statement — instead of "nobody works here".
--
-- ── STEP 0 ──  preflight
-- ── STEP 1 ──  roster_default_branch gains a last resort
-- ── STEP 2 ──  verify
-- ── ROLLBACK ──  at the foot

do $$
begin
  if to_regprocedure('public.roster_default_branch(date)') is null then
    raise exception '120 has not been applied here: roster_default_branch is missing.';
  end if;
end $$;

-- ── STEP 1 ───────────────────────────────────────────────────────────────

begin;

do $g126$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('roster_default_branch', '126');
  end if;
end $g126$;

create or replace function public.roster_default_branch(p_week_of date default null)
returns uuid
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  -- fn-version: 126
  --
  -- 120's body, with ONE arm added at the end. Everything above it is 120's,
  -- unchanged and in the same order, so a week that has a roster gets exactly
  -- the answer it got before.
  with wk as (
    select date_trunc('week', coalesce(p_week_of, public.business_today()))::date as a
  ),
  -- Only shops this person may actually open, that are trading, and that
  -- somebody works at. `has_staff` is 116's column: a shelf with nobody in
  -- it is never the right place to land.
  candidates as (
    select b.id, b.name,
           (select count(distinct w.staff_id) from public.work_schedules w
             where w.branch_id = b.id
               and w.date between (select a from wk) and (select a + 6 from wk)
               and w.shift <> 'off') as rostered,
           -- NEW IN 126: how many people WORK here at all, rostered or not.
           -- This is what `roster_people` counts, and therefore what decides
           -- whether the screen says "Nobody is assigned to this shop yet".
           (select count(*) from public.profiles p
             where p.portal_role <> 'inactive'
               and (p.branch_id = b.id
                    or exists (select 1 from public.profile_branches pb
                                where pb.profile_id = p.id
                                  and pb.branch_id = b.id))) as assigned
      from public.branches b
     where b.active
       and b.has_staff
       and public.can_access_branch(b.id)
  ),
  home as (
    select c.id from candidates c
     where c.id = (select p.branch_id from profiles p
                    where p.id = public.current_profile_id())
       -- A home shop that is shut or empty is not a landing place either.
       -- The instruction's "never" outranks its "open on the home shop".
       and c.rostered > 0
  )
  select coalesce(
    (select id from home),
    -- Busiest first; name as the tie-break so the answer is stable rather
    -- than whatever the planner returns first.
    (select id from candidates where rostered > 0 order by rostered desc, name limit 1),
    -- NEW IN 126. Nothing is rostered anywhere this week — a quiet week, a
    -- shutdown, or simply before next month's roster is published. Land on
    -- the shop with the most people on it rather than on NULL, because the
    -- caller's own fallback was `branches[0]`, alphabetically, which is how
    -- a manager ended up on a pop-up nobody works at.
    --
    -- A shop with people and no shifts says "nothing planned yet". A shop
    -- with neither says "nobody works here". Only the first is true.
    (select id from candidates where assigned > 0 order by assigned desc, name limit 1),
    -- And if NO shop this person can reach has anybody on it, NULL is still
    -- the honest answer. There is no good landing place, and inventing one
    -- would be the original bug.
    null
  )
$function$;

commit;

-- ── STEP 2 — verify ──────────────────────────────────────────────────────

do $$
declare
  v_mgr      uuid;
  v_got      uuid;
  v_name     text;
  v_assigned int;
  v_rostered int;
  v_quiet    date;
begin
  select p.id into v_mgr
    from public.profiles p
   where p.portal_role = 'manager' and p.branch_id is null
   limit 1;

  if v_mgr is null then
    raise notice 'SKIPPED | no manager without a home shop to test with';
    return;
  end if;

  perform set_config('request.jwt.claims',
    json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  -- A week far enough out that nothing is rostered in it. THE CONTROL for
  -- everything below: if this week turns out to have a roster, the whole
  -- assertion is about the ordinary path and proves nothing about the new
  -- arm. So it is measured, not assumed.
  v_quiet := date_trunc('week', public.business_today() + 120)::date;
  select count(distinct w.staff_id) into v_rostered
    from public.work_schedules w
   where w.date between v_quiet and v_quiet + 6 and w.shift <> 'off';
  raise notice '% | control: the test week really has nobody rostered (%)',
    v_rostered = 0, v_rostered;

  v_got := public.roster_default_branch(v_quiet);
  raise notice '% | a quiet week still lands somewhere', v_got is not null;

  if v_got is not null then
    select b.name into v_name from public.branches b where b.id = v_got;
    select count(*) into v_assigned
      from public.profiles p
     where p.portal_role <> 'inactive'
       and (p.branch_id = v_got
            or exists (select 1 from public.profile_branches pb
                        where pb.profile_id = p.id and pb.branch_id = v_got));
    -- The whole point: the shop it lands on has PEOPLE, so the screen cannot
    -- say "Nobody is assigned to this shop yet".
    raise notice '% | …on a shop with people on it (% — % assigned)',
      v_assigned > 0, v_name, v_assigned;

    raise notice '% | …and never on a shop with no staff',
      (select b.has_staff from public.branches b where b.id = v_got);
    raise notice '% | …nor an inactive one',
      (select b.active from public.branches b where b.id = v_got);
  end if;

  -- And a week that IS rostered must be unchanged by this migration: the
  -- new arm is a last resort, not a new preference.
  --
  -- Whether such a week exists is a fact about this database, so it is
  -- MEASURED rather than assumed. The first draft asserted it of
  -- business_today() and failed — correctly reporting that the current week
  -- has no roster either, and saying nothing at all about the function.
  -- That is the "assert the claim, not the state of the database" trap, and
  -- it is the second time in this file's life.
  select min(date_trunc('week', w.date)::date) into v_quiet
    from public.work_schedules w
   where w.shift <> 'off'
     and exists (select 1 from public.branches b
                  where b.id = w.branch_id and b.active and b.has_staff);

  if v_quiet is null then
    raise notice 'INFO    | nothing is rostered in ANY week here, so the ordinary path cannot be tested';
  else
    v_got := public.roster_default_branch(v_quiet);
    select count(distinct w.staff_id) into v_rostered
      from public.work_schedules w
     where w.branch_id = v_got
       and w.date between v_quiet and v_quiet + 6
       and w.shift <> 'off';
    raise notice '% | a week that IS rostered still picks a ROSTERED shop (%, % on it)',
      v_rostered > 0, to_char(v_quiet, 'FMDD Mon'), v_rostered;
  end if;

  perform set_config('request.jwt.claims', null, true);
end $$;

-- ── ROLLBACK ─────────────────────────────────────────────────────────────
--
-- Re-apply 120, which carries the three-arm version and its own marker.
