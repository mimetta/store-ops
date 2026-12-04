import { redirect } from "next/navigation"

/**
 * The roster moved to /shifts.
 *
 * Redirected rather than deleted: the link is in people's history and a 404
 * teaches nothing.
 */

/**
 * ── IT CARRIES THE QUERY STRING ──────────────────────────────────────────
 *
 * `redirect("/x")` drops everything after the `?`. That is how the Overview
 * period filter broke: the control pushed `/dashboard?period=day`, this stub
 * bounced it to a bare `/overview`, and the page fell back to its default of
 * `month` — so Month was the only period that ever appeared to work, because
 * it was the one you get when nothing is applied.
 *
 * The call site is fixed too. This is the second line of defence, and it is
 * the one that matters for a BOOKMARK: somebody who saved
 * `/dashboard?period=week&branch=…` has no call site to fix.
 */
export default function ScheduleRedirect({ searchParams }: {
  searchParams: Record<string, string | string[] | undefined>
}) {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(searchParams)) {
    if (typeof v === "string") q.set(k, v)
    else if (Array.isArray(v)) for (const one of v) q.append(k, one)
  }
  const s = q.toString()
  redirect(s ? `/shifts?${s}` : "/shifts")
}
