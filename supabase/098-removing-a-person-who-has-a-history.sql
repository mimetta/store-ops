-- ═══════════════════════════════════════════════════════════════════════════
-- 098 — Remove: really delete, or keep the records and disappear
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 063   (profiles, and the deactivation trail this sits beside)
--
-- ── WHY THERE ARE TWO ANSWERS ─────────────────────────────────────────────
--
-- Somebody added by mistake, who has done nothing, should be GONE. Keeping
-- an empty row for ever makes every list longer and every count wrong, and
-- there is nothing to preserve.
--
-- Somebody who has recorded a count, received a delivery, taken leave or
-- appeared on a roster cannot be deleted without taking that with them. 059
-- made all 62 foreign keys to `profiles` RESTRICT precisely so the database
-- refuses — "removing a leaver is portal_role = 'inactive'" is written down.
--
-- So Remove asks the database which case it is, and does the matching thing.
-- It does NOT try the delete and fall back on the error: a failed delete
-- inside a transaction is recoverable, but "we tried to erase somebody and
-- it bounced" is a terrible thing to find in a log, and the error text
-- names one constraint when the honest answer is a list.
--
-- ── `removed_at` IS NOT `inactive` ────────────────────────────────────────
--
-- `portal_role = 'inactive'` already exists and means "no longer works
-- here". It is reversible, it is visible in the Team list as a deactivated
-- person, and reactivating restores the stored role. That is right for a
-- leaver.
--
-- Remove means something else: this person should not appear ANYWHERE
-- again. So `removed_at` is a separate fact. A row with it set is filtered
-- out of every list; the records that point at it keep working, because the
-- row is still there.
--
-- Both are set together when a person has history — removed implies
-- inactive. A removed person who still held a role would keep their
-- capabilities, which is the one outcome nobody could want.
--
-- ── THE COUNT IS READ FROM THE CATALOGUE ──────────────────────────────────
--
-- `person_footprint` builds its query from `pg_constraint`, so a table added
-- next month is counted without anybody remembering. A hand-written list
-- would be wrong the first time somebody adds a table — which is exactly how
-- the training teardown came to miss `bill_nationalities`, and how `007`
-- left four cascades live for fifty migrations.

begin;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

alter table public.profiles
  add column if not exists removed_at timestamptz,
  add column if not exists removed_by uuid references profiles(id);

comment on column public.profiles.removed_at is
  'Set when a person was REMOVED and had history, so the row had to stay. '
  'Every list filters it out. Different from portal_role = ''inactive'', '
  'which means "left" and is reversible and visible. 098.';

create index if not exists profiles_not_removed_idx
  on public.profiles (id) where removed_at is null;

-- A removed person must not keep a role. Removed implies inactive, or the
-- capabilities survive the removal.
alter table public.profiles drop constraint if exists profiles_removed_is_inactive;
alter table public.profiles add constraint profiles_removed_is_inactive
  check (removed_at is null or portal_role = 'inactive');

/**
 * What would be lost by deleting this person?
 *
 * One row per table that references them, with a count. Empty means the
 * person has done nothing and can really be deleted.
 *
 * Built from the catalogue at call time rather than from a list, so a table
 * added later is included without anybody remembering to add it.
 */
create or replace function public.person_footprint(p_person uuid)
returns table (table_name text, column_name text, rows_found bigint)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_sql text;
begin
  -- `people.manage` is the capability that owns the Team screen. A footprint
  -- is a map of somebody's work and is not for everyone.
  if not public.has_capability('people.manage') then
    raise exception 'you do not have permission to look up a person''s records'
      using hint = 'This needs people.manage.';
  end if;

  -- The columns must be NAMED inside the generated query, or the outer
  -- `where rows_found > 0` has nothing to refer to. Only the first arm of a
  -- UNION ALL carries the names, which is enough — and was not obvious: the
  -- first version failed with `column "rows_found" does not exist`.
  select string_agg(format(
           'select %L::text as table_name, %L::text as column_name, ' ||
           'count(*)::bigint as rows_found from %I.%I where %I = %L',
           c.conrelid::regclass::text, a.attname,
           n.nspname, cl.relname, a.attname, p_person), ' union all ')
    into v_sql
    from pg_constraint c
    join pg_class cl on cl.oid = c.conrelid
    join pg_namespace n on n.oid = cl.relnamespace
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
   where c.contype = 'f'
     and c.confrelid = 'public.profiles'::regclass
     and array_length(c.conkey, 1) = 1
     -- profiles.id -> auth.users is the OTHER direction and is not a
     -- reference TO this person by somebody else.
     and not (cl.relname = 'profiles' and a.attname = 'id');

  if v_sql is null then return; end if;

  return query execute
    format('select * from (%s) x where rows_found > 0 order by rows_found desc', v_sql);
end
$$;

comment on function public.person_footprint is
  'Every row anywhere that points at this person, by table and column, read '
  'from pg_constraint so a new table is covered without being remembered. '
  'Empty means they can really be deleted. 098.';

/**
 * Remove a person. Returns what it did, as a word.
 *
 *   'deleted'  they had no history; the profile row is gone
 *   'hidden'   they had history; the row stays, marked removed and inactive
 *
 * The auth user is NOT touched here. `profiles.id -> auth.users` is CASCADE,
 * so deleting the auth user would delete the profile — the application does
 * that second, with the service role, and only after this has said 'deleted'.
 * Doing it in the other order would mean a failed profile delete left an
 * account that can still sign in.
 */
create or replace function public.remove_person(p_person uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_n bigint;
begin
  if not public.has_capability('people.manage') then
    raise exception 'you do not have permission to remove somebody'
      using hint = 'This needs people.manage.';
  end if;
  if p_person = public.current_profile_id() then
    raise exception 'you cannot remove yourself';
  end if;
  if not exists (select 1 from profiles where id = p_person) then
    raise exception 'there is no such person';
  end if;

  select coalesce(sum(rows_found), 0) into v_n from public.person_footprint(p_person);

  if v_n = 0 then
    delete from profiles where id = p_person;
    return 'deleted';
  end if;

  update profiles
     set portal_role = 'inactive',
         removed_at  = coalesce(removed_at, now()),
         removed_by  = public.current_profile_id()
   where id = p_person;
  return 'hidden';
end
$$;

comment on function public.remove_person is
  'Really deletes somebody with no history; marks anybody else removed and '
  'inactive so every list hides them while their records keep working. '
  'Asks the catalogue which case it is rather than trying the delete and '
  'reading the error. 098.';

commit;

-- ── STEP 2 — verify ───────────────────────────────────────────────────────
do $$
declare
  v_admin uuid; v_clean uuid; v_busy uuid; v_branch uuid;
  v_result text; v_n int;
begin
  raise notice '% | removed_at exists',
    exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='profiles'
               and column_name='removed_at');

  -- Removed must imply inactive, or capabilities survive the removal.
  select id into v_admin from profiles
   where portal_role = 'admin' and removed_at is null limit 1;
  if v_admin is null then
    raise notice 'SKIPPED | no admin here to test with'; return;
  end if;
  begin
    update profiles set removed_at = now() where id = v_admin;
    raise exception 'LEAK: a person was removed while still holding a role';
  exception when check_violation then
    raise notice 't | a removed person cannot keep a role';
  end;

  select id into v_branch from branches where active limit 1;

  -- ── somebody with NO history ────────────────────────────────────────────
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
      email_confirmed_at, created_at, updated_at, raw_app_meta_data,
      raw_user_meta_data, confirmation_token, recovery_token,
      email_change_token_new, email_change, email_change_token_current,
      phone_change, phone_change_token, reauthentication_token)
  values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated',
      'authenticated', 'probe-098-clean@storeops-uat.invalid', crypt('x', gen_salt('bf')),
      now(), now(), now(), '{"provider":"email","providers":["email"]}'::jsonb,
      '{}'::jsonb, '','','','','','','','')
  returning id into v_clean;
  -- 071's trigger made the profile. Fill it in rather than insert.
  update profiles set portal_role = 'ka', branch_id = v_branch,
         full_name = 'Probe 098 Clean' where id = v_clean;

  -- ── somebody WITH history ───────────────────────────────────────────────
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
      email_confirmed_at, created_at, updated_at, raw_app_meta_data,
      raw_user_meta_data, confirmation_token, recovery_token,
      email_change_token_new, email_change, email_change_token_current,
      phone_change, phone_change_token, reauthentication_token)
  values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated',
      'authenticated', 'probe-098-busy@storeops-uat.invalid', crypt('x', gen_salt('bf')),
      now(), now(), now(), '{"provider":"email","providers":["email"]}'::jsonb,
      '{}'::jsonb, '','','','','','','','')
  returning id into v_busy;
  update profiles set portal_role = 'ka', branch_id = v_branch,
         full_name = 'Probe 098 Busy' where id = v_busy;
  insert into work_schedules (staff_id, branch_id, date, shift, created_by)
  values (v_busy, v_branch, business_today(), 'am', v_busy);

  -- ── and the decision, as the ADMIN ──────────────────────────────────────
  --
  -- `remove_person` is SECURITY DEFINER and checks `has_capability`, which
  -- reads `auth.uid()`. As the owner that is NULL and every call would be
  -- refused — so impersonate, which is also the only way to prove the
  -- capability check does anything. No DDL after this point.
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';

  -- The footprint is checked HERE, not during setup. It is SECURITY DEFINER
  -- and gated on `people.manage`, which reads auth.uid() — as the owner that
  -- is NULL and every call is refused. The first draft called it during
  -- setup and the whole file failed on its own assertion, which is the
  -- function working exactly as written.
  select count(*) into v_n from public.person_footprint(v_clean);
  raise notice '% | somebody who has done nothing has an empty footprint (%)',
    v_n = 0, v_n;

  select count(*) into v_n from public.person_footprint(v_busy);
  raise notice '% | somebody with a shift has a footprint (% table(s))', v_n > 0, v_n;

  v_result := public.remove_person(v_busy);
  raise notice '% | somebody with history is HIDDEN, not deleted (%)',
    v_result = 'hidden', v_result;

  v_result := public.remove_person(v_clean);
  raise notice '% | somebody with no history is really DELETED (%)',
    v_result = 'deleted', v_result;

  begin
    perform public.remove_person(v_admin);
    raise exception 'LEAK: somebody removed themselves';
  exception when sqlstate 'P0001' then
    raise notice 't | and nobody can remove themselves';
  end;

  execute 'reset role';
  perform set_config('request.jwt.claims', null, true);

  -- The hidden one is still there, still referenced, and inactive.
  select count(*) into v_n from profiles where id = v_busy and removed_at is not null;
  raise notice '% | the hidden row survived (%)', v_n = 1, v_n;
  select count(*) into v_n from work_schedules where staff_id = v_busy;
  raise notice '% | …and so did their shift (%)', v_n = 1, v_n;
  raise notice '% | …and they hold no role',
    (select portal_role = 'inactive' from profiles where id = v_busy);

  -- The deleted one is gone.
  select count(*) into v_n from profiles where id = v_clean;
  raise notice '% | the deleted row is gone (%)', v_n = 0, v_n;

  -- Teardown. The auth users are the application's job in real use; here
  -- the block created them, so the block removes them.
  delete from work_schedules where staff_id = v_busy;
  delete from profiles where id = v_busy;
  delete from auth.users where email in
    ('probe-098-clean@storeops-uat.invalid', 'probe-098-busy@storeops-uat.invalid');
  select count(*) into v_n from auth.users where email like 'probe-098-%';
  raise notice '% | the verify block left nothing behind (%)', v_n = 0, v_n;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   drop function if exists public.remove_person(uuid);
--   drop function if exists public.person_footprint(uuid);
--   alter table public.profiles
--     drop constraint if exists profiles_removed_is_inactive,
--     drop column if exists removed_at,
--     drop column if exists removed_by;
