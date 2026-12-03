import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { readAll } from "@/lib/supabase/read-all"
import { can, branchScope } from "@/lib/permissions"
import type { Profile } from "@/types/database"
import type { NameDifference } from "./NameDifferences"
import ImportClient, { type ImportBranch, type PastImport } from "./ImportClient"
import type { DayMark } from "./Slots"
import type { UnmatchedCode } from "./Unmatched"

/**
 * Sales import.
 *
 * Two doors to the same room. A branch whose format we have seen before has
 * its mapping reused and goes straight to the preflight; a new one maps its
 * columns once and is then in the same position next month.
 */

export const dynamic = "force-dynamic"

export default async function SalesImportPage() {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect("/login")

  const { data: profileRow } = await supabase
    .from("profiles").select("*").eq("id", user.id).single()
  const profile = profileRow as Profile | null

  if (!can(profile, "sales.import")) {
    return (
      <div className="flex items-center justify-center h-64 text-muted flex-col gap-2">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <rect x="3" y="11" width="18" height="11" rx="2" />
          <path d="M7 11V7a5 5 0 0110 0v4" />
        </svg>
        <p className="text-sm max-w-sm text-center">You do not have access to sales import.</p>
      </div>
    )
  }

  const seesAll = branchScope(profile) === "all"

  const { data: branchRows } = await supabase
    .from("branches")
    .select("id, name, store_type, pos_export")
    .eq("active", true)
    .order("name")

  // rows: bounded — one saved column mapping per shop
  const { data: mappingRows } = await supabase
    .from("sales_import_mappings")
    .select("branch_id, format_label, updated_at")

  type BRow = { id: string; name: string; store_type: string; pos_export: boolean }
  const mapped = new Map(
    ((mappingRows ?? []) as { branch_id: string; format_label: string; updated_at: string }[])
      .map((m) => [m.branch_id, m])
  )

  // 102: a person may work at several shops, so "their branch" is a list.
  // `my_branch_ids` is the one definition of it; somebody who sees all
  // branches has no rows there and keeps the whole list.
  const { data: mineRows } = await supabase.rpc("my_branch_ids")
  const mine = (mineRows ?? []) as { branch_id: string; is_home: boolean }[]
  const myIds = new Set(mine.map((m) => m.branch_id))

  // store-type: NEGATED, so own_store, consignment, popup and anything
  // added later are all included. An office cannot import a sales file.
  // Whether a shop actually HAS a file is `posExport` below, which is a
  // different question from what kind of shop it is.
  // Every shop they work at, INCLUDING the ones that cannot import. The
  // picker says why a shop is missing rather than hiding it: a KA at Siam
  // Discovery looking for their shop in this list and not finding it has
  // no way to tell "I am not allowed" from "it is not here".
  // store-type: negated — the three shop types and anything added later
  // are all included; an office cannot import a sales file.
  const branches: ImportBranch[] = ((branchRows ?? []) as BRow[])
    .filter((b) => b.store_type !== "office")
    .filter((b) => seesAll || myIds.size === 0 || myIds.has(b.id))
    .map((b) => ({
      id: b.id,
      name: b.name,
      posExport: b.pos_export,
      mappingLabel: mapped.get(b.id)?.format_label ?? null,
    }))

  // rows: bounded — the import history, and the card shows the last 10
  const { data: past } = await supabase
    .from("sales_imports")
    .select("id, file_name, period_start, period_end, rows_read, bills_inserted, bills_updated, unmatched_skus, imported_at, branches(name)")
    .order("imported_at", { ascending: false })
    .limit(10)

  type PRow = {
    id: string; file_name: string; period_start: string | null; period_end: string | null
    rows_read: number; bills_inserted: number; bills_updated: number
    unmatched_skus: string[]; imported_at: string; branches: { name: string } | null
  }
  const history: PastImport[] = ((past ?? []) as unknown as PRow[]).map((p) => ({
    id: p.id,
    fileName: p.file_name,
    branch: p.branches?.name ?? "—",
    periodStart: p.period_start,
    periodEnd: p.period_end,
    rows: p.rows_read,
    inserted: p.bills_inserted,
    updated: p.bills_updated,
    unmatched: p.unmatched_skus?.length ?? 0,
    at: p.imported_at,
  }))

  // ── which days are in, for every branch in scope ────────────────────────
  //
  // DERIVED from sales_bills, never stored. A second table saying "this day
  // was uploaded" could disagree with whether the rows are actually there,
  // and the rows are what every screen reads.
  //
  // This month only. The checklist answers "what is missing right now",
  // which is a question about the month somebody is working in; a full
  // history would be a different screen and a much larger query.
  const { data: todayRow } = await supabase.rpc("business_today")
  const today = (todayRow as string | null)
    ?? new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" })
  const month = today.slice(0, 7)

  // branch_id and bill_date only — PostgREST cannot GROUP BY, so the count
  // is done here. A month at the busiest branch is ~1,100 rows, which is a
  // cheap payload for a figure somebody checks daily.
  // rows: paged — and this one was already wrong. The comment above says
  // a month at the busiest shop is about 1,100 rows; PostgREST stops at
  // 1,000, so the checklist was counting 1,000 of them and drawing a day
  // as "nothing imported" when the bills were there.
  const billDays = await readAll<{ branch_id: string; bill_date: string }>(
    (from, to) => supabase
      .from("sales_bills")
      .select("branch_id, bill_date")
      .gte("bill_date", `${month}-01`)
      .lte("bill_date", `${month}-31`)
      .order("bill_date")
      .range(from, to))

  // Codes that have arrived on a bill and are not in the product list.
  // 103's view, scoped by RLS to the branches this person may see.
  // rows: bounded — one row per unknown code per shop; the card exists to empty it
  const { data: unmatchedRows } = await supabase
    .from("unmatched_sales_skus")
    .select("sku_text, sku_name, branch_id, lines, units, amount, first_seen, last_seen")
    .order("amount", { ascending: false })

  // The price the bills say each unknown code sells for, so the add form
  // arrives pre-filled. 108: AdaPOS discounts the BILL and never the line,
  // so a line's unit_price is the list price — measured, not assumed — and
  // a discount can never reach the product list as a price.
  const unmatchedSkus = [...new Set(
    ((unmatchedRows ?? []) as { sku_text: string }[]).map((r) => r.sku_text.toUpperCase()))]
  const priceBySku = new Map<string, { price: number; clean: boolean }>()
  if (unmatchedSkus.length) {
    const { data: prices } = await supabase
      .from("product_price_from_bills")
      .select("sku, price, from_undiscounted_bill")
      .in("sku", unmatchedSkus)
    for (const r of (prices ?? []) as {
      sku: string; price: number; from_undiscounted_bill: boolean
    }[]) {
      priceBySku.set(r.sku, { price: Number(r.price), clean: r.from_undiscounted_bill })
    }
  }

  const unmatchedByBranch: Record<string, UnmatchedCode[]> = {}
  for (const r of (unmatchedRows ?? []) as {
    sku_text: string; sku_name: string | null; branch_id: string
    lines: number; units: number; amount: number
    first_seen: string; last_seen: string
  }[]) {
    const row: UnmatchedCode = {
      sku: r.sku_text, name: r.sku_name,
      lines: Number(r.lines), units: Number(r.units), amount: Number(r.amount),
      firstSeen: r.first_seen, lastSeen: r.last_seen,
      price: priceBySku.get(r.sku_text.toUpperCase())?.price ?? null,
      priceFromCleanBill: priceBySku.get(r.sku_text.toUpperCase())?.clean ?? null,
    }
    unmatchedByBranch[r.branch_id] = [...(unmatchedByBranch[r.branch_id] ?? []), row]
  }

  // Products we already have that AdaPOS calls something else. Read only
  // for somebody who could act on it — a KA gets an empty list, so the
  // card renders nothing rather than explaining itself to them.
  let nameDiffs: NameDifference[] = []
  if (can(profile, "settings")) {
    // rows: paged — one row per product whose bill name differs; at worst
    // that is every product we have.
    const diffs = await readAll((from, to) => supabase
      .from("bill_name_differences")
      .select("product_id, sku, our_name, adapos_name, last_seen_on")
      .order("last_seen_on", { ascending: false })
      .range(from, to))
    nameDiffs = ((diffs ?? []) as {
      product_id: string; sku: string; our_name: string
      adapos_name: string; last_seen_on: string
    }[]).map((r) => ({
      productId: r.product_id, sku: r.sku, ourName: r.our_name,
      adaposName: r.adapos_name, lastSeenOn: r.last_seen_on,
    }))
  }

  const marks: Record<string, DayMark[]> = {}
  const tally = new Map<string, Map<string, number>>()
  for (const r of billDays) {
    const byDay = tally.get(r.branch_id) ?? new Map<string, number>()
    byDay.set(r.bill_date, (byDay.get(r.bill_date) ?? 0) + 1)
    tally.set(r.branch_id, byDay)
  }
  for (const [branchId, byDay] of tally) {
    marks[branchId] = [...byDay.entries()]
      .map(([date, bills]) => ({ date, bills }))
      .sort((a, b) => a.date.localeCompare(b.date))
  }

  if (branches.length === 0) {
    return (
      <div className="p-4 md:p-6 max-w-5xl mx-auto">
        <h1 className="text-[22px] font-medium mb-3">Import sales</h1>
        <p className="text-sm text-muted">There is no shop here you can import for.</p>
      </div>
    )
  }

  return (
    <ImportClient
      branches={branches}
      history={history}
      marks={marks}
      month={month}
      today={today}
      myBranchId={mine.find((m) => m.is_home)?.branch_id ?? profile?.branch_id ?? null}
      unmatched={unmatchedByBranch}
      mayAddProducts={can(profile, "settings")}
      nameDiffs={nameDiffs}
    />
  )
}
