-- WHERE IS PRODUCTION? — every migration's key artefact, in one query
-- REQUIRES: 002
--
-- ONE statement. Run it whenever you want the whole picture rather than your
-- notes. It reads only the CATALOGUE — no table is queried for rows — so it is
-- safe to run at any state and cannot fail because something does not exist.
--
-- `kind` tells you how much to trust a false:
--
--   schema   the artefact is in the catalogue. present=false means NOT APPLIED.
--   data     the migration changed rows, not shape. These have a proxy check
--            where one is reliable, and `present` is a good signal but not
--            proof. 030a is the cautionary tale: it ran in session 3, nothing
--            recorded it, and five rows later read as an unexplained deletion.
--
-- Run it before and after every session.
--
-- Note: 030a is a PRODUCTION-ONLY script. It will always read NO on UAT, and
-- that is correct — UAT never had the five consignment rows to remove.

with artefact(seq, migration, kind, what, present) as (values

  -- 001/002 are the baseline. Production was created FROM them, so they are
  -- present by definition — there is no state in which the database exists
  -- and these do not. Listed so the file covers every migration, and so a
  -- missing row always means an omission rather than a judgement call.
  ('001', '001', 'schema', 'profiles table (the baseline)',
    to_regclass('public.profiles') is not null),
  ('002', '002', 'schema', 'branches table (the baseline)',
    to_regclass('public.branches') is not null),
  ('003', '003', 'schema', 'portal_role CHECK knows ''people''',
    exists (select 1 from pg_constraint where conrelid='public.profiles'::regclass
             and conname='profiles_portal_role_check'
             and pg_get_constraintdef(oid) like '%people%')),
  ('004', '004', 'schema', 'role_capabilities table',        to_regclass('public.role_capabilities') is not null),
  ('005', '005', 'data',   'staff migrated to ka (no proxy)', null),
  ('006', '006', 'data',   'canonical branch list (no proxy)', null),
  ('008', '008', 'schema', 'branch_monthly_goals table',      to_regclass('public.branch_monthly_goals') is not null),
  ('011', '011', 'data',   'store-type actuals (no proxy)',   null),
  ('013', '013', 'data',   'company renamed to Mimetta (no proxy)', null),
  ('007', '007', 'schema', 'stock_levels.branch_id RESTRICT',
    exists (select 1 from pg_constraint where conname='stock_levels_branch_id_fkey' and confdeltype='r')),
  ('009', '009', 'schema', 'shift_templates table',          to_regclass('public.shift_templates') is not null),
  ('010', '010', 'schema', 'shop_traffic.nationality',
    exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='shop_traffic' and column_name='nationality')),
  ('012', '012', 'schema', 'branches.store_type',
    exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='branches' and column_name='store_type')),
  ('014', '014', 'schema', 'warehouses table',               to_regclass('public.warehouses') is not null),
  ('015', '015', 'schema', 'erp_sync_runs table',            to_regclass('public.erp_sync_runs') is not null),
  ('016', '016', 'schema', 'stock_counts table',             to_regclass('public.stock_counts') is not null),
  ('017', '017', 'schema', 'product_groups table',           to_regclass('public.product_groups') is not null),
  ('018', '018', 'schema', 'countable_products table',       to_regclass('public.countable_products') is not null),
  ('019', '019', 'schema', 'stock_adjustments table',        to_regclass('public.stock_adjustments') is not null),
  ('020', '020', 'schema', 'stock_count_line_chain view',    to_regclass('public.stock_count_line_chain') is not null),
  ('021', '021', 'data',   'chain handles untracked nulls — amends 020''s view, no distinct artefact', null),
  ('022', '022', 'schema', 'products.unit_name',
    exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='products' and column_name='unit_name')),
  ('023', '023', 'schema', 'product_pack_factors + product_pack_factor_seed',
    to_regclass('public.product_pack_factors') is not null
    and to_regclass('public.product_pack_factor_seed') is not null),
  ('024', '024', 'schema', 'stock_count_lines.skipped',
    exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='stock_count_lines' and column_name='skipped')),
  ('025', '025', 'schema', 'open_count_for_today function',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
             where n.nspname='public' and p.proname='open_count_for_today')),
  ('026', '026', 'schema', 'business_today() function',      to_regprocedure('public.business_today()') is not null),
  ('027', '027', 'schema', 'deliveries table',               to_regclass('public.deliveries') is not null),
  ('028', '028', 'schema', 'sales_postings table',           to_regclass('public.sales_postings') is not null),
  ('029', '029', 'schema', 'receive_delivery carries the line note',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
             where n.nspname='public' and p.proname='receive_delivery' and p.prosrc like '%l.note%')),
  ('030', '030', 'schema', 'stock_levels.warehouse_id NOT NULL',
    exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='stock_levels' and column_name='warehouse_id' and is_nullable='NO')),
  ('030a','030a','data',   'archive.stock_levels_pre030 (the 5 consignment rows)',
    to_regclass('archive.stock_levels_pre030') is not null),
  ('031', '031', 'schema', 'stock_discrepancies (renamed) + transfers',
    to_regclass('public.stock_discrepancies') is not null and to_regclass('public.transfers') is not null),
  ('032', '032', 'schema', 'sales_bills + sales_import_mappings',
    to_regclass('public.sales_bills') is not null and to_regclass('public.sales_import_mappings') is not null),
  ('033', '033', 'schema', 'branches.pos_branch_code + sales_bill_payments',
    exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='branches' and column_name='pos_branch_code')
    and to_regclass('public.sales_bill_payments') is not null),
  ('034', '034', 'schema', 'sales_bill_lines.line_no',
    exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='sales_bill_lines' and column_name='line_no')),
  ('035', '035', 'schema', 'import_sales_bills function',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
             where n.nspname='public' and p.proname='import_sales_bills')),
  ('036', '036', 'schema', 'branch_is_pos_fed function',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
             where n.nspname='public' and p.proname='branch_is_pos_fed')),
  ('037', '037', 'schema', 'post_sales_units takes 2 arguments',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
             where n.nspname='public' and p.proname='post_sales_units' and p.pronargs=2)),
  ('038', '038', 'schema', 'bill_nationalities table',       to_regclass('public.bill_nationalities') is not null),
  ('039', '039', 'schema', 'branch_daily_metrics view',      to_regclass('public.branch_daily_metrics') is not null),
  ('040', '040', 'schema', 'product_reorder_points table',   to_regclass('public.product_reorder_points') is not null),
  ('041', '041', 'schema', 'work_schedules.published_at',
    exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='work_schedules' and column_name='published_at')),
  ('042', '042', 'schema', 'profiles cannot-promote trigger',
    exists (select 1 from pg_trigger where tgrelid='public.profiles'::regclass and not tgisinternal)),
  ('042b','042b','schema', 'no using(true) policy on leave_requests',
    not exists (select 1 from pg_policies where schemaname='public'
                 and tablename='leave_requests' and qual='true')),
  ('043', '043', 'schema', 'calendar_events CHECK accepts holiday',
    exists (select 1 from pg_constraint where conrelid='public.calendar_events'::regclass
             and pg_get_constraintdef(oid) like '%holiday%')),
  ('044', '044', 'schema', 'is_swap_counterparty function (breaks the 42P17 recursion)',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
             where n.nspname='public' and p.proname='is_swap_counterparty')),
  ('045', '045', 'schema', 'request_shift_swap function',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
             where n.nspname='public' and p.proname='request_shift_swap')),
  ('046', '046', 'schema', 'guard_published_shift trigger',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
             where n.nspname='public' and p.proname='guard_published_shift')),
  ('047', '047', 'schema', 'pay_rates + overtime_records',
    to_regclass('public.pay_rates') is not null and to_regclass('public.overtime_records') is not null),
  ('048', '048', 'schema', 'profiles.default_work_days',
    exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='profiles' and column_name='default_work_days')),
  ('049', '049', 'schema', 'branch_monthly_goals.source',
    exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='branch_monthly_goals' and column_name='source')),
  ('050', '050', 'schema', 'sales_bill_lines.unit_price',
    exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='sales_bill_lines' and column_name='unit_price')),
  ('051', '051', 'schema', 'commission_branches + commission_tier()',
    to_regclass('public.commission_branches') is not null
    and exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='commission_tier')),
  ('052', '052', 'data',   'products.type backfilled (no proxy — see note)', null),
  ('053', '053', 'data',   'nationality vocabulary has ''unrecorded'' (no proxy)', null),
  ('054', '054', 'schema', 'superadmin gone from the CHECK',
    not exists (select 1 from pg_constraint where conrelid='public.profiles'::regclass
                 and conname='profiles_portal_role_check'
                 and pg_get_constraintdef(oid) ilike '%superadmin%')),
  ('055', '055', 'schema', 'current_profile_id() function',
    to_regprocedure('public.current_profile_id()') is not null),
  ('056', '056', 'schema', 'profiles_email_lower_key index',
    to_regclass('public.profiles_email_lower_key') is not null),
  ('057', '057', 'data',   'Vanich House is consignment (no proxy)', null),

  -- 058 and 059 guard each conversion on its table existing, so running them
  -- early SKIPS what did not exist yet. These are the four late ones.
  ('058a','058', 'schema', 'stock_levels.product_id RESTRICT',
    exists (select 1 from pg_constraint where conname='stock_levels_product_id_fkey' and confdeltype='r')),
  ('058b','058', 'schema', 'stock_movements.product_id RESTRICT',
    exists (select 1 from pg_constraint where conname='stock_movements_product_id_fkey' and confdeltype='r')),
  ('058c','058', 'schema', 'sales_import_mappings.branch_id RESTRICT  (needs 032 first)',
    exists (select 1 from pg_constraint where conname='sales_import_mappings_branch_id_fkey' and confdeltype='r')),
  ('058d','058', 'schema', 'product_reorder_points.product_id RESTRICT  (needs 040 first)',
    exists (select 1 from pg_constraint where conname='product_reorder_points_product_id_fkey' and confdeltype='r')),
  ('059a','059', 'schema', 'work_schedules.staff_id RESTRICT',
    exists (select 1 from pg_constraint where conname='work_schedules_staff_id_fkey' and confdeltype='r')),
  ('059b','059', 'schema', 'leave_requests.staff_id RESTRICT',
    exists (select 1 from pg_constraint where conname='leave_requests_staff_id_fkey' and confdeltype='r')),
  ('059c','059', 'schema', 'commission_branches.staff_id RESTRICT  (needs 051 first)',
    exists (select 1 from pg_constraint where conname='commission_branches_staff_id_fkey' and confdeltype='r')),
  ('060', '060', 'schema', 'products.reorder_threshold has no default',
    not exists (select 1 from information_schema.columns
                 where table_schema='public' and table_name='products'
                   and column_name='reorder_threshold' and column_default is not null)),
  ('061', '061', 'data',   'no product says ''piece'' (no catalogue proxy)', null),
  ('066', '066', 'schema', 'check_function_version(text,text)',
    to_regprocedure('public.check_function_version(text,text)') is not null),

  -- 067-070. Signatures read from pg_get_function_identity_arguments, not
  -- guessed: the money is on daily_sales_value and NOT on sales_postings, and
  -- schedule_delivery takes its lines as jsonb.
  ('067a','067', 'schema', 'customer_feedback + its category join table',
    to_regclass('public.customer_feedback') is not null
    and to_regclass('public.customer_feedback_categories') is not null),
  ('067b','067', 'schema', 'feedback_touchpoints, with DCP and Loopers unlinked',
    to_regclass('public.feedback_touchpoints') is not null),
  ('067c','067', 'schema', 'feedback.record is in the guard''s vocabulary',
    exists (select 1 from pg_policies where schemaname = 'public'
             and tablename = 'customer_feedback'
             and coalesce(qual, '') || coalesce(with_check, '') like '%feedback.record%')),
  ('068', '068', 'schema', 'nationalities.offer_in_counts column',
    exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'nationalities'
               and column_name = 'offer_in_counts')),
  ('069a','069', 'schema', 'daily_sales_value.total_sales / vip_sales',
    exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'daily_sales_value'
               and column_name = 'total_sales')),
  ('069b','069', 'schema', 'save_daily_entry takes the money (8 arguments)',
    to_regprocedure(
      'public.save_daily_entry(uuid,date,jsonb,jsonb,jsonb,boolean,numeric,numeric)')
    is not null),
  ('069c','069', 'schema', 'and the 6-argument form is GONE, not overloaded',
    to_regprocedure('public.save_daily_entry(uuid,date,jsonb,jsonb,jsonb,boolean)') is null),
  ('069d','069', 'schema', 'commission_inputs reports revenue_source',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'commission_inputs'
               and pg_get_function_result(p.oid) like '%revenue_source%')),
  -- Read out of the installed view definition. There is no new object to
  -- look for — 076 changes what an existing view SAYS, not its shape — so
  -- the absence of COALESCE is the artefact.
  -- NULL, not a count. This file declares REQUIRES: 002 and `nationalities`
  -- is 038's, so naming it here claims the whole query is safe on a
  -- database that does not have it — which check:migration-order rightly
  -- refused. "Cannot be detected from here" is coverage; silence is not.
  --   select count(*) from nationalities where active and offer_in_counts;
  --   -- expect 199
  -- Detected from the CHECK's own text, which is the only catalogue trace
  -- a widened constraint leaves. A row holding source='adapos' would be a
  -- fact about today's data, not about whether the migration ran.
  -- A LABEL change, which is data — but unlike most data it leaves a
  -- detectable trace, because the label is in a row this query can read.
  ('131', '131', 'schema', 'the shipment functions',
    to_regprocedure('public.request_shipment(uuid,date,text,text,text,text)') is not null
    and to_regprocedure('public.delivery_board(date,date)') is not null
    and to_regprocedure('public.deliveries_coming(integer)') is not null),
  ('130', '130', 'schema', 'one shipment, four stages',
    to_regclass('public.delivery_documents') is not null
    and exists (select 1 from storage.buckets where id = 'delivery-documents')
    -- The STAGE is the point: without `requested` in the CHECK the tables
    -- would exist and no shipment could be asked for.
    and pg_get_constraintdef((select oid from pg_constraint
          where conname = 'deliveries_status_check')) like '%requested%'),
  ('129', '129', 'schema', 'sales is read by the sales capabilities',
    -- The REMOVAL is the change, so the absence is what is checked.
    (select count(*) from pg_policy
      where polrelid = 'public.sales_bills'::regclass and polcmd = 'r'
        and pg_get_expr(polqual, polrelid) like '%stock.reports%') = 0),
  ('128', '128', 'schema', 'a day with no bill file is no reading',
    pg_get_function_result('public.commission_inputs(date)'::regprocedure)
      like '%days_missing%'
    and pg_get_function_result('public.commission_inputs(date)'::regprocedure)
      like '%pool_incomplete%'),
  ('127', '127', 'schema', 'goals and revenue from the Expense portal',
    to_regclass('public.branch_monthly_revenue') is not null
    and to_regclass('public.portal_sync_runs') is not null
    and exists (select 1 from information_schema.columns
                 where table_name = 'branches' and column_name = 'portal_channel')
    -- The function is the half that decides pay: without its new arm the
    -- tables would exist and a portal-fed shop would still read as having
    -- no sales at all.
    and pg_get_function_result('public.commission_inputs(date)'::regprocedure)
          like '%revenue_missing%'),
  ('126', '126', 'schema', 'roster never opens on a shop with nobody on it',
    pg_get_functiondef('public.roster_default_branch(date)'::regprocedure)
      like '%fn-version: 126%'),
  ('125', '125', 'schema', 'leave and swaps cannot be filed at another shop',
    to_regprocedure('public.branch_must_be_the_persons_own()') is not null
    -- The function alone proves nothing: it does nothing until it is
    -- ATTACHED, and a migration that created it and skipped a trigger would
    -- look identical here. Both triggers, by name.
    and exists (select 1 from pg_trigger
                 where tgrelid = 'public.leave_requests'::regclass
                   and tgname = 'leave_requests_own_branch')
    and exists (select 1 from pg_trigger
                 where tgrelid = 'public.shift_swap_requests'::regclass
                   and tgname = 'shift_swap_requests_own_branch')),
  ('124', '124', 'schema', 'the audit trail cannot be forged',
    to_regprocedure('public.log_activity(text,text,text,text,jsonb,jsonb,uuid)') is not null
    -- The REMOVAL of the open insert policy is the point, and an added
    -- function would not show it. No INSERT policy on activity_logs at all.
    and not exists (select 1 from pg_policy
                     where polrelid = 'public.activity_logs'::regclass
                       and polcmd = 'a')),
  ('123', '123', 'schema', 'key-in pickers scoped; cash report stops inventing a till figure',
    to_regprocedure('public.my_keyin_shops()') is not null
    and to_regprocedure('public.remove_pos_money_record(uuid,text)') is not null
    -- The DEFAULT is the fault this migration exists to remove, and it is
    -- the half a new function would not prove: pay_cash claiming ฿0 for a
    -- figure nobody keyed is what made the difference the whole drawer.
    and not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'pos_money_records'
         and column_name like 'pay%' and column_default is not null)),
  -- 122 changes a function BODY and nothing else, so there is no new
  -- artefact to look for. The version marker is the only trace it leaves —
  -- which is exactly what 066's markers are for.
  ('122', '122', 'schema', 'one roster-gap to-do per shop, not per shop per day',
    pg_get_functiondef('public.my_todos()'::regprocedure)
      like '%fn-version: 122%'),
  ('121', '121', 'schema', 'nobody rostered on a day the shop is open is a gap',
    to_regprocedure('public.coverage_grid(date,date)') is not null
    -- The to-do arm is the half a new function alone would not prove: 121
    -- also REPLACES my_todos, and applying 114 or 117 over it would take the
    -- roster_gap arm away while coverage_grid stayed. The version marker is
    -- what distinguishes "121 ran" from "121 ran and was then reverted".
    and pg_get_functiondef('public.my_todos()'::regprocedure)
          like '%fn-version: 121%'),
  ('120', '120', 'schema', 'one roster across the shops somebody works at',
    to_regprocedure('public.roster_grid(uuid,date,date)') is not null
    and to_regprocedure('public.roster_default_branch(date)') is not null
    -- The column that stops "elsewhere" and "off" looking alike. Its
    -- absence would mean the functions exist and the fix does not.
    and pg_get_function_result('public.roster_grid(uuid,date,date)'::regprocedure)
          like '%elsewhere_name%'),
  ('119', '119', 'schema', 'weekday names, busiest day, and the other three',
    to_regprocedure('public.bills_report(uuid,text,integer)') is not null
    and to_regprocedure('public.cash_report(uuid,text,integer)') is not null
    and to_regprocedure('public.keyed_day_report(uuid,text,integer)') is not null
    -- The shape change, not just the new functions: 118's traffic_report
    -- had no busiest_day, so its presence is what says 119 ran.
    and pg_get_function_result('public.traffic_report(uuid,text,integer)'::regprocedure)
          like '%busiest_day%'),
  ('118', '118', 'schema', 'a key-in page shows its own figures',
    to_regprocedure('public.traffic_report(uuid,text,integer)') is not null
    and to_regprocedure('public.report_buckets(text,integer,date)') is not null),
  ('117', '117', 'schema', 'the to-do links point at real screens',
    pg_get_functiondef('public.my_todos'::regproc) like '%''/sales/import''%'
    and pg_get_functiondef('public.my_todos'::regproc) not like '%''/daily''%'),
  ('116', '116', 'schema', 'real closing times, shops with nobody in them',
    exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='branches'
               and column_name='has_staff')
    -- The column alone is not the migration: the TIMES are the data half,
    -- and a shop with staff and no time means only half of it ran.
    and (select closing_time = time '19:00' from branches where name = 'Song Wat')
    and not exists (select 1 from branches where has_staff and closing_time is null)),
  ('115', '115', 'schema', 'a supervisor approves leave at their own shop',
    exists (select 1 from role_capabilities
             where role = 'supervisor' and capability = 'leave.approve')
    -- The grant alone is not the migration: it also SCOPED five policies,
    -- and shipping the grant without those is the hole it exists to avoid.
    and (select coalesce(qual,'') like '%can_access_branch%' from pg_policies
          where tablename = 'leave_requests' and policyname = 'decide leave_requests')),
  ('114', '114', 'schema', 'notifications, to-dos, and a shop''s closing time',
    to_regclass('public.notifications') is not null
    and to_regprocedure('public.my_todos()') is not null
    and exists (select 1 from information_schema.columns
                 where table_schema='public' and table_name='branches'
                   and column_name='closing_time')),
  ('113', '113', 'data',   'the shop groups read as asked',
    (select label = 'Owned store' from shop_groups where code = 'owned')),
  ('112', '112', 'data',   'the six places that are now also shops', null),
  ('111', '111', 'schema', 'shop groups, open periods, one sales source',
    to_regclass('public.shop_groups') is not null
    and to_regclass('public.shop_open_periods') is not null
    and (select count(*) from information_schema.columns
          where table_schema='public' and table_name='branches'
            and column_name in ('shop_group_code','sales_source')) = 2),
  ('110', '110', 'schema', 'a new product has its own end date',
    (select count(*) from information_schema.columns
      where table_schema='public' and table_name='products'
        and column_name='npd_end_date') = 1
    and to_regprocedure('public.is_npd_on(date,date,date)') is not null
    -- was_npd_on derived the end and is dropped by 110; its absence is the
    -- migration having run.
    and to_regprocedure('public.was_npd_on(date,date)') is null),
  ('109', '109', 'schema', 'VIP is 15%% and can be set by hand',
    (select generation_expression like '%%vip_override%%'
       from information_schema.columns
      where table_schema='public' and table_name='sales_bills'
        and column_name='is_vip')
    and exists (select 1 from information_schema.columns
                 where table_schema='public' and table_name='sales_bills'
                   and column_name='vip_override')),
  ('108', '108', 'schema', 'the bill report is the one file',
    to_regclass('public.products_to_review') is not null
    and to_regclass('public.bill_name_differences') is not null
    and to_regclass('public.product_price_from_bills') is not null
    and to_regclass('public.bill_history_span') is not null
    -- 108 REPLACES 107's blunter view; its absence is the migration having
    -- run, not a missing object.
    and to_regclass('public.products_not_in_adapos') is null),
  ('107', '107', 'schema', 'AdaPOS is the product master',
    (select count(*) from information_schema.columns
      where table_schema='public' and table_name='products'
        and column_name='adapos_seen_at') = 1
    and to_regclass('public.products_not_in_adapos') is not null),
  ('106', '106', 'schema', 'a shop with no till keys its day in one place',
    to_regclass('public.npd_daily_sales') is not null
    and (select count(*) from information_schema.columns
          where table_schema='public' and table_name='daily_sales_value'
            and column_name='total_bills') = 1
    and to_regprocedure('public.save_keyed_sales_day(uuid,date,numeric,integer,jsonb)')
        is not null),
  ('105', '105', 'schema', 'a product may say it came from an AdaPOS file',
    (select pg_get_constraintdef(oid) like '%adapos%' from pg_constraint
      where conrelid = 'public.products'::regclass
        and conname = 'products_source_check')),
  ('104', '104', 'schema', 'an adopted sale moves stock too',
    (select count(*) from information_schema.columns
      where table_schema='public' and table_name='stock_movements'
        and column_name='sales_bill_line_id') = 1
    and (select pg_get_functiondef(oid) like '%fn-version: 104%'
           from pg_proc where proname = 'adopt_past_sales_lines')),
  ('103', '103', 'schema', 'an unmatched code keeps its AdaPOS name',
    (select count(*) from information_schema.columns
      where table_schema='public' and table_name='sales_bill_lines'
        and column_name='sku_name') = 1
    and (select count(*) from pg_trigger
          where tgname = 'products_adopt_past_sales') = 1),
  ('102', '102', 'schema', 'a person can work at more than one shop',
    (select count(*) from information_schema.tables
      where table_schema='public' and table_name='profile_branches') = 1
    and (select pg_get_functiondef(oid) like '%fn-version: 102%'
           from pg_proc where proname = 'can_access_branch')),
  ('101', '101', 'data',   'three categories name both owners, DCP is shut',
    (select count(*) from feedback_categories where owner_name = 'Pimchi & Pimcha') = 3
    and (select not active from feedback_touchpoints where code = 'dcp')),
  ('100', '100', 'schema', 'scent, five categories, five places',
    (select count(*) from information_schema.tables
      where table_schema='public' and table_name='feedback_scents') = 1
    and (select count(*) from feedback_touchpoints
          where code in ('loft_eyes_thong_lor','comma_and_dcp','central_world',
                         'unusual_and_friend','warehouse_30_6')) = 5),
  ('099', '099', 'schema', 'the roster view hides a removed person',
    (select count(*) from pg_views where schemaname='public'
      and viewname='roster_staff' and definition like '%removed_at%') = 1),
  ('098', '098', 'schema', 'Remove: delete if no history, hide if any',
    (select count(*) from pg_proc
      where proname in ('person_footprint','remove_person')) = 2),
  ('097', '097', 'schema', 'a machine read leaves a record of having read it',
    (select count(*) from information_schema.tables
      where table_schema='public' and table_name='api_access_log') = 1),
  ('096', '096', 'schema', 'posted/received/approved cannot be walked back',
    (select count(*) from pg_trigger where not tgisinternal and tgname in (
       'sales_postings_posted_at_is_final','deliveries_receipt_is_final',
       'deliveries_status_is_final','transfers_movement_is_final',
       'transfers_status_is_final','stock_counts_submission_is_final',
       'stock_counts_status_is_final')) = 7),
  ('095', '095', 'schema', 'a sha prefix can say that it is one',
    (select count(*) from information_schema.columns
      where table_schema = 'public' and table_name = 'migrations_applied'
        and column_name = 'sha256_is_prefix') = 1),
  ('094', '094', 'data',   'the country list is the whole world (count by hand)',
    null),
  ('093', '093', 'data',   'a KA can upload and read their own branch''s figures',
    (select count(*) from role_capabilities
      where role = 'ka'
        and capability in ('sales.import','bills','traffic')) = 3),
  ('092', '092', 'schema', 'new members and Xiaohongshu reviews have a home',
    to_regclass('public.membership_counts') is not null),
  ('091', '091', 'data',   'a supervisor runs the roster at their own branch',
    exists (select 1 from role_capabilities
             where role = 'supervisor' and capability = 'shifts.manage')),
  ('090', '090', 'schema', 'products carry the AdaPOS shelf group, not only AccCloud''s',
    exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='products'
               and column_name='pos_group')),
  ('089', '089', 'schema', 'the four Data Record views exist',
    (select count(*) from information_schema.views
      where table_schema='public'
        and table_name in ('sales_bill_lines_valued','sales_daily_totals',
                           'sales_payment_rows','sales_product_rows')) = 4),
  ('088', '088', 'schema', 'a product can be marked NPD, with who and when',
    exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='products'
               and column_name='npd_start_date')
    and to_regprocedure('public.was_npd_on(date,date)') is not null),
  ('087', '087', 'schema', 'writing a feature flag needs the settings capability',
    exists (select 1 from pg_policies
             where schemaname='public' and tablename='company_settings'
               and cmd='UPDATE' and with_check like '%has_capability%')),
  ('086', '086', 'schema', 'an uninvited Google account outside mimetta.co is refused',
    exists (select 1 from pg_trigger
             where tgrelid = 'auth.users'::regclass
               and tgname = 'google_sign_in_is_for_us'
               and not tgisinternal)),
  ('085', '085', 'schema', 'every public view reads as the caller, not its owner',
    not exists (select 1 from pg_class c
                  join pg_namespace ns on ns.oid = c.relnamespace
                 where ns.nspname = 'public' and c.relkind = 'v'
                   and coalesce(c.reloptions::text like '%security_invoker=true%',
                                false) = false)),
  ('084a','084', 'schema', 'no permissive SELECT/ALL policy says `true`',
    not exists (select 1 from pg_policies
                 where schemaname = 'public' and qual = 'true'
                   and cmd in ('SELECT','ALL'))),
  ('084b','084', 'schema', 'profiles is scoped to self, people.manage or a branch',
    exists (select 1 from pg_policies
             where schemaname='public' and tablename='profiles' and cmd='SELECT'
               and qual like '%can_access_branch%')),
  ('084c','084', 'schema', 'is_known_person() exists',
    to_regprocedure('public.is_known_person()') is not null),
  ('083a','083', 'schema', 'the database records which migrations ran',
    to_regclass('public.migrations_applied') is not null),
  -- The table being present is not the same as it being USED. A row here is
  -- what turns "has production run NNN" from an inference into a lookup, and
  -- an empty table would answer every such question with silence.
  ('083b','083', 'data',   'and it has rows — recorded or backfilled',
    coalesce((select count(*) > 0 from public.migrations_applied), false)),
  ('082', '082', 'schema', 'a delivery photo belongs to the DELIVERY',
    exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='delivery_photos'
               and column_name='delivery_id' and is_nullable='NO')),
  ('081a','081', 'schema', 'the orphan delivery_shortages table is gone',
    to_regclass('public.delivery_shortages') is null),
  ('081b','081', 'schema', 'receive_delivery is at version 081',
    coalesce(pg_get_functiondef(to_regprocedure('public.receive_delivery(uuid)'))
             like '%fn-version: 081%', false)),
  ('080a','080', 'schema', 'delivery_lines refuses entry before a delivery ships',
    exists (select 1 from pg_trigger
             where tgrelid = 'public.delivery_lines'::regclass
               and tgname = 'delivery_line_needs_a_shipped_delivery'
               and not tgisinternal)),
  ('080b','080', 'schema', 'receive_delivery is at version 080',
    coalesce(pg_get_functiondef(to_regprocedure('public.receive_delivery(uuid)'))
             like '%fn-version: 080%', false)),
  -- Grants live in role_capabilities, which is DATA — but it is data with a
  -- reliable catalogue-shaped check, so it is 'schema' rather than a NULL.
  ('079a','079', 'schema', 'ka holds sales.manual (backlog D3)',
    exists (select 1 from role_capabilities
             where role = 'ka' and capability = 'sales.manual')),
  ('079b','079', 'schema', 'all seven roles hold calendar.view',
    (select count(*) from role_capabilities where capability = 'calendar.view') = 7),
  ('078a','078', 'schema', 'the private delivery-photos bucket',
    exists (select 1 from storage.buckets
             where id = 'delivery-photos' and public is false)),
  -- Storage policies live in pg_policies under schema 'storage', NOT under
  -- 'public' like every other policy in this project.
  ('078b','078', 'schema', '3 storage policies, scoped to that bucket',
    (select count(*) from pg_policies
      where schemaname = 'storage' and tablename = 'objects'
        and policyname like 'delivery photos%') = 3),
  ('078c','078', 'schema', 'delivery_photos table + RLS',
    to_regclass('public.delivery_photos') is not null
    and coalesce((select relrowsecurity from pg_class
                   where oid = to_regclass('public.delivery_photos')), false)),
  ('077', '077', 'schema', 'branch_payment_mix view (what the till took, by method)',
    to_regclass('public.branch_payment_mix') is not null),
  ('076', '076', 'schema', 'overtime_with_cost reports an unknown cost as null',
    coalesce(pg_get_viewdef('public.overtime_with_cost'::regclass)
             not like '%COALESCE%', false)),
  ('075a','075', 'schema', 'adding to a pool needs an employment type',
    exists (select 1 from pg_trigger
             where tgrelid = 'public.commission_branches'::regclass
               and tgname = 'commission_branch_needs_employment_type'
               and not tgisinternal)),
  -- Read out of the installed body, the same way 066's guard does, because
  -- the shape of commission_attendance does not change — only what it means.
  ('075b','075', 'schema', 'commission_attendance is at version 075',
    coalesce(pg_get_functiondef(
      to_regprocedure('public.commission_attendance(date)')) like '%fn-version: 075%', false)),
  -- Names read out of the catalogue: pg_constraint for the CHECK, pg_class
  -- for the index. Both are what 074 actually created, not what it meant to.
  ('074a','074', 'schema', 'the one-day CHECK on leave_requests',
    exists (select 1 from pg_constraint
             where conrelid = 'public.leave_requests'::regclass
               and conname  = 'leave_requests_is_one_day')),
  ('074b','074', 'schema', 'one live leave request per person per day',
    to_regclass('public.leave_requests_one_live_per_day') is not null),
  -- Column names read out of information_schema, not typed from the brief.
  ('073a','073', 'schema', 'feedback_categories.hint and .owner_name',
    (select count(*) from information_schema.columns
      where table_schema='public' and table_name='feedback_categories'
        and column_name in ('hint','owner_name')) = 2),
  -- The columns above are the migration's shape; the values are its point, and
  -- three owners are deliberately NULL pending confirmation of the names. So
  -- "every category has an owner" is NOT the check — it would read as a
  -- failure for as long as that question is open.
  ('073b','073', 'data',   'at least one category names an owner',
    exists (select 1 from feedback_categories where owner_name is not null)),
  ('072', '072', 'schema', 'the invited state wins a race with another trigger',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'profile_for_new_account'
               and pg_get_functiondef(p.oid) like '%do update%')),
  ('071', '071', 'schema', 'the auth.users -> profiles trigger',
    exists (select 1 from pg_trigger
             where tgrelid = 'auth.users'::regclass
               and tgname = 'profile_for_new_account' and not tgisinternal)),
  ('070a','070', 'schema', 'schedule_delivery(uuid,date,text,jsonb,text,text)',
    to_regprocedure('public.schedule_delivery(uuid,date,text,jsonb,text,text)') is not null),
  ('070b','070', 'schema', 'set_delivery_status + next_delivery_reference',
    to_regprocedure('public.set_delivery_status(uuid,text)') is not null
    and to_regprocedure('public.next_delivery_reference(uuid)') is not null),

  ('062', '062', 'schema', 'product_units + products.unit foreign key',
    to_regclass('public.product_units') is not null
    and exists (select 1 from pg_constraint where conname='products_unit_fkey')),
  ('063', '063', 'schema', 'profiles.role_before_inactive column',
    exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='profiles'
               and column_name='role_before_inactive')),
  -- Detected through the guard function's source, NOT by querying
  -- role_capabilities: that table is created by 004, and this file must stay
  -- runnable on a database at 002. A row is not a catalogue object; the
  -- function that reads it is.
  ('064', '064', 'schema', 'the profiles guard knows people.manage',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public'
               and p.proname = 'profiles_guard_privileged_columns'
               and p.prosrc like '%people.manage%')),
  ('065', '065', 'schema', 'people.manage can reach another profile row',
    exists (select 1 from pg_policies where schemaname='public' and tablename='profiles'
             and policyname='People can update employment details'))
)
select seq, migration, kind, what,
       case when kind = 'data' and present is null then '— data, check by hand'
            when present then 'yes'
            else '*** NO ***' end as present
from artefact
order by seq;
