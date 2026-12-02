"use client"

/**
 * Daily sales — days, and the bills inside each day.
 *
 * ── WHY THESE WERE TWO PAGES, AND WHY THEY ARE NOT ────────────────────────
 *
 * "Daily sales" showed one row per day; "Daily bill" showed one row per
 * bill. Same data, same filters, same branch picker, two addresses — and
 * the question people actually have runs across both: *that Tuesday looks
 * wrong, what was in it?* Answering it meant leaving the page, re-choosing
 * the branch, re-choosing the dates, and scrolling to Tuesday.
 *
 * So a day row OPENS. The bills live inside the day they belong to, which
 * is also where somebody looking at a suspicious total is already pointing.
 *
 * ── THE FILTER PICKS THE FIGURE, NOT THE ROWS ─────────────────────────────
 *
 * Inherited from the old page and worth keeping stated: "Excluding VIP"
 * does not remove days, it changes which figure each day shows — a day is
 * still a day when none of its bills were VIP. "VIP only" is the one
 * exception, because a day with no VIP bill has nothing to say under it.
 *
 * The opened bill list obeys the same filter, so a day showing its
 * excluding-VIP total does not open onto a VIP bill that is not in it.
 *
 * ── VIP IS NOT DECIDED HERE ───────────────────────────────────────────────
 *
 * `is_vip` is a GENERATED column (`discount_pct >= 20`) and it is the flag
 * commission deducts. This screen reads it and never recomputes it: two
 * calculations of one fact drift, and this one ends in somebody's pay.
 */

import { useState } from "react"
import { money } from "@/components/records/shared"

export interface DayRow {
  date: string
  bills: number
  vipBills: number
  gross: number
  discount: number
  net: number
  vipNet: number
  nonVipNet: number
}

export interface BillRow {
  id: string
  date: string
  number: string
  paidBy: string | null
  gross: number
  discount: number
  discountPct: number
  net: number
  isVip: boolean
}

export default function DaysAndBills({ days, bills, vip, capped }: {
  days: DayRow[]
  bills: BillRow[]
  vip: "all" | "only" | "without"
  /** True when the bill read hit OUR ceiling — not PostgREST's silent
   *  1,000-row cap, which is paged through. See the note at the foot. */
  capped: boolean
}) {
  const [open, setOpen] = useState<Set<string>>(new Set())

  const shown = days
    .map((d) => ({
      ...d,
      shownBills: vip === "only" ? d.vipBills
                : vip === "without" ? d.bills - d.vipBills
                : d.bills,
      shownNet: vip === "only" ? d.vipNet
              : vip === "without" ? d.nonVipNet
              : d.net,
    }))
    .filter((d) => vip !== "only" || d.vipBills > 0)

  const billsFor = (date: string) => bills.filter((b) =>
    b.date === date
    && (vip === "all" || (vip === "only" ? b.isVip : !b.isVip)))

  const totals = {
    bills: shown.reduce((a, d) => a + d.shownBills, 0),
    net: shown.reduce((a, d) => a + d.shownNet, 0),
    gross: shown.reduce((a, d) => a + d.gross, 0),
    discount: shown.reduce((a, d) => a + d.discount, 0),
  }

  if (shown.length === 0) {
    return (
      <div className="card card-pad">
        <p className="text-center py-6 px-4 text-muted text-[13px]">
          {vip === "only"
            ? "No VIP bills in this range. A bill is VIP when its total discount is 20% or more."
            : "No bills in this range."}
        </p>
      </div>
    )
  }

  return (
    <div className="card card-pad">
      <div className="overflow-x-auto">
        <table className="w-full text-[13px] min-w-[520px]">
          <thead>
            <tr className="text-left text-subtle text-[11px]">
              <th className="py-1.5 w-6"> </th>
              <th className="py-1.5">Day</th>
              <th className="py-1.5 text-right">Bills</th>
              <th className="py-1.5 text-right">Gross</th>
              <th className="py-1.5 text-right">Discount</th>
              <th className="py-1.5 text-right">Net</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((d) => {
              const isOpen = open.has(d.date)
              const inside = isOpen ? billsFor(d.date) : []
              return (
                <Day key={d.date} d={d} vip={vip} isOpen={isOpen} inside={inside}
                     onToggle={() => {
                       const n = new Set(open)
                       if (isOpen) n.delete(d.date)
                       else n.add(d.date)
                       setOpen(n)
                     }} />
              )
            })}
            <tr className="border-t-2 border-sand font-medium">
              <td className="py-2"> </td>
              <td className="py-2">Total</td>
              <td className="py-2 text-right num-c">{totals.bills}</td>
              <td className="py-2 text-right num-c">
                {vip === "all" ? money(totals.gross) : "—"}
              </td>
              <td className="py-2 text-right num-c">
                {vip === "all" ? money(totals.discount) : "—"}
              </td>
              <td className="py-2 text-right num-c">{money(totals.net)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <p className="text-[11px] text-subtle mt-2">
        Open a day to see its bills.
        {vip !== "all" && " The bills inside obey the same VIP filter as the day."}
      </p>

      {/* The cap is a property of the BILL query, so it can only bite the
          opened rows. Said here rather than silently showing a short list
          inside one day — a day that opens onto four of its nine bills is
          worse than one that says so. */}
      {capped && (
        <p className="text-[12px] text-amber-70 mt-1">
          More than 6,000 bills in this range: the day totals above are
          complete, but opening a day may not show every bill in it. Narrow
          the dates to see them all.
        </p>
      )}
    </div>
  )
}

function Day({ d, vip, isOpen, inside, onToggle }: {
  d: DayRow & { shownBills: number; shownNet: number }
  vip: "all" | "only" | "without"
  isOpen: boolean
  inside: BillRow[]
  onToggle: () => void
}) {
  return (
    <>
      <tr className="border-t border-sand">
        <td className="py-2">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={isOpen}
            aria-label={`${isOpen ? "Hide" : "Show"} the bills for ${d.date}`}
            className="text-subtle hover:text-ink w-5 text-center"
          >
            {isOpen ? "−" : "+"}
          </button>
        </td>
        <td className="py-2">
          <button type="button" onClick={onToggle} className="text-left hover:underline">
            {d.date}
          </button>
        </td>
        <td className="py-2 text-right num-c">{d.shownBills}</td>
        <td className="py-2 text-right num-c">{vip === "all" ? money(d.gross) : "—"}</td>
        <td className="py-2 text-right num-c">{vip === "all" ? money(d.discount) : "—"}</td>
        <td className="py-2 text-right num-c">{money(d.shownNet)}</td>
      </tr>

      {isOpen && (
        <tr className="bg-panel/40">
          <td colSpan={6} className="px-2 pb-3 pt-1">
            {inside.length === 0 ? (
              <p className="text-[12px] text-muted py-2">
                No bills to show for this day under the current filter.
              </p>
            ) : (
              <table className="w-full text-[12px]">
                <thead>
                  <tr className="text-left text-subtle text-[10px]">
                    <th className="py-1">Bill</th>
                    <th className="py-1">Paid by</th>
                    <th className="py-1 text-right">Gross</th>
                    <th className="py-1 text-right">Discount</th>
                    <th className="py-1 text-right">Net</th>
                  </tr>
                </thead>
                <tbody>
                  {inside.map((b) => (
                    <tr key={b.id} className="border-t border-sand/60">
                      <td className="py-1.5">
                        <span className="font-mono text-[11px]">{b.number}</span>
                        {b.isVip && (
                          <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded-full border
                                           bg-amber-50 text-amber-70 border-amber-60 whitespace-nowrap">
                            VIP {b.discountPct.toFixed(2)}%
                          </span>
                        )}
                      </td>
                      <td className="py-1.5 text-muted">{b.paidBy ?? "—"}</td>
                      <td className="py-1.5 text-right num-c">{money(b.gross)}</td>
                      <td className="py-1.5 text-right num-c">
                        {b.discount === 0 ? "—" : (
                          <>
                            {money(b.discount)}
                            <span className="text-subtle text-[10px] ml-1">
                              {b.discountPct.toFixed(2)}%
                            </span>
                          </>
                        )}
                      </td>
                      <td className="py-1.5 text-right num-c">{money(b.net)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </td>
        </tr>
      )}
    </>
  )
}
