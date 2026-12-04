import { redirect } from "next/navigation"

/**
 * `/dashboard` was the Overview page's address.
 *
 * ── WHY IT MOVED ──────────────────────────────────────────────────────────
 *
 * The sidebar offered two entries for ONE screen: a hardcoded "Dashboard"
 * pointing at `/`, and "Overview" pointing at `/dashboard`. `/` redirects
 * to `/dashboard`, so both arrived at the same place under two different
 * names — and the page's own heading said "Dashboard" while the menu said
 * "Overview". Nothing was duplicated except the words for it.
 *
 * One name now, and the address says it too.
 *
 * ── A REDIRECT, NOT A 404 ─────────────────────────────────────────────────
 *
 * `/dashboard` is in bookmarks, in browser history, and in the phone bar of
 * anybody who has not reloaded. A 404 teaches nothing. Kept as a stub for
 * the same reason `/`, `/schedule` and `/consumables` are.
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
export default function DashboardMoved({ searchParams }: {
  searchParams: Record<string, string | string[] | undefined>
}) {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(searchParams)) {
    if (typeof v === "string") q.set(k, v)
    else if (Array.isArray(v)) for (const one of v) q.append(k, one)
  }
  const s = q.toString()
  redirect(s ? `/overview?${s}` : "/overview")
}
