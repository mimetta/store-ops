/**
 * Reading AdaPOS's payment and product reports. PURE — no database, no auth.
 *
 * Split out of the server action so it can be TESTED against the real
 * exports. A parser that only runs inside a server action can only be tested
 * through one, and `tests/adapos.test.ts` already records why fixtures are
 * not acceptable here: a fixture written from my own reading of the format
 * encodes the very understanding under test, and three details only showed
 * up in the real files.
 *
 * ── THE HOLE ──────────────────────────────────────────────────────────────
 *
 * AdaPOS leaves a hole where a column does not apply. Cash has no bank, so a
 * cash payment row is three cells where a card row is five; the product
 * report's sales-channel column is empty on every row, so twelve headers
 * arrive as eleven values. **Indexing by position reads a bank name as money
 * and a unit as a quantity** — measured, not feared: the first draft produced
 * NaN for every quantity and silently read 1,550 as a discount.
 *
 * So every row is COMPACTED first and the field count is asserted. A layout
 * change then fails loudly rather than quietly producing a number.
 */
import * as XLSX from "xlsx"

export interface ParsedReport {
  ok: boolean
  error?: string
  from?: string
  to?: string
  branchCode?: string | null
  /** Payment: by method. Product: by SKU. */
  byKey?: Map<string, { amount: number; units: number }>
  total?: number
  units?: number
  rows?: number
}

const compact = (r: unknown[]) =>
  r.filter((c) => c !== null && c !== undefined && c !== "")

const baht = (n: number) => Math.round(n * 100) / 100

export function sheetRows(buf: ArrayBuffer): unknown[][] {
  const wb = XLSX.read(buf, { type: "array" })
  return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],
    { header: 1, blankrows: false }) as unknown[][]
}

/** `จากวันที่ : 01/10/2026 ถึงวันที่ : 31/10/2026` → two ISO dates. */
export function readRange(rows: unknown[][]): { from: string; to: string } | null {
  for (const r of rows.slice(0, 12)) {
    for (const c of r) {
      if (typeof c !== "string" || !c.includes("\u0e08\u0e32\u0e01\u0e27\u0e31\u0e19\u0e17\u0e35\u0e48")) continue
      const d = [...c.matchAll(/(\d{2})\/(\d{2})\/(\d{4})/g)]
      if (d.length >= 2) {
        const iso = (m: RegExpMatchArray) => `${m[3]}-${m[2]}-${m[1]}`
        return { from: iso(d[0]), to: iso(d[1]) }
      }
    }
  }
  return null
}

/** `จากสาขา : สาขาตลาดน้อย (00003)` → `00003`. */
export function readBranchCode(rows: unknown[][]): string | null {
  for (const r of rows.slice(-6)) {
    for (const c of r) {
      if (typeof c === "string") {
        const m = /\((\d{5})\)/.exec(c)
        if (m) return m[1]
      }
    }
  }
  return null
}

export function parsePaymentReport(rows: unknown[][]): ParsedReport {
  const range = readRange(rows)
  if (!range) return { ok: false, error: "No date range on this file." }

  const h = rows.findIndex((r) =>
    r.some((c) => typeof c === "string" && c.includes("\u0e23\u0e27\u0e21\u0e0a\u0e33\u0e23\u0e30")))
  if (h < 0) return { ok: false, error: "This is not the payment report." }

  // The TOTAL is the LAST cell of a compacted row, never a fixed index.
  const body = rows.slice(h + 1).map(compact)
    .filter((r) => r.length >= 3 && typeof r[r.length - 1] === "number")
  if (!body.length) return { ok: false, error: "No payment rows in that file." }

  const byKey = new Map<string, { amount: number; units: number }>()
  for (const r of body) {
    const method = String(r[1]).trim()
    const cur = byKey.get(method) ?? { amount: 0, units: 0 }
    cur.amount += Number(r[r.length - 1])
    byKey.set(method, cur)
  }
  const total = baht([...byKey.values()].reduce((a, v) => a + v.amount, 0))
  return { ok: true, ...range, branchCode: readBranchCode(rows), byKey, total, rows: body.length }
}

export function parseProductReport(rows: unknown[][]): ParsedReport {
  const range = readRange(rows)
  if (!range) return { ok: false, error: "No date range on this file." }

  const h = rows.findIndex((r) =>
    r.some((c) => typeof c === "string" && c.includes("\u0e23\u0e2b\u0e31\u0e2a\u0e2a\u0e34\u0e19\u0e04\u0e49\u0e32")))
  if (h < 0) return { ok: false, error: "This is not the product report." }

  const body = rows.slice(h + 1).map(compact).filter((r) => /^\d{5}$/.test(String(r[0])))
  if (!body.length) return { ok: false, error: "No product rows in that file." }

  // branch code, branch name, sku, name, group, qty, unit, sales,
  // discount, average, total. Asserted so a layout change is loud.
  const odd = body.find((r) => r.length !== 11)
  if (odd) {
    return { ok: false, error:
      `A product row has ${odd.length} fields, not 11. The report's layout has changed; ` +
      `nothing was compared rather than compared wrongly.` }
  }

  const byKey = new Map<string, { amount: number; units: number }>()
  for (const r of body) {
    const sku = String(r[2]).trim()
    const cur = byKey.get(sku) ?? { amount: 0, units: 0 }
    cur.units += Number(r[5])
    cur.amount += Number(r[10])
    byKey.set(sku, cur)
  }
  const total = baht([...byKey.values()].reduce((a, v) => a + v.amount, 0))
  const units = [...byKey.values()].reduce((a, v) => a + v.units, 0)
  return { ok: true, ...range, branchCode: readBranchCode(rows), byKey, total, units, rows: body.length }
}

/* ───────────────────────────────────────────────────────────────────────────
 * Stock on hand — read for the PRODUCT LIST, never for the quantities.
 *
 * ── WHY THIS ONE DOES NOT COMPACT ─────────────────────────────────────────
 *
 * Every other parser here compacts the row and asserts the field count, and
 * the header above explains why. **This report is the case where that is
 * wrong**, and it is wrong in the direction that produces a number rather
 * than an error.
 *
 * The hole in the payment and product reports is in the same place on every
 * row — a column that does not apply to the report at all. Here the hole is
 * `ชื่อยี่ห้อ` (brand), which is filled for the Onest products and EMPTY for
 * the merchandise. So compacting gives 8 fields for a branded row and 7 for
 * an unbranded one, and a fixed index lands on a different column depending
 * on the row. Measured against the real export: index 6 is the selling price
 * on an Onest row and the QUANTITY on `GE-CAP-COTTON-GREEN`. Loading 0 as
 * the price of a ฿790 cap is exactly the silent, plausible wrong number this
 * project keeps finding in commission inputs.
 *
 * So the columns are found by their HEADER LABEL and read by that index on
 * every row. A renamed or missing column is then a refusal naming the label
 * it could not find, rather than a column quietly standing in for another.
 *
 * ── QUANTITIES ARE DELIBERATELY NOT RETURNED ──────────────────────────────
 *
 * The file holds `จำนวนคงเหลือ` and it is not parsed into the result. Our
 * stock comes from our own counts and movements; Warehouse is closed. A
 * loader that happened to carry AdaPOS's quantities in its return value is
 * one careless line away from writing them, so the number never enters the
 * program at all.
 */
export interface StockListItem {
  sku: string
  /** AdaPOS's name, trimmed. Never blank — a row without one is skipped. */
  name: string
  /** `ราคาขาย`. Null when the cell is empty, not a number, or ZERO —
   *  AdaPOS writes 0.00 where it has no price, and that is not free. */
  price: number | null
}

export interface StockListReport {
  ok: boolean
  error?: string
  branchCode?: string | null
  items?: StockListItem[]
  /** Rows that looked like products and could not be used, with the reason. */
  skipped?: { sku: string; why: string }[]
  /** A SKU the file gives two different names or prices for. */
  conflicts?: { sku: string; field: "name" | "price"; values: string[] }[]
}

/** The labels this report is required to have, and what we call them. */
const SOH_COLS = {
  sku: "รหัสสินค้า",      // รหัสสินค้า
  name: "ชื่อสินค้า",      // ชื่อสินค้า
  price: "ราคาขาย",                        // ราคาขาย
} as const

/** `จำนวนรวม` — the totals row at the foot, which is not a product. */
const SOH_TOTAL = "จำนวนรวม"

export function parseStockOnHand(rows: unknown[][]): StockListReport {
  // The header row is the one carrying the product-code label. Found by
  // content rather than at a fixed offset: the company address block above
  // it is four lines today and nothing promises it stays four.
  const h = rows.findIndex((r) =>
    r.some((c) => typeof c === "string" && c.trim() === SOH_COLS.sku))
  if (h < 0) {
    return { ok: false, error:
      "This is not the stock-on-hand report — no product-code column in it." }
  }

  const at: Record<keyof typeof SOH_COLS, number> = { sku: -1, name: -1, price: -1 }
  rows[h].forEach((c, i) => {
    if (typeof c !== "string") return
    const t = c.trim()
    for (const k of Object.keys(SOH_COLS) as (keyof typeof SOH_COLS)[]) {
      if (t === SOH_COLS[k] && at[k] < 0) at[k] = i
    }
  })
  const lost = (Object.keys(at) as (keyof typeof at)[]).filter((k) => at[k] < 0)
  if (lost.length) {
    return { ok: false, error:
      `The stock-on-hand report is missing ${lost.length} column` +
      `${lost.length > 1 ? "s" : ""}: ${lost.map((k) => SOH_COLS[k]).join(", ")}. ` +
      `Nothing was read rather than read from the wrong column.` }
  }

  // One entry per SKU, remembering every distinct name and price seen so a
  // file covering several branches cannot silently take the last one.
  const seen = new Map<string, { names: Set<string>; prices: Set<number>; blank: boolean }>()
  const skipped: { sku: string; why: string }[] = []

  for (const r of rows.slice(h + 1)) {
    const rawSku = r[at.sku]
    if (typeof rawSku !== "string") continue
    const sku = rawSku.trim()
    if (!sku || sku === SOH_TOTAL) continue

    const name = typeof r[at.name] === "string" ? (r[at.name] as string).trim() : ""
    const rawPrice = r[at.price]
    // ZERO IS NOT A PRICE. AdaPOS writes 0.00 in `ราคาขาย` where it has no
    // value, exactly as it does in the CSV, and the decision of 2026-12-02
    // applies to both: read it as not set. A stored 0 would drop the
    // product off `products_without_selling_price` while it still has no
    // price — answered-looking and wrong.
    const price = typeof rawPrice === "number" && Number.isFinite(rawPrice)
                  && rawPrice !== 0
      ? baht(rawPrice) : null

    if (!name) {
      // Two different things reach here and only one is a finding.
      //
      // The foot of the report carries `เงื่อนไขอื่นๆในรายงาน` and
      // `จากสาขา : …` in the code column with every other column empty.
      // Those are not products that failed; they are not products. Listing
      // them as skipped puts two permanent entries in front of somebody on
      // every single load, and a warning that is always there is a warning
      // nobody reads.
      //
      // A row carrying a PRICE and no name is a real product the file
      // cannot name, and that is worth saying.
      if (price !== null) {
        // A name must not be invented from the code — `FG1-ABPF100-B-CM`
        // as a product name looks deliberate.
        skipped.push({ sku, why: "the file gives no name for it" })
      }
      continue
    }

    const cur = seen.get(sku) ?? { names: new Set<string>(), prices: new Set<number>(), blank: false }
    cur.names.add(name)
    if (price === null) cur.blank = true
    else cur.prices.add(price)
    seen.set(sku, cur)
  }

  if (seen.size === 0) {
    return { ok: false, error: "No product rows in that file." }
  }

  const items: StockListItem[] = []
  const conflicts: { sku: string; field: "name" | "price"; values: string[] }[] = []
  for (const [sku, v] of seen) {
    if (v.names.size > 1) {
      conflicts.push({ sku, field: "name", values: [...v.names] })
      continue
    }
    if (v.prices.size > 1) {
      // Two branches, two prices, and nothing in the file says which is the
      // one we sell at. Taking either would be a guess that looks like data.
      conflicts.push({ sku, field: "price", values: [...v.prices].map(String) })
      continue
    }
    items.push({
      sku,
      name: [...v.names][0],
      price: v.prices.size === 1 ? [...v.prices][0] : null,
    })
  }

  items.sort((a, b) => a.sku.localeCompare(b.sku))
  return { ok: true, branchCode: readBranchCode(rows), items, skipped, conflicts }
}
