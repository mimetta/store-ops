-- ═══════════════════════════════════════════════════════════════════════════
-- prod/107a — mark eleven products as new, by name
-- ═══════════════════════════════════════════════════════════════════════════
--
-- PRODUCTION ONLY. Run with:
--   node scripts/prod/apply-migration.mjs supabase/prod/107a-mark-eleven-new-products.sql
--
-- REQUIRES: 088   (products.npd_start_date, npd_set_by, npd_set_at)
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
-- Not set, because there is no column for one yet: 088 gives a start date
-- and the three-month default follows from it. Step 3(d) brings an explicit
-- end date, and these eleven keep the current default until it does.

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
       npd_set_by     = (select id from profiles where lower(email) = 'admin@mimetta.co'),
       npd_set_at     = now()
  from _npd_match m
 where p.id = m.id
   and m.hits = 1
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
                  where p.id = r.id::uuid and p.npd_start_date is not null) then
        v_marked := v_marked + 1;
        raise notice 't | %  →  % (%)  [%]',
          rpad(left(r.n, 46), 46), r.sku, r.name, r.how;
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
  raise notice 'INFO    | Start date is today; no end date is set, because';
  raise notice 'INFO    |  there is no column for one until step 3(d). Add';
  raise notice 'INFO    |  any missing product, then run this file again —';
  raise notice 'INFO    |  it will not move the date on anything already set.';

  -- A product marked as new must satisfy 088's attribution CHECK. Asserted
  -- rather than assumed: the constraint would have refused the UPDATE, but
  -- saying so here is what makes the run self-evidencing.
  raise notice '% | every product marked here records who set it and when',
    not exists (select 1 from products
                 where npd_start_date is not null
                   and (npd_set_by is null or npd_set_at is null));
end $$;

-- The report is done with them.
drop table if exists _npd_match;
drop table if exists _npd_wanted;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   Only the rows this script set today, by the admin account:
--   update products set npd_start_date = null, npd_set_by = null, npd_set_at = null
--    where npd_start_date = public.business_today()
--      and npd_set_by = (select id from profiles where lower(email)='admin@mimetta.co');
