-- 122 — a roster gap is one to-do per shop, not one per shop per day
--
-- 121 built the gap to-do exactly as asked: "Nobody rostered at <shop> on
-- <day>", for the next seven days. Measured on UAT the morning after, as a
-- real signed-in manager: 28 of them, and the Notifications page became one
-- sentence repeated 28 times with every keying to-do and leave request
-- pushed below the fold.
--
-- Nothing was WRONG. Every row was true, every link resolved, and the
-- feature was still a failure, because a list that is nine-tenths one
-- repeated line is a list people stop opening. This project already has the
-- rule written down in another form: an unmarked function raises nothing in
-- 066 because "a false alarm teaches people to ignore it". Volume is the
-- same defect wearing different clothes.
--
-- So: one row per shop, naming how many days and the last of them, linking
-- to the Coverage tab that already draws the detail day by day.
--
--     Ecotopia: nobody rostered on 4 days to 10 Dec
--
-- ── STEP 0 ──  preflight
-- ── STEP 1 ──  my_todos, with only the roster_gap arm changed
-- ── STEP 2 ──  verify
-- ── ROLLBACK ──  at the foot

do $$
begin
  if to_regprocedure('public.coverage_grid(date,date)') is null then
    raise exception '121 has not been applied here: coverage_grid is missing.';
  end if;
  if to_regprocedure('public.my_todos()') is null then
    raise exception 'my_todos() is missing — 114 has not been applied here.';
  end if;
end $$;

-- ── STEP 1 ───────────────────────────────────────────────────────────────

begin;

do $g122_my_todos$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('my_todos', '122');
  end if;
end $g122_my_todos$;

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
  -- fn-version: 122
  --
  -- 121's body. ONE arm differs — roster_gap, now grouped per shop.
  -- Everything above it is unchanged, copied from 121 rather than retyped.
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

  -- ── 122: ONE ROW PER SHOP, not one per shop per day ───────────────────
  --
  -- 121 emitted a to-do for every unrostered day. Correct, and unusable:
  -- five shops x seven days put 28 near-identical rows on Notifications and
  -- pushed every keying to-do and leave request below the fold. A list that
  -- is nine-tenths one repeated sentence is a list people stop reading —
  -- the same reason an unmarked function raises nothing in 066.
  --
  -- The detail is not lost, it has moved to where it is actionable: the
  -- Coverage tab already draws the day-by-day grid this links to.
  --
  -- `for_date` is the FIRST gap, so the shop needing somebody soonest sorts
  -- up. The date in the label is the LAST, which is what "to <date>" means.
  --
  -- Scoped by can_access_branch, NOT my_branch_ids(): a manager has no
  -- profile_branches rows, so scoping by assignment would send this to
  -- nobody. The same bug 117 fixed for the closing-time to-do.
  union all
  select g.branch_id, g.branch_name, g.first_gap, 'roster_gap',
         g.branch_name || ': nobody rostered on ' ||
           case when g.n = 1
                -- "on 1 day to 4 Dec" is a range with one end. A single day
                -- is named instead; same sentence, one fewer joint.
                then to_char(g.first_gap, 'FMDy FMDD Mon')
                else g.n || ' days to ' || to_char(g.last_gap, 'FMDD Mon')
           end,
         '/shifts?tab=coverage', false
    from (
      select c.branch_id, c.branch_name, count(*)::int as n,
             min(c.on_date) as first_gap, max(c.on_date) as last_gap
        from public.coverage_grid(public.business_today(),
                                  public.business_today() + 6) c
       where c.is_gap
       group by c.branch_id, c.branch_name
    ) g
   where public.has_capability('shifts.manage')

  order by 7 desc, 3, 2, 4
$$;

commit;

-- ── STEP 2 — verify ──────────────────────────────────────────────────────

do $$
declare
  v_mgr      uuid;
  v_ka       uuid;
  v_shops    int;
  v_rows     int;
  v_gapdays  int;
  v_label    text;
  v_n        int;
  v_first    date;
  v_last     date;
begin
  -- An actor chosen by CAPABILITY, never by role name: 027 broke on
  -- production picking by portal_role = 'admin', which no live account held.
  select p.id into v_mgr
    from public.profiles p
    join public.role_capabilities rc on rc.role = p.portal_role
   where rc.capability = 'shifts.manage' and p.portal_role <> 'inactive'
   limit 1;

  if v_mgr is null then
    raise notice 'SKIPPED | nobody here holds shifts.manage';
    return;
  end if;

  perform set_config('request.jwt.claims',
    json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  -- How many shops have a gap, and how many gap-DAYS do they have between
  -- them? The first is how many to-dos there must now be; the second is how
  -- many there WERE. If they are equal the test proves nothing, so that is
  -- stated as its own assertion rather than left to be noticed.
  select count(distinct branch_id), count(*)
    into v_shops, v_gapdays
    from public.coverage_grid(public.business_today(),
                              public.business_today() + 6)
   where is_gap;

  select count(*) into v_rows from public.my_todos() where kind = 'roster_gap';

  if v_gapdays = 0 then
    raise notice 'SKIPPED | no roster gap in the next 7 days to measure';
  else
    raise notice '% | one to-do per SHOP with a gap (% shop(s), % to-do(s))',
      v_rows = v_shops, v_shops, v_rows;

    -- THE CONTROL. With one gap-day per shop the grouped and ungrouped
    -- answers are identical, and the assertion above passes against the
    -- code it is meant to reject.
    raise notice '% | control: at least one shop has SEVERAL gap days (% days over % shops)',
      v_gapdays > v_shops, v_gapdays, v_shops;

    -- And the number in the sentence has to be the number of days, not the
    -- number of shops or a hardcoded 7.
    select g.n, g.first_gap, g.last_gap into v_n, v_first, v_last
      from (select branch_id, count(*)::int as n,
                   min(on_date) as first_gap, max(on_date) as last_gap
              from public.coverage_grid(public.business_today(),
                                        public.business_today() + 6)
             where is_gap group by branch_id) g
     order by g.n desc limit 1;

    select label into v_label from public.my_todos()
     where kind = 'roster_gap' order by label desc limit 1;

    raise notice '% | the label counts DAYS (%)',
      v_n = 1 or exists (select 1 from public.my_todos()
                          where kind = 'roster_gap'
                            and label like '%' || v_n || ' days to %'),
      coalesce(v_label, '(none)');

    raise notice '% | every one still links to Coverage',
      not exists (select 1 from public.my_todos()
                   where kind = 'roster_gap' and href <> '/shifts?tab=coverage');

    raise notice '% | none is marked overdue — a future day cannot be late',
      not exists (select 1 from public.my_todos()
                   where kind = 'roster_gap' and is_backlog);

    raise notice '% | it sorts by the SOONEST gap, not the last',
      not exists (select 1 from public.my_todos() t
                   join (select branch_id, min(on_date) as f
                           from public.coverage_grid(public.business_today(),
                                                     public.business_today() + 6)
                          where is_gap group by branch_id) g
                     on g.branch_id = t.branch_id
                  where t.kind = 'roster_gap' and t.for_date <> g.f);
  end if;

  -- The arms 121 and 117 built must be untouched by this. A body copied by
  -- hand is exactly where a silent amputation happens — 080 shipped one.
  --
  -- The first draft of this counted the KINDS THIS MANAGER CAN SEE and
  -- asserted at least one. It reported 0 and failed — correctly measuring
  -- the database and saying nothing about the function: the keying to-dos
  -- are scoped by my_branch_ids(), a manager has no profile_branches rows,
  -- so a manager legitimately has none of them. 121's own comment says so
  -- four lines above the arm it was checking.
  --
  -- The CLAIM is "the arms are still in the body", so the body is what gets
  -- read. Matching the quoted literal, not the bare word: four verify
  -- blocks in this repo have now read their own explanatory comment as code.
  select count(*) into v_n
    from unnest(array['sales_file','keyed_day','bills_by_country','cash_count',
                      'traffic','delivery','closing_time_not_set']) k
   where pg_get_functiondef('public.my_todos()'::regprocedure)
           like '%''' || k || '''%';
  raise notice '% | all 7 of the other to-do arms survived the rewrite (% found)',
    v_n = 7, v_n;

  -- A KA still gets none of this.
  select p.id into v_ka from public.profiles p
   where p.portal_role = 'ka' limit 1;
  if v_ka is not null then
    perform set_config('request.jwt.claims',
      json_build_object('sub', v_ka, 'role', 'authenticated')::text, true);
    raise notice '% | a KA is not asked to fix a roster they cannot edit',
      not exists (select 1 from public.my_todos() where kind = 'roster_gap');
    raise notice '% | control: the KA HAS to-dos, so that absence means something (%)',
      (select count(*) from public.my_todos()) > 0,
      (select count(*) from public.my_todos());
  end if;

  perform set_config('request.jwt.claims', null, true);
end $$;

-- ── ROLLBACK ─────────────────────────────────────────────────────────────
--
-- Re-apply 121, which carries the per-day arm and its own version marker.
-- There is no schema change here to undo: 122 replaces one function body.
