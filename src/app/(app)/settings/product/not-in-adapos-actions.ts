"use server"

/**
 * Switching off products AdaPOS does not carry.
 *
 * ── OFF, NEVER GONE ───────────────────────────────────────────────────────
 *
 * `active = false`. Nothing here deletes, and it could not if it tried:
 * 058 and 059 made every key pointing at a product RESTRICT precisely so a
 * product cannot be erased out from under its own history. A product that
 * sold once is part of a bill somebody was given.
 *
 * ── CONSUMABLES ARE NOT OFFERED ───────────────────────────────────────────
 *
 * Bags, papers, stickers and anything on the weekly count list stay as
 * typed products whether or not AdaPOS carries them — AdaPOS sells
 * finished goods and does not know about a roll of stickers. The grouping
 * lives in `products_not_in_adapos` (107) rather than here, and this action
 * RE-READS it rather than trusting the ids it was handed: a list posted
 * from a browser is a request, not a fact.
 */

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { can } from "@/lib/permissions"
import type { Profile } from "@/types/database"

export interface SwitchOffResult {
  ok: boolean
  error?: string
  switchedOff?: number
  /** Ids asked for that the view does not offer — refused, and named. */
  refused?: string[]
}

export async function switchOffNotInAdapos(ids: string[]): Promise<SwitchOffResult> {
  const sb = createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) return { ok: false, error: "Not signed in." }
  const { data: profileRow } = await sb
    .from("profiles").select("*").eq("id", user.id).single()
  if (!can(profileRow as Profile | null, "settings")) {
    return { ok: false, error: "Switching a product off is for an admin or a manager." }
  }
  if (!ids.length) return { ok: false, error: "Nothing was ticked." }

  // Re-read the view rather than trusting the ids posted here.
  //
  // `may_switch_off` is the view's own brake and carries all three rules:
  // not a consumable of ours, not seen by any AdaPOS file in 90 days, and
  // 90 days of bills actually imported to have been absent from. One
  // definition, in the database, so a stale page cannot beat it and this
  // action cannot drift from the screen.
  // rows: bounded — only the ids the person ticked, re-read before writing
  const { data: offerable, error: readErr } = await sb
    .from("products_to_review")
    .select("id")
    .eq("may_switch_off", true)
    .in("id", ids)
  if (readErr) return { ok: false, error: `Could not re-check the list: ${readErr.message}` }

  const allowed = new Set((offerable ?? []).map((r) => r.id as string))
  const refused = ids.filter((i) => !allowed.has(i))
  if (allowed.size === 0) {
    return { ok: false, error:
      "None of those can be switched off — they are consumables, an AdaPOS " +
      "file has since carried them, or there is not yet 90 days of bill " +
      "history to call anything discontinued. Nothing was changed.", refused }
  }

  const { data, error } = await sb.from("products")
    .update({ active: false })
    .in("id", [...allowed])
    .select("id")
  if (error) return { ok: false, error: `Could not switch them off: ${error.message}` }
  // Read back: an UPDATE filtered to zero rows by RLS returns no error.
  if (!data || data.length === 0) {
    return { ok: false, error:
      "Nothing was changed and the database reported no error — that is what " +
      "a refused write looks like." }
  }

  revalidatePath("/settings/product")
  return { ok: true, switchedOff: data.length, refused }
}
