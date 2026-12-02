-- ═══════════════════════════════════════════════════════════════════════════
-- prod/109-preview — what moving VIP to 15% would do to every pool
-- ═══════════════════════════════════════════════════════════════════════════
--
-- **READ ONLY. This changes nothing.** Run it on production BEFORE deciding
-- whether to apply `supabase/109-vip-at-fifteen-and-by-hand.sql`:
--
--   node scripts/prod/apply-migration.mjs supabase/prod/109-preview-vip-15.sql
--
-- REQUIRES: 069   (commission_inputs, branch_monthly_goals)
--
-- ── WHY A PREVIEW AND NOT "APPLY IT AND LOOK" ─────────────────────────────
--
-- Commission is money somebody is paid. The threshold change can only move
-- pools DOWN — a VIP bill's whole net is deducted, and 15% catches every
-- bill 20% caught plus the ones between — so this is a report about how
-- much, for whom, and in which month, read before anything is written.
--
-- ── IT RE-IMPLEMENTS commission_inputs, WHICH IS THE RISK ─────────────────
--
-- Said plainly: the arithmetic below is a SECOND copy of 069's, with the
-- threshold as a variable. Two copies of one calculation drift, and this
-- project has a standing rule against exactly that.
--
-- It is accepted here for one reason — the copy exists to be COMPARED with
-- the original, not to replace it. The `pool_now` column is computed by
-- this file and the `pool_live` column is read from `commission_inputs()`
-- itself, and the last section asserts they agree. If this file's copy
-- has drifted, that assertion fails and the preview is not to be trusted.
--
-- A shop with no AdaPOS file takes its revenue from `daily_sales_value`,
-- not from bills, so none of this touches it. They are listed with their
-- pools unchanged, so the report is the whole picture rather than the
-- part that moves.

do $$
declare
  r record;
  v_rows int := 0; v_changed int := 0;
  v_before numeric := 0; v_after numeric := 0;
  v_drift int := 0;
  v_live_is_15 boolean;
begin
  -- Which threshold is INSTALLED here? On production this file runs before
  -- 109, so commission_inputs still means 20 and `pool_now` is the control.
  -- On UAT, where 109 is already applied, it means 15 and `pool_new` is.
  -- Comparing against the wrong one would report drift that is really just
  -- this file being run on the other side of the change.
  select generation_expression like '%15%'
    into v_live_is_15
    from information_schema.columns
   where table_schema='public' and table_name='sales_bills' and column_name='is_vip';
  raise notice 'INFO    | installed threshold here: %',
    case when v_live_is_15 then '15%% (109 applied)' else '20%% (109 NOT applied)' end;
  raise notice 'INFO    | ─────────────────────────────────────────────────────';
  raise notice 'INFO    | VIP at 20%% (now) versus 15%% (proposed)';
  raise notice 'INFO    | READ ONLY — nothing is written by this file';
  raise notice 'INFO    | ─────────────────────────────────────────────────────';

  for r in
    with months as (
      select distinct date_trunc('month', b.bill_date)::date as m
        from sales_bills b
    ),
    -- Every bill, bucketed by the two thresholds. `is_vip` is NOT read:
    -- this has to answer what the flag WOULD say, and today it says 20.
    billed as (
      select b.branch_id,
             date_trunc('month', b.bill_date)::date as m,
             sum(b.net_amount)                                              as revenue,
             sum(b.net_amount) filter (where coalesce(b.discount_pct,0) >= 20) as vip20,
             sum(b.net_amount) filter (where coalesce(b.discount_pct,0) >= 15) as vip15,
             count(*) filter (where coalesce(b.discount_pct,0) >= 15
                                and coalesce(b.discount_pct,0) <  20)        as moving
        from sales_bills b
       group by 1, 2
    )
    select br.name                                   as shop,
           to_char(bl.m, 'YYYY-MM')                  as month,
           bl.m                                      as month_date,
           bl.branch_id,
           bl.revenue,
           coalesce(bl.vip20, 0)                     as vip20,
           coalesce(bl.vip15, 0)                     as vip15,
           bl.moving,
           g.goal_amount                             as goal
      from billed bl
      join branches br on br.id = bl.branch_id
      left join branch_monthly_goals g
        on g.branch_id = bl.branch_id and g.period_month = bl.m
     order by br.name, bl.m
  loop
    v_rows := v_rows + 1;

    declare
      v_net_now  numeric := r.revenue - r.vip20;
      v_net_new  numeric := r.revenue - r.vip15;
      v_pool_now numeric;
      v_pool_new numeric;
      v_live     numeric;
    begin
      if coalesce(r.goal, 0) > 0 then
        v_pool_now := round(v_net_now * public.commission_tier(v_net_now / r.goal * 100) / 100, 2);
        v_pool_new := round(v_net_new * public.commission_tier(v_net_new / r.goal * 100) / 100, 2);
      end if;

      -- The control: what the LIVE function says for this shop and month.
      select coalesce(ci.pool, 0) into v_live
        from public.commission_inputs(r.month_date) ci
       where ci.branch_id = r.branch_id;

      if coalesce(case when v_live_is_15 then v_pool_new else v_pool_now end, 0)
         <> coalesce(v_live, 0) then
        v_drift := v_drift + 1;
        raise notice 'f | DRIFT: % % — this file says %, commission_inputs says %',
          r.shop, r.month,
          coalesce(case when v_live_is_15 then v_pool_new else v_pool_now end, 0),
          coalesce(v_live, 0);
      end if;

      v_before := v_before + coalesce(v_pool_now, 0);
      v_after  := v_after  + coalesce(v_pool_new, 0);

      if r.moving > 0 or coalesce(v_pool_now,0) <> coalesce(v_pool_new,0) then
        v_changed := v_changed + 1;
        raise notice '  %  %  | % bill(s) become VIP | net % -> % | POOL % -> %  (%)',
          rpad(r.shop, 16), r.month, r.moving,
          round(v_net_now, 2), round(v_net_new, 2),
          coalesce(v_pool_now::text, 'no goal'),
          coalesce(v_pool_new::text, 'no goal'),
          case when coalesce(r.goal,0) = 0 then 'no goal set'
               else to_char(coalesce(v_pool_new,0) - coalesce(v_pool_now,0), 'FM999999990.00') end;
      else
        raise notice '  %  %  | unchanged | pool %',
          rpad(r.shop, 16), r.month, coalesce(v_pool_now::text, 'no goal');
      end if;
    end;
  end loop;

  raise notice 'INFO    | ─────────────────────────────────────────────────────';
  raise notice 'INFO    | % shop-month(s) examined, % would change', v_rows, v_changed;
  raise notice 'INFO    | total pool across all of them: % -> %  (%)',
    round(v_before, 2), round(v_after, 2),
    to_char(v_after - v_before, 'FM999999990.00');
  raise notice '% | this file''s arithmetic agrees with commission_inputs (% drift)',
    v_drift = 0, v_drift;

  if v_rows = 0 then
    raise notice 'INFO    | No bills on this database, so there is nothing to';
    raise notice 'INFO    |  compare and this report proves NOTHING either way.';
  end if;

  -- Shops with no AdaPOS file, for completeness. Their revenue comes from
  -- the keyed figure, so the threshold cannot touch them.
  raise notice 'INFO    | ─────────────────────────────────────────────────────';
  for r in
    select br.name as shop, count(d.*) as days
      from branches br
      left join daily_sales_value d on d.branch_id = br.id
     where br.active and br.pos_branch_code is null and br.store_type <> 'office'
     group by br.name order by br.name
  loop
    raise notice 'INFO    | % — keyed, % day(s); unaffected by the threshold',
      rpad(r.shop, 16), r.days;
  end loop;
end $$;
