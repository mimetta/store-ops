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

  // ══════════════════════════════════════════════════════════════════════
  // 116: a shop with nobody in it is never asked for anything
  // ══════════════════════════════════════════════════════════════════════
  console.log("\n── shops with nobody in them ────────────────────────────────")
  const admin = await signIn("admin@storeops-uat.invalid")

  // ── THE CONTROL, and it caught a real bug ────────────────────────────
  // The admin has NO shop assigned, so my_branch_ids() is empty for them
  // and every keying to-do is legitimately absent. An earlier version of
  // this probe asserted "no unstaffed shop is nagged" against that empty
  // list and passed — vacuously, proving nothing. 116 moved the
  // closing-time to-do onto can_access_branch for exactly this reason:
  // on production every profile is branchless, so scoped to my_branch_ids
  // it would have reached nobody at all.
  //
  // So: take a time away from a STAFFED shop and require the admin to see
  // it. Put it back in a finally.
  const { rows: [victim] } = await db.query(
    `select id, name, closing_time from branches
      where active and has_staff and closing_time is not null order by name limit 1`)
  let sawIt = false, listSize = 0
  try {
    await db.query(`update branches set closing_time = null where id = $1`, [victim.id])
    const { data: t } = await admin.sb.rpc("my_todos")
    listSize = (t ?? []).length
    sawIt = (t ?? []).some(
      (x) => x.kind === "closing_time_not_set" && x.branch_id === victim.id)
  } finally {
    await db.query(`update branches set closing_time = $2 where id = $1`,
      [victim.id, victim.closing_time])
  }
  ok("an admin with NO shop still hears a shop needs a closing time", sawIt,
     `${victim.name}; ${listSize} to-do(s) in their list`)
  const { rows: [restored] } = await db.query(
    `select closing_time::text c from branches where id = $1`, [victim.id])
  ok("…and the probe put the time back", restored.c === victim.closing_time,
     `${victim.name} ${restored.c}`)

  const { data: allTodos } = await admin.sb.rpc("my_todos")

  const { rows: empties } = await db.query(
    `select id, name from branches where active and not has_staff order by name`)
  const emptyIds = new Set(empties.map((b) => b.id))

  ok("there ARE unstaffed shops, so this is not vacuous", empties.length > 0,
     `${empties.length}: ${empties.map((b) => b.name).join(", ").slice(0, 60)}…`)

  const KEYING = ["sales_file", "keyed_day", "bills_by_country", "cash_count", "traffic"]
  const nagged = (allTodos ?? []).filter(
    (t) => emptyIds.has(t.branch_id) && KEYING.includes(t.kind))
  ok("…and not one of them is asked to key anything", nagged.length === 0,
     nagged.length ? nagged.map((t) => `${t.branch_name}/${t.kind}`).join(", ") : "none")

  // The other half of the rule, and the reason has_staff is a column rather
  // than `closing_time is null`: an unstaffed shop must not nag for a
  // closing time either, while a STAFFED one without a time still must.
  const asking = (allTodos ?? []).filter((t) => t.kind === "closing_time_not_set")
  const { rows: [staffedNoTime] } = await db.query(
    `select count(*)::int n from branches where active and has_staff and closing_time is null`)
  ok("no unstaffed shop asks for a closing time",
     !asking.some((t) => emptyIds.has(t.branch_id)),
     `${empties.length} unstaffed, ${asking.length} asking`)
  ok("…and the number asking is exactly the staffed ones with no time",
     asking.length === staffedNoTime.n, `${asking.length} vs ${staffedNoTime.n}`)

  // The backlog is three days now. Asserted as a DATE range rather than a
  // count, because a count is also small when the query is broken.
  const dated = (allTodos ?? []).filter((t) => t.for_date)
  if (dated.length) {
    const { rows: [bd] } = await db.query(`select business_today()::text t`)
    const oldest = dated.map((t) => t.for_date).sort()[0]
    const span = Math.round((Date.parse(bd.t) - Date.parse(oldest)) / 86400000)
    ok("nothing older than three days is carried", span <= 2,
       `oldest ${oldest}, today ${bd.t} — ${span} day(s) back`)
  }

  // ── the closing-time to-do: a guess that announces itself ──────────────
  const { rows: [times] } = await db.query(
    `select string_agg(name || ' ' || to_char(closing_time, 'HH24:MI'), ', '
              order by name) t from branches where active and has_staff`)
  console.log(`  NOTE | staffed shops: ${times.t}`)
  console.log( "       | Every other active shop has nobody in it and is asked for nothing.")

} finally {
  await db.end()
}

console.log(`\n${fail === 0 ? "all passed" : "FAILURES"} — ${pass} passed, ${fail} failed\n`)
process.exit(fail === 0 ? 0 : 1)
