-- ═══════════════════════════════════════════════════════════════════════════
-- 113 — the shop groups read exactly as asked
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 111   (shop_groups)
--
-- A LABEL, and only a label. `code` stays `owned` and
-- `implies_store_type` stays `own_store`, so nothing that reads either
-- changes — no shop moves group, no shop changes type, and no pool moves.
--
-- `services.name is a lookup key` is the rule this is the other side of:
-- the code is the key and must not move; the label is what a person reads
-- and is free to. 111 separated them for exactly this.
--
-- ── THE FOUR, IN ORDER ────────────────────────────────────────────────────
--
--   1  Owned store      (was "Owned shop")
--   2  Corner
--   3  Shelf
--   4  Pop-up (Event)
--
-- The order is `sort_order`, which every picker reads. Asserted below as a
-- sequence rather than four separate facts, because "all four exist" and
-- "they come out in that order" are different claims and only the second
-- is what somebody sees.

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
declare v_n int;
begin
  if to_regclass('public.shop_groups') is null then
    raise exception '111 has not been applied here: shop_groups is missing.';
  end if;
  select count(*) into v_n from shop_groups
   where code in ('owned','corner','shelf','popup');
  if v_n <> 4 then
    raise exception 'expected the four groups from 111, found %. Refusing to '
      'relabel a set I do not recognise.', v_n;
  end if;
end $$;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

update public.shop_groups set label = 'Owned store',    sort_order = 1 where code = 'owned';
update public.shop_groups set label = 'Corner',         sort_order = 2 where code = 'corner';
update public.shop_groups set label = 'Shelf',          sort_order = 3 where code = 'shelf';
update public.shop_groups set label = 'Pop-up (Event)', sort_order = 4 where code = 'popup';

commit;

-- ── STEP 2 — verify ───────────────────────────────────────────────────────
do $$
declare v_order text; v_n int;
begin
  -- The sequence, in the order a picker will show it. One assertion, not
  -- four, because the ORDER is the thing being claimed.
  select string_agg(label, ' | ' order by sort_order) into v_order
    from shop_groups where active;
  raise notice '% | the groups read: %',
    v_order = 'Owned store | Corner | Shelf | Pop-up (Event)', v_order;

  -- ── and NOTHING else moved ────────────────────────────────────────────
  raise notice '% | the code is still `owned`, so nothing that reads it broke',
    exists (select 1 from shop_groups where code = 'owned');
  raise notice '% | …and it still implies own_store',
    (select implies_store_type = 'own_store' from shop_groups where code = 'owned');

  -- The assertion that matters: a relabel must not reclassify a shop.
  -- 111's trigger fires on store_type writes, and an UPDATE to shop_groups
  -- does not touch branches — but that is reasoning, and this is a check.
  raise notice '% | Song Wat and Talat Noi are still own_store',
    (select count(*) = 2 from branches
      where name in ('Song Wat','Talat Noi') and store_type = 'own_store');
  select count(*) into v_n from branches b
    join shop_groups g on g.code = b.shop_group_code
   where b.store_type <> g.implies_store_type;
  raise notice '% | every shop''s type still matches its group (% adrift)', v_n = 0, v_n;

  -- No shop was left pointing at a group that no longer exists.
  select count(*) into v_n from branches
   where shop_group_code is not null
     and shop_group_code not in (select code from shop_groups);
  raise notice '% | no shop points at a group that is not there (%)', v_n = 0, v_n;

  -- ── what a person will now read, per shop ─────────────────────────────
  raise notice 'INFO    | ─────────────────────────────────────────────────';
  for v_order in
    select rpad(b.name, 24) || ' → ' || coalesce(g.label, '(no group — office)')
      from branches b
      left join shop_groups g on g.code = b.shop_group_code
     where b.active order by g.sort_order nulls last, b.name
  loop
    raise notice 'INFO    | %', v_order;
  end loop;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   update shop_groups set label = 'Owned shop' where code = 'owned';
