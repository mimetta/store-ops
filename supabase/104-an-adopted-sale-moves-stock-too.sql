-- ═══════════════════════════════════════════════════════════════════════════
-- 104 — adopting a product takes its earlier sales off stock
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 103   (adopt_past_sales_lines, which this replaces)
--
-- -- fn-version: 104 on adopt_past_sales_lines
--
-- ── THE GAP 103 LEFT, AND NAMED ───────────────────────────────────────────
--
-- 103 made a product adopt its past sales lines, and said in its own header
-- that it did NOT create the stock movements those sales never made — so a
-- branch holding stock was left high by exactly those units, with no screen
-- able to show it. This closes that.
--
-- One movement per adopted line, dated to the BILL, at that shop's default
-- warehouse, with the stock level moved by the same amount. Exactly what
-- `import_sales_bills` does for a line that matched first time — read out
-- of its installed body, not remembered.
--
-- ── "CREATED ONCE AND NEVER TWICE" IS TWO SEPARATE PROBLEMS ───────────────
--
-- **The trigger firing again.** It only ever adopts lines whose
-- `product_id` IS NULL, and after the first run none of them are. So the
-- second run adopts nothing and must create nothing — and it does exactly
-- that, because the movements are built from `RETURNING` on that UPDATE
-- rather than from a second query over the product's lines. A query would
-- have found every line again.
--
-- **The file being re-imported.** `import_sales_bills` already reverses
-- and deletes every movement for those bills before writing fresh ones, so
-- a re-import after the product exists removes these and writes its own
-- through the normal path. Self-healing, and nothing here needs to know.
--
-- Belt and braces on top of both: `stock_movements.sales_bill_line_id` and
-- a UNIQUE index on it. Procedural correctness that depends on reading two
-- functions together is correctness somebody will break; a constraint is
-- correctness the database holds. PARTIAL, because the import does not set
-- the column and its rows must stay valid.
--
-- ── SHOPS WITH NO WAREHOUSE ───────────────────────────────────────────────
--
-- A consignment shop has no default in-scope warehouse: the partner holds
-- the stock, the bills are recorded and nothing moves. The join below
-- simply finds no warehouse and those lines are adopted without a movement
-- — the same silence `import_sales_bills` keeps for them.
--
-- A product can be adopted across SEVERAL branches at once, so the
-- warehouse is looked up per bill, never once per product.

begin;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

alter table public.stock_movements
  add column if not exists sales_bill_line_id uuid
    references sales_bill_lines(id) on delete cascade;

comment on column public.stock_movements.sales_bill_line_id is
  'The exact bill line this movement came from, set only by the adopt '
  'trigger (104). CASCADE: a movement for a line that no longer exists is '
  'not history, it is a dangling entry. The import does not set this — its '
  'movements are keyed by sales_bill_id and cleaned up as a group.';

-- One movement per adopted line, enforced by the database rather than by
-- reading two functions together. Partial, so the import's own movements —
-- which leave this NULL — remain valid.
create unique index if not exists stock_movements_one_per_adopted_line
  on public.stock_movements (sales_bill_line_id)
  where sales_bill_line_id is not null;

do $$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('adopt_past_sales_lines', '104');
  end if;
end $$;

create or replace function public.adopt_past_sales_lines()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_lines int := 0;
  v_moved int := 0;
begin
  -- Adopt, and REMEMBER WHICH. Everything below is built from this list.
  -- Re-querying the product's lines instead would find every line every
  -- time, and the second run of the trigger would move stock again.
  --
  -- DROPPED FIRST. `on commit drop` is not enough: this trigger can fire
  -- twice inside ONE transaction — adding a product and then touching its
  -- sku, which is exactly what the "never twice" assertion below does — and
  -- the second firing met a table that was still there. The verify block
  -- caught it, which is the whole reason that assertion exists.
  drop table if exists _adopted;
  create temporary table _adopted on commit drop as
  with taken as (
    update sales_bill_lines l
       set product_id = new.id
     where l.product_id is null
       and l.sku_text = new.sku
    returning l.id, l.bill_id, l.quantity
  )
  select t.id as line_id, t.quantity, b.id as bill_id, b.bill_number,
         b.bill_date, b.branch_id
    from taken t
    join sales_bills b on b.id = t.bill_id;

  select count(*) into v_lines from _adopted;
  if v_lines = 0 then
    return new;
  end if;

  -- The warehouse is found PER BILL: one product can have been sold at
  -- several shops, and a consignment shop has none at all.
  insert into stock_movements
    (product_id, branch_id, warehouse_id, movement_type, quantity,
     reference, notes, created_by, sales_bill_id, sales_bill_line_id, created_at)
  select new.id, a.branch_id, w.id, 'out', -a.quantity,
         a.bill_number, 'POS sale (product added later)',
         public.current_profile_id(), a.bill_id, a.line_id,
         -- Dated to the BILL, exactly as the import does. A sale in
         -- September must not land in December on the movement chain
         -- because that is when somebody got round to adding the product.
         a.bill_date::timestamptz + time '12:00'
    from _adopted a
    join warehouses w
      on w.branch_id = a.branch_id and w.is_default and w.in_scope
   where a.quantity <> 0
  on conflict (sales_bill_line_id) where sales_bill_line_id is not null
  do nothing;
  get diagnostics v_moved = row_count;

  -- And the level, by the same amount, aggregated per warehouse. Only for
  -- the lines that actually produced a movement — otherwise a consignment
  -- shop's units would come off a warehouse it does not have.
  insert into stock_levels (product_id, warehouse_id, branch_id, quantity, updated_at)
  select new.id, w.id, a.branch_id, -sum(a.quantity), now()
    from _adopted a
    join warehouses w
      on w.branch_id = a.branch_id and w.is_default and w.in_scope
   where a.quantity <> 0
   group by w.id, a.branch_id
  on conflict (product_id, warehouse_id) do update
    set quantity = stock_levels.quantity + excluded.quantity,
        updated_at = now();

  raise notice 'adopted % past sales line(s) for %, % moved stock',
    v_lines, new.sku, v_moved;
  return new;
end
$$;

comment on function public.adopt_past_sales_lines is
  'When a product is created, every sales line already imported under its '
  'code points at it AND comes off stock, one movement per line dated to '
  'its bill, at that shop''s warehouse. Once only: the movements are built '
  'from the UPDATE''s RETURNING, and a unique index backs that up. Shops '
  'with no warehouse are unaffected. 103, completed by 104.';

commit;

-- ── STEP 2 — verify ───────────────────────────────────────────────────────
do $$
declare
  v_shop uuid; v_cons uuid; v_wh uuid; v_prod uuid;
  v_bill1 uuid; v_bill2 uuid; v_n int; v_qty numeric; v_when date;
  v_before numeric; v_after numeric;
begin
  raise notice '% | stock_movements.sales_bill_line_id exists',
    exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='stock_movements'
               and column_name='sales_bill_line_id');

  raise notice '% | and one movement per adopted line is enforced by an index',
    exists (select 1 from pg_indexes where schemaname='public'
             and indexname='stock_movements_one_per_adopted_line');

  -- A shop WITH a warehouse, and one without.
  select b.id, w.id into v_shop, v_wh
    from branches b join warehouses w
      on w.branch_id = b.id and w.is_default and w.in_scope
   limit 1;
  select id into v_cons from branches b
   where b.active and not exists (
     select 1 from warehouses w where w.branch_id = b.id and w.is_default and w.in_scope)
   limit 1;

  if v_shop is null then
    raise notice 'SKIPPED | no branch with a default in-scope warehouse here';
    return;
  end if;

  -- ── an unknown code, sold at a shop that holds stock ──────────────────
  delete from sales_bills where bill_number in ('PROBE-104-A','PROBE-104-B');
  delete from products where sku = 'PROBE-104-SKU';

  insert into sales_bills (branch_id, bill_date, bill_number,
                           gross_amount, discount_amount, net_amount)
  values (v_shop, business_today() - 7, 'PROBE-104-A', 500, 0, 500)
  returning id into v_bill1;
  insert into sales_bill_lines (bill_id, product_id, sku_text, sku_name,
                                quantity, net_amount, unit_price, line_no)
  values (v_bill1, null, 'PROBE-104-SKU', 'Probe 104', 4, 500, 125, 1);

  if v_cons is not null then
    insert into sales_bills (branch_id, bill_date, bill_number,
                             gross_amount, discount_amount, net_amount)
    values (v_cons, business_today() - 7, 'PROBE-104-B', 250, 0, 250)
    returning id into v_bill2;
    insert into sales_bill_lines (bill_id, product_id, sku_text, sku_name,
                                  quantity, net_amount, unit_price, line_no)
    values (v_bill2, null, 'PROBE-104-SKU', 'Probe 104', 2, 250, 125, 1);
  end if;

  select coalesce((select quantity from stock_levels
                    where product_id is null and warehouse_id = v_wh), 0)
    into v_before;

  -- ── add the product ───────────────────────────────────────────────────
  insert into products (sku, name, type, active)
  values ('PROBE-104-SKU', 'Probe 104 Product', 'fg', true)
  returning id into v_prod;

  select count(*) into v_n from sales_bill_lines
   where sku_text = 'PROBE-104-SKU' and product_id = v_prod;
  raise notice '% | every past line was adopted (%)',
    v_n = (case when v_cons is null then 1 else 2 end), v_n;

  -- The movement: one, for the shop WITH a warehouse only.
  select count(*) into v_n from stock_movements
   where product_id = v_prod;
  raise notice '% | exactly one movement, for the shop that holds stock (%)',
    v_n = 1, v_n;

  select quantity, created_at::date into v_qty, v_when
    from stock_movements where product_id = v_prod;
  raise notice '% | it takes 4 units OFF (%)', v_qty = -4, v_qty;
  raise notice '% | …dated to the BILL, not to today (% vs %)',
    v_when = business_today() - 7, v_when, business_today();

  select quantity into v_after from stock_levels
   where product_id = v_prod and warehouse_id = v_wh;
  raise notice '% | and the stock level is down by 4 (%)', v_after = -4, v_after;

  if v_cons is not null then
    raise notice '% | the consignment shop moved nothing',
      not exists (select 1 from stock_movements m
                   where m.product_id = v_prod and m.branch_id = v_cons);
  end if;

  -- ── never twice ───────────────────────────────────────────────────────
  -- Firing the trigger again must adopt nothing and move nothing. This is
  -- the assertion the whole design is for.
  update products set sku = 'PROBE-104-SKU' where id = v_prod;
  select count(*) into v_n from stock_movements where product_id = v_prod;
  raise notice '% | re-firing the trigger created no second movement (%)', v_n = 1, v_n;
  select quantity into v_after from stock_levels
   where product_id = v_prod and warehouse_id = v_wh;
  raise notice '% | …and did not move the level again (%)', v_after = -4, v_after;

  -- Teardown. Movements cascade from the line, but deleted explicitly so
  -- the block does not depend on a cascade staying a cascade.
  delete from stock_movements where product_id = v_prod;
  delete from stock_levels where product_id = v_prod;
  delete from sales_bill_lines where sku_text = 'PROBE-104-SKU';
  delete from sales_bills where bill_number in ('PROBE-104-A','PROBE-104-B');
  delete from products where id = v_prod;
  select count(*) into v_n from sales_bills
   where bill_number in ('PROBE-104-A','PROBE-104-B');
  raise notice '% | the verify block left nothing behind (%)', v_n = 0, v_n;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   …restore 103's adopt_past_sales_lines (the UPDATE only), then:
--   drop index if exists public.stock_movements_one_per_adopted_line;
--   alter table public.stock_movements drop column if exists sales_bill_line_id;
