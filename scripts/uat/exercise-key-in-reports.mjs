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

} finally {
  await db.query(`delete from shop_traffic where visitor_count = $1`, [MARK])
  const { rows: [left] } = await db.query(
    `select count(*)::int n from shop_traffic where visitor_count = $1`, [MARK])
  console.log(`\n  (probe rows left behind: ${left.n})`)
  await db.end()
}

console.log(`\n${fail === 0 ? "all passed" : "FAILURES"} — ${pass} passed, ${fail} failed\n`)
process.exit(fail === 0 ? 0 : 1)
