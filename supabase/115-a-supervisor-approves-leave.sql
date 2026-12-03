-- ═══════════════════════════════════════════════════════════════════════════
-- 115 — a supervisor approves leave at their own shop
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 114   (role_sees_all_branches, used by the verify block)
--           044   (swap_request_branch, is_swap_requester)
--           004   (role_capabilities, the leave_requests policies)
--
-- -- rebuild-safe: role_capabilities
--    ('supervisor','leave.approve') is added to 004 in the same commit, so
--    re-applying 004 — which does `delete from role_capabilities` and
--    re-seeds — does not drop it. Same trap as 045, 064, 067, 079 and 091.
--
-- ── THE GRANT IS ONE ROW. THE REST OF THIS FILE IS WHY IT IS NOT ──────────
--
-- 091 granted the supervisor `shifts.manage` and wrote down, carefully,
-- that it did NOT touch leave approval. It also recorded a fact that was
-- true then and stops being true the moment this file runs:
--
--     "074's note that its can_access_branch check is a no-op therefore
--      still stands — every role holding leave.approve is still in
--      sees_all_branches()."
--
-- That is the whole risk here. Several branch checks around leave have
-- never once returned false, because nobody holding the capability was ever
-- restricted to a branch. They have been decorative. This grant makes them
-- load-bearing for the first time, and an untested guard is not a guard.
--
-- So I read every policy keyed on `leave.approve` and on `shifts.manage`,
-- and found FIVE with no branch clause at all:
--
--     leave_requests       "decide"  UPDATE   using has_capability() alone
--     shift_swap_requests  "amend"   UPDATE
--     shift_templates      "write"   ALL
--     shift_swap_days      "read"    SELECT
--     shift_swap_days      "answer"  UPDATE
--
-- Four of the five predate this file: a supervisor has held `shifts.manage`
-- since 091, so those are live today and 115 does not create them. Only the
-- first is made dangerous by this grant.
--
-- ── HOW THEY ARE ACTUALLY REACHED, MEASURED NOT REASONED ──────────────────
--
-- My first draft of this header said the attack was
--
--     PATCH /leave_requests?id=eq.<uuid>   with a status in the body
--
-- **and that does not work.** Postgres applies a table's SELECT policies to
-- an UPDATE whose WHERE clause or SET expressions read existing rows — and
-- `read leave_requests` has been branch-scoped since 044. The filtered form
-- is refused by the read policy, silently, and I would have shipped a
-- correct fix with a false story attached to it.
--
-- The form that DOES work is the one that reads nothing:
--
--     update leave_requests set notes = 'x';      -- no WHERE, no RETURNING
--
-- With nothing to read, no SELECT policy is consulted, and the UPDATE
-- policy's `has_capability('leave.approve')` is the only thing standing
-- there. Measured on UAT as a real supervisor, each attempt rolled back:
--
--     leave_requests        LOOSE: touched 1 row at another shop   TIGHT: 0
--     shift_swap_requests   LOOSE: touched 1 row at another shop   TIGHT: 0
--     shift_templates       LOOSE: 1 at another shop + 2 company-wide   TIGHT: 0
--     shift_swap_days read  LOOSE: read 1 of another shop's days   TIGHT: 0
--
-- ── AND HOW FAR EACH IS ACTUALLY REACHABLE TODAY ──────────────────────────
--
-- The three WRITE holes above are measured in SQL. Over HTTP they are
-- currently unreachable: **PostgREST refuses an unfiltered PATCH with a
-- 400**, which is exactly the form that escapes the read policy. Measured,
-- not assumed — `exercise:supervisor-leave` makes the request and reports
-- the status rather than counting the refusal as the policy working.
--
-- So those three are a floor being repaired, not a door being shut: one
-- PostgREST setting is all that stands between the SQL result and the HTTP
-- one, and nothing in this repository owns that setting.
--
-- **The SELECT leak is different, and it is live right now.** It needs no
-- trick and no unfiltered anything: a supervisor plainly selecting
-- shift_swap_days gets every branch's rows, through the ordinary API, with
-- the ordinary client. 1 row leaked before, 0 after, proved over HTTP as a
-- real signed-in supervisor. That is a staff-privacy leak rather than only
-- a permissions one, and it is the worst of the five by a distance.
--
-- One trap worth recording, because the first version of the test fell in
-- it: asking for the leak through an EMBEDDED join —
-- `shift_swap_days?select=*,shift_swap_requests!inner(branch_id)` — re-applies
-- the PARENT's policy, which was already scoped. The join hid the leak and
-- the test went green against a live one. Select the child table plainly.
--
-- `decide_day_off()` does check the branch, and is irrelevant to all of
-- this: nothing obliges a caller to go through a function. RLS is the floor.
--
-- The grant and these fixes must land together or not at all, which is why
-- they are one file and one transaction.
--
-- This is strictly a TIGHTENING. Nobody gains anything in this file except
-- the supervisor, and only at their own shop. "Branch scope stays as tight
-- as today for everyone else" is the standing instruction, and four of
-- these were looser than that instruction describes.

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
declare v_roles text;
begin
  if to_regclass('public.role_capabilities') is null then
    raise exception '004 has not been applied here: role_capabilities is missing.';
  end if;
  -- The thing being changed must be in the state this file assumes —
  -- EITHER the three roles it expects to find, or those three plus the
  -- supervisor, which is this file having already run. Written as two
  -- accepted states rather than one, because a migration that refuses its
  -- own second application is not re-runnable, and "apply it twice" is the
  -- rule here.
  select string_agg(role, ',' order by role) into v_roles
    from role_capabilities where capability = 'leave.approve';
  if v_roles = 'admin,manager,people' then
    null;                               -- as expected, first run
  elsif v_roles = 'admin,manager,people,supervisor' then
    raise notice 'INFO    | already applied — re-running to re-assert the policies';
  else
    raise exception 'expected leave.approve to be held by admin, manager and '
      'people (or those plus supervisor, if this already ran). Found: %. '
      'Refusing to widen a set I do not recognise.', v_roles;
  end if;
end $$;

-- ── STEP 1a — the grant ───────────────────────────────────────────────────

insert into role_capabilities (role, capability)
values ('supervisor', 'leave.approve')
on conflict (role, capability) do nothing;

-- ── STEP 1b — the guard that has to start working ─────────────────────────
--
-- `can_access_branch` added to both halves. The USING half decides which
-- rows may be touched; the WITH CHECK half decides what they may become —
-- without it, a request could be UPDATEd so as to move it to another
-- branch, and the USING clause would have already been satisfied by the
-- row's old value.

drop policy if exists "decide leave_requests" on public.leave_requests;
create policy "decide leave_requests" on public.leave_requests
  for update to authenticated
  using       (public.has_capability('leave.approve') and public.can_access_branch(branch_id))
  with check  (public.has_capability('leave.approve') and public.can_access_branch(branch_id));

-- ── STEP 1c — the four that were already open, since 091 ──────────────────
--
-- shift_swap_days has no branch_id of its own; the branch lives on the
-- parent request. The existing requester/counterparty clauses are kept
-- exactly as they were — a person must always be able to see and answer
-- their own swap, wherever they work.
--
-- ── NOT A SUBQUERY, AND THAT IS 044'S LESSON ──────────────────────────────
--
-- The obvious way to reach the parent's branch from here is
--
--     exists (select 1 from shift_swap_requests r
--              where r.id = request_id and can_access_branch(r.branch_id))
--
-- and that is what I wrote first. It is the exact pattern 044 took OUT.
-- A subquery against shift_swap_requests inside a shift_swap_days policy
-- invokes that table's own read policy, which calls is_swap_counterparty()
-- — which reads shift_swap_days. Today that happens not to loop, because
-- 044's helpers are SECURITY DEFINER and so skip policies; the protection
-- is real but it is one `security invoker` away from an infinite recursion
-- at runtime, on the roster screen, in front of a shop.
--
-- So the branch is fetched the same way 044 fetches everything else across
-- this pair of tables: through a SECURITY DEFINER function that reads the
-- row without consulting its policies. Same idiom, same file's reasoning.

-- ── WHY THIS FILE DEFINES swap_request_branch TOO ─────────────────────────
--
-- It belongs in 044, beside its two siblings, and it is there. It is ALSO
-- here, which is the 066 trap taken on deliberately, because the
-- alternative is worse: production would need 044 re-applied to get it, and
-- CLAUDE.md records what happened the last time 044 was re-applied — it
-- reverted 084's scoped policies and the stranger probe went from 0 leaks
-- to 3 within the hour.
--
-- So both files carry a 066 version marker and a guarded version check. The
-- consequence is the right one: re-applying 044 on a database that has run
-- 115 now RAISES instead of silently stepping backwards — which is a
-- regression 044 could already cause and that nothing was catching.

do $g115_swap_branch_ver$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('swap_request_branch', '115');
  end if;
end $g115_swap_branch_ver$;

create or replace function public.swap_request_branch(p_request uuid)
returns uuid
language sql
stable security definer
set search_path to 'public', 'pg_temp'
as $g115_swap_branch$
  -- fn-version: 115
  -- Identical to 044's body. The version differs, not the behaviour.
  select branch_id from public.shift_swap_requests where id = p_request
$g115_swap_branch$;

drop policy if exists "read shift_swap_days" on public.shift_swap_days;
create policy "read shift_swap_days" on public.shift_swap_days
  for select to authenticated using (
    counterparty_id = auth.uid()
    or public.is_swap_requester(request_id)
    or (public.has_capability('shifts.manage')
        and public.can_access_branch(public.swap_request_branch(request_id)))
  );

drop policy if exists "answer shift_swap_days" on public.shift_swap_days;
create policy "answer shift_swap_days" on public.shift_swap_days
  for update to authenticated using (
    counterparty_id = auth.uid()
    or public.is_swap_requester(request_id)
    or (public.has_capability('shifts.manage')
        and public.can_access_branch(public.swap_request_branch(request_id)))
  );

drop policy if exists "amend shift_swap_requests" on public.shift_swap_requests;
create policy "amend shift_swap_requests" on public.shift_swap_requests
  for update to authenticated
  using      (requester_id = auth.uid()
              or (public.has_capability('shifts.manage') and public.can_access_branch(branch_id)))
  with check (requester_id = auth.uid()
              or (public.has_capability('shifts.manage') and public.can_access_branch(branch_id)));

-- A template with a NULL branch is a company-wide one. `can_access_branch`
-- answers false for null unless the caller sees every branch, so this makes
-- the company-wide templates editable by admin, manager and people only —
-- which is what "company-wide" ought to have meant all along.
drop policy if exists "write shift_templates" on public.shift_templates;
create policy "write shift_templates" on public.shift_templates
  for all to authenticated
  using      (public.has_capability('shifts.manage') and public.can_access_branch(branch_id))
  with check (public.has_capability('shifts.manage') and public.can_access_branch(branch_id));

commit;

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 2 — verify
-- ═══════════════════════════════════════════════════════════════════════════
do $$
declare v_n int; v_roles text; v_left text;
begin
  -- ── the grant ─────────────────────────────────────────────────────────
  select string_agg(role, ', ' order by role), count(*) into v_roles, v_n
    from role_capabilities where capability = 'leave.approve';
  raise notice '% | four roles hold leave.approve now (%)', v_n = 4, v_roles;
  raise notice '% | a KA still does not — this grant is for one role',
    not exists (select 1 from role_capabilities
                 where role = 'ka' and capability = 'leave.approve');

  -- ── scope is unchanged, and that is the point ─────────────────────────
  raise notice '% | sees_all_branches() still excludes supervisor',
    not public.role_sees_all_branches('supervisor');

  -- ── every leave.approve policy now names a branch ─────────────────────
  select coalesce(string_agg(tablename||'.'||policyname, '; '), 'none') into v_left
    from pg_policies
   where (coalesce(qual,'')||coalesce(with_check,'')) like '%leave.approve%'
     and (coalesce(qual,'')||coalesce(with_check,'')) not like '%can_access_branch%';
  raise notice '% | no leave.approve policy is left unscoped (%)', v_left = 'none', v_left;

  -- ── and every shifts.manage one ───────────────────────────────────────
  select coalesce(string_agg(tablename||'.'||policyname, '; '), 'none') into v_left
    from pg_policies
   where (coalesce(qual,'')||coalesce(with_check,'')) like '%shifts.manage%'
     and (coalesce(qual,'')||coalesce(with_check,'')) not like '%can_access_branch%';
  raise notice '% | no shifts.manage policy is left unscoped (%)', v_left = 'none', v_left;

  -- ── a person can still reach their OWN swap ───────────────────────────
  -- The tightening must not have cost anybody their own row. Asserted on
  -- the policy text because there may be no swap data here to measure.
  raise notice '% | the requester clause survived on read shift_swap_days',
    (select qual like '%is_swap_requester%' from pg_policies
      where tablename = 'shift_swap_days' and policyname = 'read shift_swap_days');
  raise notice '% | the counterparty clause survived on answer shift_swap_days',
    (select qual like '%counterparty_id%' from pg_policies
      where tablename = 'shift_swap_days' and policyname = 'answer shift_swap_days');
  raise notice '% | a requester can still amend their own request',
    (select qual like '%requester_id%' from pg_policies
      where tablename = 'shift_swap_requests' and policyname = 'amend shift_swap_requests');

  -- ── decide_day_off needs no change, and this says why ─────────────────
  raise notice '% | decide_day_off already checks the branch',
    pg_get_functiondef('public.decide_day_off'::regproc) like '%can_access_branch%';
  raise notice 'INFO    | ─────────────────────────────────────────────────';
  raise notice 'INFO    | 091 recorded that that check was a no-op, because every';
  raise notice 'INFO    | role holding leave.approve saw every shop. As of this';
  raise notice 'INFO    | file it is load-bearing. Proved as real users by';
  raise notice 'INFO    | npm run exercise:supervisor-leave, not by this block.';
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   delete from role_capabilities
--    where role = 'supervisor' and capability = 'leave.approve';
--   …and remove it from 004 and src/lib/permissions.ts, or check:permissions
--   will put it back the next time somebody runs 004.
--
--   The policy tightenings in STEP 1b and 1c should NOT be rolled back.
--   They do not depend on the grant, four of them fix holes that predate
--   it, and reverting them would reopen a supervisor's view of every
--   shop's shift swaps.
