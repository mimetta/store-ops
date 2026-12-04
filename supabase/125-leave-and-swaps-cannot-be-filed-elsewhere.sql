-- 125 — a leave or swap request is filed at one of YOUR shops, or not at all
--
-- Both tables are scoped by the PERSON and not by the shop:
--
--     leave_requests      insert: staff_id = current_profile_id()
--                                 and has_capability('leave.request')
--     shift_swap_requests insert: requester_id = auth.uid()
--
-- Which is right as far as it goes — your leave is yours to ask for. But
-- `branch_id` is a free column in both, so a direct PostgREST insert can
-- file your own perfectly legitimate request against a shop you have never
-- worked at. Nothing refuses it, and afterwards that shop's roster, its
-- leave list and its cover planning all carry a day that has nothing to do
-- with it.
--
-- Not reachable through the screens: `request_day_off` reads the branch
-- from the profile, and the swap form posts the shop it is showing. This
-- closes the door behind them, because PostgREST is a public API and the
-- screens are not the only way in. Found while auditing all 34 tables that
-- carry branch_id, after a day's cash was keyed against the wrong shop.
--
-- ── WHY A TRIGGER AND NOT A POLICY ───────────────────────────────────────
--
-- A WITH CHECK could say `can_access_branch(branch_id)` and would refuse
-- the bad insert. It could not FILL IN the right answer, and both tables
-- are written by functions and by forms that already know the shop. A
-- trigger does both: supply it when it is missing, refuse it when it is
-- somebody else's.
--
-- And it keys on the SUBJECT, not the caller. A manager entering leave on
-- behalf of a KA is a real case; the shop that matters is the KA's, not the
-- manager's. `can_access_branch` would answer about whoever is holding the
-- keyboard, which is the wrong question here.
--
-- ── STEP 0 ──  preflight
-- ── STEP 1 ──  one trigger function, two triggers
-- ── STEP 2 ──  verify
-- ── ROLLBACK ──  at the foot

do $$
begin
  if to_regclass('public.leave_requests') is null
     or to_regclass('public.shift_swap_requests') is null then
    raise exception 'leave_requests or shift_swap_requests is missing.';
  end if;
  if to_regprocedure('public.my_branch_ids()') is null then
    raise exception 'my_branch_ids() is missing.';
  end if;
end $$;

-- ── STEP 1 ───────────────────────────────────────────────────────────────

begin;

create or replace function public.branch_must_be_the_persons_own()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_person uuid;
  v_home   uuid;
  v_ok     boolean;
begin
  -- fn-version: 125
  --
  -- TG_ARGV[0] names the column holding the person this row is ABOUT —
  -- `staff_id` on leave_requests, `requester_id` on shift_swap_requests.
  -- One function, because the rule is one rule.
  execute format('select ($1).%I', TG_ARGV[0]) into v_person using NEW;

  if v_person is null then
    raise exception 'this request names nobody';
  end if;

  select p.branch_id into v_home from public.profiles p where p.id = v_person;

  if NEW.branch_id is null then
    -- Supply it. A null branch is how most of these arrive from the
    -- functions, and the person's home shop is the answer those functions
    -- already use.
    NEW.branch_id := v_home;
    return NEW;
  end if;

  -- Given a branch: it must be one of theirs. Home shop, or assigned.
  -- Read directly rather than through my_branch_ids(), which answers about
  -- the CALLER — and the caller may legitimately be a manager acting for
  -- somebody else.
  select NEW.branch_id = v_home
         or exists (select 1 from public.profile_branches pb
                     where pb.profile_id = v_person
                       and pb.branch_id = NEW.branch_id)
    into v_ok;

  if not v_ok then
    raise exception 'that shop is not one of theirs'
      using hint = 'A request belongs to a shop the person actually works at.';
  end if;

  return NEW;
end
$$;

comment on function public.branch_must_be_the_persons_own() is
  'Fills in or refuses branch_id on a request, against the shops the '
  'SUBJECT works at — not the caller. 125.';

drop trigger if exists leave_requests_own_branch on public.leave_requests;
create trigger leave_requests_own_branch
  before insert or update of branch_id, staff_id on public.leave_requests
  for each row execute function public.branch_must_be_the_persons_own('staff_id');

drop trigger if exists shift_swap_requests_own_branch on public.shift_swap_requests;
create trigger shift_swap_requests_own_branch
  before insert or update of branch_id, requester_id on public.shift_swap_requests
  for each row execute function public.branch_must_be_the_persons_own('requester_id');

commit;

-- ── STEP 2 — verify ──────────────────────────────────────────────────────

do $$
declare
  v_ka     uuid;
  v_home   uuid;
  v_other  uuid;
  v_id     uuid;
  v_landed uuid;
begin
  -- A trigger binds the OWNER, so unlike an RLS test this is provable from
  -- the pooler exactly as written. That is the whole reason the rule is a
  -- trigger and not only a policy.
  select p.id, p.branch_id into v_ka, v_home
    from public.profiles p
   where p.portal_role = 'ka' and p.branch_id is not null
   limit 1;

  if v_ka is null then
    raise notice 'SKIPPED | no KA with a home shop to test with';
    return;
  end if;

  select b.id into v_other from public.branches b
   where b.active and b.id <> v_home
     and not exists (select 1 from public.profile_branches pb
                      where pb.profile_id = v_ka and pb.branch_id = b.id)
   limit 1;

  -- CONTROL FIRST: the ordinary insert still works. If it does not, the
  -- refusal below is the trigger being broken, not the trigger working.
  insert into public.leave_requests
    (staff_id, leave_type, start_date, end_date, branch_id, status)
  values (v_ka, 'annual', public.business_today() + 60,
          public.business_today() + 60, v_home, 'pending')
  returning id into v_id;
  raise notice 't | control: a request at their OWN shop is accepted';
  delete from public.leave_requests where id = v_id;

  -- Filed with no branch at all: the trigger supplies it.
  insert into public.leave_requests
    (staff_id, leave_type, start_date, end_date, status)
  values (v_ka, 'annual', public.business_today() + 61,
          public.business_today() + 61, 'pending')
  returning id, branch_id into v_id, v_landed;
  raise notice '% | a request with no shop is filed at their home shop',
    v_landed = v_home;
  delete from public.leave_requests where id = v_id;

  if v_other is null then
    raise notice 'INFO    | this KA works everywhere; no foreign shop to try';
  else
    begin
      insert into public.leave_requests
        (staff_id, leave_type, start_date, end_date, branch_id, status)
      values (v_ka, 'annual', public.business_today() + 62,
              public.business_today() + 62, v_other, 'pending')
      returning id into v_id;
      delete from public.leave_requests where id = v_id;
      raise notice 'f | LEAVE was filed against a shop they do not work at';
    exception when others then
      -- The MESSAGE, not merely that something raised. `when others` catches
      -- a CHECK constraint, a foreign key, a typo in this block — and 054
      -- shipped a false pass doing exactly that: the UPDATE hit a trigger,
      -- never reached the constraint being tested, and the handler called it
      -- a pass. The first draft of THIS block used status 'pending' on a
      -- swap, which no CHECK allows, and would have "passed" on that.
      raise notice '% | leave cannot be filed against another shop (%)',
        sqlerrm like '%not one of theirs%', sqlerrm;
    end;

    -- And the same for a swap. Two tables, one rule, so both are asserted:
    -- a function applied to one table and forgotten on the other is exactly
    -- the half-fix this file exists to avoid.
    begin
      insert into public.shift_swap_requests (requester_id, branch_id, status)
      values (v_ka, v_other, 'open')
      returning id into v_id;
      delete from public.shift_swap_requests where id = v_id;
      raise notice 'f | a SWAP was filed against a shop they do not work at';
    exception when others then
      raise notice '% | a swap cannot be filed against another shop (%)',
        sqlerrm like '%not one of theirs%', sqlerrm;
    end;

    -- An existing row must not be MOVED there either. INSERT is the half
    -- people remember; 123's audit found the same gap on the key-in tables.
    insert into public.shift_swap_requests (requester_id, branch_id, status)
    values (v_ka, v_home, 'open') returning id into v_id;
    begin
      update public.shift_swap_requests set branch_id = v_other where id = v_id;
      raise notice 'f | an existing swap was MOVED to another shop';
    exception when others then
      raise notice '% | …nor moved there afterwards (%)',
        sqlerrm like '%not one of theirs%', sqlerrm;
    end;
    delete from public.shift_swap_requests where id = v_id;
  end if;

  raise notice '% | and nothing this block made was left behind',
    not exists (select 1 from public.leave_requests
                 where staff_id = v_ka
                   and start_date > public.business_today() + 59)
    and not exists (select 1 from public.shift_swap_requests where id = v_id);
end $$;

-- ── ROLLBACK ─────────────────────────────────────────────────────────────
--
-- drop trigger if exists leave_requests_own_branch on public.leave_requests;
-- drop trigger if exists shift_swap_requests_own_branch on public.shift_swap_requests;
-- drop function if exists public.branch_must_be_the_persons_own();
