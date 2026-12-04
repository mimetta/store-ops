import { createClient } from "@/lib/supabase/server"
import { bangkokToday } from "@/lib/day"
import type { Profile } from "@/types/database"
import type { BranchChoice } from "@/components/records/RecordFilters"

/**
 * What every Data Record view needs before it can draw anything: which
 * branch, which dates, and whether that branch has a POS at all.
 *
 * Resolved in ONE place. Four pages each deciding "what does `from` default
 * to" is four chances to disagree, and a reader comparing two of them would
 * have no way to tell a real difference from a different default.
 */
export interface RecordScope {
  branches: BranchChoice[]
  branchId: string
  branchName: string
  /** False for a consignment branch — no POS, so no bills. */
  posExport: boolean
  from: string
  to: string
}

export async function resolveScope(searchParams: {
  branch?: string; from?: string; to?: string
}): Promise<RecordScope | null> {
  const supabase = createClient()

  // `branches` is a reference table and 084 made it readable to anyone with
  // a role, so RLS does NOT scope this list — it only scopes the DATA. A
  // picker offering seven shops to somebody who may key at two is a picker
  // that produces an empty screen and a confused person.
  //
  // So the list is narrowed to the shops they actually work at, from
  // `my_branch_ids()` (102) — ONE definition of "their shops", so every
  // picker agrees. Somebody who sees all branches gets all of them.
  const [{ data }, { data: mine }] = await Promise.all([
    supabase.from("branches").select("id, name, pos_export")
      .eq("active", true).order("name"),
    supabase.rpc("my_branch_ids"),
  ])

  const all = (data ?? []) as { id: string; name: string; pos_export: boolean }[]
  const myIds = ((mine ?? []) as { branch_id: string; is_home: boolean }[])
  // A person with people-wide scope has no rows in my_branch_ids (it reads
  // their own profile), so "no rows" must NOT mean "no shops" — that would
  // lock an admin out of every picker. Fall back to the full list, which is
  // what RLS already allows them.
  const rows = myIds.length > 0
    ? all.filter((b) => myIds.some((m) => m.branch_id === b.id))
    : all
  if (!rows.length) return null

  const branches: BranchChoice[] = rows.map((b) => ({
    id: b.id, name: b.name, posExport: b.pos_export,
  }))

  // YOUR OWN BRANCH FIRST, if you have one.
  //
  // The previous default was "the first branch with bills", written for a
  // reader who sees every branch — for them, opening on Ecotopia's empty
  // consignment view looks broken. But `branches` is a reference table and
  // 084 made it readable to anyone with a role, so a KA sees all seven in
  // the selector. That default therefore landed a Siam Discovery KA on Talat
  // Noi: another shop's name at the top of the page, and RLS quietly
  // emptying the figures underneath it.
  //
  // It also hid the units entry B3 adds, because that is gated on the SCOPE
  // being a branch with no POS — and the scope was somebody else's.
  //
  // Reading the selector is not reading the data: `sales_product_rows` is
  // security_invoker, so the rows were always scoped correctly. What was
  // wrong was which branch the page opened on, which is the question every
  // other keying screen already answers with "yours".
  // Home shop first, then a shop with bills, then whatever is left. The
  // home shop is `my_branch_ids`'s first row by construction.
  const home = myIds.find((m) => m.is_home)?.branch_id ?? null
  const chosen = branches.find((b) => b.id === searchParams.branch)
    ?? branches.find((b) => b.id === home)
    ?? branches.find((b) => b.posExport)
    ?? branches[0]

  // This month to date, in Bangkok. `business_today()` is the rule
  // everywhere else and `current_date` has been wrong here before.
  const today = bangkokToday()
  const firstOfMonth = `${today.slice(0, 7)}-01`

  return {
    branches,
    branchId: chosen.id,
    branchName: chosen.name,
    posExport: chosen.posExport,
    from: searchParams.from || firstOfMonth,
    to: searchParams.to || today,
  }
}

/**
 * What a hand-keyed branch sees instead of an empty table.
 *
 * An empty table is a question, not an answer — and the project's own rule
 * is that absence must be shown as absence. A consignment branch has no
 * POS and never will have bills, so "no rows" is not "nothing sold today",
 * it is "this is not where that number lives".
 */
export const HAND_KEYED_NOTE =
  "This branch has no POS, so there are no bills to read. Its takings are " +
  "keyed by hand on Daily sales, and that is where its sales figure lives."

/**
 * The signed-in person's profile, for the capability check each view makes.
 *
 * The CHECK itself stays in the page, not in here. `check:nav` reads each
 * page directory for a `can()` call, and a gate hidden behind a helper is
 * invisible to it — which would turn a working check into one that passes
 * because it cannot see. The capability a page requires should be legible
 * in the page anyway.
 */
export async function currentProfile(): Promise<Profile | null> {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const { data } = await supabase.from("profiles").select("*").eq("id", user.id).single()
  return (data ?? null) as Profile | null
}

/** What somebody without `bills` sees. Named so all four agree. */
export const NO_BILLS_ACCESS = {
  title: "You do not have access to the sales records.",
  hint: "Bill-level figures are for admin, manager and supervisor. "
      + "Your branch's own totals are on Overview.",
}

/**
 * The shops the signed-in person works at, home first.
 *
 * ── ONE DEFINITION, BECAUSE THERE WERE THREE ──────────────────────────────
 *
 * Traffic, Bill by country and the Data Record views each built their own
 * branch list, and each would have needed its own fix for multi-shop. Three
 * copies of a rule is three chances to disagree, and the nav already taught
 * this project that lesson the expensive way.
 *
 * `my_branch_ids()` (102) is the single source: home shop first, then the
 * assigned ones alphabetically.
 *
 * ── "NO ROWS" MUST NOT MEAN "NO SHOPS" ────────────────────────────────────
 *
 * `my_branch_ids` reads the caller's own profile, so somebody with no home
 * shop and no assignments gets nothing back — and that includes every
 * admin, manager and office role, who are scoped by `sees_all_branches()`
 * instead. Treating empty as "no shops" would lock all of them out of every
 * picker.
 *
 * So empty falls back to the full active list, which is exactly what RLS
 * already permits them. The narrowing is a COURTESY to somebody who works
 * at two shops out of seven; the policy is still the rule.
 */
export async function myShops(): Promise<{
  branches: { id: string; name: string; posExport: boolean }[]
  homeId: string | null
}> {
  // ── WHY THIS IS ONE RPC AND NOT A QUERY ────────────────────────────────
  //
  // This used to read every active branch and then narrow it by
  // `my_branch_ids()` — with a fallback that is the whole problem:
  //
  //     mineRows.length ? list.filter(…) : list
  //
  // Somebody with NO profile_branches rows got EVERY ACTIVE BRANCH. That is
  // not a rare state: it is every manager, and it was every KA before the
  // multi-shop assignments existed. It also filtered nothing else — not
  // `has_staff`, not the store type, not whether the shop is open — so the
  // Cash picker offered a KA thirteen shops including two warehouses and a
  // shelf, defaulted to the first alphabetically, and that is how a day's
  // takings were keyed against Central Chiang Mai.
  //
  // `my_keyin_shops()` (123) answers the whole question in the database,
  // where can_access_branch already lives, and all four key-in screens ask
  // the same thing. rows: bounded — shops a person works at.
  const supabase = createClient()
  const { data } = await supabase.rpc("my_keyin_shops")
  const rows = (data ?? []) as {
    id: string; name: string; pos_export: boolean; is_home: boolean
  }[]
  return {
    branches: rows.map((b) => ({
      id: b.id, name: b.name, posExport: b.pos_export,
    })),
    homeId: rows.find((b) => b.is_home)?.id ?? null,
  }
}
