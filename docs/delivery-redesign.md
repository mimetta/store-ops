# One shipment, four stages

**Nothing is built.** Schema design, for your word before any of it exists.

---

## 0. What is here today, measured

| | |
|---|---|
| `deliveries` | 8 rows, **all `received`**. `branch_id`, `warehouse_id` **NOT NULL**, `reference`, `delivery_date`, `slot`, `status`, `notes`, `created_by`, `received_by`, `received_at` |
| `delivery_lines` | 22 rows — the product list this redesign removes |
| `delivery_photos` | 3 rows. `storage_path`, `branch_id`, `delivery_id`, `delivery_line_id` (nullable since 082) |
| `stock_discrepancies` | 4 rows, keyed on `delivery_line_id` |
| status CHECK | `scheduled, in_transit, delivered, received, cancelled` |
| bucket | `delivery-photos`, **private**, 5 MB, path `{branch_id}/{delivery_line_id}/{uuid}.jpg` |
| functions | `schedule_delivery`, `receive_delivery`, `set_delivery_status`, `next_delivery_reference` |
| capabilities | `delivery.schedule` → admin, logistics, manager · `receiving` → admin, ka, logistics, manager, supervisor |

And **`shop_groups` already holds your four groups**, with labels and a sort
order: `owned` (Owned store), `corner` (Corner), `shelf` (Shelf), `popup`
(Pop-up (Event)). The board's grouping and the DOI/SO rule both key on
`branches.shop_group_code`, which already exists and is already set for all
thirteen shops. No new vocabulary.

**The eight existing rows are all `received` and all carry a warehouse.** So
nothing in flight has to be migrated through a state change — the history
can stay exactly as it is, which is what §8 relies on.

---

## 1. The spine: one shipment, four stages

(A) says one thing moves through four stages, not two features. So one table
and one status column, and the stages are the status:

```
requested  →  scheduled  →  in_transit  →  received
   ▲             ▲              ▲             ▲
 manager      logistics      logistics      the shop  (or logistics, §7)
 asks for     puts it on     uploads the    checks it
 a shipment   a day & time   DO: it left    in
```

`cancelled` stays, reachable from any stage before `received`.

**`delivered` is retired.** Today's CHECK has both `delivered` and
`received`, and the redesign has one final stage. Shelf shops are not a
fifth stage — they are the same `received`, reached by logistics instead of
by a KA (G), and **who** did it is already recorded in `received_by`.
Keeping both would mean two words for one fact and a board with two colours
for the same thing.

The transitions are one-way and enforced by a trigger, not by hope:

| from | to | by |
|---|---|---|
| — | `requested` | `delivery.request` (manager, admin) |
| `requested` | `scheduled` | `delivery.schedule` |
| `scheduled` | `in_transit` | `delivery.schedule`, **and only with a DO attached** |
| `scheduled` or `in_transit` | `received` | `receiving` at that shop, or `delivery.schedule` (G) |
| anything but `received` | `cancelled` | whoever may act at that stage |

Backwards moves are refused. 096 already established the pattern and the
reason: *a guard that has only ever been met by people trying to do the right
thing has not been tested.*

---

## 2. Schema

### 2a. `deliveries` — changed, not replaced

```sql
alter table deliveries alter column warehouse_id drop not null;
alter table deliveries add column requested_by     uuid references profiles(id);
alter table deliveries add column requested_at     timestamptz;
alter table deliveries add column date_wanted      date;
alter table deliveries add column scheduled_at     timestamptz;
alter table deliveries add column scheduled_by     uuid references profiles(id);
alter table deliveries add column dispatched_at    timestamptz;
alter table deliveries add column receipt_outcome  text;   -- 'in_full' | 'problem'
alter table deliveries add column receipt_note     text;
-- the three that come from the Shop page, overridable for ONE shipment (B)
alter table deliveries add column deliver_to_address   text;
alter table deliveries add column receiving_contact    text;
alter table deliveries add column delivery_conditions  text;
```

**`warehouse_id` must become nullable.** Warehouse is closed, and a shipment
is now from the company rather than from a warehouse. All 8 existing rows
have one and keep it; new ones will not.

`date_wanted` is the manager's ask; `delivery_date` stays as the scheduled
day, set by logistics. **Two columns, because they are two different
claims** — collapsing them loses the ability to see that a shop asked for
Tuesday and got Thursday, which is the whole reason a request stage exists.

`receipt_outcome` is `in_full | problem` (F). NULL until received.
A CHECK binds the pair: a `problem` must carry a `receipt_note`, and
`in_full` must not — a note on an "everything fine" check-in is a note
nobody will read, and a problem without one is a shrug.

### 2b. `delivery_lines` — kept, never written again

(B): *"No product list: it is in the document."*

The 22 rows are real history of 8 real deliveries. They are not deleted.
Instead:

- `delivery_lines_immutable` already refuses edits to a shipped delivery;
  a second trigger refuses **inserts** for any delivery created after this
  migration, so the table becomes append-never rather than quietly
  half-used.
- `stock_discrepancies` hangs off `delivery_line_id` and keeps its 4 rows.
  The new problem path (F) is `receipt_outcome = 'problem'` plus a note and
  a photo on the shipment itself — **not** a discrepancy row, because a
  discrepancy is per product line and there are no lines any more.

**This is the part I would most like your eye on.** The alternative is
dropping `delivery_lines` and `stock_discrepancies` outright, which is
cleaner and destroys the only record of what those eight deliveries
contained. I am proposing to keep them.

### 2c. `delivery_documents` — new

```sql
create table delivery_documents (
  id            uuid primary key default gen_random_uuid(),
  delivery_id   uuid not null references deliveries(id) on delete cascade,
  branch_id     uuid not null references branches(id) on delete restrict,
  kind          text not null,       -- 'doi' | 'so' | 'do' | 'signed_do' | 'problem_photo'
  storage_path  text not null,
  byte_size     int,
  uploaded_by   uuid references profiles(id),
  uploaded_at   timestamptz not null default now(),
  file_deleted_at timestamptz
);
```

`on delete cascade` from the delivery, because a document has no meaning
without its shipment — that is the composition test from 058, and the
contrast with `branch_id`, which is reference data and therefore RESTRICT.

Five kinds, and each has exactly one moment:

| kind | who | when | required |
|---|---|---|---|
| `doi` | manager | requesting, **owned store** | **yes, before sending** |
| `so` | manager | requesting, **corner / shelf / pop-up** | **yes, before sending** |
| `do` | logistics | the day it leaves | **yes, before `in_transit`** |
| `signed_do` | the shop at check-in, or logistics for a shelf | receiving | **yes, before `received`** |
| `problem_photo` | the shop | receiving, only when `problem` | yes, when `problem` |

**The DOI/SO rule is derived, never typed** (B: "Document type follows the
shop"). `owned` → `doi`; `corner`, `shelf`, `popup` → `so`. A CHECK compares
the kind against the shop's `shop_group_code` at write time, so the wrong
document cannot be filed even by an API call.

**Both DOs are shown together** (D). `do` and `signed_do` are two rows of the
same shipment, so "match them" is reading one record, not joining two
features.

### 2d. `branches` — the three fields from (B)

```sql
alter table branches add column deliver_to_address  text;
alter table branches add column receiving_contact   text;
alter table branches add column delivery_conditions text;
```

Set on the Shop page. Copied onto the shipment **at request time**, not
joined live — the same reasoning the expense portal's `requester_name` uses:
if a shop's contact changes in March, a shipment delivered in January should
still say who received it then. Editing them on the shipment changes that
shipment only, which is exactly (B).

**`location` already exists and is not the same thing.** It is a short label
("Song Wat"), not a delivery address. I would leave it alone.

---

## 3. Who may do what

One new capability, `delivery.request`, for the manager's "New shipment
request". Everything else reuses what exists:

| | admin | manager | logistics | supervisor | ka |
|---|---|---|---|---|---|
| `delivery.request` — ask for a shipment | ✓ | ✓ | | | |
| `delivery.schedule` — board, DO, schedule | ✓ | ✓ | ✓ | | |
| `receiving` — check in at your own shop | ✓ | ✓ | ✓ | ✓ | ✓ |

**Logistics sees and schedules for every shop** (C), and **already does**.

An earlier draft of this document said logistics was *not* in
`sees_all_branches()`. That was wrong, and I had not read the function
before writing it. `role_sees_all_branches` lists
`admin, manager, people, marketing, logistics, superadmin` — logistics has
been in it all along, and measured on UAT it reaches all 13 active shops
today. **Nothing needs widening for the delivery board.** What that already
exposes is measured in §3a.

RLS on `deliveries` stays branch-scoped as it is today; `delivery_documents`
gets `can_access_branch(branch_id)` for read, and writes go through
SECURITY DEFINER functions that check the stage and the capability together.

### 3a. What logistics can already reach, measured

Asked of UAT as the real `logistics` user through RLS, each read in its own
transaction, against what the owner sees:

| | owner | **logistics** | supervisor |
|---|---|---|---|
| `pos_money_records` — **cash** | 3 | **0** | 1 |
| `pay_rates` — **pay** | 9 | **0** | 0 |
| `commission_branches` — **commission** | 1 | **0** | — |
| `overtime_records` | 1 | **0** | — |
| `sales_bills` — **sales** | 1342 / 2 shops | **1342 / 2 shops** | 1120 / 1 shop |
| `sales_postings` — **sales** | 2 / 2 shops | **2 / 2 shops** | 1 / 1 shop |
| `branch_monthly_goals` | 2 / 2 shops | **2 / 2 shops** | 1 / 1 shop |

The commission and overtime tables were empty, so a zero there proved
nothing — a row was seeded in each inside a transaction, read as logistics,
and rolled back. Both are genuinely blocked.

**Cash, pay, commission and overtime are closed to logistics**, and they are
closed by CAPABILITY, exactly as the rule requires: it holds none of
`pos.money`, `payout.view`, `commission.settings` or `overtime.record`.

**Sales is open to logistics, company-wide, today.** `sales_bills`,
`sales_postings` and `branch_monthly_goals` all accept `stock.reports` in
their read policy, and logistics holds `stock.reports`. This is not caused
by the delivery work and would not be changed by it — it is the answer to
"does it have access to sales", and the answer is yes, already. Whether that
is wanted is a separate decision; it is question 4 below.

---

## 4. Documents and the bucket

(Your instruction: *"Documents use the private photo bucket's rules and the
`check:rls` storage tests."*)

The existing `delivery-photos` bucket, unchanged: **private**, 5 MB,
`can_access_branch(foldername(name)[1])`, and the three assertions
`check:rls` already makes — the bucket is private, a signed URL does serve
it, and every storage policy names its `bucket_id`.

Path: **`{branch_id}/{delivery_id}/{kind}-{uuid}.{ext}`**

Branch first, because *the path is the permission* — one
`can_access_branch(foldername(name)[1])` instead of a join through two
tables on every read. Delivery second so one shipment's papers sit together.

**Two things to decide, both in §9.** A DOI or SO is usually a **PDF**, and
the bucket's MIME allowlist is images only; and 5 MB is right for a phone
photo but may be tight for a scanned multi-page document.

`check:rls`'s storage section gains the new kinds; the retry rule from 082
still holds — every upload attempt gets a fresh path, so a retry never
depends on cleaning up after the last one.

---

## 5. The board (C)

A week grid, one row per shop, one column per day, every shop grouped by
`shop_groups.sort_order` → Owned store, Corner, Shelf, Pop-up.

Served by one function, `delivery_board(p_from, p_to)`, returning one row per
shop per day with the shipment's id, stage, time and whether its documents
are complete. Bounded by shops × days and refusing a range over 62 days, the
same shape as `coverage_grid`.

"Waiting to schedule" is simply `status = 'requested'`, ordered by
`date_wanted`. Logistics places one on a day; or creates one directly on an
empty cell, which is the same insert with `requested_by = scheduled_by` and
both timestamps set at once.

Colour by stage, from the app's own token file — `--app-status-*` already
exists for the approval chain and this is the same kind of ladder.

Month view is the same function over a wider range, drawn as counts per day
rather than per shipment.

---

## 6. The phone (E)

"Coming to your shops", next 7 days, every shop the KA works at — which is
`my_branch_ids()`, the same list the roster and the key-in pickers use.

One function, `deliveries_coming(p_days int default 7)`: date, time, stage,
note, the DOI or SO, and the DO once uploaded. Documents as signed URLs
minted per request, never stored — 082's rule, because a 7-day signed URL
outlives nothing that matters here.

---

## 7. Check-in (F, G)

Two buttons: **Received in full** and **Received with a problem**.
A problem takes a note and a photo. Both take the signed DO photo.
**No product counting**, no quantities, no discrepancy rows.

`check_in_delivery(p_delivery, p_outcome, p_note, p_signed_do, p_photo)` —
SECURITY DEFINER, refusing: a delivery not `scheduled` or `in_transit`; a
shop the caller cannot access; a `problem` with no note or no photo; any
outcome with no signed DO.

**It writes no stock.** Today's `receive_delivery` upserts `stock_levels` and
writes `stock_movements`. Warehouse is closed, and your instruction is that
deliveries to consignment shops add no stock — so the new path does not touch
either table for any shop. `receive_delivery` is left in place, unreferenced,
the same way `/api/requests/[id]/po` was.

**Shelf shops (G).** `has_staff = false`, so nobody is there to press
anything. Logistics marks it received and uploads the signed DO or a photo;
`received_by` records which of them it was, so "the shop confirmed" and
"logistics confirmed" are never the same claim.

---

## 8. What happens to what is already there

| | |
|---|---|
| 8 `deliveries` | untouched. All `received`; the new CHECK still permits that value |
| 22 `delivery_lines` | kept, read-only. New shipments have none |
| 4 `stock_discrepancies` | kept. Nothing new writes them |
| 3 `delivery_photos` | kept. New documents go to `delivery_documents`; the old rows stay readable where they are |
| `delivered` status | **no row uses it.** Removed from the CHECK |
| `receive_delivery` | kept, unreferenced |
| `schedule_delivery` | replaced — its `p_lines jsonb` has no meaning now |

Nothing is deleted and nothing is in flight, which is the only reason this
can be a single migration rather than a staged one.

---

## 9. Questions before I build

1. **Are DOI and SO PDFs?** If so the bucket needs `application/pdf` in its
   allowlist and probably more than 5 MB. If they are photos of paper, it is
   fine as it stands. This changes the migration, so it is first.

2. **Keep `delivery_lines` and `stock_discrepancies`, or drop them?** I
   propose keeping both, read-only, for the history of eight deliveries.
   Dropping is cleaner and loses it.

4. **Should logistics still read every shop's SALES?** It does today, via
   `stock.reports` in the read policies of `sales_bills`, `sales_postings`
   and `branch_monthly_goals` (§3a). Nothing in this redesign touches it,
   and removing `stock.reports` from those policies — or from logistics —
   would be a real permission change with its own blast radius.

5. **Can a manager request for any shop, or only their own?** (B) says "Shop
   (every shop)". A manager is already in `sees_all_branches()`, so this is
   free — but it is worth saying out loud, because it means a manager can ask
   for a shipment to a shop they have never been to.

6. **What are the time slots?** `deliveries.slot` exists today. (C) says
   logistics places each on "a day and time". Is that a free time, or the
   existing slot vocabulary?

7. **Does a request need approval?** The stages have none — a manager asks,
   logistics schedules. If a shipment needs signing off before logistics sees
   it, that is a fifth stage and I would rather know now.

8. **What happens when a request is refused?** `cancelled` covers it, but a
   refusal that a manager cannot tell from an abandoned request is the 029
   shape. I propose `cancelled` plus a required reason, shown to the
   requester.
