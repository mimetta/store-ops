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
export default function DashboardMoved() {
  redirect("/overview")
}
