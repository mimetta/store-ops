-- 131 — the five things anybody does to a shipment, and the two views of it
--
-- 130 built the shape. This is the behaviour: request, schedule, dispatch,
-- check in, cancel — plus `delivery_board` for logistics and
-- `deliveries_coming` for a KA's phone.
--
-- Every one is SECURITY DEFINER and checks the CAPABILITY, the STAGE and the
-- BRANCH together. 064 is the reason all three: RLS decides which rows, a
-- trigger decides which columns, and neither is a capability check — "both
-- have to be granted, and they are granted in different places."
--
-- ── WHAT THE CHECK-IN DELIBERATELY DOES NOT DO ──────────────────────────
--
-- It writes no stock. `receive_delivery` (029/080/081) upserts stock_levels
-- and writes stock_movements; Warehouse is closed and a delivery to a
-- consignment shop adds no stock, so the new path touches neither table for
-- any shop. `receive_delivery` is left in place and unreferenced, the same
-- way /api/requests/[id]/po was in the other repo.
--
-- ── STEP 0 ──  preflight
-- ── STEP 1 ──  the five actions
-- ── STEP 2 ──  the two views
-- ── STEP 3 ──  verify
-- ── ROLLBACK ──  at the foot

do $$
begin
  if to_regclass('public.delivery_documents') is null then
    raise exception '130 has not been applied here: delivery_documents is missing.';
  end if;
  if not exists (select 1 from public.role_capabilities where capability = 'delivery.request') then
    raise exception '130 has not been applied here: delivery.request is not granted.';
  end if;
end $$;

-- ── STEP 1 — the five actions ────────────────────────────────────────────

begin;

-- ── 1. a manager asks ────────────────────────────────────────────────────
create or replace function public.request_shipment(
  p_branch      uuid,
  p_date_wanted date,
  p_note        text default null,
  p_address     text default null,
  p_contact     text default null,
  p_conditions  text default null)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_me uuid := auth.uid();
  v_id uuid;
  v_b  public.branches%rowtype;
begin
  -- fn-version: 131
  if v_me is null then raise exception 'not signed in'; end if;
  if not public.has_capability('delivery.request') then
    raise exception 'you cannot request a shipment';
  end if;

  select * into v_b from public.branches where id = p_branch;
  if not found then raise exception 'no such shop'; end if;
  if not v_b.active then raise exception 'that shop is closed'; end if;
  -- ANSWER 1: any shop. No can_access_branch here, deliberately — a manager
  -- may order a shipment to a shop they have never stood in. Stated rather
  -- than silently omitted, because every other write in this system is
  -- branch-scoped and the next reader will wonder.
  -- store-type: own_store, consignment and popup all take shipments; only
  -- office does not, and it is excluded by NEGATION so a type invented later
  -- can be delivered to rather than silently refused.
  if v_b.store_type = 'office' then
    raise exception 'head office does not take shipments';
  end if;

  if p_date_wanted is null or p_date_wanted < public.business_today() then
    raise exception 'say which day it is wanted, and not one that has gone';
  end if;

  insert into public.deliveries
    (branch_id, reference, status, requested_by, requested_at, date_wanted,
     notes, deliver_to_address, receiving_contact, delivery_conditions)
  values
    (p_branch, public.next_delivery_reference(p_branch), 'requested', v_me, now(),
     p_date_wanted, p_note,
     -- The shop's details, copied — not joined live. A shipment delivered in
     -- January should still say where it went, even if the shop moves in
     -- March. An override given here wins for THIS shipment only.
     coalesce(nullif(btrim(coalesce(p_address, '')), ''), v_b.deliver_to_address),
     coalesce(nullif(btrim(coalesce(p_contact, '')), ''), v_b.receiving_contact),
     coalesce(nullif(btrim(coalesce(p_conditions, '')), ''), v_b.delivery_conditions))
  returning id into v_id;

  return v_id;
end
$$;

-- ── 2. logistics puts it on a day ────────────────────────────────────────
create or replace function public.schedule_shipment(
  p_delivery uuid,
  p_date     date,
  p_slot     text,
  p_time     time default null)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare v_d public.deliveries%rowtype;
begin
  -- fn-version: 131
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if not public.has_capability('delivery.schedule') then
    raise exception 'you cannot schedule shipments';
  end if;

  select * into v_d from public.deliveries where id = p_delivery;
  if not found then raise exception 'no such shipment'; end if;
  if v_d.status not in ('requested','scheduled') then
    raise exception 'that shipment is already %', v_d.status;
  end if;

  -- ANSWER 2: the half-day is required; the exact time is optional and is
  -- added when logistics knows it.
  if p_slot not in ('morning','afternoon') then
    raise exception 'a shipment goes out in the morning or the afternoon';
  end if;
  if p_date is null then raise exception 'say which day'; end if;

  update public.deliveries
     set status = 'scheduled', delivery_date = p_date, slot = p_slot,
         exact_time = p_time, scheduled_by = auth.uid(), scheduled_at = now()
   where id = p_delivery;
end
$$;

-- ── 3. it leaves, and the DO says so ─────────────────────────────────────
create or replace function public.dispatch_shipment(p_delivery uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare v_d public.deliveries%rowtype;
begin
  -- fn-version: 131
  if not public.has_capability('delivery.schedule') then
    raise exception 'you cannot send shipments';
  end if;
  select * into v_d from public.deliveries where id = p_delivery;
  if not found then raise exception 'no such shipment'; end if;
  if v_d.status <> 'scheduled' then
    raise exception 'only a scheduled shipment can leave (this one is %)', v_d.status;
  end if;

  -- D: "logistics uploads it the day the delivery leaves". The stage IS the
  -- DO — moving without one would make `in_transit` mean nothing.
  if not exists (select 1 from public.delivery_documents
                  where delivery_id = p_delivery and kind = 'do'
                    and file_deleted_at is null) then
    raise exception 'upload the DO before marking it on the way';
  end if;

  update public.deliveries
     set status = 'in_transit', dispatched_by = auth.uid(), dispatched_at = now()
   where id = p_delivery;
end
$$;

-- ── 4. it arrives ────────────────────────────────────────────────────────
create or replace function public.check_in_shipment(
  p_delivery uuid,
  p_outcome  text,
  p_note     text default null)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare v_d public.deliveries%rowtype;
begin
  -- fn-version: 131
  if auth.uid() is null then raise exception 'not signed in'; end if;

  select * into v_d from public.deliveries where id = p_delivery;
  if not found then raise exception 'no such shipment'; end if;
  if v_d.status not in ('scheduled','in_transit') then
    raise exception 'that shipment is %', v_d.status;
  end if;

  -- G: the shop checks it in — or logistics does, for a shelf shop with
  -- nobody in it. Two doors, and `received_by` records which was used, so
  -- "the shop confirmed" and "logistics confirmed" are never one claim.
  if not ((public.has_capability('receiving') and public.can_access_branch(v_d.branch_id))
          or public.has_capability('delivery.schedule')) then
    raise exception 'you cannot check in a shipment at that shop';
  end if;

  if p_outcome not in ('in_full','problem') then
    raise exception 'received in full, or received with a problem';
  end if;
  if p_outcome = 'problem' and length(btrim(coalesce(p_note, ''))) = 0 then
    raise exception 'say what the problem was';
  end if;

  -- F and G: the signed DO is the evidence the shipment arrived, whoever
  -- presses the button.
  if not exists (select 1 from public.delivery_documents
                  where delivery_id = p_delivery and kind = 'signed_do'
                    and file_deleted_at is null) then
    raise exception 'attach the signed DO before checking it in';
  end if;
  if p_outcome = 'problem'
     and not exists (select 1 from public.delivery_documents
                      where delivery_id = p_delivery and kind = 'problem_photo'
                        and file_deleted_at is null) then
    raise exception 'attach a photo of the problem';
  end if;

  -- NO STOCK. Warehouse is closed, and a delivery to a consignment shop
  -- adds none. Neither stock_levels nor stock_movements is touched here for
  -- any shop; `receive_delivery` still exists and nothing calls it.
  update public.deliveries
     set status = 'received', received_by = auth.uid(), received_at = now(),
         receipt_outcome = p_outcome,
         receipt_note = case when p_outcome = 'problem' then btrim(p_note) end
   where id = p_delivery;
end
$$;

-- ── 5. logistics cannot do it ────────────────────────────────────────────
create or replace function public.cancel_shipment(p_delivery uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_d    public.deliveries%rowtype;
  v_shop text;
begin
  -- fn-version: 131
  if not public.has_capability('delivery.schedule') then
    raise exception 'you cannot cancel shipments';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 5 then
    raise exception 'say why it cannot be done';
  end if;

  select * into v_d from public.deliveries where id = p_delivery;
  if not found then raise exception 'no such shipment'; end if;
  if v_d.status = 'received' then
    raise exception 'that shipment has already arrived';
  end if;
  if v_d.status = 'cancelled' then
    raise exception 'that shipment was already cancelled';
  end if;

  update public.deliveries
     set status = 'cancelled', cancelled_by = auth.uid(), cancelled_at = now(),
         cancel_reason = btrim(p_reason)
   where id = p_delivery;

  -- ANSWER 4: the manager who asked is TOLD, and told the reason. A refusal
  -- a requester cannot tell from an abandoned request is the 029 shape —
  -- information collected and never shown to the person who needs it.
  if v_d.requested_by is not null then
    select name into v_shop from public.branches where id = v_d.branch_id;
    insert into public.notifications
      (person_id, kind, subject_id, subject_key, branch_id, title, href)
    values (v_d.requested_by, 'shipment_cancelled', p_delivery,
            'shipment:' || p_delivery::text, v_d.branch_id,
            'Shipment to ' || coalesce(v_shop, 'a shop') || ' cancelled — ' || btrim(p_reason),
            '/deliveries');
  end if;
end
$$;

commit;

-- ── STEP 2 — the two views ───────────────────────────────────────────────

begin;

-- ── the board (C) ────────────────────────────────────────────────────────
create or replace function public.delivery_board(p_from date, p_to date)
returns table (
  branch_id uuid, branch_name text, shop_group text, group_label text,
  group_order int, on_date date, delivery_id uuid, reference text,
  status text, slot text, exact_time time, note text, documents_ready boolean)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  -- fn-version: 131
  if not public.has_capability('delivery.schedule') then
    raise exception 'you cannot see the delivery board';
  end if;
  -- Bounded in SQL rather than by the caller: shops x days, and a range
  -- nobody asks for is a range nobody should be able to ask for.
  if p_to < p_from then raise exception 'that is not a range'; end if;
  if p_to - p_from > 62 then raise exception 'at most two months at a time'; end if;

  return query
  with shops as (
    -- C: EVERY shop, grouped. No can_access_branch — the board is logistics'
    -- whole job and `delivery.schedule` is what gates it.
    -- store-type: every type except office, by NEGATION, so a new one shows
    -- up rather than silently vanishing from the board.
    select b.id, b.name, b.shop_group_code, g.label, g.sort_order
      from public.branches b
      left join public.shop_groups g on g.code = b.shop_group_code
     where b.active and b.store_type <> 'office'
  ),
  days as (select d::date as dt from generate_series(p_from, p_to, interval '1 day') d)
  select s.id, s.name, s.shop_group_code, coalesce(s.label, 'Other'),
         coalesce(s.sort_order, 99), dy.dt,
         d.id, d.reference, d.status, d.slot, d.exact_time, d.notes,
         -- "Ready" differs by stage, so the board can colour a cell that is
         -- waiting on paperwork rather than on a van.
         case d.status
           when 'scheduled'  then exists (select 1 from public.delivery_documents dd
                                           where dd.delivery_id = d.id and dd.kind = 'do'
                                             and dd.file_deleted_at is null)
           when 'in_transit' then true
           when 'received'   then true
           else false
         end
    from shops s
    cross join days dy
    left join public.deliveries d
      on d.branch_id = s.id and d.delivery_date = dy.dt
     and d.status in ('scheduled','in_transit','received')
   order by coalesce(s.sort_order, 99), s.name, dy.dt;
end
$$;

-- ── the phone (E) ────────────────────────────────────────────────────────
create or replace function public.deliveries_coming(p_days int default 7)
returns table (
  delivery_id uuid, branch_id uuid, branch_name text, on_date date,
  slot text, exact_time time, status text, note text,
  request_doc_kind text, request_doc_path text, do_path text)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  -- fn-version: 131
  if p_days < 1 or p_days > 31 then
    raise exception 'between 1 and 31 days';
  end if;

  return query
  select d.id, d.branch_id, b.name, d.delivery_date, d.slot, d.exact_time,
         d.status, d.notes,
         rq.kind, rq.storage_path, dodoc.storage_path
    from public.deliveries d
    join public.branches b on b.id = d.branch_id
    -- E: "across all their shops" — my_branch_ids() is the same list the
    -- roster and the key-in pickers use, so a KA at three shops sees three.
    join public.my_branch_ids() m on m.branch_id = d.branch_id
    left join lateral (
      select dd.kind, dd.storage_path from public.delivery_documents dd
       where dd.delivery_id = d.id and dd.kind in ('doi','so')
         and dd.file_deleted_at is null
       order by dd.uploaded_at desc limit 1) rq on true
    left join lateral (
      select dd.storage_path from public.delivery_documents dd
       where dd.delivery_id = d.id and dd.kind = 'do'
         and dd.file_deleted_at is null
       order by dd.uploaded_at desc limit 1) dodoc on true
   where d.status in ('scheduled','in_transit')
     and d.delivery_date between public.business_today()
                             and public.business_today() + (p_days - 1)
   order by d.delivery_date, d.slot nulls last, b.name;
end
$$;

commit;

-- ── STEP 3 — verify ──────────────────────────────────────────────────────

do $$
declare
  v_mgr   uuid;
  v_logi  uuid;
  v_shop  uuid;
  v_id    uuid;
  v_n     int;
  v_notif int;
begin
  select p.id into v_mgr from public.profiles p
    join public.role_capabilities rc on rc.role = p.portal_role
   where rc.capability = 'delivery.request' and p.portal_role <> 'inactive' limit 1;
  select p.id into v_logi from public.profiles p
   where p.portal_role = 'logistics' limit 1;
  select b.id into v_shop from public.branches b
   where b.active and b.shop_group_code = 'owned' limit 1;

  if v_mgr is null or v_logi is null then
    raise notice 'SKIPPED | need a manager and a logistics account';
    return;
  end if;

  -- ── a manager asks, for a shop they have never stood in ────────────────
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_id := public.request_shipment(v_shop, public.business_today() + 2, 'probe 131');
  raise notice '% | a manager can request a shipment to any shop', v_id is not null;
  raise notice '% | …and it starts as requested, with no day set',
    (select status = 'requested' and delivery_date is null
       from public.deliveries where id = v_id);

  -- A day that has gone is refused.
  begin
    perform public.request_shipment(v_shop, public.business_today() - 1, 'probe');
    raise notice 'f | a shipment was requested for a day that has gone';
  exception when others then
    raise notice 't | a day that has gone is refused';
  end;

  -- ── logistics schedules it ─────────────────────────────────────────────
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_logi, 'role', 'authenticated')::text, true);

  begin
    perform public.schedule_shipment(v_id, public.business_today() + 2, 'evening');
    raise notice 'f | a third half-day was accepted';
  exception when others then
    raise notice 't | only morning or afternoon';
  end;

  perform public.schedule_shipment(v_id, public.business_today() + 2, 'morning', '09:30');
  raise notice '% | …schedules with a half-day and an optional exact time',
    (select status = 'scheduled' and slot = 'morning' and exact_time = '09:30'
       from public.deliveries where id = v_id);

  -- ── it cannot leave without a DO ───────────────────────────────────────
  begin
    perform public.dispatch_shipment(v_id);
    raise notice 'f | it left with NO DO';
  exception when others then
    raise notice '% | it cannot leave without a DO (%)',
      sqlerrm like '%DO%', left(sqlerrm, 40);
  end;

  insert into public.delivery_documents (delivery_id, branch_id, kind, storage_path)
  values (v_id, v_shop, 'do', v_shop || '/' || v_id || '/do-probe.pdf');
  perform public.dispatch_shipment(v_id);
  raise notice '% | …and goes on the way once the DO is there',
    (select status = 'in_transit' from public.deliveries where id = v_id);

  -- ── check-in needs the signed DO ───────────────────────────────────────
  begin
    perform public.check_in_shipment(v_id, 'in_full');
    raise notice 'f | it was checked in with NO signed DO';
  exception when others then
    raise notice '% | check-in needs the signed DO (%)',
      sqlerrm like '%signed DO%', left(sqlerrm, 40);
  end;

  insert into public.delivery_documents (delivery_id, branch_id, kind, storage_path)
  values (v_id, v_shop, 'signed_do', v_shop || '/' || v_id || '/signed-probe.jpg');

  begin
    perform public.check_in_shipment(v_id, 'problem', 'two boxes crushed');
    raise notice 'f | a problem was accepted with no photo';
  exception when others then
    raise notice '% | a problem needs a photo (%)',
      sqlerrm like '%photo%', left(sqlerrm, 40);
  end;

  perform public.check_in_shipment(v_id, 'in_full');
  raise notice '% | …and checks in in full', (select status = 'received'
    and receipt_outcome = 'in_full' from public.deliveries where id = v_id);

  -- NO STOCK, which is the whole of F's last line.
  raise notice '% | checking in wrote no stock movement',
    not exists (select 1 from public.stock_movements
                 where created_at > now() - interval '1 minute');

  -- ── cancel tells the person who asked ──────────────────────────────────
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_id := public.request_shipment(v_shop, public.business_today() + 4, 'probe cancel');
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_logi, 'role', 'authenticated')::text, true);

  begin
    perform public.cancel_shipment(v_id, '');
    raise notice 'f | cancelled with no reason';
  exception when others then
    raise notice 't | a cancellation needs a reason';
  end;

  perform public.cancel_shipment(v_id, 'no van available that week');
  select count(*) into v_notif from public.notifications
   where person_id = v_mgr and kind = 'shipment_cancelled' and subject_id = v_id;
  raise notice '% | the manager who asked is told, with the reason (% notification)',
    v_notif = 1, v_notif;
  raise notice '% | …and the reason is IN the message',
    (select title like '%no van available%' from public.notifications
      where subject_id = v_id and kind = 'shipment_cancelled' limit 1);

  -- ── the board and the phone ────────────────────────────────────────────
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_logi, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.delivery_board(
    public.business_today(), public.business_today() + 6);
  raise notice '% | the board returns every shop x day (% cells)', v_n > 0, v_n;
  raise notice '% | …grouped owned, corner, shelf, pop-up',
    (select count(distinct shop_group) from public.delivery_board(
       public.business_today(), public.business_today() + 6)) >= 2;

  begin
    perform public.delivery_board(public.business_today(), public.business_today() + 90);
    raise notice 'f | a 90-day board was allowed';
  exception when others then
    raise notice 't | the board refuses more than two months';
  end;

  -- ── tidy up ────────────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', null, true);
  delete from public.notifications where kind = 'shipment_cancelled' and subject_id = v_id;
  delete from public.delivery_documents where storage_path like '%probe%';
  delete from public.deliveries where notes like 'probe%';
  raise notice '% | the probe left nothing behind',
    not exists (select 1 from public.deliveries where notes like 'probe%');
end $$;

-- ── ROLLBACK ─────────────────────────────────────────────────────────────
--
-- drop function if exists public.request_shipment(uuid,date,text,text,text,text);
-- drop function if exists public.schedule_shipment(uuid,date,text,time);
-- drop function if exists public.dispatch_shipment(uuid);
-- drop function if exists public.check_in_shipment(uuid,text,text);
-- drop function if exists public.cancel_shipment(uuid,text);
-- drop function if exists public.delivery_board(date,date);
-- drop function if exists public.deliveries_coming(int);
