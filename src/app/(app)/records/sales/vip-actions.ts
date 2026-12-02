"use server"

/**
 * Marking a bill VIP by hand, or un-marking one the rule caught.
 *
 * ── THIS MOVES MONEY ──────────────────────────────────────────────────────
 *
 * `commission_inputs` deducts a VIP bill's whole net from the pool, so
 * every call here changes what somebody is paid. That is why the override
 * carries WHO, WHEN and WHY — a CHECK constraint refuses it otherwise, so
 * the attribution cannot be skipped by any route, not just this one.
 *
 * The reason is required and is not a formality: "why is this bill not VIP"
 * is the question somebody will ask three months later when the pool does
 * not match the discount report.
 */

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { can } from "@/lib/permissions"
import type { Profile } from "@/types/database"

export interface VipResult { ok: boolean; error?: string }

export async function setVipOverride(
  billId: string,
  /** true = VIP, false = not VIP, null = clear and go back to the rule. */
  decision: boolean | null,
  reason: string,
): Promise<VipResult> {
  const sb = createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) return { ok: false, error: "Not signed in." }
  const { data: profileRow } = await sb
    .from("profiles").select("*").eq("id", user.id).single()
  const profile = profileRow as Profile | null
  // `settings` — admin and manager. NOT `bills`, which a KA holds: a KA
  // keys what happened, and this decides what counts toward a pool they
  // are themselves paid from.
  if (!can(profile, "settings")) {
    return { ok: false, error: "Marking a bill VIP by hand is for an admin or a manager." }
  }

  const why = reason.trim()
  if (decision !== null && !why) {
    return { ok: false, error: "Give a reason — it is what the next person reads." }
  }

  const patch = decision === null
    ? { vip_override: null, vip_override_by: null,
        vip_override_at: null, vip_override_reason: null }
    : { vip_override: decision, vip_override_by: profile!.id,
        vip_override_at: new Date().toISOString(), vip_override_reason: why }

  const { data, error } = await sb.from("sales_bills")
    .update(patch).eq("id", billId).select("id")
  if (error) return { ok: false, error: error.message }
  // Read back: an UPDATE filtered to zero rows by RLS returns no error.
  if (!data || data.length === 0) {
    return { ok: false, error:
      "The bill was not changed and the database reported no error — that is " +
      "what a refused write looks like." }
  }

  revalidatePath("/records/sales")
  revalidatePath("/commission")
  return { ok: true }
}
