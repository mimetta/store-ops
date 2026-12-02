-- ═══════════════════════════════════════════════════════════════════════════
-- 112 — six shops that were only places, and the groups for all of them
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 111   (shop_groups, shop_open_periods, sales_source)
--
-- DATA, not shape. Separate from 111 on purpose: a seed can fail on rows
-- that happen not to exist, and `023` took its whole migration down with it
-- doing both at once. 111 installs the schema whatever the data looks like;
-- this puts the shops in.
--
-- ── SIX PLACES BECOME SHOPS ───────────────────────────────────────────────
--
-- Four of them already existed as feedback TOUCHPOINTS — places a customer
-- could be standing — and are now also shops we trade through. Those two
-- facts are different and both stay: the touchpoint keeps its code and
-- every entry already filed against it, and gains a `branch_id` pointing at
-- the new shop.
--
-- **Nothing is rewritten.** `customer_feedback.touchpoint_code` does not
-- change. What changes is that feedback filed at those places now resolves
-- to a shop, so it starts counting in any report that groups by shop. The
-- verify block counts how many past entries that is, on whichever database
-- it runs against — the answer on UAT is not the answer on production.
--
-- Tonic Studio and Central Chiang Mai are new to both: a shop and a
-- matching touchpoint each.
--
-- **Central World stays a feedback place and is NOT made a shop**, as
-- asked. It keeps its touchpoint and gets no branch.
--
-- ── NO WAREHOUSE ──────────────────────────────────────────────────────────
--
-- None of the six holds stock of ours, so none gets a warehouse row. That
-- is not an omission: `import_sales_bills` and `adopt_past_sales_lines`
-- both skip the stock movement when a shop has no default in-scope
-- warehouse, which is exactly the right behaviour for a shelf in somebody
-- else's shop.
--
-- ── THE NAMES ARE AS GIVEN ────────────────────────────────────────────────
--
-- `Loft eyes - Thong Lor` is the shop; the touchpoint reads `Loft eyes
-- Thong Lor` and keeps its own label. They are the same place with two
-- spellings, and 100 recorded that `Lofteyes` and `Loft eyes Thong Lor` are
-- DIFFERENT places — so the touchpoint is linked to the new shop rather
-- than merged into the existing `lofteyes` one.

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
declare v_n int;
begin
  if to_regclass('public.shop_groups') is null then
    raise exception '111 has not been applied here: shop_groups is missing.';
  end if;
  select count(*) into v_n from shop_groups where code in ('shelf','popup');
  if v_n <> 2 then
    raise exception 'the shelf and popup groups are missing (% of 2).', v_n;
  end if;
end $$;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

-- The six, by name, with the group each belongs to. `on conflict` on the
-- NAME so re-running cannot make a second Gaysorn.
do $$
declare
  r record;
  v_id uuid;
begin
  for r in
    select * from (values
      ('Loft eyes - Thong Lor', 'shelf'),
      ('Unusual & Friend',      'shelf'),
      ('Warehouse 30_6',        'shelf'),
      ('Comma And - DCP',       'shelf'),
      ('Tonic Studio',          'shelf'),
      ('Central Chiang Mai',    'popup')
    ) as t(shop_name, grp)
  loop
    select id into v_id from branches where name = r.shop_name;
    if v_id is null then
      -- store_type is NOT given: the trigger from 111 derives it from the
      -- group, which is the whole point of the group being the one source.
      insert into branches (name, shop_group_code, sales_source, active)
      values (r.shop_name, r.grp, 'keyed', true)
      returning id into v_id;
      raise notice 'INFO    | added shop: % (%)', r.shop_name, r.grp;
    else
      update branches set shop_group_code = r.grp where id = v_id;
      raise notice 'INFO    | shop already here: %', r.shop_name;
    end if;

    -- One open period, so the shop is trading and `active` is maintained
    -- from the same place as every other shop's.
    if not exists (select 1 from shop_open_periods p
                    where p.branch_id = v_id and p.closed_on is null) then
      insert into shop_open_periods (branch_id, opened_on, note)
      values (v_id, business_today(),
              'Added to Store Ops on this day. Not a claim about when it '
              'started trading.');
    end if;
  end loop;
end $$;

-- ── the four places that are now also shops ───────────────────────────────
update public.feedback_touchpoints t
   set branch_id = b.id
  from branches b
 where t.code = 'loft_eyes_thong_lor' and b.name = 'Loft eyes - Thong Lor'
   and t.branch_id is null;
update public.feedback_touchpoints t
   set branch_id = b.id
  from branches b
 where t.code = 'unusual_and_friend' and b.name = 'Unusual & Friend'
   and t.branch_id is null;
update public.feedback_touchpoints t
   set branch_id = b.id
  from branches b
 where t.code = 'warehouse_30_6' and b.name = 'Warehouse 30_6'
   and t.branch_id is null;
update public.feedback_touchpoints t
   set branch_id = b.id
  from branches b
 where t.code = 'comma_and_dcp' and b.name = 'Comma And - DCP'
   and t.branch_id is null;

-- ── and two places that did not exist at all ──────────────────────────────
insert into public.feedback_touchpoints (code, label, kind, branch_id, sort_order)
select 'tonic_studio', 'Tonic Studio', 'offline', b.id, 15
  from branches b where b.name = 'Tonic Studio'
on conflict (code) do update set branch_id = excluded.branch_id;

insert into public.feedback_touchpoints (code, label, kind, branch_id, sort_order)
select 'central_chiang_mai', 'Central Chiang Mai', 'offline', b.id, 16
  from branches b where b.name = 'Central Chiang Mai'
on conflict (code) do update set branch_id = excluded.branch_id;

commit;

-- ── STEP 2 — verify ───────────────────────────────────────────────────────
do $$
declare v_n int; v_fb int; r record;
begin
  select count(*) into v_n from branches
   where name in ('Loft eyes - Thong Lor','Unusual & Friend','Warehouse 30_6',
                  'Comma And - DCP','Tonic Studio','Central Chiang Mai');
  raise notice '% | all six shops exist (%)', v_n = 6, v_n;

  -- Exactly one each. A second "Gaysorn" is the failure mode a re-run has.
  select count(*) into v_n from (
    select name from branches
     where name in ('Loft eyes - Thong Lor','Unusual & Friend','Warehouse 30_6',
                    'Comma And - DCP','Tonic Studio','Central Chiang Mai')
     group by name having count(*) > 1) x;
  raise notice '% | …and none of them twice (% duplicated)', v_n = 0, v_n;

  -- The group decides the type, so this is really an assertion about 111's
  -- trigger having fired on an INSERT and not only an UPDATE.
  select count(*) into v_n from branches
   where name in ('Loft eyes - Thong Lor','Unusual & Friend','Warehouse 30_6',
                  'Comma And - DCP','Tonic Studio')
     and store_type = 'consignment';
  raise notice '% | the five Shelf shops came out consignment (%)', v_n = 5, v_n;
  raise notice '% | and Central Chiang Mai came out popup',
    (select store_type = 'popup' from branches where name = 'Central Chiang Mai');

  select count(*) into v_n from branches b
   where b.name in ('Loft eyes - Thong Lor','Unusual & Friend','Warehouse 30_6',
                    'Comma And - DCP','Tonic Studio','Central Chiang Mai')
     and exists (select 1 from warehouses w where w.branch_id = b.id);
  raise notice '% | none of them holds stock of ours (% with a warehouse)', v_n = 0, v_n;

  select count(*) into v_n from branches b
   where b.name in ('Loft eyes - Thong Lor','Unusual & Friend','Warehouse 30_6',
                    'Comma And - DCP','Tonic Studio','Central Chiang Mai')
     and not exists (select 1 from shop_open_periods p
                      where p.branch_id = b.id and p.closed_on is null);
  raise notice '% | …and each is trading, with an open period (% without)', v_n = 0, v_n;

  -- ── the touchpoints ───────────────────────────────────────────────────
  select count(*) into v_n from feedback_touchpoints
   where code in ('loft_eyes_thong_lor','unusual_and_friend','warehouse_30_6',
                  'comma_and_dcp','tonic_studio','central_chiang_mai')
     and branch_id is not null;
  raise notice '% | six touchpoints now point at a shop (%)', v_n = 6, v_n;

  -- Asked for explicitly, and the one that is easy to get wrong by being
  -- helpful.
  raise notice '% | Central World is still a place and NOT a shop',
    (select branch_id is null from feedback_touchpoints where code = 'central_world')
    and not exists (select 1 from branches where name = 'Central World');

  -- 100's distinction, which this must not quietly undo.
  raise notice '% | Lofteyes and Loft eyes - Thong Lor are different shops',
    (select count(distinct branch_id) = 2 from feedback_touchpoints
      where code in ('lofteyes','loft_eyes_thong_lor'));

  -- ── what it does to past feedback ─────────────────────────────────────
  select count(*) into v_fb from customer_feedback
   where touchpoint_code in ('loft_eyes_thong_lor','unusual_and_friend',
                             'warehouse_30_6','comma_and_dcp');
  raise notice 'INFO    | ─────────────────────────────────────────────────';
  raise notice 'INFO    | % past feedback entr(y/ies) were filed at those four', v_fb;
  raise notice 'INFO    |  places. They now count toward the new shops in any';
  raise notice 'INFO    |  report grouped by shop. No row was rewritten —';
  raise notice 'INFO    |  touchpoint_code is untouched; the touchpoint gained';
  raise notice 'INFO    |  a branch, so the same entries resolve further.';
  if v_fb > 0 then
    for r in
      select t.label, count(*) as n from customer_feedback f
        join feedback_touchpoints t on t.code = f.touchpoint_code
       where f.touchpoint_code in ('loft_eyes_thong_lor','unusual_and_friend',
                                   'warehouse_30_6','comma_and_dcp')
       group by t.label order by t.label
    loop
      raise notice 'INFO    |    % — % entr(y/ies)', rpad(r.label, 22), r.n;
    end loop;
  end if;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   update feedback_touchpoints set branch_id = null
--    where code in ('loft_eyes_thong_lor','unusual_and_friend','warehouse_30_6',
--                   'comma_and_dcp');
--   delete from feedback_touchpoints where code in ('tonic_studio','central_chiang_mai');
--   delete from shop_open_periods where branch_id in (
--     select id from branches where name in (
--       'Loft eyes - Thong Lor','Unusual & Friend','Warehouse 30_6',
--       'Comma And - DCP','Tonic Studio','Central Chiang Mai'));
--   delete from branches where name in (
--     'Loft eyes - Thong Lor','Unusual & Friend','Warehouse 30_6',
--     'Comma And - DCP','Tonic Studio','Central Chiang Mai');
--   -- …and only while none of them has any history: 007 made every branch
--   -- key RESTRICT precisely so a shop with rows cannot be deleted.
