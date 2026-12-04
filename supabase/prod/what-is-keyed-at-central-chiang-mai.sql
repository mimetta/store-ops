-- READ ONLY. What has been keyed against Central Chiang Mai?
--
-- REQUIRES: 116   (branches.has_staff — "nobody is there" is the whole point
--                  of the question, and the newest thing this reads.)
--
-- A KA keyed a day's cash against Central Chiang Mai — a pop-up with nobody
-- in it, offered by the picker because it sorts first alphabetically. This
-- says what is there before anything is removed.
--
-- It asks about the SHOP, not only about cash: the same picker feeds Traffic,
-- Bill by country and Key in the day, so if one wrong entry was made there,
-- the others are worth looking at in the same breath.
--
-- Nothing here writes. Run it, read it, then decide.
--
-- Every column name below was read out of information_schema, not recalled:
-- the first draft said `shop_traffic.visitors` (it is `visitor_count`),
-- `bill_nationalities.bill_count` (it is `bills`), and `created_at` on two
-- tables that call it `recorded_at`. check-prod-sql.mjs caught the first and
-- the catalogue supplied the rest.
--
-- The result grid shows only the LAST statement in the Supabase SQL editor,
-- so this is deliberately ONE statement.

with shop as (
  select id, name, store_type, active, has_staff
    from public.branches
   where name = 'Central Chiang Mai'
),

-- Every key-in table that the shop picker can reach, one row per entry.
cash as (
  select 'Cash (drawer count)'::text as what,
         m.record_date as on_date,
         '฿' || m.total_amount::text as figure,
         m.id::text as row_id,
         coalesce(nullif(btrim(p.full_name), ''),
                  nullif(btrim(p.nickname), ''), p.email, '(unknown)') as keyed_by,
         m.created_at, m.recorded_by as by_id
    from public.pos_money_records m
    join shop s on s.id = m.branch_id
    left join public.profiles p on p.id = m.recorded_by
),
traffic as (
  select 'Traffic'::text, t.date,
         t.visitor_count::text || ' visitor(s)', t.id::text,
         coalesce(nullif(btrim(p.full_name), ''),
                  nullif(btrim(p.nickname), ''), p.email, '(unknown)'),
         t.created_at, t.submitted_by
    from public.shop_traffic t
    join shop s on s.id = t.branch_id
    left join public.profiles p on p.id = t.submitted_by
),
countries as (
  select 'Bills by country'::text, bn.entry_date,
         sum(bn.bills)::text || ' bill(s), ' ||
           count(*)::text || ' countr(y/ies)',
         '(' || count(*)::text || ' rows)',
         coalesce(nullif(btrim(min(p.full_name)), ''), '(unknown)'),
         min(bn.recorded_at), (array_agg(bn.recorded_by))[1]
    from public.bill_nationalities bn
    join shop s on s.id = bn.branch_id
    left join public.profiles p on p.id = bn.recorded_by
   group by bn.entry_date
),
keyed_day as (
  select 'Key in the day (takings)'::text, v.entry_date,
         '฿' || v.total_sales::text, v.id::text,
         coalesce(nullif(btrim(p.full_name), ''),
                  nullif(btrim(p.nickname), ''), p.email, '(unknown)'),
         v.recorded_at, v.recorded_by
    from public.daily_sales_value v
    join shop s on s.id = v.branch_id
    left join public.profiles p on p.id = v.recorded_by
),

entries as (
  select * from cash
  union all select * from traffic
  union all select * from countries
  union all select * from keyed_day
)

select
  (select name || '  —  ' || store_type ||
          ', active=' || active::text || ', has_staff=' || has_staff::text
     from shop) as shop,
  e.what,
  to_char(e.on_date, 'FMDy FMDD Mon YYYY') as for_day,
  e.figure,
  e.keyed_by,
  -- Bangkok, not UTC: an entry keyed in the evening reads as the day before
  -- if this is left to toISOString or to the session timezone. 095.
  to_char(e.created_at at time zone 'Asia/Bangkok', 'FMDD Mon HH24:MI') as keyed_at,
  -- Is there anything to reconcile it against? For a shop with no till and
  -- no import there will not be, which is part of the answer.
  --
  -- Asked of sales_bills, the TABLE, rather than branch_payment_mix, the
  -- view over it: check-prod-sql rebuilds production's baseline from the
  -- migrations and does not materialise views, so the view form could not
  -- be validated here at all. The bills are what the view counts anyway.
  case when exists (select 1 from public.sales_bills sb
                     join shop s on s.id = sb.branch_id
                    where sb.bill_date = e.on_date)
       then 'bills imported for that day'
       else 'no bill file for that day' end as backed_by,
  e.row_id as id_for_removal,
  -- ── WHY DID THE DATABASE ALLOW IT? ──────────────────────────────────
  --
  -- Measured on UAT over HTTP as a real KA, this write is REFUSED: the
  -- policy on every one of these tables is
  --     has_capability(...) and can_access_branch(branch_id)
  -- and for a KA can_access_branch is home-shop-or-assigned — the same set
  -- as my_branch_ids(). So if a row exists here, one of the three columns
  -- below says which assumption was wrong, and it is a DATA question
  -- rather than a policy one.
  (select p2.portal_role from public.profiles p2 where p2.id = e.by_id)
    as keyer_role,
  coalesce((select b2.name from public.branches b2
             join public.profiles p2 on p2.branch_id = b2.id
            where p2.id = e.by_id), '(no home shop)') as keyer_home_shop,
  coalesce((select string_agg(b3.name, ', ' order by b3.name)
              from public.profile_branches pb
              join public.branches b3 on b3.id = pb.branch_id
             where pb.profile_id = e.by_id), '(no other shops)')
    as keyer_other_shops
from entries e
order by e.on_date desc, e.what;

-- If this returns NO ROWS, nothing was keyed against that shop and there is
-- nothing to remove — which is also worth knowing, and is not the same as
-- the query having failed.
--
-- To remove one, as a signed-in person with pos.money.review (admin,
-- manager, supervisor) — NOT as the database owner, because the function
-- reads auth.uid() to record who did it:
--
--     select public.remove_pos_money_record(
--       '<id_for_removal>'::uuid,
--       'keyed against the wrong shop — belongs to Song Wat 4 Dec');
--
-- It refuses an empty reason, copies the whole row and the reason into
-- activity_logs first, and only then deletes. Cash only: the other three
-- tables have no equivalent yet, and if this query shows entries in them,
-- say so and it is a small migration rather than a guess.
