import { redirect } from "next/navigation"

/**
 * Consumables moved into /stock.
 *
 * It was the same screen: the same tables, the same writes — a stock_levels
 * upsert with a stock_movements row beside it — differing only in
 * `products.type`. Two copies meant consumables got the smaller half of the
 * features (347 lines against 868) and both would have needed converting.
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
export default function ConsumablesRedirect({ searchParams }: {
  searchParams: Record<string, string | string[] | undefined>
}) {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(searchParams)) {
    if (typeof v === "string") q.set(k, v)
    else if (Array.isArray(v)) for (const one of v) q.append(k, one)
  }
  const s = q.toString()
  // `&`, not `?` — this target already carries one. The generic version of
  // this stub produced `/stock?type=consumable?period=day`, which is two
  // query strings and parses as a `type` of "consumable?period=day".
  redirect(s ? `/stock?type=consumable&${s}` : "/stock?type=consumable")
}
