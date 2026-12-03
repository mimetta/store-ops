import { createClient } from "@/lib/supabase/server"
import { resolveScope, currentProfile, NO_BILLS_ACCESS } from "@/lib/records"
import { can } from "@/lib/permissions"
import { NoRows } from "@/components/records/shared"
import { bangkokToday } from "@/lib/day"
import DayClient, { type NpdProduct, type KeyedLine } from "./DayClient"

/**
 * Key in the day — for a shop with no AdaPOS file.
 *
 * ── ONE PLACE, NOT THREE ──────────────────────────────────────────────────
 *
 * Five shops have no till of ours. Their KAs were keying the money on Daily
 * sales and the units on Sales by product, two screens apart, at the end of
 * a shift. This is the one page: what the shop took, how many sales, and
 * what each new product did.
 *
 * ── WHAT IT WRITES, AND WHY THAT MATTERS ──────────────────────────────────
 *
 * The money goes to `daily_sales_value` — the SAME row the Daily sales
 * money card wrote. Commission reads that table in preference to units x
 * price, so a figure keyed here and the same figure keyed on the old screen
 * are indistinguishable to it. That is the requirement met by construction,
 * not by care.
 *
 * ── WHAT WAS KEYED BEFORE IS STILL HERE ───────────────────────────────────
 *
 * Nothing is migrated and nothing is hidden. A day already keyed shows its
 * figures in the form, and the all-units postings made on the old Sales by
 * product screen are listed underneath as what they are — a different fact,
 * kept, not folded into the new one.
 */
export default async function KeyInTheDayPage({ searchParams }: {
  searchParams: { branch?: string; date?: string }
}) {
  const profile = await currentProfile()
  // `bills` to READ the page; `sales.manual` to key. Checked here so the
  // capability is legible in the page itself, which is also what check:nav
  // reads.
  if (!can(profile, "bills")) {
    return (
      <div className="empty">
        <p className="empty-title">{NO_BILLS_ACCESS.title}</p>
        <p className="empty-hint">{NO_BILLS_ACCESS.hint}</p>
      </div>
    )
  }

  const scope = await resolveScope(searchParams)
  if (!scope) return <NoRows title="Key in the day" what="No shops to show." />

  const today = bangkokToday()
  const date = searchParams.date && searchParams.date <= today ? searchParams.date : today
  const supabase = createClient()

  // Only shops with no AdaPOS file. The others take their day from the
  // import and keying it here would be a second answer free to drift —
  // `save_keyed_sales_day` refuses them outright, so the picker must not
  // offer them in the first place.
  const keyedShops = scope.branches.filter((b) => !b.posExport)
  const posShops = scope.branches.filter((b) => b.posExport)
  if (keyedShops.length === 0) {
    return (
      <NoRows
        title="Key in the day"
        what={
          "Every shop you work at has an AdaPOS file, so its day comes from " +
          "the import rather than being keyed. This page is for the shops " +
          "that have no till of ours."
        }
      />
    )
  }
  // The scope may have landed on a POS shop (it prefers your home shop).
  // Fall back to the first keyed shop rather than showing a picker whose
  // selection is not in it.
  const branchId = keyedShops.some((b) => b.id === scope.branchId)
    ? scope.branchId : keyedShops[0].id
  const branchName = keyedShops.find((b) => b.id === branchId)!.name

  const [{ data: money }, { data: npdRows }, { data: split }, { data: npdProducts }, { data: postings }] =
    await Promise.all([
      supabase.from("daily_sales_value")
        .select("total_sales, vip_sales, total_bills")
        .eq("branch_id", branchId).eq("entry_date", date).maybeSingle(),
      supabase.from("npd_daily_sales")
        .select("product_id, units_sold, sales_amount, products(sku, name)")
        .eq("branch_id", branchId).eq("entry_date", date),
      supabase.from("bill_nationalities")
        .select("bills").eq("branch_id", branchId).eq("entry_date", date),
      // A new product is one somebody MARKED as new. There is no rule here
      // deriving it from a created_at date: "new" is a decision about how a
      // product is being sold, not a fact about when its row was written.
      // rows: bounded — only products MARKED as new, which is a handful by design
      supabase.from("products")
        .select("id, sku, name, selling_price")
        .not("npd_start_date", "is", null).eq("active", true).order("name"),
      // What the old Sales by product screen recorded for this day. Shown,
      // never merged: all-units and NPD-only are different facts.
      supabase.from("sales_postings")
        .select("id, sale_date, sales_posting_lines(units_sold, products(sku, name))")
        .eq("branch_id", branchId).eq("sale_date", date),
    ])

  const m = money as { total_sales: number; vip_sales: number; total_bills: number | null } | null

  const keyed: KeyedLine[] = ((npdRows ?? []) as unknown as {
    product_id: string; units_sold: number; sales_amount: number
    products: { sku: string; name: string } | null
  }[]).map((r) => ({
    productId: r.product_id,
    sku: r.products?.sku ?? "",
    name: r.products?.name ?? "",
    unitsSold: r.units_sold,
    salesAmount: Number(r.sales_amount),
  }))

  const splitBills = ((split ?? []) as { bills: number }[])
    .reduce((a, r) => a + r.bills, 0)

  const earlierUnits = ((postings ?? []) as unknown as {
    sales_posting_lines: { units_sold: number; products: { sku: string; name: string } | null }[]
  }[]).flatMap((p) => p.sales_posting_lines ?? []).map((l) => ({
    name: l.products?.name ?? l.products?.sku ?? "—",
    units: l.units_sold,
  }))

  return (
    <DayClient
      branches={keyedShops.map((b) => ({ id: b.id, name: b.name }))}
      // The shops NOT offered, so the picker can say why rather than
      // leaving somebody hunting for one that is missing.
      posShops={posShops.map((b) => b.name)}
      branchId={branchId}
      branchName={branchName}
      date={date}
      today={today}
      mayKey={can(profile, "sales.manual")}
      existingTotal={m ? Number(m.total_sales) : null}
      existingVip={m ? Number(m.vip_sales) : null}
      existingBills={m?.total_bills ?? null}
      splitBills={splitBills}
      npdProducts={(npdProducts ?? []) as NpdProduct[]}
      keyed={keyed}
      earlierUnits={earlierUnits}
    />
  )
}
