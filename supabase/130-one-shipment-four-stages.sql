-- 130 — one shipment, four stages, with its own documents
--
-- Design approved in docs/delivery-redesign.md, with these answers:
--
--   1. A manager can request a shipment to ANY shop.
--   2. Time is Morning or Afternoon, required, plus an optional exact time
--      logistics adds when it knows it.
--   3. No approval stage. The manager's request IS the approval.
--   4. Logistics can cancel with a REQUIRED reason, and the manager who
--      asked gets a notification carrying it.
--   5. The existing delivery photos stay in the old bucket.
--   · Documents: a separate private bucket, PDF and images, 15 MB, the same
--     storage rules and check:rls tests as the photos.
--
-- ── WHAT WAS MEASURED FIRST ──────────────────────────────────────────────
--
-- All 8 existing deliveries are `received`, so nothing is in flight and no
-- history has to be moved through a state change. `slot` already CHECKs
-- exactly `morning | afternoon`, which is answer 2 — so that half needs no
-- new vocabulary, only an optional exact time beside it. And `shop_groups`
-- already holds owned / corner / shelf / popup, which is what decides DOI
-- versus SO.
--
-- ── WHAT THIS MAKES UN-RE-RUNNABLE, named rather than discovered ────────
--
-- 027 and 029 can no longer be re-applied, and that is a consequence of the
-- feature rather than an oversight:
--
--   027:727  inserts a delivery naming delivery_date but NOT slot — which
--            was fine while slot defaulted to 'morning', and is now refused
--            by deliveries_scheduled_has_a_day.
--   029:237  inserts one naming neither.
--   both     then insert into delivery_lines, which delivery_lines_are_closed
--            refuses unconditionally. A shipment has no product list now.
--
-- Neither file is edited: they are what production actually ran, and
-- rewriting an applied migration is a divergence the catalogue cannot show.
-- Re-running an old migration is already discouraged here — CLAUDE.md
-- records that doing so is how UAT and production silently diverged once.
-- If 027 or 029 ever genuinely has to run again, it will fail loudly at its
-- verify block with the schema already correct, which is the safe direction.
--
-- check:rls's own fixture hit the same constraint and WAS fixed, because it
-- is a live test rather than a historical record: it now names the day and
-- the half-day, as any real caller must.
--
-- ── STEP 0 ──  preflight
-- ── STEP 1 ──  the shop's three delivery fields
-- ── STEP 2 ──  the shipment: stages, request, schedule, receipt, cancel
-- ── STEP 3 ──  documents: table, bucket, storage policies
-- ── STEP 4 ──  the capability, and the functions
-- ── STEP 5 ──  verify
-- ── ROLLBACK ──  at the foot

do $$
begin
  if to_regclass('public.deliveries') is null then
    raise exception 'deliveries is missing.';
  end if;
  if to_regclass('public.shop_groups') is null then
    raise exception 'shop_groups is missing (111).';
  end if;
  if to_regclass('public.notifications') is null then
    raise exception 'notifications is missing (114) — a cancellation could not be told to anybody.';
  end if;
  if exists (select 1 from public.deliveries where status not in ('received','cancelled')) then
    raise exception 'There are deliveries in flight. This migration assumes none; look before running it.';
  end if;
end $$;

-- ── STEP 1 — the shop's delivery details ─────────────────────────────────

begin;

alter table public.branches add column if not exists deliver_to_address  text;
alter table public.branches add column if not exists receiving_contact   text;
alter table public.branches add column if not exists delivery_conditions text;

comment on column public.branches.deliver_to_address is
  'Where a shipment goes. Copied onto a shipment at request time, not joined '
  'live: a shipment delivered in January should still say where it went. 130.';

commit;

-- ── STEP 2 — the shipment ────────────────────────────────────────────────

begin;

-- A requested shipment has no day yet, so the two columns that describe the
-- SCHEDULE must be allowed to be empty until logistics sets them. They are
-- then required from `scheduled` onwards, by the CHECK below — which is the
-- honest way round: nullable in the column, mandatory in the state.
alter table public.deliveries alter column delivery_date drop not null;
alter table public.deliveries alter column slot          drop not null;

-- ── AND THEIR DEFAULTS GO, WHICH IS NOT COSMETIC ────────────────────────
--
-- `delivery_date DEFAULT business_today()` and `slot DEFAULT 'morning'`.
-- Dropping NOT NULL alone would not have given a requested shipment an
-- empty day: the defaults would have filled them in, so a shipment a
-- manager wanted for Thursday would have appeared on the board as scheduled
-- for THIS MORNING, and the constraint below would have been satisfied by
-- an answer nobody gave.
--
-- Found because this migration's own verify block asserted the constraint
-- would fire and it did not. Fifth time a column default has invented an
-- answer here — `unit DEFAULT 'piece'` (015), `reorder_threshold DEFAULT 20`
-- (060), `pay_cash DEFAULT 0` (123), the AdaPOS zero (128), and now this.
alter table public.deliveries alter column delivery_date drop default;
alter table public.deliveries alter column slot          drop default;

-- `status DEFAULT 'scheduled'` is LEFT ALONE, deliberately. Three older
-- migrations insert into this table without naming a status (027 twice, 029
-- once) and mean exactly 'scheduled' by it. Dropping it would turn those
-- into NOT NULL violations. Every new path names its stage explicitly.

-- Warehouse is closed. A shipment is from the company now, not from a
-- warehouse; the 8 rows that have one keep it.
alter table public.deliveries alter column warehouse_id  drop not null;
-- `reference` is generated per branch and a requested shipment has one from
-- the start, so it stays NOT NULL.

alter table public.deliveries add column if not exists requested_by    uuid references public.profiles(id);
alter table public.deliveries add column if not exists requested_at    timestamptz;
alter table public.deliveries add column if not exists date_wanted     date;
alter table public.deliveries add column if not exists exact_time      time;
alter table public.deliveries add column if not exists scheduled_by    uuid references public.profiles(id);
alter table public.deliveries add column if not exists scheduled_at    timestamptz;
alter table public.deliveries add column if not exists dispatched_by   uuid references public.profiles(id);
alter table public.deliveries add column if not exists dispatched_at   timestamptz;
alter table public.deliveries add column if not exists receipt_outcome text;
alter table public.deliveries add column if not exists receipt_note    text;
alter table public.deliveries add column if not exists cancelled_by    uuid references public.profiles(id);
alter table public.deliveries add column if not exists cancelled_at    timestamptz;
alter table public.deliveries add column if not exists cancel_reason   text;
-- The three from the Shop page, copied at request time and editable for THIS
-- shipment only (B). NULL means "as the shop has it", which is why they are
-- not back-filled.
alter table public.deliveries add column if not exists deliver_to_address  text;
alter table public.deliveries add column if not exists receiving_contact   text;
alter table public.deliveries add column if not exists delivery_conditions text;

-- ── the four stages ──────────────────────────────────────────────────────
--
-- `requested` is new. `delivered` goes: no row uses it, and a shelf shop is
-- not a fifth stage — it is the same `received` reached by logistics rather
-- than by a KA, which `received_by` already distinguishes.
alter table public.deliveries drop constraint if exists deliveries_status_check;
alter table public.deliveries add constraint deliveries_status_check
  check (status in ('requested','scheduled','in_transit','received','cancelled'));

-- A scheduled shipment has a day and a half-day. A requested one does not
-- yet. Stated as a constraint so no code path can produce a scheduled
-- shipment nobody can find on the board.
alter table public.deliveries drop constraint if exists deliveries_scheduled_has_a_day;
alter table public.deliveries add constraint deliveries_scheduled_has_a_day
  check (status in ('requested','cancelled')
         or (delivery_date is not null and slot is not null));

-- F: a problem must say what it was; "received in full" must not carry a
-- note nobody will read.
alter table public.deliveries drop constraint if exists deliveries_receipt_outcome_check;
alter table public.deliveries add constraint deliveries_receipt_outcome_check
  check (receipt_outcome is null
         or (receipt_outcome = 'in_full'  and receipt_note is null)
         or (receipt_outcome = 'problem'  and length(btrim(coalesce(receipt_note,''))) > 0));

-- 4: a cancellation without a reason is a shipment that vanished.
alter table public.deliveries drop constraint if exists deliveries_cancel_has_a_reason;
alter table public.deliveries add constraint deliveries_cancel_has_a_reason
  check (status <> 'cancelled' or length(btrim(coalesce(cancel_reason,''))) > 0);

commit;

-- ── STEP 3 — documents ───────────────────────────────────────────────────

begin;

create table if not exists public.delivery_documents (
  id              uuid primary key default gen_random_uuid(),
  -- Composition: a document has no meaning without its shipment. 058's test.
  delivery_id     uuid not null references public.deliveries(id) on delete cascade,
  -- Reference data: RESTRICT, same reasoning as every other branch key.
  branch_id       uuid not null references public.branches(id) on delete restrict,
  kind            text not null,
  storage_path    text not null,
  byte_size       int,
  uploaded_by     uuid references public.profiles(id),
  uploaded_at     timestamptz not null default now(),
  file_deleted_at timestamptz,
  constraint delivery_documents_kind_check
    check (kind in ('doi','so','do','signed_do','problem_photo'))
);

-- rebuild-safe: not applicable — nothing clears this table.

comment on table public.delivery_documents is
  'The papers of one shipment. doi/so from the manager at request, do from '
  'logistics at dispatch, signed_do and problem_photo at check-in. 130.';

create index if not exists delivery_documents_by_delivery
  on public.delivery_documents (delivery_id, kind);

alter table public.delivery_documents enable row level security;

drop policy if exists "read delivery_documents" on public.delivery_documents;
create policy "read delivery_documents" on public.delivery_documents
  for select to authenticated
  using ((public.has_capability('receiving')
          or public.has_capability('delivery.schedule'))
         and public.can_access_branch(branch_id));

drop policy if exists "attach delivery_documents" on public.delivery_documents;
create policy "attach delivery_documents" on public.delivery_documents
  for insert to authenticated
  with check ((public.has_capability('receiving')
               or public.has_capability('delivery.schedule')
               or public.has_capability('delivery.request'))
              and public.can_access_branch(branch_id));

-- ── the bucket ───────────────────────────────────────────────────────────
--
-- Separate from `delivery-photos`, which keeps its three existing rows and
-- its 5 MB image-only rules. This one takes PDFs as well, at 15 MB, because
-- a DOI or SO is a document rather than a snap of a box.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('delivery-documents', 'delivery-documents', false, 15728640,
        array['application/pdf','image/jpeg','image/png','image/webp','image/heic'])
on conflict (id) do update
  set public = false,
      file_size_limit = 15728640,
      allowed_mime_types = excluded.allowed_mime_types;

-- THE PATH IS THE PERMISSION. Branch first, so one can_access_branch on
-- foldername(name)[1] answers it without joining through two tables on
-- every read. The uploader controls the path, so the branch in it is a
-- CLAIM — and the claim is checked, which is what makes the design work.
--
--   {branch_id}/{delivery_id}/{kind}-{uuid}.{ext}

drop policy if exists "delivery documents are readable in your branch" on storage.objects;
create policy "delivery documents are readable in your branch" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'delivery-documents'
    and public.can_access_branch((storage.foldername(name))[1]::uuid)
    and (public.has_capability('receiving')
         or public.has_capability('delivery.schedule'))
  );

drop policy if exists "delivery documents are uploadable" on storage.objects;
create policy "delivery documents are uploadable" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'delivery-documents'
    and public.can_access_branch((storage.foldername(name))[1]::uuid)
    and (public.has_capability('receiving')
         or public.has_capability('delivery.schedule')
         or public.has_capability('delivery.request'))
  );

-- A document is evidence. Replacing one in place would let the evidence
-- change under the person relying on it, so there is no UPDATE policy at
-- all and every upload gets a fresh path — 082's rule, which exists because
-- a retry that depends on cleaning up after the last one breaks for exactly
-- the person retrying.
drop policy if exists "delivery documents are removable by a manager" on storage.objects;
create policy "delivery documents are removable by a manager" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'delivery-documents'
    and public.can_access_branch((storage.foldername(name))[1]::uuid)
    and public.has_capability('delivery.schedule')
  );

commit;

-- ── STEP 4 — the capability and the functions ────────────────────────────

begin;

-- rebuild-safe: role_capabilities — 004 clears and re-seeds this table, so
-- these rows are also listed there. delivery.request for admin and manager.
insert into public.role_capabilities (role, capability)
select r, 'delivery.request' from unnest(array['admin','manager']) r
on conflict do nothing;

-- ── the DOI/SO rule, derived from the shop and never typed ──────────────
create or replace function public.required_request_document(p_branch uuid)
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  -- fn-version: 130
  --
  -- B: "Document type follows the shop: DOI for an owned store, SO for
  -- Corner, Shelf and Pop-up." shop_group_code already carries that, set on
  -- the Shop page, so nothing here guesses from a name or a store_type.
  select case when b.shop_group_code = 'owned' then 'doi' else 'so' end
    from public.branches b where b.id = p_branch
$$;

-- ── one-way stages ───────────────────────────────────────────────────────
create or replace function public.delivery_stage_is_one_way()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
declare
  v_rank  constant jsonb :=
    '{"requested":1,"scheduled":2,"in_transit":3,"received":4,"cancelled":4}'::jsonb;
begin
  -- fn-version: 130
  if NEW.status = OLD.status then return NEW; end if;

  -- The owner is exempt, exactly as 096 established: every legitimate writer
  -- is a SECURITY DEFINER function that has already checked the capability,
  -- the stage and the branch. Read from the catalogue rather than hardcoding
  -- 'postgres', so a restore under another owner does not lock the sanctioned
  -- functions out of their own table.
  if current_user = (select pg_get_userbyid(relowner) from pg_class
                      where oid = 'public.deliveries'::regclass) then
    return NEW;
  end if;

  if OLD.status = 'received' then
    raise exception 'that shipment has been received; it cannot move again';
  end if;
  if OLD.status = 'cancelled' then
    raise exception 'that shipment was cancelled';
  end if;
  if NEW.status <> 'cancelled'
     and (v_rank ->> NEW.status)::int < (v_rank ->> OLD.status)::int then
    raise exception 'a shipment does not go backwards (% → %)', OLD.status, NEW.status;
  end if;
  return NEW;
end
$$;

drop trigger if exists deliveries_stage_is_one_way on public.deliveries;
create trigger deliveries_stage_is_one_way
  before update of status on public.deliveries
  for each row execute function public.delivery_stage_is_one_way();

-- ── no new product lines ─────────────────────────────────────────────────
--
-- The 22 existing rows are the only record of what those 8 deliveries
-- contained and are kept. Nothing new writes them: the product list is in
-- the document now.
create or replace function public.delivery_lines_are_closed()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
begin
  -- fn-version: 130
  raise exception 'a shipment has no product list — it is in the document (130)';
end
$$;

drop trigger if exists delivery_lines_are_closed on public.delivery_lines;
create trigger delivery_lines_are_closed
  before insert on public.delivery_lines
  for each row execute function public.delivery_lines_are_closed();

commit;

-- ── STEP 5 — verify ──────────────────────────────────────────────────────

do $$
declare
  v_mgr    uuid;
  v_shop   uuid;
  v_owned  uuid;
  v_corner uuid;
  v_id     uuid;
  v_n      int;
  v_before int;
begin
  -- Counted BEFORE anything is attempted, so the claim below is about
  -- PRESERVATION rather than about how many rows this database happens to
  -- hold. The first version asserted `count > 0` — true on UAT's 22 rows and
  -- false on production, which has never had a delivery. It reported FAILED
  -- about a migration that had done nothing wrong, which is the worst kind
  -- of alarm: one that is indistinguishable from a real one.
  select count(*) into v_before from public.delivery_lines;
  select b.id into v_owned from public.branches b
   where b.active and b.shop_group_code = 'owned' limit 1;
  select b.id into v_corner from public.branches b
   where b.active and b.shop_group_code in ('corner','shelf','popup') limit 1;

  raise notice '% | an owned store wants a DOI (%)',
    public.required_request_document(v_owned) = 'doi',
    public.required_request_document(v_owned);
  raise notice '% | a corner, shelf or pop-up wants an SO (%)',
    public.required_request_document(v_corner) = 'so',
    public.required_request_document(v_corner);

  -- ── the stages bind ────────────────────────────────────────────────────
  select p.id into v_mgr from public.profiles p
    join public.role_capabilities rc on rc.role = p.portal_role
   where rc.capability = 'delivery.request' and p.portal_role <> 'inactive' limit 1;
  raise notice '% | somebody holds delivery.request (%)',
    v_mgr is not null, coalesce(v_mgr::text, 'nobody');

  insert into public.deliveries
    (branch_id, reference, status, requested_by, requested_at, date_wanted, notes)
  values (v_owned, 'PROBE130-' || substr(gen_random_uuid()::text, 1, 8),
          'requested', v_mgr, now(), public.business_today() + 3, 'probe')
  returning id into v_id;
  raise notice 't | a requested shipment needs no day yet';

  -- A scheduled one does.
  begin
    update public.deliveries set status = 'scheduled' where id = v_id;
    raise notice 'f | a shipment was SCHEDULED with no day or slot';
  exception when check_violation then
    raise notice 't | a shipment cannot be scheduled without a day and a half-day';
  end;

  update public.deliveries
     set status = 'scheduled', delivery_date = public.business_today() + 3,
         slot = 'morning', scheduled_at = now()
   where id = v_id;
  raise notice 't | …and schedules once it has them';

  -- Backwards is refused — as a real signed-in person, because the owner is
  -- exempt by design and would prove the opposite of the claim.
  if v_mgr is not null then
    perform set_config('request.jwt.claims',
      json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    begin
      update public.deliveries set status = 'requested' where id = v_id;
      raise notice 'f | a shipment went BACKWARDS';
    exception when others then
      raise notice '% | a shipment does not go backwards (%)',
        sqlerrm like '%backwards%' or sqlerrm like '%policy%', sqlerrm;
    end;
    execute 'reset role';
    perform set_config('request.jwt.claims', null, true);
  end if;

  -- A cancellation must say why.
  begin
    update public.deliveries set status = 'cancelled' where id = v_id;
    raise notice 'f | a shipment was cancelled with NO REASON';
  exception when check_violation then
    raise notice 't | a cancellation must carry a reason';
  end;

  -- A problem must carry a note; "in full" must not.
  begin
    update public.deliveries set receipt_outcome = 'problem' where id = v_id;
    raise notice 'f | a PROBLEM was recorded with no note';
  exception when check_violation then
    raise notice 't | a problem must say what it was';
  end;

  -- ── no new product lines ───────────────────────────────────────────────
  begin
    insert into public.delivery_lines (delivery_id, product_id, expected_qty)
    values (v_id, (select id from public.products limit 1), 1);
    raise notice 'f | a product line was added to a shipment';
  exception when others then
    raise notice '% | a shipment takes no product list (%)',
      sqlerrm like '%no product list%', left(sqlerrm, 48);
  end;

  select count(*) into v_n from public.delivery_lines;
  if v_before = 0 then
    -- Three outcomes, not two. "Nothing was lost" is trivially true where
    -- there was nothing to lose, and saying PASS would dress an untested
    -- claim as a tested one.
    raise notice 'INFO    | there were no product lines here to keep, so preservation is untested';
  else
    raise notice '% | the % existing line(s) are still there (% now)',
      v_n = v_before, v_before, v_n;
  end if;

  -- ── the bucket ─────────────────────────────────────────────────────────
  raise notice '% | the documents bucket is PRIVATE',
    not (select public from storage.buckets where id = 'delivery-documents');
  raise notice '% | …takes PDFs as well as images (%)',
    'application/pdf' = any (select unnest(allowed_mime_types) from storage.buckets
                              where id = 'delivery-documents'),
    (select array_to_string(allowed_mime_types, ', ') from storage.buckets
      where id = 'delivery-documents');
  raise notice '% | …at 15 MB (%)',
    (select file_size_limit from storage.buckets where id = 'delivery-documents') = 15728640,
    (select file_size_limit from storage.buckets where id = 'delivery-documents');
  raise notice '% | …and the old photo bucket is untouched at 5 MB',
    (select file_size_limit from storage.buckets where id = 'delivery-photos') = 5242880;
  raise notice '% | every new storage policy names its bucket_id',
    not exists (select 1 from pg_policy
                 where polrelid = 'storage.objects'::regclass
                   and polname like 'delivery documents%'
                   and coalesce(pg_get_expr(polqual, polrelid), '')
                       || coalesce(pg_get_expr(polwithcheck, polrelid), '')
                       not like '%delivery-documents%');

  -- ── leave nothing behind ───────────────────────────────────────────────
  delete from public.delivery_documents where delivery_id = v_id;
  delete from public.deliveries where id = v_id;
  raise notice '% | the probe shipment is gone',
    not exists (select 1 from public.deliveries where reference like 'PROBE130%');
end $$;

-- ── ROLLBACK ─────────────────────────────────────────────────────────────
--
-- drop trigger if exists delivery_lines_are_closed on public.delivery_lines;
-- drop trigger if exists deliveries_stage_is_one_way on public.deliveries;
-- drop table if exists public.delivery_documents;
-- alter table public.deliveries drop constraint deliveries_scheduled_has_a_day;
-- …and restore the old status CHECK. The bucket cannot be dropped by SQL
-- (protect_buckets_delete) — use the Storage API.
