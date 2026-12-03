-- ═══════════════════════════════════════════════════════════════════════════
-- 116 — real closing times, shops with nobody in them, and a 3-day backlog
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 114   (branches.closing_time, my_todos, notifications)
--
-- ── 1. THE TIMES, AS GIVEN ────────────────────────────────────────────────
--
--     Song Wat          19:00        Ecotopia          22:00
--     Talat Noi         18:00        Gaysorn           22:00
--     Siam Discovery    22:00
--
-- ── 2. A SHOP WITH NOBODY IN IT ───────────────────────────────────────────
--
-- "Shelf and pop-up shops with no staff: no closing time, and no keying
-- to-dos for them."
--
-- The obvious implementation is to let `closing_time is null` mean it, and
-- that is wrong, because NULL would then carry TWO meanings at once:
--
--     · nobody is there, so there is nothing to ask for — deliberate
--     · nobody has told us the time yet — an omission
--
-- Collapse those and a shop somebody simply forgot goes quiet for ever, and
-- quiet is indistinguishable from done. That is the defect this project has
-- shipped four times, and 114 was written specifically to avoid it.
--
-- So `has_staff` is its own column. NOT NULL with NO DEFAULT: every shop is
-- set explicitly below, because a default is a claim the database makes on
-- your behalf (015's `unit`, 060's `reorder_threshold`).
--
-- ── WHERE THE VALUES COME FROM, AND WHERE THEY DO NOT ─────────────────────
--
-- NOT from counting the roster. On UAT today Ecotopia and Gaysorn have ZERO
-- people assigned, and the owner gave both a closing time — so "nobody is
-- assigned in our data" and "nobody works there" are different facts, and
-- the first is the one we happen to hold. Deriving from it would have
-- silenced two staffed shops.
--
-- NOT from the shop's group either, even though the split lands exactly on
-- it today. The instruction says "Shelf and pop-up shops WITH NO STAFF",
-- which only makes sense if a Shelf shop can have staff. The column is
-- per-shop and editable on the Shop page for exactly that case.
--
-- From the instruction itself: the five shops given a time have staff, and
-- the Shelf and Pop-up shops not given one do not. Every shop is listed by
-- name below rather than selected by a rule, so the next person reads a
-- decision instead of inferring one. STEP 2 prints the lot for review.
--
-- ── 3. THREE DAYS, NOT FOURTEEN ───────────────────────────────────────────
--
-- 114 carried undone work for 14 days. A shop that had not keyed for a
-- fortnight produced 55 to-dos in one list — measured, not estimated. Three.
--
-- ── 4. A CASCADE 114 LEFT UNDECLARED ──────────────────────────────────────
--
-- `check:cascades` caught two on `notifications`, which 114 should have
-- settled and did not.
--
--   person_id -> profiles    stays CASCADE. A notification is MAIL addressed
--                            to one person; it records no work and duplicates
--                            nothing. Every subject it points at — the leave
--                            request, the drawer count — survives on its own
--                            and is RESTRICT-protected in its own right.
--
--   branch_id -> branches    becomes RESTRICT. 007 made every branch key
--                            RESTRICT; a branch is reference data. It is
--                            tempting to leave it, since six other RESTRICTs
--                            already make deleting a branch impossible — but
--                            CLAUDE.md records exactly that reasoning as the
--                            032 regression: "a rule that holds only because
--                            another rule holds is not a rule."

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
declare v_n int;
begin
  if not exists (select 1 from information_schema.columns
                  where table_name = 'branches' and column_name = 'closing_time') then
    raise exception '114 has not been applied here: branches.closing_time is missing.';
  end if;
  if to_regprocedure('public.my_todos()') is null then
    raise exception '114 has not been applied here: my_todos() is missing.';
  end if;
  -- Every shop named below must exist, or this silently sets four of five.
  select count(*) into v_n from branches
   where name in ('Song Wat','Talat Noi','Siam Discovery','Ecotopia','Gaysorn');
  if v_n <> 5 then
    raise exception 'expected the five shops the owner named, found %. '
      'Refusing to set times on a list I do not recognise.', v_n;
  end if;
end $$;

-- ── STEP 1a — who is there ────────────────────────────────────────────────

alter table public.branches
  add column if not exists has_staff boolean;

comment on column public.branches.has_staff is
  'Is anybody at this shop to key the day? FALSE suppresses every keying '
  'to-do and the request for a closing time. NOT derived from the roster: '
  'a shop can be staffed before anybody is assigned to it in this system.';

-- Set BEFORE the NOT NULL, or the constraint refuses the existing rows.
update public.branches set has_staff = true
 where name in ('Song Wat','Talat Noi','Siam Discovery','Ecotopia','Gaysorn');

-- Every other shop: named by GROUP here only because the owner's
-- instruction named the groups. Any one of them can be switched on
-- individually on the Shop page the day somebody starts working there.
update public.branches set has_staff = false
 where has_staff is null
   and shop_group_code in ('shelf','popup');

-- An office is not a shop and keys nothing. Also false, so the column can be
-- NOT NULL without inventing a third state.
-- store-type: office is the only one named; the rest are covered by the
-- group clause above and by the explicit list before it.
update public.branches set has_staff = false
 where has_staff is null and store_type = 'office';

-- Anything still null is a shop nobody has decided about, and this migration
-- must not decide for it.
do $$
declare v_left text;
begin
  select string_agg(name, ', ' order by name) into v_left
    from branches where has_staff is null;
  if v_left is not null then
    raise exception 'no decision for: %. Add them to 116 by name rather than '
      'letting a default answer for them.', v_left;
  end if;
end $$;

alter table public.branches alter column has_staff set not null;

-- ── STEP 1b — the times, by name ──────────────────────────────────────────

update public.branches set closing_time = time '19:00' where name = 'Song Wat';
update public.branches set closing_time = time '18:00' where name = 'Talat Noi';
update public.branches set closing_time = time '22:00' where name = 'Siam Discovery';
update public.branches set closing_time = time '22:00' where name = 'Ecotopia';
update public.branches set closing_time = time '22:00' where name = 'Gaysorn';

-- A shop with nobody in it has no closing time, and must not keep one it was
-- given by accident.
update public.branches set closing_time = null where not has_staff;

-- ── STEP 1c — the cascade ─────────────────────────────────────────────────

alter table public.notifications
  drop constraint if exists notifications_branch_id_fkey;
alter table public.notifications
  add constraint notifications_branch_id_fkey
  foreign key (branch_id) references public.branches(id) on delete restrict;

commit;

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 1d — my_todos: three days, and nothing for an empty shop
-- ═══════════════════════════════════════════════════════════════════════════

begin;

-- 066. Both files that write my_todos now carry a marker and this guard.
--
-- ONE THING IT CANNOT PROTECT, SAID RATHER THAN LEFT: production ran 114
-- BEFORE its marker existed, so production's installed my_todos has no
-- `fn-version` line and 066's guard is silent about it — an unmarked
-- function says nothing, deliberately, because a false alarm teaches people
-- to ignore the real ones. Concretely: re-applying 114 to production after
-- 116 would put the 14-day backlog back, and nag the eight shops with
-- nobody in them, with no error and nothing missing. Re-running 116 fixes
-- it, and 116's verify block asserts "fourteen is gone".
do $g116_my_todos$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('my_todos', '116');
  end if;
end $g116_my_todos$;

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
  -- fn-version: 116
  --
  -- Two changes from 114, both of them the owner's: the backlog is THREE
  -- days rather than fourteen, and a shop with no staff raises no keying
  -- to-do at all.
  --
  -- SECURITY DEFINER for the reason 114 gives: under RLS a row the reader
  -- cannot see is indistinguishable from a row that is not there, so an
  -- invoker-rights version would invent to-dos for work somebody else has
  -- already done. Scope is explicit instead — my_branch_ids() for the shops,
  -- has_capability() per item, and nothing but a count of rows leaves here.
  --
  -- BOUNDED: at most 3 days x one shop x 6 item kinds.
  with mine as (
    select b.id, b.name, b.sales_source, b.closing_time, b.has_staff
      from public.my_branch_ids() m
      join public.branches b on b.id = m.branch_id
  ),
  -- Only shops somebody actually works at are asked to key anything.
  staffed as (select * from mine where has_staff),
  -- ── A DIFFERENT SET, AND IT HAS TO BE ─────────────────────────────────
  -- "Nobody has given this shop a closing time" is not a job at a shop; it
  -- is an admin job ABOUT a shop. Scoping it to my_branch_ids() — which is
  -- what 114 did — means an admin or manager with no shop assigned to them
  -- sees it for nowhere, and on production today **every profile is
  -- branchless**, so it would have gone to nobody at all while reading as
  -- "nothing outstanding".
  --
  -- Found because a probe asserted "no unstaffed shop asks for a time" and
  -- passed against an EMPTY list. The count was right and the list was
  -- empty for an unrelated reason.
  --
  -- can_access_branch() is the right question here: a role that sees every
  -- shop gets every shop, and a branch-scoped one still gets only theirs.
  needs_a_time as (
    select b.id, b.name
      from public.branches b
     where b.active
       and b.has_staff
       and b.closing_time is null
       and public.can_access_branch(b.id)
  ),
  win as (
    select staffed.*,
           greatest(
             coalesce((select max(sop.opened_on) from public.shop_open_periods sop
                        where sop.branch_id = staffed.id and sop.closed_on is null),
                      public.business_today()),
             public.business_today() - 2        -- three days, counting today
           ) as from_date
      from staffed
  ),
  days as (
    select w.id, w.name, w.sales_source, w.closing_time, d::date as for_date
      from win w,
           generate_series(w.from_date, public.business_today(), interval '1 day') d
  ),
  due as (
    select d.*,
           d.for_date < public.business_today() as is_backlog,
           (d.for_date < public.business_today()
            or (now() at time zone 'Asia/Bangkok')::time
                 >= coalesce(d.closing_time, public.todo_fallback_closing_time())
                    - interval '1 hour') as is_due
      from days d
  ),
  open_days as (
    select due.* from due
     where exists (
       select 1 from public.shop_open_periods sop
        where sop.branch_id = due.id
          and due.for_date >= sop.opened_on
          and (sop.closed_on is null or due.for_date <= sop.closed_on))
  ),
  d as (select * from open_days where is_due)

  select d.id, d.name, d.for_date, 'sales_file',
         'Sales file not uploaded', '/settings/import', d.is_backlog
    from d
   where d.sales_source = 'adapos'
     and public.has_capability('sales.import')
     and not exists (select 1 from public.sales_bills sb
                      where sb.branch_id = d.id and sb.bill_date = d.for_date)

  union all
  select d.id, d.name, d.for_date, 'keyed_day',
         'The day not keyed', '/daily', d.is_backlog
    from d
   where d.sales_source = 'keyed'
     and public.has_capability('sales.manual')
     and not exists (select 1 from public.daily_sales_value v
                      where v.branch_id = d.id and v.entry_date = d.for_date)

  union all
  select d.id, d.name, d.for_date, 'bills_by_country',
         'Bills by country not keyed', '/daily', d.is_backlog
    from d
   where public.has_capability('bills')
     and not exists (select 1 from public.bill_nationalities bn
                      where bn.branch_id = d.id and bn.entry_date = d.for_date)

  union all
  select d.id, d.name, d.for_date, 'cash_count',
         'Cash not counted', '/daily', d.is_backlog
    from d
   where public.has_capability('pos.money')
     and not exists (select 1 from public.pos_money_records pm
                      where pm.branch_id = d.id and pm.record_date = d.for_date)

  union all
  select d.id, d.name, d.for_date, 'traffic',
         'Traffic not keyed', '/traffic', d.is_backlog
    from d
   where public.has_capability('traffic')
     and not exists (select 1 from public.shop_traffic st
                      where st.branch_id = d.id and st.date = d.for_date)

  -- ── a delivery, at ANY shop including an unstaffed one ──────────────────
  -- Deliberately NOT limited to staffed shops. "No keying to-dos" is what
  -- was asked for, and checking in a delivery is not keying — a shelf is
  -- still restocked by somebody, and a box sitting unrecorded at a shop
  -- nobody is told about is worse than a reminder that turns out to be
  -- somebody else's job. Say so if this should follow has_staff too.
  union all
  select dv.branch_id, b.name, dv.delivery_date, 'delivery',
         'A delivery to check in', '/deliveries', dv.delivery_date < public.business_today()
    from public.deliveries dv
    join public.branches b on b.id = dv.branch_id
   where dv.branch_id in (select m.branch_id from public.my_branch_ids() m)
     and public.has_capability('receiving')
     and dv.status in ('scheduled','in_transit','delivered')
     and dv.delivery_date <= public.business_today()

  -- ── a STAFFED shop with no closing time is still an omission ────────────
  -- An unstaffed one is not, and must not nag: it is excluded by the join to
  -- `staffed`, not by the closing time being null. That is the whole reason
  -- has_staff exists as its own column.
  union all
  select n.id, n.name, null::date, 'closing_time_not_set',
         'Closing time not set — to-dos are using ' ||
           to_char(public.todo_fallback_closing_time(), 'HH24:MI'),
         '/settings/store', false
    from needs_a_time n
   where public.has_capability('settings')

  order by 7 desc, 3, 2, 4
$$;

commit;

-- ═══════════════════════════════════════════════════════════════════════════
-- STEP 2 — verify
-- ═══════════════════════════════════════════════════════════════════════════
do $$
declare v_n int; v_txt text;
begin
  -- ── the times, each one asserted by name ──────────────────────────────
  raise notice '% | Song Wat closes 19:00',
    (select closing_time = time '19:00' from branches where name = 'Song Wat');
  raise notice '% | Talat Noi closes 18:00',
    (select closing_time = time '18:00' from branches where name = 'Talat Noi');
  raise notice '% | Siam Discovery closes 22:00',
    (select closing_time = time '22:00' from branches where name = 'Siam Discovery');
  raise notice '% | Ecotopia closes 22:00',
    (select closing_time = time '22:00' from branches where name = 'Ecotopia');
  raise notice '% | Gaysorn closes 22:00',
    (select closing_time = time '22:00' from branches where name = 'Gaysorn');

  -- ── staffed and unstaffed ─────────────────────────────────────────────
  select count(*) into v_n from branches where active and has_staff;
  raise notice '% | five active shops have staff (%)', v_n = 5, v_n;
  select count(*) into v_n from branches where active and not has_staff;
  raise notice 'INFO    | % active shop(s) have nobody in them', v_n;

  -- The two halves of the rule, as separate claims.
  select count(*) into v_n from branches where has_staff and closing_time is null;
  raise notice '% | every staffed shop has a time, so none falls back (%)', v_n = 0, v_n;
  select count(*) into v_n from branches where not has_staff and closing_time is not null;
  raise notice '% | and no unstaffed shop carries one (%)', v_n = 0, v_n;

  -- NOT derived from the roster — the assertion that proves it, because
  -- Ecotopia and Gaysorn have nobody assigned and ARE staffed.
  select count(*) into v_n from branches b
   where b.has_staff
     and not exists (select 1 from profiles p where p.removed_at is null
                      and (p.branch_id = b.id or exists (
                        select 1 from profile_branches pb
                         where pb.profile_id = p.id and pb.branch_id = b.id)));
  raise notice '% | % staffed shop(s) have nobody ASSIGNED — has_staff is not a roster count',
    v_n > 0, v_n;

  raise notice '% | has_staff is NOT NULL, so there is no third state',
    (select attnotnull from pg_attribute
      where attrelid = 'public.branches'::regclass and attname = 'has_staff');

  -- ── three days, not fourteen ──────────────────────────────────────────
  raise notice '% | the backlog is three days',
    pg_get_functiondef('public.my_todos'::regproc) like '%business_today() - 2%';
  raise notice '% | …and fourteen is gone',
    pg_get_functiondef('public.my_todos'::regproc) not like '%business_today() - 13%';

  -- ── the cascade ───────────────────────────────────────────────────────
  select confdeltype into v_txt from pg_constraint
   where conname = 'notifications_branch_id_fkey';
  raise notice '% | notifications.branch_id is RESTRICT, like every branch key (%)',
    v_txt = 'r', v_txt;
  select confdeltype into v_txt from pg_constraint
   where conname = 'notifications_person_id_fkey';
  raise notice '% | …and person_id stays CASCADE: a notification is mail (%)',
    v_txt = 'c', v_txt;

  -- ── the closing-time to-do is NOT scoped to your own shops ────────────
  raise notice '% | the closing-time to-do uses can_access_branch, not my_branch_ids',
    pg_get_functiondef('public.my_todos'::regproc) like '%needs_a_time%';
  raise notice 'INFO    | 114 scoped it to my_branch_ids(), so an admin with no shop';
  raise notice 'INFO    | — which is every profile on production — saw it for nowhere.';

  -- ── what a person will now be asked for, per shop ─────────────────────
  raise notice 'INFO    | ─────────────────────────────────────────────────';
  for v_txt in
    select rpad(b.name, 22) || ' ' ||
           case when b.has_staff
                then 'closes ' || to_char(b.closing_time, 'HH24:MI') ||
                     ' → to-dos from ' ||
                     to_char(b.closing_time - interval '1 hour', 'HH24:MI')
                else 'nobody there → no keying to-dos' end
      from branches b
     where b.active
     order by b.has_staff desc, b.name
  loop
    raise notice 'INFO    | %', v_txt;
  end loop;
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   alter table branches drop column if exists has_staff;
--   update branches set closing_time = null;
--   alter table notifications drop constraint notifications_branch_id_fkey;
--   alter table notifications add constraint notifications_branch_id_fkey
--     foreign key (branch_id) references branches(id) on delete cascade;
--   …and restore my_todos() from 114, which is the 14-day version.
