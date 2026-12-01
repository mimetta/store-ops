#!/usr/bin/env node
/**
 * A KA who works at three shops can key at three shops, and at no fourth.
 *
 * ── WHY THIS IS THE MOST IMPORTANT PROBE IN THE PROJECT ───────────────────
 *
 * 102 widened `can_access_branch`, which is read by 67 policies. Every
 * branch boundary in the system now depends on one extra EXISTS clause. A
 * verify block proves the function; this proves the SYSTEM, as signed-in
 * people, through PostgREST — which is the only place the 67 policies
 * actually run.
 *
 * Ink works at Song Wat, Talat Noi and Siam Discovery.
 * Ploy works at Song Wat and Talat Noi, and must be refused at Siam
 * Discovery — the shop next door to hers in the picker.
 *
 * ── AN UPDATE THAT REACHES NO ROWS RETURNS NO ERROR ───────────────────────
 *
 * RLS refuses by FILTERING, so a refused write looks like a successful one
 * through PostgREST. Every negative assertion here reads the row back as
 * the owner rather than trusting a missing error.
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
const branchId = async (n) =>
  (await db.query(`select id from branches where name=$1`, [n])).rows[0].id
const SONG = await branchId("Song Wat")
const TALAT = await branchId("Talat Noi")
const SIAM = await branchId("Siam Discovery")
const { rows: [day] } = await db.query(`select business_today()::text d`)

async function signIn(key) {
  const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  const { error } = await sb.auth.signInWithPassword({
    email: `multishop-${key}@storeops-uat.invalid`, password: "MultiShop!2026" })
  if (error) { console.error(`${key}: ${error.message}`); process.exit(1) }
  const { data: s } = await sb.auth.getSession()
  return { sb, cookie: `sb-${ref}-auth-token=base64-${Buffer.from(JSON.stringify(s.session)).toString("base64")}` }
}

/** Key a traffic count, then READ IT BACK as the owner. */
async function keysAt(sb, branch, n) {
  await db.query(
    `delete from shop_traffic where branch_id=$1 and date=$2 and nationality='thai'`,
    [branch, day.d])
  const r = await sb.rpc("save_daily_entry", {
    p_branch: branch, p_date: day.d, p_units: [], p_bills: [],
    p_traffic: [{ nationality: "thai", visitor_count: n }],
    p_acknowledge_existing: true, p_total_sales: null, p_vip_sales: null })
  const { rows } = await db.query(
    `select visitor_count from shop_traffic where branch_id=$1 and date=$2 and nationality='thai'`,
    [branch, day.d])
  await db.query(
    `delete from shop_traffic where branch_id=$1 and date=$2 and nationality='thai'`,
    [branch, day.d])
  return { wrote: rows.length > 0 && Number(rows[0].visitor_count) === n, error: r.error }
}

console.log("\n── Ink works at three shops ──")
const ink = await signIn("ink")
for (const [name, id] of [["Song Wat", SONG], ["Talat Noi", TALAT], ["Siam Discovery", SIAM]]) {
  const r = await keysAt(ink.sb, id, 11)
  ck(r.wrote, `Ink keys traffic at ${name}`, r.error?.message ?? "written and read back")
}
const inkShops = await ink.sb.rpc("my_branch_ids")
ck((inkShops.data ?? []).length === 3, "…and her picker offers exactly three",
   `${(inkShops.data ?? []).length} shop(s)`)
ck((inkShops.data ?? [])[0]?.is_home === true, "…with her home shop first",
   "Song Wat")

console.log("\n── Ploy works at two, and is refused at the third ──")
const ploy = await signIn("ploy")
for (const [name, id] of [["Song Wat", SONG], ["Talat Noi", TALAT]]) {
  const r = await keysAt(ploy.sb, id, 7)
  ck(r.wrote, `Ploy keys traffic at ${name}`, r.error?.message ?? "written and read back")
}
{
  const r = await keysAt(ploy.sb, SIAM, 7)
  // The OUTCOME, not the mechanism: 067-era policies raise, RLS filters.
  // Asserting on an error would have made a correct refusal look like a
  // failure the day the mechanism changed.
  ck(!r.wrote, "Ploy is REFUSED at Siam Discovery",
     r.wrote ? "SHE WROTE THERE" : `nothing was written (${r.error?.code ?? "no error, zero rows"})`)
}
const ployShops = await ploy.sb.rpc("my_branch_ids")
ck((ployShops.data ?? []).length === 2, "…and her picker offers only two",
   (ployShops.data ?? []).length + " shop(s)")

console.log("\n── reading, not just writing ──")
{
  // SEED A ROW FIRST. The previous version compared two empty reads and
  // passed — an RLS-filtered read and an empty table are identical through
  // PostgREST, which is written down here as "EMPTY proves nothing in
  // either direction", and I walked into it anyway.
  await db.query(
    `insert into shop_traffic (branch_id, date, nationality, visitor_count, submitted_by)
     values ($1, $2, 'thai', 99,
             (select p.id from profiles p join auth.users u on u.id=p.id
               where u.email='multishop-ink@storeops-uat.invalid'))
     on conflict (branch_id, date, nationality) do update set visitor_count = 99`,
    [SIAM, day.d])

  const i = await ink.sb.from("shop_traffic")
    .select("visitor_count").eq("branch_id", SIAM).eq("date", day.d)
  const p = await ploy.sb.from("shop_traffic")
    .select("visitor_count").eq("branch_id", SIAM).eq("date", day.d)

  ck((i.data ?? []).length === 1 && Number(i.data[0].visitor_count) === 99,
     "Ink SEES the Siam Discovery row", `${(i.data ?? []).length} row(s)`)
  ck((p.data ?? []).length === 0, "…and Ploy does not",
     `${(p.data ?? []).length} row(s) — and the row IS there`)

  await db.query(`delete from shop_traffic where branch_id=$1 and date=$2`, [SIAM, day.d])
}

console.log("\n── nobody can widen their own access ──")
{
  const r = await ploy.sb.from("profile_branches").insert({
    profile_id: (await db.query(
      `select p.id from profiles p join auth.users u on u.id=p.id
        where u.email='multishop-ploy@storeops-uat.invalid'`)).rows[0].id,
    branch_id: SIAM,
  })
  const { rows } = await db.query(
    `select count(*)::int n from profile_branches pb
       join profiles p on p.id=pb.profile_id join auth.users u on u.id=p.id
      where u.email='multishop-ploy@storeops-uat.invalid' and pb.branch_id=$1`, [SIAM])
  ck(rows[0].n === 0, "Ploy cannot assign herself Siam Discovery",
     rows[0].n === 0 ? `refused (${r.error?.code ?? "filtered"})` : "SHE ASSIGNED IT")
}

console.log("\n── everyone else is exactly as scoped as yesterday ──")
{
  const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  await sb.auth.signInWithPassword({
    email: "ka@storeops-uat.invalid", password: "Bamboo-River-8365" })
  const r = await keysAt(sb, SONG, 5)
  ck(!r.wrote, "a single-shop KA still cannot key at another shop",
     r.wrote ? "WROTE" : "refused")
  await sb.auth.signOut()
}

await ink.sb.auth.signOut(); await ploy.sb.auth.signOut(); await db.end()
console.log(`\n${fail ? `${fail} FAILED` : "all passed"}`)
process.exit(fail ? 1 : 0)
