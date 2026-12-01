-- ═══════════════════════════════════════════════════════════════════════════
-- 102 — a KA works at two or three shops, not one
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 098   (profiles.removed_at, which the helper below respects)
--
-- -- fn-version: 102 on can_access_branch
--
-- ── WHAT THIS CHANGES, AND WHY IT IS THE RISKIEST FILE IN THE PROJECT ─────
--
-- `can_access_branch` is read by **67 policies**. It is the one function
-- that decides, everywhere, whether a person may see or write a row that
-- belongs to a shop. Widening it widens all 67 at once.
--
-- So the widening is as narrow as it can be:
--
--   before   you may reach a branch if you see all branches, or it is the
--            ONE branch on your profile
--   after    …or it is a branch somebody with people.manage has explicitly
--            assigned to you
--
-- Nothing else is touched. A person with no assignments behaves exactly as
-- they did yesterday — which is the whole of the "branch scope stays as
-- tight as today for everyone else" requirement, and it is asserted below
-- rather than asserted in prose.
--
-- ── WHY A TABLE AND NOT AN ARRAY ON profiles ──────────────────────────────
--
-- `branch_ids uuid[]` would have been two lines. It also has no foreign
-- key, so a deleted branch leaves a dangling id that nothing can find; no
-- place to record WHO assigned a shop and when, which is the first thing
-- anybody asks when somebody can see a shop they should not; and no way to
-- revoke one assignment without rewriting the array.
--
-- `profiles.branch_id` STAYS and keeps its meaning: the person's home shop.
-- 62 foreign keys and every existing query depend on it, and today is not
-- the day to move them. Home shop is also what every picker defaults to.
--
-- ── RECURSION, WHICH WOULD BE INVISIBLE ───────────────────────────────────
--
-- `can_access_branch` now reads `profile_branches`. If `profile_branches`'s
-- own policy called `can_access_branch`, the two would recurse and every
-- read would fail with 42P17 — which `044` records as having been broken
-- since `009` and invisible for weeks, because an empty table and a failed
-- read look identical.
--
-- So `profile_branches` is scoped by PROFILE, never by branch. Its policies
-- name `current_profile_id()` and `has_capability`, and neither touches
-- `can_access_branch`. Asserted in the verify block by actually reading the
-- table as a signed-in person.

begin;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

create table if not exists public.profile_branches (
  profile_id  uuid not null references profiles(id) on delete cascade,
  branch_id   uuid not null references branches(id) on delete restrict,

  -- Who said so, and when. "Why can this person see Song Wat" must have an
  -- answer that is not "somebody must have done it at some point".
  assigned_by uuid references profiles(id),
  assigned_at timestamptz not null default now(),

  primary key (profile_id, branch_id)
);

comment on table public.profile_branches is
  'Shops a person works at BESIDES their home shop (profiles.branch_id). '
  'can_access_branch reads this, so a row here widens what that person may '
  'see and write — everywhere. 102.';

-- CASCADE on profile_id is composition: an assignment has no meaning
-- without the person. RESTRICT on branch_id is reference data: a branch is
-- a thing the assignment POINTS AT, and deleting one must not silently
-- remove somebody's access. Same rule 007 and 058 applied.
create index if not exists profile_branches_branch_idx
  on public.profile_branches (branch_id);

alter table public.profile_branches enable row level security;

-- Read: your own assignments, or anybody's if you manage people. A KA
-- needs to read their own, because that is what every shop picker is
-- built from.
drop policy if exists "read profile_branches" on public.profile_branches;
create policy "read profile_branches" on public.profile_branches
  for select to authenticated
  using (profile_id = public.current_profile_id()
         or public.has_capability('people.manage'));

-- Write: people.manage only, and as three explicit policies rather than
-- FOR ALL. `ALL` bundles SELECT in with the writes and, with no WITH CHECK,
-- silently reuses USING as the check — 042 and 087 are both about that.
drop policy if exists "assign profile_branches" on public.profile_branches;
create policy "assign profile_branches" on public.profile_branches
  for insert to authenticated
  with check (public.has_capability('people.manage'));

drop policy if exists "amend profile_branches" on public.profile_branches;
create policy "amend profile_branches" on public.profile_branches
  for update to authenticated
  using (public.has_capability('people.manage'))
  with check (public.has_capability('people.manage'));

drop policy if exists "revoke profile_branches" on public.profile_branches;
create policy "revoke profile_branches" on public.profile_branches
  for delete to authenticated
  using (public.has_capability('people.manage'));

-- ── the function 67 policies read ─────────────────────────────────────────
do $$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('can_access_branch', '102');
  end if;
end $$;

create or replace function public.can_access_branch(target uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  -- fn-version: 102
  --
  -- One clause added. Everything above it is 004's, unchanged and in the
  -- same order, so a person with no assignments gets exactly yesterday's
  -- answer by the same route.
  select case
    when public.sees_all_branches() then true
    when target is null             then false
    when public.auth_branch_id() = target then true
    -- NEW: a shop somebody with people.manage assigned to them.
    --
    -- Reached when the home branch is NULL too, deliberately: `null = target`
    -- is NULL, not false, so the CASE falls through to here. A person with
    -- no home shop but two assigned shops can work at both, which is the
    -- state every production profile is closest to today.
    else exists (
      select 1 from public.profile_branches pb
       where pb.profile_id = public.current_profile_id()
         and pb.branch_id = target)
  end
$function$;

comment on function public.can_access_branch is
  'Home shop, assigned shops, or everything. Read by 67 policies — widening '
  'this widens all of them at once. 004, extended by 102.';

/**
 * Every shop a person works at, home first.
 *
 * The pickers are built from this, so "first assigned shop" has ONE
 * definition rather than one per screen. Home first because that is what a
 * picker should open on; the rest alphabetically, because any other order
 * is a question nobody asked.
 */
create or replace function public.my_branch_ids()
returns table (branch_id uuid, is_home boolean)
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  select b.id, b.id = p.branch_id
    from profiles p
    join branches b
      on b.id = p.branch_id
      or b.id in (select pb.branch_id from profile_branches pb
                   where pb.profile_id = p.id)
   where p.id = public.current_profile_id()
     and b.active
   order by (b.id = p.branch_id) desc, b.name
$function$;

comment on function public.my_branch_ids is
  'Shops the signed-in person works at, home shop first. One definition of '
  '"their shops", so every picker agrees. 102.';

commit;

-- ── STEP 2 — verify ───────────────────────────────────────────────────────
do $$
declare
  v_ka uuid; v_other uuid; v_home uuid; v_extra uuid; v_third uuid;
  v_admin uuid; v_n int; v_can boolean;
begin
  raise notice '% | profile_branches exists', to_regclass('public.profile_branches') is not null;

  select count(*) into v_n from pg_policies
   where schemaname='public' and tablename='profile_branches';
  raise notice '% | four policies, none of them FOR ALL (%)', v_n = 4, v_n;

  select count(*) into v_n from pg_policies
   where schemaname='public' and tablename='profile_branches' and cmd='ALL';
  raise notice '% | …confirmed (% ALL policies)', v_n = 0, v_n;

  -- The recursion that would be invisible: profile_branches must NOT be
  -- scoped by a function that reads profile_branches.
  select count(*) into v_n from pg_policies
   where schemaname='public' and tablename='profile_branches'
     and (coalesce(qual,'') like '%can_access_branch%'
       or coalesce(with_check,'') like '%can_access_branch%');
  raise notice '% | and none calls can_access_branch — no 42P17 (%)', v_n = 0, v_n;

  raise notice '% | can_access_branch carries its 102 marker',
    (select pg_get_functiondef(oid) like '%fn-version: 102%'
       from pg_proc where proname = 'can_access_branch');

  -- ── the behaviour, as a real KA ───────────────────────────────────────
  select id into v_home  from branches where name = 'Talat Noi';
  select id into v_extra from branches where name = 'Song Wat';
  select id into v_third from branches where name = 'Siam Discovery';
  select p.id into v_ka from profiles p join auth.users u on u.id = p.id
   where u.email = 'ka@storeops-uat.invalid';
  select id into v_admin from profiles where portal_role = 'admin' limit 1;

  if v_ka is null or v_home is null or v_extra is null or v_third is null then
    raise notice 'SKIPPED | the UAT branches or KA are not here'; return;
  end if;

  -- Make sure the probe starts from a known place.
  delete from profile_branches where profile_id = v_ka;

  perform set_config('request.jwt.claims',
    json_build_object('sub', v_ka, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';

  -- BEFORE any assignment: exactly yesterday's behaviour.
  raise notice '% | with no assignment, their home shop still works',
    public.can_access_branch(v_home);
  raise notice '% | …and another shop is still refused',
    not public.can_access_branch(v_extra);
  select count(*) into v_n from public.my_branch_ids();
  raise notice '% | …and my_branch_ids returns just the one (%)', v_n = 1, v_n;

  execute 'reset role';

  -- Assign a second shop, as the owner (the UI does this as an admin; the
  -- policy is proved separately below).
  insert into profile_branches (profile_id, branch_id, assigned_by)
  values (v_ka, v_extra, v_admin);

  perform set_config('request.jwt.claims',
    json_build_object('sub', v_ka, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';

  raise notice '% | with Song Wat assigned, they can reach it',
    public.can_access_branch(v_extra);
  raise notice '% | …their home shop is unaffected',
    public.can_access_branch(v_home);
  raise notice '% | …and a shop nobody assigned is STILL refused',
    not public.can_access_branch(v_third);

  select count(*) into v_n from public.my_branch_ids();
  raise notice '% | my_branch_ids returns both (%)', v_n = 2, v_n;
  select count(*) into v_n from public.my_branch_ids() where is_home;
  raise notice '% | …exactly one of which is home (%)', v_n = 1, v_n;
  raise notice '% | …and home sorts first',
    (select is_home from public.my_branch_ids() limit 1);

  -- A KA must not be able to assign themselves a shop. This is the whole
  -- security of the feature: the table widens 67 policies.
  begin
    insert into profile_branches (profile_id, branch_id) values (v_ka, v_third);
    raise exception 'LEAK: a KA assigned themselves a shop';
  exception when insufficient_privilege then
    raise notice 't | a KA cannot assign themselves a shop';
  end;
  begin
    delete from profile_branches where profile_id = v_ka;
    if not found then
      raise notice 't | …nor revoke one (the delete reached no rows)';
    else
      raise exception 'LEAK: a KA revoked an assignment';
    end if;
  exception when insufficient_privilege then
    raise notice 't | …nor revoke one';
  end;

  -- Reading their OWN assignments must work — every picker is built on it.
  select count(*) into v_n from profile_branches where profile_id = v_ka;
  raise notice '% | …but they CAN read their own, for the picker (%)', v_n = 1, v_n;

  execute 'reset role';
  perform set_config('request.jwt.claims', null, true);

  -- Nobody else moved. A person with no assignment must be exactly as
  -- scoped as before — this is the "tight as today for everyone else" claim.
  select p.id into v_other from profiles p join auth.users u on u.id = p.id
   where u.email = 'ka2@storeops-uat.invalid';
  if v_other is not null then
    perform set_config('request.jwt.claims',
      json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    raise notice '% | an unassigned KA still cannot reach Talat Noi',
      not public.can_access_branch(v_home);
    execute 'reset role';
    perform set_config('request.jwt.claims', null, true);
  end if;

  delete from profile_branches where profile_id = v_ka;
  select count(*) into v_n from profile_branches where profile_id = v_ka;
  raise notice '% | the verify block left nothing behind (%)', v_n = 0, v_n;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   Restore 004's can_access_branch (without the profile_branches clause),
--   then:
--   drop function if exists public.my_branch_ids();
--   drop table if exists public.profile_branches;
