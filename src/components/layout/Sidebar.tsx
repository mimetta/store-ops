"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import type { Profile } from "@/types/database"
import { canAny } from "@/lib/permissions"
import { SECTIONS, Icon, LOCK_ICON, ClosedTag, type NavItem } from "./nav-items"
import { useCollapsedSections } from "./nav-collapse"

interface SidebarProps {
  /** Counts to show beside a link, keyed by href. Supplied by the layout so
   *  the badge and the page it points at come from the SAME query — a badge
   *  that disagrees with its page is worse than no badge. */
  badges?: Record<string, number>
  profile: Profile | null
  /** Which deployment this is. See lib/build-stamp.ts. */
  build?: { sha: string; startedAt: string }
}

export default function Sidebar({ profile, build, badges }: SidebarProps) {
  /** A count beside a link, or nothing. Zero renders NOTHING rather than a
   *  "0" — a badge saying zero is a thing to look at that means there is
   *  nothing to look at. */
  const badge = (href: string) => {
    const n = badges?.[href] ?? 0
    if (n <= 0) return null
    return (
      <span className="shrink-0 rounded-full bg-brand-600 px-1.5 py-0.5 text-[10px]
                       font-semibold leading-none text-on-brand tabular-nums">
        {n > 99 ? "99+" : n}
      </span>
    )
  }
  const pathname   = usePathname()
  // Nav visibility comes from the same matrix the pages use — see
  // lib/permissions.ts. Nothing here re-derives permissions from portal_role.
  const visible = (item: NavItem) =>
    (!item.needs || canAny(profile, item.needs)) &&
    !(item.hiddenBy && canAny(profile, item.hiddenBy))

  // Folded sections, remembered, and shared with the phone's More sheet.
  const { collapsed, toggle } = useCollapsedSections()

  function checkActive(href: string): boolean {
    if (href === "/") return pathname === "/"
    return pathname === href || pathname.startsWith(href + "/")
  }

  function renderItem(item: NavItem) {
    // Closed: shown so people can see the shape of what is coming, and not
    // navigable. A <span> rather than a disabled <Link> because a link that
    // goes nowhere still looks like a link, and the page refuses anyway —
    // this is the courtesy, lib/closed-sections.ts is the rule.
    if (item.closed) {
      return (
        <span
          key={item.href}
          className="sidebar-link items-start py-2 opacity-60
                     cursor-not-allowed select-none"
          aria-disabled="true"
          title="Not open yet"
        >
          {/* The PADLOCK replaces the item's own icon rather than sitting
              beside it. A shut door should read as shut at a glance, and two
              icons in a 218px column is a row that scans as noise. */}
          <span className="shrink-0 mt-[3px]"><Icon d={LOCK_ICON} /></span>

          {/* ── THE NAME IS NEVER CLIPPED ────────────────────────────────
              It was. The tag sat BESIDE the label in a 218px column and won
              the fight for width, so Receive, Transfer, Adjustment, Stock
              count, Differences to check and Inventory all rendered as
              "Rec…", "Tran…", "Adju…" — the one thing a nav entry exists to
              say was the one thing cut.

              `truncate` is gone with it. Clipping was the mechanism, but
              the cause was asking two things to share a row that only fits
              one; truncate would simply find a new victim at a narrower
              size. The tag goes underneath, where it has the whole width
              and cannot compete. */}
          <span className="min-w-0 flex-1">
            <span className="block leading-tight">{item.label}</span>
            <span className="mt-1 block"><ClosedTag /></span>
          </span>
        </span>
      )
    }
    return (
      <Link
        key={item.href}
        href={item.href}
        className={checkActive(item.href) ? "sidebar-link-active" : "sidebar-link"}
      >
        <span className="shrink-0">{item.icon}</span>
        <span className="flex-1">{item.label}</span>
        {badge(item.href)}
      </Link>
    )
  }

  return (
    <aside className="hidden lg:flex w-[218px] shrink-0 bg-brown text-on-brand flex-col h-full overflow-y-auto">
      <nav className="flex-1 px-3 py-4 space-y-0.5">
        {/* The hardcoded "Dashboard" link that used to sit here is GONE.
            It pointed at `/`, which redirects to the Overview page — so
            the sidebar offered two entries, under two different names,
            for one screen. It was never even highlighted, because `/` is
            never the active path after the redirect.

            Overview is in SECTIONS below, where every other entry lives
            and where check:nav can see it. */}

        {/* A section disappears entirely when the role holds none of its
            capabilities — no empty headings, no links that lead to a
            "you don't have access" page. */}
        {SECTIONS.map(({ label, items }) => {
          const allowed = items.filter(visible)
          if (allowed.length === 0) return null

          // Overview has no heading — it is one link, not a section — so it
          // has nothing to click and must not become collapsible.
          if (!label) return <div key="overview">{allowed.map(renderItem)}</div>

          const shut = collapsed.has(label)
          return (
            <div key={label}>
              <button
                type="button"
                onClick={() => toggle(label)}
                aria-expanded={!shut}
                className="w-full flex items-center gap-1.5 px-3 pt-4 pb-1 text-left
                           text-[11px] uppercase tracking-wide
                           text-kf-palette-on-green-faint
                           hover:text-kf-palette-on-green-muted"
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none"
                     stroke="currentColor" strokeWidth="3" strokeLinecap="round"
                     strokeLinejoin="round"
                     className={`shrink-0 transition-transform ${shut ? "" : "rotate-90"}`}>
                  <path d="M9 6l6 6-6 6" />
                </svg>
                <span className="flex-1">{label}</span>
                {/* How many are hidden. A fold with no count is a section
                    somebody forgets they folded, and then reports the screen
                    inside it as missing. */}
                {shut && <span className="text-kf-palette-on-green-faint">{allowed.length}</span>}
              </button>
              {!shut && allowed.map(renderItem)}
            </div>
          )
        })}
      </nav>

      {profile?.chapter && (
        <div className="px-4 py-3 border-t border-kf-palette-deep-green-hover">
          <p className="text-[11px] text-kf-palette-on-green-faint mb-1">Chapter</p>
          <p className="text-sm text-on-brand font-medium">{profile.chapter}</p>
        </div>
      )}

      {/* Which build you are looking at. Three rounds of testing have been
          spent on findings about code that was not deployed; this is how
          that question gets answered from the device, not from a guess. */}
      {build && (
        <div className="px-4 py-2 border-t border-kf-palette-deep-green-hover">
          <p className="text-[10px] text-kf-palette-on-green-faint font-mono">build {build.sha}</p>
        </div>
      )}
    </aside>
  )
}
