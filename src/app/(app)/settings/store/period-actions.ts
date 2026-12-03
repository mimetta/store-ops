"use server"

/**
 * Opening and closing a shop, with dates.
 *
 * ── WRITE THE PERIOD, NEVER `active` ──────────────────────────────────────
 *
 * 111 made `branches.active` follow from `shop_open_periods` by trigger.
 * So setting `active` directly is a write the next period change silently
 * overrules — the control would look like it worked and then undo itself.
 * Every path here writes a PERIOD and lets the trigger do the rest.
 *
 * The Shop list's existing Activate/Deactivate button is the one that used
 * to write `active`. It now calls these.
 *
 * ── A SHOP THAT REOPENS IS THE SAME SHOP ──────────────────────────────────
 *
 * Closing sets `closed_on` on the open period; reopening INSERTS a second
 * one. The history is additive and every row the shop owns — sales, staff,
 * feedback — stays attached to it. A unique index enforces one open period
 * at a time, so "is it trading" never has two answers.
 */

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { can } from "@/lib/permissions"
import type { Profile } from "@/types/database"

export interface PeriodResult { ok: boolean; error?: string }

async function guard() {
  const sb = createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) return { sb, profile: null as Profile | null, error: "Not signed in." }
  const { data: row } = await sb.from("profiles").select("*").eq("id", user.id).single()
  const profile = row as Profile | null
  if (!can(profile, "settings")) {
    return { sb, profile, error: "Opening or closing a shop is for an admin or a manager." }
  }
  return { sb, profile, error: null as string | null }
}

/** Close the shop's open period. The trigger deactivates it. */
export async function closeShop(
  branchId: string, closedOn: string, note: string,
): Promise<PeriodResult> {
  const { sb, profile, error } = await guard()
  if (error) return { ok: false, error }

  const { data: open, error: readErr } = await sb
    .from("shop_open_periods")
    .select("id, opened_on")
    .eq("branch_id", branchId).is("closed_on", null).maybeSingle()
  if (readErr) return { ok: false, error: readErr.message }
  if (!open) return { ok: false, error: "That shop is already closed." }

  // The CHECK refuses it anyway; caught here for a sentence somebody can
  // act on rather than a constraint name.
  if (closedOn < (open.opened_on as string)) {
    return { ok: false, error:
      `It opened on ${open.opened_on}, so it cannot have closed on ${closedOn}.` }
  }

  const { data, error: wErr } = await sb.from("shop_open_periods")
    .update({
      closed_on: closedOn,
      note: note.trim() || null,
      recorded_by: profile!.id,
    })
    .eq("id", open.id).select("id")
  if (wErr) return { ok: false, error: wErr.message }
  // Read back: an UPDATE filtered to zero rows by RLS returns no error.
  if (!data || data.length === 0) {
    return { ok: false, error:
      "Nothing was closed and the database reported no error — that is what " +
      "a refused write looks like." }
  }

  revalidatePath("/settings/store")
  return { ok: true }
}

/** Open a new period. The trigger activates the shop. */
export async function openShop(
  branchId: string, openedOn: string, note: string,
): Promise<PeriodResult> {
  const { sb, profile, error } = await guard()
  if (error) return { ok: false, error }

  const { data, error: wErr } = await sb.from("shop_open_periods")
    .insert({
      branch_id: branchId,
      opened_on: openedOn,
      note: note.trim() || null,
      recorded_by: profile!.id,
    })
    .select("id")
  if (wErr) {
    // 23505 is the one-open-period index. Said in words rather than as a
    // constraint name, because it is a real and reasonable mistake.
    if (wErr.code === "23505") {
      return { ok: false, error: "That shop is already open — close the current period first." }
    }
    return { ok: false, error: wErr.message }
  }
  if (!data || data.length === 0) {
    return { ok: false, error:
      "Nothing was opened and the database reported no error — that is what " +
      "a refused write looks like." }
  }

  revalidatePath("/settings/store")
  return { ok: true }
}
