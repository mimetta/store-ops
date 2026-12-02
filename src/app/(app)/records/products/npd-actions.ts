"use server"

/**
 * Marking a product as new, with its own start and end.
 *
 * ── THREE MONTHS IS AN OFFER, NOT A RULE ──────────────────────────────────
 *
 * 088 computed the end as `start + 3 months` and the database believed it.
 * 110 stores the end instead, so this action takes both and the form
 * suggests three months. A launch that runs six weeks is now expressible,
 * which it was not.
 *
 * ── CLEARING IS BOTH, OR THE CHECK REFUSES ────────────────────────────────
 *
 * `products_npd_has_both_dates` allows both dates or neither. Passing one
 * is a half-finished edit, and with the end stored it would make the
 * product quietly stop being new with nothing on screen saying so.
 */

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { can } from "@/lib/permissions"
import type { Profile } from "@/types/database"

export interface NpdResult { ok: boolean; error?: string }

/** The end date the form offers. Mirrors `npd_window_end()` in SQL. */
export async function defaultNpdEnd(start: string): Promise<string> {
  const d = new Date(`${start}T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() + 3)
  return d.toISOString().slice(0, 10)
}

export async function setNpd(
  productId: string,
  /** Both, or both null to end the marking. */
  start: string | null,
  end: string | null,
): Promise<NpdResult> {
  const sb = createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) return { ok: false, error: "Not signed in." }
  const { data: profileRow } = await sb
    .from("profiles").select("*").eq("id", user.id).single()
  const profile = profileRow as Profile | null
  if (!can(profile, "settings")) {
    return { ok: false, error: "Marking a new product is for an admin or a manager." }
  }

  // Caught here for a sentence somebody can act on; the CHECK is what makes
  // it impossible by any route.
  if ((start === null) !== (end === null)) {
    return { ok: false, error: "A new product needs both a start and an end date." }
  }
  if (start && end && end <= start) {
    return { ok: false, error: "The end date has to be after the start date." }
  }

  const patch = start === null
    ? { npd_start_date: null, npd_end_date: null, npd_set_by: null, npd_set_at: null }
    : {
        npd_start_date: start, npd_end_date: end,
        npd_set_by: profile!.id, npd_set_at: new Date().toISOString(),
      }

  const { data, error } = await sb.from("products")
    .update(patch).eq("id", productId).select("id")
  if (error) return { ok: false, error: error.message }
  // Read back: an UPDATE filtered to zero rows by RLS returns no error.
  if (!data || data.length === 0) {
    return { ok: false, error:
      "The product was not changed and the database reported no error — " +
      "that is what a refused write looks like." }
  }

  revalidatePath("/records/products")
  revalidatePath("/settings/product")
  revalidatePath("/records/day")
  return { ok: true }
}
