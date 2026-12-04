"use client"

/**
 * The figures, under the thing you just keyed.
 *
 * ── WHY IT SITS ON THE KEY-IN PAGE ────────────────────────────────────────
 *
 * A KA keys traffic every evening and has never once seen what it adds up
 * to. The number goes in, the screen says "saved", and it next appears on a
 * dashboard belonging to people who do not work the door. Asking somebody to
 * put a figure in every day with no way to see it is asking them to take
 * the system on faith, and faith is what stops when it gets busy.
 *
 * ── THE DENOMINATOR IS NOT DECORATION ─────────────────────────────────────
 *
 * Every bucket carries `days_keyed of days_open`, and the component refuses
 * to draw a total without it. 4,000 visitors over 30 days and over 11 are
 * different facts, and the second one shown alone reads as a bad month
 * rather than an unfinished one.
 *
 * `days_open` comes from the shop's open periods, so a shop that opened on
 * the 12th is never reported as having missed the first eleven.
 *
 * ── AND A BUCKET NOBODY KEYED SAYS SO ─────────────────────────────────────
 *
 * The report returns empty buckets rather than omitting them, and this
 * draws them as "not keyed" — not as zero. A zero is a claim that nobody
 * came through the door. This project has drawn that zero before, on goal
 * progress and low stock, and had to be taught the difference both times.
 */

import { useState } from "react"

export type Period = "day" | "week" | "month"

/** One row of any key-in report. The figures differ; the frame does not. */
export interface ReportRow {
  bucket_start: string
  bucket_label: string
  days_keyed: number
  days_open: number
  /** Column key → value. Null means not keyed, which is not zero. */
  figures: Record<string, number | null>
  /**
   * The busiest and quietest KEYED day inside this bucket, on the week and
   * month views. Null on the day view — a day has no days inside it.
   *
   * An unkeyed day can never appear here: 119 takes them over days that
   * have a row, so a blank form is never named the shop's worst day.
   */
  busiest?: { day: string; total: number } | null
  quietest?: { day: string; total: number } | null
}

export interface ReportColumn {
  key: string
  label: string
  /** A money column is formatted and aligned differently from a count. */
  money?: boolean
  /** The one column that carries the headline. */
  lead?: boolean
}

const PERIODS: { key: Period; label: string }[] = [
  { key: "day", label: "Day" },
  { key: "week", label: "Week" },
  { key: "month", label: "Month" },
]

export default function KeyInReport({
  title, columns, rows, period, onPeriod, busy, onEdit,
}: {
  title: string
  columns: ReportColumn[]
  rows: ReportRow[]
  period: Period
  onPeriod: (p: Period) => void
  busy?: boolean
  /**
   * Correcting a day. Offered ONLY on the day view, because a week has no
   * single day to open and a link that silently picks the Monday would be
   * worse than no link.
   *
   * This is why the report REPLACED the old "What was saved" list rather
   * than sitting under it: that list was the only route to fixing a figure,
   * and two tables of the same numbers, one of which is editable, is how
   * somebody corrects the wrong one.
   */
  onEdit?: (bucketStart: string) => void
}) {
  const [showAll, setShowAll] = useState(false)
  // Twelve is a year of months, a quarter of weeks, or a fortnight of days —
  // enough to see a shape without a scroll on a phone.
  const shown = showAll ? rows : rows.slice(0, 12)

  /** "Sat 29 Nov" — the weekday is the point, the date is the anchor. */
  const dayName = (iso: string) =>
    new Date(iso + "T00:00:00").toLocaleDateString("en-GB", {
      weekday: "short", day: "numeric", month: "short",
    })

  const fmt = (v: number | null, money?: boolean) => {
    if (v === null) return "—"
    return money
      ? "฿" + v.toLocaleString("en-GB", { maximumFractionDigits: 0 })
      : v.toLocaleString("en-GB")
  }

  return (
    <section className="card mt-6">
      <div className="card-pad border-b border-sand flex items-center justify-between gap-3 flex-wrap">
        <h2 className="text-[15px] font-medium text-ink">{title}</h2>

        {/* Day / Week / Month. A segmented control rather than a dropdown:
            three options that get switched between constantly should not
            cost two taps each time. */}
        <div
          role="group"
          aria-label="Period"
          className="flex rounded-full border border-sand overflow-hidden"
        >
          {PERIODS.map((p) => (
            <button
              key={p.key}
              onClick={() => onPeriod(p.key)}
              aria-pressed={period === p.key}
              className={`px-3 min-h-[36px] text-[13px] transition-colors ${
                period === p.key
                  ? "bg-brown text-on-brand font-medium"
                  : "text-muted hover:bg-panel"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {busy ? (
        <div className="empty"><p className="empty-hint">Reading the figures…</p></div>
      ) : rows.length === 0 ? (
        // An empty report is a question, not a pass. The reports always
        // return their buckets, so zero rows means the read failed or the
        // shop has no open period at all — neither of which is "nothing
        // happened".
        <div className="empty">
          <p className="empty-title">No figures to show.</p>
          <p className="empty-hint">
            The report returns a row per period even when nothing was keyed,
            so an empty list here means it could not be read rather than that
            there is nothing to see.
          </p>
        </div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-hairline">
                  <th className="text-left px-4 py-2.5 text-muted font-medium">When</th>
                  {columns.map((c) => (
                    <th key={c.key} className="text-right px-4 py-2.5 text-muted font-medium">
                      {c.label}
                    </th>
                  ))}
                  <th className="text-right px-4 py-2.5 text-muted font-medium">Keyed</th>
                  {onEdit && period === "day" && <th className="px-4 py-2.5" />}
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const nothing = r.days_keyed === 0
                  // One keyed day is both the busiest and the quietest,
                  // which is true and useless — so neither is drawn. SQL
                  // returns the fact; the screen decides whether it is
                  // worth showing, which is a presentation choice and
                  // belongs here rather than hidden in a function.
                  const pattern =
                    r.busiest && r.quietest && r.busiest.day !== r.quietest.day
                      ? r.busiest : null
                  return (
                    <tr key={r.bucket_start} className="border-b border-hairline last:border-0">
                      <td className="px-4 py-2.5 text-ink whitespace-nowrap">
                        {r.bucket_label}
                        {pattern && r.quietest && (
                          <span className="mt-0.5 block text-[11px] text-subtle">
                            {/* The pattern somebody can act on: if Monday is
                                always the quiet one, that is a rota
                                decision. Named days, not just figures —
                                "Sat" is actionable, "the 29th" is not. */}
                            busiest {dayName(pattern.day)} · quietest{" "}
                            {dayName(r.quietest.day)}
                          </span>
                        )}
                      </td>
                      {columns.map((c) => (
                        <td
                          key={c.key}
                          className={`px-4 py-2.5 text-right tabular-nums ${
                            nothing ? "text-subtle" : c.lead ? "text-ink font-medium" : "text-muted"
                          }`}
                        >
                          {/* Not keyed is a DASH, never a zero. A zero here
                              would claim nobody came through the door. */}
                          {nothing ? "—" : fmt(r.figures[c.key] ?? null, c.money)}
                        </td>
                      ))}
                      <td className="px-4 py-2.5 text-right tabular-nums text-subtle whitespace-nowrap">
                        {/* The denominator, on every row. A total without it
                            is not readable — see the header comment. */}
                        {r.days_open === 0
                          ? "shut"
                          : `${r.days_keyed} of ${r.days_open}`}
                      </td>
                      {onEdit && period === "day" && (
                        <td className="px-4 py-2.5 text-right">
                          <button
                            onClick={() => onEdit(r.bucket_start)}
                            className="text-[12px] text-brown underline min-h-[44px] px-2"
                          >
                            {r.days_keyed === 0 ? "Key it" : "Edit"}
                          </button>
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {rows.length > 12 && (
            <div className="card-pad border-t border-hairline">
              <button
                onClick={() => setShowAll((v) => !v)}
                className="btn btn-ghost text-[13px]"
              >
                {showAll ? "Show fewer" : `Show all ${rows.length}`}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
