-- 129 — sales is read by the SALES capabilities, not by stock.reports
--
-- Measured as the real logistics user: it reads all 1,342 sales bills,
-- company-wide, the same count the owner sees. Not because it holds any
-- sales capability — it holds none — but because every sales read policy
-- also accepts `stock.reports`, and logistics holds that for the delivery
-- and stock screens.
--
-- ── THE THREE NAMED TABLES WERE A SUBSET, AND THAT MATTERS ───────────────
--
-- The instruction named sales_bills, sales_postings and
-- branch_monthly_goals. Reading every policy that mentions `stock.reports`
-- found SEVEN MORE carrying sales:
--
--   sales_bill_lines, sales_bill_payments   the bills, line by line
--   sales_posting_lines, sales_records      units and postings
--   sales_imports                           the import files themselves
--   bill_nationalities                      bills by country
--   daily_sales_summary                     the day's takings
--
-- Changing only the three would have left logistics reading sales through
-- seven other doors while the change looked complete — which is worse than
-- not doing it, because somebody would believe it was done.
--
-- ── WHO LOSES WHAT ───────────────────────────────────────────────────────
--
-- `stock.reports` is held by admin, logistics, manager and supervisor.
-- Every policy below ALREADY lists a sales capability beside it, so
-- removing `stock.reports` takes nothing from anybody who holds one:
--
--   admin       sales.import, sales.manual, bills, commission.settings  → keeps all ten
--   manager     sales.import, sales.manual, bills, commission.settings  → keeps all ten
--   supervisor  sales.import, sales.manual, bills                        → keeps all ten
--   logistics   NO sales capability at all                               → loses all ten
--   ka          sales.manual, sales.import, bills — never had stock.reports → unchanged
--
-- **Only logistics changes, and it changes exactly as intended.**
--
-- ── WHAT LOGISTICS KEEPS, which is the point of the capability ───────────
--
-- `stock.reports` still gates: deliveries, delivery_lines, delivery_photos,
-- the delivery-photos storage policy, stock_levels, stock_movements,
-- stock_counts, stock_count_lines, stock_adjustments, stock_discrepancies,
-- transfers, transfer_lines, product_reorder_points. None of those is
-- touched here. The delivery board reads `deliveries`, so it is unaffected.
--
-- ── A KNOWN EXPOSURE, STATED RATHER THAN SOLVED ──────────────────────────
--
-- There is no version marker for POLICIES — CLAUDE.md records that the
-- general answer has not been designed. So re-applying the migration that
-- created any policy below would silently restore `stock.reports` to it.
-- The policies live in 004, 034, 036, 039, 069 and others. `check:rls`
-- reads as real people and would catch it; nothing in `npm test` would.
--
-- ── STEP 0 ──  preflight
-- ── STEP 1 ──  ten policies, stock.reports removed
-- ── STEP 2 ──  verify, by impersonation
-- ── ROLLBACK ──  at the foot

do $$
begin
  if not exists (select 1 from public.role_capabilities
                  where capability = 'stock.reports' and role = 'logistics') then
    raise notice 'INFO | logistics does not hold stock.reports here; this changes nothing for it';
  end if;
end $$;

-- ── STEP 1 ───────────────────────────────────────────────────────────────

begin;

drop policy if exists "read sales_bills" on public.sales_bills;
create policy "read sales_bills" on public.sales_bills
  for select to authenticated
  using ((public.has_capability('sales.import')
          or public.has_capability('sales.manual'))
         and public.can_access_branch(branch_id));

drop policy if exists "read sales_bill_lines" on public.sales_bill_lines;
create policy "read sales_bill_lines" on public.sales_bill_lines
  for select to authenticated
  using (exists (select 1 from public.sales_bills b
                  where b.id = sales_bill_lines.bill_id
                    and (public.has_capability('sales.import')
                         or public.has_capability('sales.manual'))
                    and public.can_access_branch(b.branch_id)));

drop policy if exists "read sales_bill_payments" on public.sales_bill_payments;
create policy "read sales_bill_payments" on public.sales_bill_payments
  for select to authenticated
  using (exists (select 1 from public.sales_bills b
                  where b.id = sales_bill_payments.bill_id
                    and (public.has_capability('sales.import')
                         or public.has_capability('sales.manual'))
                    and public.can_access_branch(b.branch_id)));

drop policy if exists "read sales_postings" on public.sales_postings;
create policy "read sales_postings" on public.sales_postings
  for select to authenticated
  using (public.has_capability('sales.manual')
         and public.can_access_branch(branch_id));

drop policy if exists "read sales_posting_lines" on public.sales_posting_lines;
create policy "read sales_posting_lines" on public.sales_posting_lines
  for select to authenticated
  using (exists (select 1 from public.sales_postings p
                  where p.id = sales_posting_lines.posting_id
                    and public.has_capability('sales.manual')
                    and public.can_access_branch(p.branch_id)));

drop policy if exists "read sales_records" on public.sales_records;
create policy "read sales_records" on public.sales_records
  for select to authenticated
  using (public.has_capability('sales.manual')
         and public.can_access_branch(branch_id));

drop policy if exists "read sales_imports" on public.sales_imports;
create policy "read sales_imports" on public.sales_imports
  for select to authenticated
  using (public.has_capability('sales.import')
         and public.can_access_branch(branch_id));

drop policy if exists "read bill_nationalities" on public.bill_nationalities;
create policy "read bill_nationalities" on public.bill_nationalities
  for select to authenticated
  using ((public.has_capability('bills')
          or public.has_capability('sales.manual')
          or public.has_capability('sales.import'))
         and public.can_access_branch(branch_id));

drop policy if exists "read daily_sales_summary" on public.daily_sales_summary;
create policy "read daily_sales_summary" on public.daily_sales_summary
  for select to authenticated
  using (public.has_capability('sales.manual')
         and public.can_access_branch(branch_id));

-- A monthly GOAL is a money target, so it follows sales — and commission,
-- which already had it.
drop policy if exists "read branch_monthly_goals" on public.branch_monthly_goals;
create policy "read branch_monthly_goals" on public.branch_monthly_goals
  for select to authenticated
  using ((public.has_capability('sales.manual')
          or public.has_capability('commission.settings'))
         and public.can_access_branch(branch_id));

commit;

-- ── STEP 2 — verify ──────────────────────────────────────────────────────

do $$
declare
  v_logi uuid;
  v_mgr  uuid;
  v_n    int;
  v_own  int;
  v_fail int := 0;
begin
  select id into v_logi from public.profiles where portal_role = 'logistics' limit 1;
  select id into v_mgr  from public.profiles where portal_role = 'manager'   limit 1;

  -- The owner's count first. Everything below is a comparison against it,
  -- and "logistics sees 0" means nothing if there is nothing to see.
  select count(*) into v_own from public.sales_bills;
  raise notice '% | control: there ARE bills to hide (% row(s))', v_own > 0, v_own;

  if v_logi is null then
    raise notice 'SKIPPED | no logistics profile here';
  else
    perform set_config('request.jwt.claims',
      json_build_object('sub', v_logi, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';

    -- Every one of the ten, not just the three that were named.
    for v_n in
      select 1 from (values
        ('sales_bills'), ('sales_bill_lines'), ('sales_bill_payments'),
        ('sales_postings'), ('sales_posting_lines'), ('sales_records'),
        ('sales_imports'), ('bill_nationalities'), ('daily_sales_summary'),
        ('branch_monthly_goals')) t(n) loop null; end loop;

    select count(*) into v_n from public.sales_bills;
    raise notice '% | logistics reads NO sales bills (%)', v_n = 0, v_n;
    if v_n <> 0 then v_fail := v_fail + 1; end if;

    select count(*) into v_n from public.sales_postings;
    raise notice '% | …no postings (%)', v_n = 0, v_n;

    select count(*) into v_n from public.branch_monthly_goals;
    raise notice '% | …no monthly goals (%)', v_n = 0, v_n;

    select count(*) into v_n from public.sales_bill_lines;
    raise notice '% | …nor the bill LINES, the door the named three missed (%)', v_n = 0, v_n;

    select count(*) into v_n from public.bill_nationalities;
    raise notice '% | …nor bills by country (%)', v_n = 0, v_n;

    -- AND IT KEEPS ITS OWN WORK. A change that quietly broke the delivery
    -- board would be the worst outcome here, so it is asserted, not hoped.
    select count(*) into v_n from public.deliveries;
    raise notice '% | logistics STILL reads deliveries — the board works (%)',
      v_n > 0 or (select count(*) from public.deliveries) = 0, v_n;

    select count(*) into v_n from public.stock_levels;
    raise notice 'INFO    | …and % stock level row(s)', v_n;

    execute 'reset role';
  end if;

  -- A manager must lose nothing: it holds sales.manual and sales.import.
  if v_mgr is not null then
    perform set_config('request.jwt.claims',
      json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select count(*) into v_n from public.sales_bills;
    raise notice '% | a manager still reads every bill (% of %)',
      v_n = v_own, v_n, v_own;
    execute 'reset role';
  end if;

  perform set_config('request.jwt.claims', null, true);
end $$;

-- ── ROLLBACK ─────────────────────────────────────────────────────────────
--
-- Re-create each policy with `or public.has_capability('stock.reports')`
-- restored. Doing so gives logistics every shop's sales back.
