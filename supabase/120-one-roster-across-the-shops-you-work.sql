-- ═══════════════════════════════════════════════════════════════════════════
-- 120 — a roster that never draws "elsewhere" and "off" the same
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 111   (shop_open_periods, branches.has_staff comes with 116)
--           116   (branches.has_staff)
--
-- ── THE MEASUREMENT THIS EXISTS FOR ───────────────────────────────────────
--
-- Seeded with production's real shape — seven KAs across two or three shops
-- — **43 of the 98 cells on one shop's weekly grid were an em-dash, and all
-- 43 were days that person was working at another shop.** Not one was a day
-- with nothing planned.
--
-- A per-branch roster draws "working at Talat Noi" and "not working at all"
-- identically, so on real data every dash means the opposite of what it
-- looks like and a manager cannot tell who is free. `029` again: the
-- information exists and the person who needs it cannot see it.
--
-- ── WHY THIS CANNOT BE DONE IN THE SCREEN ─────────────────────────────────
--
-- To draw "elsewhere" you must know a person has a shift at a shop the
-- VIEWER may not see — and RLS correctly hides that row completely. A KA at
-- Song Wat and Talat Noi cannot read Siam Discovery's roster, so a
-- colleague's Siam Discovery day is invisible to them, and the screen has
-- nothing to draw.
--
-- `roster_grid` is SECURITY DEFINER for exactly that one fact, and leaks
-- nothing else: for a shift at a shop the viewer cannot access it returns
-- `elsewhere = true` with the branch id and NAME both NULL. The screen
-- renders "Other shop". The owner asked for precisely this.
--
-- Everything else it returns is already readable: `read work_schedules`
-- gives `shifts.view_own` holders their colleagues' PUBLISHED shifts at
-- branches they can access, which is 004's rule and is not widened here.
-- The function re-applies that rule itself rather than relying on the
-- policy, because SECURITY DEFINER has already stepped around it.
--
-- ── NO PAY, EVER ──────────────────────────────────────────────────────────
--
-- Nothing here touches `pay_rates`, `overtime` or any cost. A roster says
-- who is working. The owner's instruction was "never pay" and the simplest
-- way to keep it is for the function to have no column that could carry it.

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
begin
  if to_regclass('public.work_schedules') is null then
    raise exception 'work_schedules is missing.';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_name = 'branches' and column_name = 'has_staff') then
    raise exception '116 has not been applied here: branches.has_staff is missing.';
  end if;
  -- The whole design rests on one person having at most one shift a day.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.work_schedules'::regclass and contype = 'u'
       and pg_get_constraintdef(oid) = 'UNIQUE (staff_id, date)') then
    raise exception 'work_schedules is no longer UNIQUE (staff_id, date). '
      'roster_grid returns one row per person per day on that basis.';
  end if;
end $$;

-- ── STEP 1a — who is on a shop's roster ───────────────────────────────────

create or replace function public.roster_people(p_branch uuid)
returns setof uuid
language sql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
  -- Home shop OR assigned shop — the inverse of my_branch_ids(). A KA at
  -- Song Wat and Talat Noi appears on both shops' rosters, which is the
  -- point: each shop's manager needs to see them.
  select p.id
    from profiles p
   where p.removed_at is null
     and p.portal_role is not null
     and p.portal_role not in ('inactive','staff')
     and (p.branch_id = p_branch
          or exists (select 1 from profile_branches pb
                      where pb.profile_id = p.id and pb.branch_id = p_branch))
$$;

comment on function public.roster_people is
  'Everybody who works at this shop, home or assigned. The inverse of '
  'my_branch_ids().';

-- ── STEP 1b — the grid ────────────────────────────────────────────────────

create or replace function public.roster_grid(
  p_branch uuid, p_from date, p_to date)
returns table (
  staff_id      uuid,
  staff_name    text,
  staff_role    text,
  on_date       date,
  -- NULL means nothing is planned. 'off' means a planned day off. They are
  -- different answers and the screen draws them differently.
  shift         text,
  /** true when the shift is at the shop being looked at. */
  is_here       boolean,
  /** true when the person is working, but at another shop. */
  elsewhere     boolean,
  /** The other shop's name — NULL when the viewer may not see that shop,
   *  which is what makes the screen say "Other shop" without naming it. */
  elsewhere_name text,
  is_published  boolean,
  not_worked_reason text)
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_manage boolean := public.has_capability('shifts.manage');
begin
  if not public.can_access_branch(p_branch) then
    raise exception 'that shop is not one of yours';
  end if;
  if not (v_manage or public.has_capability('shifts.view_own')) then
    raise exception 'you do not have access to the roster';
  end if;
  if p_to < p_from then
    raise exception 'the end of the range is before its start';
  end if;
  -- A bound, because this is SECURITY DEFINER and the caller picks the
  -- range. 62 days is two months, which is the longest view the screen has.
  if p_to - p_from > 62 then
    raise exception 'that range is longer than two months';
  end if;

  return query
  with people as (
    select p.id, coalesce(p.nickname, p.full_name, p.email) as nm, p.portal_role
      from profiles p
     where p.id in (select public.roster_people(p_branch))
  ),
  days as (
    select d::date as dt from generate_series(p_from, p_to, interval '1 day') d
  )
  select
    pe.id,
    pe.nm,
    pe.portal_role,
    dy.dt,
    w.shift,
    w.branch_id = p_branch,
    w.branch_id is not null and w.branch_id <> p_branch and w.shift <> 'off',
    -- The one fact SECURITY DEFINER is here for, and the only place the
    -- other shop's identity is allowed to narrow: named when the viewer can
    -- reach that shop, NULL when they cannot. Never the id — a name withheld
    -- and an id returned would be the same leak wearing a hat.
    case
      when w.branch_id is null or w.branch_id = p_branch then null
      when w.shift = 'off' then null
      when public.can_access_branch(w.branch_id)
        then (select b.name from branches b where b.id = w.branch_id)
      else null
    end,
    w.published_at is not null,
    w.not_worked_reason
  from people pe
  cross join days dy
  left join public.work_schedules w
    on w.staff_id = pe.id
   and w.date = dy.dt
   -- 004's rule, re-applied here because SECURITY DEFINER has already
   -- stepped around the policy that carries it: somebody who cannot manage
   -- the roster sees PUBLISHED shifts only, including their own.
   and (v_manage or w.published_at is not null)
  order by pe.nm, dy.dt;
end
$$;

comment on function public.roster_grid is
  'One row per person per day for a shop. NULL shift = nothing planned; '
  '`off` = a planned day off; `elsewhere` = working at another shop, named '
  'only when the viewer may see that shop. Never carries pay.';

-- ── STEP 1c — which shop to open on ───────────────────────────────────────

-- roster_default_branch is written by 120 and by 126, so it carries a
-- version marker and this guard: re-applying 120 over 126 would silently
-- take away the last-resort arm, and a manager would be back on
-- "Nobody is assigned to this shop yet" in any week with no roster.
do $g120_rdb$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('roster_default_branch', '120');
  end if;
end $g120_rdb$;

create or replace function public.roster_default_branch(p_week_of date default null)
returns uuid
language sql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
  -- fn-version: 120
  --
  -- "Roster must not open on an empty shop. Open on the person's home shop;
  --  for roles that see every shop, open on the shop with the most people
  --  rostered this week, and never on a closed shop or one with nobody
  --  there."
  --
  -- Found by looking: a manager with no home shop landed on Central Chiang
  -- Mai — a pop-up nobody works at — and was told "nobody is assigned to
  -- this shop yet", with the populated roster two clicks away and no hint
  -- it existed.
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
               and w.shift <> 'off') as rostered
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
    -- Nothing is rostered anywhere this person can see. Returning NULL is
    -- the honest answer and the screen says so, rather than landing them
    -- somewhere arbitrary and letting them conclude the roster is empty.
    null
  )
$$;

comment on function public.roster_default_branch is
  'The shop the roster should open on: the home shop if it is trading, '
  'staffed and has somebody rostered this week; otherwise the busiest such '
  'shop; otherwise NULL, which the screen explains.';

commit;

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 2 — verify
-- ═══════════════════════════════════════════════════════════════════════════
do $$
declare
  v_mgr uuid; v_ka uuid; v_sw uuid; v_tn uuid; v_empty uuid;
  v_n int; v_name text; v_pick uuid; v_a date; v_b date;
begin
  select id into v_sw from branches where name = 'Song Wat';
  select id into v_tn from branches where name = 'Talat Noi';
  select id into v_empty from branches where active and not has_staff order by name limit 1;
  select p.id into v_mgr from profiles p
   where p.removed_at is null and p.portal_role = 'manager' limit 1;
  -- NOT Ink. Ink works at all three shops, so nothing is ever hidden from
  -- them and the "Other shop" assertion below passes against zero rows —
  -- which proves nothing. Ploy is at Song Wat and Talat Noi only, so Ink's
  -- Siam Discovery day is exactly the case this function exists for.
  select p.id into v_ka from profiles p join auth.users u on u.id = p.id
   where u.email like 'multishop-%' and p.nickname = 'Ploy' limit 1;

  if v_sw is null or v_mgr is null then
    raise notice 'INFO    | no Song Wat or no manager here — the rest is skipped';
    return;
  end if;

  v_a := date_trunc('week', public.business_today())::date;
  v_b := v_a + 6;

  -- ── as a manager ──────────────────────────────────────────────────────
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  select count(*) into v_n from public.roster_people(v_sw);
  raise notice '% | Song Wat has % person/people on its roster', v_n > 0, v_n;

  select count(*) into v_n from public.roster_grid(v_sw, v_a, v_b);
  raise notice '% | the grid returns a row per person per day (%)', v_n > 0, v_n;

  -- THE assertion. Before this, those cells were indistinguishable from
  -- "nothing planned"; now they carry a shop.
  select count(*) into v_n from public.roster_grid(v_sw, v_a, v_b) where elsewhere;
  raise notice '% | % cell(s) say "working at another shop"', v_n > 0, v_n;

  select count(*) into v_n from public.roster_grid(v_sw, v_a, v_b)
   where shift is null;
  raise notice 'INFO    | % cell(s) are genuinely nothing-planned', v_n;

  -- "Elsewhere" and "off" must never look alike — so they must never BE
  -- alike in the data either.
  select count(*) into v_n from public.roster_grid(v_sw, v_a, v_b)
   where elsewhere and shift = 'off';
  raise notice '% | no cell is both elsewhere and off (%)', v_n = 0, v_n;
  select count(*) into v_n from public.roster_grid(v_sw, v_a, v_b)
   where elsewhere and shift is null;
  raise notice '% | and none is both elsewhere and nothing-planned (%)', v_n = 0, v_n;

  -- A manager sees every shop, so every elsewhere is NAMED for them.
  select count(*) into v_n from public.roster_grid(v_sw, v_a, v_b)
   where elsewhere and elsewhere_name is null;
  raise notice '% | a manager sees every other shop by name (% unnamed)', v_n = 0, v_n;

  -- ── the shop it opens on ──────────────────────────────────────────────
  v_pick := public.roster_default_branch();
  select name into v_name from branches where id = v_pick;
  raise notice '% | it opens on a real shop, not the first alphabetically (%)',
    v_pick is not null, coalesce(v_name, '(nothing rostered anywhere)');
  raise notice '% | …and that shop is trading and staffed',
    coalesce((select active and has_staff from branches where id = v_pick), true);
  raise notice '% | …and somebody is rostered there this week',
    coalesce((select count(*) > 0 from work_schedules
               where branch_id = v_pick and date between v_a and v_b
                 and shift <> 'off'), true);
  if v_empty is not null then
    raise notice '% | it never picks a shop with nobody in it (% is not it)',
      v_pick is distinct from v_empty, (select name from branches where id = v_empty);
  end if;

  -- ── refusals ──────────────────────────────────────────────────────────
  begin
    perform public.roster_grid(v_sw, v_a, v_a + 400);
    raise notice 'f | a 400-day range should have been refused';
  exception when others then
    raise notice 't | a range longer than two months is refused';
  end;
  begin
    perform public.roster_grid(v_sw, v_b, v_a);
    raise notice 'f | a backwards range should have been refused';
  exception when others then
    raise notice 't | a backwards range is refused';
  end;

  -- ── as a KA, which is where the leak would be ─────────────────────────
  if v_ka is not null and v_tn is not null then
    perform set_config('request.jwt.claims',
      json_build_object('sub', v_ka, 'role', 'authenticated')::text, true);

    select count(*) into v_n from public.roster_grid(v_sw, v_a, v_b);
    raise notice '% | a KA reads their own shop''s grid (% cells)', v_n > 0, v_n;

    -- Every row a KA sees must be published. 004's rule, re-applied inside
    -- a SECURITY DEFINER function that has stepped around the policy.
    select count(*) into v_n from public.roster_grid(v_sw, v_a, v_b)
     where shift is not null and not is_published;
    raise notice '% | …and never an unpublished one (%)', v_n = 0, v_n;

    -- The point of the whole function: a shift at a shop they cannot see is
    -- reported as happening, WITHOUT naming where.
    -- THE assertion this function exists for, and it must not be vacuous:
    -- a colleague working at a shop this KA cannot see is reported as
    -- working, with no name. Asserted as > 0, so a change that silently
    -- stopped returning those rows would fail here rather than look tidy.
    select count(*) into v_n from public.roster_grid(v_sw, v_a, v_b)
     where elsewhere and elsewhere_name is null;
    raise notice '% | % cell(s) read "Other shop" — working, name withheld', v_n > 0, v_n;

    -- …and the shops they CAN see are still named, so the withholding is
    -- selective rather than a blanket blank.
    select count(*) into v_n from public.roster_grid(v_sw, v_a, v_b)
     where elsewhere and elsewhere_name is not null;
    raise notice '% | …while % cell(s) still name a shop they can reach', v_n > 0, v_n;
    select count(*) into v_n from public.roster_grid(v_sw, v_a, v_b)
     where elsewhere and elsewhere_name is not null
       and not public.can_access_branch(
         (select id from branches b where b.name = elsewhere_name));
    raise notice '% | no shop is NAMED that this KA cannot reach (%)', v_n = 0, v_n;

    -- And a shop that is not theirs at all is still refused outright.
    begin
      perform public.roster_grid(v_empty, v_a, v_b);
      raise notice 'f | a shop that is not theirs should have been refused';
    exception when others then
      raise notice 't | a shop that is not theirs is refused';
    end;
  else
    raise notice 'INFO    | no multi-shop KA here — run npm run seed:multi-shop';
  end if;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   drop function if exists roster_grid(uuid, date, date);
--   drop function if exists roster_default_branch(date);
--   drop function if exists roster_people(uuid);
