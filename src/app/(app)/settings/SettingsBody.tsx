"use client"

import { useEffect, useState, useCallback, useRef } from "react"
import { createClient } from "@/lib/supabase/client"
import { readAll } from "@/lib/supabase/read-all"
import { parseCsvRows } from "@/lib/csv"
import { findUnitProblems, unitProblemMessage, priceFromCell } from "@/lib/product-import"
import { SHOP_STORE_TYPES } from "@/lib/branches"
import { closeShop, openShop } from "./store/period-actions"

/**
 * An hour before closing, as words, for the hint under the control.
 *
 * Done here in HH:MM arithmetic rather than with a Date, because a Date
 * would be constructed in the DEVICE's timezone and a phone in another one
 * would be told a different hour than the database will use. The figure the
 * hint promises has to be the figure `my_todos()` computes, and that one is
 * Asia/Bangkok wall-clock throughout.
 */
function shiftBackAnHour(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number)
  if (Number.isNaN(h) || Number.isNaN(m)) return hhmm
  // Midnight closing wraps to 23:00 the day before, which is right: a shop
  // shutting at 00:00 wants its to-dos at 23:00, not at -01:00.
  return `${String((h + 23) % 24).padStart(2, "0")}:${String(m).padStart(2, "0")}`
}
import { useProfile } from "@/lib/hooks"
import { can } from "@/lib/permissions"
import PageHeader from "@/components/retail/PageHeader"
import Drawer from "@/components/retail/Drawer"
import { logActivity } from "@/lib/activity"
import type { RetailBranch, Product, Supplier } from "@/types/retail"
import { warehousesByBranch, NO_WAREHOUSE_MESSAGE } from "@/lib/warehouse"

// ── Toast ─────────────────────────────────────────────────────────────────────

interface Toast { id: number; type: "ok" | "err"; text: string }

function useToast() {
  const [toasts, setToasts] = useState<Toast[]>([])
  const counter = useRef(0)
  function show(type: "ok" | "err", text: string) {
    const id = ++counter.current
    setToasts((t) => [...t, { id, type, text }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3500)
  }
  return { toasts, show }
}

// ── Tabs ──────────────────────────────────────────────────────────────────────

type Tab = "branches" | "suppliers" | "fg" | "consumables" | "stock-levels"
const TABS: { key: Tab; label: string }[] = [
  // The KEY stays `branches` — it is a lookup key, passed as
  // `<SettingsBody only="branches" />` and matched on. Only the label a
  // person reads changes. Renaming the key to fix a label is the
  // services.name mistake.
  { key: "branches",     label: "Shops" },
  { key: "suppliers",    label: "Suppliers" },
  { key: "fg",           label: "Products (FG)" },
  { key: "consumables",  label: "Consumables" },
  { key: "stock-levels", label: "Stock levels & shop minimums" },
]

// ── Branch tab ────────────────────────────────────────────────────────────────

// store-type: a DEFAULT for a new shop's form, not a branch — the person
// picks the real one before saving, and 111 made the shop GROUP decide it
// anyway, so whatever is sent here is overruled by the trigger.
const EMPTY_BRANCH = {
  name: "", location: "", active: true, shop_group_code: "",
  sales_source: "keyed", pos_branch_code: "", closing_time: "", has_staff: true,
  portal_channel: "",
  deliver_to_address: "", receiving_contact: "", delivery_conditions: "",
}

function BranchesTab({ toast }: { toast: (t: "ok" | "err", m: string) => void }) {
  const supabase = createClient()
  const [shopGroups, setShopGroups] = useState<{ code: string; label: string }[]>([])
  const [periods, setPeriods] = useState<Record<string,
    { opened_on: string; closed_on: string | null; note: string | null }>>({})
  const [branches, setBranches] = useState<RetailBranch[]>([])
  const [loading, setLoading] = useState(true)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editing, setEditing] = useState<RetailBranch | null>(null)
  const [form, setForm] = useState(EMPTY_BRANCH)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    // rows: bounded — one row per shop, the four groups, and at most a
    // few periods per shop.
    const [{ data }, { data: groups }, { data: pers }] = await Promise.all([
      supabase.from("branches").select("*").order("name"),
      supabase.from("shop_groups").select("code, label")
        .eq("active", true).order("sort_order"),
      supabase.from("shop_open_periods")
        .select("branch_id, opened_on, closed_on, note")
        .order("opened_on", { ascending: false }),
    ])
    // The LATEST period per shop — open if there is one, otherwise the
    // most recent closure, which is what somebody wants to read.
    const latest: Record<string, { opened_on: string; closed_on: string | null; note: string | null }> = {}
    for (const r of (pers ?? []) as { branch_id: string; opened_on: string; closed_on: string | null; note: string | null }[]) {
      if (!latest[r.branch_id] || r.closed_on === null) latest[r.branch_id] = r
    }
    setPeriods(latest)
    setBranches((data ?? []) as RetailBranch[])
    setShopGroups((groups ?? []) as { code: string; label: string }[])
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  // An office has no sales and no trading periods, so the controls for
  // both are absent rather than disabled — a disabled field invites "why
  // can I not set this", and the answer is that the question does not
  // apply.
  const isOfficeForm = form.shop_group_code === "__office"

  function openAdd() { setEditing(null); setForm(EMPTY_BRANCH); setDrawerOpen(true) }
  // store-type: a row with no group is an office — the only kind that has
  // none. Shown as such rather than defaulted to a shop type it is not.
  function openEdit(b: RetailBranch) {
    setEditing(b)
    setForm({
      name: b.name, location: b.location ?? "", active: b.active,
      shop_group_code: b.shop_group_code ?? (b.store_type === "office" ? "__office" : ""),
      sales_source: b.sales_source ?? "keyed",
      portal_channel: b.portal_channel ?? "",
      deliver_to_address: b.deliver_to_address ?? "",
      receiving_contact: b.receiving_contact ?? "",
      delivery_conditions: b.delivery_conditions ?? "",
      // `time` comes back as HH:MM:SS; <input type="time"> wants HH:MM.
      closing_time: (b.closing_time as string | null)?.slice(0, 5) ?? "",
      has_staff: b.has_staff ?? true,
      pos_branch_code: b.pos_branch_code ?? "",
    })
    setDrawerOpen(true)
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    // store-type: `office` is named and the other three are NOT, on
    // purpose — they come from the GROUP via 111's trigger and must not be
    // sent. An office is the one row with no group, so it is the only
    // place store_type is written directly.
    // The GROUP is sent; `store_type` is NOT, because 111's trigger derives
    // it and sending one would be a value the database overrules. An office
    // is the one row with no group, and it is the only place store_type is
    // written directly — there is no group that means "not a shop".
    const isOffice = form.shop_group_code === "__office"
    if (!isOffice && form.sales_source === "adapos" && !form.pos_branch_code.trim()) {
      toast("err", "An AdaPOS shop needs its shop code — the file is matched on it.")
      setSaving(false); return
    }
    const payload = {
      name: form.name,
      location: form.location || null,
      // `active` is NOT sent: the trigger owns it. A new shop gets its
      // first open period below.
      shop_group_code: isOffice ? null : form.shop_group_code,
      // store-type: see above — office only, the other three come from the group.
      ...(isOffice ? { store_type: "office" } : {}),
      // An office has no sales at all, so it gets neither field. For a shop
      // the pair goes together: 111's CHECK refuses `adapos` without a code
      // and a code without `adapos`, so sending one without the other is a
      // constraint violation rather than a half-saved row.
      ...(isOffice ? {} : {
        sales_source: form.sales_source,
        // Blank is NOT LINKED, and must be written as null: 127's CHECK
        // refuses a blank string precisely so "" cannot become a channel
        // name the pull hunts for and reports missing for ever.
        portal_channel: form.portal_channel.trim() || null,
        // 130. Blank is NOT SET, written as null: a shipment copies these at
        // request time, and an empty string copied onto a delivery note
        // would print as a blank address rather than as "nobody filled this
        // in", which is the distinction that gets a van to the right door.
        deliver_to_address: form.deliver_to_address.trim() || null,
        receiving_contact: form.receiving_contact.trim() || null,
        delivery_conditions: form.delivery_conditions.trim() || null,
        // Empty means NOT SET, and must be written as null rather than as a
        // guess. A shop's hours are a business fact; see 114.
        has_staff: form.has_staff,
        // A shop with nobody in it has no closing time, which is the same
        // rule 116 applies in SQL. Written in both places deliberately: the
        // form must not be able to save a pair the migration forbids.
        closing_time: form.has_staff ? (form.closing_time.trim() || null) : null,
        pos_branch_code: form.sales_source === "adapos"
          ? (form.pos_branch_code.trim() || null) : null,
      }),
    }
    let error
    if (editing) {
      ({ error } = await supabase.from("branches").update(payload).eq("id", editing.id))
    } else {
      const ins = await supabase.from("branches").insert(payload).select("id").single()
      error = ins.error
      // A new shop starts TRADING, and under 111 that means it needs an
      // open period — `active` alone would be true with no period behind
      // it, which is the two-answers state the trigger exists to prevent.
      if (!error && ins.data) {
        const r = await openShop(ins.data.id as string,
          new Date().toISOString().slice(0, 10),
          "Added to Store Ops on this day.")
        if (!r.ok) error = { message: r.error ?? "The shop was added but its open period was not." }
      }
    }
    if (error) { toast("err", error.message) } else {
      toast("ok", editing ? "Shop updated." : "Shop added.")
      void logActivity({ action: editing ? "branch_updated" : "branch_created", module: "retail_settings", recordLabel: form.name })
      setDrawerOpen(false); load()
    }
    setSaving(false)
  }

  // 111 made `active` follow from shop_open_periods by trigger, so writing
  // it directly is a change the next period edit silently overrules. This
  // asks for the DATE instead and writes a period; `active` follows.
  const [periodFor, setPeriodFor] = useState<RetailBranch | null>(null)
  const [periodDate, setPeriodDate] = useState("")
  const [periodNote, setPeriodNote] = useState("")
  const [periodBusy, setPeriodBusy] = useState(false)

  function askPeriod(b: RetailBranch) {
    setPeriodFor(b)
    setPeriodDate(new Date().toISOString().slice(0, 10))
    setPeriodNote("")
  }

  async function savePeriod() {
    if (!periodFor) return
    setPeriodBusy(true)
    const r = periodFor.active
      ? await closeShop(periodFor.id, periodDate, periodNote)
      : await openShop(periodFor.id, periodDate, periodNote)
    setPeriodBusy(false)
    if (!r.ok) { toast("err", r.error ?? "That did not save."); return }
    toast("ok", `${periodFor.name} ${periodFor.active ? "closed" : "opened"} on ${periodDate}.`)
    void logActivity({
      action: periodFor.active ? "shop_closed" : "shop_opened",
      module: "retail_settings", recordLabel: `${periodFor.name} ${periodDate}`,
    })
    setPeriodFor(null)
    load()
  }

  return (
    <>
      <div className="flex justify-end mb-4">
        <button onClick={openAdd} className="btn-primary text-sm py-2 flex items-center gap-2">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          Add Shop
        </button>
      </div>
      <div className="card overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="border-b border-sand">
            <th className="text-left px-4 py-3 text-muted font-medium">Name</th>
            <th className="text-left px-4 py-3 text-muted font-medium">Location</th>
            <th className="text-left px-4 py-3 text-muted font-medium">Group</th>
            <th className="text-left px-4 py-3 text-muted font-medium">Sales from</th>
            <th className="text-left px-4 py-3 text-muted font-medium">Closes</th>
            <th className="text-left px-4 py-3 text-muted font-medium">Status</th>
            <th className="px-4 py-3" />
          </tr></thead>
          <tbody>
            {loading ? <tr><td colSpan={6} className="px-4 py-10 text-center text-subtle">Loading…</td></tr>
              : branches.map((b) => (
              <tr key={b.id} className="border-b border-sand hover:bg-panel transition-colors">
                <td className="px-4 py-3 text-ink font-medium">{b.name}</td>
                {/* store-type: `office` is the only value named, because it
                    is the only kind with no group to look up. The three
                    shop types never appear — the group's label is what a
                    person reads, and it is finer: consignment covers both
                    Corner and Shelf. */}
                <td className="px-4 py-3 text-muted">{b.location ?? "—"}</td>
                <td className="px-4 py-3 text-muted">
                  {/* store-type: office only; the group's label covers the rest. */}
                  {shopGroups.find((g) => g.code === b.shop_group_code)?.label
                    ?? (b.store_type === "office" ? "Not a shop (office)" : "—")}
                </td>
                <td className="px-4 py-3 text-muted">
                  {b.sales_source === "adapos"
                    ? `AdaPOS · ${b.pos_branch_code ?? "no code"}`
                    : b.sales_source === "keyed" ? "Keyed in Store Ops"
                    : b.sales_source === "expense_portal" ? "Expense portal"
                    : "—"}
                </td>
                <td className="px-4 py-3 text-muted">
                  {/* "Not set" in words, not a dash. A dash reads as "no
                      closing time", which is not a thing a shop can have —
                      what is true is that nobody has told us. */}
                  {/* Three states, not two. "Nobody there" is a decision;
                      "Not set" is an omission; a time is an answer. Showing
                      a dash for the first two would collapse exactly the
                      distinction has_staff exists to keep. */}
                  {!b.has_staff
                    ? <span className="text-subtle">Nobody there</span>
                    : b.closing_time
                      ? (b.closing_time as string).slice(0, 5)
                      : <span className="text-amber-70">Not set</span>}
                </td>
                <td className="px-4 py-3">
                  <span className={`badge border ${b.active ? "bg-good-50 text-good-70 border-sage" : "bg-panel text-muted border-sand"}`}>
                    {b.active ? "Trading" : "Closed"}
                  </span>
                  {/* The period's DATE and NOTE.
                      check:written-and-never-read caught this: the Close
                      dialog asks why, and nothing showed the answer —
                      somebody typing a reason at a shop door believing a
                      person would read it. That is the 029 defect, found
                      by the check the day it was written. */}
                  {periods[b.id] && (
                    <span className="block text-[11px] text-subtle mt-0.5">
                      {b.active
                        ? `since ${periods[b.id].opened_on}`
                        : `closed ${periods[b.id].closed_on}`}
                      {periods[b.id].note ? ` — ${periods[b.id].note}` : ""}
                    </span>
                  )}
                </td>
                <td className="px-4 py-3 text-right">
                  <div className="flex gap-2 justify-end">
                    <button onClick={() => openEdit(b)} className="btn-ghost text-xs py-1 px-2 border border-sand">Edit</button>
                    <button onClick={() => askPeriod(b)} className="btn-ghost text-xs py-1 px-2 border border-sand">
                      {b.active ? "Close" : "Open"}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} title={editing ? "Edit Shop" : "Add Shop"}>
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-muted mb-1.5">Shop name *</label>
            <input required type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Siam Discovery" className="input-field" />
          </div>
          <div>
            <label className="block text-sm font-medium text-muted mb-1.5">Location</label>
            <input type="text" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} placeholder="e.g. Siam" className="input-field" />
          </div>
          <div>
            {/* The GROUP, not store_type.
                111 made the group the one source and the type follow from
                it by trigger, so a store_type picker here would be a
                control whose value is overruled on save — the worst kind,
                because it looks like it worked.
                The options come from `shop_groups`, so an admin adding a
                group sees it here without a deploy. */}
            <label className="block text-sm font-medium text-muted mb-1.5">Shop group *</label>
            <select
              required
              value={form.shop_group_code}
              onChange={(e) => setForm({ ...form, shop_group_code: e.target.value })}
              className="input-field"
            >
              <option value="">Choose a group…</option>
              {shopGroups.map((g) => (
                <option key={g.code} value={g.code}>{g.label}</option>
              ))}
              {/* An office is not a shop and has no group. Kept as an
                  explicit choice rather than a blank, so "this is not a
                  shop" is something somebody says rather than omits. */}
              <option value="__office">Not a shop (office)</option>
            </select>
            <p className="text-subtle text-xs mt-1.5">
              The group decides how the shop is treated — an Owned store is
              ours, a Corner, Shelf or Pop-up is somebody else&rsquo;s floor.
              An office is excluded from shop pickers and cannot carry a
              monthly goal.
            </p>
          </div>
          {!isOfficeForm && (
          <div>
            {/* ONE source, never two. 111 binds this to pos_branch_code by
                a CHECK in both directions, so the AdaPOS code below is
                required for `adapos` and refused for anything else — the
                database will not let the two disagree, whatever this form
                sends. */}
            <label className="block text-sm font-medium text-muted mb-1.5">
              Where its sales come from *
            </label>
            <select
              required
              value={form.sales_source}
              onChange={(e) => setForm({ ...form, sales_source: e.target.value })}
              className="input-field"
            >
              <option value="keyed">Keyed in Store Ops</option>
              <option value="adapos">AdaPOS file</option>
              <option value="expense_portal">Expense portal</option>
            </select>
            {form.sales_source === "adapos" && (
              <input
                type="text"
                required
                value={form.pos_branch_code}
                onChange={(e) => setForm({ ...form, pos_branch_code: e.target.value })}
                placeholder="AdaPOS shop code, e.g. 00003"
                aria-label="AdaPOS shop code"
                className="input-field mt-2"
              />
            )}
            <p className="text-subtle text-xs mt-1.5">
              {form.sales_source === "adapos"
                ? "Import offers this shop, and the code must match the one in its file."
                : form.sales_source === "keyed"
                  ? "Key in the day offers this shop. Import does not."
                  : "This shop's monthly takings come from the Expense portal, by the link below. It is never asked to key a day."}
            </p>
          </div>
          )}

          {!isOfficeForm && (
          <div>
            {/* ── WHICH EXPENSE PORTAL CHANNEL THIS SHOP IS ──────────────
                Typed, never matched. The portal's own
                branch-name-reconciliation.md measured why: "Loft Eyes"
                exists under three spellings beside a SEPARATE channel
                "Loft eyes-Thong Lor" it warns not to fold in, "Gaysorn"
                and "Gaysorn Amarin" may be two properties, and our
                "Comma And - DCP" is their "DCP". A normalising match
                merges two Gaysorns, and these figures decide pay.

                Shown for EVERY shop, not only portal-fed ones: the goal
                comes from the portal for all of them. Revenue is what the
                sales source above decides. */}
            <label className="block text-sm font-medium text-muted mb-1.5">
              Expense portal channel
            </label>
            <input
              type="text"
              value={form.portal_channel}
              onChange={(e) => setForm({ ...form, portal_channel: e.target.value })}
              placeholder="exactly as the portal spells it, e.g. Talat Noi"
              aria-label="Expense portal channel"
              className="input-field"
            />
            <p className="text-subtle text-xs mt-1.5">
              {form.portal_channel.trim()
                ? "The monthly goal is read from this channel. It must match the portal's spelling character for character — nothing is matched by name."
                : "Not linked. This shop pulls no goal" +
                  (form.sales_source === "expense_portal" ? " and no takings" : "") +
                  " from the portal, and the pull reports it as unlinked."}
            </p>
          </div>
          )}

          {!isOfficeForm && (
          <div>
            {/* ── WHERE A SHIPMENT GOES ───────────────────────────────────
                Three fields the delivery request copies onto each shipment
                at the moment it is asked for — not joined live, so a
                shipment delivered in January still says where it went even
                if the shop moves in March. Editable for one shipment on the
                request form without changing the shop. */}
            <label className="block text-sm font-medium text-muted mb-1.5">
              Deliver to
            </label>
            <textarea
              rows={2}
              value={form.deliver_to_address}
              onChange={(e) => setForm({ ...form, deliver_to_address: e.target.value })}
              placeholder="the address a van should be given"
              className="input-field"
            />
            <input
              type="text"
              value={form.receiving_contact}
              onChange={(e) => setForm({ ...form, receiving_contact: e.target.value })}
              placeholder="who receives it — name and phone"
              aria-label="Receiving contact"
              className="input-field mt-2"
            />
            <textarea
              rows={2}
              value={form.delivery_conditions}
              onChange={(e) => setForm({ ...form, delivery_conditions: e.target.value })}
              placeholder="delivery conditions — lift, loading bay, hours, anything a driver needs"
              aria-label="Delivery conditions"
              className="input-field mt-2"
            />
            <p className="text-subtle text-xs mt-1.5">
              Copied onto each shipment when it is requested. Changing them
              here does not change a shipment already asked for.
            </p>
          </div>
          )}

          {!isOfficeForm && (
          <div>
            {/* ── IS ANYBODY THERE ───────────────────────────────────────
                Shelf and pop-up shops mostly have nobody in them. They
                still take money, and their sales are keyed by somebody
                centrally — but there is no one AT the shop to be asked for
                it each evening, so nagging them produces a list nobody can
                act on.

                A column rather than a rule about the shop's group: the
                instruction was "Shelf and pop-up shops WITH NO STAFF",
                which only means something if a shelf shop can have staff.
                The day one does, this is the switch. */}
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.has_staff}
                onChange={(e) => setForm({ ...form, has_staff: e.target.checked })}
                className="mt-0.5"
              />
              <span>
                <span className="font-medium text-ink">Somebody works at this shop</span>
                <span className="block text-subtle text-xs mt-0.5">
                  {form.has_staff
                    ? "It will be asked for the day's figures each evening."
                    : "No keying reminders. Deliveries still show, because checking "
                      + "a box in is not keying."}
                </span>
              </span>
            </label>
          </div>
          )}

          {!isOfficeForm && form.has_staff && (
          <div>
            {/* ── WHEN IT CLOSES ─────────────────────────────────────────
                To-dos appear ONE HOUR before this time, and anything still
                undone comes back the next morning as a backlog row.

                NOT required, and deliberately not defaulted. Nobody has
                given me these times and a shop's hours are not derivable
                from anything we hold — the same rule as its type. Left
                blank, the shop falls back to 17:00 AND raises a to-do of
                its own saying so, which is the difference between a guess
                and a guess that announces itself. */}
            <label className="block text-sm font-medium text-muted mb-1.5">
              When it closes
            </label>
            <input
              type="time"
              value={form.closing_time}
              onChange={(e) => setForm({ ...form, closing_time: e.target.value })}
              aria-label="Closing time"
              className="input-field"
            />
            <p className="text-subtle text-xs mt-1.5">
              {form.closing_time
                ? `To-dos for this shop appear from ${shiftBackAnHour(form.closing_time)}.`
                : "Not set — to-dos fall back to 16:00, and this shop will keep "
                  + "asking for the real time until you give it. Only a shop "
                  + "with staff is asked."}
            </p>
          </div>
          )}

          {/* The Active toggle is GONE from this form.
              111 made `branches.active` follow from shop_open_periods by
              trigger, so a toggle here would be a control the next period
              edit silently overrules — it would look like it worked and
              then undo itself. Opening and closing is Close/Open in the
              list, which asks for the DATE and writes a period. */}
          {editing && (
            <p className="text-subtle text-xs">
              {editing.active
                ? "This shop is trading. Use Close in the list to record the day it stops."
                : "This shop is closed. Use Open in the list to record the day it starts again — it keeps all its history."}
            </p>
          )}
          <div className="flex gap-3 pt-2">
            <button type="submit" disabled={saving} className="btn-primary flex-1 py-2.5">{saving ? "Saving…" : "Save"}</button>
            <button type="button" onClick={() => setDrawerOpen(false)} className="btn-ghost flex-1 py-2.5 border border-sand">Cancel</button>
          </div>
        </form>
      </Drawer>
      {/* Close / Open. Asks for the DATE, because "this shop stopped
          trading" is a fact with a day attached and `active` alone throws
          that away. The period is what gets written; `active` follows. */}
      {periodFor && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center
                        bg-ink/20 p-4" role="dialog" aria-modal="true"
             aria-label={`${periodFor.active ? "Close" : "Open"} ${periodFor.name}`}>
          <div className="card card-pad w-full max-w-sm">
            <h3 className="text-[15px] font-medium mb-1">
              {periodFor.active ? "Close" : "Open"} {periodFor.name}
            </h3>
            <p className="text-[13px] text-muted mb-3">
              {periodFor.active
                ? "It stops appearing in pickers from this date. Everything already recorded against it stays."
                : "It starts appearing in pickers again from this date. This is the same shop, with a second trading period — not a new one."}
            </p>
            <label className="block text-sm font-medium text-muted mb-1.5">
              {periodFor.active ? "Closed on" : "Opened on"}
            </label>
            <input type="date" value={periodDate} max={new Date().toISOString().slice(0, 10)}
                   onChange={(e) => setPeriodDate(e.target.value)}
                   aria-label={periodFor.active ? "Closed on" : "Opened on"}
                   className="input-field mb-2" />
            <input type="text" value={periodNote}
                   onChange={(e) => setPeriodNote(e.target.value)}
                   placeholder="Why, in a few words (optional)"
                   aria-label="Note" className="input-field mb-3" />
            <div className="flex gap-2">
              <button onClick={savePeriod} disabled={periodBusy || !periodDate}
                      className="btn-primary flex-1">
                {periodBusy ? "Saving…" : periodFor.active ? "Close the shop" : "Open the shop"}
              </button>
              <button onClick={() => setPeriodFor(null)} disabled={periodBusy}
                      className="btn-ghost border border-sand">Cancel</button>
            </div>
          </div>
        </div>
      )}

    </>
  )
}

// ── Suppliers tab ─────────────────────────────────────────────────────────────

const EMPTY_SUPPLIER = { name: "", contact: "", email: "", phone: "", active: true }

function SuppliersTab({ toast }: { toast: (t: "ok" | "err", m: string) => void }) {
  const supabase = createClient()
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [loading, setLoading] = useState(true)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editing, setEditing] = useState<Supplier | null>(null)
  const [form, setForm] = useState(EMPTY_SUPPLIER)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    const { data } = await supabase.from("suppliers").select("*").order("name")
    setSuppliers((data ?? []) as Supplier[])
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  function openAdd() { setEditing(null); setForm(EMPTY_SUPPLIER); setDrawerOpen(true) }
  function openEdit(s: Supplier) {
    setEditing(s)
    setForm({ name: s.name, contact: s.contact ?? "", email: s.email ?? "", phone: s.phone ?? "", active: s.active })
    setDrawerOpen(true)
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    const payload = { name: form.name, contact: form.contact || null, email: form.email || null, phone: form.phone || null, active: form.active }
    const { error } = editing
      ? await supabase.from("suppliers").update(payload).eq("id", editing.id)
      : await supabase.from("suppliers").insert(payload)
    if (error) { toast("err", error.message) } else {
      toast("ok", editing ? "Supplier updated." : "Supplier added.")
      void logActivity({ action: editing ? "supplier_updated" : "supplier_created", module: "retail_settings", recordLabel: form.name })
      setDrawerOpen(false); load()
    }
    setSaving(false)
  }

  async function toggleActive(s: Supplier) {
    await supabase.from("suppliers").update({ active: !s.active }).eq("id", s.id)
    toast("ok", `${s.name} ${s.active ? "deactivated" : "activated"}.`)
    load()
  }

  return (
    <>
      <div className="flex justify-end mb-4">
        <button onClick={openAdd} className="btn-primary text-sm py-2 flex items-center gap-2">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          Add Supplier
        </button>
      </div>
      <div className="card overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="border-b border-sand">
            <th className="text-left px-4 py-3 text-muted font-medium">Name</th>
            <th className="text-left px-4 py-3 text-muted font-medium">Contact person</th>
            <th className="text-left px-4 py-3 text-muted font-medium">Phone</th>
            <th className="text-left px-4 py-3 text-muted font-medium">Status</th>
            <th className="px-4 py-3" />
          </tr></thead>
          <tbody>
            {loading ? <tr><td colSpan={5} className="px-4 py-10 text-center text-subtle">Loading…</td></tr>
              : suppliers.length === 0 ? <tr><td colSpan={5} className="px-4 py-10 text-center text-subtle">No suppliers yet. Add one to get started.</td></tr>
              : suppliers.map((s) => (
              <tr key={s.id} className="border-b border-sand hover:bg-panel transition-colors">
                <td className="px-4 py-3 text-ink font-medium">{s.name}</td>
                <td className="px-4 py-3 text-muted">{s.contact ?? "—"}</td>
                <td className="px-4 py-3 text-muted">{s.phone ?? "—"}</td>
                <td className="px-4 py-3">
                  <span className={`badge border ${s.active ? "bg-good-50 text-good-70 border-sage" : "bg-panel text-muted border-sand"}`}>
                    {s.active ? "Active" : "Inactive"}
                  </span>
                </td>
                <td className="px-4 py-3 text-right">
                  <div className="flex gap-2 justify-end">
                    <button onClick={() => openEdit(s)} className="btn-ghost text-xs py-1 px-2 border border-sand">Edit</button>
                    <button onClick={() => toggleActive(s)} className="btn-ghost text-xs py-1 px-2 border border-sand">
                      {s.active ? "Deactivate" : "Activate"}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} title={editing ? "Edit Supplier" : "Add Supplier"}>
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-muted mb-1.5">Supplier name *</label>
            <input required type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. ABC Beauty Co." className="input-field" />
          </div>
          <div>
            <label className="block text-sm font-medium text-muted mb-1.5">Contact person</label>
            <input type="text" value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} placeholder="e.g. Somchai" className="input-field" />
          </div>
          <div>
            <label className="block text-sm font-medium text-muted mb-1.5">Email</label>
            <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="supplier@example.com" className="input-field" />
          </div>
          <div>
            <label className="block text-sm font-medium text-muted mb-1.5">Phone</label>
            <input type="text" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="e.g. 02-xxx-xxxx" className="input-field" />
          </div>
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => setForm({ ...form, active: !form.active })}
              className={`relative inline-flex h-6 w-11 rounded-full transition-colors ${form.active ? "bg-sage" : "bg-panel"}`}>
              <span className={`inline-block h-4 w-4 rounded-full bg-cream shadow transition-transform mt-1 ${form.active ? "translate-x-6" : "translate-x-1"}`} />
            </button>
            <span className="text-sm text-muted">Active</span>
          </div>
          <div className="flex gap-3 pt-2">
            <button type="submit" disabled={saving} className="btn-primary flex-1 py-2.5">{saving ? "Saving…" : "Save"}</button>
            <button type="button" onClick={() => setDrawerOpen(false)} className="btn-ghost flex-1 py-2.5 border border-sand">Cancel</button>
          </div>
        </form>
      </Drawer>
    </>
  )
}

// ── Product tab (shared by FG + Consumables) ──────────────────────────────────

// A blank unit is a QUESTION, not a value. 015 dropped the `unit DEFAULT
// 'piece'` on the column — "an invented unit is worse than a missing one: it
// looks answered" — and 060 dropped `reorder_threshold DEFAULT 20` for the
// same reason. This form used to put both back on every product it created,
// which moved the invented fact out of the database and into the screen.
/** Three months on. What the form OFFERS as an end date; 110 stores
 *  whatever is actually chosen, so this is a starting point and no longer
 *  what the database believes. Was `npd_window_end` in 088. Display only — the
 *  database is what decides, and the view reads it from there. */
function npdEnds(start: string): string {
  const d = new Date(start + "T00:00:00Z")
  d.setUTCMonth(d.getUTCMonth() + 3)
  return d.toISOString().slice(0, 10)
}

const EMPTY_PRODUCT = { sku: "", name: "", category: "", unit: "", reorder_threshold: "", cost_price: "", selling_price: "", supplier: "", location: "", npd_start_date: "", npd_end_date: "" }

function ProductsTab({ type, title, toast, profileId }: { type: "fg" | "consumable"; title: string; toast: (t: "ok" | "err", m: string) => void; profileId: string | null }) {
  const supabase = createClient()
  const [products, setProducts] = useState<Product[]>([])
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  // The unit vocabulary (062). Read from the table rather than hardcoded, so
  // adding a unit stays a row rather than a deploy.
  const [units, setUnits] = useState<{ code: string; label: string }[]>([])
  const [loading, setLoading] = useState(true)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editing, setEditing] = useState<Product | null>(null)
  const [form, setForm] = useState(EMPTY_PRODUCT)
  const [saving, setSaving] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    setLoading(true)
    // rows: paged — the product master is 735 and the AdaPOS loader is
    // about to push it past 1,000, where PostgREST would quietly return
    // the first thousand and the list would just... stop.
    const [prodRows, suppRes, unitRes] = await Promise.all([
      readAll<Product>((from, to) =>
        supabase.from("products").select("*").eq("type", type).order("name").range(from, to)),
      supabase.from("suppliers").select("id, name").eq("active", true).order("name"),
      supabase.from("product_units").select("code, label").eq("active", true).order("sort_order"),
    ])
    setProducts(prodRows)
    setSuppliers((suppRes.data ?? []) as Supplier[])
    setUnits((unitRes.data ?? []) as { code: string; label: string }[])
    setLoading(false)
  }, [type])

  useEffect(() => { load() }, [load])

  function openAdd() {
    setEditing(null)
    setForm(EMPTY_PRODUCT)
    setDrawerOpen(true)
  }

  function openEdit(p: Product) {
    setEditing(p)
    setForm({
      sku: p.sku, name: p.name, category: p.category ?? "", unit: p.unit,
      reorder_threshold: String(p.reorder_threshold), cost_price: String(p.cost_price ?? ""),
      selling_price: String(p.selling_price ?? ""), supplier: p.supplier ?? "", location: p.location ?? "",
      npd_start_date: p.npd_start_date ?? "",
      npd_end_date: p.npd_end_date ?? "",
    })
    setDrawerOpen(true)
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    const payload = {
      sku: form.sku, name: form.name, category: form.category || null,
      // null, not 'piece' and not 20 — blank means nobody has said yet.
      unit: form.unit.trim() || null,
      reorder_threshold: form.reorder_threshold.trim() ? parseInt(form.reorder_threshold) : null,
      cost_price: form.cost_price ? parseFloat(form.cost_price) : null,
      selling_price: form.selling_price ? parseFloat(form.selling_price) : null,
      supplier: form.supplier || null, location: form.location || null, type,
      // NPD (088). A date, never a flag: a flag has to be turned off and
      // nobody does, where three months after a date it ends by itself.
      //
      // Attribution is REQUIRED by `products_npd_is_attributed` — a
      // decision that changes a report carries who made it. Clearing the
      // date clears those too, or the constraint refuses the row.
      // Typed explicitly: a ternary spread makes TypeScript infer the
      // first branch's literal types and then reject the second.
      ...({
        npd_start_date: form.npd_start_date || null,
        // 110: the end is STORED. Both dates or neither — the CHECK
        // `products_npd_has_both_dates` refuses a half-finished edit, so
        // an end is defaulted to three months rather than sent as null.
        npd_end_date: form.npd_start_date
          ? (form.npd_end_date || npdEnds(form.npd_start_date))
          : null,
        npd_set_by: form.npd_start_date ? profileId : null,
        npd_set_at: form.npd_start_date ? new Date().toISOString() : null,
      } as {
        npd_start_date: string | null; npd_end_date: string | null
        npd_set_by: string | null; npd_set_at: string | null
      }),
    }
    const { error } = editing
      ? await supabase.from("products").update(payload).eq("id", editing.id)
      : await supabase.from("products").insert(payload)
    if (error) { toast("err", error.message) } else {
      toast("ok", editing ? "Product updated." : "Product added.")
      void logActivity({ action: editing ? "product_updated" : "product_created", module: "retail_settings", recordLabel: form.name })
      setDrawerOpen(false); load()
    }
    setSaving(false)
  }

  async function handleCSV(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const text = await file.text()
    // A REAL CSV parse, not `split(",")`. AdaPOS's own names contain
    // commas — "Studio set 2 (pine forest,serene tea)" — and splitting on
    // them shifted every column after the name by one, put "Product Set"
    // in the unit column, and had the whole file refused. See src/lib/csv.ts.
    const rows = parseCsvRows(text)
    // ── units are validated BEFORE anything is written ────────────────────
    //
    // The foreign key added by 062 would reject a bad unit anyway, but it
    // would do it with "insert or update on table products violates foreign
    // key constraint products_unit_fkey" — which names no row, no SKU and no
    // value. On a 700-row import that is an error nobody can act on, and the
    // whole point of the vocabulary is that a bad unit cannot land quietly.
    //
    // So: check every row first, name every offender, and write nothing. A
    // partial import is worse than none — it leaves you not knowing which
    // half landed.
    // Checked BEFORE anything is written, and nothing is written if a single
    // row is wrong — a partial import leaves you not knowing which half
    // landed. The logic is in src/lib/product-import.ts so it can be tested;
    // tests/product-import.test.ts is what proves the message still names the
    // row, the SKU and the value.
    const codes = units.map((u) => u.code)
    const problems = findUnitProblems(rows, codes)
    if (problems.length) {
      toast("err", unitProblemMessage(problems, codes))
      if (fileRef.current) fileRef.current.value = ""
      return
    }

    const upserts = rows.filter((r) => r.sku && r.name).map((r) => ({
      sku: r.sku, name: r.name, category: r.category || null,
      // A blank column in the CSV leaves the field unanswered. Importing 700
      // rows through here is the realistic way production's units get filled
      // in, and `|| "piece"` would have stamped a guess on every blank one.
      unit: r.unit?.trim() || null,
      reorder_threshold: (r.minimum || r.threshold || r.reorder_threshold)?.trim()
        ? parseInt(r.minimum || r.threshold || r.reorder_threshold)
        : null,
      // 0.00 is NOT SET for a price — decided 2026-12-02. AdaPOS writes it
      // where it has no value, and the two "needs a price" views filter on
      // IS NULL, so a stored 0 would drop off them while still having no
      // price. `priceFromCell` also handles the whitespace-only cell that
      // `parseFloat` turned into NaN. See src/lib/product-import.ts.
      //
      // `reorder_threshold` above is deliberately NOT given this
      // treatment: zero there is a real answer.
      cost_price: priceFromCell(r.cost_price),
      selling_price: priceFromCell(r.selling_price),
      supplier: r.supplier || null, type,
    }))
    if (!upserts.length) { toast("err", "No valid rows found. Check CSV headers."); return }
    const { error } = await supabase.from("products").upsert(upserts, { onConflict: "sku" })
    if (error) { toast("err", error.message) } else { toast("ok", `Imported ${upserts.length} products.`); load() }
    if (fileRef.current) fileRef.current.value = ""
  }

  const f = (k: keyof typeof EMPTY_PRODUCT) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setForm((p) => ({ ...p, [k]: e.target.value }))

  return (
    <>
      <div className="flex gap-2 justify-end mb-4">
        <button onClick={() => fileRef.current?.click()} className="btn-ghost border border-sand text-sm py-2 px-3 flex items-center gap-2">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
          Import CSV
        </button>
        <input ref={fileRef} type="file" accept=".csv" className="hidden" onChange={handleCSV} />
        <button onClick={openAdd} className="btn-primary text-sm py-2 flex items-center gap-2">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          Add {title}
        </button>
      </div>

      <p className="text-xs text-subtle mb-3">CSV columns: <code className="text-subtle">sku, name, category, unit, minimum, cost_price, selling_price, supplier</code></p>
    <p className="text-xs text-subtle mb-3">
      <span className="text-subtle">unit</span> must be one of{" "}
      <code className="text-subtle">{units.map((u) => u.code).join(", ") || "—"}</code>, or blank
      if it is not known yet. A row with anything else stops the whole import and is named in the error.
    </p>

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-sand">
              <th className="text-left px-4 py-3 text-muted font-medium">SKU</th>
              <th className="text-left px-4 py-3 text-muted font-medium">Name</th>
              <th className="text-left px-4 py-3 text-muted font-medium">Category</th>
              <th className="text-left px-4 py-3 text-muted font-medium">Unit</th>
              <th className="text-right px-4 py-3 text-muted font-medium">Minimum</th>
              <th className="text-right px-4 py-3 text-muted font-medium">Price</th>
              <th className="text-left px-4 py-3 text-muted font-medium">Supplier</th>
              <th className="px-4 py-3" />
            </tr></thead>
            <tbody>
              {loading ? <tr><td colSpan={8} className="px-4 py-10 text-center text-subtle">Loading…</td></tr>
                : products.length === 0 ? <tr><td colSpan={8} className="px-4 py-10 text-center text-subtle">No {title.toLowerCase()} yet. Add one or import CSV.</td></tr>
                : products.map((p) => (
                <tr key={p.id} className="border-b border-sand hover:bg-panel transition-colors">
                  <td className="px-4 py-3 font-mono text-xs text-muted">{p.sku}</td>
                  <td className="px-4 py-3 text-ink font-medium">{p.name}</td>
                  <td className="px-4 py-3 text-muted">{p.category ?? "—"}</td>
                  <td className="px-4 py-3 text-muted">{p.unit}</td>
                  <td className="px-4 py-3 text-right text-muted">{p.reorder_threshold}</td>
                  <td className="px-4 py-3 text-right text-muted">{p.selling_price != null ? `฿${p.selling_price}` : "—"}</td>
                  <td className="px-4 py-3 text-muted">{p.supplier ?? "—"}</td>
                  <td className="px-4 py-3 text-right">
                    <button onClick={() => openEdit(p)} className="btn-ghost text-xs py-1 px-2 border border-sand">Edit</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} title={editing ? `Edit ${title}` : `Add ${title}`}>
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-muted mb-1.5">SKU *</label>
              <input required type="text" value={form.sku} onChange={f("sku")} placeholder="KC-001" className="input-field" />
            </div>
            <div>
              <label className="block text-sm font-medium text-muted mb-1.5">Unit</label>
              <select value={form.unit} onChange={f("unit")} className="input-field">
                {/* Blank is a real choice: it means nobody has said yet, which
                    is what NULL records. It is not a placeholder. */}
                <option value="">— not known yet —</option>
                {units.map((u) => (
                  <option key={u.code} value={u.code}>{u.code} · {u.label}</option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-muted mb-1.5">Name *</label>
            <input required type="text" value={form.name} onChange={f("name")} placeholder="Product name" className="input-field" />
          </div>
          <div>
            <label className="block text-sm font-medium text-muted mb-1.5">Category</label>
            <input type="text" value={form.category} onChange={f("category")} placeholder="e.g. Skincare" className="input-field" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-muted mb-1.5">Minimum stock</label>
              <input type="number" min="0" value={form.reorder_threshold} onChange={f("reorder_threshold")} className="input-field" />
            </div>
            <div>
              <label className="block text-sm font-medium text-muted mb-1.5">Selling price (฿)</label>
              <input type="number" min="0" step="0.01" value={form.selling_price} onChange={f("selling_price")} placeholder="0.00" className="input-field" />
            </div>

            {/* NPD. DATES, not a tick box: the product stops being new on
                its own and nobody has to remember. Blank means nobody has
                said — which is not the same as "not new".

                110 made the END a date of its own. 088 computed it as
                start + 3 months and the database believed it, so a launch
                that ran six weeks could not be said. Three months is still
                what this form offers; it is now a suggestion. */}
            <div className="sm:col-span-2">
              <label className="block text-sm font-medium text-muted mb-1.5">
                New product from
              </label>
              <div className="flex gap-2 flex-wrap">
                <input type="date" value={form.npd_start_date} onChange={f("npd_start_date")}
                       aria-label="New product from"
                       className="input-field flex-1 min-w-[150px]" />
                <input type="date" value={form.npd_end_date}
                       onChange={f("npd_end_date")}
                       disabled={!form.npd_start_date}
                       min={form.npd_start_date || undefined}
                       aria-label="New product until"
                       placeholder="until"
                       className="input-field flex-1 min-w-[150px]" />
              </div>
              <p className="text-[12px] text-muted mt-1 leading-relaxed">
                {form.npd_start_date
                  ? `Counts as NPD up to but not including ${form.npd_end_date || npdEnds(form.npd_start_date)}${form.npd_end_date ? "" : " — three months, unless you change it"}. Reports of earlier months keep showing it as NPD for the days inside the window.`
                  : "Leave blank if this is not a new product. Nothing is assumed from when it was created or first sold."}
              </p>
            </div>
            <div>
              <label className="block text-sm font-medium text-muted mb-1.5">Cost price (฿)</label>
              <input type="number" min="0" step="0.01" value={form.cost_price} onChange={f("cost_price")} placeholder="0.00" className="input-field" />
            </div>
            <div>
              <label className="block text-sm font-medium text-muted mb-1.5">Supplier</label>
              <select value={form.supplier} onChange={(e) => setForm((p) => ({ ...p, supplier: e.target.value }))} className="input-field">
                <option value="">None</option>
                {suppliers.map((s) => <option key={s.id} value={s.name}>{s.name}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-muted mb-1.5">Storage location</label>
            <input type="text" value={form.location} onChange={f("location")} placeholder="e.g. Warehouse A" className="input-field" />
          </div>
          <div className="flex gap-3 pt-2">
            <button type="submit" disabled={saving} className="btn-primary flex-1 py-2.5">{saving ? "Saving…" : "Save"}</button>
            <button type="button" onClick={() => setDrawerOpen(false)} className="btn-ghost flex-1 py-2.5 border border-sand">Cancel</button>
          </div>
        </form>
      </Drawer>
    </>
  )
}

// ── Stock Levels grid ─────────────────────────────────────────────────────────

type CellValue = { qty: string; min: string }

interface CsvRow {
  sku: string
  branchName: string
  qty: string
  minimum: string
  productId: string | null
  productName: string
  branchId: string | null
  valid: boolean
}

function StockLevelsTab({ toast }: { toast: (t: "ok" | "err", m: string) => void }) {
  const supabase = createClient()
  const [branches, setBranches] = useState<RetailBranch[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [grid, setGrid] = useState<Record<string, Record<string, CellValue>>>({})
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadKey, setLoadKey] = useState(0)

  const fileRef = useRef<HTMLInputElement>(null)
  const [csvPreview, setCsvPreview] = useState<CsvRow[] | null>(null)
  const [importing, setImporting] = useState(false)
  const [importResult, setImportResult] = useState<{ ok: number; skipped: number } | null>(null)

  useEffect(() => {
    Promise.all([
      supabase.from("branches").select("*").eq("active", true).in("store_type", SHOP_STORE_TYPES).order("name"),
      // rows: paged — products, and stock_levels is products x warehouses,
      // which is the larger of the two by a factor of the shop count.
      readAll<Product>((from, to) =>
        supabase.from("products").select("*").eq("active", true).order("name").range(from, to)),
      readAll<{ product_id: string; branch_id: string; quantity: number; minimum_override: number | null }>(
        (from, to) => supabase.from("stock_levels")
          .select("product_id, branch_id, quantity, minimum_override")
          .order("product_id").range(from, to)),
    ]).then(([b, productList, stockList]) => {
      const branchList = (b.data ?? []) as RetailBranch[]
      setBranches(branchList)
      setProducts(productList)
      const g: Record<string, Record<string, CellValue>> = {}
      productList.forEach((prod) => {
        g[prod.id] = {}
        branchList.forEach((br) => { g[prod.id][br.id] = { qty: "", min: "" } })
      })
      stockList.forEach((sl: { product_id: string; branch_id: string; quantity: number; minimum_override: number | null }) => {
        if (g[sl.product_id]) {
          g[sl.product_id][sl.branch_id] = {
            qty: String(sl.quantity),
            min: sl.minimum_override != null ? String(sl.minimum_override) : "",
          }
        }
      })
      setGrid(g)
      setLoading(false)
    })
  }, [loadKey])

  function handleCell(productId: string, branchId: string, field: "qty" | "min", value: string) {
    setGrid((prev) => ({
      ...prev,
      [productId]: { ...prev[productId], [branchId]: { ...prev[productId][branchId], [field]: value } },
    }))
  }

  async function handleSaveAll() {
    setSaving(true)
    const upserts: { product_id: string; branch_id: string; quantity: number; minimum_override: number | null; updated_at: string }[] = []
    Object.entries(grid).forEach(([productId, byBranch]) => {
      Object.entries(byBranch).forEach(([branchId, cell]) => {
        if (cell.qty !== "" || cell.min !== "") {
          upserts.push({
            product_id: productId,
            branch_id: branchId,
            quantity: cell.qty !== "" ? parseInt(cell.qty) || 0 : 0,
            minimum_override: cell.min !== "" ? parseInt(cell.min) || null : null,
            updated_at: new Date().toISOString(),
          })
        }
      })
    })
    // Rows for branches with no warehouse are dropped rather than sent: the
    // database refuses them, and one such row would fail the whole batch.
    const whMap = await warehousesByBranch(supabase)
    const writable = upserts.flatMap((u) => {
      const warehouseId = whMap.get(u.branch_id)
      if (!warehouseId) return []
      // branch_id is dropped: the consistency trigger derives it from the
      // warehouse, and sending both invites them to disagree.
      const { branch_id: _drop, ...rest } = u
      void _drop
      return [{ ...rest, warehouse_id: warehouseId }]
    })
    const dropped = upserts.length - writable.length
    if (writable.length === 0) { toast("err", NO_WAREHOUSE_MESSAGE); setSaving(false); return }
    const { error } = await supabase.from("stock_levels").upsert(writable, { onConflict: "product_id,warehouse_id" })
    if (error) { toast("err", error.message) } else {
      toast("ok", `Saved ${writable.length} stock level entries.` +
        (dropped ? ` ${dropped} skipped — those branches hold no stock of ours.` : ""))
    }
    setSaving(false)
  }

  function handleCSVFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setCsvPreview(null)
    setImportResult(null)
    const reader = new FileReader()
    reader.onload = (ev) => {
      const text = (ev.target?.result as string) ?? ""
      // Same real parse as the product import. This reader had the same
      // bug: it split on commas and then stripped surrounding quotes,
      // which handles a quoted field with no comma in it and nothing else
      // — a branch or product name containing one still broke the row.
      const parsed = parseCsvRows(text, (h) => h.trim().toLowerCase().replace(/[^a-z_]/g, ""))
      if (parsed.length < 1) { toast("err", "CSV must have a header row and at least one data row."); return }
      const rows: CsvRow[] = parsed.map((obj) => {
        const sku = obj.sku ?? ""
        const branchName = obj.branch_name ?? obj.branch ?? ""
        const qty = obj.qty ?? obj.quantity ?? ""
        const minimum = obj.minimum ?? obj.min ?? ""
        const product = products.find((p) => p.sku === sku)
        const branch = branches.find((b) => b.name.toLowerCase() === branchName.toLowerCase())
        return {
          sku, branchName, qty, minimum,
          productId: product?.id ?? null,
          productName: product?.name ?? "— not found —",
          branchId: branch?.id ?? null,
          valid: !!product && !!branch,
        }
      })
      setCsvPreview(rows)
    }
    reader.readAsText(file)
    if (fileRef.current) fileRef.current.value = ""
  }

  async function confirmImport() {
    if (!csvPreview) return
    setImporting(true)
    const valid = csvPreview.filter((r) => r.valid)
    const skipped = csvPreview.length - valid.length
    if (valid.length === 0) { toast("err", "No valid rows to import."); setImporting(false); return }
    const upserts = valid.map((r) => ({
      product_id: r.productId!,
      branch_id: r.branchId!,
      quantity: r.qty !== "" ? parseInt(r.qty) || 0 : 0,
      minimum_override: r.minimum !== "" ? parseInt(r.minimum) || null : null,
      updated_at: new Date().toISOString(),
    }))
    const whMap = await warehousesByBranch(supabase)
    const writable = upserts.flatMap((u) => {
      const warehouseId = whMap.get(u.branch_id)
      if (!warehouseId) return []
      // branch_id is dropped: the consistency trigger derives it from the
      // warehouse, and sending both invites them to disagree.
      const { branch_id: _drop, ...rest } = u
      void _drop
      return [{ ...rest, warehouse_id: warehouseId }]
    })
    const noWarehouse = upserts.length - writable.length
    if (writable.length === 0) { toast("err", NO_WAREHOUSE_MESSAGE); setImporting(false); return }
    const { error } = await supabase.from("stock_levels").upsert(writable, { onConflict: "product_id,warehouse_id" })
    if (error) {
      toast("err", error.message)
    } else {
      toast("ok", `Imported ${writable.length} rows.${skipped > 0 ? ` ${skipped} skipped (not found).` : ""}` +
        (noWarehouse ? ` ${noWarehouse} skipped — branch holds no stock of ours.` : ""))
      setImportResult({ ok: valid.length, skipped })
      setCsvPreview(null)
      setLoadKey((k) => k + 1)
    }
    setImporting(false)
  }

  if (loading) return <p className="text-subtle text-sm text-center py-12">Loading…</p>

  return (
    <>
      <div className="flex items-start justify-between mb-4 gap-4">
        <p className="text-sm text-muted">Set opening stock quantities and shop-specific minimum levels. The shop minimum overrides the global product minimum for alerts.</p>
        <div className="flex gap-2 shrink-0">
          <button
            onClick={() => fileRef.current?.click()}
            className="btn-ghost border border-sand text-sm py-2 px-3 flex items-center gap-2"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
            Import CSV
          </button>
          <input ref={fileRef} type="file" accept=".csv" className="hidden" onChange={handleCSVFile} />
          <button onClick={handleSaveAll} disabled={saving} className="btn-primary text-sm py-2">
            {saving ? "Saving…" : "Save All"}
          </button>
        </div>
      </div>

      {/* CSV format hint */}
      <p className="text-xs text-subtle mb-3">CSV columns: <code className="text-subtle">sku, branch_name, qty, minimum</code></p>

      {/* Import result banner */}
      {importResult && (
        <div className="note note-g mb-4 items-center">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" className="text-good-70 shrink-0"><polyline points="20 6 9 17 4 12"/></svg>
          <span className="text-good-70">Imported {importResult.ok} rows successfully.</span>
          {importResult.skipped > 0 && <span className="text-amber-70">{importResult.skipped} skipped (SKU or shop not found).</span>}
          <button onClick={() => setImportResult(null)} className="ml-auto text-subtle hover:text-ink text-xs">Dismiss</button>
        </div>
      )}

      {/* CSV preview & confirm */}
      {csvPreview && (
        <div className="mb-6 card overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-sand">
            <div>
              <p className="text-ink text-sm font-semibold">Import preview — {csvPreview.length} rows</p>
              <p className="text-muted text-xs mt-0.5">
                {csvPreview.filter((r) => r.valid).length} valid · {csvPreview.filter((r) => !r.valid).length} will be skipped
              </p>
            </div>
            <div className="flex gap-2">
              <button onClick={() => setCsvPreview(null)} className="btn-ghost text-xs py-1.5 px-3 border border-sand">Cancel</button>
              <button
                onClick={confirmImport}
                disabled={importing || csvPreview.filter((r) => r.valid).length === 0}
                className="btn-primary text-xs py-1.5 px-3"
              >
                {importing ? "Importing…" : `Confirm import (${csvPreview.filter((r) => r.valid).length})`}
              </button>
            </div>
          </div>
          <div className="overflow-x-auto max-h-72 overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-panel z-10">
                <tr className="border-b border-sand">
                  <th className="text-left px-3 py-2 text-muted font-medium">SKU</th>
                  <th className="text-left px-3 py-2 text-muted font-medium">Product</th>
                  <th className="text-left px-3 py-2 text-muted font-medium">Shop</th>
                  <th className="text-right px-3 py-2 text-muted font-medium">Qty</th>
                  <th className="text-right px-3 py-2 text-muted font-medium">Min</th>
                  <th className="text-center px-3 py-2 text-muted font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {csvPreview.map((row, i) => (
                  <tr key={i} className={`border-b border-sand ${row.valid ? "" : "opacity-50"}`}>
                    <td className="px-3 py-1.5 font-mono text-muted">{row.sku}</td>
                    <td className="px-3 py-1.5 text-ink">{row.productName}</td>
                    <td className="px-3 py-1.5 text-muted">{row.branchName || "—"}</td>
                    <td className="px-3 py-1.5 text-right text-muted">{row.qty || "—"}</td>
                    <td className="px-3 py-1.5 text-right text-amber-70">{row.minimum || "—"}</td>
                    <td className="px-3 py-1.5 text-center">
                      {row.valid
                        ? <span className="badge bg-good-50 text-good-70 border border-sage">Ready</span>
                        : <span className="badge bg-danger-50 text-danger-70 border border-danger-60">
                            {!row.productId ? "SKU not found" : "Shop not found"}
                          </span>
                      }
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-sand">
                <th className="text-left px-4 py-3 text-muted font-medium sticky left-0 bg-panel z-10">Product</th>
                <th className="text-left px-3 py-3 text-muted font-medium text-xs">Type</th>
                {branches.map((b) => (
                  <th key={b.id} className="text-center px-2 py-3 text-muted font-medium min-w-[110px] text-xs">{b.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {products.map((p) => (
                <tr key={p.id} className="border-b border-sand hover:bg-panel transition-colors">
                  <td className="px-4 py-2 sticky left-0 bg-cream z-10">
                    <p className="text-ink text-sm font-medium">{p.name}</p>
                    <p className="text-subtle text-xs font-mono">{p.sku}</p>
                  </td>
                  <td className="px-3 py-2">
                    <span className={`badge text-[10px] ${p.type === "fg" ? "bg-info-50 text-info-65 border-info-60" : "bg-amber-50 text-amber-70 border-amber-60"} border`}>
                      {p.type === "fg" ? "FG" : "Consumable"}
                    </span>
                  </td>
                  {branches.map((b) => (
                    <td key={b.id} className="px-2 py-2 text-center">
                      <div className="flex flex-col gap-1 items-center">
                        <input
                          type="number"
                          min="0"
                          value={grid[p.id]?.[b.id]?.qty ?? ""}
                          onChange={(e) => handleCell(p.id, b.id, "qty", e.target.value)}
                          placeholder="Qty"
                          title="Opening stock quantity"
                          className="w-16 bg-panel border border-sand text-ink text-center text-xs rounded-md px-1.5 py-1 outline-none focus:border-sand focus:ring-1 focus:ring-accent/20 transition-all"
                        />
                        <input
                          type="number"
                          min="0"
                          value={grid[p.id]?.[b.id]?.min ?? ""}
                          onChange={(e) => handleCell(p.id, b.id, "min", e.target.value)}
                          placeholder="Min"
                          title={`Branch minimum (global: ${p.reorder_threshold})`}
                          className="w-16 bg-panel border border-amber-60 text-amber-70 text-center text-xs rounded-md px-1.5 py-1 outline-none focus:border-amber-60 focus:ring-1 focus:ring-amber-60/20 transition-all"
                        />
                      </div>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="px-4 py-2 border-t border-sand flex items-center gap-3 text-xs text-subtle">
          <span className="inline-block w-3 h-3 rounded bg-panel border border-sand flex-shrink-0" /> Qty — opening stock
          <span className="inline-block w-3 h-3 rounded bg-panel border border-amber-60 flex-shrink-0 ml-2" /> Min — branch minimum (overrides global)
        </div>
      </div>
    </>
  )
}

// ── Settings page ─────────────────────────────────────────────────────────────

/**
 * One page, five tabs — and now also four single-purpose routes.
 *
 * The menu used to carry an item called "Settings" inside a section called
 * "Setting", and the thing somebody wanted was a tab they could not see
 * from the menu. `/settings/store`, `/settings/product`,
 * `/settings/consumable` and `/settings/stock-level` each render ONE tab
 * and hide the tab bar.
 *
 * Reusing this component rather than splitting the file into five. The
 * tabs share a toast, a profile gate and four fetch patterns; copying them
 * apart is how two screens drift, and the navigation already taught that
 * lesson expensively. `only` is the whole difference.
 */
export default function SettingsBody({ only }: { only?: Tab } = {}) {
  const { profile, loading: profileLoading } = useProfile()
  const [tab, setTab] = useState<Tab>(only ?? "branches")
  const { toasts, show } = useToast()

  const canManageSettings = can(profile, "settings")

  if (profileLoading) return <div className="flex items-center justify-center h-64 text-muted">Loading…</div>

  if (!canManageSettings) return (
    <div className="flex items-center justify-center h-64 text-muted flex-col gap-2">
      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0110 0v4"/></svg>
      <p className="text-sm">Settings are accessible to managers and admins only.</p>
    </div>
  )

  return (
    <div className="h-full overflow-y-auto">
      <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-4">
        <PageHeader
          title={only ? (TABS.find((t) => t.key === only)?.label ?? "Settings") : "Settings"}
          subtitle="Shops, suppliers, products and stock levels" />

        {/* Tabs — hidden when the route already names one. A tab bar above
            a single tab is furniture, and the menu is the navigation now. */}
        <div className={`flex border-b border-sand gap-1 ${only ? "hidden" : ""}`}>
          {TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${
                tab === t.key ? "border-sand text-ink" : "border-transparent text-muted hover:text-ink"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === "branches"     && <BranchesTab toast={show} />}
        {tab === "suppliers"    && <SuppliersTab toast={show} />}
        {tab === "fg"           && <ProductsTab type="fg" title="Product" toast={show} profileId={profile?.id ?? null} />}
        {tab === "consumables"  && <ProductsTab type="consumable" title="Consumable" toast={show} profileId={profile?.id ?? null} />}
        {tab === "stock-levels" && <StockLevelsTab toast={show} />}
      </div>

      {/* Toast stack */}
      <div className="fixed bottom-6 right-6 flex flex-col gap-2 z-50 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`flex items-center gap-2 px-4 py-3 rounded-xl shadow-xl text-sm font-medium border transition-all duration-300 ${
              t.type === "ok"
                ? "bg-good-50 border-sage text-good-70"
                : "bg-danger-50 border-danger-60 text-danger-70"
            }`}
          >
            {t.type === "ok"
              ? <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><polyline points="20 6 9 17 4 12"/></svg>
              : <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            }
            {t.text}
          </div>
        ))}
      </div>
    </div>
  )
}

