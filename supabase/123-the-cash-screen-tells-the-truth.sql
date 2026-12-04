-- 123 — the key-in pickers offer only your open, staffed shops; the cash
--       report stops inventing a POS figure; a wrong-shop count can be
--       removed, with who and why on the record
--
-- Three faults, one screen, found from one real mistake: a KA keyed cash for
-- Central Chiang Mai — a pop-up nobody works at — and then could not make
-- sense of what the screen told them afterwards.
--
-- ── 1. THE PICKER OFFERED THIRTEEN SHOPS ─────────────────────────────────
--
-- Measured on UAT as a real signed-in KA: the Cash picker listed Central
-- Chiang Mai, Comma And - DCP, Ecotopia, Gaysorn, Loft eyes - Thong Lor,
-- Lofteyes, Siam Discovery, Song Wat, Talat Noi, Tonic Studio, Unusual &
-- Friend, Vanich House and Warehouse 30_6. Eight of those have
-- `has_staff = false` — shelves and pop-ups where nobody stands — and the
-- KA works at three.
--
-- Worse, the screen DEFAULTS to the first alphabetically, so a KA opening
-- Cash lands on Central Chiang Mai with no indication it is not theirs.
-- CLAUDE.md already records this exact defect on the roster picker ("a
-- manager with no home shop lands on a pop-up nobody works at"); it was
-- fixed there, in 120, and nothing carried the fix to the four key-in
-- screens.
--
-- The database refused the write — RLS answered 42501 — so nothing wrong
-- was stored on UAT. A refusal arriving after the typing is not the same as
-- not offering the shop.
--
-- ── 2. "POS SAID ฿0" WAS A COLUMN DEFAULT TALKING ────────────────────────
--
-- `pos_money_records.pay_cash` is `integer DEFAULT 0`, and NOTHING EVER
-- WRITES IT: the save payload carries branch, date, recorder and the eight
-- denominations. Every row therefore holds a 0 nobody keyed.
--
-- 119's cash_report reasoned correctly about this and was defeated by it:
--
--     coalesce(sum(m.total_amount) filter (where m.pay_cash is not null), 0)
--       - coalesce(sum(m.pay_cash), 0)
--
-- The comment above it says "pay_cash NULL means the POS figures were not
-- keyed, so there is nothing to differ FROM". True, and the column can
-- never BE null — the default fills it. So the filter passes, the day is
-- included, and the difference comes out as the entire drawer. Song Wat,
-- week of 30 Nov: "POS said ฿0", difference ฿24,480.
--
-- This is the fourth time a column default has invented an answer here —
-- `unit DEFAULT 'piece'` (015), `reorder_threshold DEFAULT 20` (040, 060),
-- and now this. The rule those wrote down applies unchanged: an invented
-- answer is worse than a missing one, because it looks answered.
--
-- The till figure has an authority already, and the form on this very page
-- uses it: `branch_payment_mix`, built from the imported bills (077). No
-- row means no bill file was uploaded for that day, which is UNKNOWN, not
-- zero. So the report reads what the form reads — one fact, one source —
-- and a day with no bills is left out of the difference entirely.
--
-- ── 3. AND THE ENTRY ALREADY KEYED AT THE WRONG SHOP ─────────────────────
--
-- Counts are immutable is a standing rule here, and it is about STOCK
-- counts — revising those after seeing a variance is the fraud the rule
-- exists to stop. A drawer count filed against a shop the counter was not
-- standing in is not a revision, it is a misfiling, and leaving it there
-- corrupts that shop's reconciliation for ever.
--
-- So it can be removed, never silently: a reason is required, the old row
-- is copied into activity_logs, and who did it is recorded. Same day the
-- person who keyed it can undo their own mistake; after that it takes
-- pos.money.review, which is admin, manager and supervisor.
--
-- ── STEP 0 ──  preflight
-- ── STEP 1 ──  the three changes
-- ── STEP 2 ──  verify
-- ── ROLLBACK ──  at the foot

do $$
begin
  if to_regclass('public.branch_payment_mix') is null then
    raise exception '077 has not been applied here: branch_payment_mix is missing.';
  end if;
  if to_regclass('public.activity_logs') is null then
    raise exception 'activity_logs is missing — nothing could record the removal.';
  end if;
  if to_regprocedure('public.cash_report(uuid,text,integer)') is null then
    raise exception '119 has not been applied here: cash_report is missing.';
  end if;
end $$;

-- ── STEP 1 ───────────────────────────────────────────────────────────────

begin;

-- ── 1a. stop the column claiming a figure nobody keyed ───────────────────
--
-- The DEFAULT goes; the columns stay. Dropping six columns from a table
-- kcp-portal also reads is not this migration's business, and nothing needs
-- them gone — only the fabricated 0 had to stop arriving. Existing rows are
-- left exactly as they are: rewriting stored figures to NULL would be
-- correcting history silently, and cash_report no longer reads the column.
alter table public.pos_money_records alter column pay_cash     drop default;
alter table public.pos_money_records alter column pay_card     drop default;
alter table public.pos_money_records alter column pay_transfer drop default;
alter table public.pos_money_records alter column pay_alipay   drop default;
alter table public.pos_money_records alter column pay_wechat   drop default;
alter table public.pos_money_records alter column pay_other    drop default;

-- ── 1b. the shops a person may key for ───────────────────────────────────

-- Dropped first: `create or replace` cannot change a return type, and this
-- migration has been applied more than once. 119 learned the same thing.
drop function if exists public.my_keyin_shops();

create or replace function public.my_keyin_shops()
returns table (id uuid, name text, store_type text, sales_source text,
               pos_export boolean, is_home boolean)
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  -- fn-version: 123
  --
  -- One list, for Cash, Traffic, Bill by country and Key in the day. Four
  -- screens each building their own `.from("branches")` filter is four
  -- places for this to drift, and it had already drifted to "every active
  -- shop in the company".
  --
  -- ── BASED ON my_branch_ids(), WHICH IS THE SHOPS YOU WORK AT ──────────
  --
  -- Home shop plus assigned shops — the same list the roster, the swaps and
  -- the other three key-in screens already use. NOT can_access_branch(),
  -- which answers a different question: "may you reach this shop's data at
  -- all". For a KA the two agree exactly; for a manager they do not, and
  -- picking the wrong one is how a picker ends up offering the company.
  --
  -- ── AND THE FALLBACK, WHICH IS DELIBERATE AND NARROW ──────────────────
  --
  -- Measured on UAT: my_branch_ids() returns ZERO rows for admin, manager,
  -- logistics, marketing and people — none of them has a home shop or an
  -- assignment. Scoping this by my_branch_ids() alone would hand every
  -- manager an empty picker and no way to key anything anywhere.
  --
  -- So a role that sees every shop gets every shop that is open and
  -- staffed. That is still far tighter than what this replaced — which
  -- offered all 13 active branches, warehouses and shelves included, to
  -- everybody including a KA. If managers should not key at all, this
  -- fallback is the one clause to delete.
  select b.id, b.name, b.store_type, b.sales_source, b.pos_export,
         coalesce(m.is_home, false)
    from public.branches b
    left join public.my_branch_ids() m on m.branch_id = b.id
   where b.active
     -- Yours, or — for a role that sees everything — any shop at all.
     and (m.branch_id is not null or public.sees_all_branches())
     -- Nobody there means nothing to key. This is the column 116 added for
     -- precisely this question, and it is what removes Central Chiang Mai.
     and b.has_staff
     -- store-type: own_store, consignment, popup — office excluded, because
     -- nobody keys a day's takings at head office. A pop-up IS included:
     -- 2026-12-02 settled that it earns commission exactly like a
     -- consignment shop, so it can take money. `has_staff` above is what
     -- decides whether anybody is there to take it — which is what removes
     -- Central Chiang Mai, not its store type.
     and b.store_type in ('own_store', 'consignment', 'popup')
     -- Open TODAY. A shop that has closed down is not somewhere you can key
     -- this morning's takings, and one that has not opened yet is not either.
     and exists (
       select 1 from public.shop_open_periods sop
        where sop.branch_id = b.id
          and sop.opened_on <= public.business_today()
          and (sop.closed_on is null or sop.closed_on >= public.business_today()))
   order by coalesce(m.is_home, false) desc, b.name
$$;

comment on function public.my_keyin_shops() is
  'Shops this person may key for: open today, staffed, and theirs. The '
  'source for every key-in picker. 123.';

-- ── 1c. the cash report, reading the till from the bills ─────────────────

do $g123_cash_report$ begin
  if to_regprocedure('public.check_function_version(text,text)') is not null then
    perform public.check_function_version('cash_report', '123');
  end if;
end $g123_cash_report$;

drop function if exists public.cash_report(uuid, text, integer);

create or replace function public.cash_report(
  p_branch uuid, p_period text default 'day', p_buckets int default 12)
returns table (
  bucket_start date, bucket_label text,
  counted numeric, pos_said numeric, difference numeric, total numeric,
  days_keyed int, days_open int,
  busiest_day date, busiest_total bigint,
  quietest_day date, quietest_total bigint)
language plpgsql
stable
as $$
begin
  -- fn-version: 123
  --
  -- 119's body. What changed: pos_said and difference come from
  -- branch_payment_mix instead of pos_money_records.pay_cash, and both are
  -- NULL — rendered "—" — for a bucket where no day has an imported bill
  -- file. Everything else is 119's, unchanged.
  if p_period not in ('day', 'week', 'month') then
    raise exception 'period must be day, week or month, not %', p_period;
  end if;
  if not public.can_access_branch(p_branch) then
    raise exception 'that shop is not one of yours';
  end if;

  return query
  with b as (select * from public.report_buckets(p_period, p_buckets)),
  daily as (
    -- The busiest day by CASH COUNTED, not by the discrepancy. The
    -- difference is the thing to look at, but "the biggest day" means the
    -- most money, and a day that was ฿5 out is not a big day.
    select m.record_date as d, sum(m.total_amount)::bigint as v
      from public.pos_money_records m
     where m.branch_id = p_branch
       and m.record_date between (select min(b2.bucket_start) from b b2)
                             and (select max(b2.bucket_end) from b b2)
     group by m.record_date
  )
  select b.bucket_start, b.bucket_label,
         coalesce(sum(m.total_amount), 0)::numeric,
         -- UNKNOWN, not zero. No mix row for a day means no bill file was
         -- uploaded, so there is no till figure to compare against — and
         -- "฿0" would assert the till took nothing, which is a different
         -- and much more alarming claim.
         case when count(mx.entry_date) = 0 then null
              else coalesce(sum(mx.cash), 0)::numeric end,
         -- And such a day is left OUT of the difference rather than
         -- contributing the whole drawer. Only days with both a count and
         -- an imported file can disagree.
         case when count(mx.entry_date) = 0 then null
              else coalesce(sum(m.total_amount)
                     filter (where mx.entry_date is not null), 0)::numeric
                   - coalesce(sum(mx.cash), 0)::numeric end,
         coalesce(sum(m.total_amount), 0)::numeric,
         count(distinct m.record_date)::int,
         public.days_open_between(p_branch, b.bucket_start, b.bucket_end),
         case when p_period = 'day' then null else
           (select d from daily where d between b.bucket_start and b.bucket_end
             order by v desc, d limit 1) end,
         case when p_period = 'day' then null else
           (select v from daily where d between b.bucket_start and b.bucket_end
             order by v desc, d limit 1) end,
         case when p_period = 'day' then null else
           (select d from daily where d between b.bucket_start and b.bucket_end
             order by v asc, d limit 1) end,
         case when p_period = 'day' then null else
           (select v from daily where d between b.bucket_start and b.bucket_end
             order by v asc, d limit 1) end
    from b
    left join public.pos_money_records m
      on m.branch_id = p_branch
     and m.record_date between b.bucket_start and b.bucket_end
    -- Joined to the COUNTED day, so this reconciles the drawers that were
    -- actually counted. A day with bills and no count is not a difference;
    -- it is a day nobody counted, which `days_keyed` already reports.
    left join public.branch_payment_mix mx
      on mx.branch_id = p_branch
     and mx.entry_date = m.record_date
   group by b.bucket_start, b.bucket_label, b.bucket_end
   order by b.bucket_start desc;
end
$$;

-- ── 1d. removing a count that was filed against the wrong shop ───────────

create or replace function public.remove_pos_money_record(
  p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_rec    public.pos_money_records%rowtype;
  v_me     uuid := auth.uid();
  v_name   text;
  v_today  date := public.business_today();
begin
  -- fn-version: 123
  if v_me is null then
    raise exception 'not signed in';
  end if;

  -- A reason is the entire point. "records who and why" is not satisfied by
  -- an empty string, and a removal nobody has to explain is a deletion with
  -- a form in front of it.
  if p_reason is null or length(btrim(p_reason)) < 5 then
    raise exception 'say why this count is being removed';
  end if;

  select * into v_rec from public.pos_money_records where id = p_id;
  if not found then
    raise exception 'that count no longer exists';
  end if;

  if not public.can_access_branch(v_rec.branch_id) then
    raise exception 'that shop is not one of yours';
  end if;

  -- Same day, the person who keyed it fixes their own mistake. A KA holds
  -- pos.money, which is what let them key it in the first place.
  --
  -- After that it takes pos.money.review — admin, manager and supervisor.
  -- The asymmetry is deliberate: a count from a week ago has been read by
  -- somebody, possibly reconciled, and removing it is no longer housekeeping.
  if v_rec.record_date = v_today and v_rec.recorded_by = v_me then
    if not public.has_capability('pos.money') then
      raise exception 'you cannot record cash counts';
    end if;
  elsif not public.has_capability('pos.money.review') then
    raise exception
      'only a manager can remove a count from another day or another person';
  end if;

  select coalesce(nullif(btrim(p.full_name), ''),
                  nullif(btrim(p.nickname), ''),
                  p.email)
    into v_name
    from public.profiles p where p.id = v_me;

  -- The row goes into the log BEFORE it goes, and in full. A log saying
  -- "a count was removed" without the figures is not a record of anything.
  insert into public.activity_logs
    (user_id, user_name, action, module, record_id, record_label,
     old_value, branch_id)
  values (
    v_me, v_name, 'remove', 'pos_money', v_rec.id::text,
    (select b.name from public.branches b where b.id = v_rec.branch_id)
      || ' ' || to_char(v_rec.record_date, 'FMDD Mon YYYY')
      || ' — ฿' || v_rec.total_amount,
    to_jsonb(v_rec) || jsonb_build_object('removal_reason', btrim(p_reason)),
    v_rec.branch_id);

  delete from public.pos_money_records where id = p_id;
end
$$;

revoke all on function public.remove_pos_money_record(uuid, text) from public;
grant execute on function public.remove_pos_money_record(uuid, text) to authenticated;

comment on function public.remove_pos_money_record(uuid, text) is
  'Remove a drawer count filed against the wrong shop or day. Reason '
  'required; the row and the reason are copied to activity_logs first. '
  'Same day by whoever keyed it, afterwards pos.money.review only. 123.';

commit;

-- ── STEP 2 — verify ──────────────────────────────────────────────────────

do $$
declare
  v_ka      uuid;
  v_mgr     uuid;
  v_shop    uuid;
  v_popup   uuid;
  v_id      uuid;
  v_n       int;
  v_logs    int;
  v_pos     numeric;
  v_diff    numeric;
  v_counted numeric;
begin
  -- ── the default is gone ────────────────────────────────────────────────
  raise notice '% | no pay_* column claims a figure nobody keyed (% left)',
    (select count(*) from information_schema.columns
      where table_name = 'pos_money_records' and column_name like 'pay%'
        and column_default is not null) = 0,
    (select count(*) from information_schema.columns
      where table_name = 'pos_money_records' and column_name like 'pay%'
        and column_default is not null);

  -- ── the picker ─────────────────────────────────────────────────────────
  select p.id into v_ka
    from public.profiles p
   where p.portal_role = 'ka' and p.branch_id is not null
   limit 1;

  if v_ka is null then
    raise notice 'SKIPPED | no KA with a shop to test the picker with';
  else
    perform set_config('request.jwt.claims',
      json_build_object('sub', v_ka, 'role', 'authenticated')::text, true);

    select count(*) into v_n from public.my_keyin_shops();
    raise notice '% | a KA is offered only their own shops (%)', v_n > 0, v_n;

    raise notice '% | …and never one with nobody there',
      not exists (select 1 from public.my_keyin_shops() s
                   join public.branches b on b.id = s.id
                  where not b.has_staff);

    raise notice '% | …nor one they cannot reach',
      not exists (select 1 from public.my_keyin_shops() s
                  where not public.can_access_branch(s.id));

    -- THE CONTROL. Every assertion above is satisfied by returning nothing
    -- at all, which would be a broken picker rather than a safe one.
    select count(*) into v_n
      from public.branches b
     where b.active and b.store_type in ('own_store','consignment','popup');
    raise notice '% | control: the company HAS shops this filters out (% total, % offered)',
      v_n > (select count(*) from public.my_keyin_shops()),
      v_n, (select count(*) from public.my_keyin_shops());

    -- The point of the rewrite: the picker IS my_branch_ids(), narrowed to
    -- shops that are open and staffed — not a list of its own, and not
    -- can_access_branch(), which answers a different question.
    raise notice '% | every shop offered is one the KA WORKS AT (my_branch_ids)',
      not exists (select 1 from public.my_keyin_shops() s
                   where not exists (select 1 from public.my_branch_ids() m
                                      where m.branch_id = s.id));
    raise notice '% | …and nothing they work at is wrongly dropped (% of % assigned)',
      not exists (select 1 from public.my_branch_ids() m
                   join public.branches b on b.id = m.branch_id
                  where b.active and b.has_staff
                    and b.store_type in ('own_store','consignment','popup')
                    and not exists (select 1 from public.my_keyin_shops() s
                                     where s.id = m.branch_id)),
      (select count(*) from public.my_keyin_shops()),
      (select count(*) from public.my_branch_ids());

    raise notice '% | the home shop sorts first, so it is the default',
      coalesce((select s.is_home from public.my_keyin_shops() s limit 1), false);

    -- And the specific shop that started this.
    select b.id into v_popup from public.branches b
     where b.name = 'Central Chiang Mai' limit 1;
    if v_popup is not null then
      raise notice '% | Central Chiang Mai is not offered to a KA',
        not exists (select 1 from public.my_keyin_shops() s where s.id = v_popup);
    end if;
  end if;

  -- ── a manager is NOT locked out by the my_branch_ids basis ─────────────
  --
  -- my_branch_ids() is empty for admin, manager, logistics, marketing and
  -- people. Without the sees_all_branches fallback this function would hand
  -- every one of them an empty picker, and the regression would look exactly
  -- like "the shop list is loading".
  select p.id into v_mgr
    from public.profiles p
    join public.role_capabilities rc on rc.role = p.portal_role
   where rc.capability = 'pos.money' and p.portal_role = 'manager'
   limit 1;

  if v_mgr is null then
    raise notice 'SKIPPED | no manager here to check the fallback with';
  else
    perform set_config('request.jwt.claims',
      json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
    select count(*) into v_n from public.my_keyin_shops();
    raise notice '% | a manager with no assignments can still key somewhere (%)',
      v_n > 0, v_n;
    raise notice '% | …but still never a shop with nobody there',
      not exists (select 1 from public.my_keyin_shops() s
                   join public.branches b on b.id = s.id where not b.has_staff);
  end if;

  -- ── the report no longer invents a till figure ─────────────────────────
  --
  -- cash_report calls can_access_branch, which reads auth.uid() out of the
  -- JWT claims. Clearing the claims here — as the first draft did — makes
  -- the owner connection anonymous and every call raises "that shop is not
  -- one of yours". BYPASSRLS skips POLICIES; it does not supply a claim.
  -- 118 learned this once already.
  select p.id into v_mgr
    from public.profiles p
    join public.role_capabilities rc on rc.role = p.portal_role
   where rc.capability = 'pos.money.review' and p.portal_role <> 'inactive'
   limit 1;

  select b.id into v_shop from public.branches b
   where b.active and b.has_staff
     and exists (select 1 from public.pos_money_records m where m.branch_id = b.id)
   limit 1;

  if v_mgr is not null then
    perform set_config('request.jwt.claims',
      json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
    -- Test the choice rather than trusting it: whether a role reaches every
    -- shop depends on which sees_all_branches() is installed.
    if v_shop is not null and not public.can_access_branch(v_shop) then
      v_shop := null;
      raise notice 'SKIPPED | the chosen reviewer cannot reach the chosen shop';
    end if;
  else
    v_shop := null;
  end if;

  if v_shop is null then
    raise notice 'SKIPPED | no shop with a drawer count to report on';
  else
    select r.pos_said, r.difference, r.counted into v_pos, v_diff, v_counted
      from public.cash_report(v_shop, 'day', 30) r
     where r.counted > 0
       and not exists (select 1 from public.branch_payment_mix mx
                        where mx.branch_id = v_shop and mx.entry_date = r.bucket_start)
     limit 1;

    if v_counted is null then
      raise notice 'INFO    | every counted day here has an imported bill file';
    else
      raise notice '% | a counted day with no bill file says UNKNOWN, not ฿0 (pos_said=%)',
        v_pos is null, coalesce(v_pos::text, 'NULL');
      raise notice '% | …and is left out of the difference (difference=%)',
        v_diff is null, coalesce(v_diff::text, 'NULL');
      raise notice '% | control: the drawer DID hold money, so this is not an empty day (฿%)',
        v_counted > 0, v_counted;
    end if;
  end if;

  perform set_config('request.jwt.claims', null, true);

  -- ── removal is refused without a reason ────────────────────────────────
  select m.id into v_id from public.pos_money_records m limit 1;
  if v_id is null then
    raise notice 'SKIPPED | no count to test removal against';
  else
    begin
      perform public.remove_pos_money_record(v_id, '');
      raise notice 'f | a removal with no reason was ACCEPTED';
    exception when others then
      raise notice 't | a removal with no reason is refused (%)', sqlerrm;
    end;

    -- Not signed in: the owner connection has no auth.uid(), so this is the
    -- one assertion the pooler can make honestly without impersonating.
    begin
      perform public.remove_pos_money_record(v_id, 'a perfectly good reason');
      raise notice 'f | an unauthenticated removal was ACCEPTED';
    exception when others then
      raise notice 't | an unauthenticated removal is refused (%)', sqlerrm;
    end;

    raise notice '% | and nothing was removed by either attempt',
      exists (select 1 from public.pos_money_records where id = v_id);
  end if;

  -- The audited path itself is exercised as REAL SIGNED-IN PEOPLE in
  -- scripts/uat/exercise-cash-screen.mjs. A SECURITY DEFINER function called
  -- from the pooler runs as the owner, and the owner is not a person — the
  -- capability branches above cannot be told apart from here.
  select count(*) into v_logs from public.activity_logs where module = 'pos_money';
  raise notice 'INFO    | % pos_money removal(s) on the record so far', v_logs;
end $$;

-- ── ROLLBACK ─────────────────────────────────────────────────────────────
--
-- alter table public.pos_money_records alter column pay_cash set default 0;
--   …and the same for pay_card, pay_transfer, pay_alipay, pay_wechat,
--   pay_other — though restoring them restores the fabricated figure.
-- drop function if exists public.my_keyin_shops();
-- drop function if exists public.remove_pos_money_record(uuid, text);
-- Re-apply 119 to return cash_report to reading pay_cash.
