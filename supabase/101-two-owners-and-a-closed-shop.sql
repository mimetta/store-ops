-- ═══════════════════════════════════════════════════════════════════════════
-- 101 — three categories get their owners; DCP has closed
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 100   (feedback_touchpoints.hint, and the places added there)
--
-- ── OWNERS ────────────────────────────────────────────────────────────────
--
-- Three categories have had no owner since 073 created the column, so the
-- hint under them read "nobody". Pimchi and Pimcha are TWO people — Pimcha
-- is Chawanphat Baokun — and both own all three, so the field reads
-- "Pimchi & Pimcha".
--
-- `owner_name` is deliberately TEXT and not a foreign key to `profiles`.
-- That was 073's decision and it still holds: the owner of a feedback
-- category is a person in the business, who may not have a Store Ops login
-- at all, and a FK would make this migration depend on two accounts
-- existing. It is a label on a screen, not an identity the system acts on.
--
-- The cost of that is real and worth saying: nothing checks the spelling,
-- and renaming somebody means finding this string. If owners ever need to
-- be acted on — assigned work, notified — this becomes a FK and that is a
-- different migration.
--
-- ── DCP HAS CLOSED ────────────────────────────────────────────────────────
--
-- Deactivated, not deleted. `customer_feedback.touchpoint_code` is a
-- RESTRICT foreign key, so a used touchpoint cannot be deleted — and that
-- is the behaviour we want even though DCP happens to have no entries
-- today. A shop that closes does not unhappen.
--
-- `active = false` takes it out of the picker. Past entries keep pointing
-- at it and keep resolving, and the API keeps counting them under `dcp`.
--
-- `Comma And - DCP` is a different place and stays. With DCP gone from the
-- list, the pair that could not be told apart is no longer a pair — which
-- is why no hint is needed and `hint` stays empty.

begin;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

update public.feedback_categories
   set owner_name = 'Pimchi & Pimcha'
 where code in ('product_understanding', 'experience', 'retention');

update public.feedback_touchpoints
   set active = false
 where code = 'dcp';

commit;

-- ── STEP 2 — verify ───────────────────────────────────────────────────────
do $$
declare v_n int; v_names text;
begin
  select count(*) into v_n from feedback_categories
   where owner_name = 'Pimchi & Pimcha';
  raise notice '% | three categories name both owners (%)', v_n = 3, v_n;

  -- The two that already had an owner must be UNTOUCHED. A broad update is
  -- one WHERE clause away from relabelling somebody else's categories.
  select string_agg(distinct owner_name, ', ') into v_names
    from feedback_categories where code in ('scent', 'product_value');
  raise notice '% | and Peem still owns the other two (%)', v_names = 'Peem', v_names;

  select count(*) into v_n from feedback_categories where owner_name is null;
  raise notice '% | no category is left without an owner (%)', v_n = 0, v_n;

  -- ── DCP ────────────────────────────────────────────────────────────────
  raise notice '% | DCP is no longer offered',
    (select not active from feedback_touchpoints where code = 'dcp');

  raise notice '% | …but the row is still there, so past entries resolve',
    exists (select 1 from feedback_touchpoints where code = 'dcp');

  -- RESTRICT is what makes "deactivate, never delete" the only safe answer.
  -- Asserted rather than assumed: if this key were ever relaxed, somebody
  -- would eventually delete a closed shop and take its history with it.
  raise notice '% | and a used touchpoint still cannot be deleted',
    (select pg_get_constraintdef(oid) like '%RESTRICT%' from pg_constraint
      where conrelid = 'public.customer_feedback'::regclass
        and conname = 'customer_feedback_touchpoint_code_fkey');

  raise notice '% | Comma And - DCP is a different place and stays',
    (select active from feedback_touchpoints where code = 'comma_and_dcp');

  -- Entries filed at DCP before it closed. Zero today; the assertion is
  -- about them SURVIVING, so it reports the number rather than requiring
  -- one — an entry count is a fact about today, not about the code.
  select count(*) into v_n from customer_feedback where touchpoint_code = 'dcp';
  raise notice 'INFO    | % entry/entries are filed at DCP and keep resolving', v_n;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   update feedback_categories set owner_name = null
--    where code in ('product_understanding','experience','retention');
--   update feedback_touchpoints set active = true where code = 'dcp';
