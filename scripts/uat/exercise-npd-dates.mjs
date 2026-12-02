#!/usr/bin/env node
/**
 * A new product with its own end date (step 3d).
 *
 * The risk in 110 is not the new column — it is the EXISTING marks. 088
 * computed `start + 3 months`; the backfill has to leave every current
 * launch meaning exactly what it meant this morning, because a product
 * that silently stops (or starts) being new moves NPD figures on reports
 * somebody has already read.
 *
 * So the probe marks a product the OLD way, records what the reports say,
 * and requires the same answers from the new stored-end path.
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

let fail = 0
const ck = (ok, what, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"} | ${what.padEnd(56)} | ${detail}`)
  if (!ok) fail++
}

const wipe = () => db.query(`delete from products where sku like 'PROBE-NPD%'`)
await wipe()
const { rows: [actor] } = await db.query(`select id from profiles where portal_role is not null limit 1`)

console.log("\n── three months is an OFFER now, not the rule ──")
{
  // A launch of six weeks — inexpressible before 110.
  const { rows: [p] } = await db.query(`
    insert into products (sku, name, type, active, source,
                          npd_start_date, npd_end_date, npd_set_by, npd_set_at)
    values ('PROBE-NPD-SHORT', 'Probe short launch', 'fg', true, 'manual',
            business_today() - 10, business_today() + 32, $1, now())
    returning id, npd_start_date::text s, npd_end_date::text e`, [actor.id])
  ck(!!p, "a six-week launch saves", `${p.s} → ${p.e}`)

  const { rows: [q] } = await db.query(`
    select public.is_npd_on($1::date, $2::date, business_today()) now_,
           public.is_npd_on($1::date, $2::date, ($2::date)) on_end,
           public.is_npd_on($1::date, $2::date, ($1::date)) on_start,
           public.is_npd_on($1::date, $2::date, ($2::date) + 1) after`,
    [p.s, p.e])
  ck(q.now_ === true, "it is new today")
  ck(q.on_start === true, "…new ON the start date")
  ck(q.on_end === false, "…NOT new on the end date", "half-open, same as 088")
  ck(q.after === false, "…and not new after it")

  // The control: a 3-month window would still be new on day 40, so these
  // assertions can tell a stored end from a computed one.
  const { rows: [c] } = await db.query(
    `select public.is_npd_on($1::date, ($1::date) + 90, ($2::date) + 1) would_be`, [p.s, p.e])
  ck(c.would_be === true,
     "…where the old three-month rule WOULD still call it new",
     "so the stored end is what answered")
}

console.log("\n── both dates or neither ──")
{
  const bad = await db.query(
    `update products set npd_end_date = null where sku = 'PROBE-NPD-SHORT'`
  ).then(() => null).catch((e) => e.code)
  ck(bad === "23514", "a start with no end is refused by the database", bad ?? "ACCEPTED")

  const back = await db.query(
    `update products set npd_end_date = npd_start_date where sku = 'PROBE-NPD-SHORT'`
  ).then(() => null).catch((e) => e.code)
  ck(back === "23514", "…and an end on the start date is too", back ?? "ACCEPTED")
}

console.log("\n── an existing mark means what it meant this morning ──")
{
  // Exactly what 088 would have produced: a start, and the end it
  // resolved to. The backfill must agree with npd_window_end to the day.
  const { rows: [p] } = await db.query(`
    insert into products (sku, name, type, active, source,
                          npd_start_date, npd_end_date, npd_set_by, npd_set_at)
    values ('PROBE-NPD-LEGACY', 'Probe legacy mark', 'fg', true, 'manual',
            date '2026-10-01', public.npd_window_end(date '2026-10-01'), $1, now())
    returning npd_end_date::text e`, [actor.id])
  ck(p.e === "2027-01-01", "a legacy mark still ends three months on", p.e)

  const { rows: [agree] } = await db.query(`
    select count(*)::int n from products
     where npd_start_date is not null
       and npd_end_date <> public.npd_window_end(npd_start_date)
       and sku not like 'PROBE-NPD-SHORT'`)
  ck(agree.n === 0, "…and no existing mark was moved by the backfill",
     `${agree.n} differ`)
}

console.log("\n── the report reads the stored end ──")
{
  const { rows: [v] } = await db.query(`
    select pg_get_viewdef('public.sales_product_rows'::regclass, true) d`)
  ck(/is_npd_on/.test(v.d), "sales_product_rows calls is_npd_on")
  ck(!/was_npd_on|npd_window_end/.test(v.d),
     "…and neither of the helpers that derive the end")
  ck(/npd_end_date/.test(v.d), "…and reads npd_end_date for npd_ends_on")

  const { rows: [g] } = await db.query(`
    select to_regprocedure('public.was_npd_on(date,date)') is null gone`)
  ck(g.gone, "the superseded helper is gone, not left answering the old question")
}

await wipe()
{
  const { rows: [n] } = await db.query(
    `select count(*)::int n from products where sku like 'PROBE-NPD%'`)
  ck(n.n === 0, "the probe left nothing behind", String(n.n))
}

await db.end()
console.log(fail === 0 ? "\nall passed" : `\n${fail} FAILED`)
process.exit(fail === 0 ? 0 : 1)
