"use client"

import { useState } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import type { Profile } from "@/types/database"
import { canAny, type Capability } from "@/lib/permissions"
import { SECTIONS, Icon, LOCK_ICON, ClosedTag } from "./nav-items"
import { useCollapsedSections } from "./nav-collapse"

/**
 * Mobile bottom tab bar.
 *
 * Hidden from lg up, where the sidebar takes over. On a phone a KA works
 * one-handed on the shop floor, so the primary destinations sit under the
 * thumb rather than behind a hamburger.
 *
 * ── WHY THERE IS A "MORE" TAB ─────────────────────────────────────────────
 *
 * There did not used to be one. The bar took the first five entries a role
 * could see — `.slice(0, 5)` — and silently dropped the rest, with a comment
 * saying the overflow "stays in the sidebar drawer". **The sidebar is
 * `hidden lg:flex`. There is no drawer on a phone.** Anything past the fifth
 * tab was unreachable on the device the work is done on.
 *
 * A real phone test at a shop found it: a KA saw Dashboard, Stock, Receive
 * and Differences, and had no route to End of day — the one screen they
 * touch every day. Two faults stacked (the KA also held none of the
 * capabilities /daily needs, fixed in 079), and the cap would have hidden it
 * even after the grant for any role with more tabs.
 *
 * So: four primary tabs, and a More sheet carrying EVERYTHING ELSE the role
 * can reach, grouped exactly as the sidebar groups it. Nothing is dropped.
 */

interface Tab {
  label: string
  href: string
  d: string
  needs?: readonly Capability[]
}

/**
 * The four that earn a permanent place: what a KA does on the floor.
 * Everything else — including the rest of the sidebar — is in More.
 */
/**
 * The five tabs, the same five for everybody.
 *
 * ── WHAT CHANGED AND WHY ──────────────────────────────────────────────────
 *
 * The bar used to be a capability-filtered slice of whatever seemed most
 * used — Bill by country, Deliveries, Feedback — so two roles saw a
 * different bar from each other and nobody could be told "it is the third
 * one along". Now it is a fixed shelf: Overview, Roster, Notifications,
 * Customer feedback, More. Everything else lives in More.
 *
 * ── THE ONE GATE LEFT, AND WHY IT IS NOT A BETRAYAL OF "EVERY ROLE" ───────
 *
 * Roster keeps its capability check. `shifts.view_own` is held by ka and
 * supervisor and `shifts.manage` by admin, manager, people and supervisor —
 * so **logistics and marketing hold neither** and the page refuses them.
 *
 * Showing them the tab anyway would be a fixed bar bought with a dead
 * button: tap it, get told no, every time. They see four tabs and More.
 *
 * DECIDED 2026-12-04, by the owner: logistics and marketing are OFFICE
 * STAFF and are not rostered. So the gate is correct and permanent, not a
 * gap waiting on a capability grant — do not "fix" it by adding
 * shifts.view_own to those two roles. It is a business fact about who works
 * a shop floor, and it is not derivable from anything in this database.
 *
 * ── TWO TAPS ──────────────────────────────────────────────────────────────
 *
 * Moving the daily key-ins into More does NOT bury them. More is one tap
 * and the item is the second, and Notifications is one tap with its to-do
 * link the second — and a to-do link is the better of the two, because it
 * arrives already knowing which day is missing. `tests/phone-reach.test.ts`
 * asserts the two-tap reach for a KA rather than leaving it to confidence;
 * the last nav bug here was arithmetic in a `.slice(0, 5)` that nobody had
 * written a test for.
 */
const PRIMARY: Tab[] = [
  // Ungated, as it always was: /overview has no capability check of its own
  // and RLS scopes every figure on it to the shops you may see.
  { label: "Overview", href: "/overview", d: "M3 13h8V3H3zM13 21h8V11h-8zM13 7h8V3h-8zM3 21h8v-4H3z" },
  { label: "Roster", href: "/shifts", d: "M3 3h18v18H3z M3 9h18 M9 21V9", needs: ["shifts.manage", "shifts.view_own"] },
  // Ungated for the same reason as Overview: every row is addressed to the
  // signed-in person at write time and every to-do is scoped inside
  // my_todos(). A gate here would be a second opinion free to drift.
  { label: "Notifications", href: "/notifications", d: "M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9 M13.73 21a2 2 0 01-3.46 0" },
  { label: "Feedback", href: "/feedback", d: "M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z", needs: ["feedback.record"] },
]

const MORE_ICON = "M4 6h16 M4 12h16 M4 18h16"

export default function TabBar({ profile, build, badges }: {
  profile: Profile | null
  /** Counts beside a link, keyed by href. See Sidebar. */
  badges?: Record<string, number>
  /** Which deployment this is — shown at the foot of the More sheet, because
   *  the phone is where the testing happens and where the question
   *  "is this the build with the fix in it" actually has to be answered. */
  build?: { sha: string; startedAt: string }
}) {
  const pathname = usePathname()
  const [open, setOpen] = useState(false)
  const { collapsed, toggle } = useCollapsedSections()

  const allowed = (needs?: readonly Capability[]) => !needs || canAny(profile, needs)
  const primary = PRIMARY.filter((t) => allowed(t.needs))

  // Everything the role can reach that is NOT already a primary tab. Read
  // from the same SECTIONS the sidebar uses, so a page added to one is in
  // the other by construction rather than by remembering.
  const primaryHrefs = new Set(primary.map((t) => t.href))
  const more = SECTIONS
    .map(({ label, items }) => ({
      label,
      items: items.filter(
        (i) => allowed(i.needs)
          && !(i.hiddenBy && canAny(profile, i.hiddenBy))
          && !primaryHrefs.has(i.href),
      ),
    }))
    .filter((s) => s.items.length > 0)

  if (primary.length === 0 && more.length === 0) return null

  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(href + "/")

  // A page reachable only through More still deserves to look reached.
  const moreIsActive = more.some((s) => s.items.some((i) => isActive(i.href)))

  return (
    <>
      {/* ── the sheet ─────────────────────────────────────────────────── */}
      {open && (
        <>
          <button
            aria-label="Close menu"
            onClick={() => setOpen(false)}
            className="lg:hidden fixed inset-0 z-40 bg-ink/20"
          />
          <div
            className="lg:hidden fixed inset-x-0 bottom-0 z-50 max-h-[70vh] overflow-y-auto
                       bg-surface border-t border-sand rounded-t-2xl"
            style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 64px)" }}
          >
            <div className="sticky top-0 bg-surface border-b border-sand px-4 py-3
                            flex items-center">
              <span className="text-[15px] font-medium text-ink flex-1">More</span>
              <button
                onClick={() => setOpen(false)}
                className="text-muted text-sm min-h-[44px] px-2"
              >
                Close
              </button>
            </div>
            {more.map(({ label, items }) => {
              const shut = collapsed.has(label)
              return (
              <div key={label}>
                {/* The SAME folded state as the sidebar — one hook, one key
                    in storage. A section folded on a laptop stays folded on
                    the phone, which is the only answer that does not make
                    the two surfaces feel like two apps. 48px tall, because
                    this is a thumb. */}
                <button
                  type="button"
                  onClick={() => toggle(label)}
                  aria-expanded={!shut}
                  className="w-full flex items-center gap-2 px-4 min-h-[44px]
                             text-left text-[11px] text-subtle"
                >
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none"
                       stroke="currentColor" strokeWidth="3" strokeLinecap="round"
                       strokeLinejoin="round"
                       className={`shrink-0 transition-transform ${shut ? "" : "rotate-90"}`}>
                    <path d="M9 6l6 6-6 6" />
                  </svg>
                  <span className="flex-1">{label}</span>
                  {shut && <span className="text-subtle/70">{items.length}</span>}
                </button>
                {!shut && items.map((i) => (
                  i.closed ? (
                    // Grey and not navigable. Same decision as the sidebar;
                    // the page refuses regardless.
                    <span
                      key={i.href}
                      aria-disabled="true"
                      className="flex items-center gap-3 px-4 min-h-[48px] text-sm
                                 text-subtle cursor-not-allowed select-none"
                    >
                      <span className="shrink-0"><Icon d={LOCK_ICON} /></span>
                      <span className="flex-1 truncate">{i.label}</span>
                      <ClosedTag />
                    </span>
                  ) : (
                  <Link
                    key={i.href}
                    href={i.href}
                    onClick={() => setOpen(false)}
                    aria-current={isActive(i.href) ? "page" : undefined}
                    className={`flex items-center gap-3 px-4 min-h-[48px] text-sm
                                ${isActive(i.href) ? "text-brown font-medium bg-panel/50" : "text-ink"}`}
                  >
                    <span className="shrink-0 text-muted">{i.icon}</span>
                    <span className="flex-1">{i.label}</span>
                    {(badges?.[i.href] ?? 0) > 0 && (
                      <span className="shrink-0 rounded-full bg-brand-600 px-1.5 py-0.5
                                       text-[10px] font-semibold leading-none text-on-brand
                                       tabular-nums">
                        {badges![i.href] > 99 ? "99+" : badges![i.href]}
                      </span>
                    )}
                  </Link>
                  )
                ))}
              </div>
              )
            })}

            {build && (
              <div className="px-4 py-3 mt-1 border-t border-sand">
                <p className="text-[11px] text-subtle font-mono">
                  build {build.sha}
                </p>
                <p className="text-[10px] text-subtle mt-0.5">
                  If this is not the build you expect, pull down to refresh.
                </p>
              </div>
            )}
          </div>
        </>
      )}

      {/* ── the bar ───────────────────────────────────────────────────── */}
      <nav
        aria-label="Main"
        className="lg:hidden fixed inset-x-0 bottom-0 z-40 flex bg-surface border-t border-sand"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        {primary.map((t) => {
          const active = isActive(t.href)
          return (
            <Link
              key={t.href}
              href={t.href}
              aria-current={active ? "page" : undefined}
              className={`relative flex-1 flex flex-col items-center justify-center gap-0.5
                          min-h-[52px] px-0.5 py-1.5 text-[10px] transition-colors
                          ${active ? "text-brown font-medium" : "text-muted"}`}
            >
              {active && (
                <span className="absolute top-1.5 right-[calc(50%-16px)] w-[7px] h-[7px] rounded-full bg-accent" />
              )}
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                   strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={t.d} />
              </svg>
              {t.label}
            </Link>
          )
        })}

        {more.length > 0 && (
          <button
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-label="More"
            className={`relative flex-1 flex flex-col items-center justify-center gap-0.5
                        min-h-[52px] px-0.5 py-1.5 text-[10px] transition-colors
                        ${open || moreIsActive ? "text-brown font-medium" : "text-muted"}`}
          >
            {moreIsActive && !open && (
              <span className="absolute top-1.5 right-[calc(50%-16px)] w-[7px] h-[7px] rounded-full bg-accent" />
            )}
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                 strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={MORE_ICON} />
            </svg>
            More
          </button>
        )}
      </nav>
    </>
  )
}
