import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { can, canAny, branchScope } from "@/lib/permissions"
import { SHOP_STORE_TYPES } from "@/lib/branches"
import { bangkokToday, addDaysISO, ymd } from "@/lib/day"
import type { Profile } from "@/types/database"
import ShiftsClient, {
  type Person, type Assignment, type Template, type Conflict, type CoverageDay,
} from "./ShiftsClient"

/**
 * The roster.
 *
 * A KA sees their own branch's published roster — their own shifts and who
 * they are on with. A manager sees everything including the draft, and is the
 * only one who can change it.
 *
 * A month with nothing planned says so rather than drawing an empty grid, the
 * same way the movement chain shows a dash: an empty grid reads as "nobody is
 * working" rather than "nothing has been planned".
 */

export const dynamic = "force-dynamic"

function monthStart(iso: string) { return `${iso.slice(0, 7)}-01` }
function monthEnd(iso: string) {
  const d = new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7), 0))
  return ymd(new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
}
/** Monday of the week containing `iso`. */
function weekStart(iso: string) {
  const d = new Date(`${iso}T12:00:00Z`)
  const dow = (d.getUTCDay() + 6) % 7
  return addDaysISO(iso, -dow)
}

export default async function ShiftsPage({
  searchParams,
}: {
  searchParams: { view?: string; anchor?: string; branch?: string; tab?: string }
}) {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect("/login")

  const { data: profileRow } = await supabase
    .from("profiles").select("*").eq("id", user.id).single()
  const profile = profileRow as Profile | null

  if (!canAny(profile, ["shifts.manage", "shifts.view_own"])) {
    return (
      <div className="flex items-center justify-center h-64 text-muted flex-col gap-2">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <rect x="3" y="11" width="18" height="11" rx="2" />
          <path d="M7 11V7a5 5 0 0110 0v4" />
        </svg>
        <p className="text-sm max-w-sm text-center">You do not have access to the roster.</p>
      </div>
    )
  }

  const isManager = can(profile, "shifts.manage")
  const seesAll = branchScope(profile) === "all"
  const today = bangkokToday()

  const view = searchParams.view === "month" ? "month" : "week"
  const tab = searchParams.tab === "coverage" && isManager ? "coverage" : "roster"
  const anchor = searchParams.anchor && /^\d{4}-\d{2}-\d{2}$/.test(searchParams.anchor)
    ? searchParams.anchor : today

  const from = view === "week" ? weekStart(anchor) : monthStart(anchor)
  const to = view === "week" ? addDaysISO(weekStart(anchor), 6) : monthEnd(anchor)
  // Coverage is always a month: it answers "which days this month are thin".
  const coverFrom = monthStart(anchor)
  const coverTo = monthEnd(anchor)

  const { data: branchRows } = await supabase
    .from("branches").select("id, name, store_type").eq("active", true).order("name")
  const branches = ((branchRows ?? []) as { id: string; name: string; store_type: string }[])
    .filter((b) => (SHOP_STORE_TYPES as readonly string[]).includes(b.store_type))
    .filter((b) => seesAll || b.id === profile?.branch_id)

  // ── WHICH SHOP TO OPEN ON ───────────────────────────────────────────
  //
  // `branches[0]` was the fallback, which is the alphabetically first shop.
  // Looked at with production's real shape seeded, a manager with no home
  // shop landed on CENTRAL CHIANG MAI — a pop-up nobody works at — and was
  // told "Nobody is assigned to this shop yet", with the populated roster
  // two clicks away and no hint it existed.
  //
  // `roster_default_branch()` (120) answers it in SQL, where the roster
  // counts are: the home shop if it is trading, staffed and has somebody
  // rostered this week; otherwise the busiest such shop; otherwise NULL,
  // which is honest and the screen explains.
  //
  // rows: bounded — one uuid.
  const { data: defaultBranch } = await supabase.rpc("roster_default_branch")

  // ── NO `branches[0]` FALLBACK ──────────────────────────────────────────
  //
  // It used to end `?? (seesAll ? branches[0]?.id : null)` — the first shop
  // ALPHABETICALLY. roster_default_branch() returns NULL on purpose when
  // nothing is rostered anywhere, with a comment saying the screen should
  // say so; this line overrode that and landed a manager on Central Chiang
  // Mai, reading "Nobody is assigned to this shop yet" — the exact sentence
  // 120 exists to prevent, reached around the back.
  //
  // 126 gives the function a last resort of its own: the shop with the most
  // people ASSIGNED, rostered this week or not. So by the time NULL arrives
  // here it means "no shop this person can reach has anybody on it", and the
  // honest answer is the empty state, not a shop picked by its initial.
  const branchId = searchParams.branch && branches.some((b) => b.id === searchParams.branch)
    ? searchParams.branch
    : ((defaultBranch as string | null) ?? profile?.branch_id ?? null)

  const { data: staffRows } = await supabase
    .from("roster_staff").select("id, full_name, nickname, portal_role, branch_id, branch_name")
  const people: Person[] = ((staffRows ?? []) as {
    id: string; full_name: string | null; nickname: string | null
    portal_role: string; branch_id: string | null; branch_name: string | null
  }[])
    .filter((p) => !branchId || p.branch_id === branchId)
    .map((p) => ({
      id: p.id,
      name: p.nickname || p.full_name || "Unnamed",
      role: p.portal_role,
      branch: p.branch_name ?? "—",
      isMe: p.id === user.id,
    }))
    .sort((a, b) => Number(b.isMe) - Number(a.isMe) || a.name.localeCompare(b.name))

  const { data: tplRows } = await supabase
    .from("shift_templates")
    .select("id, name, start_time, end_time, active, sort_order, crosses_midnight")
    .eq("active", true)
    .order("sort_order")
  const templates: Template[] = ((tplRows ?? []) as {
    id: string; name: string; start_time: string; end_time: string; crosses_midnight: boolean
  }[]).map((t) => ({
    id: t.id, name: t.name,
    start: t.start_time.slice(0, 5), end: t.end_time.slice(0, 5),
    crossesMidnight: t.crosses_midnight,
  }))

  // The widest range the screen needs, fetched once.
  const rangeFrom = tab === "coverage" ? coverFrom : from
  const rangeTo = tab === "coverage" ? coverTo : to

  let q = supabase
    .from("work_schedules")
    .select("id, staff_id, branch_id, date, shift, shift_template_id, published_at, not_worked_reason")
    .gte("date", rangeFrom)
    .lte("date", rangeTo)
  if (branchId && tab !== "coverage") q = q.eq("branch_id", branchId)
  const { data: schedRows } = await q

  const assignments: Assignment[] = ((schedRows ?? []) as {
    id: string; staff_id: string; branch_id: string; date: string; shift: string
    shift_template_id: string | null; published_at: string | null
    not_worked_reason: string | null
  }[]).map((s) => ({
    id: s.id,
    notWorked: s.not_worked_reason,
    staffId: s.staff_id,
    branchId: s.branch_id,
    date: s.date,
    shift: s.shift,
    templateId: s.shift_template_id,
    draft: s.published_at === null,
  }))

  // ── WHERE SOMEBODY IS, WHEN THEY ARE NOT HERE ───────────────────────
  //
  // `assignments` above is filtered to this shop, so a day somebody spends
  // at another shop arrives as NOTHING and the grid drew it as an em-dash —
  // identical to a day with no shift at all. Measured on production's real
  // shape: 43 of 98 cells on one week's grid, every one of them a day the
  // person WAS working.
  //
  // `roster_grid` (120) is the only thing that can answer this: a shift at a
  // shop the viewer may not see is hidden by RLS, so the screen cannot know
  // it exists. The function reports it as `elsewhere` with the name NULL,
  // and the grid draws "Other shop".
  //
  // rows: bounded — people at this shop x days in the range, and the
  // function refuses a range longer than two months.
  const elsewhere: Record<string, string | null> = {}
  if (branchId && tab !== "coverage") {
    const { data: gridRows } = await supabase.rpc("roster_grid", {
      p_branch: branchId, p_from: rangeFrom, p_to: rangeTo,
    })
    for (const r of (gridRows ?? []) as {
      staff_id: string; on_date: string; elsewhere: boolean; elsewhere_name: string | null
    }[]) {
      // Only the cells that would otherwise be blank. A shift AT this shop
      // is already in `assignments` and must not be second-guessed here.
      if (r.elsewhere) elsewhere[`${r.staff_id}|${r.on_date}`] = r.elsewhere_name
    }
  }

  // Public holidays tint the day. They live on the calendar because a holiday
  // is also what makes overtime pay double.
  const { data: holidayRows } = await supabase
    .from("calendar_events")
    .select("start_date, title")
    .eq("event_type", "holiday")
    .gte("start_date", rangeFrom)
    .lte("start_date", rangeTo)
  const holidays = Object.fromEntries(
    ((holidayRows ?? []) as { start_date: string; title: string }[])
      .map((h) => [h.start_date, h.title])
  )

  let conflicts: Conflict[] = []
  let draftCount = 0
  if (isManager && branchId) {
    const { data: cf } = await supabase.rpc("roster_conflicts", {
      p_branch: branchId, p_month: monthStart(anchor),
    })
    conflicts = ((cf ?? []) as {
      kind: string; conflict_date: string; staff_name: string | null; detail: string
    }[]).map((c) => ({
      kind: c.kind, date: c.conflict_date, who: c.staff_name, detail: c.detail,
    }))

    const { count } = await supabase
      .from("work_schedules")
      .select("*", { count: "exact", head: true })
      .eq("branch_id", branchId)
      .gte("date", monthStart(anchor))
      .lte("date", monthEnd(anchor))
      .is("published_at", null)
    draftCount = count ?? 0
  }

  // Coverage: branches as rows, days as columns.
  // ── COVERAGE, ACROSS EVERY SHOP ─────────────────────────────────────
  //
  // This was computed here, in TypeScript, by counting `assignments` — and
  // it had NO IDEA WHETHER THE SHOP WAS OPEN. So every day a shop was shut
  // counted as zero on shift and was drawn in the same red as a real gap.
  // A closed Sunday and an unstaffed trading Saturday were the same cell.
  //
  // `coverage_grid` (121) knows: it reads shop_open_periods and returns
  // `is_open` beside the count, so a gap is open-AND-empty and a closed day
  // is just closed. It also skips shops with `has_staff = false` entirely —
  // a shelf has nobody by design and reporting it daily is noise that
  // buries the real gaps.
  //
  // rows: bounded — shops x days, and the function refuses more than 62 days.
  let coverage: CoverageDay[] = []
  if (tab === "coverage") {
    const { data: covRows } = await supabase.rpc("coverage_grid", {
      p_from: coverFrom, p_to: coverTo,
    })
    const byShop = new Map<string, CoverageDay>()
    for (const r of (covRows ?? []) as {
      branch_id: string; branch_name: string; on_date: string
      is_open: boolean; rostered: number; is_gap: boolean
    }[]) {
      const e = byShop.get(r.branch_id)
        ?? { branchId: r.branch_id, branchName: r.branch_name, days: [] }
      e.days.push({ date: r.on_date, onShift: r.rostered, isOpen: r.is_open, isGap: r.is_gap })
      byShop.set(r.branch_id, e)
    }
    coverage = [...byShop.values()]
  }

  return (
    <ShiftsClient
      isManager={isManager}
      profile={profile}
      tab={tab}
      view={view}
      anchor={anchor}
      from={from}
      to={to}
      monthFrom={coverFrom}
      branches={branches.map((b) => ({ id: b.id, name: b.name }))}
      branchId={branchId}
      people={people}
      templates={templates}
      assignments={assignments}
      elsewhere={elsewhere}
      holidays={holidays}
      conflicts={conflicts}
      draftCount={draftCount}
      coverage={coverage}
    />
  )
}
