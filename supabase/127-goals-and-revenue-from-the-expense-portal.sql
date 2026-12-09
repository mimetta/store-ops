-- 127 — the Expense portal supplies every shop's goal, and some shops' revenue
--
-- Design approved in docs/expense-portal-integration.md, with four answers:
--
--   1. Matching is ONE EXPLICIT COLUMN on the shop, set by an admin on the
--      Shop page. Never by name. A shop with no link pulls nothing and says
--      so.
--   2. EVERY shop's monthly goal comes from the portal — Song Wat and Talat
--      Noi included. Their SALES stay with AdaPOS.
--   3. Portal REVENUE only where the Shop page says sales source is Expense
--      portal. That setting decides it, not the shop group or store_type.
--   4. A zero the portal cannot vouch for is "no figure yet": no pool,
--      clearly shown, never ฿0.
--
-- ── WHAT ANSWER 4 MEANS PRECISELY, BECAUSE IT DECIDES PAY ────────────────
--
-- The contract (mimetta/expense-portal › docs/external-api.md):
--
--   "actual: null means 'not yet known' and is never 0."
--   "But a 0 is not proof of a zero month. The source spreadsheet writes
--    0.00 into every cell it has no figure for … so a partner that posts its
--    numbers late is indistinguishable, in the data, from one that sold
--    nothing."
--
-- The portal investigated this and deliberately did not guess, because
-- genuine zeros exist. So "cannot vouch for" has an exact reading here, and
-- `actual_source` is what distinguishes the two cases:
--
--   actual IS NULL                      → no figure. Not known.
--   actual = 0 AND source = 'sheet'     → NO FIGURE. The sheet writes 0.00
--                                         where it has nothing; this cell
--                                         cannot tell the two apart.
--   actual = 0 AND source = 'manual'    → A REAL ZERO. A CEO or admin typed
--                                         it. That is a person vouching.
--   actual > 0                          → a figure.
--
-- Measured before building: with a goal in place, achievement 0% gives tier
-- 0.5 and a pool of ฿0.00 — a figure that looks computed. A partner posting
-- late would have set somebody's pay to zero and nothing would have said so.
--
-- ── STEP 0 ──  preflight
-- ── STEP 1 ──  the link column, the revenue table, the sync log
-- ── STEP 2 ──  commission_inputs reads both
-- ── STEP 3 ──  verify
-- ── ROLLBACK ──  at the foot

do $$
begin
  if to_regclass('public.branch_monthly_goals') is null then
    raise exception 'branch_monthly_goals is missing (008).';
  end if;
  if to_regprocedure('public.commission_inputs(date)') is null then
    raise exception '051/069 have not been applied here: commission_inputs is missing.';
  end if;
  -- 049 made 'manual' the honest default and left 'expense_portal' for this
  -- migration's sync to set. If that default is still 'expense_portal' then
  -- 049 has not run and every hand-typed goal here is already mislabelled.
  if (select column_default from information_schema.columns
       where table_name = 'branch_monthly_goals' and column_name = 'source')
     not like '%manual%' then
    raise exception '049 has not been applied here: goals still default to expense_portal.';
  end if;
end $$;

-- ── STEP 1 ───────────────────────────────────────────────────────────────

begin;

-- ── 1a. the link, and nothing but the link ───────────────────────────────
--
-- One column. Not a mapping table, not a synthetic id: the portal's channel
-- has no id of its own — a channel is identified by its NAME within
-- company + category + sub_category — so the name is what there is to hold.
--
-- Deliberately NOT matched by name automatically. The portal's own
-- branch-name-reconciliation.md measured why: "Loft Eyes" exists under three
-- spellings beside a SEPARATE channel "Loft eyes-Thong Lor" it warns not to
-- fold in; "Gaysorn" and "Gaysorn Amarin" may be two properties; our
-- "Comma And - DCP" is their "DCP". A normalising match merges two Gaysorns,
-- and these figures decide pay.
alter table public.branches
  add column if not exists portal_channel text;

comment on column public.branches.portal_channel is
  'The Expense portal channel this shop IS, exactly as the portal spells it. '
  'Set by an admin on the Shop page. NULL means not linked: the pull writes '
  'nothing for this shop and says so. Never matched by name. 127.';

-- Two shops cannot be the same channel: the second would silently overwrite
-- the first's goal every pull, and nothing downstream would show it.
create unique index if not exists branches_portal_channel_unique
  on public.branches (portal_channel) where portal_channel is not null;

-- A blank string is not a link. Without this, "" would be a channel name the
-- pull looked for and never found, reported for ever as a missing channel.
alter table public.branches drop constraint if exists branches_portal_channel_not_blank;
alter table public.branches add constraint branches_portal_channel_not_blank
  check (portal_channel is null or length(btrim(portal_channel)) > 0);

-- ── 1b. revenue the portal reported, by month ────────────────────────────
--
-- A new table rather than daily_sales_value: the portal publishes ONE FIGURE
-- PER MONTH and nothing finer. Writing a month into a daily table would mean
-- inventing a day for it, and `daily_sales_value` is what a person keyed —
-- two different claims in one place is the defect 069 and 036 both exist to
-- prevent.
create table if not exists public.branch_monthly_revenue (
  id            uuid primary key default gen_random_uuid(),
  branch_id     uuid not null references public.branches(id) on delete restrict,
  period_month  date not null,
  -- NULL is "no figure yet" and is the whole point of answer 4. A zero the
  -- portal cannot vouch for is stored as NULL here, with why in `omitted`.
  amount        numeric(14,2),
  -- Why there is no figure, when there is none. A reader of this row should
  -- never have to re-derive it from the portal's rules.
  omitted       text,
  currency      text not null default 'THB',
  source        text not null default 'expense_portal',
  -- The portal's own words for this cell, kept verbatim so a disagreement
  -- later can be settled without another call: 'sheet' | 'manual' | null.
  actual_source text,
  source_ref    text,
  synced_at     timestamptz not null default now(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint branch_monthly_revenue_unique_period unique (branch_id, period_month),
  constraint branch_monthly_revenue_period_is_first_of_month
    check (period_month = date_trunc('month', period_month)::date),
  constraint branch_monthly_revenue_amount_not_negative
    check (amount is null or amount >= 0),
  constraint branch_monthly_revenue_source_check
    check (source in ('expense_portal')),
  -- The two states are exclusive and both must be explicable. A row with
  -- neither an amount nor a reason is a row nobody can act on.
  constraint branch_monthly_revenue_figure_or_reason
    check ((amount is not null and omitted is null)
        or (amount is null and omitted is not null))
);

comment on table public.branch_monthly_revenue is
  'What the Expense portal reported a shop took, by month. amount NULL with '
  'a reason in `omitted` is "no figure yet" — never rendered as zero. 127.';

alter table public.branch_monthly_revenue enable row level security;

drop policy if exists "read branch_monthly_revenue" on public.branch_monthly_revenue;
create policy "read branch_monthly_revenue" on public.branch_monthly_revenue
  for select to authenticated
  using (public.can_access_branch(branch_id));

-- Written only by the sync, which runs as the owner through a SECURITY
-- DEFINER function. No write policy at all, so PostgREST cannot write it —
-- the same shape 124 gave activity_logs, and for the same reason: a figure
-- that decides pay must not be settable by whoever holds a token.
--
-- rebuild-safe: not applicable — nothing clears this table.

-- ── 1c. what the last pull saw ───────────────────────────────────────────
--
-- The contract asks consumers to surface two things the portal shows in its
-- own banner and we cannot see: "If stale is true, or last_attempt_status is
-- not success, say so in your UI." A screen cannot say it unless something
-- recorded it.
create table if not exists public.portal_sync_runs (
  id                     uuid primary key default gen_random_uuid(),
  ran_at                 timestamptz not null default now(),
  fiscal_year            int,
  -- 'success' | 'refused' | 'unreachable' | 'unexpected'
  outcome                text not null,
  http_status            int,
  message                text,
  channels_seen          int,
  shops_linked           int,
  goals_written          int,
  revenue_written        int,
  revenue_omitted        int,
  -- Straight from the portal's `freshness` block, so the UI can repeat it.
  portal_last_success_at timestamptz,
  portal_stale           boolean,
  portal_last_attempt    text,
  channels_not_in_sheet  int,
  run_by                 uuid references public.profiles(id),
  constraint portal_sync_runs_outcome_check
    check (outcome in ('success','refused','unreachable','unexpected'))
);

alter table public.portal_sync_runs enable row level security;

drop policy if exists "read portal_sync_runs" on public.portal_sync_runs;
create policy "read portal_sync_runs" on public.portal_sync_runs
  for select to authenticated using (public.is_known_person());

comment on table public.portal_sync_runs is
  'One row per attempt to read the Expense portal, successful or not. Carries '
  'the portal freshness block so a screen can repeat the staleness warning '
  'the portal shows in its own banner and we cannot see. 127.';

commit;

-- ── STEP 2 — commission reads both ───────────────────────────────────────

begin;

do $g127$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('commission_inputs', '127');
  end if;
end $g127$;

drop function if exists public.commission_inputs(date);

create or replace function public.commission_inputs(p_month date)
returns table (
  branch_id uuid, branch_name text, store_type text, pos_fed boolean,
  revenue numeric, vip_revenue numeric, revenue_source text,
  net_revenue numeric, unpriced_units bigint, goal numeric,
  achievement numeric, tier numeric, pool numeric,
  -- NEW IN 127. The screen must show a pulled figure differently from a
  -- keyed one, and must say when there is no figure at all rather than
  -- drawing a zero.
  goal_source text, goal_synced_at timestamptz,
  revenue_missing text)
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  -- fn-version: 127
  --
  -- 069's body, with one revenue arm added and the pool made conditional on
  -- having a revenue READING. Everything else is 069's, unchanged.
  with month as (
    select date_trunc('month', p_month)::date as from_d,
           (date_trunc('month', p_month) + interval '1 month - 1 day')::date as to_d
  ),
  -- POS-fed: the bills say what was sold and for how much.
  billed as (
    select b.branch_id,
           sum(b.net_amount)                                          as revenue,
           sum(b.net_amount) filter (where b.is_vip)                   as vip,
           0::bigint                                                   as unpriced
      from sales_bills b, month m
     where b.bill_date between m.from_d and m.to_d
     group by b.branch_id
  ),
  -- 069: what a hand-keyed branch recorded taking. This is a MEASUREMENT.
  keyed_money as (
    select d.branch_id,
           sum(d.total_sales) as revenue,
           sum(d.vip_sales)   as vip
      from daily_sales_value d, month m
     where d.entry_date between m.from_d and m.to_d
     group by d.branch_id
  ),
  -- Consignment: units x price. A unit whose product has no price is counted
  -- but contributes nothing, so the shortfall is visible instead of silent.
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
  -- NEW IN 127: what the portal reported for the month.
  portal as (
    select r.branch_id, r.amount, r.omitted
      from branch_monthly_revenue r, month m
     where r.period_month = m.from_d
  ),
  combined as (
    select b.id as branch_id, b.name, b.store_type,
           (b.pos_branch_code is not null) as pos_fed,
           -- A branch is one kind or the other; coalesce rather than add, so a
           -- misconfigured branch cannot be counted twice.
           --
           -- The PORTAL arm comes first for a shop the Shop page says is
           -- portal-fed — answer 3: that setting decides it, not store_type
           -- and not the shop group. A portal-fed shop with no figure yet
           -- gets NULL here, not 0, which is answer 4.
           case when b.sales_source = 'expense_portal' then pt.amount
                when b.pos_branch_code is not null then coalesce(bl.revenue, 0)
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
           -- Why there is no figure, when there is none. Only ever set for a
           -- portal-fed shop; every other kind has a figure or a real zero.
           case when b.sales_source = 'expense_portal'
                then coalesce(pt.omitted,
                       case when pt.branch_id is null
                            then 'not pulled from the Expense portal yet' end)
           end as revenue_missing
      from branches b
      left join keyed_money km on km.branch_id = b.id
      left join billed bl on bl.branch_id = b.id
      left join keyed  k  on k.branch_id = b.id
      left join portal pt on pt.branch_id = b.id
     -- store-type: own_store, consignment and popup all earn commission —
     -- 2026-12-02 settled that a pop-up earns exactly like a consignment
     -- shop. Only office is excluded, and it is excluded by NEGATION, so a
     -- fifth value invented later is included automatically rather than
     -- silently dropped. 069's wording, unchanged.
     where b.active and b.store_type <> 'office'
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
         -- THE POOL. Two conditions now, not one: a goal AND a revenue
         -- reading. Without the second, a portal-fed shop with an
         -- unvouchable zero produced achievement 0%, tier 0.5 and a pool of
         -- ฿0.00 — a figure that looks computed, for a partner who had
         -- simply not posted yet.
         case when coalesce(g.goal_amount, 0) > 0 and c.revenue is not null
              then round((c.revenue - c.vip_revenue)
                   * public.commission_tier((c.revenue - c.vip_revenue) / g.goal_amount * 100)
                   / 100, 2)
         end as pool,
         g.source, g.synced_at, c.revenue_missing
    from combined c
    left join branch_monthly_goals g
      on g.branch_id = c.branch_id
     and g.period_month = date_trunc('month', p_month)::date
   order by c.name
$function$;

commit;

-- ── STEP 3 — verify ──────────────────────────────────────────────────────

do $$
declare
  v_shop    uuid;
  v_name    text;
  v_month   date := date_trunc('month', public.business_today())::date;
  v_pool    numeric;
  v_rev     numeric;
  v_miss    text;
  v_src     text;
  v_n       int;
  v_before  numeric;
begin
  -- ── the link column binds ──────────────────────────────────────────────
  raise notice '% | a blank channel name is refused',
    (select count(*) = 0 from (
       select 1 from public.branches where portal_channel = '' limit 1) x);

  select b.id, b.name into v_shop, v_name
    from public.branches b where b.active and b.store_type <> 'office'
   order by b.name limit 1;

  begin
    update public.branches set portal_channel = '   ' where id = v_shop;
    raise notice 'f | a whitespace-only channel name was ACCEPTED';
    update public.branches set portal_channel = null where id = v_shop;
  exception when check_violation then
    raise notice 't | a whitespace-only channel name is refused';
  end;

  -- Two shops cannot claim the same channel.
  declare v_other uuid;
  begin
    select b.id into v_other from public.branches b
     where b.active and b.id <> v_shop order by b.name limit 1;
    update public.branches set portal_channel = 'Probe Channel 127' where id = v_shop;
    begin
      update public.branches set portal_channel = 'Probe Channel 127' where id = v_other;
      raise notice 'f | TWO shops were allowed to be the same channel';
      update public.branches set portal_channel = null where id = v_other;
    exception when unique_violation then
      raise notice 't | two shops cannot be the same portal channel';
    end;
    update public.branches set portal_channel = null where id = v_shop;
  end;

  -- ── answer 4, which is the one that decides pay ────────────────────────
  --
  -- Seeded, because the case cannot be observed on a database where no shop
  -- is portal-fed — and an assertion that never reaches its branch is the
  -- failure this project keeps shipping.
  select b.id, b.name into v_shop, v_name
    from public.branches b
   where b.active and b.has_staff and b.pos_branch_code is null
   order by b.name limit 1;

  if v_shop is null then
    raise notice 'SKIPPED | no non-POS shop to model a portal-fed one with';
    return;
  end if;

  -- Remember what this shop's pool is NOW, so the change is a delta rather
  -- than an assertion about a number that happened to be there.
  select pool into v_before from public.commission_inputs(v_month)
   where commission_inputs.branch_id = v_shop;

  update public.branches set sales_source = 'expense_portal' where id = v_shop;
  insert into public.branch_monthly_goals
    (branch_id, period_month, goal_amount, source, synced_at)
  values (v_shop, v_month, 100000, 'expense_portal', now())
  on conflict (branch_id, period_month) do update
    set goal_amount = 100000, source = 'expense_portal', synced_at = now();

  -- (a) an unvouchable zero: no figure, and therefore NO POOL.
  insert into public.branch_monthly_revenue
    (branch_id, period_month, amount, omitted, actual_source)
  values (v_shop, v_month, null,
          'the portal reported 0 from the sheet, which it cannot tell from "not posted yet"',
          'sheet')
  on conflict (branch_id, period_month) do update
    set amount = null,
        omitted = excluded.omitted,
        actual_source = 'sheet';

  select revenue, pool, revenue_missing, revenue_source
    into v_rev, v_pool, v_miss, v_src
    from public.commission_inputs(v_month)
   where commission_inputs.branch_id = v_shop;

  raise notice '% | an unvouchable zero is NO revenue figure (%)',
    v_rev is null, coalesce(v_rev::text, 'NULL');
  raise notice '% | …and therefore NO POOL, not ฿0.00 (%)',
    v_pool is null, coalesce(v_pool::text, 'NULL');
  raise notice '% | …and the screen is told why (%)',
    v_miss is not null, coalesce(v_miss, '(nothing)');
  raise notice '% | …and the source reads as the portal (%)',
    v_src = 'expense portal', v_src;

  -- THE CONTROL. Everything above passes if the shop simply has no goal, so
  -- the same shop with a real figure must produce a real pool.
  update public.branch_monthly_revenue
     set amount = 50000, omitted = null, actual_source = 'manual'
   where branch_id = v_shop and period_month = v_month;

  select revenue, pool, revenue_missing into v_rev, v_pool, v_miss
    from public.commission_inputs(v_month)
   where commission_inputs.branch_id = v_shop;

  raise notice '% | control: a real figure DOES produce a pool (฿% on ฿%)',
    v_pool is not null and v_pool > 0, coalesce(v_pool::text,'NULL'), coalesce(v_rev::text,'NULL');
  raise notice '% | …with nothing left to explain away', v_miss is null;

  -- A vouched zero is a real answer: a person typed it. Pool of ฿0.00 is
  -- then correct, and must NOT be suppressed — that would be the mirror of
  -- the bug, hiding a figure somebody stands behind.
  update public.branch_monthly_revenue
     set amount = 0, omitted = null, actual_source = 'manual'
   where branch_id = v_shop and period_month = v_month;
  select pool into v_pool from public.commission_inputs(v_month)
   where commission_inputs.branch_id = v_shop;
  raise notice '% | a zero somebody TYPED is a real zero, and pays ฿0.00 (%)',
    v_pool = 0, coalesce(v_pool::text, 'NULL');

  -- ── goals come from the portal for every shop, AdaPOS keeps its sales ──
  raise notice '% | a goal can be marked as the portal''s, with a sync time',
    exists (select 1 from public.branch_monthly_goals
             where branch_id = v_shop and period_month = v_month
               and source = 'expense_portal' and synced_at is not null);

  select count(*) into v_n from public.commission_inputs(v_month)
   where revenue_source = 'imported';
  raise notice 'INFO    | % POS-fed shop(s) still take revenue from AdaPOS', v_n;

  -- ── leave the database as it was found ────────────────────────────────
  delete from public.branch_monthly_revenue
   where branch_id = v_shop and period_month = v_month;
  delete from public.branch_monthly_goals
   where branch_id = v_shop and period_month = v_month and source = 'expense_portal';
  update public.branches set sales_source = 'keyed' where id = v_shop;

  select pool into v_pool from public.commission_inputs(v_month)
   where commission_inputs.branch_id = v_shop;
  raise notice '% | the probe left this shop''s pool as it found it (% → %)',
    v_pool is not distinct from v_before,
    coalesce(v_before::text, 'none'), coalesce(v_pool::text, 'none');
end $$;

-- ── ROLLBACK ─────────────────────────────────────────────────────────────
--
-- drop table if exists public.branch_monthly_revenue;
-- drop table if exists public.portal_sync_runs;
-- alter table public.branches drop column if exists portal_channel;
-- Re-apply 069 to return commission_inputs to its pre-portal shape.
