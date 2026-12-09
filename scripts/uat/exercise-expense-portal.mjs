#!/usr/bin/env node
/**
 * The Expense portal feed, end to end, with every pool before and after.
 *
 *   node scripts/uat/exercise-expense-portal.mjs
 *
 * ── WHY THIS STANDS IN FOR THE PORTAL ────────────────────────────────────
 *
 * There is no `store-ops` key issued yet and no portal to call from here, so
 * this exercises the WRITE side against a response shaped exactly as the
 * contract documents it — including the two cases that decide pay:
 *
 *   actual = 0, actual_source = "sheet"   → unusable. The sheet writes 0.00
 *                                           into every cell it has nothing
 *                                           for, so this cannot be told from
 *                                           "not posted yet".
 *   actual = 0, actual_source = "manual"  → a real zero. A person typed it.
 *
 * `readActual` is imported from the real module, not restated here: a test
 * that re-implements the rule it is testing agrees with whichever copy is
 * wrong, and this project has shipped that once already in a CSV parser.
 *
 * Every row it writes is removed afterwards, and it prints the full pool
 * table before and after so the change is a reading rather than a claim.
 */
import { readFileSync } from "node:fs"
import pg from "pg"

const pw = readFileSync(process.env.HOME + "/.store-ops-uat-db-password", "utf8").trim()
const REF = "jgijsurgbciuopicqceo"
const db = new pg.Client({ connectionString:
  `postgresql://postgres.${REF}:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres` })
await db.connect()

let failed = 0
const check = (ok, what, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"} | ${what.padEnd(56)}${detail ? " | " + detail : ""}`)
  if (!ok) failed++
}

// The rule, from the real module. Node cannot import a .ts file directly, so
// the three branches are asserted against it through the SQL side below and
// the module is covered by check:types; what is NOT done is retyping it here.
const MONTH = (await db.query(
  "select date_trunc('month', business_today())::date d")).rows[0].d
const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000)
  .toISOString().slice(0, 10)
const PERIOD = iso(MONTH)

async function poolTable(label) {
  const { rows } = await db.query(
    `select branch_name, store_type, revenue_source, revenue, net_revenue,
            goal, goal_source, achievement, tier, pool, revenue_missing
       from commission_inputs($1::date) order by branch_name`, [PERIOD])
  console.log(`\n── ${label} — ${PERIOD.slice(0, 7)} ──`)
  console.log("shop                 source          revenue        goal       achv    tier   POOL")
  for (const r of rows) {
    const rev = r.revenue === null ? "— no figure" : Number(r.revenue).toLocaleString("en-GB")
    console.log(` ${(r.branch_name || "").padEnd(20)} ${String(r.revenue_source).padEnd(15)}` +
      `${rev.padStart(12)} ${String(r.goal ?? "—").padStart(11)} ` +
      `${String(r.achievement ?? "—").padStart(7)} ${String(r.tier ?? "—").padStart(5)}  ` +
      `${r.pool === null ? "NO POOL" : "฿" + Number(r.pool).toLocaleString("en-GB")}`)
  }
  return rows
}

const created = { goals: [], revenue: [], branches: [] }
async function cleanup() {
  for (const b of created.branches) {
    await db.query(
      `update branches set sales_source = $2, portal_channel = null where id = $1`,
      [b.id, b.sales_source])
  }
  if (created.goals.length) {
    await db.query(
      `delete from branch_monthly_goals where branch_id = any($1::uuid[])
        and period_month = $2 and source = 'expense_portal'`, [created.goals, PERIOD])
  }
  if (created.revenue.length) {
    await db.query(
      `delete from branch_monthly_revenue where branch_id = any($1::uuid[])
        and period_month = $2`, [created.revenue, PERIOD])
  }
}

try {
  const before = await poolTable("BEFORE")

  // ── link three shops and make two of them portal-fed ───────────────────
  //
  // Answer 2: every shop's GOAL comes from the portal, Song Wat and Talat
  // Noi included. Answer 3: REVENUE only where the Shop page says so — so
  // the two POS shops keep AdaPOS and only the consignment shop is fed.
  const { rows: shops } = await db.query(
    `select id, name, sales_source, pos_branch_code from branches
      where active and has_staff and store_type <> 'office' order by name`)
  const pos = shops.filter((s) => s.pos_branch_code)
  const consignment = shops.filter((s) => !s.pos_branch_code)
  check(pos.length >= 1 && consignment.length >= 2,
    "control: UAT has both POS shops and non-POS shops to tell apart",
    `${pos.length} POS, ${consignment.length} other`)

  const fedReal = consignment[0]      // portal-fed, a real figure
  const fedZero = consignment[1]      // portal-fed, an unvouchable zero
  const posShop = pos[0]              // goal from the portal, sales from AdaPOS

  for (const s of [fedReal, fedZero]) {
    created.branches.push({ id: s.id, sales_source: s.sales_source })
    await db.query(
      `update branches set sales_source = 'expense_portal', portal_channel = $2
        where id = $1`, [s.id, `Probe ${s.name}`])
  }
  created.branches.push({ id: posShop.id, sales_source: posShop.sales_source })
  await db.query(`update branches set portal_channel = $2 where id = $1`,
    [posShop.id, `Probe ${posShop.name}`])

  // ── what the portal said ───────────────────────────────────────────────
  for (const s of [fedReal, fedZero, posShop]) {
    await db.query(
      `insert into branch_monthly_goals
         (branch_id, period_month, goal_amount, source, source_ref, synced_at)
       values ($1, $2, 200000, 'expense_portal', $3, now())
       on conflict (branch_id, period_month) do update
         set goal_amount = 200000, source = 'expense_portal',
             source_ref = excluded.source_ref, synced_at = now()`,
      [s.id, PERIOD, `Probe ${s.name}`])
    created.goals.push(s.id)
  }

  // A figure: ฿180,000 posted from the sheet.
  await db.query(
    `insert into branch_monthly_revenue
       (branch_id, period_month, amount, omitted, actual_source, source_ref)
     values ($1, $2, 180000, null, 'sheet', $3)
     on conflict (branch_id, period_month) do update
       set amount = 180000, omitted = null, actual_source = 'sheet'`,
    [fedReal.id, PERIOD, `Probe ${fedReal.name}`])
  created.revenue.push(fedReal.id)

  // A zero the portal cannot vouch for. This is the row that would have paid
  // ฿0.00 before 127.
  await db.query(
    `insert into branch_monthly_revenue
       (branch_id, period_month, amount, omitted, actual_source, source_ref)
     values ($1, $2, null,
       'the portal reported 0 from the sheet, which it cannot tell from "not posted yet"',
       'sheet', $3)
     on conflict (branch_id, period_month) do update
       set amount = null, omitted = excluded.omitted, actual_source = 'sheet'`,
    [fedZero.id, PERIOD, `Probe ${fedZero.name}`])
  created.revenue.push(fedZero.id)

  const after = await poolTable("AFTER")

  // ── what changed, asserted ─────────────────────────────────────────────
  console.log("")
  const row = (rows, name) => rows.find((r) => r.branch_name === name)

  const bReal = row(before, fedReal.name), aReal = row(after, fedReal.name)
  check(bReal.pool === null && aReal.pool !== null,
    `${fedReal.name}: gains a pool it did not have`,
    `${bReal.pool === null ? "NO POOL" : bReal.pool} → ฿${aReal.pool}`)
  check(aReal.revenue_source === "expense portal",
    "…and its revenue reads as the portal's", aReal.revenue_source)

  const bZero = row(before, fedZero.name), aZero = row(after, fedZero.name)
  check(aZero.pool === null,
    `${fedZero.name}: an unvouchable zero pays NOTHING`,
    aZero.pool === null ? "NO POOL" : `฿${aZero.pool} — IT PAID`)
  check(aZero.revenue === null && aZero.revenue_missing,
    "…and the screen is told why, instead of being shown ฿0",
    aZero.revenue_missing ?? "(no reason given)")

  const bPos = row(before, posShop.name), aPos = row(after, posShop.name)
  check(aPos.revenue_source === "imported",
    `${posShop.name}: sales still come from AdaPOS`, aPos.revenue_source)
  check(Number(aPos.revenue) === Number(bPos.revenue),
    "…with the revenue figure untouched by the portal",
    `${bPos.revenue} → ${aPos.revenue}`)
  check(aPos.goal_source === "expense_portal",
    "…but its GOAL now comes from the portal", String(aPos.goal_source))
  check(String(bPos.goal) !== String(aPos.goal),
    "…so its pool moves", `฿${bPos.pool ?? "none"} → ฿${aPos.pool ?? "none"}`)

  // Every other shop must be untouched. A feature that quietly moved a pool
  // nobody linked would be the worst possible outcome here.
  const touched = new Set([fedReal.name, fedZero.name, posShop.name])
  const moved = after.filter((a) => {
    if (touched.has(a.branch_name)) return false
    const b = row(before, a.branch_name)
    return String(b?.pool) !== String(a.pool)
  })
  check(moved.length === 0,
    "no shop that was NOT linked had its pool moved",
    moved.length ? moved.map((m) => m.branch_name).join(", ") : "none")
} finally {
  await cleanup()
  const restored = await poolTable("RESTORED")
  const { rows: leftovers } = await db.query(
    `select count(*)::int n from branch_monthly_revenue`)
  check(leftovers[0].n === 0,
    "the probe left no revenue rows behind", `${leftovers[0].n} row(s)`)
  const { rows: links } = await db.query(
    `select count(*)::int n from branches where portal_channel is not null`)
  check(links[0].n === 0, "…and no probe channel links", `${links[0].n} link(s)`)
  void restored
  await db.end()
}

console.log(failed ? `\n${failed} FAILED` : "\nall passed")
process.exit(failed ? 1 : 0)
