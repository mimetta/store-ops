-- 124 — activity_logs accepts rows from nobody; only the database writes it
--
-- The insert policy was `with check (true)`. Any signed-in person could
-- write any row into the audit trail, and the row says who did a thing —
-- so the trail could be made to say anything about anyone.
--
-- It was harmless-ish while the table only held settings changes nobody
-- consults. It stopped being harmless in 123, which made activity_logs
-- THE RECORD of a removed cash count: who removed it, why, and what the
-- count said. A trail that accepts forged rows is not evidence, and the
-- whole value of 123's removal path is that it leaves evidence.
--
-- ── WHY THE CLIENT COULD FORGE IT ────────────────────────────────────────
--
-- src/lib/activity.ts builds the row in the BROWSER:
--
--     user_id:   user.id
--     user_name: profile?.full_name || user.email
--
-- Both are values the client chooses. `user.id` happens to be the real one
-- because the helper reads it from the session — but nothing made it so,
-- and the request is an ordinary PostgREST insert anybody can craft with
-- their own token and somebody else's name in it.
--
-- ── WHAT REPLACES IT ─────────────────────────────────────────────────────
--
-- `log_activity(...)` — SECURITY DEFINER, and it takes NO user parameter.
-- It cannot: the signer is read from auth.uid() inside the function, and
-- the name from that person's profile. There is no argument to lie in.
--
-- Then the policy goes entirely. With no INSERT policy and RLS on, the
-- table is closed to every PostgREST caller; the only writers left are
-- SECURITY DEFINER functions, which run as the owner and are each
-- responsible for what they record. That is exactly the set that should
-- write an audit trail.
--
-- READS ARE ALREADY RIGHT and are not touched: `has_capability('settings')`,
-- company-wide, which 084 established. Said here so the next person does
-- not have to re-derive that the asymmetry is deliberate.
--
-- ── STEP 0 ──  preflight
-- ── STEP 1 ──  log_activity, then close the table
-- ── STEP 2 ──  verify
-- ── ROLLBACK ──  at the foot

do $$
begin
  if to_regclass('public.activity_logs') is null then
    raise exception 'activity_logs is missing.';
  end if;
  if to_regprocedure('public.remove_pos_money_record(uuid,text)') is null then
    raise exception '123 has not been applied here: the removal path is missing.';
  end if;
end $$;

-- ── STEP 1 ───────────────────────────────────────────────────────────────

begin;

create or replace function public.log_activity(
  p_action       text,
  p_module       text,
  p_record_id    text    default null,
  p_record_label text    default null,
  p_old_value    jsonb   default null,
  p_new_value    jsonb   default null,
  p_branch_id    uuid    default null)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_me   uuid := auth.uid();
  v_name text;
  v_id   uuid;
begin
  -- fn-version: 124
  if v_me is null then
    raise exception 'not signed in';
  end if;

  -- NOT a parameter. The caller says what happened; the database says who.
  select coalesce(nullif(btrim(p.full_name), ''),
                  nullif(btrim(p.nickname), ''),
                  p.email)
    into v_name
    from public.profiles p where p.id = v_me;

  if v_name is null then
    -- No profile means nobody we know. 086 shut the front door; this is the
    -- same answer one layer in, and it keeps a half-created account from
    -- writing into the trail.
    raise exception 'no profile for this account';
  end if;

  if p_action is null or btrim(p_action) = ''
     or p_module is null or btrim(p_module) = '' then
    raise exception 'an activity row needs an action and a module';
  end if;

  -- A branch the caller cannot reach must not be written: it would file
  -- somebody else's shop with an event that did not happen there, and the
  -- activity screen filters by branch.
  if p_branch_id is not null and not public.can_access_branch(p_branch_id) then
    raise exception 'that shop is not one of yours';
  end if;

  insert into public.activity_logs
    (user_id, user_name, action, module, record_id, record_label,
     old_value, new_value, branch_id)
  values (v_me, v_name, btrim(p_action), btrim(p_module), p_record_id,
          p_record_label, p_old_value, p_new_value, p_branch_id)
  returning id into v_id;

  return v_id;
end
$$;

revoke all on function public.log_activity(text, text, text, text, jsonb, jsonb, uuid)
  from public;
grant execute on function public.log_activity(text, text, text, text, jsonb, jsonb, uuid)
  to authenticated;

comment on function public.log_activity(text, text, text, text, jsonb, jsonb, uuid) is
  'The only way in to activity_logs. Takes no user parameter: the signer '
  'comes from auth.uid() and the name from their profile. 124.';

-- And the open door closes. No INSERT policy at all, so with RLS on the
-- table takes nothing from PostgREST — only SECURITY DEFINER functions,
-- which run as the owner, can write it.
drop policy if exists "insert activity_logs" on public.activity_logs;

commit;

-- ── STEP 2 — verify ──────────────────────────────────────────────────────

do $$
declare
  v_ka    uuid;
  v_n     int;
  v_id    uuid;
  v_row   public.activity_logs%rowtype;
  v_shop  uuid;
  v_other uuid;
begin
  -- ── the door is shut, as a CATALOGUE fact ──────────────────────────────
  --
  -- It has to be read from the catalogue rather than attempted here: the
  -- pooler connects as the owner, which holds BYPASSRLS, so an insert from
  -- this block would succeed whether or not a policy existed and would
  -- prove the opposite of what it looked like.
  select count(*) into v_n from pg_policy
   where polrelid = 'public.activity_logs'::regclass and polcmd = 'a';
  raise notice '% | activity_logs has no INSERT policy (% found)', v_n = 0, v_n;

  raise notice '% | …and RLS is on, so no policy means no writes',
    (select relrowsecurity from pg_class
      where oid = 'public.activity_logs'::regclass);

  -- The reads are deliberately untouched, and that is asserted so a later
  -- sweep does not "tidy" them away.
  raise notice '% | reads are still behind settings, company-wide',
    exists (select 1 from pg_policy
             where polrelid = 'public.activity_logs'::regclass
               and polcmd = 'r'
               and pg_get_expr(polqual, polrelid) like '%has_capability%settings%');

  -- ── the function takes no user, so there is nothing to lie in ──────────
  raise notice '% | log_activity accepts no user parameter',
    pg_get_function_identity_arguments('public.log_activity(text,text,text,text,jsonb,jsonb,uuid)'::regprocedure)
      not like '%user%';

  -- ── and it records the REAL person ─────────────────────────────────────
  select p.id into v_ka from public.profiles p
   where p.portal_role = 'ka' and p.branch_id is not null limit 1;

  if v_ka is null then
    raise notice 'SKIPPED | no KA to write a row as';
  else
    perform set_config('request.jwt.claims',
      json_build_object('sub', v_ka, 'role', 'authenticated')::text, true);

    select public.log_activity('probe_124', 'probe') into v_id;
    select * into v_row from public.activity_logs where id = v_id;

    raise notice '% | the row names the caller, not whoever asked',
      v_row.user_id = v_ka;
    raise notice '% | …and carries their real name (%)',
      v_row.user_name is not null and btrim(v_row.user_name) <> '',
      coalesce(v_row.user_name, '(null)');

    -- A branch they cannot reach is refused, so the trail cannot be made to
    -- say a thing happened at somebody else's shop.
    select b.id into v_other from public.branches b
     where b.active and not public.can_access_branch(b.id) limit 1;
    if v_other is null then
      raise notice 'INFO    | this KA can reach every shop, nothing to refuse';
    else
      begin
        perform public.log_activity('probe_124_branch', 'probe', null, null,
                                    null, null, v_other);
        raise notice 'f | a row was filed against a shop they cannot reach';
      exception when others then
        raise notice 't | a row cannot be filed against another shop (%)', sqlerrm;
      end;
    end if;

    -- Leave nothing behind.
    delete from public.activity_logs where id = v_id;
    delete from public.activity_logs where module = 'probe';
    raise notice '% | the probe rows are gone again',
      not exists (select 1 from public.activity_logs where module = 'probe');

    perform set_config('request.jwt.claims', null, true);
  end if;

  -- ── 123's removal path still records, which is the point of all this ───
  raise notice '% | remove_pos_money_record still writes its trail',
    pg_get_functiondef('public.remove_pos_money_record(uuid,text)'::regprocedure)
      like '%activity_logs%';
end $$;

-- ── ROLLBACK ─────────────────────────────────────────────────────────────
--
-- create policy "insert activity_logs" on public.activity_logs
--   for insert to authenticated with check (true);
-- drop function if exists public.log_activity(text,text,text,text,jsonb,jsonb,uuid);
--
-- Restoring the policy restores the forgeable trail. If that is ever
-- needed, it is to unblock a client that has not been moved to the
-- function yet — not because the open door was acceptable.
