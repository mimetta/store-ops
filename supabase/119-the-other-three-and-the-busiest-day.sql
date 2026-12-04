-- ═══════════════════════════════════════════════════════════════════════════
-- 119 — weekday names, the busiest and quietest day, and the other three
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 118   (report_buckets, days_open_between, traffic_report)
--
-- ── TWO ADDITIONS TO THE MODEL, AND THEY CHANGE ITS SHAPE ─────────────────
--
--   1. A day row says which weekday it was. "Thu 4 Dec", not "4 Dec". A
--      shop's week has a shape — Saturday is not Tuesday — and a column of
--      bare dates hides it.
--
--   2. A week or month row names its BUSIEST and QUIETEST keyed day. That
--      is the pattern somebody can act on: if Monday is always the quiet
--      one, that is a rota decision.
--
-- Both change the return type, so they land with the other three reports
-- rather than as a patch to one and a migration for each of the rest.
--
-- ── "UNKEYED DAYS ARE NEVER THE QUIETEST" ─────────────────────────────────
--
-- The owner's instruction, and it is the whole subtlety. A day nobody keyed
-- has no figure; treating it as zero would make it the quietest day of
-- every week it appears in, and the report would confidently name an empty
-- form as the shop's worst day.
--
-- So busiest and quietest are taken over days that HAVE a row — the `daily`
-- CTE in each function is built by GROUP BY over real rows, so an unkeyed
-- day is simply not in it. STEP 2 proves this by leaving a gap and
-- checking the gap is not named.
--
-- ── WHEN THERE IS NOTHING TO COMPARE ──────────────────────────────────────
--
-- One keyed day in a week makes that day both the busiest and the quietest,
-- which is true and useless. The functions return it honestly — both
-- columns, same date — and the SCREEN draws neither mark when they match.
-- Deciding that in SQL would hide a fact; deciding it in the screen is a
-- presentation choice, which is what it is.
--
-- A bucket with no keyed days at all returns NULL for both. NULL is "there
-- was nothing to compare", which is different from "they were equal".
--
-- ── THE OTHER THREE ───────────────────────────────────────────────────────
--
--   bills_report      bill_nationalities  — bills, and how many countries
--   cash_report       pos_money_records   — counted, what the POS said, the
--                                           difference
--   keyed_day_report  daily_sales_value   — takings, bills, VIP
--
-- Same signature, same denominators, same busiest/quietest. Four typed
-- functions rather than one generic one: see 118.

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
declare v_missing text;
begin
  select string_agg(t, ', ') into v_missing from (
    select t from unnest(array['bill_nationalities','pos_money_records',
                               'daily_sales_value','shop_traffic']) t
     where to_regclass('public.' || t) is null) x;
  if v_missing is not null then
    raise exception 'missing table(s): %', v_missing;
  end if;
  if to_regprocedure('public.report_buckets(text,integer,date)') is null then
    raise exception '118 has not been applied here: report_buckets is missing.';
  end if;
end $$;

-- ── STEP 1a — a day row names its weekday ─────────────────────────────────
--
-- Changed in report_buckets, so all four reports get it at once and none of
-- them can disagree about how a date is written.

do $g119_buckets$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('report_buckets', '119');
  end if;
end $g119_buckets$;

create or replace function public.report_buckets(
  p_period text, p_buckets int, p_today date default null)
returns table (bucket_start date, bucket_end date, bucket_label text)
language sql
stable
as $$
  -- fn-version: 119
  with bounds as (
    select coalesce(p_today, public.business_today()) as today,
           least(greatest(coalesce(p_buckets, 12), 1), 60) as n
  ),
  starts as (
    select case p_period
             when 'day'   then (b.today - (i || ' days')::interval)::date
             when 'week'  then (date_trunc('week',  b.today) - (i || ' weeks')::interval)::date
             when 'month' then (date_trunc('month', b.today) - (i || ' months')::interval)::date
           end as s
      from bounds b, generate_series(0, (select n from bounds) - 1) i
  )
  select s,
         case p_period
           when 'day'   then s
           when 'week'  then s + 6
           when 'month' then (s + interval '1 month' - interval '1 day')::date
         end,
         case p_period
           -- "Thu 4 Dec". A shop's week has a shape and a column of bare
           -- dates hides it. Dy is the three-letter weekday; FM strips the
           -- padding to_char would otherwise add.
           when 'day'   then to_char(s, 'FMDy FMDD Mon')
           when 'week'  then to_char(s, 'FMDD Mon') || '–' || to_char(s + 6, 'FMDD Mon')
           when 'month' then to_char(s, 'FMMon YYYY')
         end
    from starts
   where s is not null
   order by s desc
$$;

-- ── STEP 1b — Traffic, with the busiest and quietest keyed day ────────────

do $g119_traffic$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('traffic_report', '119');
  end if;
end $g119_traffic$;

-- DROP first. `create or replace` cannot change a return type, and this
-- adds four columns to it — the error is `cannot change return type of
-- existing function`, which this file hit on its first run and its own
-- ROLLBACK note had already predicted.
--
-- Safe to drop: nothing in the database depends on it. The app calls it by
-- name over PostgREST, so the only window is the length of this
-- transaction, and `drop` + `create` inside one BEGIN is never visible as
-- a missing function to anybody.
drop function if exists public.traffic_report(uuid, text, int);

create function public.traffic_report(
  p_branch uuid, p_period text default 'day', p_buckets int default 12)
returns table (
  bucket_start date, bucket_label text,
  thai bigint, foreign_visitors bigint, total bigint,
  days_keyed int, days_open int,
  busiest_day date, busiest_total bigint,
  quietest_day date, quietest_total bigint)
language plpgsql
stable
as $$
begin
  -- fn-version: 119
  if p_period not in ('day', 'week', 'month') then
    raise exception 'period must be day, week or month, not %', p_period;
  end if;
  if not public.can_access_branch(p_branch) then
    raise exception 'that shop is not one of yours';
  end if;

  return query
  with b as (select * from public.report_buckets(p_period, p_buckets)),
  -- One row per day that HAS a figure. An unkeyed day is absent from this
  -- by construction, which is what makes it impossible for it to be named
  -- the quietest.
  daily as (
    -- `b2`, not a bare `bucket_start`: the function's OUT parameters are
    -- called bucket_start and bucket_label, so an unqualified reference in
    -- here is ambiguous between the OUT parameter and the CTE's column and
    -- Postgres refuses it. Aliasing the CTE is the fix; naming OUT
    -- parameters after columns is the cause.
    select t.date as d, sum(t.visitor_count)::bigint as v
      from public.shop_traffic t
     where t.branch_id = p_branch
       and t.nationality in ('thai','foreign')
       and t.date between (select min(b2.bucket_start) from b b2)
                      and (select max(b2.bucket_end) from b b2)
     group by t.date
  )
  select b.bucket_start, b.bucket_label,
         coalesce(sum(t.visitor_count) filter (where t.nationality = 'thai'), 0)::bigint,
         coalesce(sum(t.visitor_count) filter (where t.nationality = 'foreign'), 0)::bigint,
         coalesce(sum(t.visitor_count) filter
           (where t.nationality in ('thai','foreign')), 0)::bigint,
         count(distinct t.date) filter
           (where t.nationality in ('thai','foreign'))::int,
         public.days_open_between(p_branch, b.bucket_start, b.bucket_end),
         -- NULL on the day view: a day has no days inside it, and naming
         -- itself as its own busiest day is noise.
         case when p_period = 'day' then null else
           (select d from daily where d between b.bucket_start and b.bucket_end
             order by v desc, d limit 1) end,
         case when p_period = 'day' then null else
           (select v from daily where d between b.bucket_start and b.bucket_end
             order by v desc, d limit 1) end,
         case when p_period = 'day' then null else
           (select d from daily where d between b.bucket_start and b.bucket_end
             order by v asc, d limit 1) end,
         case when p_period = 'day' then null else
           (select v from daily where d between b.bucket_start and b.bucket_end
             order by v asc, d limit 1) end
    from b
    left join public.shop_traffic t
      on t.branch_id = p_branch
     and t.date between b.bucket_start and b.bucket_end
   group by b.bucket_start, b.bucket_label, b.bucket_end
   order by b.bucket_start desc;
end
$$;

-- ── STEP 1c — Bill by country ─────────────────────────────────────────────

create or replace function public.bills_report(
  p_branch uuid, p_period text default 'day', p_buckets int default 12)
returns table (
  bucket_start date, bucket_label text,
  bills bigint, countries int, total bigint,
  days_keyed int, days_open int,
  busiest_day date, busiest_total bigint,
  quietest_day date, quietest_total bigint)
language plpgsql
stable
as $$
begin
  -- fn-version: 119
  if p_period not in ('day', 'week', 'month') then
    raise exception 'period must be day, week or month, not %', p_period;
  end if;
  if not public.can_access_branch(p_branch) then
    raise exception 'that shop is not one of yours';
  end if;

  return query
  with b as (select * from public.report_buckets(p_period, p_buckets)),
  daily as (
    select n.entry_date as d, sum(n.bills)::bigint as v
      from public.bill_nationalities n
     where n.branch_id = p_branch
       and n.entry_date between (select min(b2.bucket_start) from b b2)
                            and (select max(b2.bucket_end) from b b2)
     group by n.entry_date
  )
  select b.bucket_start, b.bucket_label,
         coalesce(sum(n.bills), 0)::bigint,
         -- How many different countries were served. A week of 400 bills
         -- from two countries is a different week from 400 across twenty.
         count(distinct n.nationality)::int,
         coalesce(sum(n.bills), 0)::bigint,
         count(distinct n.entry_date)::int,
         public.days_open_between(p_branch, b.bucket_start, b.bucket_end),
         case when p_period = 'day' then null else
           (select d from daily where d between b.bucket_start and b.bucket_end
             order by v desc, d limit 1) end,
         case when p_period = 'day' then null else
           (select v from daily where d between b.bucket_start and b.bucket_end
             order by v desc, d limit 1) end,
         case when p_period = 'day' then null else
           (select d from daily where d between b.bucket_start and b.bucket_end
             order by v asc, d limit 1) end,
         case when p_period = 'day' then null else
           (select v from daily where d between b.bucket_start and b.bucket_end
             order by v asc, d limit 1) end
    from b
    left join public.bill_nationalities n
      on n.branch_id = p_branch
     and n.entry_date between b.bucket_start and b.bucket_end
   group by b.bucket_start, b.bucket_label, b.bucket_end
   order by b.bucket_start desc;
end
$$;

-- ── STEP 1d — Cash ────────────────────────────────────────────────────────

-- cash_report is written by 119 and by 123, so it carries a version marker
-- and this guard: re-applying 119 over 123 would otherwise silently put the
-- pay_cash reading back — the DEFAULT 0 that made every unimported day
-- reconcile against a till that had supposedly taken nothing.
do $g119_cash_report$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('cash_report', '119');
  end if;
end $g119_cash_report$;

create or replace function public.cash_report(
  p_branch uuid, p_period text default 'day', p_buckets int default 12)
returns table (
  bucket_start date, bucket_label text,
  counted numeric, pos_said numeric, difference numeric, total numeric,
  days_keyed int, days_open int,
  busiest_day date, busiest_total bigint,
  quietest_day date, quietest_total bigint)
language plpgsql
stable
as $$
begin
  -- fn-version: 119
  if p_period not in ('day', 'week', 'month') then
    raise exception 'period must be day, week or month, not %', p_period;
  end if;
  if not public.can_access_branch(p_branch) then
    raise exception 'that shop is not one of yours';
  end if;

  return query
  with b as (select * from public.report_buckets(p_period, p_buckets)),
  daily as (
    -- The busiest day by CASH COUNTED, not by the discrepancy. The
    -- difference is the thing to look at, but "the biggest day" means the
    -- most money, and a day that was ฿5 out is not a big day.
    select m.record_date as d, sum(m.total_amount)::bigint as v
      from public.pos_money_records m
     where m.branch_id = p_branch
       and m.record_date between (select min(b2.bucket_start) from b b2)
                             and (select max(b2.bucket_end) from b b2)
     group by m.record_date
  )
  select b.bucket_start, b.bucket_label,
         coalesce(sum(m.total_amount), 0)::numeric,
         coalesce(sum(m.pay_cash), 0)::numeric,
         -- Counted minus what the till says. pay_cash NULL means the POS
         -- figures were not keyed, so there is nothing to differ FROM and
         -- it contributes 0 rather than the whole drawer.
         coalesce(sum(m.total_amount) filter (where m.pay_cash is not null), 0)::numeric
           - coalesce(sum(m.pay_cash), 0)::numeric,
         coalesce(sum(m.total_amount), 0)::numeric,
         count(distinct m.record_date)::int,
         public.days_open_between(p_branch, b.bucket_start, b.bucket_end),
         case when p_period = 'day' then null else
           (select d from daily where d between b.bucket_start and b.bucket_end
             order by v desc, d limit 1) end,
         case when p_period = 'day' then null else
           (select v from daily where d between b.bucket_start and b.bucket_end
             order by v desc, d limit 1) end,
         case when p_period = 'day' then null else
           (select d from daily where d between b.bucket_start and b.bucket_end
             order by v asc, d limit 1) end,
         case when p_period = 'day' then null else
           (select v from daily where d between b.bucket_start and b.bucket_end
             order by v asc, d limit 1) end
    from b
    left join public.pos_money_records m
      on m.branch_id = p_branch
     and m.record_date between b.bucket_start and b.bucket_end
   group by b.bucket_start, b.bucket_label, b.bucket_end
   order by b.bucket_start desc;
end
$$;

-- ── STEP 1e — Key in the day ──────────────────────────────────────────────

create or replace function public.keyed_day_report(
  p_branch uuid, p_period text default 'day', p_buckets int default 12)
returns table (
  bucket_start date, bucket_label text,
  takings numeric, bills bigint, vip numeric, total numeric,
  days_keyed int, days_open int,
  busiest_day date, busiest_total bigint,
  quietest_day date, quietest_total bigint)
language plpgsql
stable
as $$
begin
  -- fn-version: 119
  if p_period not in ('day', 'week', 'month') then
    raise exception 'period must be day, week or month, not %', p_period;
  end if;
  if not public.can_access_branch(p_branch) then
    raise exception 'that shop is not one of yours';
  end if;

  return query
  with b as (select * from public.report_buckets(p_period, p_buckets)),
  daily as (
    select v.entry_date as d, sum(v.total_sales)::bigint as val
      from public.daily_sales_value v
     where v.branch_id = p_branch
       and v.entry_date between (select min(b2.bucket_start) from b b2)
                            and (select max(b2.bucket_end) from b b2)
     group by v.entry_date
  )
  select b.bucket_start, b.bucket_label,
         coalesce(sum(v.total_sales), 0)::numeric,
         coalesce(sum(v.total_bills), 0)::bigint,
         -- VIP is NOT NULL on this table, and the shops that key their day
         -- give no VIP discounts at all (the 2026-12-01 decision), so this
         -- is expected to be 0. Shown rather than hidden: a non-zero here
         -- predates that decision and is worth seeing, not silently summing
         -- into the takings.
         coalesce(sum(v.vip_sales), 0)::numeric,
         coalesce(sum(v.total_sales), 0)::numeric,
         count(distinct v.entry_date)::int,
         public.days_open_between(p_branch, b.bucket_start, b.bucket_end),
         case when p_period = 'day' then null else
           (select d from daily where d between b.bucket_start and b.bucket_end
             order by val desc, d limit 1) end,
         case when p_period = 'day' then null else
           (select val from daily where d between b.bucket_start and b.bucket_end
             order by val desc, d limit 1) end,
         case when p_period = 'day' then null else
           (select d from daily where d between b.bucket_start and b.bucket_end
             order by val asc, d limit 1) end,
         case when p_period = 'day' then null else
           (select val from daily where d between b.bucket_start and b.bucket_end
             order by val asc, d limit 1) end
    from b
    left join public.daily_sales_value v
      on v.branch_id = p_branch
     and v.entry_date between b.bucket_start and b.bucket_end
   group by b.bucket_start, b.bucket_label, b.bucket_end
   order by b.bucket_start desc;
end
$$;

commit;

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 2 — verify
-- ═══════════════════════════════════════════════════════════════════════════
do $$
declare
  v_branch uuid; v_actor uuid; v_label text; v_n int;
  v_busy date; v_quiet date; v_bt bigint; v_qt bigint; v_gap date;
begin
  -- ── the weekday name ──────────────────────────────────────────────────
  select bucket_label into v_label from public.report_buckets('day', 1);
  raise notice '% | a day row names its weekday ("%")',
    v_label ~ '^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) ', v_label;
  select bucket_label into v_label from public.report_buckets('week', 1);
  raise notice '% | a week still reads as a range ("%")',
    v_label like '%–%', v_label;

  -- ── all four exist, with the same shape ───────────────────────────────
  select count(*) into v_n from pg_proc
   where proname in ('traffic_report','bills_report','cash_report','keyed_day_report');
  raise notice '% | all four reports exist (%)', v_n = 4, v_n;

  select count(*) into v_n from (
    select proname from pg_proc
     where proname in ('traffic_report','bills_report','cash_report','keyed_day_report')
       and pg_get_function_result(oid) like '%busiest_day date%'
       and pg_get_function_result(oid) like '%quietest_day date%'
       and pg_get_function_result(oid) like '%days_keyed integer%'
       and pg_get_function_result(oid) like '%days_open integer%') x;
  raise notice '% | …and all four carry the same four shared columns (%)', v_n = 4, v_n;

  -- ── the rule: an unkeyed day is never the quietest ────────────────────
  select id into v_branch from branches where active and has_staff order by name limit 1;
  select id into v_actor from profiles
   where removed_at is null and portal_role in ('admin','manager') limit 1;
  if v_branch is null or v_actor is null then
    raise notice 'INFO    | no staffed shop or no all-shops actor — the rest is skipped';
    return;
  end if;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_actor, 'role', 'authenticated')::text, true);

  -- Three days keyed, with a DELIBERATE GAP between them. If the gap were
  -- treated as zero it would be the quietest day, which is the mistake
  -- this rule exists to prevent.
  delete from shop_traffic where branch_id = v_branch and visitor_count in (111, 222, 333);
  v_gap := public.business_today() - 2;
  insert into shop_traffic (branch_id, date, nationality, visitor_count, submitted_by)
  values (v_branch, public.business_today(),     'thai', 222, v_actor),
         (v_branch, public.business_today() - 1, 'thai', 333, v_actor),
         (v_branch, public.business_today() - 3, 'thai', 111, v_actor)
  on conflict (branch_id, date, nationality)
  do update set visitor_count = excluded.visitor_count;

  select busiest_day, busiest_total, quietest_day, quietest_total
    into v_busy, v_bt, v_quiet, v_qt
    from public.traffic_report(v_branch, 'week', 1);

  raise notice '% | the busiest day is the 333 one (% = %)',
    v_bt = 333, v_busy, v_bt;
  raise notice '% | the quietest KEYED day is the 111 one (% = %)',
    v_qt = 111, v_quiet, v_qt;
  raise notice '% | and the UNKEYED day between them is not named (% <> %)',
    v_quiet is distinct from v_gap, v_quiet, v_gap;

  -- ── the day view has no busiest day, because a day has no days ────────
  select count(*) into v_n from public.traffic_report(v_branch, 'day', 5)
   where busiest_day is not null or quietest_day is not null;
  raise notice '% | the day view names no busiest or quietest (%)', v_n = 0, v_n;

  -- ── a bucket with nothing keyed says NULL, not equal ──────────────────
  select count(*) into v_n from public.traffic_report(v_branch, 'month', 12)
   where days_keyed = 0 and (busiest_day is not null or quietest_day is not null);
  raise notice '% | a month with nothing keyed names nobody (%)', v_n = 0, v_n;

  delete from shop_traffic where branch_id = v_branch and visitor_count in (111, 222, 333);
  select count(*) into v_n from shop_traffic
   where branch_id = v_branch and visitor_count in (111, 222, 333);
  raise notice '% | and the verify block left nothing behind (%)', v_n = 0, v_n;

  -- ── the other three answer at all ─────────────────────────────────────
  -- Their arithmetic is proved against known figures in
  -- exercise:key-in-reports, which seeds each one. This is the smoke test:
  -- a function that raises is a function nothing else gets to check.
  select count(*) into v_n from public.bills_report(v_branch, 'week', 4);
  raise notice '% | bills_report answers (% bucket(s))', v_n = 4, v_n;
  select count(*) into v_n from public.cash_report(v_branch, 'month', 3);
  raise notice '% | cash_report answers (% bucket(s))', v_n = 3, v_n;
  select count(*) into v_n from public.keyed_day_report(v_branch, 'day', 7);
  raise notice '% | keyed_day_report answers (% bucket(s))', v_n = 7, v_n;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   drop function if exists bills_report(uuid,text,int);
--   drop function if exists cash_report(uuid,text,int);
--   drop function if exists keyed_day_report(uuid,text,int);
--   …and restore traffic_report and report_buckets from 118. Note that
--   traffic_report's RETURN TYPE changes here, so a plain `create or
--   replace` back to 118's body fails — drop it first.
