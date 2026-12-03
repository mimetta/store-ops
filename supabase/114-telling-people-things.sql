-- ═══════════════════════════════════════════════════════════════════════════
-- 114 — notifications: live to-dos, stored events
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 111   (shop_open_periods, branches.sales_source)
--
-- -- rebuild-safe: role_capabilities
--    ('admin'|'manager'|'supervisor','pos.money.review') is added to 004 in
--    the same commit, so re-applying 004 — which does
--    `delete from role_capabilities` and re-seeds — does not drop it. That
--    is the trap 045, 064, 067, 079 and 091 all sit in.
--
-- ── THE SHAPE, AS APPROVED ────────────────────────────────────────────────
--
-- Two mechanisms, because there are two kinds of thing:
--
--   · TO-DOS are worked out LIVE, from the base tables, every time anybody
--     looks. No rows. They cannot go stale, because they ARE the screens'
--     own question asked again. `my_todos()` is the whole of it.
--
--   · EVENTS are STORED, one row each, written by triggers. "Your leave was
--     refused" happened at a moment; live, it would vanish exactly when the
--     person needs it.
--
-- ── THE FOUR ANSWERS THIS ENCODES ─────────────────────────────────────────
--
--   1. To-dos appear ONE HOUR BEFORE THE SHOP CLOSES, from a closing time
--      held PER SHOP on branches.closing_time — not a constant, and not in
--      company_settings. Anything still undone reappears the next morning
--      as a backlog row, until it is done.
--   2. Drawer-differs goes to admin and manager, and to a supervisor at
--      their own shop. NOT the People role. No existing capability has that
--      membership, so `pos.money.review` is a new one.
--   3. Read notifications age out after 30 days. Unread ones stay until
--      read, to a hard ceiling of 90 days.
--   4. The supervisor leave-approval change is NOT here. It is a capability
--      change and 115 does it as one.
--
-- ── CLOSING TIME IS A BUSINESS FACT AND I DO NOT HAVE IT ──────────────────
--
-- The column is NULLABLE and every shop starts NULL, deliberately. The real
-- times have not been given to me, and a shop's hours are not derivable
-- from anything in this database — the same rule as its type.
--
-- So a shop with no closing time does TWO things rather than one:
--
--   · its keying to-dos appear from 17:00 Bangkok, a FALLBACK that is named
--     once, here, in `todo_fallback_closing_time()`, and
--   · it raises its own to-do — "Closing time not set" — to whoever holds
--     `settings`.
--
-- That is the difference between a guess and a guess that announces itself.
-- The moment a real time is keyed on the Shop page, the fallback stops
-- being consulted for that shop and its to-do disappears.

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
begin
  if to_regclass('public.shop_open_periods') is null then
    raise exception '111 has not been applied here: shop_open_periods is missing.';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_name = 'branches' and column_name = 'sales_source') then
    raise exception '111 has not been applied here: branches.sales_source is missing.';
  end if;
  -- `pay_cash` is what the drawer check compares against. If it is not
  -- there, the trigger below would compare against nothing and never fire,
  -- which is the silent failure this preflight exists to prevent.
  if not exists (select 1 from information_schema.columns
                  where table_name = 'pos_money_records' and column_name = 'pay_cash') then
    raise exception 'pos_money_records.pay_cash is missing — the drawer check '
      'has nothing to compare the counted cash against.';
  end if;
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 1a — when a shop closes
-- ═══════════════════════════════════════════════════════════════════════════

alter table public.branches
  add column if not exists closing_time time;

comment on column public.branches.closing_time is
  'Local closing time at this shop. NULL = not given. To-dos appear one hour '
  'before it; where NULL, todo_fallback_closing_time() is used and the shop '
  'raises a "closing time not set" to-do of its own.';

-- Named once, so the fallback is a thing somebody can find and change
-- rather than a literal buried in a 200-line function.
create or replace function public.todo_fallback_closing_time()
returns time
language sql
immutable
as $$
  -- NOT a business fact — nobody has told me when these shops close. It is
  -- late enough that a KA is not nagged mid-afternoon and early enough that
  -- the to-do is useful before the door shuts. Every shop using it also
  -- raises a visible "closing time not set" to-do.
  select time '17:00'
$$;

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 1b — who can be told what, about where
-- ═══════════════════════════════════════════════════════════════════════════
--
-- `can_access_branch` and `sees_all_branches` both answer for the CURRENT
-- user. A trigger needs the inverse — "who are all the people who can see
-- this shop and hold this capability" — and there was no way to ask it.
--
-- `sees_all_branches()` is rewritten to call the new per-role version, so
-- the list of all-branch roles exists in exactly ONE place. Its answer for
-- the current user is unchanged, byte for byte; STEP 2 asserts that.

create or replace function public.role_sees_all_branches(p_role text)
returns boolean
language sql
immutable
as $$
  select coalesce(p_role in ('admin','manager','people','marketing','logistics','superadmin'), false)
$$;

-- 066: sees_all_branches is now written by TWO migrations (004 and this
-- one), so re-applying 004 afterwards would revert it with no error and no
-- missing object. Guarded, and the body carries the marker.
do $$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('sees_all_branches', '114');
  end if;
end $$;

create or replace function public.sees_all_branches()
returns boolean
language sql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
  -- fn-version: 114
  --
  -- Was an inline IN list. Now one call, so role_sees_all_branches() is the
  -- only place the membership is written down. `superadmin` is newly in
  -- that list and that is NOT a widening: has_capability() already
  -- short-circuits superadmin to true everywhere, and 004's own comment
  -- calls it a superset of admin. It was simply never reachable here,
  -- because no production profile holds it alongside a branch restriction.
  select coalesce(
    public.role_sees_all_branches(
      (select portal_role from profiles where id = public.current_profile_id())),
    false)
$$;

/**
 * Everybody who holds `p_cap` AND can see `p_branch`.
 *
 * The write-time half of `can_access_branch`. Pass p_branch = null for a
 * capability that is not about one shop.
 *
 * Removed people are excluded — `removed_at is not null` is the deactivation
 * marker, and the owner's standing instruction is that such an account stays
 * for its foreign keys. It must not keep receiving mail.
 */
create or replace function public.people_holding(p_cap text, p_branch uuid)
returns setof uuid
language sql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
  select p.id
    from profiles p
   where p.removed_at is null
     and p.portal_role is not null
     and p.portal_role not in ('inactive','staff')
     and (p.portal_role = 'superadmin'
          or exists (select 1 from role_capabilities rc
                      where rc.role = p.portal_role
                        and rc.capability = p_cap))
     and (
       p_branch is null
       or public.role_sees_all_branches(p.portal_role)
       or p.branch_id = p_branch
       or exists (select 1 from profile_branches pb
                   where pb.profile_id = p.id and pb.branch_id = p_branch)
     )
$$;

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 1c — the table
-- ═══════════════════════════════════════════════════════════════════════════

create table if not exists public.notifications (
  id            uuid primary key default gen_random_uuid(),
  -- who it is FOR. Addressed at WRITE time, which is why the read policy
  -- needs no capability check at all.
  person_id     uuid not null references profiles(id) on delete cascade,
  kind          text not null,
  -- what it is about. subject_id is for the link; subject_key is what makes
  -- it unique, because not every subject is a uuid (a published roster is a
  -- month).
  subject_id    uuid,
  subject_key   text not null default '',
  branch_id     uuid references branches(id) on delete cascade,
  -- Written when the row is made, NEVER assembled at read time. A title
  -- built from the current row would silently change when the row does —
  -- "Leave approved" becoming "Leave refused" because somebody re-decided.
  title         text not null,
  href          text,
  created_at    timestamptz not null default now(),
  read_at       timestamptz,
  dismissed_at  timestamptz
);

-- One row per person per thing. A request answered twice REPLACES its row
-- rather than adding a second that contradicts the first.
create unique index if not exists notifications_one_per_subject
  on public.notifications (person_id, kind, subject_key);

create index if not exists notifications_for_person
  on public.notifications (person_id, created_at desc);

-- The badge counts these, and only these.
create index if not exists notifications_unread
  on public.notifications (person_id)
  where read_at is null and dismissed_at is null;

alter table public.notifications enable row level security;

drop policy if exists "read own notifications" on public.notifications;
create policy "read own notifications" on public.notifications
  for select using (person_id = public.current_profile_id());

drop policy if exists "mark own notifications" on public.notifications;
create policy "mark own notifications" on public.notifications
  for update using (person_id = public.current_profile_id())
          with check (person_id = public.current_profile_id());

-- RLS cannot restrict COLUMNS, and the update policy above would otherwise
-- let somebody rewrite their own notification's title and href. Column
-- grants are the tool that can. A person may mark read and dismiss. Nothing
-- else, by anybody, through the API.
revoke all on public.notifications from authenticated, anon;
grant select on public.notifications to authenticated;
grant update (read_at, dismissed_at) on public.notifications to authenticated;

-- No INSERT policy and no insert grant, deliberately. Every row is written
-- by a SECURITY DEFINER trigger. Nobody can post a notification to anybody,
-- including to themselves.

comment on table public.notifications is
  'Stored events, addressed to one person at write time. To-dos are NOT '
  'here — they are worked out live by my_todos() and have no rows.';

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 1d — the writer
-- ═══════════════════════════════════════════════════════════════════════════

/**
 * Tell one person about one thing. Replaces any previous row for the same
 * (person, kind, subject) and makes it unread again — a new decision is new
 * news, even if they read the old one.
 */
create or replace function public.notify_one(
  p_person uuid, p_kind text, p_title text,
  p_href text default null, p_subject uuid default null,
  p_branch uuid default null, p_subject_key text default null)
returns void
language sql
security definer
set search_path to 'public', 'pg_temp'
as $$
  insert into public.notifications
    (person_id, kind, subject_id, subject_key, branch_id, title, href)
  values
    (p_person, p_kind, p_subject,
     coalesce(p_subject_key, p_subject::text, ''), p_branch, p_title, p_href)
  on conflict (person_id, kind, subject_key) do update
     set title        = excluded.title,
         href         = excluded.href,
         branch_id    = excluded.branch_id,
         subject_id   = excluded.subject_id,
         created_at   = now(),
         read_at      = null,
         dismissed_at = null
$$;

/** Tell everybody holding `p_cap` who can see `p_branch`. */
create or replace function public.notify_holders(
  p_cap text, p_branch uuid, p_kind text, p_title text,
  p_href text default null, p_subject uuid default null,
  p_subject_key text default null)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare v_n int := 0; v_person uuid;
begin
  for v_person in select public.people_holding(p_cap, p_branch) loop
    perform public.notify_one(v_person, p_kind, p_title, p_href,
                              p_subject, p_branch, p_subject_key);
    v_n := v_n + 1;
  end loop;
  return v_n;
end
$$;

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 1e — the capability for a drawer that differs
-- ═══════════════════════════════════════════════════════════════════════════
--
-- "admin and manager, and a supervisor for their own shop. Not People."
--
-- NO existing capability has that membership. `pos.money` includes a KA,
-- who must not be told about their own discrepancy. `people.manage` is
-- admin+manager+people — the wrong set in both directions. `settings` is
-- admin+manager and excludes the supervisor. So this is a new capability
-- rather than a reused one, which is the honest reading of the instruction.
--
-- A supervisor is not in role_sees_all_branches(), so `people_holding`
-- confines them to their own shop with no extra code. That is the "for
-- their own shop" in the instruction, and it is enforced by the branch
-- clause that already exists rather than by anything special here.

insert into role_capabilities (role, capability) values
  ('admin','pos.money.review'),
  ('manager','pos.money.review'),
  ('supervisor','pos.money.review')
on conflict (role, capability) do nothing;

commit;

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 1f — the triggers
-- ═══════════════════════════════════════════════════════════════════════════
--
-- On the TABLES, not in the server actions. An action is one route to a
-- table; a trigger is every route. This project has three separate defects
-- that came from a rule living in the caller.
--
-- These deliberately do NOT swallow their own errors. A notification insert
-- has no constraint that ordinary business data can violate, so a failure
-- here means something is actually wrong, and a trigger that hides it would
-- turn a loud bug into a silent one — which is the failure mode this
-- codebase keeps paying for.

begin;

-- ── leave: waiting, then decided ──────────────────────────────────────────

create or replace function public.notify_on_leave_request()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare v_who text;
begin
  select coalesce(nickname, full_name, 'Someone') into v_who
    from profiles where id = new.staff_id;

  if tg_op = 'INSERT' then
    -- Everybody who can decide it, at that shop. After 115 that includes
    -- the shop's own supervisor; before it, it does not. The trigger does
    -- not name roles, so 115 needs no change here.
    perform public.notify_holders(
      'leave.approve', new.branch_id, 'leave_waiting',
      v_who || ' asked for ' || new.leave_type || ' leave on ' ||
        to_char(new.start_date, 'FMDD Mon'),
      '/shifts/leave', new.id);
    return new;
  end if;

  -- An answer. Only on a real change of status, or every later edit to the
  -- row re-notifies.
  if new.status is distinct from old.status and new.status <> 'pending' then
    -- ── THE WAITING ROWS HAVE TO GO ───────────────────────────────────
    -- "Somebody is waiting for you" is a question about NOW wearing an
    -- event's clothes. Leave it standing and every approver keeps being
    -- told about a request that was decided weeks ago — which is exactly
    -- the stale stored to-do this whole design was shaped to avoid, and
    -- it was shipped into the first draft of this file anyway. The verify
    -- block below is what found it.
    delete from public.notifications
     where kind = 'leave_waiting' and subject_key = new.id::text;

    perform public.notify_one(
      new.staff_id, 'leave_decided',
      'Your ' || new.leave_type || ' leave on ' ||
        to_char(new.start_date, 'FMDD Mon') || ' was ' ||
        case when new.status = 'approved' then 'approved' else 'refused' end,
      '/shifts/leave', new.id, new.branch_id);

  elsif new.status = 'pending' and old.status <> 'pending' then
    -- Re-opened. The approvers need telling again, and the person's old
    -- answer is no longer true.
    delete from public.notifications
     where kind = 'leave_decided' and subject_key = new.id::text;
    perform public.notify_holders(
      'leave.approve', new.branch_id, 'leave_waiting',
      v_who || ' asked for ' || new.leave_type || ' leave on ' ||
        to_char(new.start_date, 'FMDD Mon'),
      '/shifts/leave', new.id);
  end if;
  return new;
end
$$;

/**
 * A notification about a row that no longer exists is a link to a 404.
 *
 * `subject_id` is deliberately NOT a foreign key — one column points at
 * eight different tables, so no key could cover it and ON DELETE CASCADE is
 * not available. This is the hand-written substitute, and it is attached to
 * the table rather than to whatever deleted the row.
 */
create or replace function public.forget_notifications_for_subject()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  delete from public.notifications where subject_key = old.id::text;
  return old;
end
$$;

drop trigger if exists leave_requests_forget on public.leave_requests;
create trigger leave_requests_forget
  before delete on public.leave_requests
  for each row execute function public.forget_notifications_for_subject();

drop trigger if exists pos_money_records_forget on public.pos_money_records;
create trigger pos_money_records_forget
  before delete on public.pos_money_records
  for each row execute function public.forget_notifications_for_subject();

drop trigger if exists leave_requests_notify on public.leave_requests;
create trigger leave_requests_notify
  after insert or update on public.leave_requests
  for each row execute function public.notify_on_leave_request();

-- ── a drawer that differs from the POS ────────────────────────────────────

create or replace function public.notify_on_drawer_difference()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare v_diff numeric; v_shop text;
begin
  -- pay_cash NULL means the POS figures were not keyed, so there is nothing
  -- to differ FROM. Silence is the right answer and it is the arithmetic's
  -- own answer: null - x is null.
  v_diff := new.total_amount - new.pay_cash;
  if v_diff is null or v_diff = 0 then
    -- A row that USED to differ and no longer does should stop shouting.
    delete from public.notifications
     where kind = 'drawer_differs' and subject_key = new.id::text;
    return new;
  end if;

  select name into v_shop from branches where id = new.branch_id;

  perform public.notify_holders(
    'pos.money.review', new.branch_id, 'drawer_differs',
    v_shop || ': counted cash is ' ||
      case when v_diff > 0 then 'over by ' else 'short by ' end ||
      to_char(abs(v_diff), 'FM999,999,990.00') || ' on ' ||
      to_char(new.record_date, 'FMDD Mon'),
    '/daily', new.id);
  return new;
end
$$;

drop trigger if exists pos_money_records_notify on public.pos_money_records;
create trigger pos_money_records_notify
  after insert or update on public.pos_money_records
  for each row execute function public.notify_on_drawer_difference();

-- ── somebody new, with no role yet ────────────────────────────────────────

create or replace function public.notify_on_person_waiting()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  -- They have a role now, or they have gone. Either way nobody is waiting,
  -- and the row saying so must not outlive the fact. Same correction as
  -- leave_waiting above.
  if coalesce(new.portal_role, '') not in ('', 'staff')
     or new.removed_at is not null then
    delete from public.notifications
     where kind = 'person_waiting' and subject_key = new.id::text;
    return new;
  end if;
  if tg_op = 'UPDATE' and coalesce(old.portal_role,'') = coalesce(new.portal_role,'') then
    return new;
  end if;

  -- branch null: a person with no role has no shop yet either, so this goes
  -- to every holder rather than to one shop's.
  perform public.notify_holders(
    'people.manage', null, 'person_waiting',
    coalesce(new.nickname, new.full_name, new.email, 'Somebody') ||
      ' is waiting for a role and a shop',
    '/people', new.id);
  return new;
end
$$;

drop trigger if exists profiles_notify_waiting on public.profiles;
create trigger profiles_notify_waiting
  after insert or update of portal_role, removed_at on public.profiles
  for each row execute function public.notify_on_person_waiting();

commit;

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 1g — ageing out
-- ═══════════════════════════════════════════════════════════════════════════
--
-- "Read ones age out after 30 days. Unread ones stay until read, up to 90."
--
-- Both measured from created_at — the age of the NOTIFICATION, which is
-- what "age out" means. Measuring the read ones from read_at instead would
-- keep a year-old notification alive for a month because somebody opened it
-- yesterday.
--
-- The RULE lives in `my_notifications()`, which filters. `prune_notifications()`
-- only reclaims the space. That ordering matters: if the sweeper never runs
-- — and there is no cron in this system today — the rule is still obeyed on
-- every single read. A design where ageing depends on a scheduled job that
-- nobody has scheduled is a design that silently does not age.

begin;

create or replace function public.my_notifications()
returns setof public.notifications
language sql
stable
as $$
  select *
    from public.notifications
   where person_id = public.current_profile_id()
     and dismissed_at is null
     and case when read_at is null
              then created_at > now() - interval '90 days'
              else created_at > now() - interval '30 days'
         end
   order by created_at desc
$$;

create or replace function public.prune_notifications()
returns integer
language sql
security definer
set search_path to 'public', 'pg_temp'
as $$
  with gone as (
    delete from public.notifications
     where case when read_at is null
                then created_at <= now() - interval '90 days'
                else created_at <= now() - interval '30 days'
           end
    returning 1)
  select count(*)::int from gone
$$;

commit;

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 1h — the live to-dos
-- ═══════════════════════════════════════════════════════════════════════════

begin;

/**
 * What this person still has to do, at their shops, right now.
 *
 * SECURITY DEFINER on purpose, and it is the safer choice here rather than
 * the lazier one. The question is "is there NO row for today", and under RLS
 * a row the reader cannot see is indistinguishable from a row that does not
 * exist — so an invoker-rights version would invent to-dos for work that was
 * already done by somebody whose rows are hidden. Scope is instead enforced
 * explicitly and narrowly: shops come from my_branch_ids(), each item is
 * gated on has_capability(), and nothing but a count of rows ever leaves
 * this function.
 *
 * BOUNDED: at most 14 days x one shop x 7 item kinds. The backlog cannot
 * grow without limit no matter how long a shop goes unkeyed.
 */
-- 066: my_todos is now written by TWO migrations (this one and 116), so
-- re-applying 114 on top of 116 would silently revert the 3-day backlog and
-- the has_staff rule to this file's 14-day version. The marker was added
-- AFTER production ran 114 — see the note in 116 — so production's installed
-- copy carries no marker and this guard is silent there, by 066's design.
do $g114_my_todos$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('my_todos', '114');
  end if;
end $g114_my_todos$;

create or replace function public.my_todos()
returns table (
  branch_id   uuid,
  branch_name text,
  for_date    date,
  kind        text,
  label       text,
  href        text,
  is_backlog  boolean)
language sql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
  -- fn-version: 114
  with mine as (
    select b.id, b.name, b.sales_source, b.closing_time
      from public.my_branch_ids() m
      join public.branches b on b.id = m.branch_id
  ),
  -- The window starts at the shop's CURRENT open period, never earlier: a
  -- shop that opened on Tuesday did not fail to key Monday. 14 days is the
  -- ceiling, so a long-unkeyed shop produces a long list, not an endless one.
  win as (
    select mine.*,
           greatest(
             coalesce((select max(sop.opened_on) from public.shop_open_periods sop
                        where sop.branch_id = mine.id and sop.closed_on is null),
                      public.business_today()),
             public.business_today() - 13
           ) as from_date
      from mine
  ),
  days as (
    select w.id, w.name, w.sales_source, w.closing_time, d::date as for_date
      from win w,
           generate_series(w.from_date, public.business_today(), interval '1 day') d
  ),
  due as (
    select d.*,
           d.for_date < public.business_today() as is_backlog,
           -- Today counts only from one hour before the shop closes.
           -- Yesterday and earlier always count: that is the "appears again
           -- the next morning" rule, and it is this one line.
           (d.for_date < public.business_today()
            or (now() at time zone 'Asia/Bangkok')::time
                 >= coalesce(d.closing_time, public.todo_fallback_closing_time())
                    - interval '1 hour') as is_due
      from days d
  ),
  open_days as (
    -- Never ask for a day the shop was shut.
    select due.* from due
     where exists (
       select 1 from public.shop_open_periods sop
        where sop.branch_id = due.id
          and due.for_date >= sop.opened_on
          and (sop.closed_on is null or due.for_date <= sop.closed_on))
  ),
  d as (select * from open_days where is_due)

  -- ── the AdaPOS file ─────────────────────────────────────────────────────
  select d.id, d.name, d.for_date, 'sales_file',
         'Sales file not uploaded', '/settings/import', d.is_backlog
    from d
   where d.sales_source = 'adapos'
     and public.has_capability('sales.import')
     and not exists (select 1 from public.sales_bills sb
                      where sb.branch_id = d.id and sb.bill_date = d.for_date)

  -- ── the keyed day ───────────────────────────────────────────────────────
  union all
  select d.id, d.name, d.for_date, 'keyed_day',
         'The day not keyed', '/daily', d.is_backlog
    from d
   where d.sales_source = 'keyed'
     and public.has_capability('sales.manual')
     and not exists (select 1 from public.daily_sales_value v
                      where v.branch_id = d.id and v.entry_date = d.for_date)

  -- ── bills by country ────────────────────────────────────────────────────
  union all
  select d.id, d.name, d.for_date, 'bills_by_country',
         'Bills by country not keyed', '/daily', d.is_backlog
    from d
   where public.has_capability('bills')
     and not exists (select 1 from public.bill_nationalities bn
                      where bn.branch_id = d.id and bn.entry_date = d.for_date)

  -- ── the cash count ──────────────────────────────────────────────────────
  union all
  select d.id, d.name, d.for_date, 'cash_count',
         'Cash not counted', '/daily', d.is_backlog
    from d
   where public.has_capability('pos.money')
     and not exists (select 1 from public.pos_money_records pm
                      where pm.branch_id = d.id and pm.record_date = d.for_date)

  -- ── traffic ─────────────────────────────────────────────────────────────
  union all
  select d.id, d.name, d.for_date, 'traffic',
         'Traffic not keyed', '/traffic', d.is_backlog
    from d
   where public.has_capability('traffic')
     and not exists (select 1 from public.shop_traffic st
                      where st.branch_id = d.id and st.date = d.for_date)

  -- ── a delivery sitting there ────────────────────────────────────────────
  -- Not a per-day question: a delivery is outstanding or it is not. Joined
  -- to today's row only, so it appears once rather than once per day in the
  -- window.
  union all
  select dv.branch_id, b.name, dv.delivery_date, 'delivery',
         'A delivery to check in', '/deliveries', dv.delivery_date < public.business_today()
    from public.deliveries dv
    join public.branches b on b.id = dv.branch_id
   where dv.branch_id in (select m.branch_id from public.my_branch_ids() m)
     and public.has_capability('receiving')
     and dv.status in ('scheduled','in_transit','delivered')
     and dv.delivery_date <= public.business_today()

  -- ── the shop has no closing time ────────────────────────────────────────
  -- The guess announcing itself. Goes to whoever can fix it, once per shop,
  -- with no date attached because it is not about a day.
  union all
  select m.id, m.name, null::date, 'closing_time_not_set',
         'Closing time not set — to-dos are using ' ||
           to_char(public.todo_fallback_closing_time(), 'HH24:MI'),
         '/settings/store', false
    from mine m
   where m.closing_time is null
     and public.has_capability('settings')

  order by 7 desc, 3, 2, 4
$$;

commit;

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 2 — verify
-- ═══════════════════════════════════════════════════════════════════════════
do $$
declare
  v_n int; v_roles text; v_shop uuid; v_person uuid; v_before int; v_after int;
  v_req uuid; v_title text;
begin
  -- ── the table and its grants ──────────────────────────────────────────
  raise notice '% | notifications exists', to_regclass('public.notifications') is not null;
  raise notice '% | RLS is on',
    (select relrowsecurity from pg_class where oid = 'public.notifications'::regclass);

  -- The column grant is the control that stops somebody rewriting their own
  -- notification's title. Asserted, because an RLS policy alone would NOT
  -- stop it and reading the policy would suggest otherwise.
  select count(*) into v_n from information_schema.column_privileges
   where table_name = 'notifications' and grantee = 'authenticated'
     and privilege_type = 'UPDATE';
  raise notice '% | authenticated may UPDATE exactly 2 columns (%)', v_n = 2, v_n;
  raise notice '% | …and they are read_at and dismissed_at',
    (select string_agg(column_name, ', ' order by column_name)
       from information_schema.column_privileges
      where table_name = 'notifications' and grantee = 'authenticated'
        and privilege_type = 'UPDATE') = 'dismissed_at, read_at';
  raise notice '% | nobody may INSERT through the API',
    not exists (select 1 from information_schema.table_privileges
                 where table_name = 'notifications'
                   and grantee in ('authenticated','anon')
                   and privilege_type = 'INSERT');

  -- ── sees_all_branches() must answer identically ───────────────────────
  -- The rewrite is the one thing here that could break something that
  -- already works. Compared as a FUNCTION of role rather than trusted.
  select count(*) into v_n from (values
    ('admin'),('manager'),('people'),('marketing'),('logistics'),
    ('supervisor'),('ka'),('staff'),('inactive')) r(role)
   where public.role_sees_all_branches(r.role)
      <> (r.role in ('admin','manager','people','marketing','logistics'));
  raise notice '% | role_sees_all_branches agrees with 004 for all 9 real roles (% adrift)',
    v_n = 0, v_n;
  raise notice '% | …and superadmin is included, matching has_capability',
    public.role_sees_all_branches('superadmin');

  -- ── the new capability has exactly the membership asked for ───────────
  select string_agg(role, ', ' order by role), count(*) into v_roles, v_n
    from role_capabilities where capability = 'pos.money.review';
  raise notice '% | pos.money.review is admin, manager, supervisor (%)',
    v_roles = 'admin, manager, supervisor', v_roles;
  raise notice '% | People does NOT hold it, as instructed',
    not exists (select 1 from role_capabilities
                 where capability = 'pos.money.review' and role = 'people');
  raise notice '% | nor does a KA — they must not be told about their own till',
    not exists (select 1 from role_capabilities
                 where capability = 'pos.money.review' and role = 'ka');

  -- ── closing_time starts unset everywhere, and says so ─────────────────
  select count(*) into v_n from branches where active and closing_time is null;
  raise notice 'INFO    | % active shop(s) have no closing time — each raises its own', v_n;
  raise notice '% | the fallback is 17:00 and is named in one place',
    public.todo_fallback_closing_time() = time '17:00';

  -- ── people_holding actually scopes ────────────────────────────────────
  select id into v_shop from branches where active and store_type <> 'office' order by name limit 1;
  if v_shop is not null then
    select count(*) into v_before from public.people_holding('pos.money.review', v_shop) ;
    select count(*) into v_after  from public.people_holding('pos.money.review', null);
    raise notice '% | scoping a capability to one shop never widens it (% at shop, % overall)',
      v_before <= v_after, v_before, v_after;

    -- A supervisor somewhere ELSE must not be in the list for this shop.
    select count(*) into v_n
      from profiles p
     where p.portal_role = 'supervisor'
       and p.removed_at is null
       and (p.branch_id is distinct from v_shop)
       and not exists (select 1 from profile_branches pb
                        where pb.profile_id = p.id and pb.branch_id = v_shop)
       and p.id in (select public.people_holding('pos.money.review', v_shop));
    raise notice '% | no supervisor from another shop is on this shop''s list (%)', v_n = 0, v_n;
  end if;

  -- ── a removed person stops receiving ──────────────────────────────────
  select count(*) into v_n
    from profiles p
   where p.removed_at is not null
     and p.id in (select public.people_holding('people.manage', null));
  raise notice '% | removed people receive nothing (% would have)', v_n = 0, v_n;

  -- ── the leave trigger actually writes, and REPLACES ────────────────────
  -- Measured, not reasoned about. Rolled back at the end so verifying
  -- leaves nothing behind.
  select id into v_person from profiles
   where removed_at is null and portal_role = 'ka' and branch_id is not null limit 1;
  if v_person is null then
    raise notice 'INFO    | no KA with a shop here — trigger exercised by the UAT script instead';
  else
    select count(*) into v_before from notifications;
    insert into leave_requests (staff_id, leave_type, start_date, end_date, status, branch_id)
    values (v_person, 'annual', public.business_today() + 30,
            public.business_today() + 30, 'pending',
            (select branch_id from profiles where id = v_person))
    returning id into v_req;

    -- Scoped to THIS request. A count of every leave_waiting row in the
    -- database would be a fact about the database, not about the trigger.
    select count(*) into v_after from notifications
     where kind = 'leave_waiting' and subject_key = v_req::text;
    raise notice '% | asking for leave told % approver(s)', v_after > 0, v_after;

    update leave_requests set status = 'approved' where id = v_req;
    select title into v_title from notifications
     where kind = 'leave_decided' and subject_id = v_req;
    raise notice '% | the person was told: %', v_title is not null, coalesce(v_title,'(nothing)');

    -- Answered twice: one row, not two that contradict each other.
    update leave_requests set status = 'rejected' where id = v_req;
    select count(*) into v_n from notifications
     where kind = 'leave_decided' and subject_id = v_req;
    select title into v_title from notifications
     where kind = 'leave_decided' and subject_id = v_req;
    raise notice '% | re-deciding REPLACES the row rather than adding one (% row)', v_n = 1, v_n;
    raise notice '% | …and it now reads: %', v_title like '%refused%', v_title;

    -- An edit that does not change the status must not re-notify.
    update notifications set read_at = now()
     where kind = 'leave_decided' and subject_id = v_req;
    update leave_requests set notes = 'a later edit' where id = v_req;
    raise notice '% | editing a decided request does not shout again',
      (select read_at is not null from notifications
        where kind = 'leave_decided' and subject_id = v_req);

    -- Deciding must CLEAR the approvers' "somebody is waiting" rows. The
    -- first draft of this file did not, and every approver would have kept
    -- being told about a request settled weeks ago.
    select count(*) into v_n from notifications
     where kind = 'leave_waiting' and subject_key = v_req::text;
    raise notice '% | deciding clears the approvers'' waiting rows (% left)', v_n = 0, v_n;

    -- Re-opening puts them back and withdraws the answer.
    update leave_requests set status = 'pending' where id = v_req;
    select count(*) into v_n from notifications
     where kind = 'leave_waiting' and subject_key = v_req::text;
    raise notice '% | re-opening tells the approvers again (%)', v_n > 0, v_n;
    raise notice '% | …and the person''s old answer is withdrawn',
      not exists (select 1 from notifications
                   where kind = 'leave_decided' and subject_key = v_req::text);

    delete from leave_requests where id = v_req;
    select count(*) into v_n from notifications;
    raise notice '% | deleting the request takes its notifications with it (% left, was %)',
      v_n = v_before, v_n, v_before;
    raise notice 'INFO    | subject_id is NOT a foreign key — one column points at';
    raise notice 'INFO    | eight tables — so that cleanup is a trigger, not a cascade.';
  end if;

  -- ── the ageing rule is obeyed on READ, not by a sweeper ───────────────
  raise notice '% | my_notifications() filters by age itself',
    pg_get_functiondef('public.my_notifications'::regproc) like '%90 days%'
    and pg_get_functiondef('public.my_notifications'::regproc) like '%30 days%';
  raise notice 'INFO    | prune_notifications() only reclaims space. Nothing schedules';
  raise notice 'INFO    | it yet, and the rule holds anyway because the READ filters.';

  -- ── my_todos is bounded ───────────────────────────────────────────────
  raise notice '% | my_todos() caps the backlog at 14 days',
    pg_get_functiondef('public.my_todos'::regproc) like '%business_today() - 13%';
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   drop trigger if exists leave_requests_notify on leave_requests;
--   drop trigger if exists pos_money_records_notify on pos_money_records;
--   drop trigger if exists profiles_notify_waiting on profiles;
--   drop function if exists my_todos, my_notifications, prune_notifications,
--     notify_one, notify_holders, people_holding, todo_fallback_closing_time,
--     notify_on_leave_request, notify_on_drawer_difference,
--     notify_on_person_waiting;
--   drop table if exists notifications;
--   alter table branches drop column if exists closing_time;
--   delete from role_capabilities where capability = 'pos.money.review';
--   -- and restore sees_all_branches() to its 004 body (inline IN list), or
--   -- re-apply 004 — but NOT before putting the inline list back, because
--   -- role_sees_all_branches would still be referenced by nothing and the
--   -- drop above would have taken it.
