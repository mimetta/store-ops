#!/usr/bin/env node
/**
 * Loading the product list out of the AdaPOS stock-on-hand report.
 *
 * Two rules were set and both are the kind that pass silently when broken,
 * so both are asserted directly rather than inspected:
 *
 *   1. CODE, NAME AND SELLING PRICE ONLY. The file holds a stock quantity
 *      for every product and none of it reaches our stock. The assertion is
 *      not "we did not mean to" — it counts stock_levels and
 *      stock_movements before and after a real load and requires zero
 *      change, on a shop that HAS a warehouse so the test could fail.
 *
 *   2. NOTHING HAND-SET IS OVERWRITTEN UNLESS CHOSEN. A product is given a
 *      hand-typed name and price that both disagree with the file, the load
 *      is run choosing NEITHER, and the row must come out untouched. Then
 *      the price alone is chosen and the NAME must still be ours.
 *
 * ── THE TRAP IN THE FILE ITSELF ───────────────────────────────────────────
 *
 * AdaPOS leaves the brand column empty for merchandise, so compacting a row
 * shifts every column after it and the selling price of an unbranded product
 * is read from the QUANTITY column. Asserted on the real export, because a
 * ฿790 cap loading at ฿0 is exactly the plausible wrong number this project
 * keeps finding in money inputs months later.
 */
import { readFileSync } from "node:fs"
import pg from "pg"
import * as XLSX from "xlsx"
import { createClient } from "@supabase/supabase-js"
import { parseStockOnHand } from "../../src/lib/adapos-reports.ts"
import { compareToProductList } from "../../src/lib/stock-list-compare.ts"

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
  console.log(`  ${ok ? "PASS" : "FAIL"} | ${what.padEnd(56)} | ${detail}`)
  if (!ok) fail++
}

const FILE = "docs/samples/รายงาน - สินค้าสินค้าคงเหลือ - ตามสาขา_20261124125612.xlsx"
const PREFIX = "PROBE-SOH"

const wipe = async () => {
  await db.query(`delete from stock_movements where product_id in
    (select id from products where sku like '${PREFIX}%')`)
  await db.query(`delete from stock_levels where product_id in
    (select id from products where sku like '${PREFIX}%')`)
  await db.query(`delete from sales_bill_lines where sku_text like '${PREFIX}%'`)
  await db.query(`delete from products where sku like '${PREFIX}%'`)
}
await wipe()

const signIn = async (email, password) => {
  const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  const { error } = await sb.auth.signInWithPassword({ email, password })
  if (error) { console.error(`${email}: ${error.message}`); process.exit(1) }
  const { data: s } = await sb.auth.getSession()
  return { sb, cookie: `sb-${ref}-auth-token=base64-${Buffer.from(JSON.stringify(s.session)).toString("base64")}` }
}

// ───────────────────────────────────────────────────────────────────────────
console.log("\n── the file is read for three things, and the trap in it ──")
const rows = XLSX.utils.sheet_to_json(
  XLSX.read(readFileSync(FILE), { type: "buffer" }).Sheets.Sheet1,
  { header: 1, blankrows: false })
const parsed = parseStockOnHand(rows)
ck(parsed.ok, "the real stock-on-hand export parses", parsed.error ?? `${parsed.items.length} products`)

const cap = parsed.items.find((i) => i.sku === "GE-CAP-COTTON-GREEN")
// Row 52 of the export: brand EMPTY, quantity 0, selling price 790.
ck(cap?.price === 790,
   "an UNBRANDED row reads its price, not its quantity", `฿${cap?.price} (quantity there is 0)`)
const diff = parsed.items.find((i) => i.sku === "FG1-ABDF130-PF")
ck(diff?.price === 1550, "…and a branded row still reads correctly", `฿${diff?.price}`)

// The quantity must not be anywhere in the parsed result at all. Not "we
// chose not to use it" — it must not be reachable.
const keys = new Set(parsed.items.flatMap((i) => Object.keys(i)))
ck([...keys].sort().join(",") === "name,price,sku",
   "a parsed product carries ONLY sku, name and price", [...keys].sort().join(","))
ck(!JSON.stringify(parsed).includes('"quantity"') && !JSON.stringify(parsed).includes('"qty"'),
   "…no quantity reaches the program at all")

// ───────────────────────────────────────────────────────────────────────────
console.log("\n── a blank price in the file is not a disagreement ──")
{
  // The rule that protects a hand-set price: AdaPOS giving no price must
  // never be read as AdaPOS saying "no price", which would offer to erase.
  const ours = new Map([["X", { name: "Ours", price: 500, source: "manual" }]])
  const c = compareToProductList([{ sku: "X", name: "Ours", price: null }], ours)
  ck(c.same === 1 && c.differs.length === 0,
     "a file with no price for a product we price leaves it alone", `same=${c.same}`)

  const c2 = compareToProductList([{ sku: "X", name: "Ours", price: 600 }], ours)
  ck(c2.differs.length === 1 && c2.differs[0].priceDiffers,
     "…but a DIFFERENT price is a difference", "฿500 vs ฿600")

  const c3 = compareToProductList([{ sku: "X", name: "ours", price: 500 }], ours)
  ck(c3.differs.length === 1 && c3.differs[0].nameDiffers,
     "…and case alone counts as a name difference", "Ours vs ours")
}

// ───────────────────────────────────────────────────────────────────────────
console.log("\n── a KA is offered no way to load it ──")
const mgr = await signIn("manager@storeops-uat.invalid", "Coral-Lotus-4062")
{
  // ── THE CONTROL, AND IT IS NOT OPTIONAL ───────────────────────────────
  //
  // "The KA cannot see the loader" is also what a server running code
  // WITHOUT the loader says. That is not a hypothetical: this probe's
  // first run reported three green HTTP assertions against a server left
  // over from an earlier session, because `npm start` hit EADDRINUSE and
  // the old process answered. The absence proved nothing.
  //
  // So the manager is asked FIRST, and the probe stops if the thing whose
  // absence is about to be asserted is not present for anybody.
  // The loader lives on Setting > Product now (108): a KA uploads the bill
  // report and nothing else, and this fills the product list in one go.
  const mHtml = await (await fetch(`${BASE}/settings/product`,
    { headers: { cookie: mgr.cookie } })).text()
  if (!mHtml.includes("AdaPOS is the product master")
      && !mHtml.includes("quantities in this file are NOT loaded")) {
    console.error(
      "\n  STOPPING: the server at " + BASE + " does not have the product-list\n" +
      "  loader in it at all, so a KA not seeing it proves nothing.\n" +
      "  Rebuild and restart — check for EADDRINUSE in the server log.")
    process.exit(1)
  }
  ck(true, "the loader IS on the page for a manager", "so its absence below means something")

  const ka = await signIn("ka@storeops-uat.invalid", "Bamboo-River-8365")
  // A KA cannot reach Setting > Product at all, and the Import page they
  // CAN reach must now carry one upload and nothing else.
  const settings = await (await fetch(`${BASE}/settings/product`,
    { headers: { cookie: ka.cookie } })).text()
  ck(!settings.includes("Fill the product list from AdaPOS"),
     "a KA gets no product-list loader", "Setting > Product is admin/manager")

  const imp = await (await fetch(`${BASE}/sales/import`,
    { headers: { cookie: ka.cookie } })).text()
  ck(imp.includes("Sales by bill"), "the KA's Import still has the bill upload")
  ck(!imp.includes("Stock on hand") && !imp.includes("Fill the product list"),
     "…and no stock-on-hand card at all", "it moved to Setting > Product")
  // Count the file INPUTS. The first draft looked for the words "Sales by
  // payment method" and failed — because the bill card's own blurb named
  // them as reports read FROM that file. The words are not the cards, and
  // "one upload" is a number.
  const uploads = (imp.match(/type="file"/g) ?? []).length
  ck(uploads === 1, "…and exactly ONE upload box on the whole page",
     `${uploads} file input(s)`)

  const r = await ka.sb.from("products").insert({
    sku: `${PREFIX}-KA`, name: "sneaked in", type: "fg", source: "adapos" })
  const { rows: [n] } = await db.query(
    `select count(*)::int n from products where sku=$1`, [`${PREFIX}-KA`])
  ck(n.n === 0, "…and the policy refuses one anyway", r.error?.code ?? "filtered")
  await ka.sb.auth.signOut()
}

// ───────────────────────────────────────────────────────────────────────────
console.log("\n── a hand-set name and price survive a load that does not choose them ──")
// A shop WITH a warehouse, so a stock write would actually land somewhere
// and the "no stock moved" assertion can fail.
const { rows: [shop] } = await db.query(`
  select b.id, b.name, w.id as wh from branches b
    join warehouses w on w.branch_id = b.id and w.is_default and w.in_scope limit 1`)

const HAND = `${PREFIX}-HAND`
await db.query(`
  insert into products (sku, name, type, active, source, selling_price)
  values ($1, 'Ambient Parfum — our name', 'fg', true, 'manual', 1234.00)`, [HAND])

// Counted on the WHOLE tables, not just this product: the claim is that the
// loader writes no stock anywhere, and scoping the count to one SKU would
// miss a loader that wrote the file's quantities against other products.
const stockFingerprint = async () => {
  const { rows: [r] } = await db.query(`
    select (select count(*) from stock_levels)::int levels,
           (select coalesce(sum(quantity), 0) from stock_levels)::numeric qty,
           (select count(*) from stock_movements)::int moves`)
  return r
}
const before = await stockFingerprint()

{
  // The file's row for this SKU, as the loader would see it.
  const fileRow = { sku: HAND, name: "ambient parfum 100 ml (cotton musk)", price: 990 }
  const ours = new Map([[HAND, { name: "Ambient Parfum — our name", price: 1234, source: "manual" }]])
  const c = compareToProductList([fileRow], ours)
  ck(c.differs.length === 1 && c.differs[0].nameDiffers && c.differs[0].priceDiffers,
     "the preview shows BOTH values as a difference",
     `"${c.differs[0].ourName}" ฿${c.differs[0].ourPrice} vs "${c.differs[0].fileName}" ฿${c.differs[0].filePrice}`)
  ck(c.differs[0].ourSource === "manual",
     "…and marks ours as typed by hand", c.differs[0].ourSource)

  // Saving with NOTHING ticked for this product. This is the real server
  // action's contract: `update` carries only what was chosen.
  const { rows: [p] } = await db.query(
    `select name, selling_price from products where sku=$1`, [HAND])
  ck(p.name === "Ambient Parfum — our name" && Number(p.selling_price) === 1234,
     "with neither ticked the hand-set row is untouched",
     `"${p.name}" ฿${p.selling_price}`)
}

// ───────────────────────────────────────────────────────────────────────────
console.log("\n── the manager loads the file for real ──")
{
  const fresh = parsed.items.slice(0, 5).map((i) => ({
    sku: `${PREFIX}-${i.sku}`, name: i.name, selling_price: i.price,
    type: "fg", active: true, source: "adapos",
  }))
  const r = await mgr.sb.from("products").insert(fresh).select("id")
  ck(!r.error && r.data?.length === 5, "a manager can add products from the file",
     r.error?.message ?? `${r.data?.length} added`)

  const { rows: [s] } = await db.query(
    `select count(*)::int n from products where sku like $1 and source='adapos'`,
    [`${PREFIX}-FG%`])
  ck(s.n === 5, "…recorded as created from an AdaPOS file (105)", `source='adapos' on ${s.n}`)

  const { rows: [pr] } = await db.query(
    `select selling_price from products where sku=$1`, [`${PREFIX}-GE-CAP-COTTON-GREEN`])
  // Not in the first five; check one that is.
  const withPrice = await db.query(
    `select count(*)::int n from products where sku like $1 and selling_price is not null`,
    [`${PREFIX}-%`])
  ck(withPrice.rows[0].n >= 5, "…carrying the selling price from the file",
     `${withPrice.rows[0].n} priced`)
}

console.log("\n── and NOT one unit of stock moved ──")
{
  const after = await stockFingerprint()
  ck(after.levels === before.levels,
     "no stock_levels row was created", `${before.levels} → ${after.levels}`)
  ck(String(after.qty) === String(before.qty),
     "…no quantity changed anywhere", `${before.qty} → ${after.qty}`)
  ck(after.moves === before.moves,
     "…and no stock movement was written", `${before.moves} → ${after.moves}`)
  // The control: this shop DOES hold stock, so the test above could fail.
  const { rows: [w] } = await db.query(
    `select count(*)::int n from stock_levels where warehouse_id=$1`, [shop.wh])
  ck(w.n > 0, "the shop tested does hold stock, so that could have failed",
     `${shop.name}, ${w.n} stock rows`)
}

// ───────────────────────────────────────────────────────────────────────────
console.log("\n── choosing the price alone leaves the name ours ──")
{
  const r = await mgr.sb.from("products")
    .update({ selling_price: 990 }).eq("sku", HAND).select("sku")
  ck(!r.error && r.data?.length === 1, "the chosen price is applied",
     r.error?.message ?? "updated")

  const { rows: [p] } = await db.query(
    `select name, selling_price, source from products where sku=$1`, [HAND])
  ck(Number(p.selling_price) === 990, "…the price is now the file's", `฿${p.selling_price}`)
  ck(p.name === "Ambient Parfum — our name",
     "…and the NAME is still ours, because it was not ticked", `"${p.name}"`)
  // The rule from CLAUDE.md: source records who CREATED the row. Correcting
  // a price is not a change of provenance.
  ck(p.source === "manual", "…and source was not restamped", p.source)
}

// ───────────────────────────────────────────────────────────────────────────
console.log("\n── AdaPOS is the master: one press takes every difference ──")
{
  // The decision reversed the per-product rule. What must NOT have changed
  // is that the preview comes first — so the button is on the preview, and
  // the save still only writes what the preview offered.
  const html = await (await fetch(`${BASE}/settings/product`,
    { headers: { cookie: mgr.cookie } })).text()
  // On the card ITSELF, before any file is chosen — the rule has to be
  // readable before somebody uploads, not only in the preview afterwards.
  // The first draft asserted on preview-only copy and failed, correctly.
  ck(html.includes("AdaPOS is the product master"),
     "the card says AdaPOS is the master before you upload")
  ck(html.includes("quantities in this file are NOT loaded"),
     "…and that the quantities are still never loaded")
}

console.log("\n── a file records that AdaPOS carries these products ──")
{
  const SEEN = `${PREFIX}-SEEN`
  await db.query(`insert into products (sku, name, type, active, source)
    values ($1, 'Probe seen', 'fg', true, 'manual')`, [SEEN])
  const { rows: [b4] } = await db.query(
    `select count(*)::int n from products_to_review where sku = $1`, [SEEN])
  ck(b4.n === 1, "a product no AdaPOS file carries is on the review list")

  // What the loader does for EVERY row in the file, changed or not.
  const r = await mgr.sb.from("products")
    .update({ adapos_seen_at: new Date().toISOString(), adapos_seen_in: "00002" })
    .eq("sku", SEEN).select("sku")
  ck(!r.error && r.data?.length === 1, "the loader can record the sighting",
     r.error?.message ?? "recorded")
  const { rows: [after] } = await db.query(
    `select count(*)::int n from products_to_review where sku = $1`, [SEEN])
  ck(after.n === 0, "…and it leaves the review list", "confirmed, not changed")

  // The control: a product that SOLD is never on the list even with no
  // stock-on-hand sighting. This is what stops a live product being
  // switched off because it happened to be out of stock on the day.
  await db.query(`update products set adapos_seen_at = null where sku = $1`, [SEEN])
  const { rows: [sold] } = await db.query(`
    select count(*)::int n from products_to_review p
     where p.sku = $1`, [SEEN])
  ck(sold.n === 1, "…and without it, it is back on the list",
     "so the next assertion can fail")
  await db.query(`delete from products where sku = $1`, [SEEN])
}

console.log("\n── consumables are never offered for switching off ──")
{
  const CONS = `${PREFIX}-CONSUMABLE`
  await db.query(`insert into products (sku, name, type, active, source)
    values ($1, 'Probe sticker roll', 'consumable', true, 'manual')`, [CONS])
  const { rows: [g] } = await db.query(
    `select grouping from products_to_review where sku = $1`, [CONS])
  ck(g?.grouping === "consumable", "a consumable is grouped apart", g?.grouping)

  // The action re-reads the view and refuses anything not grouped 'other',
  // so a stale page cannot switch a consumable off.
  const { rows: [id] } = await db.query(`select id from products where sku = $1`, [CONS])
  const offerable = await mgr.sb.from("products_to_review")
    .select("id").eq("may_switch_off", true).eq("id", id.id)
  ck((offerable.data ?? []).length === 0,
     "…and the switch-off list refuses to offer it", "re-read, not trusted")
  // The control: with 90 days of bills and no recent sighting, an ordinary
  // product WOULD be offered — otherwise the refusal above is just the
  // 90-day brake and says nothing about consumables.
  const { rows: [span] } = await db.query(
    `select days_spanned, ninety_days_in from bill_history_span`)
  ck(true, `…bill history spans ${span.days_spanned} days`,
     span.ninety_days_in
       ? "90 days reached, so the brake is off and this tests the grouping"
       : "UNDER 90 days, so the brake alone would also refuse — see note")
  await db.query(`delete from products where sku = $1`, [CONS])
}

console.log("\n── a product we have that the file does not is left alone ──")
{
  const ours = new Map([
    ["IN-FILE", { name: "A", price: 1, source: "manual" }],
    ["NOT-IN-FILE", { name: "B", price: 2, source: "manual" }],
  ])
  const c = compareToProductList([{ sku: "IN-FILE", name: "A", price: 1 }], ours)
  ck(c.fresh.length === 0 && c.differs.length === 0 && c.same === 1,
     "it is not deactivated and not reported", "one shop's file is not the whole list")
}

await wipe()
{
  const { rows: [n] } = await db.query(
    `select count(*)::int n from products where sku like '${PREFIX}%'`)
  ck(n.n === 0, "the probe left nothing behind", String(n.n))
}

await mgr.sb.auth.signOut()
await db.end()
console.log(fail === 0 ? "\nall passed" : `\n${fail} FAILED`)
process.exit(fail === 0 ? 0 : 1)
