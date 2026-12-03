#!/usr/bin/env node
/**
 * The notifications screen, fetched as real signed-in people.
 *
 *   npm run build && PORT=3999 npm start &
 *   node scripts/uat/exercise-notifications.mjs
 *
 * 114's verify block proves the triggers on the owner connection, which
 * holds BYPASSRLS and meets no policy. This fetches the PAGE, as a KA and as
 * a manager, and checks the words are on it.
 *
 * ── THE CONTROL COMES FIRST ───────────────────────────────────────────────
 *
 * Every assertion that something is ABSENT is worthless unless something is
 * first proved PRESENT — a stale server, a wrong port or a failed sign-in
 * all produce a page with nothing on it, and this project has taken three
 * false greens from exactly that.
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import pg from "pg"
import { createClient } from "@supabase/supabase-js"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const UAT_REF = "jgijsurgbciuopicqceo"
const BASE = process.env.BASE ?? "http://localhost:3999"
const PASSWORDS = ["Bamboo-River-8365", "StoreOpsUat!2026", "MultiShop!2026"]

const env = Object.fromEntries(
  readFileSync(join(ROOT, ".env.uat.local"), "utf8")
    .split("\n").filter((l) => l.includes("=") && !l.startsWith("#"))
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

const ref = env.NEXT_PUBLIC_SUPABASE_URL.split("//")[1].split(".")[0]
const signIn = async (email) => {
  for (const password of PASSWORDS) {
    const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
    const { data, error } = await sb.auth.signInWithPassword({ email, password })
    if (!error) return { sb, cookie: `sb-${ref}-auth-token=base64-${
      Buffer.from(JSON.stringify(data.session)).toString("base64")}` }
  }
  throw new Error(`${email}: no known password worked`)
}
const get = async (path, cookie) => {
  const r = await fetch(BASE + path, { headers: { cookie }, redirect: "manual" })
  return { status: r.status, html: await r.text() }
}

const KA  = "ka@storeops-uat.invalid"                     // Talat Noi
const SUP = "supervisor@storeops-uat.invalid"             // Song Wat

try {
  const ka = await signIn(KA)

  // ── the control ────────────────────────────────────────────────────────
  const page = await get("/notifications", ka.cookie)
  ok("the page loads for a KA", page.status === 200, `HTTP ${page.status}`)
  ok("…and it is the notifications page, not a redirect or a refusal",
     page.html.includes("Notifications") && page.html.includes("To do"),
     page.status === 200 ? "" : "nothing below this proves anything")

  if (page.status !== 200) throw new Error("no page — every later assertion would be vacuous")

  // ── to-dos are LIVE: do the work, and the row goes ─────────────────────
  // Checked against the function rather than the HTML, because a to-do's
  // wording is a label and its PRESENCE is the claim.
  const { rows: [me] } = await db.query(
    `select id, branch_id from profiles where email = $1`, [KA])
  const todosFor = async () => {
    const { data } = await ka.sb.rpc("my_todos")
    return data ?? []
  }

  const before = await todosFor()
  ok("a KA has outstanding to-dos at their shop", before.length > 0,
     `${before.length}: ${[...new Set(before.map((t) => t.kind))].join(", ")}`)
  ok("…every one of them is at a shop they work at",
     before.every((t) => t.branch_id === me.branch_id || !t.branch_id),
     "scoped by my_branch_ids(), not by the screen")

  const traffic = before.find((t) => t.kind === "traffic" && t.for_date)
  if (!traffic) {
    console.log("  SKIP | no traffic to-do to clear — cannot prove the live half")
  } else {
    await db.query(
      `insert into shop_traffic (branch_id, date, nationality, visitor_count, submitted_by)
       values ($1,$2,'Thai',1,$3)`, [traffic.branch_id, traffic.for_date, me.id])
    const after = await todosFor()
    ok("doing the work makes its to-do disappear, with nothing marked read",
       !after.some((t) => t.kind === "traffic" && t.for_date === traffic.for_date),
       "this is the whole point of working them out live")
    await db.query(`delete from shop_traffic where branch_id=$1 and date=$2 and nationality='Thai'
                      and submitted_by=$3`, [traffic.branch_id, traffic.for_date, me.id])
    const restored = await todosFor()
    ok("…and undoing the work brings it back",
       restored.some((t) => t.kind === "traffic" && t.for_date === traffic.for_date),
       "a live to-do has no state to get stuck in")
  }

  // ── a KA is never told about a drawer difference ───────────────────────
  const { rows: [shop] } = await db.query(
    `select id from branches where id = $1`, [me.branch_id])
  await db.query(`delete from pos_money_records where branch_id=$1 and record_date='2027-05-05'`,
    [shop.id])
  await db.query(
    `insert into pos_money_records
       (branch_id, recorded_by, record_date, denom_1000, pay_cash)
     values ($1,$2,'2027-05-05',5,4000)`, [shop.id, me.id])   // counted 5000, POS says 4000

  const { rows: [drawer] } = await db.query(
    `select count(*)::int n from notifications where kind='drawer_differs'`)
  ok("a drawer that differs tells somebody", drawer.n > 0, `${drawer.n} row(s)`)

  const { data: kaSees } = await ka.sb.rpc("my_notifications")
  ok("…and that somebody is NOT the KA who counted it",
     !kaSees?.some((n) => n.kind === "drawer_differs"),
     "pos.money.review excludes the KA by design")

  const { rows: told } = await db.query(
    `select distinct p.portal_role from notifications n
       join profiles p on p.id = n.person_id where n.kind = 'drawer_differs'
      order by 1`)
  const roles = told.map((r) => r.portal_role).join(", ")
  ok("…it is admin, manager or supervisor, never People",
     told.length > 0 && told.every((r) => ["admin","manager","supervisor","superadmin"].includes(r.portal_role)),
     roles)

  // Correcting the record must stop it shouting.
  await db.query(
    `update pos_money_records set pay_cash = 5000
      where branch_id=$1 and record_date='2027-05-05'`, [shop.id])
  const { rows: [quiet] } = await db.query(
    `select count(*)::int n from notifications where kind='drawer_differs'`)
  ok("correcting the figure withdraws the alert", quiet.n === 0, `${quiet.n} left`)

  await db.query(`delete from pos_money_records where branch_id=$1 and record_date='2027-05-05'`,
    [shop.id])

  // ── the badge agrees with the page ─────────────────────────────────────
  const sup = await signIn(SUP)
  const supPage = await get("/notifications", sup.cookie)
  ok("a supervisor reaches it too", supPage.status === 200, `HTTP ${supPage.status}`)
  const { data: supTodos } = await sup.sb.rpc("my_todos")
  const { rows: [supRow] } = await db.query(
    `select branch_id from profiles where email = $1`, [SUP])
  const other = supTodos?.filter((t) => t.branch_id !== supRow.branch_id) ?? []
  ok("and sees nothing for a shop that is not theirs", other.length === 0,
     `${supTodos?.length ?? 0} to-do(s), ${other.length} elsewhere`)

  // ── the closing-time to-do: a guess that announces itself ──────────────
  const { data: adminTodos } = await sup.sb.rpc("my_todos")
  const unset = adminTodos?.filter((t) => t.kind === "closing_time_not_set") ?? []
  const { rows: [noTime] } = await db.query(
    `select count(*)::int n from branches where active and closing_time is null`)
  console.log(`  NOTE | ${noTime.n} shop(s) have no closing time. A supervisor holds`)
  console.log(`       | no \`settings\`, so they raise ${unset.length} of those to-dos — it goes`)
  console.log( "       | to whoever can actually fix it.")

} finally {
  await db.end()
}

console.log(`\n${fail === 0 ? "all passed" : "FAILURES"} — ${pass} passed, ${fail} failed\n`)
process.exit(fail === 0 ? 0 : 1)
