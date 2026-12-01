-- ═══════════════════════════════════════════════════════════════════════════
-- 105 — a product created from an AdaPOS file says so
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 103   (sku_name, and the loader paths this labels)
--
-- ── THE GAP ───────────────────────────────────────────────────────────────
--
-- `products.source` has carried a CHECK of ('acccloud', 'manual') since the
-- sync existed. The decision has since been taken that **there will be no
-- AccCloud product sync, now or later** — the product list is ours, added by
-- hand or from AdaPOS files. So one of the two permitted values is now a
-- historical label that will never be written again, and the two ways a row
-- is actually created from here both have to call themselves 'manual'.
--
-- That flattens a distinction worth keeping. "A person typed this name" and
-- "AdaPOS supplied this name and a person approved the list" are different
-- facts about how much the name has been looked at, and the product list is
-- about to grow by several hundred rows of the second kind. Somebody will
-- later want to review exactly those.
--
-- So 'adapos' is added: **the row was created from an AdaPOS file.**
--
-- ── WHAT IT DOES NOT MEAN ─────────────────────────────────────────────────
--
-- It is not a sync marker and nothing re-reads it. `last_synced_at` and
-- `acccloud_master_id` mean "seen in AccCloud" and are untouched here.
--
-- And it follows the rule that cost us once already: **`source` records who
-- CREATED a row, not who wrote it last.** The stock-on-hand loader may
-- update a name or a price on an existing row when somebody chooses that,
-- and it must NOT restamp `source` when it does — exactly the defect where
-- the AccCloud sync restamped hand-entered rows while leaving the
-- hand-entered figures it does not write standing. Asserted below against
-- the function-free path by checking no existing row changed source.
--
-- ── NO ROW IS RELABELLED ──────────────────────────────────────────────────
--
-- Widening a CHECK, and nothing else. Every existing row keeps the source it
-- has. Rewriting history to say "these 735 probably came from AdaPOS" would
-- be inventing a provenance, which is the thing this column exists to stop.

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
declare v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.products'::regclass and conname = 'products_source_check';

  if v_def is null then
    raise exception 'products_source_check is not there — this database is '
      'not the shape 105 was written against. Nothing applied.';
  end if;

  -- Already widened by an earlier run of this file. Re-runnable by design.
  if v_def like '%adapos%' then
    raise notice 'products_source_check already permits adapos — nothing to do.';
  end if;
end $$;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

alter table public.products drop constraint if exists products_source_check;
alter table public.products add constraint products_source_check
  check (source = any (array['acccloud'::text, 'manual'::text, 'adapos'::text]));

comment on column public.products.source is
  'How this row was CREATED, never who wrote it last. '
  'manual — a person typed it. '
  'adapos — created from an AdaPOS file (the stock-on-hand loader, or a '
  'bill code added on Import) after a person confirmed it. '
  'acccloud — created by the sync, which is closed and will not run again. '
  'An update to a name or price must NOT restamp this. 105.';

commit;

-- ── STEP 2 — verify ───────────────────────────────────────────────────────
do $$
declare
  v_def text; v_n int; v_before jsonb; v_after jsonb; v_id uuid;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.products'::regclass and conname = 'products_source_check';

  raise notice '% | the constraint is still there', v_def is not null;
  raise notice '% | …and permits adapos', v_def like '%adapos%';
  raise notice '% | …and still permits manual', v_def like '%manual%';
  -- acccloud stays permitted even though the sync is closed: 735 rows on UAT
  -- hold it, and a constraint that refuses data already in the table makes
  -- the next unrelated UPDATE to one of those rows fail.
  raise notice '% | …and still permits acccloud, which existing rows hold',
    v_def like '%acccloud%';

  -- ── a value outside the list is still refused ─────────────────────────
  -- Widening a CHECK is one typo away from dropping it. Asserted by trying.
  begin
    insert into products (sku, name, type, active, source)
    values ('PROBE-105-BAD', 'Probe 105', 'fg', true, 'somewhere_else');
    raise notice 'f | A SOURCE OUTSIDE THE LIST WAS ACCEPTED — the check is gone';
    delete from products where sku = 'PROBE-105-BAD';
  exception when check_violation then
    raise notice 't | an unknown source is still refused';
  end;

  -- ── adapos actually writes ────────────────────────────────────────────
  insert into products (sku, name, type, active, source, selling_price)
  values ('PROBE-105-SKU', 'Probe 105 Product', 'fg', true, 'adapos', 123.45)
  returning id into v_id;
  raise notice '% | a product can now be created as adapos',
    (select source = 'adapos' from products where id = v_id);
  raise notice '% | …carrying a selling price (%)',
    (select selling_price = 123.45 from products where id = v_id),
    (select selling_price from products where id = v_id);

  -- ── an UPDATE must not restamp source ─────────────────────────────────
  -- The rule this column exists for. A name or price correction is not a
  -- change of provenance, and nothing in the database enforces that — so it
  -- is asserted here against the exact statement the loader issues.
  update products set name = 'Probe 105 Renamed', selling_price = 200
   where id = v_id;
  raise notice '% | updating name and price leaves source alone (%)',
    (select source = 'adapos' from products where id = v_id),
    (select source from products where id = v_id);

  delete from products where id = v_id;

  -- ── no existing row was relabelled ────────────────────────────────────
  select count(*) into v_n from products where source = 'adapos';
  raise notice '% | and no existing row was relabelled adapos (%)', v_n = 0, v_n;

  select count(*) into v_n from products where sku like 'PROBE-105%';
  raise notice '% | the verify block left nothing behind (%)', v_n = 0, v_n;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   Only safe while no row holds 'adapos'; check first:
--     select count(*) from products where source = 'adapos';
--   alter table public.products drop constraint products_source_check;
--   alter table public.products add constraint products_source_check
--     check (source = any (array['acccloud'::text, 'manual'::text]));
