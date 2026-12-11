import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { can } from "@/lib/permissions"
import { bangkokToday, addDaysISO } from "@/lib/day"
import type { Profile } from "@/types/database"
import ShipmentsClient, {
  type BoardCell, type ComingRow, type WaitingRow, type ShopOption,
} from "./ShipmentsClient"

/**
 * Shipments — one screen, two jobs, decided by what the viewer holds.
 *
 * ── WHY NOT TWO PAGES ─────────────────────────────────────────────────────
 *
 * (A): "One shipment moves through four stages … Not two features." The old
 * split was /deliveries for scheduling and /receiving for the door, and the
 * same object appeared in both under different names. A KA opening this sees
 * what is coming to their shops; logistics sees every shop on a grid. Same
 * rows, same stages, same words.
 *
 * ── WHAT DECIDES WHICH ────────────────────────────────────────────────────
 *
 * `delivery.schedule` gets the board. Everybody else with `receiving` gets
 * their own shops. A manager holds both and sees the board, because that is
 * the fuller view and the request button sits on it.
 */

export const dynamic = "force-dynamic"

export default async function ShipmentsPage({
  searchParams,
}: {
  searchParams: { from?: string; view?: string }
}) {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect("/login")

  const { data: profileRow } = await supabase
    .from("profiles").select("*").eq("id", user.id).single()
  const profile = profileRow as Profile | null

  const canSchedule = can(profile, "delivery.schedule")
  const canRequest = can(profile, "delivery.request")
  const canReceive = can(profile, "receiving")

  if (!canSchedule && !canReceive) {
    return (
      <div className="p-6">
        <p className="empty-title">You do not have access to shipments.</p>
      </div>
    )
  }

  const today = bangkokToday()
  const view = searchParams.view === "month" ? "month" : "week"
  // Monday, so a week column always starts where a week starts.
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(searchParams.from ?? "")
    ? (searchParams.from as string)
    : today
  const from = view === "month" ? anchor.slice(0, 8) + "01" : mondayOf(anchor)
  const to = view === "month"
    ? addDaysISO(addMonthISO(from), -1)
    : addDaysISO(from, 6)

  let board: BoardCell[] = []
  let waiting: WaitingRow[] = []
  let shops: ShopOption[] = []
  let coming: ComingRow[] = []

  if (canSchedule) {
    // rows: bounded — shops x days, and delivery_board refuses over 62 days.
    const { data } = await supabase.rpc("delivery_board", { p_from: from, p_to: to })
    board = ((data ?? []) as Record<string, unknown>[]).map((r) => ({
      branchId: r.branch_id as string,
      branch: r.branch_name as string,
      group: (r.group_label as string) ?? "Other",
      groupOrder: Number(r.group_order ?? 99),
      date: r.on_date as string,
      deliveryId: (r.delivery_id as string) ?? null,
      reference: (r.reference as string) ?? null,
      status: (r.status as string) ?? null,
      slot: (r.slot as string) ?? null,
      exactTime: (r.exact_time as string) ?? null,
      note: (r.note as string) ?? null,
      documentsReady: !!r.documents_ready,
    }))

    // "Waiting to schedule" is simply the requested ones. Not a separate
    // table and not a flag: the stage already says it.
    // rows: bounded — a shop cannot have many outstanding requests at once,
    // and this is capped to keep a runaway list from becoming the page.
    const { data: w } = await supabase
      .from("deliveries")
      .select("id, branch_id, reference, date_wanted, notes, requested_at, branches(name)")
      .eq("status", "requested")
      .order("date_wanted", { ascending: true })
      .limit(200)
    waiting = ((w ?? []) as Record<string, unknown>[]).map((r) => ({
      id: r.id as string,
      branchId: r.branch_id as string,
      branch: ((r.branches as { name?: string } | null)?.name) ?? "—",
      reference: r.reference as string,
      dateWanted: (r.date_wanted as string) ?? null,
      note: (r.note ?? r.notes) as string | null,
    }))
  }

  if (canRequest) {
    // Answer 1: ANY shop. No my_keyin_shops here — that list is "shops you
    // key for", and a manager may order a shipment to a shop they have never
    // stood in. rows: bounded — thirteen shops.
    const { data: b } = await supabase
      .from("branches")
      .select("id, name, shop_group_code, deliver_to_address, receiving_contact, delivery_conditions")
      .eq("active", true)
      // store-type: own_store, consignment and popup all take shipments;
      // only office does not, excluded by NEGATION so a new type is offered
      // rather than silently dropped.
      .neq("store_type", "office")
      .order("name")
    shops = ((b ?? []) as Record<string, unknown>[]).map((r) => ({
      id: r.id as string,
      name: r.name as string,
      // B: the document type follows the shop, and the shop GROUP is what
      // carries it. Derived, never typed.
      requires: r.shop_group_code === "owned" ? "doi" : "so",
      address: (r.deliver_to_address as string) ?? "",
      contact: (r.receiving_contact as string) ?? "",
      conditions: (r.delivery_conditions as string) ?? "",
    }))
  }

  if (!canSchedule) {
    // E: "Coming to your shops", next 7 days, across all their shops.
    // rows: bounded — 7 days across the shops one person works at.
    const { data } = await supabase.rpc("deliveries_coming", { p_days: 7 })
    coming = ((data ?? []) as Record<string, unknown>[]).map((r) => ({
      id: r.delivery_id as string,
      branchId: r.branch_id as string,
      branch: r.branch_name as string,
      date: r.on_date as string,
      slot: (r.slot as string) ?? null,
      exactTime: (r.exact_time as string) ?? null,
      status: r.status as string,
      note: (r.note as string) ?? null,
      requestDocKind: (r.request_doc_kind as string) ?? null,
      requestDocPath: (r.request_doc_path as string) ?? null,
      doPath: (r.do_path as string) ?? null,
    }))
  }

  return (
    <ShipmentsClient
      canSchedule={canSchedule}
      canRequest={canRequest}
      view={view}
      from={from}
      to={to}
      today={today}
      board={board}
      waiting={waiting}
      shops={shops}
      coming={coming}
    />
  )
}

/** Monday of the week a date falls in. Weeks start Monday here, as 118 set. */
function mondayOf(iso: string): string {
  const d = new Date(iso + "T00:00:00Z")
  const dow = (d.getUTCDay() + 6) % 7
  return addDaysISO(iso, -dow)
}

function addMonthISO(iso: string): string {
  const d = new Date(iso + "T00:00:00Z")
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))
    .toISOString().slice(0, 10)
}
