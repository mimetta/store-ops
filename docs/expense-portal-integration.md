# Goals and revenue from the Expense portal

**Nothing is built.** This is the shape, for your word before any of it exists.

The contract is `mimetta/expense-portal › docs/external-api.md`, read at
`6a80a9c`. Everything below quotes it rather than assuming; where it does not
answer something, that is a question in §8 rather than a guess.

---

## 0. What already exists here, and changes the shape of this

Three things in store-ops already anticipate this integration. The design uses
them rather than inventing parallel ones:

- **`branches.sales_source` already permits `'expense_portal'`.** The CHECK is
  `sales_source in ('adapos','keyed','expense_portal')`, with a paired rule:
  `(sales_source = 'adapos') = (pos_branch_code is not null)`. So a shop can be
  switched to the portal today, and one with a POS code cannot be.
- **`branch_monthly_goals` already carries provenance**: `source` CHECK'd to
  `('expense_portal','manual')`, `source_ref`, `synced_at`, and a constraint
  that `source = 'expense_portal'` **must** have a `synced_at`. Unique on
  `(branch_id, period_month)`.

  Migration **049** wrote this moment down in advance. Its header: *"The
  expense portal integration does not exist and has never run, so every goal
  in the table claims an origin it cannot have… 'manual' is the honest
  default. The sync, when it exists, will set 'expense_portal' explicitly
  along with source_ref and synced_at, which is what those columns are for."*
  This design does exactly that and adds no column to that table.
- **`commission_inputs` already reads goals without caring where they came
  from**, and already has a revenue-precedence chain with a `revenue_source`
  label.

So item 1 (goals) needs **no schema change at all** — only a writer. Item 2
(revenue) needs one new arm in `commission_inputs` and one new label.

---

## 1. What the contract actually gives us

One endpoint, `GET`, versioned:

```
GET /api/external/v1/revenue?fiscal_year=2026&company=ONEST
x-api-key: <secret>
```

Our key is already specified. From the contract's own table:

| label | env var | may read |
|---|---|---|
| `store-ops` | `STORE_OPS_API_KEY` | **Physical store only** — Owned store, Specialty partners, Event |

That is exactly our scope: every shop is a Physical store channel, and we are
structurally unable to see Online. Worth knowing *why* that matters —
`"totals sums the channels actually returned, never the company"`, and our
responses will carry `"complete": false`. **We must never present a `totals`
figure from this feed as a company total.**

Per channel we get: `company`, `category`, `sub_category`, `channel`, `active`,
`status`, twelve `months[{ month, goal, actual, actual_source }]`, `goal_total`,
`actual_total`, `last_actual_month`, plus a `freshness` block.

**There is no id.** A channel is identified by its name within
`company + category + sub_category`. That is the whole of §2.

---

## 2. Matching shops between the two systems

### Not by name. The evidence is already written down.

The portal's own `mimetta/expense-portal › docs/branch-name-reconciliation.md`
measured this:

- **Loft Eyes is one store under three spellings** — `Loft Eyes`, `Lofteyes`,
  and the channel `Loft eyes` — and there is *separately* a channel
  `Loft eyes-Thong Lor`, which the doc warns is a different place: *"No spend
  value matches it yet, so none of the above should be folded into it."*
  Our `branches` table holds **both** `Lofteyes` and `Loft eyes - Thong Lor`.
  Ours has spaces around the hyphen; the channel does not.
- **`Gaysorn` and `Gaysorn Amarin` are both in use**, and the doc explicitly
  declines to merge them: *"confirm these are the same retail location and not
  two Gaysorn sites before merging."*
- **Our `Comma And - DCP` is the portal's `DCP`.** Not a near-match; a
  different string.
- The revenue sheet itself has spelled one channel three ways during a single
  piece of work — `UN&F`, `Unusual & Friends`, `Unusual & Friend`.

A fuzzy or normalising match would have silently folded `Loft eyes-Thong Lor`
into `Lofteyes` and merged two Gaysorn properties into one. Both of those feed
**pay**. So:

### The proposal: one explicit column, filled in by a person

`branches.portal_channel text` — the exact channel name as the portal returns
it, plus `branches.portal_company text` (`ONEST` or `SV`). Null means "this
shop is not in the portal", which is a real and permanent state for some shops.

**This runs into a standing instruction of yours** — *"Do NOT build external_id
or a mapping table."* That was said about AccCloud products, and I am not going
to quietly decide it does or does not reach this case. My reading: a column on
`branches` naming the counterpart is not the mapping table that instruction was
about, and the alternative (match on name) is disproved above. **But it is your
call, and it is question 1 in §8.**

The match is validated, not trusted: the pull refuses to write if a configured
`portal_channel` is absent from the response, because a channel that was
renamed in the portal must not silently become "no figures".

### A shop in one system and not the other

Four cases, each with a different answer, and none of them silent:

| case | what happens |
|---|---|
| **shop here, no `portal_channel` set** | Not pulled. Keeps keying as it does today. Listed on the pull's report as "not linked" so the omission is visible, not assumed. |
| **shop here, `portal_channel` set, channel missing from the response** | **The pull fails for that shop and writes nothing** — neither goal nor revenue. Reported by name. This is the renamed-channel case, and the wrong answer would be to treat it as zero. |
| **channel in the portal, no shop here** | Reported as "in the portal, not a shop here" and otherwise ignored. The portal has channels we have no branch for (the reconciliation doc names Dusit Central Park as a real store with no channel — the mirror case exists too). Not an error; it is a list for a person to read. |
| **channel is `active: false`** | Never returned by the API at all — *"Active channels only."* So it presents as the missing-channel case above, which is the correct, loud behaviour. |

Note `status: "closed"` is **not** the same as inactive: *"A channel with
`status: "closed"` is still returned: DCP closed mid-year but traded, keeps its
figures, and belongs in the year's totals."* A closed channel keeps producing
figures for months it traded, and we keep pulling them.

---

## 3. How often, and can a pulled month change afterwards

### Yes, a pulled month can change. This is the hinge of the whole design.

Three separate mechanisms in the contract make a month mutable after we read it:

1. *"The sync imports the current month as it stands, so on the 5th of October
   a channel may report `last_actual_month: 10` on five days of trade."*
2. A goal *"takes effect the moment it is saved. There is no approval step, no
   pending state, and nothing to wait for."*
3. `actual_source` is `"sheet"` **or `"manual"`** — a CEO or admin can type an
   actual over an imported one at any time.

So a pulled figure is **a reading at a moment**, never a final answer. Two
consequences:

- **Every pull overwrites.** `branch_monthly_goals` is unique on
  `(branch_id, period_month)`, so a goal upserts; revenue does the same. We
  never accumulate, and we never keep a stale figure because a newer one looks
  worse.
- **`synced_at` is not decoration.** It is already required by constraint for
  portal-sourced goals, and it is what lets a screen say *when* the figure was
  read.

### Frequency

**Daily, and on demand.** The portal's own sync runs daily
(`last_successful_sync_at` in the sample is `02:00:25Z`), and `stale` means
*"the last success is over 48 hours old"* — so anything more frequent than
daily reads the same figures, and anything less frequent than every two days
risks serving figures the portal itself would call stale.

The rate limit is **60 requests per minute per key**, which this does not come
near: one request per fiscal year per company per pull.

Following the AccCloud precedent (`POST /api/acccloud/sync` — a signed-in,
capability-gated route, `dryRun` **default true**), the pull is a route plus a
button on Import, not a cron. There is no cron in `vercel.json` today, and I
would rather not introduce the first one for something a person should be able
to watch run. **If you want it unattended, that is question 5.**

### And the thing commission needs that does not exist yet

If last month's revenue can move after payslips are agreed, **commission can
move after it is paid.** Nothing in store-ops freezes a month. GO-LIVE D24 is
*"one month, real people, real goals, real attendance, agreed line by line
against a payslip someone recognises"* — that is the moment a month must stop
moving, and there is no mechanism for it.

I am not designing that here because it is a bigger decision than this feature,
but **this integration is what makes it urgent**, and it is question 6.

---

## 4. Where the key lives, and what you need to add

**Environment variables only. Never `NEXT_PUBLIC_`.** A `NEXT_PUBLIC_` prefix
compiles the value into the browser bundle, which would publish the key to
everyone who opens the app — and this key reads every Physical store goal and
actual for the company.

Two new variables, on **both** Vercel projects (store-ops and store-ops-uat):

| variable | value | why |
|---|---|---|
| `EXPENSE_PORTAL_BASE_URL` | the portal's origin, e.g. `https://<portal>.vercel.app` | So UAT can point at a staging portal and the host is not compiled in. No trailing path — the route appends `/api/external/v1/revenue`. |
| `EXPENSE_PORTAL_API_KEY` | the `store-ops` secret, generated by the portal | Sent as `x-api-key`. Server-side only. |

Matching the existing convention (`ACCCLOUD_API_KEY`, `ACCCLOUD_SECRET_KEY`) —
service name, then what it is.

**You generate the value, in the portal, and never send it to me.** It goes
straight into Vercel. I will not print it, log it, or echo it in an error
message; the pull reports *"the portal refused our key"*, never the key.

**No `_PREVIOUS` variable here.** Rotation overlap is the *portal's* mechanism
(`STORE_OPS_API_KEY_PREVIOUS` on its side accepts both during the window). We
hold one value and change it whenever, inside that window. The contract's step
6 — confirming we have moved, from the call log — works because our calls are
logged under the `store-ops` label.

**If the variable is unset, the pull does not run and says so.** It must never
fall back to "no figures" — see §5.

---

## 5. When the portal is unreachable or answers oddly — never a silent zero

The rule, applied to every failure mode: **a figure we could not read is absent,
and absent is not zero.** `commission_inputs` already distinguishes these — a
shop with no goal gets `pool = NULL`, not `฿0`.

| what comes back | what we do |
|---|---|
| connection refused, DNS failure, timeout | Nothing is written. Previous figures stand, with their old `synced_at`. Reported as a failed pull. |
| HTTP 401 missing / invalid key | Nothing written. *"The portal refused our key"* — never the key itself. |
| HTTP 503 — the portal has no key configured | Nothing written. The contract: it *"fails closed, so deploying without it cannot publish data"*. We fail closed with it. |
| HTTP 429 over the rate limit | Nothing written; `retry_after_seconds` is reported. One pull per day cannot reach this, so hitting it means something is calling in a loop — worth seeing. |
| HTTP 405, or any other non-200 | Nothing written, status reported. |
| `version` ≠ `"v1"` | **Refuse the whole response.** The contract asks for exactly this: *"a consumer that rejects anything other than its expected `version` is doing the right thing"*. A `/v2/` will serve alongside `/v1/`, so there is no rush and no reason to guess. |
| response parses but a configured channel is missing | That shop writes nothing, and is named. §2. |
| `freshness.stale` is true, or `last_attempt_status` ≠ `success` | **Write the figures, and mark them stale.** The contract: *"If `stale` is true, or `last_attempt_status` is not `success`, say so in your UI. The portal shows a banner for exactly this; a downstream dashboard cannot see that banner."* |
| `channels_not_in_sheet > 0` | Reported. Those channels' *"figures were left unchanged and may be older than the stamp above"* — so the freshness stamp overstates them. |

### The one that is not a transport failure, and is the most dangerous

**`actual: 0` is ambiguous, and the contract says so plainly:**

> *"But a `0` is not proof of a zero month. The source spreadsheet writes
> `0.00` into every cell it has no figure for — there are no blank cells in it
> — so a partner that posts its numbers late is indistinguishable, in the data,
> from one that sold nothing."*

The portal investigated this on 2026-10-05 and **deliberately did not fix it**,
because any rule that guessed would erase genuine zeros — and genuine zeros
exist (*"Unusual & Friend read 0 in July and August and 6,120 in September"*).

Measured on UAT, here is what that `0` would do to pay if we took it at face
value:

```
achievement   0% → tier 0.5 → pool ฿0.00     (a figure, not a blank)
```

A partner who posts late produces **a pool of ฿0.00 that looks computed**. That
is precisely the class of defect this project has shipped four times —
`unit DEFAULT 'piece'`, `reorder_threshold DEFAULT 20`, `coalesce(hourly_cost, 0)`,
`pay_cash DEFAULT 0` — *an invented answer is worse than a missing one, because
it looks answered.*

**So: `actual: 0` is stored as a figure but flagged `zero_is_ambiguous`, and
commission treats an ambiguous zero as NO REVENUE READING — `pool = NULL`, not
`฿0.00`.** The screen says *"the portal reported ฿0 for this month, which may
mean nothing was posted yet"* and the pool is blank until a person confirms it.

`actual: null` is simpler and the contract is explicit: *"`actual: null` means
'not yet known' and is never `0`. Do not coalesce it to zero downstream."* We
do not. It is absent.

**This is question 4** — the alternative is that someone at the portal end adds
a blank cell or a posted-through marker, which the contract names as the real
fix. I would rather ask for that than build a guess here.

---

## 6. A pulled figure never looks like a keyed one

Both already have the vocabulary; it needs extending and showing.

**In the data.** `branch_monthly_goals.source` is already
`'expense_portal' | 'manual'` with a required `synced_at`.
`commission_inputs.revenue_source` is already
`'imported' | 'keyed' | 'estimated from list prices' | 'none'` — it gains
`'expense portal'`.

**On screen.** Three states, not two, the same shape as every other gate here:

| | |
|---|---|
| **keyed** | plain. Somebody here typed it; it is ours. |
| **from the portal** | a quiet chip — *"from the Expense portal, read 8 Dec 02:14"* — with the `synced_at` in Bangkok time. Not editable here; the portal owns it. |
| **expected from the portal and not read** | *"not read yet"*, never a blank that reads as zero. |

Plus the two warnings the contract asks us to carry, because *"a downstream
dashboard cannot see that banner"*: **stale** (last success over 48h old) and
**last attempt failed** (figures are being held). Both ride on the figure, not
in a corner of the page, because the figure is what someone acts on.

A portal-fed shop's **Key in the day must stop asking for takings** — the
standing rule is *a person keys what they personally observed; everything
derivable from a record the system already holds is READ*, and
`save_keyed_sales_day` should refuse the field with a reason rather than
silently ignore it, exactly as it already does for a POS branch. Two answers
for one fact is the thing that rule exists to prevent.

**One real consequence to accept:** the portal's figures are **monthly**. A
portal-fed shop has no daily revenue at all — so its daily screens show the
month figure with the month named, not a day's takings, and the Traffic / Bill
by country / Cash screens are unaffected because those are observations, not
revenue.

---

## 7. Commission: every branch-month pool, before and after

### Before — measured on UAT just now, not estimated

```
month    shop        src       revenue        VIP      net          goal        achv     tier  POOL
2026-09  Song Wat    imported  1,261,081.50  2,320.00  1,258,761.50  450,000.00  279.72%  1.5   ฿18,881.42
2026-09  Talat Noi   imported    133,233.75         0    133,233.75  900,000.00   14.80%  0.5   ฿666.17
2026-10  Talat Noi   imported    134,919.00         0    134,919.00   — none —         —    —   NO POOL
```

**Two pools exist on UAT.** Both are POS-fed own stores with a `manual` goal.
**No consignment or pop-up shop has a goal, so not one of them produces a pool
at all today** — eleven shops, zero pools.

### After — what changes, and what I cannot tell you

Three distinct effects, and only the first is unambiguous:

**(a) Shops that gain a goal gain a pool.** Any Corner / Shelf / Pop-up shop
given a portal goal moves from `NO POOL` to a real one the moment it also has
revenue. On UAT that is up to **eleven shops × every month with revenue** —
from zero pools to as many as there are shops with figures. This is the
intended effect of the feature and the largest single change.

**(b) Shops whose revenue source changes.** A shop switched to
`sales_source = 'expense_portal'` stops using its keyed daily figures and uses
the portal's month figure. Where both exist they will not agree — different
sources, different timing — and the portal wins by decision, not by evidence.
Worth stating plainly because it is the same shape as the AdaPOS-is-the-master
decision of 2026-12-02.

**(c) If goals are pulled for shops that already have a manual goal, existing
pools move.** This is the one I need your answer on (question 2): item 1 says
*"monthly goal per shop"* — if that includes Song Wat and Talat Noi, their
`manual` goals are replaced by portal goals and **both existing pools change.**

The sensitivity is not small. Song Wat, September, holding net revenue fixed at
the real ฿1,258,761.50:

| goal | achievement | tier | pool |
|---|---|---|---|
| ฿450,000 *(today, manual)* | 279.72% | 1.5 | **฿18,881.42** |
| ฿1,500,000 *(illustrative)* | 83.92% | 1.0 | **฿12,587.62** |

A third of the pool, on a goal figure nobody here chose. **These are
illustrations of the arithmetic, not predictions** — I have no key and have not
called the portal, so I do not know what goal it holds for any shop.

### Which pools would change on production

**I cannot answer this from here, and will not guess.** It needs production's
current goals and revenue sources, which I do not have access to, and the
portal's figures, which need the key.

What I can say is the rule, and it is exact: **a production branch-month's pool
changes if and only if** its goal changes, its revenue source changes, or it
gains a goal it did not have. So the answer is computable the moment either of
us can read both sides.

`supabase/prod/which-pools-would-change.sql` is written, read-only, and
validated against production's schema — it lists every production branch-month
with its current goal, source, revenue source and pool, and flags the ones
whose pool is exposed to this change. Run it and send me the result, exactly as
we did with Central Chiang Mai, and I will tell you the figures rather than the
rule.

---

## 8. What the contract does not cover — questions for whoever owns the portal

The first three are the ones that block building.

1. **Is a column on `branches` naming the channel acceptable?** Your standing
   instruction is *"Do NOT build external_id or a mapping table."* Name
   matching is disproved in §2 — `Comma And - DCP` ↔ `DCP`,
   `Loft eyes - Thong Lor` ↔ `Loft eyes-Thong Lor`, and two Gaysorns that may
   be two places. If the instruction holds here, I need a different way to be
   told which channel is which shop.

2. **Does "monthly goal per shop" include Song Wat and Talat Noi?** They have
   manual goals today and are the only two pools that exist. Pulling goals for
   them changes real pay; pulling only for the Corner/Shelf/Pop-up shops does
   not.

3. **Which shops exactly are "Corner, Shelf and Pop-up"?** I will not derive it
   from `store_type` or from the name — a branch's type is a business fact. Our
   thirteen active shops, as they stand: `Song Wat` and `Talat Noi` are
   `own_store`; `Central Chiang Mai` is `popup`; the other ten are
   `consignment`. Which of those become `sales_source = 'expense_portal'`?

**For the portal's owner:**

4. **Can a cell distinguish "zero" from "not posted yet"?** The contract names
   this as the real fix — *"a blank cell, or a posted-through marker"*. Until
   then an ambiguous `0` cannot safely set pay, and §5 treats it as no reading.

5. **Is there a stable channel id?** The response carries no id, so a channel
   rename silently becomes "no figures" for a shop. An id — or a commitment
   that channel names are stable — removes a whole failure mode.

6. **Is the fiscal year the calendar year?** `fiscal_year` is required and
   `months` are `1..12`. If FY2026 is not Jan–Dec 2026, every month we store is
   offset, and commission is monthly.

7. **Are all our retail shops `ONEST`?** `company` is optional and omitting it
   returns both companies — so if a channel name exists under both, we would
   get two rows for one name. Passing it explicitly avoids that, and I need to
   know which to pass.

8. **Does the portal intend to publish a per-shop figure finer than monthly?**
   Not needed for commission, which is monthly. Asked because §6 accepts that
   portal-fed shops have no daily revenue, and that is worth confirming rather
   than discovering.

**For you, about us:**

9. **When does a commission month stop moving?** §3. The portal can change a
   month after we have paid on it, and nothing here freezes one.

---

## 9. What I am not proposing

- **No cost figures, ever, through this route.** The contract is emphatic and
  the reasoning is the portal's own: a cost endpoint would publish the
  breakdown at `cat_l2` grain, *salary lines included*, and the key carries no
  scoping. There is nothing to add here; I am recording that I read it.
- **No writing to the portal.** The feed is read-only and HTTP 405s anything but
  `GET`.
- **No new permission.** Pulling is `settings`-gated like the AccCloud sync;
  reading a goal is already whatever `commission` reading is.
- **No change to how pay is computed.** Tiers, attendance and the split are
  untouched. This changes two *inputs*, which is quite enough for one piece of
  work.
