-- ═══════════════════════════════════════════════════════════════════════════
-- 103 — the product list is ours, and a code AdaPOS sends is a name too
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 102   (can_access_branch; this file touches nothing it owns, but
--                  it is the latest migration and nothing here runs earlier)
--
-- -- fn-version: 103 on import_sales_bills
--
-- ── THE DECISION BEHIND IT ────────────────────────────────────────────────
--
-- There will be NO AccCloud product sync, now or later. The sync screen
-- stays closed. The product list lives in Store Ops: added by hand, or from
-- an AdaPOS file, until somebody connects another source.
--
-- That makes "a code the list does not have" a NORMAL event rather than a
-- temporary gap. Production has 54 products and AdaPOS will send whatever
-- the shops sell, so this will happen on day one and keep happening.
--
-- ── A CODE WITHOUT A NAME IS USELESS TO THE PERSON WHO MUST ADD IT ───────
--
-- The import already records the code it could not match. It threw away the
-- NAME AdaPOS printed beside it — so the screen could say
-- "FG1-ABPF100-B-CM is unknown" and nothing about what that is. Nobody can
-- add a product from that.
--
-- `sales_bill_lines.sku_name` keeps it. This is not a second answer to
-- "what is this product called": `products.name` is OUR name and this is
-- the SOURCE's, exactly as `sku_text` is the source's code beside our
-- `product_id`. The views already prefer ours and fall back to theirs.
--
-- ── ADDING A PRODUCT FIXES THE PAST, BY TRIGGER ───────────────────────────
--
-- A line whose code matched nothing keeps `product_id` NULL and still
-- carries its money — measured, not assumed: a bill with one known and one
-- unknown product imports both lines and Daily sales reads the full total.
-- What it loses is the name and the shelf group.
--
-- So when a product with that code finally exists, every past line adopts
-- it. A TRIGGER rather than a call in the server action, because products
-- arrive three ways — by hand, from a CSV, and from the stock-on-hand
-- report — and three call sites is three chances to forget one.
--
-- ── WHAT THE BACKFILL DOES NOT DO ─────────────────────────────────────────
--
-- It does NOT create the stock movements those sales never made. The import
-- skips movements for an unmatched line, and this cannot invent a ledger
-- entry dated to a bill that was already processed without one. At a branch
-- that holds stock, a product added after its sales were imported will have
-- sales with no matching movement, and the stock figure will be high by
-- exactly those units. Said here because it is invisible from the screen.

begin;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

alter table public.sales_bill_lines
  add column if not exists sku_name text;

comment on column public.sales_bill_lines.sku_name is
  'The product name AdaPOS printed on this line. THEIR name, beside their '
  'code in sku_text — not a second copy of products.name, which is ours. '
  'What makes an unmatched code addable by a person. 103.';

-- ── the import, with the name kept ────────────────────────────────────────
--
-- The body below was read out of pg_get_functiondef and TWO LINES changed:
-- the insert's column list and the recordset's shape. Nothing else is
-- touched. 080 is the record of what happens when a function body is
-- retyped from memory — nine columns against a table that had two, and a
-- KA who could not receive anything.
do $$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('import_sales_bills', '103');
  end if;
end $$;

CREATE OR REPLACE FUNCTION public.import_sales_bills(p_branch uuid, p_import uuid, p_bills jsonb)
 RETURNS TABLE(bills_inserted integer, bills_updated integer, lines_written integer, payments_written integer, units_out bigint, moved_stock boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- fn-version: 103
declare
  v_existing integer;
  v_total    integer;
  v_lines    integer;
  v_pays     integer;
  v_wh       uuid;
  v_units    bigint := 0;
begin
  if not public.has_capability('sales.import') then
    raise exception 'you do not have permission to import sales';
  end if;
  if not public.can_access_branch(p_branch) then
    raise exception 'that branch is not yours to import for';
  end if;
  if jsonb_typeof(p_bills) <> 'array' then
    raise exception 'the payload must be an array of bills';
  end if;

  -- The other half of the rule. A hand-keyed branch's stock is moved by the
  -- units-sold screen; importing a file as well would move it twice.
  if not public.branch_is_pos_fed(p_branch) then
    raise exception 'this branch is keyed in by hand, not imported'
      using hint = 'Record its sales on the daily entry screen. A branch '
                   'becomes POS-fed when its POS branch code is confirmed on '
                   'a first import.';
  end if;

  drop table if exists _in;
  drop table if exists _ids;

  create temp table _in (
    bill_number     text primary key,
    bill_date       date,
    net_amount      numeric,
    gross_amount    numeric,
    discount_amount numeric,
    discount_pct    numeric,
    payment_method  text,
    lines           jsonb,
    payments        jsonb
  ) on commit drop;

  insert into _in
  select * from jsonb_to_recordset(p_bills) as x(
    bill_number text, bill_date date, net_amount numeric, gross_amount numeric,
    discount_amount numeric, discount_pct numeric, payment_method text,
    lines jsonb, payments jsonb);

  select count(*) into v_total from _in;
  if v_total = 0 then
    raise exception 'there are no bills in that file';
  end if;

  select count(*) into v_existing
    from sales_bills b join _in i on i.bill_number = b.bill_number
   where b.branch_id = p_branch;

  insert into sales_bills (branch_id, bill_number, bill_date, net_amount,
                           gross_amount, discount_amount, discount_pct,
                           payment_method, import_id, updated_at)
  select p_branch, i.bill_number, i.bill_date, i.net_amount, i.gross_amount,
         i.discount_amount, i.discount_pct, i.payment_method, p_import, now()
    from _in i
  on conflict (branch_id, bill_number) do update
    set bill_date       = excluded.bill_date,
        net_amount      = excluded.net_amount,
        gross_amount    = excluded.gross_amount,
        discount_amount = excluded.discount_amount,
        discount_pct    = excluded.discount_pct,
        payment_method  = excluded.payment_method,
        import_id       = excluded.import_id,
        updated_at      = now();

  create temp table _ids on commit drop as
  select b.id, b.bill_number
    from sales_bills b join _in i on i.bill_number = b.bill_number
   where b.branch_id = p_branch;

  -- Which warehouse this branch's stock lives in. A consignment branch has
  -- none: the partner holds the stock, so the bills are recorded and nothing
  -- moves.
  select w.id into v_wh from warehouses w
   where w.branch_id = p_branch and w.is_default and w.in_scope
   limit 1;

  -- ── reverse what a previous import of these same bills did ──────────────
  -- Not a delta: the old movements are undone and removed, then written
  -- afresh. A history of corrections nobody can read is worse than no history.
  if v_wh is not null then
    insert into stock_levels (product_id, warehouse_id, branch_id, quantity, updated_at)
    select m.product_id, v_wh, p_branch, -sum(m.quantity), now()
      from stock_movements m
     where m.sales_bill_id in (select id from _ids)
     group by m.product_id
    on conflict (product_id, warehouse_id) do update
      set quantity = stock_levels.quantity + excluded.quantity,
          updated_at = now();

    delete from stock_movements where sales_bill_id in (select id from _ids);
  end if;

  delete from sales_bill_lines    where bill_id in (select id from _ids);
  delete from sales_bill_payments where bill_id in (select id from _ids);

  insert into sales_bill_lines (bill_id, product_id, sku_text, sku_name, quantity, net_amount, unit_price, line_no)
  select d.id, p.id, l.sku_text, l.sku_name, l.quantity, l.net_amount, l.unit_price, l.ord
    from _in i
    join _ids d on d.bill_number = i.bill_number
    cross join lateral rows from (
      jsonb_to_recordset(i.lines)
        as (sku_text text, sku_name text, quantity integer, net_amount numeric, unit_price numeric)
    ) with ordinality as l(sku_text, sku_name, quantity, net_amount, unit_price, ord)
    left join products p on p.sku = l.sku_text;
  get diagnostics v_lines = row_count;

  insert into sales_bill_payments (bill_id, method, bank, reference, amount, line_no)
  select d.id, y.method, y.bank, y.reference, y.amount, y.ord
    from _in i
    join _ids d on d.bill_number = i.bill_number
    cross join lateral rows from (
      jsonb_to_recordset(i.payments) as (method text, bank text, reference text, amount numeric)
    ) with ordinality as y(method, bank, reference, amount, ord);
  get diagnostics v_pays = row_count;

  -- ── the movements ───────────────────────────────────────────────────────
  if v_wh is not null then
    -- One per line, carrying the bill, so the ledger reads back to a receipt.
    -- A line whose code matched no product cannot move stock and is skipped;
    -- the unmatched codes are already reported on the import.
    insert into stock_movements
      (product_id, branch_id, warehouse_id, movement_type, quantity,
       reference, notes, created_by, sales_bill_id, created_at)
    select l.product_id, p_branch, v_wh, 'out', -l.quantity,
           b.bill_number, 'POS sale', public.current_profile_id(), b.id,
           -- Dated to the BILL, not to now: an import run in October must not
           -- put September's sales into October on the movement chain.
           b.bill_date::timestamptz + time '12:00'
      from sales_bill_lines l
      join sales_bills b on b.id = l.bill_id
     where l.bill_id in (select id from _ids)
       and l.product_id is not null
       and l.quantity <> 0;

    insert into stock_levels (product_id, warehouse_id, branch_id, quantity, updated_at)
    select l.product_id, v_wh, p_branch, -sum(l.quantity), now()
      from sales_bill_lines l
     where l.bill_id in (select id from _ids)
       and l.product_id is not null
     group by l.product_id
    on conflict (product_id, warehouse_id) do update
      set quantity = stock_levels.quantity + excluded.quantity,
          updated_at = now();

    select coalesce(sum(l.quantity), 0) into v_units
      from sales_bill_lines l
     where l.bill_id in (select id from _ids) and l.product_id is not null;
  end if;

  return query select v_total - v_existing, v_existing, v_lines, v_pays,
                      v_units, (v_wh is not null);
end $function$;

-- ── a product arriving adopts its past sales ──────────────────────────────
--
-- 066 version marker, added when 104 extended this to move stock as well.
-- Without it, re-applying 103 after 104 would silently restore this body —
-- products would still adopt their past sales, and would silently STOP
-- taking them off stock. Nothing would error and no object would be
-- missing; the stock figures would just start drifting again.
do $$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('adopt_past_sales_lines', '103');
  end if;
end $$;

create or replace function public.adopt_past_sales_lines()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_n int;
begin
  -- fn-version: 103
  update sales_bill_lines
     set product_id = new.id
   where product_id is null
     and sku_text = new.sku;
  get diagnostics v_n = row_count;
  if v_n > 0 then
    raise notice 'adopted % past sales line(s) for %', v_n, new.sku;
  end if;
  return new;
end
$$;

comment on function public.adopt_past_sales_lines is
  'When a product is created, or its code changes, every sales line already '
  'imported under that code points at it. Past sales then show the real '
  'name and shelf group. Does NOT create the stock movements those sales '
  'never made. 103.';

drop trigger if exists products_adopt_past_sales on public.products;
create trigger products_adopt_past_sales
  after insert or update of sku on public.products
  for each row execute function public.adopt_past_sales_lines();

-- ── what is still unmatched, for the Import screen ────────────────────────
--
-- security_invoker, so it reads as the caller and `sales_bills`'s own
-- policy still decides which branches are visible. 085 exists because
-- fifteen views did not.
drop view if exists public.unmatched_sales_skus;
create view public.unmatched_sales_skus
with (security_invoker = true) as
select l.sku_text,
       -- The most recent name AdaPOS used for this code. They rename
       -- things; the newest is the one a person will recognise.
       (array_agg(l.sku_name order by b.bill_date desc)
          filter (where l.sku_name is not null))[1]  as sku_name,
       b.branch_id,
       count(*)                                      as lines,
       sum(l.quantity)                               as units,
       sum(l.net_amount)                             as amount,
       min(b.bill_date)                              as first_seen,
       max(b.bill_date)                              as last_seen
  from sales_bill_lines l
  join sales_bills b on b.id = l.bill_id
 where l.product_id is null
 group by l.sku_text, b.branch_id;

comment on view public.unmatched_sales_skus is
  'Codes that have arrived on a bill and are not in the product list, with '
  'the name AdaPOS gave them and what they have sold. Empties itself as '
  'products are added — the trigger sets product_id. 103.';

commit;

-- ── STEP 2 — verify ───────────────────────────────────────────────────────
do $$
declare
  v_b uuid; v_bill uuid; v_prod uuid; v_n int; v_name text;
begin
  raise notice '% | sales_bill_lines.sku_name exists',
    exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='sales_bill_lines'
               and column_name='sku_name');

  raise notice '% | import_sales_bills carries its 103 marker',
    (select pg_get_functiondef(oid) like '%fn-version: 103%'
       from pg_proc where proname = 'import_sales_bills');

  raise notice '% | the unmatched view reads as the caller',
    coalesce(array_to_string((select reloptions from pg_class
      where oid = 'public.unmatched_sales_skus'::regclass), ','), '')
      like '%security_invoker=true%';

  -- ── a line with no product, and what happens when one arrives ─────────
  select id into v_b from branches where name = 'Talat Noi';
  if v_b is null then raise notice 'SKIPPED | no Talat Noi'; return; end if;

  delete from sales_bills where bill_number = 'PROBE-103';
  insert into sales_bills (branch_id, bill_date, bill_number,
                           gross_amount, discount_amount, net_amount)
  values (v_b, business_today(), 'PROBE-103', 999, 0, 999)
  returning id into v_bill;
  insert into sales_bill_lines (bill_id, product_id, sku_text, sku_name,
                                quantity, net_amount, unit_price, line_no)
  values (v_bill, null, 'PROBE-103-SKU', 'Probe Product From AdaPOS',
          3, 999, 333, 1);

  select count(*) into v_n from unmatched_sales_skus
   where sku_text = 'PROBE-103-SKU';
  raise notice '% | an unknown code appears in the unmatched view (%)', v_n = 1, v_n;

  select sku_name into v_name from unmatched_sales_skus where sku_text = 'PROBE-103-SKU';
  raise notice '% | …carrying the name AdaPOS gave it (%)',
    v_name = 'Probe Product From AdaPOS', coalesce(v_name, 'NULL');

  -- Now add the product. The TRIGGER should adopt the line.
  delete from products where sku = 'PROBE-103-SKU';
  insert into products (sku, name, type, active)
  values ('PROBE-103-SKU', 'Probe Product, Our Name', 'fg', true)
  returning id into v_prod;

  select count(*) into v_n from sales_bill_lines
   where sku_text = 'PROBE-103-SKU' and product_id = v_prod;
  raise notice '% | adding the product adopted the past line (%)', v_n = 1, v_n;

  select count(*) into v_n from unmatched_sales_skus where sku_text = 'PROBE-103-SKU';
  raise notice '% | …and it has left the unmatched list (%)', v_n = 0, v_n;

  -- And the past sale now reads under OUR name, not theirs.
  select product_name into v_name from sales_product_rows
   where sku_text = 'PROBE-103-SKU' limit 1;
  raise notice '% | the earlier sale now shows our name (%)',
    v_name = 'Probe Product, Our Name', coalesce(v_name, 'NULL');

  -- The money never moved. That is the whole point of keeping the line.
  select sum(net_amount) into v_n from sales_bill_lines where bill_id = v_bill;
  raise notice '% | and the money is unchanged throughout (%)', v_n = 999, v_n;

  delete from sales_bill_lines where bill_id = v_bill;
  delete from sales_bills where id = v_bill;
  delete from products where sku = 'PROBE-103-SKU';
  select count(*) into v_n from sales_bills where bill_number = 'PROBE-103';
  raise notice '% | the verify block left nothing behind (%)', v_n = 0, v_n;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   drop view if exists public.unmatched_sales_skus;
--   drop trigger if exists products_adopt_past_sales on public.products;
--   drop function if exists public.adopt_past_sales_lines();
--   …restore import_sales_bills without sku_name, then:
--   alter table public.sales_bill_lines drop column if exists sku_name;
