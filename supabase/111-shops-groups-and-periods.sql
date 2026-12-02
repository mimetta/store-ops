-- ═══════════════════════════════════════════════════════════════════════════
-- 111 — shop groups, open periods, and one sales source per shop
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Apply to store-ops-uat and production (KindOS).
--
-- REQUIRES: 102   (profile_branches and can_access_branch, which every new
--                  shop below falls under)
--
-- ── SHOP GROUP IS THE ONE SOURCE; store_type FOLLOWS ──────────────────────
--
-- Asked for explicitly: do not keep two fields that can disagree.
--
-- `store_type` is read by `commission_inputs` (which excludes 'office') and
-- by several screens. It cannot simply be replaced — so it stays, and it
-- stops being something anybody sets. `shop_groups.implies_store_type`
-- carries the mapping, a trigger applies it on every write, and a shop's
-- type is then a CONSEQUENCE of its group rather than a second opinion
-- about it.
--
--   Owned shop       → own_store
--   Corner           → consignment
--   Shelf            → consignment
--   Pop-up (Event)   → popup
--
-- Those four values keep every existing shop exactly as it is today:
-- Song Wat and Talat Noi are own_store and are Owned shops; the five
-- consignment shops split into Corner and Shelf, both of which imply
-- consignment. **No shop changes type.** Asserted below, because a
-- migration that reclassified a shop would move its commission.
--
-- An OFFICE has no shop group — it is not a shop. `shop_group_code` is
-- nullable for exactly that case and the trigger leaves those rows alone.
--
-- ── ONE SALES SOURCE, NEVER TWO ───────────────────────────────────────────
--
-- `sales_source` is 'adapos', 'keyed' or 'expense_portal'. The trap is
-- that `pos_branch_code is not null` ALREADY means "takes its sales from
-- AdaPOS", in a dozen places. Two answers to one question is the defect
-- this project keeps finding, so a CHECK binds them in both directions: a
-- shop is 'adapos' if and only if it has a POS code. Existing readers of
-- `pos_branch_code` keep working and cannot disagree with the new column.
--
-- 'expense_portal' is accepted now and nothing reads it yet — the portal
-- API is a design, not a build. A shop set to it would be treated as
-- having no sales until that exists, which is why none is set here.
--
-- ── OPEN AND CLOSED PERIODS, FOR EVERY SHOP ───────────────────────────────
--
-- Asked: should the same periods apply to any shop? **Yes, and they do.**
--
-- A pop-up opens and closes often and that is what prompted it, but the
-- thing being recorded — "this shop was trading between these dates" — is
-- true of every shop, and a Corner that closes for a mall refurbishment is
-- the same event. Restricting it to pop-ups would mean inventing a second
-- mechanism the first time a Corner closed.
--
-- `branches.active` stays the live flag every picker already reads. It is
-- now MAINTAINED from the periods rather than set by hand: closing the open
-- period deactivates the shop, opening one activates it. One fact, one
-- place, and the history is additive — a shop that reopens is the same shop
-- with a second period, never a new row.
--
-- The seed period starts at `created_at::date`, which is when the row was
-- made and is the only date this database has. It is NOT a claim about when
-- the shop opened for business; a shop that was trading before Store Ops
-- existed has an earlier real date and nobody has been asked for it.

begin;

-- ── STEP 0 — preflight ────────────────────────────────────────────────────
do $$
declare v_n int;
begin
  if to_regclass('public.branches') is null then
    raise exception 'branches is missing.';
  end if;
  -- 'popup' must already be permitted or the Pop-up group cannot apply.
  if (select pg_get_constraintdef(oid) from pg_constraint
       where conrelid='public.branches'::regclass
         and conname='branches_store_type_check') not like '%popup%' then
    raise exception 'branches_store_type_check does not permit ''popup'', so '
      'the Pop-up group could not be applied. Refusing.';
  end if;

  select count(*) into v_n from branches
   where store_type = 'own_store' and pos_branch_code is null;
  if v_n > 0 then
    raise exception '% shop(s) are own_store with no POS code. The sales-source '
      'CHECK below would refuse them; decide what they are first.', v_n;
  end if;
end $$;

-- ── STEP 1 ────────────────────────────────────────────────────────────────

-- ── the groups ────────────────────────────────────────────────────────────
create table if not exists public.shop_groups (
  code                text primary key,
  label               text not null,
  -- The mapping that makes this the one source. Constrained to the same
  -- values branches_store_type_check permits, so a new group cannot imply
  -- a type the branches table would refuse.
  implies_store_type  text not null
    check (implies_store_type in ('own_store', 'consignment', 'popup')),
  sort_order          integer not null default 0,
  active              boolean not null default true
);

comment on table public.shop_groups is
  'How a shop is operated. THE one source: branches.store_type is derived '
  'from implies_store_type by trigger and is not set by hand. A new group '
  'is a row, not a code change. 111.';

insert into public.shop_groups (code, label, implies_store_type, sort_order) values
  ('owned',  'Owned shop',     'own_store',   1),
  ('corner', 'Corner',         'consignment', 2),
  ('shelf',  'Shelf',          'consignment', 3),
  ('popup',  'Pop-up (Event)', 'popup',       4)
on conflict (code) do update
  set label = excluded.label,
      implies_store_type = excluded.implies_store_type,
      sort_order = excluded.sort_order;

alter table public.shop_groups enable row level security;
drop policy if exists "read shop_groups" on public.shop_groups;
create policy "read shop_groups" on public.shop_groups
  for select to authenticated using (public.is_known_person());
drop policy if exists "insert shop_groups" on public.shop_groups;
create policy "insert shop_groups" on public.shop_groups
  for insert to authenticated with check (public.has_capability('settings'));
drop policy if exists "update shop_groups" on public.shop_groups;
create policy "update shop_groups" on public.shop_groups
  for update to authenticated
  using (public.has_capability('settings'))
  with check (public.has_capability('settings'));

-- ── the shop's group, and its type following from it ──────────────────────
alter table public.branches
  add column if not exists shop_group_code text references shop_groups(code) on delete restrict,
  add column if not exists sales_source text,
  add column if not exists adapos_shop_code text;

comment on column public.branches.shop_group_code is
  'How this shop is operated. NULL only for an office, which is not a shop. '
  'store_type follows from it by trigger. 111.';

comment on column public.branches.sales_source is
  'Where this shop''s sales come from: adapos (an AdaPOS file), keyed (typed '
  'in Store Ops), or expense_portal. Exactly one. Bound to pos_branch_code '
  'in both directions by a CHECK, because that column already meant the same '
  'thing and two answers to one question drift. 111.';

create or replace function public.branch_type_follows_group()
returns trigger
language plpgsql
as $$
  -- fn-version: 111
begin
  if new.shop_group_code is not null then
    select g.implies_store_type into new.store_type
      from shop_groups g where g.code = new.shop_group_code;
    if new.store_type is null then
      raise exception 'shop group % does not exist', new.shop_group_code;
    end if;
  end if;
  return new;
end
$$;

drop trigger if exists branches_type_follows_group on public.branches;
create trigger branches_type_follows_group
  before insert or update of shop_group_code, store_type on public.branches
  for each row execute function public.branch_type_follows_group();

-- ── which shop is in which group ──────────────────────────────────────────
update public.branches set shop_group_code = 'owned'
 where name in ('Song Wat', 'Talat Noi');
update public.branches set shop_group_code = 'corner'
 where name in ('Siam Discovery', 'Ecotopia', 'Gaysorn');
update public.branches set shop_group_code = 'shelf'
 where name in ('Lofteyes', 'Vanich House');

-- ── one sales source ──────────────────────────────────────────────────────
update public.branches
   set sales_source = case when pos_branch_code is not null then 'adapos' else 'keyed' end,
       adapos_shop_code = pos_branch_code
 where sales_source is null;

do $$ begin
  if not exists (select 1 from pg_constraint
                  where conrelid='public.branches'::regclass
                    and conname='branches_one_sales_source') then
    alter table public.branches
      add constraint branches_one_sales_source
      check (
        sales_source is null
        or (sales_source in ('adapos', 'keyed', 'expense_portal')
            -- A shop is AdaPOS-fed if and only if it has a POS code. Both
            -- directions, so neither column can quietly disagree with the
            -- other.
            and (sales_source = 'adapos') = (pos_branch_code is not null))
      );
  end if;
end $$;

-- ── open and closed periods ───────────────────────────────────────────────
create table if not exists public.shop_open_periods (
  id          uuid primary key default gen_random_uuid(),
  branch_id   uuid not null references branches(id) on delete restrict,
  opened_on   date not null,
  closed_on   date,
  note        text,
  recorded_by uuid references profiles(id) on delete restrict,
  recorded_at timestamptz not null default now(),
  constraint shop_period_ends_after_it_starts
    check (closed_on is null or closed_on >= opened_on)
);

comment on table public.shop_open_periods is
  'Each spell a shop was trading, with dates. A shop that closes and reopens '
  'is the SAME shop with a second period, never a new row — its history '
  'stays attached. branches.active is maintained from these. 111.';

-- Only one period may be open at a time, or "is it trading" has two answers.
create unique index if not exists shop_open_periods_one_open
  on public.shop_open_periods (branch_id) where closed_on is null;

create index if not exists shop_open_periods_branch
  on public.shop_open_periods (branch_id, opened_on);

alter table public.shop_open_periods enable row level security;
drop policy if exists "read shop_open_periods" on public.shop_open_periods;
create policy "read shop_open_periods" on public.shop_open_periods
  for select to authenticated using (public.is_known_person());
drop policy if exists "insert shop_open_periods" on public.shop_open_periods;
create policy "insert shop_open_periods" on public.shop_open_periods
  for insert to authenticated with check (public.has_capability('settings'));
drop policy if exists "update shop_open_periods" on public.shop_open_periods;
create policy "update shop_open_periods" on public.shop_open_periods
  for update to authenticated
  using (public.has_capability('settings'))
  with check (public.has_capability('settings'));

create or replace function public.shop_active_follows_periods()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v_branch uuid;
  -- fn-version: 111
begin
  v_branch := coalesce(new.branch_id, old.branch_id);
  update branches b
     set active = exists (select 1 from shop_open_periods p
                           where p.branch_id = v_branch and p.closed_on is null)
   where b.id = v_branch;
  return coalesce(new, old);
end
$$;

drop trigger if exists shop_periods_set_active on public.shop_open_periods;
create trigger shop_periods_set_active
  after insert or update or delete on public.shop_open_periods
  for each row execute function public.shop_active_follows_periods();

commit;

-- ── STEP 2 — seed the periods, outside the DDL transaction ────────────────
--
-- One open period per shop that is active today. The date is created_at —
-- when the ROW was made, which is the only date this database has. It is
-- not a claim about when the shop opened for business.
insert into public.shop_open_periods (branch_id, opened_on, note)
select b.id, b.created_at::date,
       'Opened on the day the shop was added to Store Ops — the only date '
       'this database has. Not a claim about when it started trading.'
  from branches b
 where b.active
   and not exists (select 1 from shop_open_periods p where p.branch_id = b.id);

-- ── STEP 3 — verify ───────────────────────────────────────────────────────
do $$
declare
  v_n int; v_id uuid; v_type text; v_fb int;
begin
  -- ── nothing was reclassified ──────────────────────────────────────────
  -- The assertion that matters most: commission reads store_type, and a
  -- shop that silently changed type would change what it pays.
  raise notice '% | Song Wat and Talat Noi are still own_store',
    (select count(*) = 2 from branches
      where name in ('Song Wat','Talat Noi') and store_type = 'own_store');
  raise notice '% | and the five Corner/Shelf shops are still consignment',
    (select count(*) = 5 from branches
      where name in ('Siam Discovery','Ecotopia','Gaysorn','Lofteyes','Vanich House')
        and store_type = 'consignment');

  select count(*) into v_n from branches
   where shop_group_code is null and store_type <> 'office';
  raise notice '% | every shop has a group (% without)', v_n = 0, v_n;

  -- ── the type FOLLOWS, and cannot be set against it ────────────────────
  select id into v_id from branches where name = 'Ecotopia';
  if v_id is not null then
    update branches set store_type = 'own_store' where id = v_id;
    select store_type into v_type from branches where id = v_id;
    raise notice '% | setting store_type by hand is overruled by the group (%)',
      v_type = 'consignment', v_type;

    update branches set shop_group_code = 'owned' where id = v_id;
    select store_type into v_type from branches where id = v_id;
    raise notice '% | …and changing the GROUP changes the type (%)',
      v_type = 'own_store', v_type;
    update branches set shop_group_code = 'corner' where id = v_id;
    select store_type into v_type from branches where id = v_id;
    raise notice '% | …and back (%)', v_type = 'consignment', v_type;
  end if;

  -- ── one sales source ──────────────────────────────────────────────────
  select count(*) into v_n from branches
   where sales_source is null and store_type <> 'office';
  raise notice '% | every shop has a sales source (% without)', v_n = 0, v_n;
  raise notice '% | the two POS shops are adapos',
    (select count(*) = 2 from branches
      where sales_source = 'adapos' and pos_branch_code is not null);

  begin
    update branches set sales_source = 'adapos'
     where name = 'Ecotopia';
    raise notice 'f | A SHOP WITH NO POS CODE WAS MARKED adapos';
  exception when check_violation then
    raise notice 't | a shop with no POS code cannot be adapos';
  end;
  begin
    update branches set sales_source = 'keyed' where name = 'Song Wat';
    raise notice 'f | A SHOP WITH A POS CODE WAS MARKED keyed';
  exception when check_violation then
    raise notice 't | …and a shop WITH one cannot be keyed';
  end;

  -- ── periods ───────────────────────────────────────────────────────────
  select count(*) into v_n from branches b
   where b.active and not exists (
     select 1 from shop_open_periods p where p.branch_id = b.id and p.closed_on is null);
  raise notice '% | every active shop has an open period (% without)', v_n = 0, v_n;

  -- Closing the period closes the shop, and reopening is the SAME shop.
  select id into v_id from branches where name = 'Gaysorn';
  if v_id is not null then
    update shop_open_periods set closed_on = business_today()
     where branch_id = v_id and closed_on is null;
    raise notice '% | closing the period deactivates the shop',
      (select not active from branches where id = v_id);

    insert into shop_open_periods (branch_id, opened_on, note)
    values (v_id, business_today(), 'probe 111');
    raise notice '% | …and opening a new one brings it back',
      (select active from branches where id = v_id);

    select count(*) into v_n from shop_open_periods where branch_id = v_id;
    raise notice '% | …with BOTH periods kept, not one row rewritten (%)',
      v_n = 2, v_n;

    -- Two open periods at once would make "is it trading" ambiguous.
    begin
      insert into shop_open_periods (branch_id, opened_on) values (v_id, business_today());
      raise notice 'f | A SECOND OPEN PERIOD WAS ACCEPTED';
    exception when unique_violation then
      raise notice 't | a shop cannot have two open periods at once';
    end;

    -- teardown: back to one period, open, as it was found
    delete from shop_open_periods where branch_id = v_id and note = 'probe 111';
    update shop_open_periods set closed_on = null where branch_id = v_id;
    raise notice '% | the probe left the shop as it found it',
      (select active from branches where id = v_id)
      and (select count(*) = 1 from shop_open_periods where branch_id = v_id);
  end if;

  -- ── what this does to feedback counts ─────────────────────────────────
  -- Read here rather than guessed: the answer is about THIS database's
  -- rows, and UAT's is not production's.
  select count(*) into v_fb from customer_feedback
   where touchpoint_code in ('loft_eyes_thong_lor','unusual_and_friend',
                             'warehouse_30_6','comma_and_dcp');
  raise notice 'INFO    | % past feedback entr(y/ies) are filed at the four', v_fb;
  raise notice 'INFO    |  touchpoints about to be linked to new shops. Those';
  raise notice 'INFO    |  entries will start counting toward those shops.';
  raise notice 'INFO    |  Nothing is rewritten — touchpoint_code does not';
  raise notice 'INFO    |  change; the touchpoint simply gains a branch.';
end $$;

-- ── ROLLBACK ──────────────────────────────────────────────────────────────
--   drop trigger if exists shop_periods_set_active on public.shop_open_periods;
--   drop trigger if exists branches_type_follows_group on public.branches;
--   drop function if exists public.shop_active_follows_periods();
--   drop function if exists public.branch_type_follows_group();
--   drop table if exists public.shop_open_periods;
--   alter table public.branches
--     drop constraint if exists branches_one_sales_source,
--     drop column if exists shop_group_code,
--     drop column if exists sales_source,
--     drop column if exists adapos_shop_code;
--   drop table if exists public.shop_groups;
