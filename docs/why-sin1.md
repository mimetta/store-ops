# Why `vercel.json` pins the functions to `sin1`

`vercel.json` cannot carry comments, so the reasoning lives here.

## Measured, before changing anything

The database is Supabase in **Singapore (`ap-southeast-1`)**. The Vercel
functions were running in **Washington DC (`iad1`)** — the platform default,
because no region was ever pinned.

`x-vercel-id` says it outright. Two regions means the request entered at the
first and the function ran in the second:

    sin1::iad1::vjrn8-…      entered Singapore, ran in Washington
    sin1::v22dp-…            answered at Singapore

Measured against production, ten runs each, median:

| | median | min | max | region |
|---|---|---|---|---|
| `/api/v1/feedback` — a function and ONE database write | **1142 ms** | 611 | 1768 | sin1 → iad1 |
| `/login` — answered at the edge | **73 ms** | 64 | 113 | sin1 |

**A gap of about 1.07 seconds for a single round trip to the database.**

`/api/v1/feedback` with no key is the cleanest probe in the app: it is
`force-dynamic` so a function always runs, `/api/v1/` is exempt from the
session gate so there is no redirect to time by mistake, and the refusal
path does exactly one database write and reads nothing. A page would mix in
rendering, a session lookup and several queries, none of which separate
cleanly.

## Why that is the main cost

Every query goes Washington → Singapore → Washington. A page that runs four
queries **in sequence** pays that four times. `Promise.all` helps — several
pages already use it — but it cannot help the queries that genuinely depend
on each other, and it does nothing about the first one.

Moving the function to `sin1` puts it beside the database. The user still
reaches the edge at Singapore; what disappears is the Pacific in the middle.

## What this does NOT fix

- **A cold start** is still a cold start, just a closer one.
- **Sequential queries** are still sequential. If a page is slow after this,
  the next thing to look at is how many round trips it makes, not where it
  makes them from.
- **Anyone outside Asia** gets a slower app than before, because their
  request now travels to Singapore to be rendered. Every user of this system
  is in Bangkok, which is why that trade is the right way round here.

## How to check it is still in force

    curl -sI https://<host>/api/v1/feedback?from=2026-10-01&to=2026-10-31 \
      | grep -i x-vercel-id

One region in that header means the function ran where the request arrived.
`node scripts/uat/measure-region.mjs <host>` prints the whole comparison.
