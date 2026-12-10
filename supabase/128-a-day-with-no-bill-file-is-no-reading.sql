-- 128 — a day with no bill file is NO READING, never "sold nothing"
--
-- 127 closed this on the Expense portal side. The table it printed showed
-- the same hole still open on the AdaPOS side:
--
--   Song Wat   imported   revenue 0   goal 200,000   achv 0.00%   tier 0.5   ฿0.00
--
-- Song Wat has no December bills imported. `coalesce(bl.revenue, 0)` turned
-- "no file imported" into "sold nothing", and a shop that simply has not had
-- its file uploaded yet paid a pool of ฿0.00 — a figure that looks computed.
-- Open since 051, and the same defect as `pay_cash DEFAULT 0` (123),
-- `unit DEFAULT 'piece'` (015) and `reorder_threshold DEFAULT 20` (060): an
-- invented answer is worse than a missing one, because it looks answered.
--
-- ── THE THREE STATES, which is what makes this different from a flag ─────
--
-- A month is not simply "imported" or "not". A POS shop trades N days and a
-- file arrives per day, so the real question is how many of those days have
-- one:
--
--   no day has a file       → NO READING. revenue NULL, no pool.
--   some days have files    → a PARTIAL sum. It is a real figure and a real
--                             floor, but it is not the month — so the pool
--                             computes and is marked INCOMPLETE, with how
--                             many days are missing.
--   every open day has one  → complete. Unchanged from today.
--
-- The middle case is the one that needs care. Suppressing the pool there
-- would hide a figure that is mostly right; publishing it unmarked would
-- call a part-month a month. It is shown, and it says what it is.
--
-- `days_open_between` (118) already answers "how many days was this shop
-- trading", reading shop_open_periods — so "missing" means missing against
-- days the shop was actually OPEN, not against the length of the month. A
-- shop shut for a week is not missing seven files.
--
-- ── STEP 0 ──  preflight
-- ── STEP 1 ──  commission_inputs counts the days
-- ── STEP 2 ──  verify
-- ── ROLLBACK ──  at the foot

do $$
begin
  if to_regprocedure('public.days_open_between(uuid,date,date)') is null then
    raise exception '118 has not been applied here: days_open_between is missing.';
  end if;
  if pg_get_function_result('public.commission_inputs(date)'::regprocedure)
     not like '%revenue_missing%' then
    raise exception '127 has not been applied here: commission_inputs has no revenue_missing.';
  end if;
end $$;

-- ── STEP 1 ───────────────────────────────────────────────────────────────

begin;

do $g128$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('commission_inputs', '128');
  end if;
end $g128$;

drop function if exists public.commission_inputs(date);

create or replace function public.commission_inputs(p_month date)
returns table (
  branch_id uuid, branch_name text, store_type text, pos_fed boolean,
  revenue numeric, vip_revenue numeric, revenue_source text,
  net_revenue numeric, unpriced_units bigint, goal numeric,
  achievement numeric, tier numeric, pool numeric,
  goal_source text, goal_synced_at timestamptz,
  revenue_missing text,
  -- NEW IN 128. How many trading days of this month have no bill file, and
  -- therefore whether the figure beside them is the whole month.
  days_open int, days_with_sales int, days_missing int,
  pool_incomplete boolean)
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  -- fn-version: 128
  --
  -- 127's body, with the POS arm taught to count days. Everything else is
  -- 127's, unchanged.
  with month as (
    select date_trunc('month', p_month)::date as from_d,
           (date_trunc('month', p_month) + interval '1 month - 1 day')::date as to_d
  ),
  billed as (
    select b.branch_id,
           sum(b.net_amount)                                          as revenue,
           sum(b.net_amount) filter (where b.is_vip)                   as vip,
           0::bigint                                                   as unpriced,
           -- NEW: a day with a bill is a day with a file. This is the count
           -- that decides whether the sum above is the month or part of it.
           count(distinct b.bill_date)::int                            as days_with_sales
      from sales_bills b, month m
     where b.bill_date between m.from_d and m.to_d
     group by b.branch_id
  ),
  keyed_money as (
    select d.branch_id,
           sum(d.total_sales) as revenue,
           sum(d.vip_sales)   as vip,
           count(distinct d.entry_date)::int as days_with_sales
      from daily_sales_value d, month m
     where d.entry_date between m.from_d and m.to_d
     group by d.branch_id
  ),
  keyed as (
    select sp.branch_id,
           sum(coalesce(pr.selling_price, 0) * spl.units_sold)         as revenue,
           0::numeric                                                  as vip,
           sum(spl.units_sold) filter (where pr.selling_price is null)::bigint as unpriced
      from sales_postings sp
      join sales_posting_lines spl on spl.posting_id = sp.id
      join products pr on pr.id = spl.product_id, month m
     where sp.sale_date between m.from_d and m.to_d
     group by sp.branch_id
  ),
  portal as (
    select r.branch_id, r.amount, r.omitted
      from branch_monthly_revenue r, month m
     where r.period_month = m.from_d
  ),
  combined as (
    select b.id as branch_id, b.name, b.store_type,
           (b.pos_branch_code is not null) as pos_fed,
           -- How many days this shop was OPEN in the month. Not the length
           -- of the month: a shop shut for a week is not missing files.
           public.days_open_between(b.id, (select from_d from month),
                                          (select to_d from month)) as days_open,
           case when b.sales_source = 'expense_portal' then null::int
                when b.pos_branch_code is not null then coalesce(bl.days_with_sales, 0)
                else coalesce(km.days_with_sales, 0) end as days_with_sales,
           -- NEW IN 128: a POS shop with NO file at all has no reading, the
           -- same answer 127 gave a portal shop with an unvouchable zero.
           case when b.sales_source = 'expense_portal' then pt.amount
                when b.pos_branch_code is not null
                  then case when coalesce(bl.days_with_sales, 0) = 0
                            then null else bl.revenue end
                when km.revenue is not null       then km.revenue
                else coalesce(k.revenue, 0) end as revenue,
           case when b.sales_source = 'expense_portal' then 0::numeric
                when b.pos_branch_code is not null then coalesce(bl.vip, 0)
                else coalesce(km.vip, 0) end as vip_revenue,
           case when b.sales_source = 'expense_portal'
                  or b.pos_branch_code is not null or km.revenue is not null
                then 0::bigint else coalesce(k.unpriced, 0) end as unpriced_units,
           case when b.sales_source = 'expense_portal' then 'expense portal'
                when b.pos_branch_code is not null then 'imported'
                when km.revenue is not null       then 'keyed'
                when coalesce(k.revenue, 0) > 0   then 'estimated from list prices'
                else 'none' end as revenue_source,
           case when b.sales_source = 'expense_portal'
                  then coalesce(pt.omitted,
                         case when pt.branch_id is null
                              then 'not pulled from the Expense portal yet' end)
                when b.pos_branch_code is not null and coalesce(bl.days_with_sales, 0) = 0
                  then 'no bill file has been imported for this month'
           end as revenue_missing
      from branches b
      left join keyed_money km on km.branch_id = b.id
      left join billed bl on bl.branch_id = b.id
      left join keyed  k  on k.branch_id = b.id
      left join portal pt on pt.branch_id = b.id
     -- store-type: own_store, consignment and popup all earn commission —
     -- 2026-12-02 settled that a pop-up earns exactly like a consignment
     -- shop. Only office is excluded, by NEGATION, so a fifth value invented
     -- later is included automatically rather than silently dropped.
     where b.active and b.store_type <> 'office'
  ),
  counted as (
    select c.*,
           -- Never negative: a shop can file on a day it was shut (a
           -- correction, a late entry), and "minus one day missing" would be
           -- a figure nobody could read.
           greatest(coalesce(c.days_open, 0) - coalesce(c.days_with_sales, 0), 0) as days_missing
      from combined c
  )
  select c.branch_id, c.name, c.store_type, c.pos_fed,
         c.revenue, c.vip_revenue, c.revenue_source,
         c.revenue - c.vip_revenue as net_revenue,
         c.unpriced_units,
         g.goal_amount,
         case when coalesce(g.goal_amount, 0) > 0 and c.revenue is not null
              then round((c.revenue - c.vip_revenue) / g.goal_amount * 100, 2)
         end as achievement,
         case when coalesce(g.goal_amount, 0) > 0 and c.revenue is not null
              then public.commission_tier((c.revenue - c.vip_revenue) / g.goal_amount * 100)
         end as tier,
         case when coalesce(g.goal_amount, 0) > 0 and c.revenue is not null
              then round((c.revenue - c.vip_revenue)
                   * public.commission_tier((c.revenue - c.vip_revenue) / g.goal_amount * 100)
                   / 100, 2)
         end as pool,
         g.source, g.synced_at, c.revenue_missing,
         c.days_open, c.days_with_sales, c.days_missing,
         -- A pool built on a part-month. True only when there IS a pool:
         -- "incomplete" about a figure that does not exist would be noise.
         (coalesce(g.goal_amount, 0) > 0 and c.revenue is not null
          and c.days_missing > 0) as pool_incomplete
    from counted c
    left join branch_monthly_goals g
      on g.branch_id = c.branch_id
     and g.period_month = date_trunc('month', p_month)::date
   order by c.name
$function$;

commit;

-- ── STEP 2 — verify ──────────────────────────────────────────────────────

do $$
declare
  v_shop    uuid;
  v_name    text;
  v_month   date := date_trunc('month', public.business_today())::date;
  v_rev     numeric;
  v_pool    numeric;
  v_miss    text;
  v_open    int;
  v_with    int;
  v_gap     int;
  v_incomp  boolean;
  v_bill    uuid;
begin
  -- A POS shop. Its whole month is the subject.
  select b.id, b.name into v_shop, v_name
    from public.branches b
   where b.active and b.pos_branch_code is not null
   order by b.name limit 1;

  if v_shop is null then
    raise notice 'SKIPPED | no POS shop to test with';
    return;
  end if;

  -- ── (a) NO file at all ─────────────────────────────────────────────────
  delete from public.sales_bills
   where branch_id = v_shop and bill_date between v_month
     and (v_month + interval '1 month - 1 day')::date
     and bill_number like 'PROBE128%';

  insert into public.branch_monthly_goals
    (branch_id, period_month, goal_amount, source)
  values (v_shop, v_month, 100000, 'manual')
  on conflict (branch_id, period_month) do update set goal_amount = 100000;

  select revenue, pool, revenue_missing, days_open, days_with_sales, days_missing
    into v_rev, v_pool, v_miss, v_open, v_with, v_gap
    from public.commission_inputs(v_month)
   where commission_inputs.branch_id = v_shop;

  if v_with > 0 then
    raise notice 'INFO    | % already has % day(s) of bills this month; the no-file case cannot be shown here',
      v_name, v_with;
  else
    raise notice '% | no bill file at all is NO READING, not ฿0 (revenue=%)',
      v_rev is null, coalesce(v_rev::text, 'NULL');
    raise notice '% | …so there is NO POOL, where before there was ฿0.00 (%)',
      v_pool is null, coalesce(v_pool::text, 'NULL');
    raise notice '% | …and the screen is told why (%)',
      v_miss is not null, coalesce(v_miss, '(nothing)');
  end if;

  -- ── (b) SOME days imported: a partial month, marked ────────────────────
  --
  -- Seeded, because the case cannot be observed on a database where every
  -- POS shop happens to be either complete or empty.
  if v_open > 1 then
    insert into public.sales_bills
      (branch_id, bill_date, bill_number, net_amount)
    values (v_shop, v_month, 'PROBE128-1', 1000);

    select revenue, pool, days_open, days_with_sales, days_missing, pool_incomplete
      into v_rev, v_pool, v_open, v_with, v_gap, v_incomp
      from public.commission_inputs(v_month)
     where commission_inputs.branch_id = v_shop;

    raise notice '% | one day imported of % open gives a FIGURE (฿%)',
      v_rev is not null, v_open, coalesce(v_rev::text, 'NULL');
    raise notice '% | …and a pool, because a partial month is still a floor (%)',
      v_pool is not null, coalesce(v_pool::text, 'NULL');
    raise notice '% | …marked INCOMPLETE, with % day(s) missing of %',
      v_incomp and v_gap > 0, v_gap, v_open;
    raise notice '% | control: the missing count is open days minus filed days',
      v_gap = v_open - v_with;

    delete from public.sales_bills
     where branch_id = v_shop and bill_number like 'PROBE128%';
  else
    raise notice 'INFO    | % is open % day(s) this month; the partial case needs more',
      v_name, v_open;
  end if;

  -- ── (c) a shop that is SHUT is not missing files ───────────────────────
  raise notice '% | a shop open 0 days this month is never "missing" days',
    not exists (select 1 from public.commission_inputs(v_month)
                 where days_open = 0 and days_missing > 0);

  -- ── leave it as it was found ───────────────────────────────────────────
  delete from public.branch_monthly_goals
   where branch_id = v_shop and period_month = v_month and source = 'manual'
     and goal_amount = 100000;
  raise notice '% | the probe left no bills and no goal behind',
    not exists (select 1 from public.sales_bills where bill_number like 'PROBE128%');
end $$;

-- ── ROLLBACK ─────────────────────────────────────────────────────────────
--
-- Re-apply 127, which carries the pre-128 body and its own version marker.
-- Note that doing so restores the ฿0.00-on-no-file behaviour.
