#!/usr/bin/env node
/**
 * Can a KA write to — or read — a shop they do not work at?
 *
 *   node scripts/uat/check-cross-shop-writes.mjs
 *
 * ── THE QUESTION THIS EXISTS TO ANSWER ───────────────────────────────────
 *
 * A day's cash was keyed against Central Chiang Mai, a shop the person does
 * not work at. The picker offering it is one bug. Whether the DATABASE
 * would have accepted the write is a different and much more serious one,
 * and a picker fix does not answer it: PostgREST is a public API and the
 * screen is not the only way in.
 *
 * So this signs in as a real KA and attempts, over HTTP, exactly what a
 * misdirected screen would send — to a shop outside their list.
 *
 * ── WHY EACH ATTEMPT HAS A CONTROL ───────────────────────────────────────
 *
 * "The write was refused" is also what a wrong table name, a missing
 * column or a bad enum value looks like. This project has already shipped
 * a probe that passed on `Could not find the table` and called it a
 * refusal. So every attempt here:
 *
 *   · asserts the sqlstate is 42501 — RLS saying no — and not merely that
 *     an error came back
 *   · is preceded by THE SAME WRITE to a shop the KA DOES work at, which
 *     must SUCCEED. If the in-scope write fails, the payload is wrong and
 *     the out-of-scope refusal proves nothing
 *
 * And for reads, three outcomes rather than two: a row that is hidden and a
 * row that does not exist are identical through PostgREST, so the owner
 * connection confirms the row IS there before the KA is asked for it.
 */
import { readFileSync } from "node:fs"
import { createClient } from "@supabase/supabase-js"
import pg from "pg"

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

const KA = "multishop-ink@storeops-uat.invalid"
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
const { data: signIn, error: signInError } =
  await sb.auth.signInWithPassword({ email: KA, password: "MultiShop!2026" })
if (signInError) {
  console.error(`cannot sign in as ${KA}: ${signInError.message}`)
  console.error("run `npm run seed:multi-shop` first")
  process.exit(2)
}
const kaId = signIn.user.id

// Where this KA works, and a shop where they do not.
const { data: mine } = await sb.rpc("my_branch_ids")
const inScope = mine.map((m) => m.branch_id)
const { rows: outRows } = await db.query(
  `select id, name from branches
    where active and not (id = any($1::uuid[])) order by name limit 1`, [inScope])
const outOfScope = outRows[0]
const { rows: inRows } = await db.query(
  "select id, name from branches where id = $1", [inScope[0]])
const home = inRows[0]

const written = []
async function cleanup() {
  for (const [table, id] of written) {
    await db.query(`delete from ${table} where id = $1`, [id])
  }
}

console.log(`\nAs ${KA.split("@")[0]} — works at ${inScope.length} shop(s)`)
console.log(`  in scope:     ${home.name}`)
console.log(`  OUT of scope: ${outOfScope.name}`)

// Read from the catalogue, not typed from memory: `nationalities.code` is
// a lowercase slug, and both "thai" and "Thailand" fail its foreign key.
// The first draft used "Thailand", the control write failed 23503, and the
// refusal beside it was left proving nothing.
const NATION = (await db.query(
  "select code from nationalities order by code limit 1")).rows[0].code

const day = (await db.query("select (business_today() - 9) as d")).rows[0].d
const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000)
  .toISOString().slice(0, 10)
const when = iso(day)

/** The four tables a key-in screen writes, with a payload that is VALID. */
const CASES = [
  { table: "pos_money_records", screen: "Cash",
    row: (b) => ({ branch_id: b, recorded_by: kaId, record_date: when, denom_100: 2 }) },
  { table: "shop_traffic", screen: "Traffic",
    row: (b) => ({ branch_id: b, date: when, nationality: NATION,
                   visitor_count: 4, submitted_by: kaId }) },
  { table: "bill_nationalities", screen: "Bill by country",
    row: (b) => ({ branch_id: b, entry_date: when, nationality: NATION,
                   bills: 3, recorded_by: kaId }) },
  { table: "daily_sales_value", screen: "Key in the day",
    row: (b) => ({ branch_id: b, entry_date: when, total_sales: 1234,
                   recorded_by: kaId }) },
]

try {
  for (const c of CASES) {
    console.log(`\n${c.screen} — ${c.table}`)

    // CONTROL FIRST. If this fails the payload is wrong, and the refusal
    // below would be PostgREST complaining about a column, not RLS.
    const ok = await sb.from(c.table).insert(c.row(home.id)).select("id").single()
    check(!ok.error, `control: the same write SUCCEEDS at ${home.name}`,
      ok.error ? `${ok.error.code} ${ok.error.message}` : "written")
    if (ok.data?.id) written.push([c.table, ok.data.id])

    const bad = await sb.from(c.table).insert(c.row(outOfScope.id)).select("id").single()
    // 42501 is row-level security saying no. Anything else — 42703 unknown
    // column, PGRST204 unknown table — means the request never reached a
    // policy, and reporting that as "refused" is how a hole stays open.
    check(bad.error?.code === "42501",
      `a write to ${outOfScope.name} is refused by RLS`,
      bad.error ? `${bad.error.code} ${bad.error.message.slice(0, 60)}` : "** IT WAS ACCEPTED **")
    if (bad.data?.id) written.push([c.table, bad.data.id])

    // An UPDATE aimed at another shop's existing row, in case INSERT is the
    // only thing anybody checked. 115 found the bare-UPDATE form escapes
    // SELECT policies; here the WITH CHECK is what has to hold.
    if (!ok.data?.id) {
      // Without the control row there is nothing to try to move, and
      // `.eq("id", null)` returns 22P02 — an invalid uuid, which is not a
      // refusal and must not be reported as one.
      check(false, `…MOVE not tested: no control row at ${home.name}`)
    } else {
      const moved = await sb.from(c.table)
        .update({ branch_id: outOfScope.id }).eq("id", ok.data.id).select("id")
      check(!moved.data?.length,
        `…and an existing row cannot be MOVED to ${outOfScope.name}`,
        moved.error ? `${moved.error.code}` : `${moved.data?.length ?? 0} row(s) moved`)
    }
  }

  // ── reading another shop's figures ───────────────────────────────────
  console.log("\nReading another shop's cash through this page")

  // Put a row at the out-of-scope shop on the OWNER connection, so "the KA
  // sees nothing" cannot be an artefact of there being nothing to see.
  const { rows: planted } = await db.query(
    `insert into pos_money_records (branch_id, record_date, denom_1000)
     values ($1, $2, 7)
     on conflict (branch_id, record_date) do update set denom_1000 = 7
     returning id, total_amount`, [outOfScope.id, when])
  written.push(["pos_money_records", planted[0].id])
  check(!!planted[0], `control: ${outOfScope.name} really does have a count`,
    `฿${planted[0].total_amount}`)

  const { data: seen } = await sb.from("pos_money_records")
    .select("id, branch_id, total_amount").eq("branch_id", outOfScope.id)
  check((seen ?? []).length === 0,
    "the KA cannot read that shop's drawer count",
    `${(seen ?? []).length} row(s)`)

  const { data: anyRow } = await sb.from("pos_money_records")
    .select("branch_id").limit(200)
  const strayShops = [...new Set((anyRow ?? []).map((r) => r.branch_id))]
    .filter((b) => !inScope.includes(b))
  check(strayShops.length === 0,
    "…nor any other shop's, with no filter at all",
    strayShops.length ? `LEAKED ${strayShops.length} shop(s)` : "only their own shops")

  // The view behind "How the day was paid", and the report under the form.
  const { data: mix } = await sb.from("branch_payment_mix")
    .select("branch_id").eq("branch_id", outOfScope.id)
  check((mix ?? []).length === 0,
    "…nor the till figures through branch_payment_mix",
    `${(mix ?? []).length} row(s)`)

  const { error: repErr } = await sb.rpc("cash_report", {
    p_branch: outOfScope.id, p_period: "day", p_buckets: 7 })
  check(repErr?.code === "P0001",
    "…nor the figures through cash_report",
    repErr ? repErr.message : "** IT ANSWERED **")

  const { error: mineErr } = await sb.rpc("cash_report", {
    p_branch: home.id, p_period: "day", p_buckets: 7 })
  check(!mineErr, `control: cash_report DOES answer for ${home.name}`,
    mineErr ? mineErr.message : "answered")
} finally {
  await cleanup()
  await db.end()
}

console.log(failed ? `\n${failed} FAILED` : "\nall passed")
process.exit(failed ? 1 : 0)
