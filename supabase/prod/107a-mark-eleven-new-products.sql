-- ═══════════════════════════════════════════════════════════════════════════
-- prod/107a — mark eleven products as new, by name
-- ═══════════════════════════════════════════════════════════════════════════
--
-- PRODUCTION ONLY. Run with:
--   node scripts/prod/apply-migration.mjs supabase/prod/107a-mark-eleven-new-products.sql
--
-- REQUIRES: 110   (products.npd_end_date — a mark needs BOTH dates now)
--
-- ── WHY THE MATCHING IS IN HERE AND NOT IN A BRIEF ────────────────────────
--
-- The eleven names were given as text. Matching them to products means
-- reading the product list they belong to, and **that list is production's**
-- — I cannot reach it from here, and UAT is not a stand-in: its 735 rows
-- came from the AccCloud sync and production's came from people typing.
--
-- So the script does the matching on the database it is run against, and
-- the names below are the only thing taken on trust. Nothing here asserts
-- which products exist. That is the difference between matching and
-- guessing, and this project has shipped a guess stated as a fact before.
--
-- ── WHAT IT WILL AND WILL NOT DO ──────────────────────────────────────────
--
--   EXACT              one product, name identical     → marked
--   IGNORING CASE      one product, differs only in
--                      capitalisation or outer spaces  → marked, and SAID
--   ALREADY NEW        already has a start date        → left alone
--   AMBIGUOUS          more than one product matches   → NOT marked
--   NOT FOUND          nothing matches                 → NOT marked
--
-- The last two are reported with up to five near-miss candidates each, so
-- the answer to "which product did you mean" is on the screen rather than
-- in somebody's head. **Nothing is marked on a near miss.** A product whose
-- name differs by a word is a different row, and on UAT that distinction is
-- real: `wood care essentials` and `wood care essentials set` both exist as
-- names there, and `wood decor cleaner 150 ml (mandarin & mosswood scent)`
-- is given here while UAT holds `wood decor cleaner (mandarin & mosswood)
-- 150 ml` — same words, different order. Either could be right and only a
-- person knows which.
--
-- ── RE-RUNNABLE ───────────────────────────────────────────────────────────
--
-- Only a product with NO start date is marked. Re-running after adding the
-- missing products picks up the new ones and does not move the date on any
-- product already marked — so the start date stays the day it was really
-- set, not the day somebody last ran this.
--
-- ── END DATES ─────────────────────────────────────────────────────────────
--
-- This file originally set a START only, because 088 derived the end as
-- start + 3 months. **110 stores the end**, and its CHECK
-- `products_npd_has_both_dates` allows both dates or neither — so the
-- original file would now be refused outright by the database.
--
-- It sets both: start today, end three months on, which is the same window
-- the old derivation produced. `npd_window_end()` is called rather than
-- the interval being retyped, so the two cannot drift.

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
declare v_admin uuid;
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema='public' and table_name='products'
                    and column_name='npd_start_date') then
    raise exception '088 has not been applied here: products.npd_start_date is missing.';
  end if;
  -- 110. Without it the UPDATE below would set a start with no end, which
  -- products_npd_has_both_dates refuses — failing the whole file rather
  -- than marking anything. Better to say why, up front.
  if not exists (select 1 from information_schema.columns
                  where table_schema='public' and table_name='products'
                    and column_name='npd_end_date') then
    raise exception '110 has not been applied here: products.npd_end_date is '
      'missing, and a new-product mark now needs both dates.';
  end if;

  -- The CHECK added by 088 (products_npd_is_attributed) requires BOTH
  -- npd_set_by and npd_set_at whenever a start date is set, so a missing
  -- account would fail every row halfway through. Refuse up front with a
  -- sentence instead.
  select id into v_admin from profiles where lower(email) = 'admin@mimetta.co';
  if v_admin is null then
    raise exception 'No profile with email admin@mimetta.co on this database. '
      'Nothing was marked. Check the address, or say who should be recorded '
      'as having set these.';
  end if;
  raise notice 'INFO    | attributing to admin@mimetta.co (%)', v_admin;
end $$;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

-- The names as given. The ONLY thing in this file taken on trust.
-- NOT `on commit drop`. These two tables are read by the report in STEP 2,
-- which runs AFTER the `commit;` below — and `on commit drop` destroys them
-- at exactly that point, leaving the report querying a table that no longer
-- exists. Measured, not feared: the first rehearsal died on
-- `relation "_npd_wanted" does not exist`. Dropped explicitly at the end
-- instead, with `if exists` so a second run in one session is fine.
drop table if exists _npd_wanted;
create temporary table _npd_wanted (n text primary key);
insert into _npd_wanted (n) values
  ('hair and body fragrance mist 75 ml (charlene rose)'),
  ('hair and body fragrance mist 75 ml (tuscan meadow)'),
  ('hair and body fragrance mist 75 ml (wildrose valley)'),
  ('wood decor cleaner 150 ml (mandarin & mosswood scent)'),
  ('wood decor polish 150 ml (mandarin & mosswood scent)'),
  ('kitchenware wood polish 120 ml'),
  ('wood care essentials'),
  ('Vacation Kit (charlene rose)'),
  ('Studio set 1 (charlene rose)'),
  ('Studio set 2 (pine forest, serene tea)'),
  ('Studio set 3 (white tea retreats, neroli garden)');

-- How each name resolves against THIS database's product list.
drop table if exists _npd_match;
create temporary table _npd_match as
with exact as (
  select w.n, p.id, p.sku, p.name, p.npd_start_date, 'EXACT' as how
    from _npd_wanted w join products p on p.name = w.n
),
loose as (
  -- Only consulted for a name with no exact match. Case and surrounding
  -- spaces only — never word order, never a missing word.
  select w.n, p.id, p.sku, p.name, p.npd_start_date, 'IGNORING CASE' as how
    from _npd_wanted w
    join products p on lower(btrim(p.name)) = lower(btrim(w.n))
   where not exists (select 1 from exact e where e.n = w.n)
),
resolved as (select * from exact union all select * from loose)
select b.n, b.id, b.sku, b.name, b.npd_start_date, b.how,
       count(*) over (partition by b.n) as hits
  from resolved b;

-- Mark only a name that resolves to exactly ONE product which is not
-- already new. `hits = 1` is what keeps an ambiguous name untouched.
update products p
   set npd_start_date = public.business_today(),
       -- Three months on, from the function rather than a retyped
       -- interval, so this and 088's default cannot drift apart.
       npd_end_date   = public.npd_window_end(public.business_today()),
       npd_set_by     = (select id from profiles where lower(email) = 'admin@mimetta.co'),
       npd_set_at     = now()
  from _npd_match m
 where p.id = m.id
   and m.hits = 1
   -- UNCHANGED, and it is the line that makes this re-runnable: only a
   -- product with NO start date is touched, so a date already set — by an
   -- earlier run or by somebody on the Product page — is never moved.
   and p.npd_start_date is null;

commit;

-- ── STEP 2 — verify, and the report ───────────────────────────────────────
do $$
declare
  r record; v_marked int := 0; v_todo int := 0; v_cand text;
begin
  raise notice 'INFO    | ─────────────────────────────────────────────────';
  raise notice 'INFO    | eleven names, and what each one found';
  raise notice 'INFO    | ─────────────────────────────────────────────────';

  for r in
    select w.n,
           coalesce(max(m.hits), 0) as hits,
           max(m.how)  as how,
           max(m.sku)  as sku,
           max(m.name) as name,
           max(m.id::text) as id
      from _npd_wanted w
      left join _npd_match m on m.n = w.n
     group by w.n
     order by w.n
  loop
    if r.hits = 1 then
      -- Read the row back rather than trusting the UPDATE's reach: an
      -- UPDATE filtered to zero rows reports success for changing nothing.
      if exists (select 1 from products p
                  where p.id = r.id::uuid and p.npd_start_date is not null
                    and p.npd_end_date is not null) then
        v_marked := v_marked + 1;
        raise notice 't | %  →  % (% to %)  [%]',
          rpad(left(r.n, 40), 40), r.sku,
          (select npd_start_date from products where id = r.id::uuid),
          (select npd_end_date from products where id = r.id::uuid), r.how;
      else
        raise notice 'f | % → matched % but was NOT marked', left(r.n, 44), r.sku;
      end if;

    elsif r.hits > 1 then
      v_todo := v_todo + 1;
      raise notice 'TODO    | AMBIGUOUS: "%" matches % products:', r.n, r.hits;
      for v_cand in
        select '    ' || m2.sku || '  "' || m2.name || '"'
          from _npd_match m2 where m2.n = r.n order by m2.sku
      loop raise notice 'TODO    | %', v_cand; end loop;

    else
      v_todo := v_todo + 1;
      raise notice 'TODO    | NOT IN THE PRODUCT LIST: "%"', r.n;
      -- Near misses, for the report ONLY. Matched on the first three words
      -- so a difference in word order or a trailing word still surfaces —
      -- which is exactly how these eleven differ on UAT.
      for v_cand in
        select '    ' || p.sku || '  "' || p.name || '"'
          from products p
         where p.name ilike '%' ||
               (select string_agg(w2, ' ') from (
                  select unnest(string_to_array(btrim(r.n), ' ')) w2 limit 3) t)
               || '%'
         order by p.name
         limit 5
      loop raise notice 'TODO    | near miss: %', v_cand; end loop;
    end if;
  end loop;

  raise notice 'INFO    | ─────────────────────────────────────────────────';
  raise notice 'INFO    | % of 11 marked as new, % still to sort out',
    v_marked, v_todo;
  raise notice 'INFO    | Start is today, end three months on. Add any';
  raise notice 'INFO    |  missing product, then run this file again — it';
  raise notice 'INFO    |  never moves a date already set, so re-running is';
  raise notice 'INFO    |  safe and picks up only what was added since.';

  -- A product marked as new must satisfy 088's attribution CHECK. Asserted
  -- rather than assumed: the constraint would have refused the UPDATE, but
  -- saying so here is what makes the run self-evidencing.
  raise notice '% | every product marked here records who set it and when',
    not exists (select 1 from products
                 where npd_start_date is not null
                   and (npd_set_by is null or npd_set_at is null));
  -- 110's rule, asserted rather than trusted to the CHECK: the CHECK would
  -- have refused the UPDATE, but saying so here is what makes the run
  -- self-evidencing.
  raise notice '% | …and carries BOTH dates, with the end after the start',
    not exists (select 1 from products
                 where npd_start_date is not null
                   and (npd_end_date is null or npd_end_date <= npd_start_date));
end $$;

-- The report is done with them.
drop table if exists _npd_match;
drop table if exists _npd_wanted;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   Only the rows this script set today, by the admin account:
--   update products set npd_start_date = null, npd_end_date = null,
--          npd_set_by = null, npd_set_at = null
--    where npd_start_date = public.business_today()
--      and npd_set_by = (select id from profiles where lower(email)='admin@mimetta.co');
