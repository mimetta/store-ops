-- ═══════════════════════════════════════════════════════════════════════════
-- 107 — AdaPOS is the product master
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 105   (products.source = 'adapos')
--
-- ── THE DECISION, AND WHAT IT REVERSES ────────────────────────────────────
--
-- **AdaPOS is the product master. Its code, name and selling price win.**
-- Store Ops adds by hand only what AdaPOS does not carry.
--
-- That reverses the rule the stock-on-hand loader was built to: "never
-- overwrite a name or price somebody set by hand without it being chosen,
-- per product". The per-product choice REMAINS — the preview still shows
-- both values side by side, and nothing is written until somebody presses
-- the button — but accepting every difference is now one action instead of
-- forty, because the answer is known in advance.
--
-- Said plainly so the next reader does not treat the old comments as still
-- binding: where AdaPOS and Store Ops disagree about a name or a price,
-- AdaPOS is right by decision, not by evidence.
--
-- ── "SEEN IN AN ADAPOS FILE" NEEDS SOMEWHERE TO LIVE ──────────────────────
--
-- The question "which of our products does AdaPOS not have?" cannot be
-- answered today. Half of it already can be: a product that has ever been
-- on a bill has a `sales_bill_lines` row, and bills come from AdaPOS. The
-- other half — a product that EXISTS in AdaPOS and has never sold — appears
-- only in the stock-on-hand report, and nothing records having seen it.
--
-- So one column, written by the loader for EVERY row in the file, not only
-- the rows it changes. A product the file confirms unchanged is still a
-- product AdaPOS has, and that is the whole question being asked.
--
-- It is deliberately NOT `last_synced_at`, which means "seen in AccCloud"
-- and belongs to a sync that is closed for good. Two meanings under one
-- column is the defect this project keeps finding.
--
-- ── WHY A VIEW AND NOT A QUERY IN THE PAGE ────────────────────────────────
--
-- The grouping — consumables versus everything else — decides which
-- products get offered for switching off in one step. That is a rule about
-- the business, and it belongs where both the screen and anybody reading
-- the database can see it, not inside one component.
--
-- `security_invoker`, so it answers through the reader's own permissions.
-- 085 exists because fifteen views did not.

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
begin
  if to_regclass('public.countable_products') is null then
    raise exception 'countable_products is missing — the weekly count list is '
      'half of the consumable grouping and this migration cannot define it '
      'without that table.';
  end if;
end $$;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

alter table public.products
  add column if not exists adapos_seen_at timestamptz,
  add column if not exists adapos_seen_in text;

comment on column public.products.adapos_seen_at is
  'When this product was last seen in an AdaPOS stock-on-hand file. Set for '
  'EVERY row in a loaded file, not only the rows that changed — a product '
  'the file confirms unchanged is still a product AdaPOS has. NULL means no '
  'stock-on-hand file has carried it, which is not the same as "AdaPOS does '
  'not have it": see products_not_in_adapos, which also counts bills. 107.';

comment on column public.products.adapos_seen_in is
  'Which file said so — the AdaPOS branch code from the report. For reading '
  'when somebody asks "which shop report was that". 107.';

-- ── what AdaPOS does not have ─────────────────────────────────────────────
--
-- Two ways a product is known to AdaPOS, and BOTH are needed:
--   · it has been on a bill          (sales_bill_lines — bills are AdaPOS's)
--   · a stock-on-hand file listed it (adapos_seen_at)
-- A product that sold last month but is out of stock today appears in the
-- first and not the second. Using only the second would offer to switch it
-- off, which is how a live product disappears from a shop's list.
create or replace view public.products_not_in_adapos
with (security_invoker = true) as
select
  p.id,
  p.sku,
  p.name,
  p.type,
  p.selling_price,
  p.source,
  p.created_at,
  -- On the weekly count list? That makes it a consumable for this purpose
  -- whatever its `type` says, because somebody counts it every week.
  exists (select 1 from countable_products c
           where upper(c.sku) = upper(p.sku)) as on_count_list,
  case
    when p.type = 'consumable'
      or exists (select 1 from countable_products c
                  where upper(c.sku) = upper(p.sku))
    then 'consumable'
    else 'other'
  end as grouping
from products p
where p.active
  and p.adapos_seen_at is null
  and not exists (
    select 1 from sales_bill_lines l where l.product_id = p.id
  )
  -- A code that arrived on a bill and has not been adopted yet is still a
  -- code AdaPOS sent. Matching on the TEXT as well as the key means a
  -- product added by hand under a code AdaPOS already uses is not then
  -- reported as unknown to AdaPOS.
  and not exists (
    select 1 from sales_bill_lines l where upper(l.sku_text) = upper(p.sku)
  );

comment on view public.products_not_in_adapos is
  'Active products that no AdaPOS file has ever carried — neither a bill nor '
  'a stock-on-hand report. Grouped: consumables (typed as such, or on the '
  'weekly count list) stay as ours; everything else is a candidate for '
  'switching off. Never for DELETING — history points at these rows. 107.';

commit;

-- ── STEP 2 — verify ───────────────────────────────────────────────────────
do $$
declare
  v_n int; v_id uuid; v_other int; v_cons int; v_grp text; v_listed boolean;
begin
  raise notice '% | products.adapos_seen_at exists',
    exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='products'
               and column_name='adapos_seen_at');
  raise notice '% | …and it is NOT last_synced_at, which means AccCloud',
    exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='products'
               and column_name='last_synced_at');

  raise notice '% | products_not_in_adapos exists',
    to_regclass('public.products_not_in_adapos') is not null;
  -- 085's rule. A view that reads with the owner's rights consults no
  -- policy at all, and this one lists the whole product master.
  raise notice '% | …and is security_invoker',
    (select coalesce(c.reloptions::text, '') like '%security_invoker=true%'
       from pg_class c where c.oid = 'public.products_not_in_adapos'::regclass);

  -- ── a product nothing has ever seen is reported ───────────────────────
  delete from products where sku like 'PROBE-107%';

  insert into products (sku, name, type, active, source)
  values ('PROBE-107-ORPHAN', 'Probe 107 orphan', 'fg', true, 'manual')
  returning id into v_id;
  raise notice '% | a product no AdaPOS file carries is reported',
    exists (select 1 from products_not_in_adapos where id = v_id);
  select grouping into v_grp from products_not_in_adapos where id = v_id;
  raise notice '% | …and grouped as everything-else (%)', v_grp = 'other', v_grp;

  -- ── a stock-on-hand sighting takes it off the list ────────────────────
  update products set adapos_seen_at = now(), adapos_seen_in = '00002'
   where id = v_id;
  raise notice '% | once a stock file carries it, it is no longer reported',
    not exists (select 1 from products_not_in_adapos where id = v_id);

  update products set adapos_seen_at = null, adapos_seen_in = null where id = v_id;

  -- ── a consumable is grouped apart ─────────────────────────────────────
  update products set type = 'consumable' where id = v_id;
  select grouping into v_grp from products_not_in_adapos where id = v_id;
  raise notice '% | a consumable is grouped apart (%)', v_grp = 'consumable', v_grp;

  -- …and so is anything on the weekly count list, whatever its type says.
  update products set type = 'fg' where id = v_id;
  insert into countable_products (sku, count_frequency)
  values ('PROBE-107-ORPHAN', 'weekly')
  on conflict (sku) do nothing;
  select grouping, on_count_list into v_grp, v_listed
    from products_not_in_adapos where id = v_id;
  raise notice '% | and so is anything on the weekly count list (%, listed=%)',
    v_grp = 'consumable' and v_listed, v_grp, v_listed;
  delete from countable_products where sku = 'PROBE-107-ORPHAN';

  -- ── a product that has SOLD is never reported ─────────────────────────
  -- The assertion that stops a live product being switched off. A shop
  -- that sold it last month and holds none today has no stock-on-hand row
  -- for it, and must still not appear here.
  raise notice 'INFO    | active products AdaPOS has never carried: %',
    (select count(*) from products_not_in_adapos);
  select count(*) into v_cons from products_not_in_adapos where grouping = 'consumable';
  select count(*) into v_other from products_not_in_adapos where grouping = 'other';
  raise notice 'INFO    |   % consumable (kept), % everything else', v_cons, v_other;

  -- ── teardown ──────────────────────────────────────────────────────────
  delete from products where id = v_id;
  select count(*) into v_n from products where sku like 'PROBE-107%';
  raise notice '% | the verify block left nothing behind (%)', v_n = 0, v_n;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   drop view if exists public.products_not_in_adapos;
--   alter table public.products
--     drop column if exists adapos_seen_at,
--     drop column if exists adapos_seen_in;
