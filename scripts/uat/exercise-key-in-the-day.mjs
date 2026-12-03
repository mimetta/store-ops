#!/usr/bin/env node
/**
 * One page for a shop with no till of ours.
 *
 * The requirement that carries risk is not the form — it is this:
 *
 *   **commission must read the same figures for what is already saved.**
 *
 * So the probe keys a day the OLD way (the money card's own call into
 * `save_daily_entry`), records every branch-month pool, keys an identical
 * day the NEW way, and requires the pools to be identical to the satang.
 * Identical INPUT through two paths must produce identical commission, or
 * the page has quietly moved money.
 *
 * ── THE VIP TRAP ──────────────────────────────────────────────────────────
 *
 * `daily_sales_value.vip_sales` is NOT NULL and this page has no VIP field.
 * Naming the column in the upsert would write 0 and silently erase a VIP
 * figure somebody had already recorded — and commission subtracts VIP from
 * the pool, so that is a real change to somebody's pay. Asserted directly.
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
  console.log(`  ${ok ? "PASS" : "FAIL"} | ${what.padEnd(58)} | ${detail}`)
  if (!ok) fail++
}

// ka2 is a long-standing UAT fixture and nothing in the repo records its
// password — the first draft "found" one by grepping, which matched the
// line this very file had just written. Circular, and it failed at the
// login. So the probe SETS the fixture password it is about to use,
// through the service role, rather than depending on a guess.
//
// UAT only: the refusal at the top of this file has already established
// which project this is.
const svc = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { autoRefreshToken: false, persistSession: false } })
const ensurePassword = async (email, password) => {
  const { data, error } = await svc.auth.admin.listUsers({ perPage: 1000 })
  if (error) { console.error(`cannot list users: ${error.message}`); process.exit(1) }
  const u = data.users.find((x) => x.email === email)
  if (!u) { console.error(`${email} does not exist on UAT`); process.exit(1) }
  const r = await svc.auth.admin.updateUserById(u.id, { password })
  if (r.error) { console.error(`cannot set ${email}: ${r.error.message}`); process.exit(1) }
}

const KA2_PW = "Probe-SiamDiscovery-2026"

const signIn = async (email, password) => {
  const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  const { error } = await sb.auth.signInWithPassword({ email, password })
  if (error) { console.error(`${email}: ${error.message}`); process.exit(1) }
  const { data: s } = await sb.auth.getSession()
  return { sb, cookie: `sb-${ref}-auth-token=base64-${Buffer.from(JSON.stringify(s.session)).toString("base64")}` }
}

// A shop with no AdaPOS file, and one with.
const { rows: [shop] } = await db.query(
  `select id, name from branches where active and pos_branch_code is null
     and store_type <> 'office' order by name limit 1`)
const { rows: [posShop] } = await db.query(
  `select id, name from branches where active and pos_branch_code is not null limit 1`)
const { rows: [d] } = await db.query(`select business_today()::text t`)
const DAY = d.t

const wipe = async () => {
  await db.query(`delete from npd_daily_sales where branch_id=$1 and entry_date=$2`, [shop.id, DAY])
  await db.query(`delete from daily_sales_value where branch_id=$1 and entry_date=$2`, [shop.id, DAY])
}
await wipe()

/** Every branch-month pool, as commission sees it. */
const pools = async () => {
  const { rows } = await db.query(`
    select branch_name, coalesce(revenue,0)::text revenue, coalesce(vip_revenue,0)::text vip,
           coalesce(net_revenue,0)::text net, coalesce(pool,0)::text pool, revenue_source
      from commission_inputs(date_trunc('month', business_today())::date)
     order by branch_name`)
  return rows
}
const sameAs = (a, b) => JSON.stringify(a) === JSON.stringify(b)

console.log("\n── the same day, keyed the OLD way and the NEW way ──")
const mgr = await signIn("manager@storeops-uat.invalid", "Coral-Lotus-4062")
{
  // OLD: what the Daily sales money card called.
  const old = await mgr.sb.rpc("save_daily_entry", {
    p_branch: shop.id, p_date: DAY, p_units: [], p_bills: [], p_traffic: [],
    p_acknowledge_existing: false, p_total_sales: 7350.5, p_vip_sales: 0,
  })
  ck(!old.error, "the old money card path saves", old.error?.message ?? "saved")
  const before = await pools()
  const mine = before.find((r) => r.branch_name === shop.name)
  ck(!!mine, "commission sees that shop", `${shop.name}: ฿${mine?.revenue}, ${mine?.revenue_source}`)

  await wipe()

  // NEW: the page's own call, same figure.
  const now = await mgr.sb.rpc("save_keyed_sales_day", {
    p_branch: shop.id, p_date: DAY, p_total_sales: 7350.5, p_total_bills: 31, p_npd: [],
  })
  ck(!now.error, "the new page saves the same figure", now.error?.message ?? "saved")
  const after = await pools()

  // THE ASSERTION. Every branch, every figure commission computes.
  ck(sameAs(before, after),
     "EVERY branch-month pool is identical through both paths",
     `${before.length} branches compared`)
  const an = after.find((r) => r.branch_name === shop.name)
  ck(an?.revenue === mine?.revenue && an?.net === mine?.net && an?.pool === mine?.pool,
     `…${shop.name} to the satang`,
     `revenue ฿${an?.revenue}, net ฿${an?.net}, pool ฿${an?.pool}`)
  // The control: the comparison must be capable of failing.
  ck(Number(mine?.revenue) === 7350.5,
     "the figure compared is the one keyed, not zero", `฿${mine?.revenue}`)
}

console.log("\n── VIP already recorded is not wiped by a page with no VIP field ──")
{
  await wipe()
  await db.query(`
    insert into daily_sales_value (branch_id, entry_date, total_sales, vip_sales, recorded_by)
    values ($1, $2, 9000, 2500, (select id from profiles limit 1))`, [shop.id, DAY])
  const vipBefore = await pools()
  const vb = vipBefore.find((r) => r.branch_name === shop.name)

  const r = await mgr.sb.rpc("save_keyed_sales_day", {
    p_branch: shop.id, p_date: DAY, p_total_sales: 9500, p_total_bills: 40, p_npd: [],
  })
  ck(!r.error, "the day is re-keyed", r.error?.message ?? "saved")
  const { rows: [row] } = await db.query(
    `select total_sales::text t, vip_sales::text v, total_bills b
       from daily_sales_value where branch_id=$1 and entry_date=$2`, [shop.id, DAY])
  ck(row.t === "9500.00", "the money is the new figure", `฿${row.t}`)
  ck(row.v === "2500.00", "…and the VIP figure SURVIVES", `฿${row.v} (was ฿2500)`)
  ck(row.b === 40, "…and how many sales is recorded", String(row.b))
  ck(Number(vb.vip) === 2500, "commission was deducting that VIP before", `฿${vb.vip}`)
  const vipAfter = await pools()
  const va = vipAfter.find((r) => r.branch_name === shop.name)
  ck(Number(va.vip) === 2500, "…and still is", `฿${va.vip}`)
}

console.log("\n── new products are part of the day, not on top of it ──")
{
  const { rows: [prod] } = await db.query(`select id, name from products where active limit 1`)
  // BOTH dates: 110 made products_npd_has_both_dates refuse a start with
  // no end, and this probe predates it. The constraint caught it.
  await db.query(`update products set npd_start_date = business_today(),
    npd_end_date = public.npd_window_end(business_today()),
    npd_set_by = (select id from profiles limit 1), npd_set_at = now() where id = $1`, [prod.id])

  const ok = await mgr.sb.rpc("save_keyed_sales_day", {
    p_branch: shop.id, p_date: DAY, p_total_sales: 9500, p_total_bills: 40,
    p_npd: [{ product_id: prod.id, units_sold: 4, sales_amount: 3960 }],
  })
  ck(!ok.error, "a new product line saves", ok.error?.message ?? "saved")

  const over = await mgr.sb.rpc("save_keyed_sales_day", {
    p_branch: shop.id, p_date: DAY, p_total_sales: 1000, p_total_bills: 40,
    p_npd: [{ product_id: prod.id, units_sold: 4, sales_amount: 3960 }],
  })
  ck(!!over.error, "…and more than the day is refused, in words",
     over.error?.message?.slice(0, 54) ?? "accepted!")

  // And it must NOT have reached commission: NPD is a subset, and
  // sales_posting_lines is what commission reads as "every unit sold".
  const { rows: [n] } = await db.query(
    `select count(*)::int n from sales_posting_lines l
       join sales_postings p on p.id = l.posting_id
      where p.branch_id = $1 and p.sale_date = $2`, [shop.id, DAY])
  ck(n.n === 0, "a new-product line is NOT written as units sold",
     "npd_daily_sales, not sales_posting_lines")

  await db.query(`update products set npd_start_date = null, npd_end_date = null,
    npd_set_by = null, npd_set_at = null where id = $1`, [prod.id])
}

console.log("\n── a shop WITH a till is refused ──")
{
  const r = await mgr.sb.rpc("save_keyed_sales_day", {
    p_branch: posShop.id, p_date: DAY, p_total_sales: 100, p_total_bills: 1, p_npd: [],
  })
  ck(!!r.error, `${posShop.name} cannot key its money here`,
     r.error?.message?.slice(0, 48) ?? "ACCEPTED!")
}

console.log("\n── a KA reaches it, and the old entries point here ──")
{
  // The control first: if the page is not in this build, every absence
  // below is meaningless. This cost a full probe run on the last feature.
  const mHtml = await (await fetch(`${BASE}/records/day?branch=${shop.id}`,
    { headers: { cookie: mgr.cookie } })).text()
  if (!mHtml.includes("Key in the day")) {
    console.error(`\n  STOPPING: ${BASE} does not have /records/day in it.`)
    process.exit(1)
  }
  ck(mHtml.includes("What the shop took"), "the takings field is on the page")
  ck(mHtml.includes("Total bills"), "…how many sales")
  ck(mHtml.includes("New products"), "…and the new-product section")

  // ka2 works at Siam Discovery, which has NO AdaPOS file. ka works at
  // Talat Noi, which has one.
  //
  // The first draft used `ka` with `?branch=<a no-POS shop>` and both
  // pointer assertions failed. The code was right and the test was wrong:
  // `resolveScope` narrows the picker to `my_branch_ids()`, so a branch
  // param naming a shop you do not work at is IGNORED and the page falls
  // back to your own. Asserting about a shop through the eyes of somebody
  // who does not work there tests nothing.
  await ensurePassword("ka2@storeops-uat.invalid", KA2_PW)
  const ka2 = await signIn("ka2@storeops-uat.invalid", KA2_PW)
  const nav = await (await fetch(`${BASE}/dashboard`, { headers: { cookie: ka2.cookie } })).text()
  // Count the LINK, not the words: "Key in the day" is also the page's own
  // heading, so includes() would pass on the page it is meant to be absent
  // from. Same trap as the Units sold nav test.
  const links = (nav.match(/href="\/records\/day"/g) ?? []).length
  ck(links >= 1, "a KA at a shop with no till has a link to it", `${links} link(s)`)

  const sales = await (await fetch(`${BASE}/records/sales`,
    { headers: { cookie: ka2.cookie } })).text()
  ck(sales.includes("keys its day in one place"),
     "Daily sales points at it instead of keying money")
  ck(!sales.includes('id="total"'), "…and its own money field is gone")

  const prods = await (await fetch(`${BASE}/records/products`,
    { headers: { cookie: ka2.cookie } })).text()
  ck(prods.includes("keys its day in one place"),
     "Sales by product points at it instead of keying units")

  const day = await (await fetch(`${BASE}/records/day`,
    { headers: { cookie: ka2.cookie } })).text()
  ck(day.includes("Siam Discovery"), "…and the page opens on THEIR shop",
     "not whichever shop sorts first")

  // THE DECISION, GUARDED. Shops with no AdaPOS file never give a VIP
  // discount, so this page has no VIP field and must not grow one. A note
  // in a document does not stop anybody; a failing test does.
  //
  // Matched on the input's id and aria-label rather than the word "VIP",
  // which legitimately appears in the sentence explaining that an existing
  // VIP figure is left alone.
  const vipFieldRe = /<input[^>]*\bid="vip"/i
  ck(!vipFieldRe.test(day) && !/aria-label="[^"]*VIP/i.test(day),
     "there is NO VIP field on the page, and must not be",
     "decided 2026-12-01: these shops do not give VIP discounts")
  // The control. "No VIP field" is also what a broken regex says, and what
  // a page that failed to render says. The SAME pattern shape is run
  // against the field that IS there, so the absence above means something.
  ck(/<input[^>]*\bid="total"/i.test(day),
     "…and the same test finds the takings field, so it can see fields",
     "the absence above is evidence, not a silent pass")
  await ka2.sb.auth.signOut()

  // THE CONTROL. A KA at a shop that HAS a till must not be offered the
  // form, and the pointer must not appear on their Daily sales either —
  // otherwise the two assertions above would pass for everybody and prove
  // nothing about the branch rule.
  const ka = await signIn("ka@storeops-uat.invalid", "Bamboo-River-8365")
  const posSales = await (await fetch(`${BASE}/records/sales`,
    { headers: { cookie: ka.cookie } })).text()
  ck(!posSales.includes("keys its day in one place"),
     "a shop WITH a till gets no such pointer", "Talat Noi")
  const posDay = await (await fetch(`${BASE}/records/day`,
    { headers: { cookie: ka.cookie } })).text()
  ck(posDay.includes("takes its day from the import")
     || posDay.includes("has an AdaPOS file"),
     "…and the page tells them their day comes from the import")
  await ka.sb.auth.signOut()
}

await wipe()
{
  const { rows: [n] } = await db.query(
    `select (select count(*) from npd_daily_sales where branch_id=$1 and entry_date=$2)
          + (select count(*) from daily_sales_value where branch_id=$1 and entry_date=$2) n`,
    [shop.id, DAY])
  ck(Number(n.n) === 0, "the probe left nothing behind", String(n.n))
}

await mgr.sb.auth.signOut()
await db.end()
console.log(fail === 0 ? "\nall passed" : `\n${fail} FAILED`)
process.exit(fail === 0 ? 0 : 1)
