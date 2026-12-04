# Management, rebuilt around KAs who work at two or three shops

**Nothing is built.** This is the shape, for your word before any of it
exists. Mockups: `docs/mockups/roster.png` (desktop and phone side by side);
the source that rendered them is `docs/mockups/roster.html`.

---

## 1. The fact this is built on has never once rendered

Before anything else, measured on UAT rather than assumed:

| | |
|---|---|
| `profile_branches` rows | **0** |
| people assigned to more than one shop | **0** |
| `work_schedules` rows | 192, all published, across 6 people |

**The multi-shop KA does not exist in the data yet.** `102` built the
plumbing — `my_branch_ids()` returns home-plus-assigned, `can_access_branch`
consults `profile_branches` — and `exercise-multi-shop.mjs` proves it with
fixtures it creates and deletes. But no real person has ever had a second
shop, which means **every screen below has only ever been seen in its
single-shop state.**

That is worth saying plainly because it changes what this redesign is. It is
not fixing something people are complaining about; it is building for a
shape the business has told us is coming and the software has never drawn.
The risk is the usual one for that situation: it will be subtly wrong in
ways only a real two-shop week reveals.

**So the first thing I would want, before building any of this, is one real
person assigned to two shops on UAT with a real fortnight of shifts.**
Fixtures a probe creates and deletes have never caught a layout problem.

---

## 2. What breaks today for somebody at two shops

Not speculation — read off the current code:

- **`/shifts` is per-branch.** It takes a `branch` search param and draws one
  shop's grid. A KA at Song Wat and Talat Noi has **two rosters**, reached by
  switching a picker, and no screen anywhere shows their week.
- **Their own shifts are split in half.** The thing a KA actually wants —
  "when am I working?" — is the one question the roster cannot answer in one
  view.
- **A clash is invisible.** Rostered 10–19 at Song Wat and 12–20 at Talat Noi
  on the same Wednesday is two valid-looking rows on two separate screens.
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
shift, not a mode of the screen.** Everything else follows. A clash becomes
two chips on one row on one day. Coverage becomes a row of the same grid. A
person's week is one line.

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

## 6. What I want your word on

1. **A real two-shop person on UAT before I build.** One person, two shops,
   a fortnight of real shifts. Without it this gets tested against fixtures
   that have never caught a layout problem.

2. **Does People belong in Management?** It is currently under Settings. I
   think it is a people question, not a configuration one — but it is a
   decision about how you think about the app, not a technical one.

3. **What does Coverage compare against?** "Nobody is rostered and the shop
   is open" is computable today from `shop_open_periods`. "Nobody is
   rostered and we need **two** people on a Saturday" is not — there is no
   required-headcount anywhere in this database. The mockup shows the first.
   If you want the second, that IS a schema change and a number somebody has
   to decide per shop per weekday.

4. **A clash — warn, or refuse?** Rostered at two shops on one day is
   usually a mistake and occasionally deliberate (a morning at one, an
   evening at another). The mockup warns. Refusing would need a rule about
   what counts as a clash, which is a time-overlap question and currently
   nothing stores shift times reliably enough to answer it.

5. **Should a KA see the whole shop's roster, or only their own shifts?**
   Today they see their shop's published roster — everyone's. The phone
   mockup leads with "My shifts" and keeps "My shop" as a second tab, which
   preserves that. Say if a KA should not see colleagues' shifts at all; it
   is a policy change, not a layout one.
