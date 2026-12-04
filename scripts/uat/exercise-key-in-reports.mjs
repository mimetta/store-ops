#!/usr/bin/env node
/**
 * A key-in page's own figures, read as the people who key them.
 *
 *   node scripts/uat/exercise-key-in-reports.mjs
 *
 * 118's verify block proves the arithmetic on the owner connection, with
 * impersonation. This proves the two things impersonation cannot:
 *
 *   · a KA reading the report over HTTP through PostgREST, under RLS
 *   · a KA refused a shop that is not theirs — the guard, as a real person
 *
 * Traffic is the model. Bill by country, Cash and Key in the day take the
 * same signature, and this file grows a block each rather than a new file:
 * four near-identical probes is how two of them quietly stop being run.
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import pg from "pg"
import { createClient } from "@supabase/supabase-js"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const UAT_REF = "jgijsurgbciuopicqceo"
const PASSWORDS = ["Bamboo-River-8365", "StoreOpsUat!2026", "MultiShop!2026"]

const env = Object.fromEntries(
  readFileSync(join(ROOT, ".env.uat.local"), "utf8").split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()] }))
if (!env.NEXT_PUBLIC_SUPABASE_URL?.includes(UAT_REF)) {
  console.error("REFUSING: not pointed at UAT"); process.exit(2)
}
const pw = readFileSync(process.env.HOME + "/.store-ops-uat-db-password", "utf8").trim()
const db = new pg.Client({ connectionString:
  `postgresql://postgres.${UAT_REF}:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres` })
await db.connect()

let pass = 0, fail = 0
const ok = (l, good, note = "") => {
  if (good) pass++; else fail++
  console.log(`  ${good ? "PASS" : "FAIL"} | ${l.padEnd(56)} | ${note}`)
}
const signIn = async (email) => {
  for (const password of PASSWORDS) {
    const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
    const { error } = await sb.auth.signInWithPassword({ email, password })
    if (!error) return sb
  }
  throw new Error(`${email}: no known password worked`)
}

const MARK = 424242   // a visitor count nobody would key by hand
try {
  // The KA at Talat Noi, and a shop that is NOT theirs.
  const { rows: [ka] } = await db.query(
    `select p.id, p.branch_id, b.name from profiles p join branches b on b.id = p.branch_id
      where p.email = 'ka@storeops-uat.invalid'`)
  const { rows: [other] } = await db.query(
    `select id, name from branches where active and has_staff and id <> $1 order by name limit 1`,
    [ka.branch_id])
  if (!ka || !other) { console.error("need a KA with a shop, and another shop"); process.exit(2) }
  console.log(`\nKA at ${ka.name}. Somebody else's shop: ${other.name}.\n`)

  const sb = await signIn("ka@storeops-uat.invalid")

  // ── THE CONTROL ────────────────────────────────────────────────────────
  // Seeded, so the assertions below have a subject. "0 rows came back" is
  // also what a broken call returns.
  await db.query(`delete from shop_traffic where visitor_count = $1`, [MARK])
  // UPSERT, not `on conflict do nothing`. Today usually already has a row,
  // so "do nothing" quietly wrote nothing and the assertion below read the
  // ordinary figure and failed — a probe that did not probe. Same family as
  // `on conflict do nothing` meaning you may not have created it (the
  // leak-test teardown).
  await db.query(
    `insert into shop_traffic (branch_id, date, nationality, visitor_count, submitted_by)
     values ($1, business_today(), 'thai', $2, $3)
     on conflict (branch_id, date, nationality)
     do update set visitor_count = excluded.visitor_count`,
    [ka.branch_id, MARK, ka.id])

  const { data: day, error: dayErr } = await sb.rpc("traffic_report", {
    p_branch: ka.branch_id, p_period: "day", p_buckets: 3 })
  ok("a KA reads their own shop's report", !dayErr && (day ?? []).length === 3,
     dayErr ? dayErr.message : `${(day ?? []).length} day(s)`)

  const today = (day ?? [])[0]
  ok("…and today carries the figure just keyed",
     Number(today?.thai) >= MARK, `thai = ${today?.thai}`)
  ok("…with the denominator beside it, not a bare total",
     today?.days_open >= 1 && today?.days_keyed >= 1,
     `${today?.days_keyed} of ${today?.days_open} day(s)`)

  // ── the three periods agree ────────────────────────────────────────────
  // A week and a month are the same rows bucketed differently. If they
  // disagree the bucketing is wrong, and that is invisible from any one of
  // them alone.
  const sum = (rs) => (rs ?? []).reduce((a, r) => a + Number(r.total), 0)
  const { data: wk } = await sb.rpc("traffic_report", {
    p_branch: ka.branch_id, p_period: "week", p_buckets: 1 })
  const { data: mo } = await sb.rpc("traffic_report", {
    p_branch: ka.branch_id, p_period: "month", p_buckets: 1 })
  const { rows: [raw] } = await db.query(
    `select coalesce(sum(visitor_count),0)::int n from shop_traffic
      where branch_id = $1 and nationality in ('thai','foreign')
        and date >= date_trunc('week', business_today())::date`, [ka.branch_id])
  ok("this week agrees with the base table", sum(wk) === raw.n,
     `${sum(wk)} vs ${raw.n}`)

  // NOT "the month contains the week". It does not, and asserting it
  // FAILED against correct code: today is 4 Dec, the week starts Monday
  // 30 Nov, and 30 Nov is in November. A week straddles a month boundary
  // roughly once a month, and the assertion would have passed for three
  // weeks in four — which is worse than failing, because it would have
  // looked flaky rather than wrong.
  //
  // The true invariant: a month bucket equals the days inside it.
  const { data: days30 } = await sb.rpc("traffic_report", {
    p_branch: ka.branch_id, p_period: "day", p_buckets: 31 })
  const thisMonth = (days30 ?? [])
    .filter((r) => r.bucket_start.slice(0, 7) === (mo ?? [])[0]?.bucket_start.slice(0, 7))
  ok("the month bucket equals the days inside it",
     sum(mo) === sum(thisMonth),
     `month ${sum(mo)} vs ${thisMonth.length} day(s) summing ${sum(thisMonth)}`)

  // ── an unkeyed bucket comes back, and says so ──────────────────────────
  const { data: long } = await sb.rpc("traffic_report", {
    p_branch: ka.branch_id, p_period: "day", p_buckets: 30 })
  const blank = (long ?? []).filter((r) => r.days_keyed === 0)
  ok("days nobody keyed are RETURNED, not omitted", blank.length > 0,
     `${blank.length} of ${(long ?? []).length} returned with days_keyed = 0`)
  ok("…and they report 0 total rather than being absent",
     blank.every((r) => Number(r.total) === 0),
     "the screen draws a dash for these, never a zero")

  // ── the guard, as a real person ────────────────────────────────────────
  const { error: refused } = await sb.rpc("traffic_report", {
    p_branch: other.id, p_period: "day", p_buckets: 1 })
  ok("a KA is refused a shop that is not theirs", !!refused,
     refused?.message ?? "NOT REFUSED — it returned data")

  // ── a bad period is refused in words ───────────────────────────────────
  const { error: badPeriod } = await sb.rpc("traffic_report", {
    p_branch: ka.branch_id, p_period: "fortnight", p_buckets: 1 })
  ok("a period that is not day/week/month is refused", !!badPeriod,
     badPeriod?.message ?? "NOT REFUSED")

  // ── the cap is real over HTTP too ──────────────────────────────────────
  const { data: huge } = await sb.rpc("traffic_report", {
    p_branch: ka.branch_id, p_period: "day", p_buckets: 5000 })
  ok("asking for 5000 buckets returns 60", (huge ?? []).length === 60,
     `${(huge ?? []).length} — and well under PostgREST's 1,000 cap`)

  // ══════════════════════════════════════════════════════════════════════
  // THE OTHER THREE, each against figures it knows the answer to
  // ══════════════════════════════════════════════════════════════════════
  console.log("\n── the other three ─────────────────────────────────────────")

  const D0 = (await db.query(`select business_today()::text d`)).rows[0].d
  const D1 = (await db.query(`select (business_today() - 1)::text d`)).rows[0].d

  // ── Bill by country ───────────────────────────────────────────────────
  // `nationality` is a FOREIGN KEY to nationalities(code), and the codes
  // are country names — 'thailand', 'japan' — not 'thai'/'foreign'. Those
  // two are shop_traffic's door-count vocabulary and belong to a different
  // table. Guessing cost one failed run; the codes were read from the
  // catalogue.
  await db.query(`delete from bill_nationalities where branch_id=$1 and entry_date in ($2,$3)`,
    [ka.branch_id, D0, D1])
  await db.query(
    `insert into bill_nationalities (branch_id, entry_date, nationality, bills, recorded_by)
     values ($1,$2,'thailand',7,$4), ($1,$2,'japan',3,$4), ($1,$3,'thailand',5,$4)`,
    [ka.branch_id, D0, D1, ka.id])
  const { data: bills, error: bErr } = await sb.rpc("bills_report", {
    p_branch: ka.branch_id, p_period: "day", p_buckets: 2 })
  ok("bills_report: today is 10 bills across 2 countries",
     !bErr && Number(bills?.[0]?.bills) === 10 && Number(bills?.[0]?.countries) === 2,
     bErr ? bErr.message : `${bills?.[0]?.bills} bills, ${bills?.[0]?.countries} countries`)

  // The INVARIANTS, not the identities. The first version asserted "today
  // is the busiest and yesterday the quietest" and failed against correct
  // code: this week already held other bills (30 Nov, 15 of them), so the
  // report rightly named a day the probe had not seeded. A test that only
  // passes on an empty week is a test about the week, not about the code.
  //
  // The precise "an unkeyed day is never named" rule is proved in 119's
  // verify block, where the branch and the week are both controlled.
  const { data: billWk } = await sb.rpc("bills_report", {
    p_branch: ka.branch_id, p_period: "week", p_buckets: 1 })
  const wkRow = billWk?.[0]
  ok("…and the week names a busiest and a quietest day",
     !!wkRow?.busiest_day && !!wkRow?.quietest_day,
     `busiest ${wkRow?.busiest_day} (${wkRow?.busiest_total}), ` +
     `quietest ${wkRow?.quietest_day} (${wkRow?.quietest_total})`)
  ok("…the busiest is not smaller than the quietest",
     Number(wkRow?.busiest_total) >= Number(wkRow?.quietest_total),
     `${wkRow?.busiest_total} >= ${wkRow?.quietest_total}`)

  // Both named days must HAVE rows. This is the real content of "an unkeyed
  // day is never the quietest", asked of whatever the week happens to hold.
  const { rows: named } = await db.query(
    `select count(*)::int n from bill_nationalities
      where branch_id = $1 and entry_date in ($2, $3)`,
    [ka.branch_id, wkRow?.busiest_day, wkRow?.quietest_day])
  ok("…and BOTH named days have bills keyed against them", named[0].n > 0,
     `${named[0].n} row(s) on those two days — an unkeyed day cannot be named`)

  // ── Cash ──────────────────────────────────────────────────────────────
  await db.query(`delete from pos_money_records where branch_id=$1 and record_date=$2`,
    [ka.branch_id, D0])
  await db.query(
    `insert into pos_money_records (branch_id, recorded_by, record_date, denom_1000, pay_cash)
     values ($1,$2,$3,5,4000)`, [ka.branch_id, ka.id, D0])
  const { data: cash, error: cErr } = await sb.rpc("cash_report", {
    p_branch: ka.branch_id, p_period: "day", p_buckets: 1 })
  ok("cash_report: counted 5000, POS said 4000, difference 1000",
     !cErr && Number(cash?.[0]?.counted) === 5000
       && Number(cash?.[0]?.pos_said) === 4000
       && Number(cash?.[0]?.difference) === 1000,
     cErr ? cErr.message
          : `${cash?.[0]?.counted} / ${cash?.[0]?.pos_said} / ${cash?.[0]?.difference}`)

  // ── Key in the day ────────────────────────────────────────────────────
  await db.query(`delete from daily_sales_value where branch_id=$1 and entry_date=$2`,
    [ka.branch_id, D0])
  await db.query(
    `insert into daily_sales_value (branch_id, entry_date, total_sales, vip_sales, total_bills, recorded_by)
     values ($1,$2,12345,0,9,$3)`, [ka.branch_id, D0, ka.id])
  const { data: kd, error: kErr } = await sb.rpc("keyed_day_report", {
    p_branch: ka.branch_id, p_period: "day", p_buckets: 1 })
  ok("keyed_day_report: 12,345 taken over 9 bills",
     !kErr && Number(kd?.[0]?.takings) === 12345 && Number(kd?.[0]?.bills) === 9,
     kErr ? kErr.message : `${kd?.[0]?.takings} over ${kd?.[0]?.bills} bills`)

  // ── all four refuse a shop that is not yours ──────────────────────────
  // The guard is per function, so testing one proves one.
  for (const fn of ["bills_report", "cash_report", "keyed_day_report"]) {
    const { error } = await sb.rpc(fn, {
      p_branch: other.id, p_period: "day", p_buckets: 1 })
    ok(`${fn} refuses a shop that is not theirs`, !!error,
       error?.message ?? "NOT REFUSED")
  }

} finally {
  await db.query(`delete from shop_traffic where visitor_count = $1`, [MARK])
  // Everything the three blocks above seeded, by identity.
  const { rows: [me] } = await db.query(
    `select id, branch_id from profiles where email = 'ka@storeops-uat.invalid'`)
  if (me) {
    await db.query(
      `delete from bill_nationalities where branch_id=$1 and entry_date >= business_today() - 1
         and bills in (7,3,5)`, [me.branch_id])
    await db.query(
      `delete from pos_money_records where branch_id=$1 and record_date = business_today()
         and total_amount = 5000 and pay_cash = 4000`, [me.branch_id])
    await db.query(
      `delete from daily_sales_value where branch_id=$1 and entry_date = business_today()
         and total_sales = 12345 and total_bills = 9`, [me.branch_id])
  }
  const { rows: [left] } = await db.query(
    `select count(*)::int n from shop_traffic where visitor_count = $1`, [MARK])
  console.log(`\n  (probe rows left behind: ${left.n})`)
  await db.end()
}

console.log(`\n${fail === 0 ? "all passed" : "FAILURES"} — ${pass} passed, ${fail} failed\n`)
process.exit(fail === 0 ? 0 : 1)
