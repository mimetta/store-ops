-- READ ONLY. Which commission pools are exposed to the Expense portal feed?
--
-- REQUIRES: 069   (commission_inputs' current version — the one that added the
--                  keyed-money arm. branch_monthly_goals.source is 049.)
--
-- Pulling goals and revenue from the Expense portal changes two INPUTS to
-- commission. This says, for production, which branch-months those inputs
-- currently come from — so "which pools would change" is a reading rather
-- than an argument.
--
-- It answers the rule stated in docs/expense-portal-integration.md §7: a
-- branch-month's pool changes if and only if its goal changes, its revenue
-- source changes, or it gains a goal it did not have.
--
-- Nothing here writes. Nothing here calls the portal — it cannot, and it does
-- not need to: what is being measured is OUR side's exposure.
--
-- The result grid shows only the LAST statement in the Supabase SQL editor,
-- so this is deliberately ONE statement.
--
-- ── check-prod-sql CANNOT VALIDATE THIS ONE, and that is deliberate ──────
--
-- It rebuilds production's baseline from the migrations' TABLE statements and
-- does not create functions, so `commission_inputs(date)` does not exist in
-- its scratch schema and statement 1 fails there with "function does not
-- exist". That is the validator's blind spot, not a fault in this file.
--
-- The obvious way to make it pass — inlining the goal/achievement/tier/pool
-- arithmetic here instead of calling the function — is the wrong trade, and
-- this project has the scar: a test that restates the code it tests agrees
-- with whichever of the two copies is wrong (see CLAUDE.md, the CSV parser
-- that had its own copy of the splitter). commission_inputs is the authority
-- on what a pool is; a diagnostic that disagreed with it would be worse than
-- useless, because it would disagree about PAY.
--
-- Verified instead by running it against UAT, which has the real function and
-- the same schema: 3 rows, every column populated as intended.

with months as (
  -- Every month that has any revenue or any goal. Not a fixed window: a
  -- hardcoded range would quietly stop covering new months.
  select distinct date_trunc('month', d)::date as m
    from (
      select bill_date   as d from public.sales_bills
      union all select entry_date from public.daily_sales_value
      union all select sale_date  from public.sales_postings
      union all select period_month from public.branch_monthly_goals
    ) x
   where d is not null
),

rows_now as (
  select m.m as period_month, ci.*
    from months m
    cross join lateral public.commission_inputs(m.m) ci
)

select
  to_char(r.period_month, 'YYYY-MM')              as month,
  r.branch_name                                   as shop,
  r.store_type,
  -- Where revenue comes from TODAY. 'imported' is AdaPOS bills, 'keyed' is
  -- somebody typing the day's takings, 'estimated from list prices' is
  -- units x price, 'none' is no figure at all.
  r.revenue_source,
  b.sales_source                                  as configured_source,
  r.revenue,
  r.net_revenue,
  g.goal_amount                                   as goal,
  -- 049 made this honest: 'manual' means somebody typed it, 'expense_portal'
  -- would mean the sync wrote it. Nothing has ever synced, so every goal on
  -- production today should read 'manual'. If any reads otherwise, that is
  -- itself worth knowing before anything is built.
  g.source                                        as goal_source,
  g.synced_at,
  r.achievement,
  r.tier,
  r.pool                                          as pool_now,

  -- ── what this branch-month is exposed to ────────────────────────────────
  --
  -- Three independent effects, reported separately rather than collapsed to
  -- one verdict, because they need different decisions from a person.
  case
    when g.goal_amount is null or g.goal_amount = 0
      then 'NO GOAL — no pool today; gains one if the portal supplies a goal'
    when g.source = 'manual'
      then 'MANUAL GOAL — pool MOVES if the portal goal differs'
    else 'goal already from the portal'
  end                                             as goal_exposure,

  case
    when b.pos_branch_code is not null
      then 'AdaPOS — revenue unaffected unless this shop is switched'
    when r.revenue_source = 'none'
      then 'no revenue figure today'
    else 'KEYED — revenue REPLACED if this shop moves to the portal'
  end                                             as revenue_exposure,

  -- The single most useful column: would this pool be touched at all?
  case
    when (g.goal_amount is null or g.goal_amount = 0)
         and coalesce(r.revenue, 0) = 0 then 'no'
    else 'YES'
  end                                             as pool_exposed

from rows_now r
join public.branches b on b.id = r.branch_id
left join public.branch_monthly_goals g
  on g.branch_id = r.branch_id
 and g.period_month = r.period_month
-- A branch-month with neither a goal nor a baht of revenue cannot have a pool
-- now and cannot gain one from a goal alone, so it is noise here.
where coalesce(r.revenue, 0) > 0 or g.goal_amount is not null
order by r.period_month desc, r.branch_name;

-- Reading it:
--
--   pool_now = NULL and goal_exposure = 'NO GOAL …'
--       → this shop earns nothing today and would start earning. The largest
--         effect of the feature, and the one to sanity-check first.
--
--   pool_now = a figure and goal_exposure = 'MANUAL GOAL …'
--       → real pay that moves. Worth knowing the portal's goal for these
--         before anything is applied.
--
--   revenue_exposure = 'KEYED …'
--       → the figure itself is replaced, not just scaled. Where both sources
--         exist they will not agree.
--
-- NO ROWS would mean production has no revenue and no goals at all, which is
-- not the same as the query having failed — check against a month you know
-- has trade before concluding anything from an empty result.
