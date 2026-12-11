-- ═══════════════════════════════════════════════════════════════════════════
-- Capability + branch-scope RBAC, enforced in the database
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat (jgijsurgbciuopicqceo) FIRST, verify, then production
-- (KindOS / gwncamipwckpknxpiksv). The two must not diverge: a feature tested
-- against these rules will behave differently anywhere they are not applied.
--
-- Depends on 003-portal-role-extend.sql having run first.
--
-- ─────────────────────────────────────────────────────────────────────────
-- ⚠ THIS ONE CAN BREAK THINGS. Read before running.
-- ─────────────────────────────────────────────────────────────────────────
--
-- Files 001 and 002 were additive — Postgres ORs permissive policies, so they
-- could only widen access. This file is different. It DROPS existing policies
-- and replaces them, because several current ones are of the form
--
--     "Authenticated users can manage sales_records" ... USING (true)
--
-- which grants every signed-in user full access to every branch's data. Those
-- must go, or the new rules are decorative: an OR with `true` is always true.
--
-- Dropping them is therefore the entire point, and also the entire risk. Take
-- the STEP 0 inventory and keep it — it is the only record of what was there.
--
-- This also affects kcp-portal, which reads the same tables.
--
-- ═══════════════════════════════════════════════════════════════════════════


-- ───────────────────────────────────────────────────────────────────────────
-- STEP 0 — Inventory. READ ONLY. Save this output before going further.
-- ───────────────────────────────────────────────────────────────────────────

select tablename, policyname, cmd, roles, qual, with_check
from pg_policies
where schemaname = 'public'
order by tablename, policyname;

-- Which roles are actually in use, so nobody is stranded by the new model:
select portal_role, count(*) as people,
       count(*) filter (where branch_id is null) as without_branch
from profiles
group by portal_role
order by count(*) desc;
-- Any 'staff' rows still present will hold NO capabilities under this model.
-- Reassign them to one of the seven roles first.
-- Any supervisor/ka with branch_id IS NULL will see NOTHING, by design —
-- assigned-scope with no assignment is an empty scope, not a free pass.


-- ───────────────────────────────────────────────────────────────────────────
-- STEP 1 — The capability matrix, as data
-- ───────────────────────────────────────────────────────────────────────────
-- Held in a table rather than baked into each policy so it can be inspected,
-- diffed against src/lib/permissions.ts, and changed without rewriting policies.

create table if not exists role_capabilities (
  role       text not null,
  capability text not null,
  primary key (role, capability)
);

alter table role_capabilities enable row level security;

drop policy if exists "Authenticated can read role_capabilities" on role_capabilities;
-- Open only until `is_known_person()` exists (084). On a database that
-- already has 084, an open policy sits BESIDE the scoped one and wins —
-- permissive policies are OR'd, so adding a correct policy never replaces a
-- loose one (044). Re-applying this file used to reopen role_capabilities.
do $g004_role_capabilities$
begin
  drop policy if exists "Authenticated can read role_capabilities" on public.role_capabilities;
  execute format(
    'create policy "Authenticated can read role_capabilities" on public.role_capabilities
       for select to authenticated using (%s)',
    -- NOT is_known_person(): this is the permission matrix, and 084 puts it
    -- behind `settings` (admin and manager). A uniform substitution across
    -- fifteen sites flattened it to "any staff member" — caught by
    -- check:rls, which reads as real users and is the only thing that could
    -- have caught it.
    case when to_regprocedure('public.has_capability(text)') is not null
         then 'public.has_capability(''settings'')' else 'true' end);
end
$g004_role_capabilities$;
-- Deliberately no write policy: the matrix changes by migration, not at runtime.

-- Rebuild the matrix from scratch so this file is the source of truth.
--
-- READ THIS BEFORE ADDING A GRANT IN A LATER MIGRATION. The delete below
-- means **re-running 004 reverts every grant made after it**. A later
-- migration must therefore do BOTH: insert the grant (so an existing
-- database gets it) and add it to the list here (so a rebuild keeps it).
-- 066's version markers do not help — they guard function bodies, not data.
--
-- `npm run check:permissions` is what enforces the pair: it compares this
-- list against src/lib/permissions.ts and fails if they disagree, which is
-- how the 079 grants were caught sitting in the database and not here.
delete from role_capabilities;

insert into role_capabilities (role, capability) values
  -- 093 added ka: the person at the shop has the export in their hand.
  -- Scoped by can_access_branch on sales_bills, so their own branch only.
  ('admin','sales.import'),      ('manager','sales.import'),      ('supervisor','sales.import'),
  ('ka','sales.import'),
  ('admin','sales.manual'),      ('manager','sales.manual'),      ('supervisor','sales.manual'),
  -- 079 (backlog D3): a KA keys their own branch's day. /daily is gated on
  -- sales.manual|bills|traffic and a KA held none of the three, so the one
  -- screen they touch daily was unreachable. Every path it opens is
  -- branch-scoped by can_access_branch.
  ('ka','sales.manual'),
  -- 093 added ka: opens the four Data Record views. The DATA was already
  -- readable to them via sales.manual + can_access_branch; this is the
  -- screens, not a widening.
  ('admin','bills'),             ('manager','bills'),             ('supervisor','bills'),
  ('ka','bills'),
  ('admin','pos.money'),         ('manager','pos.money'),         ('supervisor','pos.money'),
  -- 114: who is TOLD when the counted cash differs from the POS. A separate
  -- capability because no existing one has this membership — `pos.money`
  -- includes the KA, who must not be told about their own till, and
  -- `people.manage` includes People, who the owner excluded by name.
  -- Listed HERE as well, because this file clears role_capabilities and
  -- re-seeds it — see the rebuild-safe marker in 114.
  ('admin','pos.money.review'),  ('manager','pos.money.review'),
  ('supervisor','pos.money.review'),
  ('ka','pos.money'),
  -- 093 added ka: Traffic, Membership & review, and the country counts.
  ('admin','traffic'),           ('manager','traffic'),           ('supervisor','traffic'),
  ('ka','traffic'),

  ('admin','stock.count'),       ('manager','stock.count'),       ('supervisor','stock.count'),
  ('ka','stock.count'),

  ('ka','stock.variance.explain'),

  ('admin','stock.adjustment.approve'), ('manager','stock.adjustment.approve'),

  ('admin','stock.reports'),     ('manager','stock.reports'),     ('supervisor','stock.reports'),
  ('logistics','stock.reports'),

  ('admin','receiving'),         ('manager','receiving'),         ('supervisor','receiving'),
  ('ka','receiving'),            ('logistics','receiving'),

  ('admin','transfers'),         ('manager','transfers'),         ('supervisor','transfers'),
  ('logistics','transfers'),

  -- supervisor added by 045, kept here so a fresh apply of 004 agrees with a
  -- database that has run the whole sequence
  ('ka','shifts.view_own'),       ('supervisor','shifts.view_own'),

  -- 091 added supervisor: they run the roster at their own branch, and RLS
  -- confines them there. Listed HERE as well, because this file clears
  -- role_capabilities and re-seeds it — see the rebuild-safe marker in 091.
  ('admin','shifts.manage'),     ('manager','shifts.manage'),     ('people','shifts.manage'),
  ('supervisor','shifts.manage'),

  -- leave and training split into an "everyone" verb and a "decider" verb
  ('admin','leave.request'),     ('manager','leave.request'),     ('supervisor','leave.request'),
  ('ka','leave.request'),        ('logistics','leave.request'),   ('people','leave.request'),
  ('marketing','leave.request'),
  -- 115 added supervisor: they decide leave at their own shop, and RLS
  -- confines them there. Listed HERE as well, because this file clears
  -- role_capabilities and re-seeds it — see the rebuild-safe marker in 115.
  -- 115 also had to SCOPE the "decide leave_requests" policy below: it was
  -- has_capability() alone, which was harmless only while every holder saw
  -- every shop.
  ('admin','leave.approve'),     ('manager','leave.approve'),     ('people','leave.approve'),
  ('supervisor','leave.approve'),

  ('admin','training.view'),     ('manager','training.view'),     ('supervisor','training.view'),
  ('ka','training.view'),        ('logistics','training.view'),   ('people','training.view'),
  ('marketing','training.view'),
  ('admin','training.manage'),   ('manager','training.manage'),   ('people','training.manage'),
  ('admin','overtime.record'),   ('manager','overtime.record'),   ('people','overtime.record'),
  ('admin','payout.view'),       ('manager','payout.view'),       ('people','payout.view'),

  ('admin','commission.settings'), ('manager','commission.settings'),

  ('admin','delivery.schedule'), ('manager','delivery.schedule'), ('logistics','delivery.schedule'),
  -- 130. Asking for a shipment is not scheduling one: a manager asks,
  -- logistics places it on a day. Listed HERE as well as in 130 because this
  -- file DELETEs role_capabilities and re-seeds it — re-applying 004 without
  -- this line would silently take the request button away from every
  -- manager, which is the exact failure check:rebuilt-tables exists for.
  ('admin','delivery.request'), ('manager','delivery.request'),

  ('admin','calendar.manage'),   ('manager','calendar.manage'),
  ('people','calendar.manage'),  ('marketing','calendar.manage'),

  ('admin','acccloud.sync'),

  -- 064: managing people — the three roles that already hold payout.view and
  -- shifts.manage. `settings` was the nearest fit and excluded `people`, whose
  -- job this is.
  -- 067: customer feedback. Everyone records — the dashboard only works
  -- pooled, and a KA who cannot see it has no reason to feed it. Marketing
  -- records but does NOT manage: editing someone else's record of what a
  -- customer said is the wrong shape.
  ('admin','feedback.record'),   ('manager','feedback.record'),
  ('supervisor','feedback.record'), ('ka','feedback.record'),
  ('people','feedback.record'),  ('marketing','feedback.record'),
  ('logistics','feedback.record'),
  ('admin','feedback.manage'),   ('manager','feedback.manage'),
  ('people','feedback.manage'),

  ('admin','people.manage'),     ('manager','people.manage'),
  ('people','people.manage'),

  ('admin','settings'),          ('manager','settings'),
  -- 079: everyone sees the calendar; a few change it. Split the way leave
  -- is. A KA needs the public holidays that decide whether their own
  -- overtime pays double.
  ('admin','calendar.view'),     ('manager','calendar.view'),
  ('supervisor','calendar.view'),('ka','calendar.view'),
  ('logistics','calendar.view'), ('people','calendar.view'),
  ('marketing','calendar.view');


-- ───────────────────────────────────────────────────────────────────────────
-- STEP 2 — Helper functions
-- ───────────────────────────────────────────────────────────────────────────
--
-- SECURITY DEFINER is deliberate. These read the caller's own profiles row via
-- auth.uid(); running as definer keeps them working regardless of how profiles'
-- own RLS is configured and avoids recursive policy evaluation. search_path is
-- pinned so the body cannot be hijacked by a caller-controlled path.
--
-- STABLE, not VOLATILE: they are evaluated once per statement rather than once
-- per row, which matters because every policy below calls them.

create or replace function public.auth_portal_role()
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select portal_role from profiles where id = auth.uid()
$$;

create or replace function public.auth_branch_id()
returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  select branch_id from profiles where id = auth.uid()
$$;

create or replace function public.has_capability(cap text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    -- superadmin is a superset of admin, matching src/lib/permissions.ts
    (select portal_role from profiles where id = auth.uid()) = 'superadmin'
    or exists (
      select 1 from role_capabilities rc
      where rc.role = (select portal_role from profiles where id = auth.uid())
        and rc.capability = cap
    ),
    false
  )
$$;

-- Refuse to revert a newer version of this function. 066's checker reads the
-- marker below out of the INSTALLED function; the to_regprocedure guard is so
-- this migration still applies to a database that has not reached 066 yet.
do $$
begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('sees_all_branches', '004');
  end if;
end
$$;

create or replace function public.sees_all_branches()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  -- fn-version: 004
  select coalesce(
    (select portal_role from profiles where id = auth.uid())
      in ('superadmin','admin','manager','people','marketing','logistics'),
    false
  )
$$;

-- The branch gate. supervisor and ka are confined to profiles.branch_id.
-- A NULL assignment yields false, never true: no assignment means no access.
--
-- ── 066 VERSION MARKER, added when 102 widened this ───────────────────────
--
-- `102` extends this function so a person can work at more than one shop.
-- 004 is the capability REBUILDER and gets re-applied; without the guard
-- below, re-applying 004 after 102 would silently restore this narrower
-- body, every multi-shop KA would lose access to every shop but one, and
-- NOTHING would error. That is the exact failure 066 exists for, and it
-- already cost `post_sales_units` a parameter and
-- `profiles_guard_privileged_columns` its people.manage split on production.
--
-- 67 policies read this function. A silent revert here is the single most
-- expensive thing that can happen to this database.
do $$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('can_access_branch', '004');
  end if;
end $$;

create or replace function public.can_access_branch(target uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  -- fn-version: 004
  select case
    when public.sees_all_branches() then true
    when target is null             then false
    when public.auth_branch_id() is null then false
    else public.auth_branch_id() = target
  end
$$;

revoke all on function public.has_capability(text)    from anon;
revoke all on function public.can_access_branch(uuid) from anon;
revoke all on function public.auth_portal_role()      from anon;
revoke all on function public.auth_branch_id()        from anon;
revoke all on function public.sees_all_branches()     from anon;


-- ───────────────────────────────────────────────────────────────────────────
-- STEP 3 — Replace the policies
-- ───────────────────────────────────────────────────────────────────────────

begin;

-- ── branches ───────────────────────────────────────────────────────────────
-- Everyone signed in reads the list (every page needs it to render a picker);
-- only `settings` holders change it. Supersedes 001.
drop policy if exists "Authenticated can view branches"      on branches;
drop policy if exists "Admins/managers can manage branches"  on branches;

-- Open only until `is_known_person()` exists (084). On a database that
-- already has 084, an open policy sits BESIDE the scoped one and wins —
-- permissive policies are OR'd, so adding a correct policy never replaces a
-- loose one (044). Re-applying this file used to reopen branches.
do $g004_branches$
begin
  drop policy if exists "read branches" on public.branches;
  execute format(
    'create policy "read branches" on public.branches
       for select to authenticated using (%s)',
    case when to_regprocedure('public.is_known_person()') is not null
         then 'public.is_known_person()' else 'true' end);
end
$g004_branches$;
create policy "write branches" on branches
  for all to authenticated
  using (public.has_capability('settings'))
  with check (public.has_capability('settings'));

-- ── sales_records ──────────────────────────────────────────────────────────
-- This is the case called out explicitly: a supervisor must not read another
-- branch's sales through the API.
drop policy if exists "Authenticated users can manage sales_records" on sales_records;
drop policy if exists "Superadmins can manage sales_records"         on sales_records;

create policy "read sales_records" on sales_records
  for select to authenticated
  using (
    (public.has_capability('sales.manual') or public.has_capability('stock.reports'))
    and public.can_access_branch(branch_id)
  );
create policy "write sales_records" on sales_records
  for all to authenticated
  using (public.has_capability('sales.manual') and public.can_access_branch(branch_id))
  with check (public.has_capability('sales.manual') and public.can_access_branch(branch_id));

-- ── daily_sales_summary ────────────────────────────────────────────────────
drop policy if exists "Authenticated users can manage daily_sales_summary" on daily_sales_summary;

create policy "read daily_sales_summary" on daily_sales_summary
  for select to authenticated
  using (
    (public.has_capability('sales.manual') or public.has_capability('stock.reports'))
    and public.can_access_branch(branch_id)
  );
create policy "write daily_sales_summary" on daily_sales_summary
  for all to authenticated
  using (public.has_capability('sales.manual') and public.can_access_branch(branch_id))
  with check (public.has_capability('sales.manual') and public.can_access_branch(branch_id));

-- ── pos_money_records ──────────────────────────────────────────────────────
drop policy if exists "Authenticated users can manage pos_money_records" on pos_money_records;

-- 'bills' is a different feature (daily customer-bill counts by nationality)
-- and has no table yet. Till reconciliation is pos.money.
create policy "read pos_money_records" on pos_money_records
  for select to authenticated
  using (public.has_capability('pos.money') and public.can_access_branch(branch_id));
create policy "write pos_money_records" on pos_money_records
  for all to authenticated
  using (public.has_capability('pos.money') and public.can_access_branch(branch_id))
  with check (public.has_capability('pos.money') and public.can_access_branch(branch_id));

-- ── shop_traffic ───────────────────────────────────────────────────────────
drop policy if exists "Authenticated can view shop_traffic"   on shop_traffic;
drop policy if exists "Authenticated can submit shop_traffic" on shop_traffic;
drop policy if exists "Authenticated can upsert shop_traffic" on shop_traffic;

create policy "read shop_traffic" on shop_traffic
  for select to authenticated
  using (public.has_capability('traffic') and public.can_access_branch(branch_id));
create policy "write shop_traffic" on shop_traffic
  for all to authenticated
  using (public.has_capability('traffic') and public.can_access_branch(branch_id))
  with check (public.has_capability('traffic') and public.can_access_branch(branch_id));

-- ── stock_levels ───────────────────────────────────────────────────────────
drop policy if exists "Authenticated can view stock_levels"       on stock_levels;
drop policy if exists "Admins/managers can manage stock_levels"   on stock_levels;
drop policy if exists "Superadmins can manage stock_levels"       on stock_levels;

create policy "read stock_levels" on stock_levels
  for select to authenticated
  using (
    (public.has_capability('stock.count') or public.has_capability('stock.reports'))
    and public.can_access_branch(branch_id)
  );
create policy "write stock_levels" on stock_levels
  for all to authenticated
  using (public.has_capability('stock.count') and public.can_access_branch(branch_id))
  with check (public.has_capability('stock.count') and public.can_access_branch(branch_id));

-- ── stock_movements ────────────────────────────────────────────────────────
-- Adjustments are the privileged case: 'adjustment' rows need
-- stock.adjustment.approve, ordinary in/out only needs stock.count.
drop policy if exists "Authenticated can view stock_movements"        on stock_movements;
drop policy if exists "Admins/managers can insert stock_movements"    on stock_movements;
drop policy if exists "Superadmins can insert stock_movements"        on stock_movements;

create policy "read stock_movements" on stock_movements
  for select to authenticated
  using (
    (public.has_capability('stock.count') or public.has_capability('stock.reports'))
    and public.can_access_branch(branch_id)
  );
create policy "insert stock_movements" on stock_movements
  for insert to authenticated
  with check (
    public.can_access_branch(branch_id)
    and case
      when movement_type = 'adjustment' then public.has_capability('stock.adjustment.approve')
      else public.has_capability('stock.count')
    end
  );

-- ── fg_stock_withdrawals ───────────────────────────────────────────────────
drop policy if exists "Authenticated users can manage fg_stock_withdrawals" on fg_stock_withdrawals;

create policy "read fg_stock_withdrawals" on fg_stock_withdrawals
  for select to authenticated
  using (public.has_capability('receiving') and public.can_access_branch(branch_id));
create policy "write fg_stock_withdrawals" on fg_stock_withdrawals
  for all to authenticated
  using (public.has_capability('receiving') and public.can_access_branch(branch_id))
  with check (public.has_capability('receiving') and public.can_access_branch(branch_id));

-- ── work_schedules ─────────────────────────────────────────────────────────
-- shifts.view_own is a genuinely different shape: a ka reads only their OWN
-- rows, not their whole branch's.
drop policy if exists "Authenticated can view work_schedules"     on work_schedules;
drop policy if exists "Admins/managers can manage work_schedules" on work_schedules;
drop policy if exists "Superadmins can manage work_schedules"     on work_schedules;

create policy "read work_schedules" on work_schedules
  for select to authenticated
  using (
    (public.has_capability('shifts.manage') and public.can_access_branch(branch_id))
    or (public.has_capability('shifts.view_own') and staff_id = auth.uid())
    or staff_id = auth.uid()
  );
create policy "write work_schedules" on work_schedules
  for all to authenticated
  using (public.has_capability('shifts.manage') and public.can_access_branch(branch_id))
  with check (public.has_capability('shifts.manage') and public.can_access_branch(branch_id));

-- ── leave_requests ─────────────────────────────────────────────────────────
-- Everyone may see and raise their own; shifts.manage sees and decides all.
-- Production carries DUPLICATE PAIRS here — two INSERT policies and two UPDATE
-- policies with different names and the same effect — so both of each must be
-- named. A survivor is not inert: permissive policies are OR'd, so one left
-- behind widens access past whatever replaces it (see 044).
--
-- "Authenticated can view leave requests" is the dangerous one: `using (true)`,
-- and it is why everyone could read everyone's leave. prod/042b removed it
-- from production, but 004 must not depend on 042b having run first — on any
-- database where it has not, 004 would add the correctly scoped policy BESIDE
-- the loose one and narrow nothing at all.
drop policy if exists "Authenticated can view leave requests"    on leave_requests;
drop policy if exists "Staff can view own leave_requests"        on leave_requests;
drop policy if exists "Staff can insert leave_requests"          on leave_requests;
drop policy if exists "Admins/managers can update leave_requests" on leave_requests;
drop policy if exists "Staff can view own leave"                 on leave_requests;
drop policy if exists "Staff can insert own leave"               on leave_requests;
drop policy if exists "Managers can update leave status"         on leave_requests;
drop policy if exists "Superadmins can view leave_requests"      on leave_requests;
drop policy if exists "Superadmins can update leave_requests"    on leave_requests;

create policy "read leave_requests" on leave_requests
  for select to authenticated
  using (staff_id = auth.uid() or public.has_capability('leave.approve'));
create policy "insert own leave_requests" on leave_requests
  for insert to authenticated
  with check (staff_id = auth.uid() and public.has_capability('leave.request'));
-- 115 added can_access_branch. It was has_capability() alone, which was
-- harmless only while every role holding leave.approve saw every shop. A
-- supervisor now holds it, and without this clause PostgREST would accept
-- `PATCH /leave_requests?id=eq.<uuid>` for ANY shop's request — decide_day_off
-- checks the branch, but nothing obliges a caller to go through it.
-- Carried here so re-applying 004 cannot reopen it.
create policy "decide leave_requests" on leave_requests
  for update to authenticated
  using (public.has_capability('leave.approve') and public.can_access_branch(branch_id))
  with check (public.has_capability('leave.approve') and public.can_access_branch(branch_id));

-- ── calendar_events ────────────────────────────────────────────────────────
drop policy if exists "Authenticated can view calendar_events"     on calendar_events;
drop policy if exists "Admins/managers can manage calendar_events" on calendar_events;
drop policy if exists "Superadmins can manage calendar_events"     on calendar_events;

create policy "read calendar_events" on calendar_events
  for select to authenticated
  using (branch_id is null or public.can_access_branch(branch_id));
create policy "write calendar_events" on calendar_events
  for all to authenticated
  using (public.has_capability('calendar.manage'))
  with check (public.has_capability('calendar.manage'));

-- ── products / suppliers — master data, not branch scoped ──────────────────
drop policy if exists "Authenticated can view products"      on products;
drop policy if exists "Admins/managers can manage products"  on products;
drop policy if exists "Superadmins can manage products"      on products;

-- Open only until `is_known_person()` exists (084). On a database that
-- already has 084, an open policy sits BESIDE the scoped one and wins —
-- permissive policies are OR'd, so adding a correct policy never replaces a
-- loose one (044). Re-applying this file used to reopen products.
do $g004_products$
begin
  drop policy if exists "read products" on public.products;
  execute format(
    'create policy "read products" on public.products
       for select to authenticated using (%s)',
    case when to_regprocedure('public.is_known_person()') is not null
         then 'public.is_known_person()' else 'true' end);
end
$g004_products$;
create policy "write products" on products
  for all to authenticated
  using (public.has_capability('settings'))
  with check (public.has_capability('settings'));

drop policy if exists "Authenticated can view suppliers"     on suppliers;
drop policy if exists "Admins/managers can manage suppliers" on suppliers;
drop policy if exists "Superadmins can manage suppliers"     on suppliers;

-- Open only until `is_known_person()` exists (084). On a database that
-- already has 084, an open policy sits BESIDE the scoped one and wins —
-- permissive policies are OR'd, so adding a correct policy never replaces a
-- loose one (044). Re-applying this file used to reopen suppliers.
do $g004_suppliers$
begin
  drop policy if exists "read suppliers" on public.suppliers;
  execute format(
    'create policy "read suppliers" on public.suppliers
       for select to authenticated using (%s)',
    case when to_regprocedure('public.is_known_person()') is not null
         then 'public.is_known_person()' else 'true' end);
end
$g004_suppliers$;
create policy "write suppliers" on suppliers
  for all to authenticated
  using (public.has_capability('settings'))
  with check (public.has_capability('settings'));

-- ── activity_logs ──────────────────────────────────────────────────────────
drop policy if exists "Authenticated can view logs"   on activity_logs;
drop policy if exists "Authenticated can insert logs" on activity_logs;

create policy "read activity_logs" on activity_logs
  for select to authenticated
  using (public.has_capability('settings'));
create policy "insert activity_logs" on activity_logs
  for insert to authenticated with check (true);
-- Insert stays open: every action writes an audit row, so restricting it would
-- silently stop the log rather than stop the action.

commit;


-- ───────────────────────────────────────────────────────────────────────────
-- STEP 4 — Verify
-- ───────────────────────────────────────────────────────────────────────────

-- 4a. The matrix landed: expect 54 rows.
select count(*) as capability_grants from role_capabilities;

select role, count(*) as capabilities
from role_capabilities group by role order by count(*) desc;
-- Expect exactly: admin 17, manager 16, supervisor 8, ka 4, logistics 4,
--                 people 4, marketing 1  (54 total)
-- These counts are checked against src/lib/permissions.ts by the drift test —
-- see supabase/uat/README.md. If they disagree, the UI and the database have
-- diverged and one of them is wrong.

-- 4b. No `USING (true)` write policy survived anywhere — those would silently
--     override everything above.
select tablename, policyname, cmd, qual
from pg_policies
where schemaname = 'public'
  and cmd in ('ALL','UPDATE','DELETE','INSERT')
  and coalesce(qual, 'true') = 'true'
order by tablename;
-- Expect only intentional entries (activity_logs insert).

-- 4c. Branch-scoped tables must all mention can_access_branch.
select tablename, policyname
from pg_policies
where schemaname = 'public'
  and tablename in ('sales_records','daily_sales_summary','pos_money_records',
                    'shop_traffic','stock_levels','stock_movements',
                    'fg_stock_withdrawals','work_schedules')
  and coalesce(qual,'') || coalesce(with_check,'') not like '%can_access_branch%'
order by tablename;
-- Expect ZERO rows. Anything listed is a table a supervisor could read across
-- branches — the exact hole this file exists to close.


-- ───────────────────────────────────────────────────────────────────────────
-- Undo
-- ───────────────────────────────────────────────────────────────────────────
-- There is no one-line undo: this file drops many pre-existing policies. The
-- STEP 0 inventory is the restore script — recreate from that output.
-- To lift the new model without restoring the old:
--
--   drop policy ... (each policy created above)
--   drop function if exists public.has_capability(text), public.can_access_branch(uuid),
--                           public.sees_all_branches(), public.auth_branch_id(),
--                           public.auth_portal_role();
--   drop table if exists role_capabilities;
--
-- Leaving tables with RLS on and no policies denies everyone — which is how
-- the branches bug started. Restore from STEP 0 rather than just dropping.
