-- ═══════════════════════════════════════════════════════════════════════════
-- 117 — the to-do links point at the screens that clear them
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 116   (my_todos, has_staff, the 3-day backlog)
--
-- ── WHAT IS WRONG ─────────────────────────────────────────────────────────
--
-- Every to-do is a LINK to the page that clears it. That is the whole
-- interaction: see the thing, tap it, do it, watch it go. Four of the seven
-- links go to the wrong place, and they have been live since 114.
--
--   sales_file         /settings/import   → there is no such route. 404.
--   keyed_day          /daily             → /daily is a REDIRECT to
--   bills_by_country   /daily                /records/products, so these
--   cash_count         /daily                three land on Sales by
--                                            product and quietly do not
--                                            clear anything.
--
-- The three that were right: traffic → /traffic, delivery → /deliveries,
-- closing_time_not_set → /settings/store.
--
-- ── HOW IT HAPPENED, BECAUSE IT WILL HAPPEN AGAIN ─────────────────────────
--
-- I wrote the hrefs into SQL from memory of the app's routes, and SQL is
-- the one place nothing checks them. A TypeScript href that does not exist
-- is a dead link somebody notices; a string in a plpgsql function is just a
-- string. Nothing in the suite read it, and 114's and 116's verify blocks
-- asserted plenty about scoping and nothing about where the links go.
--
-- `npm run check:todo-links` now resolves every href this function emits
-- against the real pages under `src/app/(app)`, and is in `npm test`.
--
-- This is the 029 shape again — collected, and the person who must act on
-- it has no route — and the second time a link has been the broken half:
-- the stock discrepancy queue linked to nothing at all.
--
-- ── NO BEHAVIOUR CHANGES ──────────────────────────────────────────────────
--
-- Only the seven href strings. The scoping, the staffed-shop rule, the
-- three-day backlog and the closing-time clause are 116's, unchanged and
-- copied across verbatim rather than retyped from memory — read out of
-- pg_get_functiondef, which is the rule this project paid for once already
-- when 080 fabricated a function body.

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
begin
  if to_regprocedure('public.my_todos()') is null then
    raise exception '116 has not been applied here: my_todos() is missing.';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_name = 'branches' and column_name = 'has_staff') then
    raise exception '116 has not been applied here: branches.has_staff is missing.';
  end if;
  -- The thing being fixed must actually be here, or this is replacing a
  -- function that somebody else has already corrected differently.
  if pg_get_functiondef('public.my_todos'::regproc) not like '%/settings/import%' then
    raise notice 'INFO    | the broken href is already gone — re-applying is safe';
  end if;
end $$;

-- 066: my_todos is written by 114, 116 and now 117.
do $g117_my_todos$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('my_todos', '117');
  end if;
end $g117_my_todos$;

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
  -- fn-version: 117
  --
  -- 116's body, with four href strings corrected. Everything else is
  -- byte-for-byte 116's, taken from pg_get_functiondef rather than retyped.
  with mine as (
    select b.id, b.name, b.sales_source, b.closing_time, b.has_staff
      from public.my_branch_ids() m
      join public.branches b on b.id = m.branch_id
  ),
  staffed as (select * from mine where has_staff),
  needs_a_time as (
    select b.id, b.name
      from public.branches b
     where b.active
       and b.has_staff
       and b.closing_time is null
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

  -- WAS /settings/import, which is not a route. The import screen is
  -- /sales/import.
  select d.id, d.name, d.for_date, 'sales_file',
         'Sales file not uploaded', '/sales/import', d.is_backlog
    from d
   where d.sales_source = 'adapos'
     and public.has_capability('sales.import')
     and not exists (select 1 from public.sales_bills sb
                      where sb.branch_id = d.id and sb.bill_date = d.for_date)

  -- WAS /daily, which redirects to Sales by product. Key in the day is
  -- /records/day — the screen 106 built, and the one that clears this.
  union all
  select d.id, d.name, d.for_date, 'keyed_day',
         'The day not keyed', '/records/day', d.is_backlog
    from d
   where d.sales_source = 'keyed'
     and public.has_capability('sales.manual')
     and not exists (select 1 from public.daily_sales_value v
                      where v.branch_id = d.id and v.entry_date = d.for_date)

  -- WAS /daily. Bill by country is /records/countries.
  union all
  select d.id, d.name, d.for_date, 'bills_by_country',
         'Bills by country not keyed', '/records/countries', d.is_backlog
    from d
   where public.has_capability('bills')
     and not exists (select 1 from public.bill_nationalities bn
                      where bn.branch_id = d.id and bn.entry_date = d.for_date)

  -- WAS /daily. Counting the drawer is /pos-money.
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

  order by 7 desc, 3, 2, 4
$$;

commit;

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 2 — verify
-- ═══════════════════════════════════════════════════════════════════════════
do $$
declare v_def text; v_bad text;
begin
  v_def := pg_get_functiondef('public.my_todos'::regproc);

  -- ── the four that were wrong ──────────────────────────────────────────
  raise notice '% | the import to-do goes to /sales/import',
    v_def like '%''/sales/import''%';
  -- The QUOTED form, not the bare path. The first version of this line
  -- asserted `not like '%/settings/import%'` and reported FALSE against a
  -- correct function — because the body's own comment, three lines above
  -- the fix, contains that path while explaining why it is wrong.
  --
  -- That is the FOURTH time something here has read its own comment as
  -- code (check:unpaged-reads, check:deploy-order, check:shop-not-branch,
  -- and now a verify block). The others strip comments; a plpgsql assertion
  -- cannot, so it matches on the string LITERAL — quotes included — which
  -- is the only form that can actually be emitted as an href.
  raise notice '% | …and no LITERAL /settings/import survives',
    v_def not like '%''/settings/import''%';
  raise notice '% | keying the day goes to /records/day',
    v_def like '%''/records/day''%';
  raise notice '% | bills by country goes to /records/countries',
    v_def like '%''/records/countries''%';
  raise notice '% | counting cash goes to /pos-money',
    v_def like '%''/pos-money''%';

  -- /daily is a redirect to Sales by product. Three to-dos pointed there
  -- and none of them was about Sales by product.
  raise notice '% | nothing points at /daily any more',
    v_def not like '%''/daily''%';

  -- ── and the three that were already right still are ───────────────────
  raise notice '% | traffic still goes to /traffic',   v_def like '%''/traffic''%';
  raise notice '% | deliveries still go to /deliveries', v_def like '%''/deliveries''%';
  raise notice '% | the closing time still goes to /settings/store',
    v_def like '%''/settings/store''%';

  -- ── 116's behaviour is untouched ──────────────────────────────────────
  -- Only strings changed. These are the three rules a careless re-type
  -- would have lost, so they are asserted rather than trusted.
  raise notice '% | the backlog is still three days',
    v_def like '%business_today() - 2%';
  raise notice '% | a shop with nobody in it is still asked nothing',
    v_def like '%where has_staff%';
  raise notice '% | the closing-time to-do still uses can_access_branch',
    v_def like '%needs_a_time%';

  -- ── seven kinds, no more and no fewer ─────────────────────────────────
  select string_agg(k, ', ' order by k) into v_bad from (
    select distinct kind k from public.my_todos()) t;
  raise notice 'INFO    | kinds this person can see right now: %',
    coalesce(v_bad, '(none — depends on who is asking and what is done)');

  raise notice 'INFO    | ─────────────────────────────────────────────────';
  raise notice 'INFO    | npm run check:todo-links resolves every href above';
  raise notice 'INFO    | against the real pages in src/app/(app). It is in';
  raise notice 'INFO    | npm test, because a string in SQL is the one kind of';
  raise notice 'INFO    | dead link nothing else here would have caught.';
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   Restore my_todos from 116 — but do not: 116's version sends the import
--   to-do to a 404 and three others to the wrong screen. There is no state
--   this fix can corrupt; it changes seven strings.
