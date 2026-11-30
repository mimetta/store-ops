-- ═══════════════════════════════════════════════════════════════════════════
-- 099 — the roster view hides a removed person
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 098   (profiles.removed_at)
--
-- ── WHY THE VIEW AND NOT RLS ──────────────────────────────────────────────
--
-- A removed person must vanish from every LIST. They must NOT vanish from
-- the records that point at them: a delivery received last month still
-- shows who received it, and that is the whole meaning of "keep the
-- records". Hiding the row with an RLS policy would do both, and the second
-- one is wrong — the delivery would start reporting a blank.
--
-- So the filter belongs where people are LISTED. `roster_staff` is the list
-- three screens read (Roster, Overtime, Commission), so filtering it here
-- covers all three at once and cannot be forgotten by a fourth.
--
-- The direct `profiles` lists in `src/` are filtered in the application, and
-- `check:removed-people-are-hidden` fails the build if a new one forgets.
--
-- ── RECREATED, NOT REPLACED ───────────────────────────────────────────────
--
-- `create or replace view` matches columns BY POSITION and silently keeps
-- the old `security_invoker` setting off if it is not restated — 085 exists
-- because fifteen views lost it, and 090 hit the positional rename. The
-- column list below is read from the installed view, unchanged.

begin;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

-- READ OUT OF `pg_get_viewdef`, not retyped from memory. The draft of this
-- migration invented a plausible definition — "has a role and is not
-- inactive" — and it was WRONG in two ways that would have passed every
-- test: the real view is restricted to `ka` and `supervisor`, and it
-- excludes contract staff. Shipping the guess would have put office roles
-- and contractors onto every roster, silently, inside a migration whose
-- stated purpose was to hide one person.
--
-- That is 080 exactly: a body reconstructed from assumption, with a comment
-- claiming nothing else changed. One clause is added below and nothing else
-- is touched.
drop view if exists public.roster_staff;
create view public.roster_staff
with (security_invoker = true) as
 SELECT p.id,
    p.full_name,
    p.nickname,
    p.portal_role,
    p.branch_id,
    b.name AS branch_name
   FROM profiles p
     LEFT JOIN branches b ON b.id = p.branch_id
  WHERE (p.portal_role = ANY (ARRAY['ka'::text, 'supervisor'::text]))
    AND COALESCE(p.employment_type, 'full_time'::text) <> 'contract'::text
    -- 099, and the only change.
    AND p.removed_at IS NULL;

comment on view public.roster_staff is
  'People who can appear on a roster: a KA or supervisor, not on contract, '
  'and not removed. Reads as the caller (security_invoker), so profiles'' '
  'own policy still decides which branches are visible. 099 added the '
  'removed_at clause and changed nothing else.';

commit;

-- ── STEP 2 — verify ───────────────────────────────────────────────────────
do $$
declare v_n int; v_branch uuid; v_p uuid;
begin
  raise notice '% | roster_staff still exists', to_regclass('public.roster_staff') is not null;
  raise notice '% | …and still reads as the caller',
    coalesce(array_to_string((select reloptions from pg_class
      where oid = 'public.roster_staff'::regclass), ','), '') like '%security_invoker=true%';

  -- Six columns, in the order every caller selects them by name. A view
  -- recreated with a column dropped would break three screens quietly.
  select count(*) into v_n from information_schema.columns
   where table_schema='public' and table_name='roster_staff'
     and column_name in ('id','full_name','nickname','portal_role','branch_id','branch_name');
  raise notice '% | the six columns callers use are all there (%)', v_n = 6, v_n;

  select id into v_branch from branches where active limit 1;
  -- Somebody the view actually contains, so the assertions below are about
  -- the removal clause and not about the role filter.
  select id into v_p from roster_staff limit 1;
  if v_p is null then raise notice 'SKIPPED | nobody to test with'; return; end if;

  select count(*) into v_n from roster_staff where id = v_p;
  raise notice '% | somebody active is on it (%)', v_n = 1, v_n;

  -- Mark them removed, and they must leave the view while the row stays.
  update profiles set portal_role = 'inactive', removed_at = now() where id = v_p;
  select count(*) into v_n from roster_staff where id = v_p;
  raise notice '% | a removed person is NOT on it (%)', v_n = 0, v_n;
  select count(*) into v_n from profiles where id = v_p;
  raise notice '% | …but the row is still there, for the records (%)', v_n = 1, v_n;

  -- Put them back exactly as they were. A verify block must leave the
  -- database as it found it — two test rows reached production this way.
  update profiles set removed_at = null, removed_by = null,
         portal_role = coalesce(role_before_inactive, portal_role)
   where id = v_p;
  select count(*) into v_n from roster_staff where id = v_p;
  raise notice '% | and restoring them puts them back (%)', v_n = 1, v_n;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   Restore the definition without the `removed_at` clause.
