-- ═══════════════════════════════════════════════════════════════════════════
-- 109 — VIP is 15%, and a person can say otherwise
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat FIRST. **DO NOT APPLY TO PRODUCTION** until the
-- before-and-after pools have been read and accepted — run
-- `supabase/prod/109-preview-vip-15.sql` there first; it is READ ONLY.
--
-- REQUIRES: 089   (sales_daily_totals and the other views over is_vip)
--
-- 069 is where commission_inputs learned to deduct VIP and is what this is
-- ABOUT. The marker names 089 because that is the LATEST thing the file
-- touches — the views it rebuilds — and check:migration-order is right to
-- insist: applied in order to a database that stopped at 069, the preflight
-- would reference a view that does not exist yet.
--
-- ── WHAT CHANGES, AND WHY IT IS DELICATE ──────────────────────────────────
--
-- `sales_bills.is_vip` is a GENERATED column, `discount_pct >= 20`. It is
-- the flag `commission_inputs` deducts: a VIP bill's whole net is taken out
-- of the pool. Lowering the threshold to 15% therefore takes MORE money out
-- of the pool, and every pool can only fall or stay the same. Nobody's
-- commission goes up because of this change.
--
-- ── A MANUAL MARKING NEEDS A COLUMN THE GENERATOR CAN SEE ─────────────────
--
-- A generated column cannot be written to, so "mark this bill VIP by hand"
-- cannot be an UPDATE to `is_vip`. The override is its own nullable column
-- and `is_vip` is generated FROM it:
--
--   is_vip = coalesce(vip_override, coalesce(discount_pct, 0) >= 15)
--
-- NULL means "nobody has said otherwise, use the rule". So `is_vip` keeps
-- meaning THE FINAL MARKING, and every screen, view and function that reads
-- it — commission included — gets the override for free without being
-- changed. That is the whole reason it is done this way rather than with a
-- second column the callers have to remember to combine.
--
-- ── THE THRESHOLD IS A LITERAL, DELIBERATELY ──────────────────────────────
--
-- A generated column's expression must be IMMUTABLE, so it cannot call a
-- function that reads a settings table. 15 is written into the expression
-- and changing it is a migration — which is correct for a number that
-- moves money and should leave a dated record when it moves.
--
-- ── THE VIEWS ARE REBUILT FROM THEIR OWN DEFINITIONS ──────────────────────
--
-- Three views read `is_vip` and a generated column cannot be altered in
-- place, so they must be dropped and recreated. Their definitions are READ
-- OUT of the catalogue into a temp table and replayed — not retyped. This
-- project has shipped a fabricated function body once by retyping what it
-- had not read, and three view bodies is three more chances at it.
--
-- `security_invoker` and the grants are captured and restored the same way.
-- A recreated view loses both, and a view that quietly stops being
-- security_invoker is 085 all over again.

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
declare v_expr text; v_n int;
begin
  select generation_expression into v_expr from information_schema.columns
   where table_schema='public' and table_name='sales_bills' and column_name='is_vip';
  if v_expr is null then
    raise exception 'sales_bills.is_vip is not a generated column here — this '
      'database is not the shape 109 was written against.';
  end if;
  if v_expr like '%15%' then
    raise notice 'is_vip already reads 15 — this file has been applied before.';
  elsif v_expr not like '%20%' then
    raise exception 'is_vip is generated as "%", which is neither the 20%% this '
      'replaces nor the 15%% it installs. Refusing to guess.', v_expr;
  end if;

  -- The set of views to rebuild is COMPUTED, not listed. Three read
  -- `is_vip` directly; `sales_product_rows` reads one of THOSE, so dropping
  -- the column needs it gone too. A hardcoded list of three failed here
  -- with "cannot drop view ... because other objects depend on it" — the
  -- dependency graph is the only thing that knows the real answer.
  select count(*) into v_n from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where n.nspname='public' and c.relkind='v'
     and c.relname in ('branch_daily_metrics','sales_bill_lines_valued','sales_daily_totals');
  if v_n <> 3 then
    raise exception 'Expected the 3 views that read is_vip, found % — refusing '
      'to rebuild a set I do not recognise.', v_n;
  end if;

  -- Every view about to be rebuilt must ALREADY be security_invoker. They
  -- all are (085 saw to that). If one were not, this file would have to
  -- choose between preserving a hole and silently closing it, and neither
  -- belongs in a migration about a commission threshold.
  select count(*) into v_n
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'v'
     and c.relname in ('branch_daily_metrics','sales_bill_lines_valued',
                       'sales_daily_totals','sales_product_rows')
     and coalesce(c.reloptions::text, '') not like '%security_invoker=true%';
  if v_n > 0 then
    raise exception '% of the views to be rebuilt are not security_invoker. '
      'Fix that first — 109 recreates them all WITH it and will not quietly '
      'change what they are.', v_n;
  end if;
end $$;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

-- Capture the three views EXACTLY as the database has them. Not
-- `on commit drop`: STEP 2 runs after the commit and reads this back to
-- prove what was restored.
drop table if exists _vip_views;
create temporary table _vip_views as
with recursive touching as (
  -- The views that read the COLUMN.
  select dv.oid, dv.relname::text as name, 1 as depth
    from pg_depend d
    join pg_rewrite rw on rw.oid = d.objid
    join pg_class dv on dv.oid = rw.ev_class and dv.relkind = 'v'
    join pg_class src on src.oid = d.refobjid
    join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
   where src.relname = 'sales_bills' and a.attname = 'is_vip'
  union
  -- …and anything built on top of those, however deep.
  select dv.oid, dv.relname::text, t.depth + 1
    from touching t
    join pg_depend d on d.refobjid = t.oid
    join pg_rewrite rw on rw.oid = d.objid
    join pg_class dv on dv.oid = rw.ev_class and dv.relkind = 'v'
   where dv.oid <> t.oid
)
select t.name,
       max(t.depth)                          as depth,
       pg_get_viewdef(c.oid, true)           as def,
       coalesce(c.reloptions::text, '')      as opts
  from touching t
  join pg_class c on c.oid = t.oid
 group by t.name, c.oid;

do $$
declare r record; v_names text;
begin
  select string_agg(name || ' (' || depth || ')', ', ' order by depth, name)
    into v_names from _vip_views;
  raise notice 'INFO    | rebuilding: %', v_names;

  -- DEEPEST FIRST. A view cannot be dropped while something reads it.
  for r in select name from _vip_views order by depth desc, name loop
    execute format('drop view public.%I', r.name);
  end loop;
end $$;

-- ── the override ──────────────────────────────────────────────────────────
alter table public.sales_bills
  add column if not exists vip_override boolean,
  add column if not exists vip_override_by uuid references profiles(id) on delete restrict,
  add column if not exists vip_override_at timestamptz,
  add column if not exists vip_override_reason text;

comment on column public.sales_bills.vip_override is
  'A person''s decision about this bill, overriding the discount rule. NULL '
  'means nobody has said otherwise. TRUE marks a bill VIP that the rule '
  'would not; FALSE un-marks one it would. 109.';

-- Who, when and why — all three, or none. The same shape 088 gave NPD:
-- a decision that moves money has to carry its author.
do $$ begin
  if not exists (select 1 from pg_constraint
                  where conrelid='public.sales_bills'::regclass
                    and conname='sales_bills_vip_override_is_attributed') then
    alter table public.sales_bills
      add constraint sales_bills_vip_override_is_attributed
      check (vip_override is null
             or (vip_override_by is not null
                 and vip_override_at is not null
                 and btrim(coalesce(vip_override_reason, '')) <> ''));
  end if;
end $$;

-- ── the flag itself ───────────────────────────────────────────────────────
alter table public.sales_bills drop column is_vip;
alter table public.sales_bills
  add column is_vip boolean
  generated always as (
    coalesce(vip_override, coalesce(discount_pct, 0::numeric) >= 15::numeric)
  ) stored;

comment on column public.sales_bills.is_vip is
  'THE FINAL MARKING, and the only one anything should read. A discount of '
  '15%% or more, unless a person has said otherwise in vip_override. '
  'Commission deducts a VIP bill''s whole net from the pool. Was >= 20 '
  'with no override until 109.';

-- ── put the views back, exactly as they were ──────────────────────────────
do $$
declare r record;
begin
  -- SHALLOWEST FIRST, the reverse of the drop: a view cannot be created
  -- before the view it reads.
  for r in select name, def, opts from _vip_views order by depth, name loop
    -- ALWAYS with security_invoker, never conditionally.
    --
    -- The first draft mirrored whatever each view had, with an `else`
    -- branch that recreated one without it. check:view-invoker flagged
    -- that branch and was right to: a view over `sales_bills` reading with
    -- the OWNER's rights skips every policy on every base table, which is
    -- how a stranger once read `roster_staff`. The preflight now REFUSES
    -- if any captured view lacks it, so the branch cannot be needed and
    -- does not exist to be taken by accident.
    execute format('create view public.%I with (security_invoker = true) as %s',
                   r.name, r.def);
    -- Supabase's standard grants. A recreated view has none, and a view
    -- nobody may select from fails as an empty screen, not an error.
    execute format('grant select on public.%I to anon, authenticated, service_role', r.name);
  end loop;
end $$;

commit;

-- ── STEP 2 — verify ───────────────────────────────────────────────────────
do $$
declare
  v_expr text; v_shop uuid; v_actor uuid; v_n int; v_opts text;
  v_b15 uuid; v_b19 uuid; v_b10 uuid;
begin
  select generation_expression into v_expr from information_schema.columns
   where table_schema='public' and table_name='sales_bills' and column_name='is_vip';
  raise notice '% | is_vip is still GENERATED', v_expr is not null;
  raise notice '% | …and the threshold is now 15 (%)',
    v_expr like '%15%' and v_expr not like '%20%', v_expr;
  raise notice '% | …and it reads the override first',
    v_expr like '%vip_override%';

  -- ── the views came back, with what they had ───────────────────────────
  select count(*) into v_n from _vip_views v
   where not exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                      where n.nspname='public' and c.relkind='v' and c.relname = v.name);
  raise notice '% | every view that was dropped is back (% missing)', v_n = 0, v_n;

  -- Only the ones that HAD security_invoker must still have it. Requiring
  -- it of all of them would pass or fail for the wrong reason.
  select count(*) into v_n from _vip_views v
    join pg_class c on c.relname = v.name
    join pg_namespace n on n.oid = c.relnamespace and n.nspname='public'
   where v.opts like '%security_invoker=true%'
     and coalesce(c.reloptions::text,'') not like '%security_invoker=true%';
  raise notice '% | …and none lost security_invoker (% lost it)', v_n = 0, v_n;

  select count(*) into v_n from _vip_views v
   where not exists (select 1 from information_schema.role_table_grants g
                      where g.table_schema='public' and g.table_name = v.name
                        and g.privilege_type='SELECT' and g.grantee='authenticated');
  raise notice '% | …and all are readable by authenticated (% not)', v_n = 0, v_n;

  -- And the definitions are the ones that were there, not something retyped.
  select count(*) into v_n
    from _vip_views v
    join pg_class c on c.relname = v.name
    join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
   where pg_get_viewdef(c.oid, true) = v.def;
  raise notice '% | …and byte-identical to what was captured (% of %)',
    v_n = (select count(*) from _vip_views), v_n, (select count(*) from _vip_views);

  -- ── the threshold, on real bills ──────────────────────────────────────
  select id into v_shop from branches where active and pos_branch_code is not null limit 1;
  select id into v_actor from profiles where portal_role is not null limit 1;
  if v_shop is null or v_actor is null then
    raise notice 'SKIPPED | no shop with a POS, or nobody to attribute to'; return;
  end if;

  delete from sales_bills where bill_number like 'PROBE-109%';

  insert into sales_bills (branch_id, bill_date, bill_number, gross_amount,
                           discount_amount, net_amount, discount_pct)
  values (v_shop, business_today(), 'PROBE-109-15', 1000, 150, 850, 15)
  returning id into v_b15;
  insert into sales_bills (branch_id, bill_date, bill_number, gross_amount,
                           discount_amount, net_amount, discount_pct)
  values (v_shop, business_today(), 'PROBE-109-19', 1000, 190, 810, 19)
  returning id into v_b19;
  insert into sales_bills (branch_id, bill_date, bill_number, gross_amount,
                           discount_amount, net_amount, discount_pct)
  values (v_shop, business_today(), 'PROBE-109-10', 1000, 100, 900, 10)
  returning id into v_b10;

  raise notice '% | a 15%% bill is VIP, which it was not before',
    (select is_vip from sales_bills where id = v_b15);
  raise notice '% | a 19%% bill is VIP', (select is_vip from sales_bills where id = v_b19);
  -- The control. If everything came out VIP the two above would pass and
  -- mean nothing.
  raise notice '% | and a 10%% bill is NOT',
    (select not is_vip from sales_bills where id = v_b10);

  -- ── the override, both ways ───────────────────────────────────────────
  update sales_bills set vip_override = true, vip_override_by = v_actor,
         vip_override_at = now(), vip_override_reason = 'probe: staff purchase'
   where id = v_b10;
  raise notice '% | a person can mark a 10%% bill VIP',
    (select is_vip from sales_bills where id = v_b10);

  update sales_bills set vip_override = false, vip_override_by = v_actor,
         vip_override_at = now(), vip_override_reason = 'probe: promotion, not VIP'
   where id = v_b15;
  raise notice '% | …and can UN-mark a 15%% bill',
    (select not is_vip from sales_bills where id = v_b15);

  update sales_bills set vip_override = null, vip_override_by = null,
         vip_override_at = null, vip_override_reason = null
   where id = v_b15;
  raise notice '% | clearing the override returns it to the rule',
    (select is_vip from sales_bills where id = v_b15);

  -- ── an override must say who and why ──────────────────────────────────
  begin
    update sales_bills set vip_override = true where id = v_b19;
    raise notice 'f | AN OVERRIDE WITH NO AUTHOR WAS ACCEPTED';
  exception when check_violation then
    raise notice 't | an override with no author or reason is refused';
  end;

  -- ── and commission sees the final marking, not the rule ───────────────
  raise notice '% | the view commission reads counts the overridden bill',
    (select vip_bills >= 1 from sales_daily_totals
      where branch_id = v_shop and bill_date = business_today());

  delete from sales_bills where bill_number like 'PROBE-109%';
  select count(*) into v_n from sales_bills where bill_number like 'PROBE-109%';
  raise notice '% | the verify block left nothing behind (%)', v_n = 0, v_n;

  -- ── what this does to the pools, here ─────────────────────────────────
  select count(*) into v_n from sales_bills
   where discount_pct >= 15 and discount_pct < 20;
  raise notice 'INFO    | % real bill(s) move from non-VIP to VIP on THIS', v_n;
  raise notice 'INFO    |   database. If that is 0, the pools here cannot';
  raise notice 'INFO    |   change and a before/after comparison on UAT is';
  raise notice 'INFO    |   VACUOUS. Read the figures on production with';
  raise notice 'INFO    |   supabase/prod/109-preview-vip-15.sql first.';
end $$;

drop table if exists _vip_views;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   Drop the three views, then:
--   alter table sales_bills drop column is_vip;
--   alter table sales_bills add column is_vip boolean
--     generated always as (coalesce(discount_pct, 0::numeric) >= 20::numeric) stored;
--   alter table sales_bills
--     drop constraint if exists sales_bills_vip_override_is_attributed,
--     drop column if exists vip_override, drop column if exists vip_override_by,
--     drop column if exists vip_override_at, drop column if exists vip_override_reason;
--   …then recreate the three views with security_invoker and grant select.
