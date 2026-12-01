-- ═══════════════════════════════════════════════════════════════════════════
-- 106 — the shops with no AdaPOS file key their day in one place
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 069   (daily_sales_value, and commission reading it)
--
-- Five shops have no till of ours: Ecotopia, Gaysorn, Lofteyes, Siam
-- Discovery and Vanich House. Their KAs key the day by hand, and today that
-- means two screens — the money on Daily sales, the units on Sales by
-- product — with a third, Bill by country, beside them. One page replaces
-- the first two.
--
-- ── WHAT THIS DELIBERATELY DOES NOT TOUCH ─────────────────────────────────
--
-- **`commission_inputs` is not changed by this migration at all.** That is
-- the requirement, and it is met by construction rather than by care:
-- nothing below alters a table or column that function reads, and the
-- function itself is not replaced. The money this page keys goes into
-- `daily_sales_value.total_sales`, which is exactly where the Daily sales
-- money card already put it, so a figure keyed on the new page and the same
-- figure keyed on the old one are the same row.
--
-- ── WHY NPD SALES ARE NOT sales_posting_lines ─────────────────────────────
--
-- The obvious move is to write the NPD lines into `sales_posting_lines`,
-- which already holds product and units for a hand-keyed shop. It is wrong,
-- and quietly:
--
-- `sales_posting_lines` means **every unit the shop sold that day**.
-- `commission_inputs` reads it as exactly that — units x selling price, as
-- the estimate it falls back to when no money was keyed. NPD sales are a
-- SUBSET: three products out of forty. Putting them in the same table makes
-- a row whose meaning depends on which screen wrote it, and the estimate
-- would silently become "the NPD part of the day" while still being
-- labelled revenue.
--
-- That is the `delivery_shortages` defect in a new place — two meanings
-- under one name, with nothing able to say which a row is. So NPD sales get
-- their own table, where the name says what the number is.
--
-- The cost is real and worth stating: a shop's NPD units and its all-units
-- postings can disagree, because they are two keyed facts about the same
-- day. They are not reconciled here. NPD is a subset of total sales and
-- `npd_daily_sales.sales_amount` is checked against the day's total, which
-- is the one relationship that must hold.
--
-- ── TOTAL BILLS ───────────────────────────────────────────────────────────
--
-- `save_daily_entry` already says, in its own return value, that a
-- hand-keyed shop "has no independent bill count to reconcile against, so
-- its split is the count" — the Bill-by-country rows ARE the bill count
-- today.
--
-- A keyed `total_bills` is therefore a SECOND answer to a question that
-- already has one, which this project's rule forbids. It is accepted here
-- because the two are not the same observation: the country split is what
-- the KA could attribute, and the total is how many sales there were. They
-- can legitimately differ — a bill the KA could not place a country on is
-- in the total and not in the split.
--
-- So the total is stored, the split is left alone, and **the page shows
-- both with the difference** rather than letting one overwrite the other.
-- Nothing derives one from the other.

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
begin
  if to_regclass('public.daily_sales_value') is null then
    raise exception '069 has not been applied here: daily_sales_value is missing.';
  end if;
  if to_regprocedure('public.business_today()') is null then
    raise exception 'business_today() is missing — this database is not the '
      'shape 106 was written against.';
  end if;
end $$;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

-- ── how many sales there were ─────────────────────────────────────────────
alter table public.daily_sales_value
  add column if not exists total_bills integer;

do $$ begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.daily_sales_value'::regclass
                    and conname = 'daily_sales_value_bills_not_negative') then
    alter table public.daily_sales_value
      add constraint daily_sales_value_bills_not_negative
      check (total_bills is null or total_bills >= 0);
  end if;
end $$;

comment on column public.daily_sales_value.total_bills is
  'How many sales the shop made that day, keyed by the KA at a shop with no '
  'till of ours. NULL means not keyed, which is different from 0 — zero is a '
  'day that took nothing. NOT derived from bill_nationalities and never '
  'overwritten by it: the split is what could be attributed to a country, '
  'this is how many there were, and the two can legitimately differ. 106.';

-- ── NPD sales, which are a SUBSET of the day ──────────────────────────────
create table if not exists public.npd_daily_sales (
  id            uuid primary key default gen_random_uuid(),
  branch_id     uuid not null references branches(id) on delete restrict,
  entry_date    date not null,
  product_id    uuid not null references products(id) on delete restrict,
  units_sold    integer not null,
  sales_amount  numeric not null,
  recorded_by   uuid references profiles(id) on delete restrict,
  recorded_at   timestamptz not null default now(),
  constraint npd_daily_sales_one_per_product unique (branch_id, entry_date, product_id),
  constraint npd_daily_sales_units_not_negative check (units_sold >= 0),
  constraint npd_daily_sales_amount_not_negative check (sales_amount >= 0),
  -- Same rule as daily_sales_value: a day that has not happened cannot have
  -- been observed.
  constraint npd_daily_sales_not_in_the_future check (entry_date <= business_today())
);

comment on table public.npd_daily_sales is
  'What a new product sold on one day at one shop, keyed by hand. A SUBSET '
  'of that day total_sales — never the whole day, and deliberately not in '
  'sales_posting_lines, which means every unit the shop sold and is read as '
  'that by commission_inputs. 106.';

-- RESTRICT on product_id, not CASCADE: deleting a product must not silently
-- erase what it sold. 058/059's rule, applied to a new table rather than
-- rediscovered later.

alter table public.npd_daily_sales enable row level security;

drop policy if exists "read npd_daily_sales" on public.npd_daily_sales;
create policy "read npd_daily_sales" on public.npd_daily_sales
  for select to authenticated
  using (public.can_access_branch(branch_id));

-- Three policies, not FOR ALL. `ALL` bundles SELECT with the writes and,
-- with no WITH CHECK, silently reuses USING as the check — 042's defect.
drop policy if exists "write npd_daily_sales" on public.npd_daily_sales;
drop policy if exists "insert npd_daily_sales" on public.npd_daily_sales;
create policy "insert npd_daily_sales" on public.npd_daily_sales
  for insert to authenticated
  with check (public.has_capability('sales.manual') and public.can_access_branch(branch_id));
drop policy if exists "update npd_daily_sales" on public.npd_daily_sales;
create policy "update npd_daily_sales" on public.npd_daily_sales
  for update to authenticated
  using (public.has_capability('sales.manual') and public.can_access_branch(branch_id))
  with check (public.has_capability('sales.manual') and public.can_access_branch(branch_id));
drop policy if exists "delete npd_daily_sales" on public.npd_daily_sales;
create policy "delete npd_daily_sales" on public.npd_daily_sales
  for delete to authenticated
  using (public.has_capability('sales.manual') and public.can_access_branch(branch_id));

create index if not exists npd_daily_sales_branch_date
  on public.npd_daily_sales (branch_id, entry_date);

-- ── saving the day ────────────────────────────────────────────────────────
do $$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('save_keyed_sales_day', '106');
  end if;
end $$;

create or replace function public.save_keyed_sales_day(
  p_branch       uuid,
  p_date         date,
  p_total_sales  numeric,
  p_total_bills  integer,
  p_npd          jsonb default '[]'::jsonb
)
returns table (
  money_saved   boolean,
  bills_saved   boolean,
  npd_rows      integer,
  npd_amount    numeric,
  npd_units     bigint,
  split_bills   integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  -- fn-version: 106
  v_pos boolean; v_window integer; v_npd_amount numeric := 0; v_rows integer := 0;
  v_split integer;
begin
  if not public.can_access_branch(p_branch) then
    raise exception 'that branch is not yours';
  end if;

  select (pos_branch_code is not null) into v_pos from branches where id = p_branch;
  if v_pos is null then raise exception 'branch not found'; end if;
  -- The same refusal save_daily_entry gives, and for the same reason: a
  -- shop with a till takes its money from the import, and a second answer
  -- is free to drift from the first. A refusal teaches; ignoring the field
  -- does not.
  if v_pos then
    raise exception 'this shop takes its sales from the POS import'
      using hint = 'This page is for a shop with no AdaPOS file.';
  end if;

  if not public.has_capability('sales.manual') then
    raise exception 'you do not have permission to record sales';
  end if;

  v_window := public.units_entry_window();
  if p_date > public.business_today() then
    raise exception 'that date has not happened yet';
  end if;
  if p_date < public.business_today() - v_window then
    raise exception 'that date is more than % days ago', v_window;
  end if;

  -- ── NPD must fit inside the day ───────────────────────────────────────
  select coalesce(sum((x->>'sales_amount')::numeric), 0) into v_npd_amount
    from jsonb_array_elements(p_npd) x;
  if p_total_sales is not null and v_npd_amount > p_total_sales then
    raise exception 'the new-product sales (%) are more than the day total (%)',
      v_npd_amount, p_total_sales
      using hint = 'New-product sales are part of the day, not on top of it.';
  end if;

  -- ── the money and the count ───────────────────────────────────────────
  --
  -- `vip_sales` is NOT in this statement. The column is NOT NULL and this
  -- page has no VIP field, so naming it would mean writing 0 — which on a
  -- day somebody had already recorded VIP against would silently erase it.
  -- Left out of the UPDATE, an existing value stands; the INSERT supplies
  -- the 0 the column requires for a brand-new row.
  if p_total_sales is not null or p_total_bills is not null then
    insert into daily_sales_value
      (branch_id, entry_date, total_sales, vip_sales, total_bills, recorded_by)
    values (p_branch, p_date, coalesce(p_total_sales, 0), 0, p_total_bills, auth.uid())
    on conflict (branch_id, entry_date) do update
      set total_sales = coalesce(p_total_sales, daily_sales_value.total_sales),
          total_bills = coalesce(p_total_bills, daily_sales_value.total_bills),
          recorded_by = auth.uid(),
          recorded_at = now();
  end if;

  -- ── the new products ──────────────────────────────────────────────────
  if jsonb_array_length(p_npd) > 0 then
    insert into npd_daily_sales
      (branch_id, entry_date, product_id, units_sold, sales_amount, recorded_by)
    select p_branch, p_date, (x->>'product_id')::uuid,
           (x->>'units_sold')::integer, (x->>'sales_amount')::numeric, auth.uid()
      from jsonb_array_elements(p_npd) x
    on conflict (branch_id, entry_date, product_id) do update
      set units_sold = excluded.units_sold,
          sales_amount = excluded.sales_amount,
          recorded_by = excluded.recorded_by,
          recorded_at = now();
    get diagnostics v_rows = row_count;
  end if;

  -- What Bill by country adds up to, REPORTED rather than reconciled. The
  -- screen shows both; nothing here makes one of them win.
  select coalesce(sum(bills), 0) into v_split
    from bill_nationalities where branch_id = p_branch and entry_date = p_date;

  return query
  select (p_total_sales is not null),
         (p_total_bills is not null),
         v_rows,
         coalesce((select sum(n.sales_amount) from npd_daily_sales n
                    where n.branch_id = p_branch and n.entry_date = p_date), 0),
         coalesce((select sum(n.units_sold)::bigint from npd_daily_sales n
                    where n.branch_id = p_branch and n.entry_date = p_date), 0::bigint),
         v_split;
end
$$;

comment on function public.save_keyed_sales_day is
  'One day at a shop with no till of ours: the money taken, how many sales, '
  'and what each new product sold. Writes daily_sales_value — the same row '
  'the Daily sales money card wrote — so commission reads exactly what it '
  'read before. Never touches vip_sales. 106.';

revoke all on function public.save_keyed_sales_day(uuid, date, numeric, integer, jsonb) from public;
grant execute on function public.save_keyed_sales_day(uuid, date, numeric, integer, jsonb) to authenticated;

commit;

-- ── STEP 2 — verify ───────────────────────────────────────────────────────
do $$
declare
  v_shop uuid; v_pos uuid; v_actor uuid; v_prod uuid; v_n int;
  v_before jsonb; v_after jsonb; v_vip numeric; v_tot numeric; v_bills int;
  v_pool_before numeric; v_pool_after numeric; v_month date;
begin
  raise notice '% | daily_sales_value.total_bills exists',
    exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='daily_sales_value'
               and column_name='total_bills');
  raise notice '% | …and is OPTIONAL, so unkeyed and zero stay different',
    (select is_nullable = 'YES' from information_schema.columns
      where table_schema='public' and table_name='daily_sales_value'
        and column_name='total_bills');

  raise notice '% | npd_daily_sales exists', to_regclass('public.npd_daily_sales') is not null;
  raise notice '% | …with RLS on',
    (select relrowsecurity from pg_class where oid = 'public.npd_daily_sales'::regclass);
  select count(*) into v_n from pg_policies
   where schemaname='public' and tablename='npd_daily_sales';
  raise notice '% | …and four policies, none of them FOR ALL (%)', v_n = 4, v_n;
  raise notice '% | …no policy is FOR ALL',
    not exists (select 1 from pg_policies where schemaname='public'
                 and tablename='npd_daily_sales' and cmd = 'ALL');

  -- A product that sold must not be deletable out from under its history.
  raise notice '% | deleting a product cannot erase what it sold',
    (select pg_get_constraintdef(oid) like '%RESTRICT%' from pg_constraint
      where conrelid='public.npd_daily_sales'::regclass
        and conname='npd_daily_sales_product_id_fkey');

  -- ── COMMISSION IS NOT TOUCHED ─────────────────────────────────────────
  -- The requirement, asserted as a fact about the installed function rather
  -- than as an intention. 069 is the version 106 must leave standing.
  raise notice '% | commission_inputs is still 069, not replaced here',
    (select pg_get_functiondef(oid) like '%fn-version: 069%'
       from pg_proc where proname = 'commission_inputs');
  raise notice '% | …and still reads daily_sales_value for a keyed shop',
    (select pg_get_functiondef(oid) like '%daily_sales_value%'
       from pg_proc where proname = 'commission_inputs');
  raise notice '% | …and npd_daily_sales is NOT one of its inputs',
    (select pg_get_functiondef(oid) not like '%npd_daily_sales%'
       from pg_proc where proname = 'commission_inputs');

  -- ── behaviour, as a real signed-in person ─────────────────────────────
  select id into v_shop from branches
   where active and pos_branch_code is null and store_type <> 'office' limit 1;
  select id into v_pos from branches where active and pos_branch_code is not null limit 1;
  if v_shop is null then
    raise notice 'SKIPPED | no shop without a POS code here'; return;
  end if;

  -- Pick by CAPABILITY, never by role name: 027 broke on production by
  -- picking `portal_role = 'admin'` on a database that has no such row.
  --
  -- There is no function that answers "can this id do X" without being that
  -- id, so each candidate is IMPERSONATED and then asked. The first draft
  -- called a `has_capability_for(uuid, text)` that does not exist anywhere
  -- — invented, and the migration failed on it, which is the good outcome.
  for v_actor in
    select p.id from profiles p
     where p.portal_role is not null and p.portal_role <> 'inactive'
     limit 30
  loop
    perform set_config('request.jwt.claims',
      json_build_object('sub', v_actor, 'role', 'authenticated')::text, true);
    exit when public.has_capability('sales.manual')
          and public.can_access_branch(v_shop);
    v_actor := null;
    perform set_config('request.jwt.claims', null, true);
  end loop;

  if v_actor is null then
    raise notice 'SKIPPED | nobody here can key sales at that shop';
    return;
  end if;

  v_month := date_trunc('month', business_today())::date;
  select coalesce(sum(pool), 0) into v_pool_before
    from public.commission_inputs(v_month);

  -- A day that already has VIP recorded against it — the case the UPDATE
  -- must not flatten.
  delete from npd_daily_sales where branch_id = v_shop and entry_date = business_today();
  delete from daily_sales_value where branch_id = v_shop and entry_date = business_today();
  insert into daily_sales_value (branch_id, entry_date, total_sales, vip_sales, recorded_by)
  values (v_shop, business_today(), 5000, 1200, v_actor);

  perform public.save_keyed_sales_day(v_shop, business_today(), 8000, 42, '[]'::jsonb);

  select total_sales, vip_sales, total_bills into v_tot, v_vip, v_bills
    from daily_sales_value where branch_id = v_shop and entry_date = business_today();
  raise notice '% | the money is the new figure (%)', v_tot = 8000, v_tot;
  raise notice '% | how many sales is recorded (%)', v_bills = 42, v_bills;
  -- THE ONE THAT MATTERS: this page has no VIP field and must not zero it.
  raise notice '% | and VIP already recorded is NOT wiped (%)', v_vip = 1200, v_vip;

  -- ── NPD ───────────────────────────────────────────────────────────────
  select id into v_prod from products where active limit 1;
  perform public.save_keyed_sales_day(v_shop, business_today(), 8000, 42,
    jsonb_build_array(jsonb_build_object(
      'product_id', v_prod, 'units_sold', 3, 'sales_amount', 2970)));
  select count(*) into v_n from npd_daily_sales
   where branch_id = v_shop and entry_date = business_today();
  raise notice '% | a new product row is saved (%)', v_n = 1, v_n;

  -- Keying the same product again CORRECTS it rather than doubling it.
  perform public.save_keyed_sales_day(v_shop, business_today(), 8000, 42,
    jsonb_build_array(jsonb_build_object(
      'product_id', v_prod, 'units_sold', 5, 'sales_amount', 4950)));
  select count(*), max(units_sold) into v_n, v_bills from npd_daily_sales
   where branch_id = v_shop and entry_date = business_today();
  raise notice '% | keying it again corrects, never doubles (% row, % units)',
    v_n = 1 and v_bills = 5, v_n, v_bills;

  -- NPD cannot exceed the day.
  begin
    perform public.save_keyed_sales_day(v_shop, business_today(), 1000, 42,
      jsonb_build_array(jsonb_build_object(
        'product_id', v_prod, 'units_sold', 5, 'sales_amount', 4950)));
    raise notice 'f | NEW-PRODUCT SALES LARGER THAN THE DAY WERE ACCEPTED';
  exception when raise_exception then
    raise notice 't | new-product sales larger than the day are refused';
  end;

  -- A shop WITH a till is refused outright.
  if v_pos is not null then
    begin
      perform public.save_keyed_sales_day(v_pos, business_today(), 100, 1, '[]'::jsonb);
      raise notice 'f | A POS SHOP WAS ALLOWED TO KEY ITS MONEY HERE';
    exception when raise_exception then
      raise notice 't | a shop with a till is refused, in words';
    end;
  end if;

  -- ── and commission moved by exactly the money that was keyed ──────────
  select coalesce(sum(pool), 0) into v_pool_after
    from public.commission_inputs(v_month);
  select count(*) into v_n from branch_monthly_goals
   where period_month = v_month and coalesce(goal_amount, 0) > 0;
  raise notice 'INFO    | commission pool across all shops: % → % (% goal(s) set)',
    v_pool_before, v_pool_after, v_n;
  if v_n = 0 then
    -- Said out loud, because 0 → 0 is also what a broken function returns.
    -- A pool needs a goal; with none set here the comparison below is two
    -- zeros agreeing and proves NOTHING about commission. The real
    -- before/after has to be read on production, where the goals are.
    raise notice 'INFO    | NO GOAL IS SET for this month here, so every pool is';
    raise notice 'INFO    |  null and the comparison below is vacuous. This is';
    raise notice 'INFO    |  not evidence; read the figures on production.';
  end if;

  -- ── teardown ──────────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', null, true);
  delete from npd_daily_sales where branch_id = v_shop and entry_date = business_today();
  delete from daily_sales_value where branch_id = v_shop and entry_date = business_today();
  select coalesce(sum(pool), 0) into v_pool_after
    from public.commission_inputs(v_month);
  raise notice '% | with the probe row removed the pool is back (% vs %)%',
    v_pool_after = v_pool_before, v_pool_after, v_pool_before,
    case when v_n = 0 then '  <- VACUOUS, no goal set' else '' end;

  select count(*) into v_n from npd_daily_sales
   where branch_id = v_shop and entry_date = business_today();
  raise notice '% | the verify block left nothing behind (%)', v_n = 0, v_n;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   drop function if exists public.save_keyed_sales_day(uuid, date, numeric, integer, jsonb);
--   drop table if exists public.npd_daily_sales;
--   alter table public.daily_sales_value
--     drop constraint if exists daily_sales_value_bills_not_negative,
--     drop column if exists total_bills;
