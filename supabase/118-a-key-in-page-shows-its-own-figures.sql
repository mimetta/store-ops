-- ═══════════════════════════════════════════════════════════════════════════
-- 118 — a key-in page shows its own figures. Traffic is the model.
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 111   (shop_open_periods — a shop is only asked about days it
--                  was open)
--
-- ── WHY THE REPORT IS ON THE SAME PAGE ────────────────────────────────────
--
-- A KA keys traffic every evening and has never once seen what it adds up
-- to. The figure goes in, the screen says "saved", and the only place it
-- reappears is a dashboard scoped to people who do not work the door. That
-- is a long way to ask somebody to carry a number on faith.
--
-- So: key the day, and see the day, the week and the month underneath it.
--
-- ── THE SHAPE THE OTHER THREE WILL COPY ───────────────────────────────────
--
-- Traffic first, as the model. Bill by country, Cash and Key in the day
-- follow with their own figures and the SAME signature:
--
--     <thing>_report(p_branch uuid, p_period text, p_buckets int)
--       returns table (bucket_start date, bucket_label text,
--                      …its own columns…, days_keyed int, days_open int)
--
-- Four small typed functions rather than one generic one returning jsonb:
-- the four key-ins measure different things — visitors, bills, cash against
-- a till, money and new products — and a single shape would either lose the
-- types or invent a lowest common denominator that suits none of them.
--
-- ── days_keyed AND days_open ARE THE POINT, NOT DECORATION ────────────────
--
-- A month total of 4,000 visitors means one thing over 30 keyed days and
-- something else entirely over 11. Without the denominator the big number
-- is unreadable, and worse, a half-keyed month looks like a bad month
-- rather than an unfinished one.
--
-- `days_open` comes from shop_open_periods, so a shop that opened on the
-- 12th is not reported as having missed the first eleven days. That is the
-- same rule my_todos uses for the backlog.
--
-- An empty bucket is RETURNED, with days_keyed = 0, rather than omitted.
-- A missing row reads as "no such week"; a zero reads as "nobody came".
-- Neither is true, and the screen needs to be able to say "not keyed".

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
begin
  if to_regclass('public.shop_open_periods') is null then
    raise exception '111 has not been applied here: shop_open_periods is missing.';
  end if;
  if to_regclass('public.shop_traffic') is null then
    raise exception 'shop_traffic is missing.';
  end if;
end $$;

-- ── STEP 1a — the buckets, once ───────────────────────────────────────────
--
-- Shared by all four reports, so "what is a week" is settled in one place
-- rather than four. Weeks start MONDAY (date_trunc's own definition, and
-- the one a roster already uses); months start on the 1st; a day is itself.

-- 066: report_buckets is written by this file and by 119, which changes
-- the day LABEL to carry a weekday name. Re-applying 118 on top of 119
-- would quietly take the weekday back out — no error, nothing missing, and
-- a column of bare dates where there were weekdays an hour ago.
do $g118_buckets$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('report_buckets', '118');
  end if;
end $g118_buckets$;

create or replace function public.report_buckets(
  p_period text, p_buckets int, p_today date default null)
returns table (bucket_start date, bucket_end date, bucket_label text)
language sql
stable
as $$
  -- fn-version: 118
  with bounds as (
    select coalesce(p_today, public.business_today()) as today,
           -- Capped at 60. A screen asking for 500 months is a bug, and an
           -- unbounded generate_series is how a report becomes a timeout.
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
           when 'day'   then to_char(s, 'FMDD Mon')
           when 'week'  then to_char(s, 'FMDD Mon') || '–' || to_char(s + 6, 'FMDD Mon')
           when 'month' then to_char(s, 'FMMon YYYY')
         end
    from starts
   where s is not null
   order by s desc
$$;

comment on function public.report_buckets is
  'Day / week / month buckets, newest first, capped at 60. One definition of '
  '"a week" for every key-in report. Weeks start Monday.';

-- ── STEP 1b — how many days the shop was OPEN in a bucket ─────────────────

create or replace function public.days_open_between(
  p_branch uuid, p_from date, p_to date)
returns int
language sql
stable
as $$
  select count(*)::int
    from generate_series(p_from, p_to, interval '1 day') d
   where exists (
     select 1 from public.shop_open_periods sop
      where sop.branch_id = p_branch
        and d::date >= sop.opened_on
        and (sop.closed_on is null or d::date <= sop.closed_on))
     -- Never counts the future: a month in progress is open up to today,
     -- not to the 31st. Without this, December reads as 4 keyed of 31 on
     -- the 4th, which looks like a disaster and is a calendar.
     and d::date <= public.business_today()
$$;

comment on function public.days_open_between is
  'Days this shop was trading in a range, never counting past today. The '
  'denominator for "11 of 30 days keyed".';

-- ── STEP 1c — Traffic, the model ──────────────────────────────────────────

create or replace function public.traffic_report(
  p_branch uuid, p_period text default 'day', p_buckets int default 12)
returns table (
  bucket_start date,
  bucket_label text,
  thai bigint,
  -- NOT `foreign`: that is a reserved word and the column would need
  -- quoting at every call site for ever. `both` cost this project a
  -- migration once already for the same reason.
  foreign_visitors bigint,
  total bigint,
  days_keyed int,
  days_open int)
language plpgsql
stable
as $$
begin
  if p_period not in ('day', 'week', 'month') then
    raise exception 'period must be day, week or month, not %', p_period;
  end if;
  -- A refusal, not a silent zero. SECURITY INVOKER means RLS would simply
  -- return no rows for a shop this person cannot see, and an empty report
  -- is indistinguishable from a quiet one.
  if not public.can_access_branch(p_branch) then
    raise exception 'that shop is not one of yours';
  end if;

  return query
  select b.bucket_start,
         b.bucket_label,
         coalesce(sum(t.visitor_count) filter (where t.nationality = 'thai'), 0)::bigint,
         coalesce(sum(t.visitor_count) filter (where t.nationality = 'foreign'), 0)::bigint,
         coalesce(sum(t.visitor_count) filter
           (where t.nationality in ('thai','foreign')), 0)::bigint,
         count(distinct t.date) filter
           (where t.nationality in ('thai','foreign'))::int,
         public.days_open_between(p_branch, b.bucket_start, b.bucket_end)
    from public.report_buckets(p_period, p_buckets) b
    -- LEFT join, so a bucket nobody keyed comes back with days_keyed = 0
    -- rather than vanishing. A missing row reads as "no such week".
    left join public.shop_traffic t
      on t.branch_id = p_branch
     and t.date between b.bucket_start and b.bucket_end
   group by b.bucket_start, b.bucket_label, b.bucket_end
   order by b.bucket_start desc;
end
$$;

comment on function public.traffic_report is
  'Visitors by day, week or month for one shop, newest first. days_keyed '
  'and days_open are the denominator — a total without them is unreadable.';

commit;

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 2 — verify
-- ═══════════════════════════════════════════════════════════════════════════
do $$
declare
  v_branch uuid; v_actor uuid; v_n int; v_first date; v_label text;
  v_keyed int; v_open int; v_total bigint; v_before bigint;
begin
  -- ── buckets ───────────────────────────────────────────────────────────
  select count(*) into v_n from public.report_buckets('day', 7);
  raise notice '% | seven days is seven buckets (%)', v_n = 7, v_n;
  select count(*) into v_n from public.report_buckets('month', 12);
  raise notice '% | twelve months is twelve buckets (%)', v_n = 12, v_n;

  -- The cap is a real cap, not a suggestion.
  select count(*) into v_n from public.report_buckets('day', 5000);
  raise notice '% | 5000 is capped to 60 (%)', v_n = 60, v_n;
  select count(*) into v_n from public.report_buckets('day', 0);
  raise notice '% | 0 is floored to 1 (%)', v_n = 1, v_n;

  -- Weeks start Monday. Asserted rather than assumed, because a week that
  -- starts on Sunday would move every figure by a day and look plausible.
  select bucket_start into v_first from public.report_buckets('week', 1);
  raise notice '% | a week starts on a Monday (% is a %)',
    extract(isodow from v_first) = 1, v_first, to_char(v_first, 'FMDay');

  select bucket_label into v_label from public.report_buckets('month', 1);
  raise notice 'INFO    | this month reads as "%"', v_label;

  -- ── a real shop, AND somebody who can see it ──────────────────────────
  --
  -- The first draft of this block called traffic_report straight off the
  -- pooler connection and died on `that shop is not one of yours` — which
  -- was the guard working correctly and my note about it being wrong.
  --
  -- `can_access_branch` reads `current_profile_id()`, i.e. auth.uid(), and
  -- on a direct connection that is NULL. BYPASSRLS does not help: it skips
  -- POLICIES, and this is a function reading a claim. So the block has to
  -- impersonate, the same way 043 and 044 do.
  select id into v_branch from branches
   where active and has_staff order by name limit 1;
  if v_branch is null then
    raise notice 'INFO    | no staffed shop here — the rest is skipped';
    return;
  end if;

  select p.id into v_actor from profiles p
   where p.removed_at is null
     and p.portal_role in ('admin','manager')   -- sees every shop
   limit 1;
  if v_actor is null then
    raise notice 'INFO    | nobody here sees every shop — the rest is skipped';
    return;
  end if;
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_actor, 'role', 'authenticated')::text, true);
  raise notice '% | impersonating somebody who can see the shop',
    public.can_access_branch(v_branch);

  select count(*) into v_n from public.traffic_report(v_branch, 'day', 7);
  raise notice '% | seven days of traffic come back, keyed or not (%)', v_n = 7, v_n;

  -- The empty-bucket rule: a day nobody keyed is still a row, and it says
  -- so with days_keyed = 0 rather than by being absent.
  select count(*) into v_n from public.traffic_report(v_branch, 'day', 7)
   where days_keyed = 0;
  raise notice 'INFO    | % of the last 7 days are unkeyed and still returned', v_n;

  -- ── the arithmetic, against KNOWN figures ─────────────────────────────
  --
  -- The first version of this compared the report's total with the base
  -- table's and got `0 vs 0` — two nothings agreeing, which is the vacuous
  -- comparison this project has caught four times. UAT has no traffic for
  -- these shops, so the test had no subject.
  --
  -- So it SEEDS three days it chose the numbers for, checks the day, the
  -- week and the month each add up, and takes them out again. A report is
  -- arithmetic; the only way to test arithmetic is to know the answer.
  select coalesce(sum(total), 0) into v_before
    from public.traffic_report(v_branch, 'month', 1);

  insert into shop_traffic (branch_id, date, nationality, visitor_count, submitted_by)
  values (v_branch, public.business_today(),     'thai',    10, v_actor),
         (v_branch, public.business_today(),     'foreign',  5, v_actor),
         (v_branch, public.business_today() - 1, 'thai',    20, v_actor),
         (v_branch, public.business_today() - 1, 'foreign',  1, v_actor),
         (v_branch, public.business_today() - 2, 'thai',   100, v_actor);

  select total, thai, foreign_visitors, days_keyed into v_total, v_n, v_keyed, v_open
    from public.traffic_report(v_branch, 'day', 1);
  raise notice '% | today reads 15 — 10 Thai and 5 foreign (% = % + %)',
    v_total = 15 and v_n = 10 and v_keyed = 5, v_total, v_n, v_keyed;

  select sum(total), sum(days_keyed) into v_total, v_keyed
    from public.traffic_report(v_branch, 'day', 3);
  raise notice '% | three days read 136 across 3 keyed days (%, %)',
    v_total = 136 and v_keyed = 3, v_total, v_keyed;

  -- The same five rows, rolled up differently. If day and month disagree
  -- the bucketing is wrong, and that is invisible from either alone.
  select coalesce(sum(total), 0) into v_total
    from public.traffic_report(v_branch, 'month', 2);
  raise notice '% | the month roll-up contains the same 136 (% - % = 136)',
    v_total - v_before = 136, v_total, v_before;

  delete from shop_traffic
   where branch_id = v_branch and submitted_by = v_actor
     and date >= public.business_today() - 2
     and visitor_count in (10, 5, 20, 1, 100);
  select coalesce(sum(total), 0) into v_total
    from public.traffic_report(v_branch, 'month', 1);
  raise notice '% | and the verify block left nothing behind (% back to %)',
    v_total = v_before, v_total, v_before;

  -- ── days_open never counts the future ─────────────────────────────────
  select days_keyed, days_open into v_keyed, v_open
    from public.traffic_report(v_branch, 'month', 1);
  raise notice '% | this month is open % day(s), not the whole month',
    v_open <= extract(day from public.business_today()), v_open;
  raise notice '% | and keyed (%) never exceeds open (%)',
    v_keyed <= v_open, v_keyed, v_open;

  -- ── refusals ──────────────────────────────────────────────────────────
  begin
    perform public.traffic_report(v_branch, 'fortnight', 4);
    raise notice 'f | a bad period should have been refused';
  exception when others then
    raise notice 't | a period that is not day/week/month is refused in words';
  end;

  -- ── and the branch guard refuses a shop that is not theirs ────────────
  -- Now assertable, because the block is impersonating. Reset first, so
  -- auth.uid() is NULL again and NO shop is accessible.
  perform set_config('request.jwt.claims', '', true);
  begin
    perform public.traffic_report(v_branch, 'day', 1);
    raise notice 'f | a shop that is not yours should have been refused';
  exception when others then
    raise notice 't | a shop that is not yours is refused in words';
  end;

  raise notice 'INFO    | ─────────────────────────────────────────────────';
  raise notice 'INFO    | Impersonation makes the guard testable here. Whether';
  raise notice 'INFO    | a KA sees only their OWN shops is still a question';
  raise notice 'INFO    | for exercise:key-in-reports, over HTTP, as a real KA.';
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   drop function if exists traffic_report(uuid, text, int);
--   drop function if exists days_open_between(uuid, date, date);
--   drop function if exists report_buckets(text, int, date);
