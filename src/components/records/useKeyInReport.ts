"use client"

/**
 * Reading a key-in report, once, for all four screens.
 *
 * ── WHY A HOOK AND NOT FOUR COPIES ────────────────────────────────────────
 *
 * Traffic's first version had the fetch, the period state, the failure flag
 * and the row-mapping inline. Copying that into Bill by country, Cash and
 * Key in the day would be four copies of four decisions — including the one
 * that matters most, which is that a FAILED read must never render as an
 * empty report.
 *
 * Four copies means the fourth screen is the one where somebody forgets
 * `reportFailed` and "nothing was keyed" and "this did not load" become the
 * same picture. That confusion has shipped here four times already.
 *
 * ── WHAT IT DOES NOT DO ───────────────────────────────────────────────────
 *
 * It does not know what the figures MEAN. Each screen passes the rpc name
 * and a mapper from its own columns, because traffic counts people and cash
 * counts money and a shared shape for both would suit neither. The frame is
 * shared; the figures are not.
 */

import { useCallback, useEffect, useState } from "react"
import { createClient } from "@/lib/supabase/client"
import type { Period, ReportRow } from "./KeyInReport"

/** The columns every report returns, whatever it is counting. */
export interface SharedRow {
  bucket_start: string
  bucket_label: string
  days_keyed: number
  days_open: number
  busiest_day: string | null
  busiest_total: number | null
  quietest_day: string | null
  quietest_total: number | null
}

export function useKeyInReport<T extends SharedRow>(
  rpc: string,
  branchId: string,
  /** That report's own figures, keyed by the column names the screen uses. */
  figuresOf: (row: T) => Record<string, number | null>,
) {
  const supabase = createClient()
  const [period, setPeriod] = useState<Period>("day")
  const [rows, setRows] = useState<ReportRow[]>([])
  const [reading, setReading] = useState(true)
  const [failed, setFailed] = useState(false)

  const reload = useCallback(async (p: Period) => {
    // No shop chosen yet. Every report function starts with
    // `can_access_branch(p_branch)`, and an empty string is not a uuid — so
    // this fired `invalid input syntax for type uuid: ""` on the first
    // paint of all four key-in screens, before anybody had chosen anything.
    // Not a crash, and not nothing either: a 400 in the console on every
    // visit is noise that hides the next real one.
    if (!branchId) { setRows([]); setReading(false); setFailed(false); return }
    setReading(true); setFailed(false)
    // rows: bounded — report_buckets clamps to 60 in SQL, whatever is asked.
    const { data, error } = await supabase.rpc(rpc, {
      // 30 days is a month of detail; 12 weeks is a quarter and 12 months a
      // year. Different numbers because the useful window differs, not
      // because anybody forgot to make them the same.
      p_branch: branchId, p_period: p, p_buckets: p === "day" ? 30 : 12,
    })
    if (error) {
      // THE decision this hook exists to carry. An empty list rendered on a
      // failed read says "nothing outstanding" to somebody whose work did
      // not load.
      setFailed(true); setRows([]); setReading(false); return
    }
    setRows(((data ?? []) as T[]).map((r) => ({
      bucket_start: r.bucket_start,
      bucket_label: r.bucket_label,
      days_keyed: r.days_keyed,
      days_open: r.days_open,
      figures: figuresOf(r),
      busiest: r.busiest_day != null
        ? { day: r.busiest_day, total: Number(r.busiest_total) } : null,
      quietest: r.quietest_day != null
        ? { day: r.quietest_day, total: Number(r.quietest_total) } : null,
    })))
    setReading(false)
    // `figuresOf` is deliberately NOT a dependency: callers pass an inline
    // arrow, which is a new function every render, and depending on it
    // would re-fetch on every keystroke in the form above the table.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabase, rpc, branchId])

  useEffect(() => { void reload(period) }, [reload, period])

  return { period, setPeriod, rows, reading, failed, reload }
}
