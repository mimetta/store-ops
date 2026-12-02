import RecordFilters, { ThreeWay } from "@/components/records/RecordFilters"
import { createClient } from "@/lib/supabase/server"
import { resolveScope, currentProfile, NO_BILLS_ACCESS } from "@/lib/records"
import { can } from "@/lib/permissions"
import { money, NoRows } from "@/components/records/shared"
import Link from "next/link"
import { bangkokToday } from "@/lib/day"
import DaysAndBills, { type BillRow } from "./DaysAndBills"

/**
 * Daily sales — the day, and the bills inside it.
 *
 * ── ONE PAGE, WAS TWO ─────────────────────────────────────────────────────
 *
 * "Daily sales" (a row per day) and "Daily bill" (a row per bill) read the
 * same bills through the same filters at the same branch, and the question
 * people actually have crosses both: that Tuesday looks wrong, what was in
 * it? Answering it meant leaving the page and re-choosing everything. A day
 * row now opens onto its bills. `/records/bills` redirects here.
 *
 * Originally: one row per day, from the bills.
 *
 * Bill-level, so it carries the POS's own per-bill rounding and ties to the
 * AdaPOS sales-by-bill report. Talat Noi October: 108 bills, 134,919.00.
 *
 * The VIP split reads `sales_bills.is_vip`, a GENERATED column
 * (`discount_pct >= 20`). It is NOT recomputed here and must not be: it is
 * the same flag commission deducts, and two calculations of one fact drift.
 */
export default async function DailySalesPage({ searchParams }: {
  searchParams: { branch?: string; from?: string; to?: string; vip?: string }
}) {
  // `bills` is checked HERE rather than in resolveScope, so the capability
  // this page requires is legible in the page — and so check:nav, which
  // reads each page for a can() call, can see it.
  const profile = await currentProfile()
  if (!can(profile, "bills")) {
    return (
      <div className="empty">
        <p className="empty-title">{NO_BILLS_ACCESS.title}</p>
        <p className="empty-hint">{NO_BILLS_ACCESS.hint}</p>
      </div>
    )
  }
  const scope = await resolveScope(searchParams)
  if (!scope) return <NoRows title="Daily sales" what="No branches to show." />

  const vip = searchParams.vip === "only" || searchParams.vip === "without"
    ? searchParams.vip : "all"

  const supabase = createClient()

  // A branch with no POS has no bills and never will. 069's hand-keyed
  // figure is what commission reads for it, so the screen offers the ENTRY
  // rather than explaining the absence — losing this is losing commission
  // at four of seven branches.
  if (!scope.posExport) {
    const keyDate = searchParams.from && searchParams.from === searchParams.to
      ? searchParams.from : bangkokToday()
    const { data: existing } = await supabase
      .from("daily_sales_value")
      .select("total_sales, vip_sales")
      .eq("branch_id", scope.branchId).eq("entry_date", keyDate).maybeSingle()
    const { data: history } = await supabase
      .from("daily_sales_value")
      .select("entry_date, total_sales, vip_sales")
      .eq("branch_id", scope.branchId)
      .gte("entry_date", scope.from).lte("entry_date", scope.to)
      .order("entry_date", { ascending: false })
    const rows = (history ?? []) as { entry_date: string; total_sales: number; vip_sales: number }[]
    const e = existing as { total_sales: number; vip_sales: number } | null

    return (
      <div className="p-4 md:p-6 max-w-5xl mx-auto">
        <h1 className="text-[22px] font-medium mb-4">Daily sales</h1>
        <RecordFilters branches={scope.branches} branchId={scope.branchId}
                       from={scope.from} to={scope.to} />
        {/* The money is keyed on Key in the day now — one page for a shop
            with no till, instead of the money here and the units on Sales
            by product. The ENTRY moved; the record below did not, and this
            page is still where you read what was saved.

            A link, not a silent removal: somebody who came here to key the
            takings has to be told where that went, or the feature reads as
            broken. */}
        <div className="card card-pad mb-3">
          <h2 className="text-[15px] font-medium mb-1">
            {scope.branchName} keys its day in one place
          </h2>
          <p className="text-[13px] text-muted mb-3">
            This shop has no AdaPOS file, so what it took, how many sales it
            made and what its new products did are all keyed together on Key
            in the day. The figures below are what has been saved.
            {e ? ` ${money(Number(e.total_sales))} is recorded for ${keyDate}.` : ""}
          </p>
          <Link href={`/records/day?branch=${scope.branchId}&date=${keyDate}`}
                className="btn-primary inline-flex">
            Key in the day
          </Link>
        </div>
        <div className="card card-pad mt-3">
          <h2 className="text-[15px] font-medium mb-1">What was saved</h2>
          {rows.length === 0 ? (
            <p className="text-center py-6 text-muted text-[13px]">
              Nothing keyed for these days. A day with no row has not been
              answered — which is different from a day that took nothing.
            </p>
          ) : (
            <table className="w-full text-[13px]">
              <thead><tr className="text-left text-subtle text-[11px]">
                <th className="py-1.5">Day</th>
                <th className="py-1.5 text-right">Total</th>
                <th className="py-1.5 text-right">of which VIP</th>
              </tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.entry_date} className="border-t border-sand">
                    <td className="py-2">{r.entry_date}</td>
                    <td className="py-2 text-right num-c">{money(Number(r.total_sales))}</td>
                    <td className="py-2 text-right num-c">{money(Number(r.vip_sales))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    )
  }

  // ── PostgREST CAPS A READ AT 1,000 ROWS, AND `.limit()` DOES NOT RAISE IT
  //
  // The retired Daily bill page asked for `.limit(2000)` and showed what
  // came back, with a note that appeared only when it got 2,000 or more.
  // It never did: Supabase's `db-max-rows` is 1,000, so a month of Song
  // Wat's bills — 1,120 — arrived as 1,000, the note stayed hidden, and
  // the page's own "N bills, ฿total" header was short by 120 bills and
  // their money. Measured while merging the two pages, not theorised.
  //
  // So the bills are PAGED in explicit 1,000-row slices until the range is
  // exhausted or the ceiling is reached. The ceiling is ours and is
  // reported honestly when it bites, rather than being a property of a
  // server setting nobody reads.
  const PAGE = 1000
  const BILL_CEILING = 6000

  const billsP = (async () => {
    const out: unknown[] = []
    for (let from = 0; from < BILL_CEILING; from += PAGE) {
      const { data: slice, error } = await supabase
        .from("sales_bills")
        .select("id, bill_number, bill_date, gross_amount, discount_amount, discount_pct, net_amount, is_vip, payment_method, vip_override, vip_override_reason")
        .eq("branch_id", scope.branchId)
        .gte("bill_date", scope.from)
        .lte("bill_date", scope.to)
        .order("bill_date")
        .order("bill_number")
        .range(from, from + PAGE - 1)
      if (error || !slice) break
      out.push(...slice)
      if (slice.length < PAGE) break
    }
    return out
  })()

  const [{ data }, billData] = await Promise.all([
    supabase
      .from("sales_daily_totals")
      .select("bill_date, bills, vip_bills, gross, discount, net, vip_net, non_vip_net")
      .eq("branch_id", scope.branchId)
      .gte("bill_date", scope.from)
      .lte("bill_date", scope.to)
      .order("bill_date"),
    billsP,
  ])

  type Row = {
    bill_date: string; bills: number; vip_bills: number
    gross: number; discount: number; net: number
    vip_net: number | null; non_vip_net: number | null
  }
  const all = (data ?? []) as Row[]

  const billRows: BillRow[] = ((billData ?? []) as {
    id: string; bill_number: string; bill_date: string
    gross_amount: number; discount_amount: number | null; discount_pct: number | null
    net_amount: number; is_vip: boolean; payment_method: string | null
    vip_override: boolean | null; vip_override_reason: string | null
  }[]).map((b) => ({
    id: b.id,
    date: b.bill_date,
    number: b.bill_number,
    paidBy: b.payment_method,
    gross: Number(b.gross_amount),
    discount: Number(b.discount_amount ?? 0),
    discountPct: Number(b.discount_pct ?? 0),
    net: Number(b.net_amount),
    isVip: b.is_vip,
    override: b.vip_override,
    overrideReason: b.vip_override_reason,
  }))

  // The headline figures are about the WHOLE range and never the filter:
  // "of which VIP" has to keep meaning the same thing when you switch to
  // excluding VIP, or the two cards disagree with each other.
  const t = {
    vipNet: all.reduce((a, r) => a + Number(r.vip_net ?? 0), 0),
    nonVipNet: all.reduce((a, r) => a + Number(r.non_vip_net ?? 0), 0),
    allNet: all.reduce((a, r) => a + Number(r.net), 0),
  }

  return (
    <div className="p-4 md:p-6 max-w-5xl mx-auto">
      <h1 className="text-[22px] font-medium mb-4">Daily sales</h1>

      <RecordFilters
        branches={scope.branches} branchId={scope.branchId}
        from={scope.from} to={scope.to}
        extra={<ThreeWay name="vip" value={vip} options={[
          { value: "all", label: "All" },
          { value: "only", label: "VIP only" },
          { value: "without", label: "Excluding VIP" },
        ]} />}
      />

      <div className="flex gap-2.5 mb-3.5 flex-wrap">
        <Stat label="Total sales" value={money(t.allNet)}
              hint={`${all.reduce((a, r) => a + r.bills, 0)} bills`} />
        <Stat label="of which VIP" value={money(t.vipNet)}
              hint={`${all.reduce((a, r) => a + r.vip_bills, 0)} bills`} />
        <Stat label="Excluding VIP" value={money(t.nonVipNet)} hint="the rest" />
      </div>

      <DaysAndBills
        days={all.map((r) => ({
          date: r.bill_date,
          bills: r.bills,
          vipBills: r.vip_bills,
          gross: Number(r.gross),
          discount: Number(r.discount),
          net: Number(r.net),
          vipNet: Number(r.vip_net ?? 0),
          nonVipNet: Number(r.non_vip_net ?? 0),
        }))}
        bills={billRows}
        vip={vip}
        capped={billRows.length >= BILL_CEILING}
        mayOverride={can(profile, "settings")}
      />
    </div>
  )
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="stat flex-1 min-w-[132px]">
      <div className="text-[11px] text-subtle mb-1">{label}</div>
      <div className="text-[18px] num-c">{value}</div>
      {hint && <div className="text-[11px] text-subtle mt-0.5">{hint}</div>}
    </div>
  )
}
