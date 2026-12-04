#!/usr/bin/env node
/**
 * Coverage: a shop OPEN with nobody rostered, and nothing else.
 *
 *   npm run build && PORT=3999 npm start &
 *   node scripts/uat/exercise-coverage.mjs [http://127.0.0.1:3999]
 *
 * ── WHY THIS IS A PROBE AND NOT A VERIFY BLOCK ───────────────────────────
 *
 * 121's verify block proves the FUNCTION. It runs on the pooler as the
 * owner, which holds BYPASSRLS, so it can say nothing about who gets to see
 * the grid — and "which shops does a KA see staffing levels for" is a
 * staff-privacy question, not an arithmetic one. That half needs real
 * signed-in sessions, which is this file.
 *
 * ── THE ASSERTION THAT ACTUALLY MATTERS ──────────────────────────────────
 *
 * The Coverage tab computed its gaps in TypeScript, by counting rostered
 * people, and had NO IDEA whether the shop was open. A shop shut on a day
 * has nobody rostered — correctly — and was drawn in the same red as a shop
 * trading with an empty floor. The whole point of 121 is that those two are
 * no longer the same cell.
 *
 * So the load-bearing assertion is `shut AND flagged a gap === 0`, and it is
 * only worth anything over a range that CONTAINS shut days. Every staffed
 * shop on UAT has been open continuously since its opening date, so a range
 * around today has none and the assertion passes vacuously — which is the
 * trap this project keeps walking into. The range therefore STRADDLES the
 * opening date, and the probe fails if it did not find both states.
 */
import { readFileSync } from "node:fs"
import { createClient } from "@supabase/supabase-js"
import pg from "pg"

const BASE = process.argv[2] ?? "http://127.0.0.1:3999"
const env = Object.fromEntries(
  readFileSync(".env.local", "utf8").split("\n")
    .filter((l) => l.includes("=") && !l.trim().startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]))

const REF = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0]
if (REF === "gwncamipwckpknxpiksv") {
  console.error("REFUSING: .env.local points at production")
  process.exit(2)
}

const pw = readFileSync(process.env.HOME + "/.store-ops-uat-db-password", "utf8").trim()
const db = new pg.Client({ connectionString:
  `postgresql://postgres.${REF}:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres` })
await db.connect()

let failed = 0
const check = (ok, what, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"} | ${what.padEnd(58)}${detail ? " | " + detail : ""}`)
  if (!ok) failed++
}

/** Sign in and return the cookie `@supabase/ssr` reads. */
async function session(email, password) {
  const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  const { data, error } = await sb.auth.signInWithPassword({ email, password })
  if (error) throw new Error(`${email}: ${error.message}`)
  return `sb-${REF}-auth-token=base64-${Buffer.from(JSON.stringify(data.session)).toString("base64")}`
}

const PASSWORD = "Bamboo-River-8365"

// ── 1. the SQL invariant, over a range that contains BOTH states ──────────
console.log("\nThe grid itself, as a manager, over a range straddling the opening date")

const mgr = (await db.query(
  "select id from profiles where portal_role = 'manager' limit 1")).rows[0].id

// One lateral read of the real periods rather than a date typed in here: a
// hardcoded window stops straddling anything the moment somebody edits a
// period, and would then pass vacuously for ever.
const period = (await db.query(`
  select min(sop.opened_on) as first_open
    from shop_open_periods sop
    join branches b on b.id = sop.branch_id
   where b.active and b.has_staff`)).rows[0].first_open
const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000)
  .toISOString().slice(0, 10)   // Bangkok day, not the UTC one (095)
const from = iso(new Date(period.getTime() - 6 * 86400000))
const to = iso(new Date(period.getTime() + 4 * 86400000))

await db.query("begin")
await db.query(
  `select set_config('request.jwt.claims',
     json_build_object('sub','${mgr}','role','authenticated')::text, true)`)
await db.query("set local role authenticated")
const grid = (await db.query(
  `select branch_name, on_date, is_open, rostered, is_gap
     from coverage_grid('${from}'::date, '${to}'::date)`)).rows
await db.query("rollback")

const shut = grid.filter((r) => !r.is_open)
const open = grid.filter((r) => r.is_open)

// THE CONTROL, and it comes first. Everything below is vacuous without it.
check(shut.length > 0 && open.length > 0,
  "control: the range contains both shut and open days",
  `${shut.length} shut, ${open.length} open (${from} → ${to})`)
check(shut.every((r) => r.rostered === 0),
  "every shut day has nobody rostered",
  "so the old count-only code drew all of them as gaps")
check(shut.filter((r) => r.is_gap).length === 0,
  "…and NOT ONE of them is reported as a gap")
check(open.some((r) => r.is_gap),
  "an open day with nobody rostered IS a gap",
  `${open.filter((r) => r.is_gap).length} of ${open.length} open days`)
check(grid.every((r) => r.is_gap === (r.is_open && r.rostered === 0)),
  "a gap is exactly open-and-empty, with no other way in")

// ── 2. shelves are not understaffed shops ─────────────────────────────────
const shelves = (await db.query(
  "select name from branches where active and not has_staff")).rows.map((r) => r.name)
check(!grid.some((r) => shelves.includes(r.branch_name)),
  "a shelf or pop-up with no staff never appears",
  `${shelves.length} excluded by design`)

// ── 3. who may look ───────────────────────────────────────────────────────
console.log("\nWho gets the grid")

const asManager = await fetch(`${BASE}/shifts?tab=coverage`,
  { headers: { cookie: await session("manager@storeops-uat.invalid", PASSWORD) } })
const mgrHtml = await asManager.text()
check(mgrHtml.includes("Shop coverage"), "a manager sees the coverage grid")

const asKa = await fetch(`${BASE}/shifts?tab=coverage`,
  { headers: { cookie: await session("ka@storeops-uat.invalid", PASSWORD) } })
const kaHtml = await asKa.text()
check(!kaHtml.includes("Shop coverage"),
  "a KA asking for ?tab=coverage does not get it")
// The control again. "No coverage grid" is also what a redirect to /login, a
// crash or an empty body looks like, and asserting an ABSENCE without one is
// how this project has shipped three tests that passed against nothing.
check(asKa.status === 200 && kaHtml.includes("My shifts only"),
  "control: the KA landed on a working roster, not on nothing",
  `HTTP ${asKa.status}`)

// ── 4. the to-do goes to whoever manages that roster ──────────────────────
console.log("\nThe gap as a to-do")

async function todos(userId) {
  await db.query("begin")
  await db.query(
    `select set_config('request.jwt.claims',
       json_build_object('sub','${userId}','role','authenticated')::text, true)`)
  await db.query("set local role authenticated")
  const r = (await db.query("select kind, label, href from my_todos()")).rows
  await db.query("rollback")
  return r
}

const mgrTodos = await todos(mgr)
const gapTodos = mgrTodos.filter((t) => t.kind === "roster_gap")
check(gapTodos.length > 0, "a manager is told about the gaps",
  `${gapTodos.length} in the next 7 days`)
check(gapTodos.every((t) => t.href === "/shifts?tab=coverage"),
  "…and every one links to the Coverage tab")
// 122: ONE row per shop. 121 emitted one per shop per DAY, which put 28
// near-identical lines on Notifications and buried everything else.
check(gapTodos.every((t) => /^.+: nobody rostered on /.test(t.label)),
  "…each naming its shop and how many days", gapTodos[0]?.label ?? "")
// `grid` above is the SEPTEMBER range, chosen to contain shut days. The
// to-dos cover the next SEVEN days. Comparing the two would compare
// different windows and match only by luck, so this reads its own.
await db.query("begin")
await db.query(
  `select set_config('request.jwt.claims',
     json_build_object('sub','${mgr}','role','authenticated')::text, true)`)
await db.query("set local role authenticated")
const week = (await db.query(
  `select branch_name, on_date, is_gap from coverage_grid(
     business_today(), business_today() + 6)`)).rows
await db.query("rollback")
const shopsWithGaps = new Set(week.filter((r) => r.is_gap).map((r) => r.branch_name))
const gapDays = week.filter((r) => r.is_gap).length
check(gapTodos.length === shopsWithGaps.size,
  "one to-do per SHOP with a gap, not one per day",
  `${gapTodos.length} to-do(s) for ${shopsWithGaps.size} shop(s)`)
// The control: with one gap-day per shop, grouped and ungrouped give the
// same answer and the assertion above passes against the code it rejects.
check(gapDays > shopsWithGaps.size,
  "control: at least one shop has SEVERAL gap days this week",
  `${gapDays} gap day(s) over ${shopsWithGaps.size} shop(s)`)

const ka = (await db.query(
  "select id from profiles where portal_role = 'ka' limit 1")).rows[0].id
const kaTodos = await todos(ka)
check(!kaTodos.some((t) => t.kind === "roster_gap"),
  "a KA is not asked to fix a roster they cannot edit")
// `length >= 0` was the first draft of this line and it is always true — it
// would have passed against a KA whose list failed to read, which is exactly
// the state that makes the assertion above meaningless.
check(kaTodos.length > 0,
  "control: the KA HAS to-dos, so the absence above is a real exclusion",
  `${kaTodos.length} to-do(s), none of them roster_gap`)

await db.end()
console.log(failed ? `\n${failed} FAILED` : `\nall ${""}passed`)
process.exit(failed ? 1 : 0)
