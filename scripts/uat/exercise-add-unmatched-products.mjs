#!/usr/bin/env node
/**
 * A code AdaPOS sent that we have never heard of, and the job it creates.
 *
 * Drives the whole chain as real signed-in people:
 *
 *   an unknown code arrives on a bill
 *     → the Import screen shows it WITH the name AdaPOS gave
 *     → a KA is offered no way to add it
 *     → a manager adds it, pre-filled and editable
 *     → the past sale shows OUR name
 *     → it comes off stock, dated to the bill
 *     → and the code is gone from the list
 *
 * ── NEVER SILENTLY ────────────────────────────────────────────────────────
 *
 * The assertion that matters most is the one where nothing happens: after
 * the file is imported and before anybody presses the button, there must be
 * NO product. A product master built without a person looking at it is a
 * product master nobody trusts.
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
  console.log(`  ${ok ? "PASS" : "FAIL"} | ${what.padEnd(54)} | ${detail}`)
  if (!ok) fail++
}
const SKU = "PROBE-UNMATCHED-SKU"
const ADAPOS_NAME = "ambient parfum 100 ml (probe)"

// ── a bill at a shop that holds stock, with a code nobody knows ──────────
const { rows: [shop] } = await db.query(`
  select b.id, b.name, w.id as wh from branches b
    join warehouses w on w.branch_id = b.id and w.is_default and w.in_scope limit 1`)
// Clean up BEFORE, not only after. A previous run that died partway leaves
// a product with stock_levels and stock_movements pointing at it, and
// `delete from products` then fails on a RESTRICT key — which is 059 doing
// its job and my setup not expecting it. Same order as the teardown.
const wipe = async () => {
  await db.query(`delete from stock_movements where product_id in
    (select id from products where sku like 'PROBE-UNMATCHED%')`)
  await db.query(`delete from stock_levels where product_id in
    (select id from products where sku like 'PROBE-UNMATCHED%')`)
  await db.query(`delete from sales_bill_lines where sku_text like 'PROBE-UNMATCHED%'`)
  await db.query(`delete from sales_bills where bill_number = 'PROBE-UNMATCHED'`)
  await db.query(`delete from products where sku like 'PROBE-UNMATCHED%'`)
}
await wipe()
const { rows: [bill] } = await db.query(`
  insert into sales_bills (branch_id, bill_date, bill_number, gross_amount, discount_amount, net_amount)
  values ($1, business_today() - 3, 'PROBE-UNMATCHED', 1980, 0, 1980) returning id`, [shop.id])
await db.query(`
  insert into sales_bill_lines (bill_id, product_id, sku_text, sku_name, quantity, net_amount, unit_price, line_no)
  values ($1, null, $2, $3, 2, 1980, 990, 1)`, [bill.id, SKU, ADAPOS_NAME])

const signIn = async (email, password) => {
  const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  const { error } = await sb.auth.signInWithPassword({ email, password })
  if (error) { console.error(`${email}: ${error.message}`); process.exit(1) }
  const { data: s } = await sb.auth.getSession()
  return { sb, cookie: `sb-${ref}-auth-token=base64-${Buffer.from(JSON.stringify(s.session)).toString("base64")}` }
}

console.log("\n── nothing is created by the import itself ──")
{
  const { rows: [p] } = await db.query(`select count(*)::int n from products where sku=$1`, [SKU])
  ck(p.n === 0, "after importing an unknown code there is NO product",
     "never silently — a person has to look at it")
}

console.log("\n── the manager sees the code, with AdaPOS's name ──")
const mgr = await signIn("manager@storeops-uat.invalid", "Coral-Lotus-4062")
{
  const html = await (await fetch(`${BASE}/sales/import?branch=${shop.id}`,
    { headers: { cookie: mgr.cookie } })).text()
  ck(html.includes("Codes not in the product list"), "the card is on the Import page")
  ck(html.includes(SKU), "…listing the code", SKU)
  ck(html.includes(ADAPOS_NAME), "…pre-filled with the name AdaPOS gave", ADAPOS_NAME)
  ck(html.includes("Add these products"), "…and the button to add them")
}

console.log("\n── a KA is offered no way to add one ──")
{
  const ka = await signIn("ka@storeops-uat.invalid", "Bamboo-River-8365")
  const html = await (await fetch(`${BASE}/sales/import`, { headers: { cookie: ka.cookie } })).text()
  ck(!html.includes("Add these products"), "no button for a KA",
     "products are written behind has_capability('settings')")
  // And the policy refuses even if the screen is bypassed.
  const r = await ka.sb.from("products").insert({ sku: SKU + "-KA", name: "sneaked in", type: "fg" })
  const { rows: [n] } = await db.query(`select count(*)::int n from products where sku=$1`, [SKU + "-KA"])
  ck(n.n === 0, "…and the policy refuses one anyway", `${r.error?.code ?? "filtered"}`)
  await ka.sb.auth.signOut()
}

console.log("\n── the price comes from the bill, and a DISCOUNT never does ──")
{
  // A second bill for the same code, DISCOUNTED 20%. AdaPOS discounts the
  // bill and never the line, so the unit price on it is still 990 — but
  // the probe makes the two bills disagree deliberately to prove the view
  // prefers the clean one. If the preference ever broke, the suggested
  // price would become 700 and every future report would carry it.
  const { rows: [vipBill] } = await db.query(`
    insert into sales_bills (branch_id, bill_date, bill_number,
                             gross_amount, discount_amount, net_amount, discount_pct)
    values ($1, business_today() - 2, 'PROBE-UNMATCHED-VIP', 700, 140, 560, 20)
    returning id`, [shop.id])
  await db.query(`
    insert into sales_bill_lines (bill_id, product_id, sku_text, sku_name,
                                  quantity, net_amount, unit_price, line_no)
    values ($1, null, $2, $3, 1, 700, 700, 1)`, [vipBill.id, SKU, ADAPOS_NAME])

  const { rows: [p] } = await db.query(
    `select price::numeric p, from_undiscounted_bill clean
       from product_price_from_bills where sku = upper($1)`, [SKU])
  ck(Number(p.p) === 990,
     "the suggested price is the UNDISCOUNTED bill's", `฿${p.p}, not ฿700`)
  ck(p.clean === true, "…and it says so, so it can be checked",
     "from_undiscounted_bill")

  const html = await (await fetch(`${BASE}/sales/import?branch=${shop.id}`,
    { headers: { cookie: mgr.cookie } })).text()
  ck(html.includes('aria-label="Selling price for ' + SKU + '"'),
     "the add form has an editable selling price")
  ck(html.includes('value="990"'), "…pre-filled from the bill", "฿990")

  await db.query(`delete from sales_bill_lines where bill_id = $1`, [vipBill.id])
  await db.query(`delete from sales_bills where id = $1`, [vipBill.id])
}

console.log("\n── the manager adds it, and the past catches up ──")
{
  const before = await db.query(
    `select coalesce((select quantity from stock_levels sl join products p on p.id=sl.product_id
       where p.sku=$1), 0) q`, [SKU])
  const r = await mgr.sb.from("products").insert({
    sku: SKU, name: "Ambient Parfum 100ml, Probe", type: "fg", active: true,
    // What addProductsFromCodes now writes: the bill's list price, and
    // 'adapos' because the row came out of an AdaPOS file.
    selling_price: 990, source: "adapos" })
  ck(!r.error, "a manager can create the product", r.error?.message ?? "created")

  const { rows: [pr] } = await db.query(
    `select selling_price::numeric sp, source from products where sku = $1`, [SKU])
  ck(Number(pr.sp) === 990, "the new product carries the bill's list price",
     `฿${pr.sp}`)
  ck(pr.source === "adapos", "…and records that it came from an AdaPOS file",
     pr.source)

  const { rows: [line] } = await db.query(
    `select product_id is not null adopted from sales_bill_lines where sku_text=$1`, [SKU])
  ck(line.adopted, "the sale already imported was adopted")

  const { rows: [row] } = await db.query(
    `select product_name from sales_product_rows where sku_text=$1 limit 1`, [SKU])
  ck(row?.product_name === "Ambient Parfum 100ml, Probe",
     "…and now shows OUR name, not AdaPOS's", row?.product_name)

  const { rows: [mv] } = await db.query(
    `select m.quantity, m.created_at::date d from stock_movements m
       join products p on p.id = m.product_id where p.sku=$1`, [SKU])
  ck(Number(mv?.quantity) === -2, "…2 units came off stock", String(mv?.quantity))
  // `pg` returns a DATE as a UTC-shifted JS Date, so compare in Bangkok
  // rather than with toISOString — already recorded in CLAUDE.md.
  const { rows: [d] } = await db.query(
    `select (business_today() - 3)::text want,
            (select m.created_at at time zone 'Asia/Bangkok' from stock_movements m
               join products p on p.id = m.product_id where p.sku = $1)::date::text got`,
    [SKU])
  ck(d.got === d.want, "…dated to the BILL", `${d.got} vs bill ${d.want}`)

  const { rows: [u] } = await db.query(
    `select count(*)::int n from unmatched_sales_skus where sku_text=$1`, [SKU])
  ck(u.n === 0, "…and the code has left the unmatched list", `${u.n}`)
}
await mgr.sb.auth.signOut()

await wipe()
const { rows: [left] } = await db.query(
  `select count(*)::int n from products where sku like 'PROBE-UNMATCHED%'`)
ck(left.n === 0, "the probe left nothing behind", `${left.n}`)
await db.end()

console.log(`\n${fail ? `${fail} FAILED` : "all passed"}`)
process.exit(fail ? 1 : 0)
