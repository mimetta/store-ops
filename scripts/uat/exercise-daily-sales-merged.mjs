#!/usr/bin/env node
/**
 * Daily sales, with Daily bill folded into it (step 3b).
 *
 * A merge is the easiest kind of change to get subtly wrong: the page still
 * renders, the totals still look like money, and one of them is now the
 * wrong sum. So the assertions compare the page against the DATABASE rather
 * than against itself —
 *
 *   · the day totals are sales_daily_totals, unchanged
 *   · every bill in the range is reachable, inside its own day
 *   · a day's bills add up to that day's net
 *   · the VIP filter picks the FIGURE, not the rows (a day with no VIP bill
 *     is still a day under "excluding VIP")
 *
 * and the old address redirects rather than 404ing.
 */
import { readFileSync } from "node:fs"
import pg from "pg"
import { createClient } from "@supabase/supabase-js"

const BASE = process.env.BASE ?? "http://localhost:3999"
const env = Object.fromEntries(
  readFileSync(".env.uat.local", "utf8").split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()] }))
if (!/jgijsurgbciuopicqceo/.test(env.NEXT_PUBLIC_SUPABASE_URL ?? "")) {
  console.error("Refusing to run: this is not store-ops-uat."); process.exit(1)
}
const ref = env.NEXT_PUBLIC_SUPABASE_URL.match(/https:\/\/([a-z]+)\./)[1]
const pw = readFileSync(process.env.HOME + "/.store-ops-uat-db-password", "utf8").trim()
const db = new pg.Client({ connectionString:
  `postgresql://postgres.jgijsurgbciuopicqceo:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres` })
await db.connect()

let fail = 0
const ck = (ok, what, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"} | ${what.padEnd(56)} | ${detail}`)
  if (!ok) fail++
}

const signIn = async (email, password) => {
  const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  const { error } = await sb.auth.signInWithPassword({ email, password })
  if (error) { console.error(`${email}: ${error.message}`); process.exit(1) }
  const { data: s } = await sb.auth.getSession()
  return { sb, cookie: `sb-${ref}-auth-token=base64-${Buffer.from(JSON.stringify(s.session)).toString("base64")}` }
}

// A month with real imported bills, at a shop that has a POS.
const { rows: [m] } = await db.query(`
  select b.branch_id, br.name,
         to_char(min(b.bill_date), 'YYYY-MM-DD') as from_d,
         to_char(max(b.bill_date), 'YYYY-MM-DD') as to_d,
         count(*)::int as bills
    from sales_bills b join branches br on br.id = b.branch_id
   where br.pos_branch_code is not null
   group by b.branch_id, br.name
   order by count(*) desc limit 1`)
if (!m) { console.error("No imported bills on UAT — nothing to check."); process.exit(1) }

const RANGE = `branch=${m.branch_id}&from=${m.from_d}&to=${m.to_d}`
const mgr = await signIn("manager@storeops-uat.invalid", "Coral-Lotus-4062")

console.log(`\n── ${m.name}, ${m.from_d} to ${m.to_d}, ${m.bills} bills ──`)

const page = async (q) => (await fetch(`${BASE}/records/sales?${q}`,
  { headers: { cookie: mgr.cookie } })).text()

const html = await page(RANGE)

// ── the control. Everything below asserts on this page's content, and an
//    error page also "does not contain a wrong figure".
ck(html.includes("Daily sales"), "the page renders", m.name)
ck(html.includes("Open a day to see its bills"),
   "…and it is the MERGED page, not the old one", "step 3b")
// The control for every day-row assertion below: the marker must actually
// occur, or "the row is absent" is true of a page that renders no rows.
ck((html.match(/Show the bills for /g) ?? []).length > 0,
   "…and day rows carry their own marker",
   `${(html.match(/Show the bills for /g) ?? []).length} rows`)

console.log("\n── the day totals are still the database's ──")
{
  const { rows } = await db.query(`
    select to_char(bill_date, 'YYYY-MM-DD') d, bills, net::numeric net
      from sales_daily_totals
     where branch_id = $1 and bill_date between $2::date and $3::date
     order by bill_date`, [m.branch_id, m.from_d, m.to_d])
  ck(rows.length > 0, "there are days to check", `${rows.length} days`)

  // Every day must be ON the page. Counting dates rather than eyeballing
  // one: a merge that dropped the last day would still look right.
  const missing = rows.filter((r) => !html.includes(`Show the bills for ${r.d}`))
  ck(missing.length === 0, "every day in the range is on the page",
     missing.length ? `missing ${missing.slice(0, 3).map((r) => r.d).join(", ")}` : `${rows.length} days`)

  const total = rows.reduce((a, r) => a + Number(r.net), 0)
  const shown = total.toLocaleString("en-GB",
    { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  ck(html.includes(shown), "…and the headline total is their sum", `฿${shown}`)
}

console.log("\n── every bill is reachable, inside its own day ──")
{
  const { rows } = await db.query(`
    select bill_number, to_char(bill_date, 'YYYY-MM-DD') d
      from sales_bills
     where branch_id = $1 and bill_date between $2::date and $3::date
     order by bill_date limit 2000`, [m.branch_id, m.from_d, m.to_d])
  // The bills are rendered into the page (the day rows open client-side),
  // so every bill number must be present in the markup.
  const absent = rows.filter((r) => !html.includes(r.bill_number))
  ck(absent.length === 0, "every bill number in the range is on the page",
     absent.length ? `${absent.length} missing, e.g. ${absent[0].bill_number}` : `${rows.length} bills`)

  // The control for THAT: a bill number from outside the range must not be.
  const { rows: [outside] } = await db.query(`
    select bill_number from sales_bills
     where branch_id = $1 and bill_date > $2::date order by bill_date limit 1`,
    [m.branch_id, m.to_d])
  if (outside) {
    ck(!html.includes(outside.bill_number),
       "…and a bill outside the range is not", outside.bill_number)
  } else {
    ck(true, "…(no bill exists after this range to test the other way)", "skipped")
  }
}

console.log("\n── a day's bills add up to that day's net ──")
{
  const { rows } = await db.query(`
    select to_char(t.bill_date, 'YYYY-MM-DD') d,
           t.net::numeric day_net,
           (select coalesce(sum(b.net_amount), 0) from sales_bills b
             where b.branch_id = t.branch_id and b.bill_date = t.bill_date)::numeric bills_net
      from sales_daily_totals t
     where t.branch_id = $1 and t.bill_date between $2::date and $3::date
     order by t.bill_date`, [m.branch_id, m.from_d, m.to_d])
  const off = rows.filter((r) => Number(r.day_net) !== Number(r.bills_net))
  ck(off.length === 0, "the day total equals the sum of its bills",
     off.length ? `${off[0].d}: ${off[0].day_net} vs ${off[0].bills_net}` : `${rows.length} days agree`)
}

console.log("\n── the VIP filter picks the FIGURE, not the rows ──")
{
  const { rows: [c] } = await db.query(`
    select count(*) filter (where vip_bills > 0)::int with_vip,
           count(*) filter (where vip_bills = 0)::int without_vip
      from sales_daily_totals
     where branch_id = $1 and bill_date between $2::date and $3::date`,
    [m.branch_id, m.from_d, m.to_d])

  // Match the day ROW, not the date. Every bill is handed to the client
  // component as a prop carrying its own date, so `includes("2026-09-23")`
  // is true whether or not that day's row rendered — the first draft
  // failed on exactly that. The row's toggle carries a unique label.
  const dayRow = (d) => `Show the bills for ${d}`

  const without = await page(`${RANGE}&vip=without`)
  const { rows: noVipDays } = await db.query(`
    select to_char(bill_date, 'YYYY-MM-DD') d from sales_daily_totals
     where branch_id = $1 and bill_date between $2::date and $3::date
       and vip_bills = 0 limit 3`, [m.branch_id, m.from_d, m.to_d])
  if (noVipDays.length) {
    const kept = noVipDays.every((r) => without.includes(dayRow(r.d)))
    ck(kept, "a day with NO VIP bill survives 'excluding VIP'",
       `${c.without_vip} such day(s)`)
  } else {
    ck(true, "…(every day here has a VIP bill, nothing to test)", "skipped")
  }

  const only = await page(`${RANGE}&vip=only`)
  if (noVipDays.length) {
    const dropped = noVipDays.every((r) => !only.includes(dayRow(r.d)))
    ck(dropped, "…and is dropped by 'VIP only', which has nothing to say about it",
       `${c.with_vip} day(s) kept`)
  } else {
    ck(true, "…(no VIP-free day to test the other way)", "skipped")
  }
}

console.log("\n── the old address still works ──")
{
  const r = await fetch(`${BASE}/records/bills?${RANGE}`,
    { headers: { cookie: mgr.cookie }, redirect: "manual" })
  ck(r.status === 307 || r.status === 308,
     "/records/bills redirects rather than 404ing", `HTTP ${r.status}`)
  const to = r.headers.get("location") ?? ""
  ck(to.includes("/records/sales"), "…to Daily sales", to)
  // The filters have to survive, or the redirect lands somebody on a
  // different branch and month than the link they followed.
  ck(to.includes(m.branch_id) && to.includes(m.from_d),
     "…carrying the branch and dates with it", "query preserved")
}

await mgr.sb.auth.signOut()
await db.end()
console.log(fail === 0 ? "\nall passed" : `\n${fail} FAILED`)
process.exit(fail === 0 ? 0 : 1)
