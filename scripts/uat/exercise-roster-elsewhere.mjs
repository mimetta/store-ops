#!/usr/bin/env node
/**
 * "Elsewhere" and "off" must never look alike — proved as real people.
 *
 *   npm run seed:multi-shop
 *   npm run build && PORT=3999 npm start &
 *   node scripts/uat/exercise-roster-elsewhere.mjs
 *
 * 120's verify block proves the SQL with impersonation. This proves the two
 * things impersonation cannot: the rendered page, and the withholding of a
 * shop name from somebody who genuinely cannot see that shop.
 *
 * ── THE CONTROL IS THE WHOLE TEST ─────────────────────────────────────────
 *
 * Asserting "no shop name leaked" passes trivially against a page that
 * failed to load, or a KA who can see every shop anyway. So it asserts
 * BOTH halves: the names that SHOULD appear do, and exactly the one that
 * should not, does not. Ploy works at Song Wat and Talat Noi; Ink's Siam
 * Discovery day is the cell under test.
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import pg from "pg"
import { createClient } from "@supabase/supabase-js"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const UAT_REF = "jgijsurgbciuopicqceo"
const BASE = process.env.BASE ?? "http://localhost:3999"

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
const ref = env.NEXT_PUBLIC_SUPABASE_URL.split("//")[1].split(".")[0]
const signIn = async (email, password) => {
  const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  const { data, error } = await sb.auth.signInWithPassword({ email, password })
  if (error) throw new Error(`${email}: ${error.message}`)
  return { sb, cookie: `sb-${ref}-auth-token=base64-${
    Buffer.from(JSON.stringify(data.session)).toString("base64")}` }
}

try {
  const { rows: [ploy] } = await db.query(
    `select p.id, p.branch_id from profiles p join auth.users u on u.id = p.id
      where u.email = 'multishop-ploy@storeops-uat.invalid'`)
  const { rows: [sd] } = await db.query(
    `select id, name from branches where name = 'Siam Discovery'`)
  if (!ploy || !sd) {
    console.error("Run `npm run seed:multi-shop` first."); process.exit(2)
  }

  // The control: Ploy must genuinely NOT be able to see Siam Discovery,
  // or the assertion about withholding its name proves nothing.
  await db.query(`select set_config('request.jwt.claims',
    json_build_object('sub', $1::text, 'role','authenticated')::text, false)`, [ploy.id])
  const { rows: [acc] } = await db.query(
    `select public.can_access_branch($1) as can`, [sd.id])
  ok("the control: Ploy cannot reach Siam Discovery", acc.can === false,
     acc.can ? "they CAN — the test below would be vacuous" : "confirmed")
  await db.query(`select set_config('request.jwt.claims', '', false)`)

  const { sb, cookie } = await signIn("multishop-ploy@storeops-uat.invalid", "MultiShop!2026")

  // ── through the function ───────────────────────────────────────────────
  const { rows: [wk] } = await db.query(
    `select date_trunc('week', business_today()::timestamp)::date a,
            (date_trunc('week', business_today()::timestamp)::date + 6) b`)
  const { data: grid, error } = await sb.rpc("roster_grid", {
    p_branch: ploy.branch_id, p_from: wk.a, p_to: wk.b })
  ok("the grid loads for a KA", !error && (grid ?? []).length > 0,
     error ? error.message : `${(grid ?? []).length} cells`)

  const away = (grid ?? []).filter((r) => r.elsewhere)
  const hidden = away.filter((r) => r.elsewhere_name === null)
  const named = away.filter((r) => r.elsewhere_name !== null)
  ok("some cells say 'working, at another shop'", away.length > 0, `${away.length}`)
  ok("…at least one withholds the shop name", hidden.length > 0,
     `${hidden.length} — these render as "Other shop"`)
  ok("…and the rest still NAME a shop they can reach", named.length > 0,
     `${named.length} named — the withholding is selective, not blanket`)
  ok("Siam Discovery is never named to them",
     !named.some((r) => r.elsewhere_name === "Siam Discovery"),
     [...new Set(named.map((r) => r.elsewhere_name))].join(", "))

  // The three states must be mutually exclusive in the DATA, or no amount
  // of styling can keep them apart on screen.
  ok("no cell is both 'elsewhere' and 'off'",
     !away.some((r) => r.shift === "off"))
  ok("no cell is both 'elsewhere' and nothing-planned",
     !away.some((r) => r.shift === null))

  // ── through the rendered page ─────────────────────────────────────────
  const html = await (await fetch(BASE + "/shifts", { headers: { cookie } })).text()
  ok("the roster page renders for a KA", html.includes("Roster"), `${html.length} bytes`)
  ok("…and never prints Siam Discovery anywhere on it",
     !html.includes("Siam Discovery"),
     "the name is withheld in SQL, so it cannot reach the markup")
  ok("…while the shop they DO work at is on the page",
     html.includes("Talat Noi"), "named, greyed, marked ELSEWHERE")

  // ── which shop it opens on ────────────────────────────────────────────
  const { data: pick } = await sb.rpc("roster_default_branch")
  const { rows: [picked] } = await db.query(
    `select b.name, b.active, b.has_staff,
            (select count(distinct w.staff_id) from work_schedules w
              where w.branch_id = b.id and w.date between $2 and $3 and w.shift <> 'off') n
       from branches b where b.id = $1`, [pick, wk.a, wk.b])
  ok("it opens on a trading, staffed shop with people rostered",
     !!picked && picked.active && picked.has_staff && Number(picked.n) > 0,
     picked ? `${picked.name} — ${picked.n} rostered` : "nothing chosen")

  const { rows: [empty] } = await db.query(
    `select name from branches where active and not has_staff order by name limit 1`)
  ok("…and never on a shop with nobody in it",
     !picked || picked.name !== empty?.name,
     `not ${empty?.name ?? "(none exist)"}`)

} finally {
  await db.query(`select set_config('request.jwt.claims', '', false)`).catch(() => {})
  await db.end()
}

console.log(`\n${fail === 0 ? "all passed" : "FAILURES"} — ${pass} passed, ${fail} failed\n`)
process.exit(fail === 0 ? 0 : 1)
