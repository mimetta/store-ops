-- ═══════════════════════════════════════════════════════════════════════════
-- 100 — a scent, five more product categories, five more places
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 084   (is_known_person, which the new table's read policy uses)
--
-- 067 is where customer_feedback and its vocabularies come from, and the
-- first draft named that. Wrong: the read policy below calls
-- `is_known_person()`, which 084 creates, so applied in order to a database
-- that stopped at 067 this would fail on the policy. check:migration-order
-- caught it — the marker has to name the LATEST thing the file touches, not
-- the one it is conceptually about.
--
-- ── SCENT IS A TABLE, NOT A LIST IN THE CODE ──────────────────────────────
--
-- Asked for explicitly, and it is the same decision every other feedback
-- vocabulary already made: a new scent is a ROW, not a deploy. Ten today,
-- and the eleventh arrives the week somebody launches it.
--
-- OPTIONAL, and blank has a meaning: this feedback is not about a scent.
-- So the column is nullable and the API reports the absence as its own
-- bucket rather than dropping those entries — "(unrecorded)" and "not about
-- a scent" are the same answer here, and counting them is the only way the
-- totals add up to the number of entries.
--
-- ── FIVE PLACES THAT ARE NOT THE PLACES THEY LOOK LIKE ────────────────────
--
-- `Loft eyes Thong Lor` is NOT `Lofteyes`, and `Comma And - DCP` is NOT
-- `DCP`. Both existing rows are left exactly as they are; these are new
-- rows with their own codes.
--
-- Telling them apart at a glance is a real risk and it is handled by a FACT
-- the data already holds rather than by a description somebody invented:
-- `Lofteyes` is linked to a Store Ops shop and `Loft eyes Thong Lor` is
-- not, so the picker groups them under "Our shops" and "Other places" and
-- they can no longer sit side by side.
--
-- That does NOT separate `DCP` from `Comma And - DCP`: neither is a shop,
-- so both land in the same group and only their labels tell them apart.
-- A `hint` column is added for that, and deliberately LEFT EMPTY — what
-- distinguishes those two places is a business fact, and this project has
-- a standing rule that a fact about a place is not derivable from its name.
-- Filling it in is one UPDATE whenever somebody who knows says the word.
--
-- ── CASE ──────────────────────────────────────────────────────────────────
--
-- The five product categories were given as "Hair & body mist", "Body
-- lotion"… and the nine already in the table are Title Case ("Hand Soap",
-- "Ambient Parfum"). They are stored Title Case to match, because a picker
-- with two casings in it looks broken. Said out loud so it can be reversed
-- with one UPDATE if the sentence case was deliberate.

begin;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

-- ── scent ─────────────────────────────────────────────────────────────────
create table if not exists public.feedback_scents (
  code        text primary key,
  label       text not null,
  sort_order  integer not null default 0,
  active      boolean not null default true
);

comment on table public.feedback_scents is
  'The scents a customer can be talking about. A new one is a row, not a '
  'code change. Blank on an entry means the feedback is not about a '
  'scent — a real answer, not a missing one. 100.';

alter table public.feedback_scents enable row level security;
drop policy if exists "read feedback_scents" on public.feedback_scents;
create policy "read feedback_scents" on public.feedback_scents
  for select to authenticated using (public.is_known_person());
drop policy if exists "manage feedback_scents" on public.feedback_scents;
create policy "manage feedback_scents" on public.feedback_scents
  for all to authenticated
  using (public.has_capability('settings'))
  with check (public.has_capability('settings'));

insert into public.feedback_scents (code, label, sort_order) values
  ('charlene_rose',      'Charlene Rose',       1),
  ('serene_tea',         'Serene Tea',          2),
  ('pine_forest',        'Pine Forest',         3),
  ('white_tea_retreats', 'White Tea Retreats',  4),
  ('cotton_musk',        'Cotton Musk',         5),
  ('wild_mint',          'Wild Mint',           6),
  ('neroli_garden',      'Neroli Garden',       7),
  ('everpine',           'Everpine',            8),
  ('tuscan_meadow',      'Tuscan Meadow',       9),
  ('wildrose_valley',    'Wildrose Valley',    10)
on conflict (code) do update
  set label = excluded.label, sort_order = excluded.sort_order;

-- RESTRICT, like every other feedback code: a scent that has ever been
-- used can never be deleted, so a past entry can never point at nothing.
-- Deactivating it (`active = false`) takes it out of the picker and leaves
-- the history intact.
alter table public.customer_feedback
  add column if not exists scent_code text;
do $$ begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.customer_feedback'::regclass
                    and conname = 'customer_feedback_scent_code_fkey') then
    alter table public.customer_feedback
      add constraint customer_feedback_scent_code_fkey
      foreign key (scent_code) references public.feedback_scents(code) on delete restrict;
  end if;
end $$;

comment on column public.customer_feedback.scent_code is
  'Which scent the customer was talking about, if any. NULL means the '
  'feedback is not about a scent. 100.';

-- ── five more product categories ──────────────────────────────────────────
--
-- `Multiple Products` and `Other` move to the end, where a catch-all
-- belongs — otherwise every new category appears after them and the list
-- reads as if it had already finished.
insert into public.feedback_product_categories (code, label, sort_order) values
  ('hair_body_mist',   'Hair & Body Mist', 10),
  ('body_lotion',      'Body Lotion',      11),
  ('fabric_fragrance', 'Fabric Fragrance', 12),
  ('dish_soap',        'Dish Soap',        13),
  ('surface_cleaner',  'Surface Cleaner',  14)
on conflict (code) do update
  set label = excluded.label, sort_order = excluded.sort_order;

update public.feedback_product_categories set sort_order = 20 where code = 'multiple';
update public.feedback_product_categories set sort_order = 21 where code = 'other';

-- ── five more places ──────────────────────────────────────────────────────
alter table public.feedback_touchpoints
  add column if not exists hint text;

comment on column public.feedback_touchpoints.hint is
  'A short qualifier shown beside the label in the picker, for places whose '
  'names look alike. Empty for all of them today: what tells DCP from '
  'Comma And - DCP is a business fact, and this project does not invent '
  'those. 100.';

-- branch_id NULL on every one: none is a Store Ops shop. That is not an
-- omission, it is the fact that puts them in the picker's "Other places"
-- group and keeps `Loft eyes Thong Lor` away from `Lofteyes`.
insert into public.feedback_touchpoints (code, label, kind, branch_id, sort_order) values
  ('loft_eyes_thong_lor', 'Loft eyes Thong Lor', 'offline', null, 10),
  ('comma_and_dcp',       'Comma And - DCP',     'offline', null, 11),
  ('central_world',       'Central World',       'offline', null, 12),
  ('unusual_and_friend',  'Unusual & Friend',    'offline', null, 13),
  ('warehouse_30_6',      'Warehouse 30_6',      'offline', null, 14)
on conflict (code) do update
  set label = excluded.label, kind = excluded.kind, sort_order = excluded.sort_order;

commit;

-- ── STEP 2 — verify ───────────────────────────────────────────────────────
do $$
declare v_n int; v_bad text;
begin
  select count(*) into v_n from feedback_scents where active;
  raise notice '% | ten scents (%)', v_n = 10, v_n;

  -- Title case, as asked. A lower-case label here would show up in the
  -- picker beside nine Title Case ones and read as a mistake.
  select string_agg(label, ', ') into v_bad from feedback_scents
   where label <> initcap(label);
  raise notice '% | every scent label is title case (%)',
    v_bad is null, coalesce(v_bad, 'all of them');

  raise notice '% | customer_feedback.scent_code exists',
    exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='customer_feedback'
               and column_name='scent_code');

  -- Nullable: blank is a real answer, not a missing one.
  raise notice '% | …and is optional',
    (select is_nullable = 'YES' from information_schema.columns
      where table_schema='public' and table_name='customer_feedback'
        and column_name='scent_code');

  -- RESTRICT, so a used scent can never be deleted out from under history.
  select pg_get_constraintdef(oid) into v_bad from pg_constraint
   where conrelid='public.customer_feedback'::regclass
     and conname='customer_feedback_scent_code_fkey';
  raise notice '% | …and a used scent cannot be deleted (%)',
    v_bad like '%RESTRICT%', coalesce(v_bad, 'no constraint');

  -- ── product categories ────────────────────────────────────────────────
  select count(*) into v_n from feedback_product_categories
   where code in ('hair_body_mist','body_lotion','fabric_fragrance',
                  'dish_soap','surface_cleaner');
  raise notice '% | five new product categories (%)', v_n = 5, v_n;

  select count(*) into v_n from feedback_product_categories where active;
  raise notice '% | fourteen in total (%)', v_n = 14, v_n;

  -- The catch-alls are last, or every future category lands after them.
  select string_agg(label, ', ' order by sort_order desc) into v_bad from (
    select label, sort_order from feedback_product_categories
     where active order by sort_order desc limit 2) x;
  raise notice '% | Multiple and Other sort last (%)',
    v_bad = 'Other, Multiple Products', v_bad;

  -- ── touchpoints ───────────────────────────────────────────────────────
  select count(*) into v_n from feedback_touchpoints
   where code in ('loft_eyes_thong_lor','comma_and_dcp','central_world',
                  'unusual_and_friend','warehouse_30_6');
  raise notice '% | five new places (%)', v_n = 5, v_n;

  select count(*) into v_n from feedback_touchpoints
   where code in ('loft_eyes_thong_lor','comma_and_dcp','central_world',
                  'unusual_and_friend','warehouse_30_6')
     and (branch_id is not null or kind <> 'offline');
  raise notice '% | …all offline, none linked to a shop (% wrong)', v_n = 0, v_n;

  -- The two that existed before are UNTOUCHED. A migration that quietly
  -- relabelled or re-pointed them would be changing a place's identity.
  raise notice '% | Lofteyes is unchanged and still a shop',
    (select label = 'Lofteyes' and branch_id is not null
       from feedback_touchpoints where code = 'lofteyes');
  raise notice '% | DCP is unchanged and still not a shop',
    (select label = 'DCP' and branch_id is null
       from feedback_touchpoints where code = 'dcp');

  -- `Lofteyes` and `Loft eyes Thong Lor` are now in different picker groups
  -- because one is a shop and the other is not. That is the whole
  -- separation, and it is derived from data rather than described.
  raise notice '% | Lofteyes and Loft eyes Thong Lor differ by shop-ness',
    (select count(distinct branch_id is not null) = 2 from feedback_touchpoints
      where code in ('lofteyes','loft_eyes_thong_lor'));

  -- And the pair that this does NOT separate, said out loud rather than
  -- left for somebody to discover in front of a customer.
  raise notice 'INFO    | DCP and Comma And - DCP are BOTH non-shops, so they';
  raise notice 'INFO    | sit in the same group and only their labels tell them';
  raise notice 'INFO    | apart. feedback_touchpoints.hint exists and is empty:';
  raise notice 'INFO    | fill it when somebody says what distinguishes them.';
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   alter table public.customer_feedback
--     drop constraint if exists customer_feedback_scent_code_fkey,
--     drop column if exists scent_code;
--   drop table if exists public.feedback_scents;
--   delete from feedback_product_categories where code in
--     ('hair_body_mist','body_lotion','fabric_fragrance','dish_soap','surface_cleaner');
--   delete from feedback_touchpoints where code in
--     ('loft_eyes_thong_lor','comma_and_dcp','central_world',
--      'unusual_and_friend','warehouse_30_6');
--   alter table public.feedback_touchpoints drop column if exists hint;
