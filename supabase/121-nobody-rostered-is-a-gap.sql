-- ═══════════════════════════════════════════════════════════════════════════
-- 121 — coverage across every shop, and a gap you are told about
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 117   (my_todos, which gains an arm here)
--           120   (roster_people — the same "who works here" rule)
--
-- ── WHAT A GAP IS, AND WHAT IT IS NOT ─────────────────────────────────────
--
-- A gap is: **the shop is OPEN that day and nobody is rostered.**
--
-- A day the shop is shut is not a gap. That is the whole subtlety, and
-- without `shop_open_periods` the report would accuse every shop of failing
-- on every day it was closed — which is both wrong and so noisy that the
-- real gaps would be unfindable.
--
-- A shop with `has_staff = false` is also not a gap, ever. A shelf has
-- nobody in it by design (116), so "nobody rostered" is its permanent and
-- correct state. Reporting it daily would be the same noise by a different
-- route.
--
-- ── WHY THE NOTIFICATION IS A TO-DO AND NOT A STORED ROW ──────────────────
--
-- The owner asked for the gap to appear in Notifications. It goes in
-- `my_todos()`, not in the `notifications` table, and that is the whole
-- design of 114 applied rather than set aside:
--
--   A stored row would say "nobody rostered at Song Wat on Saturday" and
--   keep saying it after somebody was rostered, until something thought to
--   delete it. That is the stale stored to-do 114 was built to avoid — and
--   which 114's own first draft reintroduced with leave_waiting.
--
-- Worked out live, it disappears the moment the shift is added, because the
-- question IS the roster read again.
--
-- ── IT LOOKS FORWARD, WHICH NOTHING ELSE IN my_todos DOES ─────────────────
--
-- Every other to-do is about a day that has passed: the file was not
-- uploaded, the day was not keyed. A coverage gap is only useful BEFORE it
-- happens — being told on Sunday that nobody was in the shop on Saturday is
-- a post-mortem, not a to-do.
--
-- So this arm runs from today to today + 6, and it is the only one that
-- does. `is_backlog` is false for all of them: a future day cannot be
-- overdue.
--
-- ── WHO IS TOLD ───────────────────────────────────────────────────────────
--
-- "whoever manages that shop's roster" — `shifts.manage`, scoped by
-- `can_access_branch`, NOT by `my_branch_ids()`. A manager has no
-- profile_branches rows at all, so scoping by assignment would send the gap
-- to nobody. Same reasoning as 117's closing-time to-do, and the same bug
-- it was fixed for.

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
begin
  if to_regprocedure('public.my_todos()') is null then
    raise exception '117 has not been applied here: my_todos() is missing.';
  end if;
  if to_regprocedure('public.roster_people(uuid)') is null then
    raise exception '120 has not been applied here: roster_people is missing.';
  end if;
end $$;

-- ── STEP 1a — coverage, across every shop at once ─────────────────────────

create or replace function public.coverage_grid(p_from date, p_to date)
returns table (
  branch_id   uuid,
  branch_name text,
  on_date     date,
  is_open     boolean,
  rostered    int,
  /** Open, staffed, and nobody rostered. The thing to act on. */
  is_gap      boolean)
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if p_to < p_from then
    raise exception 'the end of the range is before its start';
  end if;
  if p_to - p_from > 62 then
    raise exception 'that range is longer than two months';
  end if;
  if not (public.has_capability('shifts.manage')
          or public.has_capability('shifts.view_own')) then
    raise exception 'you do not have access to the roster';
  end if;

  return query
  with shops as (
    select b.id, b.name
      from public.branches b
     where b.active
       and b.has_staff          -- a shelf with nobody in it is not a gap
       and public.can_access_branch(b.id)
  ),
  days as (
    select d::date as dt from generate_series(p_from, p_to, interval '1 day') d
  )
  select
    s.id, s.name, dy.dt,
    o.open_that_day,
    coalesce(r.n, 0)::int,
    -- A gap is OPEN and EMPTY. A closed day is not a gap, however empty.
    o.open_that_day and coalesce(r.n, 0) = 0
  from shops s
  cross join days dy
  cross join lateral (
    select exists (
      select 1 from public.shop_open_periods sop
       where sop.branch_id = s.id
         and dy.dt >= sop.opened_on
         and (sop.closed_on is null or dy.dt <= sop.closed_on)
    ) as open_that_day
  ) o
  left join lateral (
    select count(distinct w.staff_id) as n
      from public.work_schedules w
     where w.branch_id = s.id
       and w.date = dy.dt
       and w.shift <> 'off'
  ) r on true
  order by s.name, dy.dt;
end
$$;

comment on function public.coverage_grid is
  'Per shop per day: is it open, how many are rostered, and is that a gap. '
  'A closed day is never a gap; nor is a shop with has_staff = false.';

commit;

-- ── STEP 1b — the gap becomes a to-do ─────────────────────────────────────

begin;

do $g121_my_todos$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('my_todos', '121');
  end if;
end $g121_my_todos$;

create or replace function public.my_todos()
returns table (
  branch_id   uuid,
  branch_name text,
  for_date    date,
  kind        text,
  label       text,
  href        text,
  is_backlog  boolean)
language sql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
  -- fn-version: 121
  --
  -- 117's body, with ONE arm added at the end: a roster gap in the next
  -- seven days. Everything above it is 117's, unchanged.
  with mine as (
    select b.id, b.name, b.sales_source, b.closing_time, b.has_staff
      from public.my_branch_ids() m
      join public.branches b on b.id = m.branch_id
  ),
  staffed as (select * from mine where has_staff),
  needs_a_time as (
    select b.id, b.name
      from public.branches b
     where b.active and b.has_staff and b.closing_time is null
       and public.can_access_branch(b.id)
  ),
  win as (
    select staffed.*,
           greatest(
             coalesce((select max(sop.opened_on) from public.shop_open_periods sop
                        where sop.branch_id = staffed.id and sop.closed_on is null),
                      public.business_today()),
             public.business_today() - 2
           ) as from_date
      from staffed
  ),
  days as (
    select w.id, w.name, w.sales_source, w.closing_time, d::date as for_date
      from win w,
           generate_series(w.from_date, public.business_today(), interval '1 day') d
  ),
  due as (
    select d.*,
           d.for_date < public.business_today() as is_backlog,
           (d.for_date < public.business_today()
            or (now() at time zone 'Asia/Bangkok')::time
                 >= coalesce(d.closing_time, public.todo_fallback_closing_time())
                    - interval '1 hour') as is_due
      from days d
  ),
  open_days as (
    select due.* from due
     where exists (
       select 1 from public.shop_open_periods sop
        where sop.branch_id = due.id
          and due.for_date >= sop.opened_on
          and (sop.closed_on is null or due.for_date <= sop.closed_on))
  ),
  d as (select * from open_days where is_due)

  select d.id, d.name, d.for_date, 'sales_file',
         'Sales file not uploaded', '/sales/import', d.is_backlog
    from d
   where d.sales_source = 'adapos'
     and public.has_capability('sales.import')
     and not exists (select 1 from public.sales_bills sb
                      where sb.branch_id = d.id and sb.bill_date = d.for_date)

  union all
  select d.id, d.name, d.for_date, 'keyed_day',
         'The day not keyed', '/records/day', d.is_backlog
    from d
   where d.sales_source = 'keyed'
     and public.has_capability('sales.manual')
     and not exists (select 1 from public.daily_sales_value v
                      where v.branch_id = d.id and v.entry_date = d.for_date)

  union all
  select d.id, d.name, d.for_date, 'bills_by_country',
         'Bills by country not keyed', '/records/countries', d.is_backlog
    from d
   where public.has_capability('bills')
     and not exists (select 1 from public.bill_nationalities bn
                      where bn.branch_id = d.id and bn.entry_date = d.for_date)

  union all
  select d.id, d.name, d.for_date, 'cash_count',
         'Cash not counted', '/pos-money', d.is_backlog
    from d
   where public.has_capability('pos.money')
     and not exists (select 1 from public.pos_money_records pm
                      where pm.branch_id = d.id and pm.record_date = d.for_date)

  union all
  select d.id, d.name, d.for_date, 'traffic',
         'Traffic not keyed', '/traffic', d.is_backlog
    from d
   where public.has_capability('traffic')
     and not exists (select 1 from public.shop_traffic st
                      where st.branch_id = d.id and st.date = d.for_date)

  union all
  select dv.branch_id, b.name, dv.delivery_date, 'delivery',
         'A delivery to check in', '/deliveries', dv.delivery_date < public.business_today()
    from public.deliveries dv
    join public.branches b on b.id = dv.branch_id
   where dv.branch_id in (select m.branch_id from public.my_branch_ids() m)
     and public.has_capability('receiving')
     and dv.status in ('scheduled','in_transit','delivered')
     and dv.delivery_date <= public.business_today()

  union all
  select n.id, n.name, null::date, 'closing_time_not_set',
         'Closing time not set — to-dos are using ' ||
           to_char(public.todo_fallback_closing_time(), 'HH24:MI'),
         '/settings/store', false
    from needs_a_time n
   where public.has_capability('settings')

  -- ── NEW IN 121: nobody rostered, at a shop that is open ────────────────
  --
  -- The only FORWARD-looking to-do here. Every other one is about a day
  -- that has gone; this one is useless after the fact — being told on
  -- Sunday that nobody was in on Saturday is a post-mortem.
  --
  -- Seven days ahead, and `is_backlog` is false for all of them: a day that
  -- has not happened cannot be overdue.
  --
  -- Scoped by can_access_branch, NOT my_branch_ids(): a manager has no
  -- profile_branches rows, so scoping by assignment would send this to
  -- nobody. The same bug 117 fixed for the closing-time to-do.
  union all
  select c.branch_id, c.branch_name, c.on_date, 'roster_gap',
         'Nobody rostered at ' || c.branch_name || ' on ' ||
           to_char(c.on_date, 'FMDy FMDD Mon'),
         '/shifts?tab=coverage', false
    from public.coverage_grid(public.business_today(),
                              public.business_today() + 6) c
   where c.is_gap
     and public.has_capability('shifts.manage')

  order by 7 desc, 3, 2, 4
$$;

commit;

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 2 — verify
-- ═══════════════════════════════════════════════════════════════════════════
do $$
declare
  v_mgr uuid; v_ka uuid; v_sw uuid; v_shut uuid; v_empty uuid;
  v_n int; v_gapday date; v_before int; v_after int;
begin
  select id into v_sw from branches where name = 'Song Wat';
  select id into v_empty from branches where active and not has_staff order by name limit 1;
  select p.id into v_mgr from profiles p
   where p.removed_at is null and p.portal_role = 'manager' limit 1;
  select p.id into v_ka from profiles p join auth.users u on u.id = p.id
   where u.email = 'ka@storeops-uat.invalid';

  if v_sw is null or v_mgr is null then
    raise notice 'INFO    | no Song Wat or no manager — skipped';
    return;
  end if;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  -- ── the grid ──────────────────────────────────────────────────────────
  select count(*) into v_n from public.coverage_grid(
    public.business_today(), public.business_today() + 6);
  raise notice '% | coverage returns shops x 7 days (%)', v_n > 0, v_n;

  -- A CLOSED day is never a gap. This is the whole subtlety.
  select count(*) into v_n from public.coverage_grid(
    public.business_today() - 30, public.business_today())
   where not is_open and is_gap;
  raise notice '% | a day the shop was shut is never a gap (%)', v_n = 0, v_n;

  -- …and a gap is always open and always empty.
  select count(*) into v_n from public.coverage_grid(
    public.business_today(), public.business_today() + 6)
   where is_gap and (not is_open or rostered > 0);
  raise notice '% | every gap is open AND empty (%)', v_n = 0, v_n;

  -- A shelf with nobody in it must never appear at all.
  if v_empty is not null then
    select count(*) into v_n from public.coverage_grid(
      public.business_today(), public.business_today() + 6)
     where coverage_grid.branch_id = v_empty;
    raise notice '% | a shop with nobody in it is not in coverage (%)', v_n = 0, v_n;
  end if;

  -- ── the to-do ─────────────────────────────────────────────────────────
  select count(*) into v_before from public.my_todos() where kind = 'roster_gap';
  select count(*) into v_n from public.coverage_grid(
    public.business_today(), public.business_today() + 6) where is_gap;
  raise notice '% | every gap is a to-do for a manager (% gaps, % to-dos)',
    v_before = v_n, v_n, v_before;

  raise notice '% | and none of them is marked overdue',
    not exists (select 1 from public.my_todos()
                 where kind = 'roster_gap' and is_backlog);
  raise notice '% | …nor dated in the past',
    not exists (select 1 from public.my_todos()
                 where kind = 'roster_gap' and for_date < public.business_today());

  -- ── IT CLEARS ITSELF, which is why it is a to-do and not a row ────────
  select for_date into v_gapday from public.my_todos()
   where kind = 'roster_gap' and branch_id = v_sw order by for_date limit 1;
  if v_gapday is null then
    raise notice 'INFO    | no Song Wat gap in the next 7 days to test clearing with';
  else
    perform set_config('app.roster_change_reason', 'verify-121', true);
    insert into work_schedules (staff_id, branch_id, date, shift, created_by)
    -- `roster_people` RETURNS SETOF UUID, so the column is named after the
    -- function, not `id`. Aliased rather than guessed.
    values ((select r from public.roster_people(v_sw) r limit 1),
            v_sw, v_gapday, 'am', v_mgr);
    select count(*) into v_after from public.my_todos()
     where kind = 'roster_gap' and branch_id = v_sw and for_date = v_gapday;
    raise notice '% | rostering somebody makes the gap disappear, with nothing marked read',
      v_after = 0;
    delete from work_schedules
     where branch_id = v_sw and date = v_gapday and created_by = v_mgr;
    select count(*) into v_after from public.my_todos()
     where kind = 'roster_gap' and branch_id = v_sw and for_date = v_gapday;
    raise notice '% | …and removing them brings it back', v_after = 1;
    perform set_config('app.roster_change_reason', '', true);
  end if;

  -- ── a KA is not told to fix a rota ────────────────────────────────────
  if v_ka is not null then
    perform set_config('request.jwt.claims',
      json_build_object('sub', v_ka, 'role', 'authenticated')::text, true);
    select count(*) into v_n from public.my_todos() where kind = 'roster_gap';
    raise notice '% | a KA gets no roster-gap to-do (%)', v_n = 0, v_n;
    -- …but may still READ coverage, which is how they see who is on.
    select count(*) into v_n from public.coverage_grid(
      public.business_today(), public.business_today() + 6);
    raise notice '% | …though they can still read coverage for their shops (%)', v_n > 0, v_n;
  end if;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   drop function if exists coverage_grid(date, date);
--   …and restore my_todos from 117, which has no roster_gap arm.
