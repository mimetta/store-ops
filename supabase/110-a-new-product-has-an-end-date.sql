-- ═══════════════════════════════════════════════════════════════════════════
-- 110 — a new product has an end date of its own
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 090   (sales_product_rows, which this rewrites)
--
-- -- fn-version: 110 on is_npd_on
--
-- ── WHAT 088 ASSUMED, AND WHY IT HAS TO STOP ──────────────────────────────
--
-- 088 stored a START date and COMPUTED the end: `start + 3 months`, in
-- `npd_window_end()`. Every new product was new for exactly three months,
-- and nothing could say otherwise.
--
-- That is a rule pretending to be data. A launch that runs six weeks and a
-- launch that runs five months are both real, and the three-month answer
-- was right only because nobody had been asked. So the end date is STORED,
-- and three months becomes what the FORM offers rather than what the
-- database believes.
--
-- ── EXISTING MARKS KEEP WHAT THEY ALREADY MEANT ───────────────────────────
--
-- Backfilled as `npd_window_end(npd_start_date)` — the same date they
-- resolved to this morning. Not today + 3 months, which would silently
-- extend every current launch; and not NULL, which would end them all. A
-- migration that changes a rule must leave the rows it finds meaning
-- exactly what they meant.
--
-- ── BOTH DATES OR NEITHER ─────────────────────────────────────────────────
--
-- A CHECK, because "new from March, ending never" is not a thing anybody
-- means — it is a half-finished edit. With the end stored, a missing one
-- would make `is_npd_on` answer false for ever and the product would
-- quietly stop being new with nothing on screen saying so.
--
-- ── was_npd_on IS DROPPED, NOT LEFT LYING ─────────────────────────────────
--
-- It takes a start date and derives the end, so it cannot answer the new
-- question and would answer the OLD one confidently if anything called it.
-- `sales_product_rows` is its only caller — checked in the catalogue, not
-- assumed — and that view is rewritten here, so it goes. A superseded
-- function that still returns a plausible answer is how 066 happened.

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
declare v_n int;
begin
  if to_regprocedure('public.npd_window_end(date)') is null then
    raise exception '088 has not been applied here: npd_window_end is missing.';
  end if;
  if to_regclass('public.sales_product_rows') is null then
    raise exception '089/090 have not been applied here: sales_product_rows is missing.';
  end if;

  -- Only this one view may call was_npd_on. If something else has started
  -- to, dropping it would break that silently.
  select count(*) into v_n
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'v'
     and pg_get_viewdef(c.oid, true) ilike '%was_npd_on%'
     and c.relname <> 'sales_product_rows';
  if v_n > 0 then
    raise exception '% other view(s) call was_npd_on. 110 only rewrites '
      'sales_product_rows and will not drop a function still in use.', v_n;
  end if;
end $$;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

alter table public.products
  add column if not exists npd_end_date date;

comment on column public.products.npd_end_date is
  'The day a product stops being new — STORED, not derived. 088 computed '
  'start + 3 months and could not express a launch of any other length. '
  'Three months is now what the form offers, not what the database '
  'believes. 110.';

-- Existing marks keep the date they already resolved to.
update public.products
   set npd_end_date = public.npd_window_end(npd_start_date)
 where npd_start_date is not null
   and npd_end_date is null;

do $$ begin
  if not exists (select 1 from pg_constraint
                  where conrelid='public.products'::regclass
                    and conname='products_npd_has_both_dates') then
    alter table public.products
      add constraint products_npd_has_both_dates
      check ((npd_start_date is null and npd_end_date is null)
          or (npd_start_date is not null and npd_end_date is not null
              and npd_end_date > npd_start_date));
  end if;
end $$;

-- ── the question, asked properly ──────────────────────────────────────────
do $$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('is_npd_on', '110');
  end if;
end $$;

create or replace function public.is_npd_on(
  p_start date, p_end date, p_on date
) returns boolean
language sql
immutable
as $$
  -- fn-version: 110
  --
  -- Half-open, exactly as 088's was: new ON the start date, not new ON the
  -- end date. Changing that would move a month's worth of NPD sales on
  -- every existing product, which is not what "give it its own end date"
  -- asked for.
  select case
    when p_start is null or p_end is null or p_on is null then false
    else p_on >= p_start and p_on < p_end
  end
$$;

comment on function public.is_npd_on is
  'Was this product new on that day? Reads the STORED end date. Replaces '
  'was_npd_on, which derived the end from the start and could only ever '
  'answer the three-month question. 110.';

-- ── the view ──────────────────────────────────────────────────────────────
--
-- `create or replace view` is POSITIONAL and silently drops
-- `security_invoker`, so the definition is taken from the catalogue, the
-- two call sites are substituted, and the option is re-asserted below.
do $$
declare v_def text; v_new text;
begin
  select pg_get_viewdef('public.sales_product_rows'::regclass, true) into v_def;

  -- ALREADY CONVERTED is not the same as UNRECOGNISED, and the first draft
  -- could not tell them apart: on a second run the substitutions matched
  -- nothing and the file refused itself with "not the shape 110 expects".
  -- A migration has to be re-runnable, so the done case is detected first
  -- and says so.
  if v_def ilike '%is_npd_on%'
     and v_def not ilike '%was_npd_on%'
     and v_def not ilike '%npd_window_end%' then
    raise notice 'sales_product_rows already reads the stored end date — '
      'nothing to rewrite.';
    -- Re-asserted anyway: it costs nothing, and `create or replace view`
    -- drops this option, so a hand-edit between runs cannot leave it off.
    execute 'alter view public.sales_product_rows set (security_invoker = true)';
    -- (An `alter` is right HERE: there is nothing to recreate, only an
    -- option to be sure of.)
    return;
  end if;

  v_new := replace(v_def,
    'npd_window_end(pr.npd_start_date) AS npd_ends_on',
    'pr.npd_end_date AS npd_ends_on');
  v_new := replace(v_new,
    'was_npd_on(pr.npd_start_date, v.bill_date) AS was_npd',
    'is_npd_on(pr.npd_start_date, pr.npd_end_date, v.bill_date) AS was_npd');
  -- The new column has to be in the GROUP BY or the view will not build.
  v_new := replace(v_new,
    'pr.npd_start_date, v.is_vip',
    'pr.npd_start_date, pr.npd_end_date, v.is_vip');

  -- A substitution that matched nothing would leave the view reading the
  -- old function and this migration would report success. Refuse instead.
  if v_new = v_def then
    raise exception 'Neither call site was found in sales_product_rows. Its '
      'definition is not the shape 110 expects; nothing was changed.';
  end if;
  if v_new like '%was_npd_on%' or v_new like '%npd_window_end%' then
    raise exception 'sales_product_rows still calls the old helper after '
      'substitution. Refusing to install a half-converted view.';
  end if;

  -- The option goes INSIDE the create, not in a follow-up `alter`. Two
  -- reasons: there is then no instant where the view exists without it,
  -- and check:view-invoker can SEE it — it flagged the two-statement form
  -- and was right that it could not tell the difference.
  execute 'create or replace view public.sales_product_rows'
       || ' with (security_invoker = true) as ' || v_new;
end $$;

drop function if exists public.was_npd_on(date, date);

commit;

-- ── STEP 2 — verify ───────────────────────────────────────────────────────
do $$
declare
  v_id uuid; v_actor uuid; v_n int; v_end date; v_start date;
begin
  raise notice '% | products.npd_end_date exists',
    exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='products'
               and column_name='npd_end_date');

  raise notice '% | is_npd_on reads a STORED end date',
    to_regprocedure('public.is_npd_on(date,date,date)') is not null;
  raise notice '% | and was_npd_on, which could not, is gone',
    to_regprocedure('public.was_npd_on(date,date)') is null;

  raise notice '% | sales_product_rows no longer calls the old helper',
    (select pg_get_viewdef('public.sales_product_rows'::regclass, true)
             not ilike '%was_npd_on%');
  -- The trap CLAUDE.md records: `create or replace view` drops this.
  raise notice '% | …and is still security_invoker',
    (select coalesce(reloptions::text,'') like '%security_invoker=true%'
       from pg_class where oid = 'public.sales_product_rows'::regclass);

  -- ── existing marks keep what they meant ───────────────────────────────
  select count(*) into v_n from products
   where npd_start_date is not null and npd_end_date is null;
  raise notice '% | every existing mark has an end date now (% without)', v_n = 0, v_n;

  select count(*) into v_n from products
   where npd_start_date is not null
     and npd_end_date <> public.npd_window_end(npd_start_date);
  raise notice '% | …and it is the date it already resolved to (% moved)', v_n = 0, v_n;

  -- ── a launch of any length ────────────────────────────────────────────
  select id into v_actor from profiles where portal_role is not null limit 1;
  delete from products where sku like 'PROBE-110%';
  insert into products (sku, name, type, active, source,
                        npd_start_date, npd_end_date, npd_set_by, npd_set_at)
  values ('PROBE-110-SKU', 'Probe 110', 'fg', true, 'manual',
          business_today() - 10, business_today() + 32, v_actor, now())
  returning id into v_id;
  select npd_start_date, npd_end_date into v_start, v_end
    from products where id = v_id;
  raise notice '% | a six-week launch can be recorded (% to %)',
    v_end = business_today() + 32, v_start, v_end;

  raise notice '% | it is new today', public.is_npd_on(v_start, v_end, business_today());
  raise notice '% | …and was not the day before it started',
    not public.is_npd_on(v_start, v_end, v_start - 1);
  -- Half-open, same as 088. Asserted so a later change cannot move a
  -- month of NPD sales without failing here first.
  raise notice '% | …is new ON the start date', public.is_npd_on(v_start, v_end, v_start);
  raise notice '% | …and NOT new on the end date',
    not public.is_npd_on(v_start, v_end, v_end);

  -- ── both dates or neither ─────────────────────────────────────────────
  begin
    update products set npd_end_date = null where id = v_id;
    raise notice 'f | A START DATE WITH NO END WAS ACCEPTED';
  exception when check_violation then
    raise notice 't | a start date with no end is refused';
  end;
  begin
    update products set npd_end_date = npd_start_date - 1 where id = v_id;
    raise notice 'f | AN END BEFORE THE START WAS ACCEPTED';
  exception when check_violation then
    raise notice 't | an end before the start is refused';
  end;

  -- Clearing BOTH is how a product stops being new, and must still work.
  update products set npd_start_date = null, npd_end_date = null,
         npd_set_by = null, npd_set_at = null where id = v_id;
  raise notice '% | clearing both ends the mark',
    (select npd_start_date is null from products where id = v_id);

  delete from products where id = v_id;
  select count(*) into v_n from products where sku like 'PROBE-110%';
  raise notice '% | the verify block left nothing behind (%)', v_n = 0, v_n;

  select count(*) into v_n from products where npd_start_date is not null;
  raise notice 'INFO    | % product(s) are marked as new here', v_n;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   Recreate was_npd_on(date,date) from 088, rewrite sales_product_rows to
--   call it and npd_window_end again (re-asserting security_invoker), then:
--   drop function if exists public.is_npd_on(date,date,date);
--   alter table public.products
--     drop constraint if exists products_npd_has_both_dates,
--     drop column if exists npd_end_date;
