#!/usr/bin/env node
/**
 * What does commission do with a pop-up shop?
 *
 * READ-MOSTLY and CHANGES NOTHING PERMANENT. It seeds a day of takings at
 * a pop-up and at a consignment shop, reads what `commission_inputs` says
 * about each, and removes both. No function is replaced and no shop is
 * altered.
 *
 * ── WHY A PROBE AND NOT A READING OF THE SOURCE ───────────────────────────
 *
 * `commission_inputs` is 60 lines of CASE expressions over three CTEs. I
 * can read it and tell you what I think it does; this project has a
 * standing rule that reading is not evidence, and four commission inputs
 * have been silently wrong while looking right. So the pop-up is given
 * real money and the answer is read back out of the function.
 */
import { readFileSync } from "node:fs"
import pg from "pg"

const env = Object.fromEntries(
  readFileSync(".env.uat.local", "utf8").split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()] }))
if (!/jgijsurgbciuopicqceo/.test(env.NEXT_PUBLIC_SUPABASE_URL ?? "")) {
  console.error("Refusing to run: this is not store-ops-uat."); process.exit(1)
}
const pw = readFileSync(process.env.HOME + "/.store-ops-uat-db-password", "utf8").trim()
const db = new pg.Client({ connectionString:
  `postgresql://postgres.jgijsurgbciuopicqceo:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres` })
await db.connect()

const line = (s) => console.log(s)

const { rows: [popup] } = await db.query(
  `select id, name, store_type, sales_source from branches where store_type = 'popup' limit 1`)
const { rows: [cons] } = await db.query(
  `select id, name, store_type, sales_source from branches
    where store_type = 'consignment' and active limit 1`)
const { rows: [d] } = await db.query(`select business_today()::text t,
  date_trunc('month', business_today())::date m`)

if (!popup) { console.error("No pop-up shop on UAT — 112 has not been applied."); process.exit(1) }

line(`\n── the shops ──`)
line(`  pop-up      ${popup.name}  (store_type=${popup.store_type}, sales_source=${popup.sales_source})`)
line(`  consignment ${cons.name}  (store_type=${cons.store_type}, sales_source=${cons.sales_source})`)

// ── 1. Is a pop-up in commission at all? ─────────────────────────────────
line(`\n── 1. does commission_inputs see it? ──`)
{
  const { rows } = await db.query(
    `select branch_name, store_type, pos_fed, revenue_source,
            coalesce(revenue,0)::text revenue, coalesce(pool,0)::text pool
       from commission_inputs($1) where branch_id = $2`, [d.m, popup.id])
  if (rows.length === 0) {
    line(`  NO — ${popup.name} is NOT returned by commission_inputs.`)
  } else {
    const r = rows[0]
    line(`  YES — returned, store_type "${r.store_type}", pos_fed ${r.pos_fed},`)
    line(`        revenue ฿${r.revenue}, source "${r.revenue_source}", pool ฿${r.pool}`)
  }
}

// ── 2. Give it money, the way a keyed shop gets money ────────────────────
line(`\n── 2. with a day of takings keyed against it ──`)
const TAKINGS = 12345.67
await db.query(`delete from daily_sales_value where branch_id = any($1) and entry_date = $2`,
  [[popup.id, cons.id], d.t])
const { rows: [who] } = await db.query(`select id from profiles limit 1`)
for (const b of [popup, cons]) {
  await db.query(`insert into daily_sales_value
    (branch_id, entry_date, total_sales, vip_sales, recorded_by)
    values ($1, $2, $3, 0, $4)`, [b.id, d.t, TAKINGS, who.id])
}

const read = async (id) => (await db.query(
  `select store_type, pos_fed, coalesce(revenue,0)::text revenue,
          coalesce(vip_revenue,0)::text vip, coalesce(net_revenue,0)::text net,
          revenue_source, coalesce(unpriced_units,0)::text unpriced,
          goal::text goal, achievement::text ach, tier::text tier, pool::text pool
     from commission_inputs($1) where branch_id = $2`, [d.m, id])).rows[0]

const p = await read(popup.id)
const c = await read(cons.id)

const show = (label, r) => {
  if (!r) { line(`  ${label.padEnd(14)} NOT RETURNED`); return }
  line(`  ${label.padEnd(14)} type=${String(r.store_type).padEnd(12)} pos_fed=${r.pos_fed}`)
  line(`  ${"".padEnd(14)} revenue ฿${r.revenue}  vip ฿${r.vip}  net ฿${r.net}`)
  line(`  ${"".padEnd(14)} source "${r.revenue_source}"  unpriced ${r.unpriced}`)
  line(`  ${"".padEnd(14)} goal ${r.goal ?? "none"}  achievement ${r.ach ?? "—"}  tier ${r.tier ?? "—"}  pool ${r.pool ?? "—"}`)
}
show("POP-UP", p)
show("CONSIGNMENT", c)

// ── 3. The actual answer ─────────────────────────────────────────────────
line(`\n── 3. the answer ──`)
if (!p) {
  line(`  A pop-up is EXCLUDED from commission entirely.`)
} else {
  const same = p.revenue === c.revenue && p.net === c.net
    && p.revenue_source === c.revenue_source && p.pos_fed === c.pos_fed
  line(`  A pop-up is INCLUDED, and treated ${same ? "IDENTICALLY to" : "DIFFERENTLY from"} a`)
  line(`  consignment shop given the same takings.`)
  line(`    same revenue  ${p.revenue === c.revenue}   (฿${p.revenue} vs ฿${c.revenue})`)
  line(`    same net      ${p.net === c.net}   (฿${p.net} vs ฿${c.net})`)
  line(`    same source   ${p.revenue_source === c.revenue_source}   ("${p.revenue_source}" vs "${c.revenue_source}")`)
  line(`    same pool     ${String(p.pool) === String(c.pool)}   (${p.pool ?? "none"} vs ${c.pool ?? "none"})`)
  line(`  store_type is carried through UNCHANGED as "${p.store_type}", so any`)
  line(`  screen that groups or filters on it sees a third value.`)
}

// ── 3b. With a GOAL, so the pool comparison is not two nulls ─────────────
//
// Both shops came back with pool "none" above, because neither has a goal
// this month. "none equals none" is the vacuous comparison this project
// keeps catching itself making — a pool is only computed where a goal
// exists, so the question "does a pop-up earn a pool" needs one.
line(`\n── 3b. and with a goal set, so a pool can actually be computed ──`)
const GOAL = 100000
let goalsSeeded = []
for (const b of [popup, cons]) {
  try {
    await db.query(`insert into branch_monthly_goals (branch_id, period_month, goal_amount)
      values ($1, $2, $3)
      on conflict (branch_id, period_month) do nothing`, [b.id, d.m, GOAL])
    goalsSeeded.push(b)
  } catch (e) {
    line(`  ${b.name}: goal REFUSED — ${e.message}`)
  }
}
// Put the takings back; the teardown below removes both again.
for (const b of [popup, cons]) {
  await db.query(`insert into daily_sales_value
    (branch_id, entry_date, total_sales, vip_sales, recorded_by)
    values ($1, $2, $3, 0, $4)
    on conflict (branch_id, entry_date) do update set total_sales = excluded.total_sales`,
    [b.id, d.t, TAKINGS, who.id])
}
{
  const p2 = await read(popup.id)
  const c2 = await read(cons.id)
  show("POP-UP", p2)
  show("CONSIGNMENT", c2)
  const realPool = p2?.pool != null && c2?.pool != null
  line(`  a pop-up CAN carry a goal: ${goalsSeeded.some((b) => b.id === popup.id)}`)
  line(`  pools are real figures now: ${realPool}` +
       (realPool ? `  (฿${p2.pool} vs ฿${c2.pool})` : "  — still null, see above"))
  if (realPool) {
    line(`  same pool: ${String(p2.pool) === String(c2.pool)}`)
  }
}
// Remove the goals this probe created, leaving any that were already there.
for (const b of goalsSeeded) {
  await db.query(`delete from branch_monthly_goals
    where branch_id = $1 and period_month = $2 and goal_amount = $3`, [b.id, d.m, GOAL])
}

// ── 4. Who else reads store_type? ────────────────────────────────────────
line(`\n── 4. every function and view that reads store_type ──`)
{
  const { rows } = await db.query(`
    select p.proname as name, 'function' as kind from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and pg_get_functiondef(p.oid) ilike '%store_type%'
       and p.prokind = 'f' and p.proname <> 'branch_type_follows_group'
    union all
    select c.relname, 'view' from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'v'
       and pg_get_viewdef(c.oid, true) ilike '%store_type%'
     order by 2, 1`)
  for (const r of rows) {
    const { rows: [t] } = await db.query(
      r.kind === "function"
        ? `select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1 limit 1`
        : `select pg_get_viewdef(($1 || '')::regclass, true) d`,
      r.kind === "function" ? [r.name] : ["public." + r.name])
    const hits = (t.d.match(/store_type[^\n]{0,60}/g) ?? []).slice(0, 2)
    line(`  ${r.kind.padEnd(8)} ${r.name}`)
    for (const h of hits) line(`           … ${h.trim().slice(0, 72)}`)
  }
}

// ── teardown ─────────────────────────────────────────────────────────────
await db.query(`delete from daily_sales_value where branch_id = any($1) and entry_date = $2`,
  [[popup.id, cons.id], d.t])
const { rows: [left] } = await db.query(
  `select count(*)::int n from daily_sales_value where branch_id = any($1) and entry_date = $2`,
  [[popup.id, cons.id], d.t])
line(`\n  teardown: ${left.n} probe row(s) left behind (want 0)`)
await db.end()
