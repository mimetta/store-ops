import { createClient } from "@/lib/supabase/server"
import { can } from "@/lib/permissions"
import { currentProfile, myShops } from "@/lib/records"
import { bangkokToday } from "@/lib/day"
import TrafficClient from "./TrafficClient"

/**
 * Traffic — its own page.
 *
 * It was a redirect into the combined End of day form, so a KA tapping
 * "Traffic" landed on a page titled End of day containing four other
 * things. One place to key a thing.
 */
export default async function TrafficPage({ searchParams }: {
  searchParams: { branch?: string; date?: string }
}) {
  const profile = await currentProfile()
  if (!can(profile, "traffic")) {
    return (
      <div className="empty">
        <p className="empty-title">You do not have access to the visitor counts.</p>
        <p className="empty-hint">They are keyed by the people who key the day.</p>
      </div>
    )
  }

  const supabase = createClient()
  // Only the shops this person works at, home first. 102 — most KAs work
  // at two or three, and a picker offering all seven produces an empty
  // screen and a confused person.
  const { branches, homeId } = await myShops()
  if (!branches.length) {
    return <div className="empty"><p className="empty-title">No shops to show.</p></div>
  }

  // Their OWN branch by default, not whichever sorts first.
  const chosen = branches.find((b) => b.id === searchParams.branch)
    ?? branches.find((b) => b.id === homeId)
    ?? branches[0]
  const date = searchParams.date || bangkokToday()

  // `shop_traffic` is ONE ROW PER NATIONALITY, not thai/foreign columns —
  // (branch_id, date, nationality, visitor_count). The door count writes
  // 'thai' and 'foreign'; September's rows also hold 'thailand' and
  // 'china' from an earlier shape. So the rows are pivoted here rather
  // than assumed, and anything that is not thai/foreign is ignored by this
  // screen rather than silently folded into one of them.
  //
  // ── ONLY THE CHOSEN DAY ─────────────────────────────────────────────
  //
  // This used to read 200 rows and pivot 60 days of them to draw a "What
  // was saved" list. That list is gone — the report under the form shows
  // the same days and more, by day, week and month, through
  // `traffic_report` (118). All this read has to do now is seed the form
  // with what is already recorded for the day being keyed.
  //
  // rows: bounded — one day, at most a handful of nationality rows.
  const { data: rows } = await supabase
    .from("shop_traffic")
    .select("nationality, visitor_count")
    .eq("branch_id", chosen.id)
    .eq("date", date)
    .in("nationality", ["thai", "foreign"])

  let existing: { entry_date: string; thai: number | null; foreign: number | null } | null = null
  for (const r of (rows ?? []) as { nationality: string; visitor_count: number }[]) {
    existing ??= { entry_date: date, thai: null, foreign: null }
    if (r.nationality === "thai") existing.thai = Number(r.visitor_count)
    else existing.foreign = Number(r.visitor_count)
  }

  return (
    <TrafficClient
      branches={branches} branchId={chosen.id} date={date}
      existing={existing}
    />
  )
}
