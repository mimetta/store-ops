"use server"

/**
 * Taking AdaPOS's name for a product we already have.
 *
 * AdaPOS is the product master (107), so where the name on the latest bill
 * differs from ours, AdaPOS is right by decision. The screen still shows
 * both and writes nothing until a press — the decision removed the
 * per-product QUESTION, not the look before you leap.
 */

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { can } from "@/lib/permissions"
import type { Profile } from "@/types/database"

export interface TakeNamesResult {
  ok: boolean
  error?: string
  changed?: number
  /** Ids asked for that the view no longer reports as differing. */
  skipped?: number
}

export async function takeAdaposNames(productIds: string[]): Promise<TakeNamesResult> {
  const sb = createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) return { ok: false, error: "Not signed in." }
  const { data: profileRow } = await sb
    .from("profiles").select("*").eq("id", user.id).single()
  if (!can(profileRow as Profile | null, "settings")) {
    return { ok: false, error: "Renaming a product is for an admin or a manager." }
  }
  if (!productIds.length) return { ok: false, error: "Nothing was ticked." }

  // Re-read the view rather than trusting the names posted from the
  // browser. A page open for ten minutes may be proposing a name a newer
  // bill has already replaced, and the NAME is what gets written — taking
  // it from the request would let a stale page set a stale name.
  // rows: bounded — only the ids the person ticked, which is at most
  // what one screen showed them
  const { data: rows, error: readErr } = await sb
    .from("bill_name_differences")
    .select("product_id, adapos_name")
    .in("product_id", productIds)
  if (readErr) return { ok: false, error: `Could not re-check the names: ${readErr.message}` }

  const fresh = (rows ?? []) as { product_id: string; adapos_name: string }[]
  if (fresh.length === 0) {
    return { ok: false, error:
      "None of those differ from AdaPOS any more — the list has moved on. " +
      "Nothing was changed." }
  }

  // One statement per product: each takes a different name, and there is no
  // batch form of that.
  //
  // `source` is deliberately absent. It records who CREATED a row; taking a
  // better name is not a change of provenance. That is the defect the
  // AccCloud sync shipped.
  let changed = 0
  for (const r of fresh) {
    const { data, error } = await sb.from("products")
      .update({ name: r.adapos_name }).eq("id", r.product_id).select("id")
    if (error) return { ok: false, error: `Could not rename: ${error.message}` }
    // Read back: an UPDATE filtered to zero rows by RLS returns no error.
    if (!data || data.length === 0) {
      return { ok: false, error:
        "A product was not renamed and the database reported no error — " +
        "that is what a refused write looks like. Nothing further was saved." }
    }
    changed++
  }

  revalidatePath("/sales/import")
  revalidatePath("/settings/product")
  return { ok: true, changed, skipped: productIds.length - fresh.length }
}
