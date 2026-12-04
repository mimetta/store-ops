# Management, rebuilt around KAs who work at two or three shops

**Nothing is built.** This is the shape, for your word before any of it
exists. Mockups: `docs/mockups/roster.png` (desktop and phone side by side);
the source that rendered them is `docs/mockups/roster.html`.

---

## 1. A correction, and what seeding the real shape showed

**An earlier version of this document said multi-shop KAs do not exist.**
That was wrong, and wrong in a specific way worth naming: I measured UAT —
`profile_branches` had zero rows — and wrote a sentence about the world.

On **production, seven KAs have worked two or three shops since 1 December**:
Ink at Song Wat, Talat Noi and Siam Discovery; the other six at Song Wat and
Talat Noi. UAT was simply not seeded to match.

That is the same mistake CLAUDE.md already records once — *"a brief written
from UAT's state described a leak production did not have"*. UAT is not a
small production; where it differs, it differs silently.

`npm run seed:multi-shop` now builds that shape on UAT: seven KAs, one
across three shops, a fortnight of published shifts that move between shops
across the week. Every screen below was then looked at in that state.

### What it showed, and it is the whole argument for this redesign

**43 of the 98 cells on Song Wat's weekly grid are an em-dash. All 43 are
days that person is working — at Talat Noi or Siam Discovery. None of them
is a day with no shift.**

A per-branch roster draws "working at another shop" and "not working"
identically. On this data every single dash means the opposite of what it
looks like, and a manager reading Song Wat's week cannot tell who is free.
That is the `029` family again: the information exists and the person who
needs it has no way to see it.

Two smaller things, both observed rather than reasoned about:

- **The shop picker defaults to the alphabetically first shop.** A manager
  with no home shop lands on *Central Chiang Mai* — a pop-up nobody works
  at — and is told "Nobody is assigned to this shop yet". The populated
  roster is two clicks away and gives no hint it exists.
- **Roster already has tabs** (Roster · Swaps · Leave) and a Coverage
  toggle. The redesign is less new construction than I had assumed; it is
  mostly changing what the grid is keyed on.

### A schema fact that answers one of the open questions

`work_schedules` carries **`UNIQUE (staff_id, date)`**. One person has at
most one shift per day, across every shop — the seed's attempt to roster Ink
at two shops on one day was refused by the constraint.

So "a clash — warn, or refuse?" was settled in the schema long before I
asked it. It is already refused, 045 depends on it, and a multi-shop KA
works one shop per day and moves between shops across the week. **The clash
row in the mockup is wrong and should be read as the shop-change marker
instead.**

## 2. What breaks today for somebody at two shops

Not speculation — read off the current code:

- **`/shifts` is per-branch.** It takes a `branch` search param and draws one
  shop's grid. A KA at Song Wat and Talat Noi has **two rosters**, reached by
  switching a picker, and no screen anywhere shows their week.
- **Their own shifts are split in half.** The thing a KA actually wants —
  "when am I working?" — is the one question the roster cannot answer in one
  view.
- **A dash means two opposite things.** On Song Wat's grid, "working at
  Talat Noi" and "not working at all" are both an em-dash. Measured on the
  seeded fortnight: 43 of 98 cells, every one of them a day the person IS
  working. (I previously wrote that a CLASH was the problem here. It is not
  — the schema forbids one. This is.)
- **Management is five unrelated pages.** Roster, Overtime, Commission,
  Training, Calendar. Each takes its own branch, and none of them says
  "across the shops this person works at".

---

## 3. The shape

### Roster becomes the spine, with four tabs

```
Roster
├── Plan        the grid — one row per person, one column per day
├── Leave       requests waiting, and the month's approved days
├── Swaps       what needs answering
└── Coverage    where nobody is rostered and the shop is open
```

Leave and Swaps are already their own routes (`/shifts/leave`,
`/shifts/swaps`). They become tabs rather than separate destinations: they
are three views of one question — **who is working, and who is not** — and
splitting them across the nav is why a manager checks three screens to plan
a week.

Coverage is new, and it is the one that earns its place: a shop with nobody
rostered on a day it is open is the failure this whole section exists to
prevent, and nothing currently reports it.

### The Plan grid shows every shop at once

The current picker ("which shop's roster?") becomes a **filter on one grid**,
defaulting to **All my shops**. The shop moves onto the shift itself — a
coloured chip reading "Talat Noi 12–20" — instead of being the thing you
switch between.

That is the whole redesign in one sentence: **the shop is an attribute of a
shift, not a mode of the screen.** Everything else follows. A dash becomes
a named shop. Coverage becomes a row of the same grid. A person's week is
one line instead of two half-lines on two screens.

`my_branch_ids()` already returns exactly the right set, and
`can_access_branch` already scopes it, so a supervisor still sees only their
own shop and a KA only theirs. **No capability change and no new policy.**

### On a phone, a KA gets "My shifts" first

Three tabs: **My shifts · My shop · Leave**.

My shifts is a list of days, not a grid — a grid of seven columns on a
390px screen is a pinch-and-scroll, and the question is sequential anyway.
Each row names the shop, because for a two-shop KA *where* is as important
as *when*, and a day at a different shop from yesterday is called out.

"Waiting on you" sits directly under this week, because a swap request that
needs answering is the only thing on this screen that is urgent.

Next week says **"Not published yet. You will be told when it is."** — not an
empty grid. An empty grid reads as "you are not working", which is the
`029` mistake in a new place.

---

## 4. The rest of Management

| | what changes |
|---|---|
| **People** | moves into Management from Settings. It is about people, not configuration, and a manager looking for somebody goes to Management first. |
| **Overtime** | gains the same "all my shops" default. Otherwise unchanged. |
| **Commission** | unchanged. It is already per-shop by nature — a pool belongs to a shop — and forcing an all-shops view on it would invent a total nobody pays. |
| **Training** | unchanged. |
| **Calendar & events** | unchanged, and stays where it is. It is company-wide, not management. |
| **Kindness Assistant** | not touched, and not in scope here. |

**Commission is the interesting "no".** Everything else benefits from an
all-shops view; commission does not, because the pool, the goal and the tier
are all properties of one shop. A combined figure would be arithmetic nobody
recognises — the thing GO-LIVE D24 exists to prevent.

---

## 5. What I am NOT proposing

- **No schema change.** `work_schedules` already carries `branch_id`,
  `profile_branches` already exists, `my_branch_ids()` already answers the
  question. If this design needed a migration I would be suspicious of it.
- **No capability change.** 115 settled who approves leave; 091 settled who
  manages a roster. This moves screens around, not permissions.
- **No change to publishing.** `publish_roster` and 046's guard against
  un-publishing stay exactly as they are. The guard is load-bearing and the
  redesign gives no reason to touch it.
- **Not a calendar app.** Drag-to-assign, templates per week, auto-rostering
  — all out. The grid stays a grid you click a cell in.

---

## 6. Settled, and still open

### Settled by the owner, 2026-12-04

- **The design is approved.**
- **Coverage shows "open with nobody rostered" only.** No required
  headcount, so no schema change and no per-shop-per-weekday number to
  decide. If that is wanted later it is a separate piece of work.
- **Commission stays per shop.** Agreed — the pool, goal and tier belong to
  one shop and a combined figure would be arithmetic nobody pays.

### Settled by the schema, before it was asked

- **A clash cannot happen.** `UNIQUE (staff_id, date)` on
  `work_schedules`. See section 1.

### Still open

1. **Does People belong in Management?** It is currently under Settings. I
   think it is a people question, not a configuration one — but it is a
   decision about how you think about the app, not a technical one.

2. **Should a KA see the whole shop's roster, or only their own shifts?**
   Today they see their shop's published roster — everyone's. The phone
   mockup leads with "My shifts" and keeps "My shop" as a second tab, which
   preserves that. Say if a KA should not see colleagues' shifts at all; it
   is a policy change, not a layout one.

3. **What does a dash mean after this is built?** Section 1 shows it
   currently means two incompatible things. The grid will say which shop,
   so the ambiguity goes — but on a SINGLE-shop filter the same cell
   returns. My intent: show "Talat Noi" greyed rather than a dash, so
   "elsewhere" and "nothing" never look alike again. Worth your word,
   because it puts other shops' information on a shop-filtered screen.
