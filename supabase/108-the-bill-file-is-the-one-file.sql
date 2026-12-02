-- ═══════════════════════════════════════════════════════════════════════════
-- 108 — the bill report is the one file
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 107   (products.adapos_seen_at, products_not_in_adapos)
--
-- `รายงาน - ยอดขายตามบิล` carries everything: the day's sales, the bill
-- count, what sold, the discounts, the payment method, and the product
-- names and prices. A KA uploads that and nothing else.
--
-- So the product list keeps itself in step from the bill file, and this
-- migration gives the three reads that needs.
--
-- ── A DISCOUNT MUST NEVER BECOME THE LIST PRICE ───────────────────────────
--
-- The question that decides whether a price can be taken off a bill line at
-- all: is `unit_price` the list price, or what the customer actually paid?
--
-- **Measured on the real imported bills, not assumed.** `FG2-BHM75-CLR` is
-- 720.00 on a bill with a 5% discount AND 720.00 on a bill with none.
-- `FG1-ABPF100-B-ST` is 990.00 on both. The line's `net_amount` is
-- `quantity x unit_price` — 720.00 on a bill whose own net is 684.00.
--
-- So AdaPOS discounts the BILL, never the line: `sales_bills.discount_amount`
-- and `discount_pct` carry it, which is exactly why
-- `sales_bill_lines_valued` has to apportion `bill_discount_share` to value
-- a line. A line's `unit_price` is the list price and always was.
--
-- That makes taking a price from a bill line safe. It is still done from an
-- UNDISCOUNTED bill by preference, and the view says which kind it used, for
-- two reasons: the measurement above is about today's AdaPOS and a POS
-- configuration can change, and a price shown to somebody with "from a bill
-- that had no discount" beside it is a price they can check. Belt and
-- braces where the cost of being wrong is a wrong price on every future
-- report.
--
-- ── THE REVIEW LIST WAS TOO BLUNT ─────────────────────────────────────────
--
-- 107's `products_not_in_adapos` asked "has ANY AdaPOS file ever carried
-- this". That is the wrong question for a list with a switch-off beside it:
-- a product sighted only on bills is not unknown merely because it has not
-- sold lately, and a database holding three weeks of bills cannot tell a
-- discontinued product from a slow one.
--
-- `products_to_review` replaces it — a DIFFERENT NAME because it answers a
-- different question, and this project has been bitten by one name meaning
-- two things. It reports when each product was last seen, on a bill or in a
-- stock file, and refuses to offer the switch-off:
--
--   · for anything seen in the last 90 days, and
--   · for everything, until 90 days of bills have actually been imported.
--
-- The second is the one that matters on 2 December: production holds weeks
-- of bills, not months, so nothing is switchable yet and the screen says why
-- rather than offering a button that would be wrong.

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
begin
  if to_regclass('public.sales_bill_lines') is null then
    raise exception 'sales_bill_lines is missing — 108 reads the bill file.';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema='public' and table_name='products'
                    and column_name='adapos_seen_at') then
    raise exception '107 has not been applied here.';
  end if;
end $$;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

-- ── how much bill history there is ────────────────────────────────────────
create or replace view public.bill_history_span
with (security_invoker = true) as
select
  min(bill_date)                                        as first_bill,
  max(bill_date)                                        as last_bill,
  coalesce(max(bill_date) - min(bill_date), 0)          as days_spanned,
  coalesce(max(bill_date) - min(bill_date), 0) >= 90    as ninety_days_in
from sales_bills;

comment on view public.bill_history_span is
  'How many days of bills have been imported, at all. Until this spans 90 '
  'days nothing may be switched off for being unsold: three weeks of bills '
  'cannot tell a discontinued product from a slow one. 108.';

-- ── the price a bill says a product sells for ─────────────────────────────
--
-- One row per code. `distinct on` takes the most recent line, preferring a
-- bill with NO discount — see the header for why that preference is belt
-- and braces rather than the load-bearing part.
create or replace view public.product_price_from_bills
with (security_invoker = true) as
select distinct on (upper(l.sku_text))
  upper(l.sku_text)                   as sku,
  l.unit_price                        as price,
  b.bill_date                         as from_bill_date,
  coalesce(b.discount_amount, 0) = 0  as from_undiscounted_bill
from sales_bill_lines l
join sales_bills b on b.id = l.bill_id
where l.unit_price is not null
  and l.unit_price > 0
order by upper(l.sku_text),
         -- undiscounted first, then most recent
         (coalesce(b.discount_amount, 0) = 0) desc,
         b.bill_date desc,
         l.id desc;

comment on view public.product_price_from_bills is
  'What the bills say a code sells for: the most recent unit_price, from an '
  'UNDISCOUNTED bill where one exists. AdaPOS discounts the bill and never '
  'the line — measured — so unit_price is the list price; the preference and '
  'the from_undiscounted_bill flag exist so a price can be checked rather '
  'than trusted. 108.';

-- ── where AdaPOS and we disagree about a NAME ─────────────────────────────
--
-- Only products we already have. An unknown CODE is a different job, with
-- its own card.
create or replace view public.bill_name_differences
with (security_invoker = true) as
with latest as (
  select distinct on (l.product_id)
    l.product_id, l.sku_name, b.bill_date
  from sales_bill_lines l
  join sales_bills b on b.id = l.bill_id
  where l.product_id is not null
    and l.sku_name is not null
    and btrim(l.sku_name) <> ''
  order by l.product_id, b.bill_date desc, l.id desc
)
select
  p.id        as product_id,
  p.sku,
  p.name      as our_name,
  t.sku_name  as adapos_name,
  t.bill_date as last_seen_on,
  p.source
from latest t
join products p on p.id = t.product_id
-- Exact text. Comparing case-insensitively would hide exactly the
-- difference somebody wants to see and decide about.
where p.name <> t.sku_name
  and p.active;

comment on view public.bill_name_differences is
  'Products we already have, where the name AdaPOS put on the most recent '
  'bill differs from ours. AdaPOS is the master (107), so these are ours to '
  'correct — shown with both names and never applied without a press. 108.';

-- ── the review list, with dates and a brake ───────────────────────────────
drop view if exists public.products_not_in_adapos;

create or replace view public.products_to_review
with (security_invoker = true) as
with seen as (
  select
    p.id,
    -- Last time a bill carried this product, by key OR by code: an
    -- unadopted code is still a code AdaPOS sent.
    (select max(b.bill_date)
       from sales_bill_lines l
       join sales_bills b on b.id = l.bill_id
      where l.product_id = p.id or upper(l.sku_text) = upper(p.sku)
    ) as last_bill_date,
    p.adapos_seen_at::date as last_stock_file_date
  from products p
  where p.active
)
select
  p.id,
  p.sku,
  p.name,
  p.type,
  p.selling_price,
  p.source,
  s.last_bill_date,
  s.last_stock_file_date,
  greatest(
    coalesce(s.last_bill_date, '1900-01-01'::date),
    coalesce(s.last_stock_file_date, '1900-01-01'::date)
  ) = '1900-01-01'::date                        as never_seen,
  exists (select 1 from countable_products c
           where upper(c.sku) = upper(p.sku))   as on_count_list,
  case
    when p.type = 'consumable'
      or exists (select 1 from countable_products c
                  where upper(c.sku) = upper(p.sku))
    then 'consumable'
    else 'other'
  end as grouping,
  -- The brake. Three conditions, all of which must hold.
  (
    -- …it is not a consumable of ours
    not (p.type = 'consumable'
         or exists (select 1 from countable_products c
                     where upper(c.sku) = upper(p.sku)))
    -- …no AdaPOS file has carried it for 90 days
    and coalesce(s.last_bill_date, '1900-01-01'::date) < public.business_today() - 90
    and coalesce(s.last_stock_file_date, '1900-01-01'::date) < public.business_today() - 90
    -- …and there ARE 90 days of bills to have been absent from
    and (select ninety_days_in from bill_history_span)
  ) as may_switch_off
from products p
join seen s on s.id = p.id
-- Only products that are actually candidates. A product sold last week
-- belongs on no list with a switch-off button on it.
where coalesce(s.last_bill_date, '1900-01-01'::date) < public.business_today() - 90
  and coalesce(s.last_stock_file_date, '1900-01-01'::date) < public.business_today() - 90;

comment on view public.products_to_review is
  'Active products that no AdaPOS file has carried for 90 days, with the '
  'date each was last seen on a bill or in a stock file. `may_switch_off` is '
  'false for a consumable, for anything seen recently, and for EVERYTHING '
  'until 90 days of bills have been imported — three weeks of bills cannot '
  'tell a discontinued product from a slow one. Replaces 107''s '
  'products_not_in_adapos, which asked the blunter question. 108.';

commit;

-- ── STEP 2 — verify ───────────────────────────────────────────────────────
do $$
declare
  v_id uuid; v_n int; v_span int; v_ok boolean; v_price numeric;
  v_undis boolean; v_grp text; v_may boolean;
begin
  -- ── the views exist, and read as the reader ───────────────────────────
  foreach v_grp in array array['bill_history_span', 'product_price_from_bills',
                               'bill_name_differences', 'products_to_review']
  loop
    raise notice '% | % exists and is security_invoker', (
      to_regclass('public.' || v_grp) is not null
      and (select coalesce(c.reloptions::text, '') like '%security_invoker=true%'
             from pg_class c where c.oid = ('public.' || v_grp)::regclass)
    ), v_grp;
  end loop;

  raise notice '% | 107''s blunter view is gone, not left to disagree',
    to_regclass('public.products_not_in_adapos') is null;

  -- ── a discount never becomes the list price ───────────────────────────
  -- The assertion this migration exists for. Asserted against the REAL
  -- imported bills rather than a fixture, because the claim is about what
  -- AdaPOS writes.
  select days_spanned, ninety_days_in into v_span, v_ok from bill_history_span;
  raise notice 'INFO    | % days of bills imported; 90 days reached: %',
    v_span, v_ok;

  select count(*) into v_n from sales_bills where coalesce(discount_amount, 0) > 0;
  if v_n = 0 then
    raise notice 'SKIPPED | no discounted bill here to test the price rule against';
  else
    -- A code that appears on BOTH a discounted and an undiscounted bill
    -- must get the same unit price from either.
    select count(*) into v_n from (
      select upper(l.sku_text) sku,
             count(distinct l.unit_price) prices
        from sales_bill_lines l
        join sales_bills b on b.id = l.bill_id
       where exists (select 1 from sales_bill_lines l2
                      join sales_bills b2 on b2.id = l2.bill_id
                     where upper(l2.sku_text) = upper(l.sku_text)
                       and coalesce(b2.discount_amount, 0) > 0)
         and exists (select 1 from sales_bill_lines l3
                      join sales_bills b3 on b3.id = l3.bill_id
                     where upper(l3.sku_text) = upper(l.sku_text)
                       and coalesce(b3.discount_amount, 0) = 0)
       group by 1 having count(distinct l.unit_price) > 1) x;
    raise notice '% | a code priced the same on discounted and clean bills (% differ)',
      v_n = 0, v_n;

    -- And the view prefers a clean bill where there is one.
    select count(*) into v_n from product_price_from_bills
     where not from_undiscounted_bill
       and sku in (select upper(l.sku_text) from sales_bill_lines l
                    join sales_bills b on b.id = l.bill_id
                   where coalesce(b.discount_amount, 0) = 0);
    raise notice '% | …and the view never takes a discounted bill when a clean one exists (%)',
      v_n = 0, v_n;
  end if;

  select count(*) into v_n from product_price_from_bills;
  raise notice 'INFO    | % code(s) have a price from the bills', v_n;

  -- ── the 90-day brake ──────────────────────────────────────────────────
  delete from products where sku like 'PROBE-108%';
  insert into products (sku, name, type, active, source)
  values ('PROBE-108-STALE', 'Probe 108 stale', 'fg', true, 'manual')
  returning id into v_id;

  select may_switch_off into v_may from products_to_review where id = v_id;
  raise notice '% | a never-seen product is on the review list', v_may is not null;
  if v_ok then
    raise notice '% | …and may be switched off, because 90 days of bills are in',
      v_may;
  else
    -- The live case on production today, and the one worth proving.
    raise notice '% | …and may NOT be switched off: under 90 days of bills',
      v_may = false;
  end if;

  -- Seen yesterday → off the list entirely.
  update products set adapos_seen_at = now() - interval '1 day' where id = v_id;
  select count(*) into v_n from products_to_review where id = v_id;
  raise notice '% | a product seen yesterday is not on the list at all (%)',
    v_n = 0, v_n;

  -- Seen 200 days ago → back on, and the date is reported.
  update products set adapos_seen_at = now() - interval '200 days' where id = v_id;
  select count(*), max(last_stock_file_date) into v_n, v_grp
    from products_to_review where id = v_id;
  raise notice '% | seen 200 days ago, it is back with its date (%)',
    v_n = 1, coalesce(v_grp, 'none');

  -- A consumable is never switchable, whatever the dates say.
  update products set type = 'consumable' where id = v_id;
  select may_switch_off into v_may from products_to_review where id = v_id;
  raise notice '% | a consumable is never switchable', v_may = false;

  delete from products where id = v_id;
  select count(*) into v_n from products where sku like 'PROBE-108%';
  raise notice '% | the verify block left nothing behind (%)', v_n = 0, v_n;

  select count(*) into v_n from products_to_review;
  raise notice 'INFO    | % product(s) on the review list', v_n;
  select count(*) into v_n from products_to_review where may_switch_off;
  raise notice 'INFO    | % of them may be switched off today', v_n;
  select count(*) into v_n from bill_name_differences;
  raise notice 'INFO    | % product(s) whose AdaPOS bill name differs from ours', v_n;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   drop view if exists public.products_to_review;
--   drop view if exists public.bill_name_differences;
--   drop view if exists public.product_price_from_bills;
--   drop view if exists public.bill_history_span;
--   …and re-create products_not_in_adapos from 107.
