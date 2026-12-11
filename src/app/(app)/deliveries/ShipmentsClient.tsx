"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { addDaysISO } from "@/lib/day"
import { uploadDocument, signedUrl, KIND_LABEL, type DocKind } from "@/lib/delivery-documents"
import {
  requestShipment, scheduleShipment, dispatchShipment,
  checkInShipment, cancelShipment,
} from "./shipment-actions"

export interface BoardCell {
  branchId: string; branch: string; group: string; groupOrder: number
  date: string; deliveryId: string | null; reference: string | null
  status: string | null; slot: string | null; exactTime: string | null
  note: string | null; documentsReady: boolean
}
export interface WaitingRow {
  id: string; branchId: string; branch: string; reference: string
  dateWanted: string | null; note: string | null
}
export interface ShopOption {
  id: string; name: string; requires: "doi" | "so"
  address: string; contact: string; conditions: string
}
export interface ComingRow {
  id: string; branchId: string; branch: string; date: string
  slot: string | null; exactTime: string | null; status: string
  note: string | null
  requestDocKind: string | null; requestDocPath: string | null; doPath: string | null
}

/**
 * Colour by stage (C). One ladder, from "asked for" to "here".
 *
 * The tokens are the app's own status set — the same ladder the approval
 * chain uses — rather than new colours. A stage is a stage.
 */
const STAGE: Record<string, { label: string; cls: string }> = {
  requested:  { label: "Requested",  cls: "bg-panel text-muted border-sand" },
  scheduled:  { label: "Scheduled",  cls: "bg-sage-light text-brand-900 border-sage" },
  in_transit: { label: "On the way", cls: "bg-good-50 text-good-70 border-good-60" },
  received:   { label: "Received",   cls: "bg-brown text-on-brand border-brown" },
  cancelled:  { label: "Cancelled",  cls: "bg-danger-50 text-danger-70 border-danger-60" },
}

const fmtDay = (iso: string) =>
  new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB",
    { weekday: "short", day: "numeric", timeZone: "UTC" })

export default function ShipmentsClient(props: {
  canSchedule: boolean; canRequest: boolean
  view: "week" | "month"; from: string; to: string; today: string
  board: BoardCell[]; waiting: WaitingRow[]; shops: ShopOption[]; coming: ComingRow[]
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [asking, setAsking] = useState(false)

  const say = (ok: boolean, text: string) => {
    setMsg({ ok, text })
    setTimeout(() => setMsg(null), 6000)
  }
  const run = async (fn: () => Promise<{ ok: boolean; error?: string }>, done: string) => {
    setBusy(true)
    const r = await fn()
    setBusy(false)
    // The database's own words, never a second copy of the rule. If it
    // refuses because the DO is missing, that is what the person reads.
    if (!r.ok) say(false, r.error ?? "That did not work.")
    else { say(true, done); router.refresh() }
  }

  const days: string[] = []
  for (let d = props.from; d <= props.to; d = addDaysISO(d, 1)) days.push(d)

  return (
    <div className="p-4 max-w-full">
      <div className="flex items-center gap-3 flex-wrap mb-4">
        <h1 className="text-[22px] font-medium mr-auto">Shipments</h1>
        {props.canRequest && (
          <button onClick={() => setAsking(true)} className="btn-primary min-h-[36px]">
            New shipment request
          </button>
        )}
      </div>

      {msg && (
        <div className={`note ${msg.ok ? "note-g" : "note-r"} mb-3`}>{msg.text}</div>
      )}

      {asking && props.canRequest && (
        <RequestForm
          shops={props.shops}
          today={props.today}
          onClose={() => setAsking(false)}
          onDone={(t) => { setAsking(false); say(true, t); router.refresh() }}
        />
      )}

      {props.canSchedule ? (
        <Board {...props} days={days} busy={busy} run={run} />
      ) : (
        <Coming rows={props.coming} busy={busy} run={run} />
      )}
    </div>
  )
}

/* ── the board (C) ──────────────────────────────────────────────────────── */

function Board(props: {
  view: "week" | "month"; from: string; to: string; today: string
  board: BoardCell[]; waiting: WaitingRow[]; days: string[]
  busy: boolean
  run: (fn: () => Promise<{ ok: boolean; error?: string }>, done: string) => void
}) {
  const router = useRouter()
  const [place, setPlace] = useState<{ branchId: string; branch: string; date: string } | null>(null)
  const [open, setOpen] = useState<BoardCell | null>(null)

  // Grouped Owned store → Corner → Shelf → Pop-up, by shop_groups.sort_order.
  // The order is the company's, not this file's.
  const byShop = new Map<string, { branch: string; group: string; order: number; cells: BoardCell[] }>()
  for (const c of props.board) {
    const e = byShop.get(c.branchId) ?? { branch: c.branch, group: c.group, order: c.groupOrder, cells: [] }
    e.cells.push(c)
    byShop.set(c.branchId, e)
  }
  const shops = [...byShop.entries()].sort((a, b) =>
    a[1].order - b[1].order || a[1].branch.localeCompare(b[1].branch))

  const groups: { label: string; shops: typeof shops }[] = []
  for (const s of shops) {
    const last = groups[groups.length - 1]
    if (last && last.label === s[1].group) last.shops.push(s)
    else groups.push({ label: s[1].group, shops: [s] })
  }

  const go = (patch: Record<string, string>) => {
    const p = new URLSearchParams()
    p.set("view", patch.view ?? props.view)
    p.set("from", patch.from ?? props.from)
    router.push(`/deliveries?${p.toString()}`)
  }
  const step = (dir: number) =>
    go({ from: addDaysISO(props.from, dir * (props.view === "month" ? 30 : 7)) })

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex items-center gap-1 rounded-full border border-sand bg-surface p-0.5">
          {(["week", "month"] as const).map((v) => (
            <button key={v} onClick={() => go({ view: v })} aria-pressed={props.view === v}
              className={`px-2.5 min-h-[34px] rounded-full text-xs capitalize transition-colors
                ${props.view === v ? "bg-brown text-on-brand" : "text-muted"}`}>{v}</button>
          ))}
        </div>
        <button onClick={() => step(-1)} className="pill min-h-[34px] text-muted">‹</button>
        <span className="text-sm text-muted">{fmtDay(props.from)} – {fmtDay(props.to)}</span>
        <button onClick={() => step(1)} className="pill min-h-[34px] text-muted">›</button>
      </div>

      {/* ── waiting to schedule ────────────────────────────────────────── */}
      <div className="card card-pad">
        <div className="flex items-baseline gap-2 mb-2">
          <span className="font-medium text-ink">Waiting to schedule</span>
          <span className="text-xs text-muted">{props.waiting.length}</span>
        </div>
        {props.waiting.length === 0 ? (
          <p className="text-sm text-muted m-0">Nothing is waiting.</p>
        ) : (
          <div className="divide-y divide-sand">
            {props.waiting.map((w) => (
              <div key={w.id} className="flex items-center gap-3 py-2 flex-wrap">
                <span className="text-sm text-ink flex-1 min-w-0">
                  {w.branch}
                  <span className="block text-[11px] text-muted">
                    {w.reference}
                    {w.dateWanted ? ` · wanted ${fmtDay(w.dateWanted)}` : ""}
                    {w.note ? ` · ${w.note}` : ""}
                  </span>
                </span>
                <button
                  onClick={() => setPlace({ branchId: w.branchId, branch: w.branch,
                                            date: w.dateWanted ?? props.today })}
                  className="pill min-h-[32px] text-muted">Put on a day</button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── the grid ───────────────────────────────────────────────────── */}
      <div className="card overflow-x-auto">
        <table className="text-[12px]" style={{ minWidth: `${200 + props.days.length * 92}px` }}>
          <thead>
            <tr className="text-muted">
              <th className="text-left font-normal px-3 py-2">Shop</th>
              {props.days.map((d) => (
                <th key={d} className="font-normal px-1 py-2 text-center">
                  <span className={d === props.today ? "text-brown font-medium" : ""}>{fmtDay(d)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <>
                <tr key={`g-${g.label}`}>
                  <td colSpan={props.days.length + 1}
                      className="px-3 pt-3 pb-1 text-[11px] uppercase tracking-wide text-subtle">
                    {g.label}
                  </td>
                </tr>
                {g.shops.map(([branchId, s]) => (
                  <tr key={branchId} className="border-t border-sand">
                    <td className="px-3 py-1.5 text-ink whitespace-nowrap">{s.branch}</td>
                    {props.days.map((d) => {
                      const cell = s.cells.find((c) => c.date === d && c.deliveryId)
                      if (!cell) {
                        return (
                          <td key={d} className="p-0.5 text-center">
                            {/* C: logistics can schedule directly on any empty cell. */}
                            <button
                              onClick={() => setPlace({ branchId, branch: s.branch, date: d })}
                              className="w-full min-h-[30px] rounded border border-dashed border-sand
                                         text-subtle hover:text-muted text-[11px]"
                              aria-label={`Schedule a shipment to ${s.branch} on ${d}`}>+</button>
                          </td>
                        )
                      }
                      const st = STAGE[cell.status ?? ""] ?? STAGE.requested
                      return (
                        <td key={d} className="p-0.5 text-center">
                          <button onClick={() => setOpen(cell)}
                            className={`w-full min-h-[30px] rounded border text-[11px] px-1 ${st.cls}`}>
                            {st.label}
                            {cell.slot && (
                              <span className="block text-[10px] opacity-80">
                                {cell.exactTime ? cell.exactTime.slice(0, 5) : cell.slot}
                              </span>
                            )}
                            {/* Waiting on paperwork is not the same as waiting
                                on a van, and the board says which. */}
                            {cell.status === "scheduled" && !cell.documentsReady && (
                              <span className="block text-[10px] text-danger-70">no DO</span>
                            )}
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </>
            ))}
          </tbody>
        </table>
      </div>

      {place && (
        <PlaceOnDay
          {...place}
          onClose={() => setPlace(null)}
          onPick={(date, slot, time) => {
            const w = props.waiting.find((x) => x.branchId === place.branchId)
            if (!w) { setPlace(null); return }
            props.run(() => scheduleShipment({ deliveryId: w.id, date, slot, time }),
                      `${place.branch} scheduled for ${fmtDay(date)}.`)
            setPlace(null)
          }}
        />
      )}

      {open && (
        <ShipmentPanel cell={open} onClose={() => setOpen(null)} busy={props.busy} run={props.run} />
      )}
    </div>
  )
}

/* ── putting one on a day ───────────────────────────────────────────────── */

function PlaceOnDay(props: {
  branch: string; date: string
  onClose: () => void
  onPick: (date: string, slot: "morning" | "afternoon", time?: string) => void
}) {
  const [date, setDate] = useState(props.date)
  const [slot, setSlot] = useState<"morning" | "afternoon">("morning")
  const [time, setTime] = useState("")

  return (
    <div className="card card-pad border-brown">
      <p className="text-sm font-medium text-ink">Put {props.branch} on a day</p>
      <div className="flex gap-2 flex-wrap mt-3 items-center">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
               className="input-field w-auto" aria-label="Day" />
        {/* ANSWER 2: the half-day is required; the exact time is optional and
            added when logistics knows it. */}
        <div className="flex items-center gap-1 rounded-full border border-sand bg-surface p-0.5">
          {(["morning", "afternoon"] as const).map((s) => (
            <button key={s} onClick={() => setSlot(s)} aria-pressed={slot === s}
              className={`px-3 min-h-[34px] rounded-full text-xs capitalize
                ${slot === s ? "bg-brown text-on-brand" : "text-muted"}`}>{s}</button>
          ))}
        </div>
        <input type="time" value={time} onChange={(e) => setTime(e.target.value)}
               className="input-field w-auto" aria-label="Exact time, if known"
               placeholder="exact time, if known" />
      </div>
      <p className="text-xs text-muted mt-1.5">
        Morning or afternoon is enough. Add an exact time only when you know it.
      </p>
      <div className="flex gap-2 mt-3">
        <button onClick={() => props.onPick(date, slot, time || undefined)}
                className="btn-primary min-h-[36px]">Schedule it</button>
        <button onClick={props.onClose} className="text-sm text-muted px-3">Cancel</button>
      </div>
    </div>
  )
}

/* ── one shipment, opened from the board ────────────────────────────────── */

function ShipmentPanel(props: {
  cell: BoardCell
  onClose: () => void
  busy: boolean
  run: (fn: () => Promise<{ ok: boolean; error?: string }>, done: string) => void
}) {
  const c = props.cell
  const [reason, setReason] = useState("")
  const [cancelling, setCancelling] = useState(false)
  const [upErr, setUpErr] = useState<string | null>(null)

  const attach = async (file: File, kind: DocKind) => {
    setUpErr(null)
    const r = await uploadDocument({
      file, deliveryId: c.deliveryId!, branchId: c.branchId, kind })
    if (!r.ok) setUpErr(r.error)
  }

  return (
    <div className="card card-pad border-brown">
      <div className="flex items-baseline gap-2 flex-wrap">
        <span className="font-medium text-ink">{c.branch}</span>
        <span className="text-xs text-muted">{c.reference}</span>
        <button onClick={props.onClose} className="ml-auto text-sm text-muted">Close</button>
      </div>
      <p className="text-xs text-muted mt-1">
        {STAGE[c.status ?? ""]?.label ?? c.status} · {fmtDay(c.date)}
        {c.slot ? ` · ${c.exactTime ? c.exactTime.slice(0, 5) : c.slot}` : ""}
      </p>
      {c.note && <p className="text-sm text-ink mt-2">{c.note}</p>}

      {c.status === "scheduled" && (
        <div className="mt-3">
          <label className="block text-xs text-muted mb-1">
            The DO, uploaded the day it leaves
          </label>
          <input type="file" accept="application/pdf,image/*"
                 onChange={(e) => { const f = e.target.files?.[0]; if (f) void attach(f, "do") }}
                 className="text-xs" />
          <button
            onClick={() => props.run(() => dispatchShipment(c.deliveryId!), "On the way.")}
            disabled={props.busy}
            className="btn-primary min-h-[36px] mt-2 block">Mark it on the way</button>
          <p className="text-[11px] text-muted mt-1">
            It cannot go on the way until the DO is attached.
          </p>
        </div>
      )}

      {(c.status === "scheduled" || c.status === "in_transit") && (
        <div className="mt-4 pt-3 border-t border-sand">
          {/* G: a shelf shop has nobody in it, so logistics checks it in and
              uploads the signed DO. received_by records which it was. */}
          <label className="block text-xs text-muted mb-1">
            Signed DO — for a shop with nobody in it, upload it here
          </label>
          <input type="file" accept="application/pdf,image/*"
                 onChange={(e) => { const f = e.target.files?.[0]; if (f) void attach(f, "signed_do") }}
                 className="text-xs" />
          <button
            onClick={() => props.run(
              () => checkInShipment({ deliveryId: c.deliveryId!, outcome: "in_full" }),
              "Marked received.")}
            disabled={props.busy}
            className="pill min-h-[34px] mt-2 text-muted block">Mark delivered</button>
        </div>
      )}

      {c.status !== "received" && c.status !== "cancelled" && (
        <div className="mt-4 pt-3 border-t border-sand">
          {!cancelling ? (
            <button onClick={() => setCancelling(true)}
                    className="text-xs text-danger-70 underline underline-offset-2">
              Cannot do this one
            </button>
          ) : (
            <>
              <label className="block text-xs text-muted mb-1">
                Why? The manager who asked is told, with this reason.
              </label>
              <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)}
                        className="input-field" placeholder="no van available that week" />
              <div className="flex gap-2 mt-2">
                <button
                  onClick={() => props.run(
                    () => cancelShipment({ deliveryId: c.deliveryId!, reason }),
                    "Cancelled, and the manager has been told.")}
                  disabled={props.busy || reason.trim().length < 5}
                  className="bg-danger-50 text-danger-70 border border-danger-60 text-sm
                             font-semibold rounded-lg px-4 py-1.5 disabled:opacity-40">
                  Cancel the shipment
                </button>
                <button onClick={() => setCancelling(false)} className="text-sm text-muted px-3">
                  Keep it
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {upErr && <p className="note note-r mt-3">{upErr}</p>}
    </div>
  )
}

/* ── the request form (B) ───────────────────────────────────────────────── */

function RequestForm(props: {
  shops: ShopOption[]; today: string
  onClose: () => void
  onDone: (text: string) => void
}) {
  const [shopId, setShopId] = useState(props.shops[0]?.id ?? "")
  const [when, setWhen] = useState(addDaysISO(props.today, 2))
  const [note, setNote] = useState("")
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const shop = props.shops.find((s) => s.id === shopId)
  // B: the document type FOLLOWS THE SHOP. Not a choice, and not typed.
  const kind: DocKind = (shop?.requires ?? "so") as DocKind

  const [address, setAddress] = useState("")
  const [contact, setContact] = useState("")
  const [conditions, setConditions] = useState("")
  const pick = (id: string) => {
    setShopId(id)
    // Cleared, not carried: an override typed for one shop must not follow
    // the picker to another.
    setAddress(""); setContact(""); setConditions("")
  }

  const submit = async () => {
    setErr(null)
    if (!file) { setErr(`Attach the ${KIND_LABEL[kind]} before sending.`); return }
    setBusy(true)
    const made = await requestShipment({
      branchId: shopId, dateWanted: when, note,
      address: address || undefined,
      contact: contact || undefined,
      conditions: conditions || undefined,
    })
    if (!made.ok) { setBusy(false); setErr(made.error); return }
    // The document can only be attached now: its path is namespaced by a
    // delivery id that did not exist a moment ago. Same two-phase shape the
    // other repo's attachments use, and the same consequence — a failure
    // here leaves the request standing, which the message says.
    const up = await uploadDocument({
      file, deliveryId: made.id, branchId: shopId, kind })
    setBusy(false)
    if (!up.ok) {
      setErr(`The request was made, but the ${KIND_LABEL[kind]} did not attach: ${up.error}`)
      return
    }
    props.onDone(`Requested for ${shop?.name ?? "the shop"}, ${fmtDay(when)}.`)
  }

  return (
    <div className="card card-pad border-brown mb-4">
      <p className="font-medium text-ink">New shipment request</p>

      <label className="block text-sm font-medium text-muted mt-3 mb-1.5">Shop</label>
      <select value={shopId} onChange={(e) => pick(e.target.value)} className="input-field">
        {props.shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>

      <label className="block text-sm font-medium text-muted mt-3 mb-1.5">Date wanted</label>
      <input type="date" value={when} min={props.today}
             onChange={(e) => setWhen(e.target.value)} className="input-field" />

      <label className="block text-sm font-medium text-muted mt-3 mb-1.5">
        {KIND_LABEL[kind]} — required before sending
      </label>
      <input type="file" accept="application/pdf,image/*"
             onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-sm" />
      <p className="text-xs text-muted mt-1">
        {shop?.requires === "doi"
          ? "An owned store takes a DOI."
          : "A corner, shelf or pop-up takes an SO."}
        {" "}What is being sent is in the document — there is no product list here.
      </p>

      <label className="block text-sm font-medium text-muted mt-3 mb-1.5">Note</label>
      <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)}
                className="input-field" placeholder="anything logistics should know" />

      {/* B: these come from the Shop page and are editable for ONE shipment. */}
      <div className="mt-3 pt-3 border-t border-sand">
        <p className="text-xs text-muted">
          From the Shop page. Change them here for this shipment only — the shop is not touched.
        </p>
        <textarea rows={2} value={address} onChange={(e) => setAddress(e.target.value)}
                  className="input-field mt-2" aria-label="Deliver to"
                  placeholder={shop?.address || "deliver to — not set on the Shop page"} />
        <input type="text" value={contact} onChange={(e) => setContact(e.target.value)}
               className="input-field mt-2" aria-label="Receiving contact"
               placeholder={shop?.contact || "receiving contact — not set on the Shop page"} />
        <textarea rows={2} value={conditions} onChange={(e) => setConditions(e.target.value)}
                  className="input-field mt-2" aria-label="Delivery conditions"
                  placeholder={shop?.conditions || "delivery conditions — not set on the Shop page"} />
      </div>

      {err && <p className="note note-r mt-3">{err}</p>}

      <div className="flex gap-2 mt-3">
        <button onClick={submit} disabled={busy || !shopId}
                className="btn-primary min-h-[36px]">
          {busy ? "Sending…" : "Send the request"}
        </button>
        <button onClick={props.onClose} className="text-sm text-muted px-3">Cancel</button>
      </div>
    </div>
  )
}

/* ── the phone (E) and check-in (F) ─────────────────────────────────────── */

function Coming(props: {
  rows: ComingRow[]
  busy: boolean
  run: (fn: () => Promise<{ ok: boolean; error?: string }>, done: string) => void
}) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">Coming to your shops, next 7 days.</p>
      {props.rows.length === 0 ? (
        <div className="card card-pad">
          <p className="empty-title">Nothing is on its way.</p>
          <p className="text-sm text-muted">
            A shipment appears here once logistics has put it on a day.
          </p>
        </div>
      ) : (
        props.rows.map((r) => <ComingCard key={r.id} row={r} busy={props.busy} run={props.run} />)
      )}
    </div>
  )
}

function ComingCard(props: {
  row: ComingRow
  busy: boolean
  run: (fn: () => Promise<{ ok: boolean; error?: string }>, done: string) => void
}) {
  const r = props.row
  const st = STAGE[r.status] ?? STAGE.scheduled
  const [open, setOpen] = useState(false)
  const [outcome, setOutcome] = useState<"in_full" | "problem" | null>(null)
  const [note, setNote] = useState("")
  const [err, setErr] = useState<string | null>(null)

  const show = async (path: string | null) => {
    if (!path) return
    const url = await signedUrl(path)
    if (url) window.open(url, "_blank", "noopener")
  }
  const attach = async (file: File, kind: DocKind) => {
    setErr(null)
    const up = await uploadDocument({
      file, deliveryId: r.id, branchId: r.branchId, kind })
    if (!up.ok) setErr(up.error)
  }

  return (
    <div className="card card-pad">
      <div className="flex items-baseline gap-2 flex-wrap">
        <span className="font-medium text-ink">{r.branch}</span>
        <span className={`badge border ${st.cls}`}>{st.label}</span>
        <span className="text-xs text-muted ml-auto">
          {fmtDay(r.date)}{r.slot ? ` · ${r.exactTime ? r.exactTime.slice(0, 5) : r.slot}` : ""}
        </span>
      </div>
      {r.note && <p className="text-sm text-ink mt-1">{r.note}</p>}

      <div className="flex gap-3 mt-2 text-xs">
        {r.requestDocPath && (
          <button onClick={() => void show(r.requestDocPath)}
                  className="text-brown underline underline-offset-2">
            {(r.requestDocKind ?? "").toUpperCase() || "Document"}
          </button>
        )}
        {/* D: both DOs on the delivery, so the two can be matched. */}
        {r.doPath && (
          <button onClick={() => void show(r.doPath)}
                  className="text-brown underline underline-offset-2">DO</button>
        )}
      </div>

      {!open ? (
        <button onClick={() => setOpen(true)} className="btn-primary min-h-[40px] mt-3 w-full">
          Check it in
        </button>
      ) : (
        <div className="mt-3 pt-3 border-t border-sand">
          {/* F: two buttons, no product counting. */}
          <div className="flex gap-2 flex-wrap">
            {([["in_full", "Received in full"], ["problem", "Received with a problem"]] as const)
              .map(([k, label]) => (
                <button key={k} onClick={() => setOutcome(k)} aria-pressed={outcome === k}
                  className={`pill min-h-[40px] ${outcome === k
                    ? (k === "problem" ? "border-danger-60 text-danger-70" : "border-brown text-brown")
                    : "text-muted"}`}>{label}</button>
              ))}
          </div>

          <label className="block text-xs text-muted mt-3 mb-1">
            Photo of the signed DO
          </label>
          <input type="file" accept="application/pdf,image/*" capture="environment"
                 onChange={(e) => { const f = e.target.files?.[0]; if (f) void attach(f, "signed_do") }}
                 className="text-xs" />

          {outcome === "problem" && (
            <>
              <label className="block text-xs text-muted mt-3 mb-1">What was wrong?</label>
              <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)}
                        className="input-field" placeholder="two boxes crushed" />
              <label className="block text-xs text-muted mt-2 mb-1">Photo of the problem</label>
              <input type="file" accept="image/*" capture="environment"
                     onChange={(e) => { const f = e.target.files?.[0]; if (f) void attach(f, "problem_photo") }}
                     className="text-xs" />
            </>
          )}

          {err && <p className="note note-r mt-3">{err}</p>}

          <div className="flex gap-2 mt-3">
            <button
              onClick={() => props.run(
                () => checkInShipment({ deliveryId: r.id, outcome: outcome!, note }),
                "Checked in.")}
              disabled={props.busy || !outcome
                        || (outcome === "problem" && note.trim().length === 0)}
              className="btn-primary min-h-[40px] disabled:opacity-40">Done</button>
            <button onClick={() => { setOpen(false); setOutcome(null) }}
                    className="text-sm text-muted px-3">Not yet</button>
          </div>
          <p className="text-[11px] text-muted mt-2">
            Nothing is counted here. What arrived is in the document.
          </p>
        </div>
      )}
    </div>
  )
}
