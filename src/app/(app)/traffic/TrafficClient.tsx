"use client"

import { useCallback, useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { saveDailyEntry } from "@/app/(app)/daily/actions"
import { createClient } from "@/lib/supabase/client"
import KeyInReport, {
  type Period, type ReportRow,
} from "@/components/records/KeyInReport"

export interface SavedDay { entry_date: string; thai: number | null; foreign: number | null }

/**
 * Traffic — visitors counted at the door.
 *
 * Its own screen. It used to be a card on the combined End of day form,
 * which meant a KA sent to "Traffic" landed on a page titled End of day
 * containing four other things — including Bills by country, which now has
 * its own screen. One place to key a thing, never two.
 *
 * Thai versus foreign only. Country detail belongs on the bills, where the
 * customer is at the counter and can be asked; a door count is a tally of
 * people walking past, and asking a KA to guess nationality at the door
 * would be inventing an answer.
 */
export default function TrafficClient({
  branches, branchId, date, existing,
}: {
  branches: { id: string; name: string }[]
  branchId: string
  date: string
  /** What is already recorded for the day being keyed, to seed the form. */
  existing: SavedDay | null
}) {
  const router = useRouter()
  const [thai, setThai] = useState(existing?.thai != null ? String(existing.thai) : "")
  const [foreign, setForeign] = useState(existing?.foreign != null ? String(existing.foreign) : "")
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  // ── the figures, on the same page ──────────────────────────────────────
  //
  // Read through `traffic_report`, not assembled here: the bucketing, the
  // open-days denominator and the empty-bucket rule are decisions, and a
  // second copy in TypeScript is a second copy free to disagree. 118 is
  // the only place that knows what a week is.
  const supabase = createClient()
  const [period, setPeriod] = useState<Period>("day")
  const [rows, setRows] = useState<ReportRow[]>([])
  const [reading, setReading] = useState(true)
  const [reportFailed, setReportFailed] = useState(false)

  const loadReport = useCallback(async (p: Period) => {
    setReading(true); setReportFailed(false)
    // rows: bounded — report_buckets caps at 60, whatever is asked for.
    const { data, error } = await supabase.rpc("traffic_report", {
      p_branch: branchId, p_period: p, p_buckets: p === "day" ? 30 : 12,
    })
    if (error) {
      // A failed read must never render as an empty report. "Nothing was
      // keyed" and "this did not load" look identical otherwise, and this
      // project has shipped that confusion four times.
      setReportFailed(true); setRows([]); setReading(false); return
    }
    setRows(((data ?? []) as {
      bucket_start: string; bucket_label: string
      thai: number; foreign_visitors: number; total: number
      days_keyed: number; days_open: number
    }[]).map((r) => ({
      bucket_start: r.bucket_start,
      bucket_label: r.bucket_label,
      days_keyed: r.days_keyed,
      days_open: r.days_open,
      figures: { thai: r.thai, foreign: r.foreign_visitors, total: r.total },
    })))
    setReading(false)
  }, [supabase, branchId])

  // Re-read when the shop or the period changes, and after a save — the
  // figure somebody just keyed must appear in the table under it, or the
  // page is telling them two different things at once.
  useEffect(() => { void loadReport(period) }, [loadReport, period])

  const digits = (v: string, set: (s: string) => void) => {
    if (v === "" || /^\d{1,6}$/.test(v)) set(v)
  }

  async function save() {
    setBusy(true); setMsg(null)
    // Blank is NOT zero. Zero means nobody came in; blank means nobody has
    // counted, and save_daily_entry reads null as "leave this alone".
    if (thai.trim() === "" && foreign.trim() === "") {
      setMsg({ tone: "err", text: "Enter at least one count. Put 0 if nobody came — a blank leaves the figure as it was." })
      setBusy(false); return
    }
    const r = await saveDailyEntry({
      branchId, date, units: [], bills: [],
      traffic: {
        thai: thai.trim() === "" ? null : parseInt(thai, 10),
        foreign: foreign.trim() === "" ? null : parseInt(foreign, 10),
      },
      acknowledgeExisting: true,
    })
    setBusy(false)
    if (!r.ok) { setMsg({ tone: "err", text: r.error ?? "That was refused and gave no reason." }); return }
    setMsg({ tone: "ok", text: `Saved for ${date}.` })
    // Not cleared: a cleared field made a recorded day look untouched on
    // the old form, and "correcting" it by typing into a blank changed
    // nothing.
    router.refresh()
    // And re-read the figures. `router.refresh()` re-runs the SERVER
    // component; the report is fetched on the client, so without this the
    // table under the form would still show the old number — the screen
    // saying "Saved" and showing the previous figure in the same breath.
    void loadReport(period)
  }

  function go(key: string, value: string) {
    const next = new URLSearchParams(window.location.search)
    next.set(key, value)
    router.push(`/traffic?${next.toString()}`)
  }

  const total = (parseInt(thai, 10) || 0) + (parseInt(foreign, 10) || 0)

  return (
    <div className="p-4 md:p-6 max-w-3xl mx-auto">
      <h1 className="text-[22px] font-medium mb-4">Traffic</h1>

      <div className="card card-pad mb-3 flex flex-wrap items-end gap-3">
        <label className="flex-1 min-w-[160px]">
          <span className="text-xs text-muted">Shop</span>
          <select className="input w-full" value={branchId}
                  onChange={(e) => go("branch", e.target.value)}>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
        <label className="min-w-[150px]">
          <span className="text-xs text-muted">Day</span>
          <input type="date" className="input w-full" value={date}
                 onChange={(e) => go("date", e.target.value)} />
        </label>
      </div>

      <div className="card card-pad">
        <h2 className="text-[15px] font-medium">Visitors counted at the door</h2>
        <p className="text-xs text-muted mt-1 mb-3">
          Thai versus foreign only. Which country a customer is from goes on
          Bill by country, where they are at the counter and can be asked.
        </p>

        <div className="flex gap-2.5 flex-wrap">
          <label className="flex-1 min-w-[140px]">
            <span className="text-[11px] text-subtle block mb-1">Thai</span>
            <input inputMode="numeric" value={thai} placeholder="0"
                   onChange={(e) => digits(e.target.value, setThai)}
                   className="input w-full" aria-label="Thai visitors" />
          </label>
          <label className="flex-1 min-w-[140px]">
            <span className="text-[11px] text-subtle block mb-1">Foreign</span>
            <input inputMode="numeric" value={foreign} placeholder="0"
                   onChange={(e) => digits(e.target.value, setForeign)}
                   className="input w-full" aria-label="Foreign visitors" />
          </label>
        </div>

        {total > 0 && (
          <p className="text-[12px] text-muted mt-2">
            <span className="num-c">{total}</span> visitors in total.
          </p>
        )}
        {existing && (
          <p className="text-[12px] text-muted mt-1">
            Already saved for {date}: {existing.thai ?? 0} Thai, {existing.foreign ?? 0} foreign.
            Saving replaces it.
          </p>
        )}
        {msg && (
          <p className={`mt-2 ${msg.tone === "ok" ? "note note-g" : "note note-r"}`}>
            <span>{msg.text}</span>
          </p>
        )}

        <button onClick={save} disabled={busy} className="btn btn-primary mt-3 min-h-[44px]">
          {busy ? "Saving…" : existing ? "Update" : "Save"}
        </button>
      </div>

      {/* ── THE FIGURES ─────────────────────────────────────────────────
          This REPLACES the old "What was saved" list rather than sitting
          under it. That list was per-day only and was also the only route
          to correcting a figure; keeping both would have put two tables of
          the same numbers on one screen, one of them editable, which is
          how somebody fixes the wrong one.

          The day view keeps Edit, so nothing was lost. Week and month do
          not offer it, because a week has no single day to open. */}
      {reportFailed ? (
        <div className="note note-a mt-6">
          The figures could not be read, so the table below is empty for a
          reason that has nothing to do with your counting. Nothing you keyed
          has been lost. Reload, and say so if it keeps happening.
        </div>
      ) : (
        <KeyInReport
          title="Visitors"
          period={period}
          onPeriod={setPeriod}
          busy={reading}
          rows={rows}
          columns={[
            { key: "total", label: "Total", lead: true },
            { key: "thai", label: "Thai" },
            { key: "foreign", label: "Foreign" },
          ]}
          onEdit={(day) => go("date", day)}
        />
      )}
    </div>
  )
}
