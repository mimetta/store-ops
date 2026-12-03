# Notifications — design, for approval

**Nothing is built.** This is the shape, for your word before any of it
exists.

---

## 1. Two mechanisms, because there are two kinds of thing

You chose **worked out live** for the to-dos, and that is right for them.
It is not right for all of it, and the difference is worth naming.

| | **Live** — no rows | **Stored** — a row per event |
|---|---|---|
| what it is | a question about *now*: is today's file in? | something that *happened at a moment*: your leave was approved |
| how it clears | the task is done, so the query stops returning it | you read it |
| can it go stale | no — there is nothing to go stale | yes, if nothing clears it |
| is there a record | **no** — nothing says anybody was told | yes, with a time |

A stored to-do is the defect this project keeps finding: the task gets
done, the row still says outstanding, and the list disagrees with the
screens. A live to-do cannot drift, because it *is* the screens' own
question asked again.

But "your swap was refused" is not a question about now. If it were live it
would vanish the moment the status changed — which is exactly when the
person needs to see it — or it would show for ever. It is an event and
needs a row.

So: **to-dos live, answers and alerts stored.**

---

## 2. To do today — live, no rows

One query per person, from their shops (`my_branch_ids()`), for the
business day. Each row is a link to the page that clears it.

| item | true when | from | who |
|---|---|---|---|
| Today's AdaPOS file not uploaded | shop's `sales_source = 'adapos'` and no `sales_bills` row for today | `sales_bills` | holds `sales.import` |
| Bill by country not keyed | no `bill_nationalities` row for today | `bill_nationalities` | holds `traffic` |
| Cash not counted | no `pos_money_records` row for `record_date = today` | `pos_money_records` | holds `pos.money` |
| Traffic not keyed | no `shop_traffic` row for today | `shop_traffic` | holds `traffic` |
| The day not keyed | shop's `sales_source = 'keyed'` and no `daily_sales_value` row for today | `daily_sales_value` | holds `sales.manual` |
| A delivery to check in | `deliveries.status` in transit/arriving, for their shop | `deliveries` | holds `receiving` |

**`daily_entry_status` cannot be used for this, and that is a real
finding.** It cross-joins the dates that already exist in
`bill_nationalities`, `sales_postings` or `sales_bills` — so a day on which
*nothing has been keyed anywhere* is not in its date set at all, and the
view returns no row rather than a row of zeros. It answers "how did that
day go", not "is today missing". The to-do query asks the base tables
directly.

**Three states, not two.** A shop that takes its sales from AdaPOS has no
"day not keyed" to-do, and a keyed shop has no "file not uploaded" — not
because the task is done, but because it does not apply. The query is
scoped by `sales_source`, so absence never reads as completion.

**Not before the day is over.** A KA at 10am has not failed to key the day.
Proposal: the keying to-dos appear from a time you set (say 18:00 Bangkok),
and the delivery one appears as soon as the delivery is due. One number,
stored in `company_settings` — which is **empty today**, so this would be
the first row anybody has put in it, and the screen to edit it does not
exist either. Until both do, the time would be a constant in one file with
a comment saying so.

---

## 3. Events — stored, one row each

```
notifications
  id            uuid
  person_id     uuid        -- who it is FOR
  kind          text        -- leave_decided, swap_decided, roster_published,
                            -- shortage_raised, drawer_differs, person_waiting,
                            -- unknown_products, stock_alert
  subject_id    uuid        -- the leave request, delivery, person…
  branch_id     uuid        -- null when it is not about one shop
  title         text        -- written when the row is made, not at read time
  href          text        -- where it goes
  created_at    timestamptz
  read_at       timestamptz -- null = unread
  dismissed_at  timestamptz -- null = still in the list
```

| event | written when | who gets a row |
|---|---|---|
| Leave approved or refused | `decide_day_off` runs | the person who asked |
| Swap approved or refused | `decide_shift_swap_day` runs | the requester |
| Leave or swap waiting | the request is made | everyone holding `leave.approve` at that shop |
| Roster published or changed for me | `publish_roster` runs | each person with a shift in it |
| Shortage raised | `receive_delivery` raises one | holders of `delivery.schedule` and `people.manage` at that shop |
| Drawer differs from the POS | a `pos_money_records` row is saved and its cash differs from `branch_payment_mix` | holders of `people.manage` at that shop |
| A new person waiting for a role and shop | a `profiles` row appears with no role | holders of `people.manage` |
| Unknown products from an import | an import finishes with unmatched codes | holders of `settings` |

Written by **triggers on the tables themselves**, not by the server
actions. An action is one route to a table; a trigger is every route. This
project has three separate bugs from a rule living in the caller.

`title` is written at insert time, deliberately. A title assembled at read
time from the current row would silently change when the row does — "Leave
approved" turning into "Leave refused" because somebody re-decided it.

---

## 4. Who sees what

Every row is **for one person**. The list is `where person_id = me`, and
RLS says exactly that — no capability check at read time, because the row
was addressed when it was written.

That matters for the two sensitive ones: a drawer discrepancy and a new
person waiting both go only to people holding `people.manage` **at that
shop**, worked out once, at write time, from `can_access_branch`. A KA
never has a row to read.

The live to-dos are scoped by capability *and* by `my_branch_ids()`, so a
KA at Song Wat and Talat Noi sees both shops' tasks and nobody else's.

---

## 5. Read, unread, and clearing

- **The badge** is `unread events + outstanding to-dos`. One number.
- **Opening the list** does not mark anything read. Tapping an item does —
  you have seen the thing it is about.
- **A to-do is never "read".** It is outstanding or it is gone. Marking
  "today's file is not in" as read would hide a job that still needs doing,
  which is the worst thing this screen could do.
- **An event clears when read.** It stays in the list, greyed, until
  dismissed or until it ages out (proposal: 30 days).
- **A request answered twice** replaces its row rather than adding one —
  `(person_id, kind, subject_id)` unique — so re-deciding a leave request
  does not leave two contradicting notifications.

### What the live choice costs, said plainly

There is **no record that anybody was told** a task was outstanding. If
somebody says "nobody told me the file was missing", nothing can confirm or
deny it. Stored to-dos would give you that and would cost the drift. You
have chosen; I am noting the price, not re-opening it.

---

## 6. Stock alerts — designed, switched off

Below minimum and above maximum, as agreed: **designed now, enabled when
Warehouse opens.** Below-minimum has a source today
(`stock_below_reorder_point`); **above-maximum has none — there is no
maximum column anywhere**, and inventing one is a decision about stock
policy, not a notification. Both stay dark until there is a real maximum
and a real count behind them.

---

## 7. LINE and phone, later — what it would actually take

In-app only now, as asked. For later, honestly:

**LINE.** A LINE Official Account plus the Messaging API. Each person has
to link their LINE account to their Store Ops profile once — a one-time
flow, and a column holding their LINE user id. Messages are push API calls
with a per-month quota on the free tier. The real work is not the sending;
it is that a LINE message cannot be unsent and cannot be scoped by RLS, so
**whatever goes in the message body is outside every permission rule this
system has.** Titles only, with a link back — never a figure, never a name.

**Phone (web push).** No third party and no per-message cost: a service
worker, a `VAPID` key pair, and a stored subscription per device. It works
on Android immediately; on iOS only once the user has added the site to
their home screen, which most will not do. That caveat is the whole
decision — half the KAs would silently never receive one.

**My recommendation if you want this:** LINE, for titles only, because the
phones are already there and the iOS limitation makes web push unreliable
for exactly the people who need it.

---

## 8. What I have not decided, and want your word on

1. **The cut-off time** for the keying to-dos — 18:00 Bangkok is a guess.
2. **Who gets the drawer-differs alert** — `people.manage` is my reading of
   "manager"; say if it should be wider.
3. **How long an event stays** before ageing out — 30 days is a guess.
4. **Whether a supervisor sees the waiting-requests items.** Checked, not
   assumed: `leave.approve` is held by `admin`, `manager` and `people`, and
   all three are in `sees_all_branches()`. A supervisor holds it nowhere,
   so as things stand they would receive nothing at all. If a supervisor
   should be approving leave at their own shop, that is a capability change
   and a different decision from this one.
