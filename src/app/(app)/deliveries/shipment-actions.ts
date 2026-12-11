"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"

/**
 * The five things anybody does to a shipment.
 *
 * Each is a thin wrapper over 131's SECURITY DEFINER function. The RULES are
 * in the database — capability, stage and branch checked together — and are
 * NOT restated here. Two copies of a rule is how they drift apart, which is
 * the whole lesson of the Cash screen's Remove button: the screen shows the
 * control and reports whatever the database answers.
 *
 * Every one returns `{ ok }` or `{ error }` rather than throwing, because the
 * caller is a form and a thrown error there is a blank screen.
 */

type Result = { ok: true } | { ok: false; error: string }

async function callRpc(fn: string, args: Record<string, unknown>): Promise<Result> {
  const supabase = createClient()
  const { error } = await supabase.rpc(fn, args)
  if (error) return { ok: false, error: error.message }
  revalidatePath("/deliveries")
  return { ok: true }
}

export async function requestShipment(args: {
  branchId: string
  dateWanted: string
  note?: string
  address?: string
  contact?: string
  conditions?: string
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const supabase = createClient()
  const { data, error } = await supabase.rpc("request_shipment", {
    p_branch: args.branchId,
    p_date_wanted: args.dateWanted,
    p_note: args.note || null,
    p_address: args.address || null,
    p_contact: args.contact || null,
    p_conditions: args.conditions || null,
  })
  if (error) return { ok: false, error: error.message }
  revalidatePath("/deliveries")
  // The id comes back so the form can attach the DOI or SO to the shipment
  // it has just made — the document cannot be uploaded earlier, because the
  // path is namespaced by a delivery id that does not exist until now.
  return { ok: true, id: data as string }
}

export async function scheduleShipment(args: {
  deliveryId: string
  date: string
  slot: "morning" | "afternoon"
  time?: string
}): Promise<Result> {
  return callRpc("schedule_shipment", {
    p_delivery: args.deliveryId,
    p_date: args.date,
    p_slot: args.slot,
    p_time: args.time || null,
  })
}

export async function dispatchShipment(deliveryId: string): Promise<Result> {
  return callRpc("dispatch_shipment", { p_delivery: deliveryId })
}

export async function checkInShipment(args: {
  deliveryId: string
  outcome: "in_full" | "problem"
  note?: string
}): Promise<Result> {
  return callRpc("check_in_shipment", {
    p_delivery: args.deliveryId,
    p_outcome: args.outcome,
    p_note: args.note || null,
  })
}

export async function cancelShipment(args: {
  deliveryId: string
  reason: string
}): Promise<Result> {
  return callRpc("cancel_shipment", {
    p_delivery: args.deliveryId,
    p_reason: args.reason,
  })
}
