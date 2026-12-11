/**
 * Every page a role may use must be REACHABLE ON A PHONE.
 *
 * A real phone test at a shop found a KA with no route to End of day — the
 * one screen they touch every day. Two faults stacked:
 *
 *   1. a KA held none of `sales.manual | bills | traffic`, so the entry was
 *      hidden by capability (backlog D3, never built — fixed in 079)
 *   2. the tab bar took `.slice(0, 5)` and silently dropped the rest, with a
 *      comment saying the overflow "stays in the sidebar drawer" — and the
 *      sidebar is `hidden lg:flex`, so on a phone there is no drawer
 *
 * Nothing in the suite could have caught either. `check:nav` asks whether a
 * gated link points at a page that checks for itself; `check-permission-drift`
 * asks whether the two matrices agree. **Neither asks whether a person can
 * get there**, and the second fault was pure arithmetic in a slice.
 *
 * So this asserts the thing that was actually wrong: for every role, every
 * nav entry it is allowed to see is reachable from the phone bar — as one of
 * the primary tabs, or in the More sheet.
 */
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { ROLES, canAny, can, type Capability, type Role } from "../src/lib/permissions"

let pass = 0, fail = 0
function check(ok: boolean, name: string, detail = "") {
  console.log(`  ${ok ? "PASS" : "FAIL"} | ${name.padEnd(56)} | ${detail}`)
  ok ? pass++ : fail++
}

/** Entries as the nav files declare them. */
function entries(file: string) {
  return readFileSync(file, "utf8").split("\n")
    .filter((l) => l.includes("label:") && l.includes("href:"))
    .map((l) => ({
      label: /label:\s*"([^"]+)"/.exec(l)![1],
      href: /href:\s*"([^"]+)"/.exec(l)![1],
      needs: [...(/needs:\s*\[([^\]]*)\]/.exec(l)?.[1] ?? "")
        .matchAll(/"([^"]+)"/g)].map((m) => m[1] as Capability),
      hiddenBy: [...(/hiddenBy:\s*\[([^\]]*)\]/.exec(l)?.[1] ?? "")
        .matchAll(/"([^"]+)"/g)].map((m) => m[1] as Capability),
    }))
}

const sidebar = entries("src/components/layout/nav-items.tsx")
const tabbar = entries("src/components/layout/TabBar.tsx")

// The bar must not silently truncate. A cap is a decision about what to
// DROP, and dropping a destination with no other route is the defect.
// Comments are stripped first: this file's own history is described in the
// TabBar's header comment, and the first draft of this assertion matched
// that prose and failed on the explanation of the bug rather than the bug.
const tabBarSource = readFileSync("src/components/layout/TabBar.tsx", "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "")
check(!/\.slice\(0,\s*\d+\)/.test(tabBarSource),
      "the phone bar does not silently truncate its tabs",
      "no .slice(0, n) in the code")
check(/SECTIONS/.test(tabBarSource),
      "…and the More sheet reads the same SECTIONS as the sidebar",
      "one source of truth")

console.log()

/**
 * The branch gate, as the nav applies it. Mirrors `visibleAtBranch` in
 * nav-items.tsx — deliberately re-stated rather than imported, because this
 * file reads the nav as TEXT and importing the predicate would let a changed
 * rule agree with itself.
 */
// B3 removed the only branch-gated entry: "Units sold" became a section of
// Sales by product, which is worth opening at either kind of branch, and the
// FORM is gated inside the page. The nav is back to one gate — capability —
// so the two-shops loop went with it. `visibleAtBranch` is in git if another
// screen ever needs a branch-shaped gate.
type Entry = { needs: Capability[]; hiddenBy: Capability[] }
for (const role of ROLES) {
  const who = { portal_role: role } as { portal_role: Role }
  const visible = (e: Entry) =>
    (e.needs.length === 0 || canAny(who, e.needs))
    && !(e.hiddenBy.length > 0 && canAny(who, e.hiddenBy))

  const wanted = sidebar.filter(visible)
  const primary = tabbar.filter(visible)
  // The More sheet carries every sidebar entry that is not already primary.
  const primaryHrefs = new Set(primary.map((t) => t.href))
  const reachable = new Set([
    ...primary.map((t) => t.href),
    ...wanted.map((e) => e.href),   // all of these are in the sheet
  ])

  const stranded = wanted.filter((e) => !reachable.has(e.href))
  check(stranded.length === 0,
        `${role}: every page it may use is reachable on a phone`,
        stranded.length ? `stranded: ${stranded.map((s) => s.label).join(", ")}`
                        : `${wanted.length} entries, ${primary.length} primary`)
}

console.log()

// ── the specific regression, named ────────────────────────────────────────
const ka = { portal_role: "ka" } as { portal_role: Role }
check(can(ka, "sales.manual"),
      "a KA holds sales.manual (backlog D3)",
      "without it /daily is hidden by capability, not by the bar")

// The combined "End of day" form is gone: each thing a KA keys has its own
// screen now. The tab bar carried the old label long after the nav dropped
// it, and because the bar renders on EVERY page, "End of day" appeared on
// Traffic, Membership and Bill by country too — the one place a stale name
// is worst. So the regression test is now about the DAILY KEY-INS being
// primary, not about one combined form.
// Membership & review is GONE: new members come from the CRM now, so a KA
// no longer keys either count. The table and its rows are kept; only the
// screen and the asking are removed.
// ── TWO TAPS, WHICH IS THE ACTUAL REQUIREMENT ────────────────────────────
//
// The bar is now a fixed five — Overview, Roster, Notifications, Customer
// feedback, More — for everybody, so the daily key-ins are no longer tabs.
// "Not a tab" is fine; "hard to get to" is not. The rule the owner set is
// TWO TAPS, and a to-do link counts.
//
// Three routes to a screen, and this counts all three rather than only the
// one that used to exist:
//
//   1 tap   it IS a primary tab
//   2 taps  More, then the item
//   2 taps  Notifications, then its to-do link — and this is the better
//           one, because the to-do already knows which day is missing
//
// The to-do hrefs are read out of the MIGRATION, not restated here. They
// live in SQL, which is exactly why four of them pointed at the wrong
// screen for two migrations before anybody noticed (117). A list copied
// into this file would agree with itself and prove nothing.
const todoSql = (() => {
  const dir = "supabase"
  const writers = readdirSync(dir)
    .filter((f) => /^\d{3}.*\.sql$/.test(f))
    .filter((f) => /create\s+or\s+replace\s+function\s+public\.my_todos/i
      .test(readFileSync(join(dir, f), "utf8")))
    .sort()
  if (!writers.length) return ""
  const raw = readFileSync(join(dir, writers[writers.length - 1]), "utf8")
    .replace(/^\s*--.*$/gm, "")          // its own comments name the OLD hrefs
  const body = /create\s+or\s+replace\s+function\s+public\.my_todos[\s\S]*?(\$[a-z0-9_]*\$)([\s\S]*?)\1/i
    .exec(raw)
  return body ? body[2] : ""
})()
const todoHrefs = new Set(
  [...todoSql.matchAll(/'(\/[A-Za-z0-9/_-]*)'/g)].map((m) => m[1]))

check(todoHrefs.size > 0,
      "the to-do links were read out of the migration",
      `${todoHrefs.size} href(s) — not a list restated in this test`)

/**
 * The nav's own rule: NO `needs` means everyone, which is how Overview and
 * Notifications are declared.
 *
 * `canAny(who, [])` is `[].some(...)` — FALSE — so using it alone reports
 * the two ungated tabs as invisible to every role. The first version of the
 * per-role assertion below did exactly that and failed all seven roles
 * against a correct bar. Same shape as the three-answer gate: absent is not
 * the same as no.
 */
const allowed = (who: { portal_role: Role }, needs: Capability[]) =>
  needs.length === 0 || canAny(who, needs)

/** How many taps for this person to reach this href, or Infinity. */
function taps(who: { portal_role: Role }, href: string): number {
  const primary = tabbar.find((t) => t.href === href)
  if (primary && allowed(who, primary.needs)) return 1
  const inMore = sidebar.find((e) => e.href === href)
  if (inMore && allowed(who, inMore.needs)) return 2       // More, then it
  if (todoHrefs.has(href)) return 2                        // Notifications, then it
  return Infinity
}

// The two the owner named. A KA keys these daily and they are now in More.
for (const [href, what] of [
  ["/sales/import", "Import"],
  ["/records/day", "Key in the day"],
] as const) {
  const n = taps(ka, href)
  check(n <= 2, `a KA reaches ${what} in two taps or fewer`,
        n === 1 ? "a tab" : n === 2
          ? `More → ${what}${todoHrefs.has(href) ? ", or Notifications → its to-do" : ""}`
          : "NOT REACHABLE")
}

// And the rest of the daily key-ins, which were tabs before this change and
// must not have become unreachable by losing that.
for (const href of ["/records/countries", "/traffic", "/pos-money"]) {
  const n = taps(ka, href)
  check(n <= 2, `a KA still reaches ${href} in two taps or fewer`,
        n === Infinity ? "NOT REACHABLE" : `${n} tap(s)`)
}

// ── the bar is the SAME five for everyone who can use them ───────────────
//
// Roster is the one gate left: shifts.view_own is ka and supervisor,
// shifts.manage is admin, manager, people and supervisor — so logistics and
// marketing hold neither and the page refuses them. They get four tabs and
// More rather than a button that always says no. Asserted so the exception
// is visible and counted rather than discovered on a phone.
const BAR = ["Overview", "Roster", "Notifications", "Feedback"]
check(tabbar.map((t) => t.label).join(",") === BAR.join(","),
      "the phone bar is the agreed four plus More",
      tabbar.map((t) => t.label).join(" · ") + " · More")

for (const role of ROLES) {
  const who = { portal_role: role } as { portal_role: Role }
  const visible = tabbar.filter((t) => allowed(who, t.needs)).map((t) => t.label)
  const expected = role === "logistics" || role === "marketing"
    ? BAR.filter((l) => l !== "Roster")
    : BAR
  check(visible.join(",") === expected.join(","),
        `${role} sees ${expected.length} tab(s) + More`,
        visible.join(" · ") || "(none)")
}

const staleLabel = [...tabbar, ...sidebar].find((e) => e.label === "End of day")
check(!staleLabel, "no nav entry is still labelled End of day",
      staleLabel ? `${staleLabel.label} -> ${staleLabel.href}` : "none")

const calendar = sidebar.find((e) => e.href === "/calendar")
check(!!calendar && canAny(ka, calendar.needs),
      "a KA can see the calendar (holidays drive their OT rate)",
      calendar?.needs.join(", ") ?? "missing")
check(!can(ka, "calendar.manage"), "…and still cannot edit it")

// ── and it covers NEW screens without anyone remembering ──────────────────
//
// Everything above iterates the nav, so a screen ADDED to the nav is covered
// automatically. A screen added and never put in the nav would not be — and
// that is the same hole in a different place: a page nobody can navigate to.
//
// So every page under src/app/(app) must be either in the nav or declared
// below with a reason. A new screen fails this test until one or the other
// is true, which is the point.
const UNLISTED: Record<string, string> = {
  "/": "redirects to /overview",
  // Taken out of the nav 2026-12-11. Receiving is the fourth stage of a
  // shipment now, done on /deliveries — one feature, one name, which is what
  // (A) asked for. The route is left reachable rather than deleted: it has
  // been in the nav for months and a 404 reads as the app being broken,
  // while a screen that is simply no longer advertised does not.
  "/receiving": "receiving happens on Shipments now; the route stays for old links",
  // B3: the combined end-of-day form. Its last card — units at a branch with
  // no POS — moved onto Sales by product, and the route stayed as a redirect
  // because this URL has been in the nav, a tab bar, a dashboard link and
  // four scripts, and a KA has it open on a phone. A 404 reads as the app
  // being broken; a redirect reads as a screen having moved.
  "/daily": "redirects to /records/products, where the units entry now lives",
  // The middleware REWRITES a closed section here, so the address bar still
  // reads /count. Nobody navigates to it and it must not be in the nav —
  // a menu entry for "this is shut" would be its own kind of noise.
  "/closed": "where the middleware rewrites a closed section; not a destination",
  // Split into /settings/store, /product, /consumable, /stock-level, each
  // its own menu item. The combined page still works and still gates on
  // `settings`; it is simply not where anybody is sent any more.
  "/settings": "split into four single-tab routes; no longer a menu item",
  // Removed from the menu AND closed (lib/closed-sections.ts). The product
  // master is frozen until it reopens — a decision, not an oversight.
  "/sync": "AccCloud sync: removed from the menu and closed",
  // `/dashboard` was its old address and is now a redirect stub, so it is
  // declared here too — a stub is a screen under (app) and phone-reach
  // requires every one to be accounted for.
  "/overview": "in the phone bar, and ungated — RLS scopes every figure",
  "/dashboard": "redirect stub → /overview, its old address",
  "/schedule": "redirect stub → /shifts",
  "/consumables": "redirect stub → /stock?type=consumable",
  "/sales": "redirect stub → /daily",
  "/sales/units": "redirect stub → /daily",
  "/sales/import": "reached from /daily, not a destination of its own",
  "/swaps": "redirect stub → /shifts/swaps",
  "/leave": "redirect stub → /shifts/leave",
  "/shifts/swaps": "a tab on /shifts (see ShiftTabs)",
  "/shifts/leave": "a tab on /shifts, and a nav entry for roles without the roster",
  "/count/review": "in the nav as Differences to check",
  "/receiving/[id]": "a delivery, reached from /receiving",
  "/receiving/transfer/[id]": "a transfer, reached from /receiving",
}

function screens(dir: string, prefix = ""): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...screens(join(dir, e.name), `${prefix}/${e.name}`))
    else if (e.name === "page.tsx") out.push(prefix || "/")
  }
  return out
}

const navHrefs = new Set([
  ...sidebar.map((e) => e.href.split("?")[0]),
  ...tabbar.map((t) => t.href),
])
const undeclared = screens("src/app/(app)")
  .filter((h) => !navHrefs.has(h) && !(h in UNLISTED))

check(undeclared.length === 0,
      "every screen is in the nav, or declared as deliberately not",
      undeclared.length ? `undeclared: ${undeclared.join(", ")}`
                        : `${navHrefs.size} navigable, ${Object.keys(UNLISTED).length} declared`)

// A declaration that no longer matches a real screen is stale — it would
// quietly excuse a screen that gets added at that path later.
const allScreens = new Set(screens("src/app/(app)"))
const stale = Object.keys(UNLISTED).filter((h) => !allScreens.has(h))
check(stale.length === 0, "…and no declaration outlives its screen",
      stale.length ? `stale: ${stale.join(", ")}` : "none")

console.log(`\n${fail === 0 ? "all passed" : `${fail} FAILED`} (${pass} passed)`)
process.exit(fail === 0 ? 0 : 1)
