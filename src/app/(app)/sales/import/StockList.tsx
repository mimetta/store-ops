"use client"

/**
 * Slot 4 — the stock-on-hand report, read for the PRODUCT LIST.
 *
 * ── THIS SLOT USED TO BE SHUT, AND HALF OF IT STILL IS ────────────────────
 *
 * It said "the stock-on-hand report opens with Warehouse & Logistic", which
 * was true about the QUANTITIES and hid the half of the file that is useful
 * now. The file carries the whole product list with names and selling
 * prices, and our list needs those before Warehouse opens.
 *
 * So the card is open and says exactly which half it reads. "We ignore the
 * quantities" has to be on the screen, not only in the code: somebody who
 * uploads a stock report and sees "48 products" will otherwise reasonably
 * assume their stock has just been set.
 *
 * ── THE PREVIEW IS THE FEATURE ────────────────────────────────────────────
 *
 * Three groups, because they need three different decisions:
 *
 *   NEW       we do not have it. Tick to add. All ticked by default — this
 *             is the bulk of a first load and the point of the screen.
 *   DIFFERS   we have it and the file disagrees. BOTH values side by side,
 *             ticked per product, and NOTHING ticked by default.
 *   AGREES    counted, not listed. A hundred rows of "these are the same"
 *             is noise that buries the twelve that are not.
 *
 * ── THE RULE CHANGED, AND THIS COMMENT IS THE RECORD OF IT ───────────────
 *
 * This card was built to "never overwrite a name or price somebody set by
 * hand without it being shown and chosen, per product". **AdaPOS is now the
 * product master** (107): its code, name and selling price win, and Store
 * Ops adds by hand only what AdaPOS does not carry.
 *
 * So "Use AdaPOS for all" accepts every difference in one press. What did
 * NOT change is that the preview comes first and nothing is written until
 * somebody presses a button — the decision removed the per-product
 * QUESTION, not the look before you leap. The per-product ticks stay for
 * the case where one row is wrong.
 *
 * Nothing here is ticked when the preview opens, including now. "Use AdaPOS
 * for all" is a press, not a default: a screen that arrives pre-armed to
 * rewrite forty names is one mis-click from doing it.
 */

import { useRef, useState, useTransition } from "react"
import SlotCard from "@/components/records/SlotCard"
import {
  previewStockList, applyStockList,
  type StockListPreview, type StockListResult,
} from "./stock-list-actions"

const money = (n: number | null) =>
  n === null ? "—" : "฿" + n.toLocaleString("en-GB",
    { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export default function StockList({ n, mayLoad, optional }: {
  n: number
  /** admin or manager — the capability the products policy requires. */
  mayLoad: boolean
  /** True in its home on Setting > Product: a one-off that fills the
   *  product list, not part of anybody's day. */
  optional?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, start] = useTransition()
  const [preview, setPreview] = useState<StockListPreview | null>(null)
  const [result, setResult] = useState<StockListResult | null>(null)

  // What is ticked. SKU sets rather than row copies, so an edit to the
  // preview cannot drift from what gets saved.
  const [addOn, setAddOn] = useState<Set<string>>(new Set())
  const [nameOn, setNameOn] = useState<Set<string>>(new Set())
  const [priceOn, setPriceOn] = useState<Set<string>>(new Set())

  function reset() {
    setPreview(null); setResult(null)
    setAddOn(new Set()); setNameOn(new Set()); setPriceOn(new Set())
    if (input.current) input.current.value = ""
  }

  function choose(f: File | null) {
    setPreview(null); setResult(null)
    if (!f) return
    const form = new FormData()
    form.set("file", f)
    start(async () => {
      const p = await previewStockList(form)
      setPreview(p)
      // Everything NEW starts ticked; nothing that would overwrite does.
      setAddOn(new Set(p.ok ? (p.new ?? []).map((r) => r.sku) : []))
      setNameOn(new Set())
      setPriceOn(new Set())
    })
  }

  function toggle(set: Set<string>, put: (s: Set<string>) => void, sku: string, on: boolean) {
    const next = new Set(set)
    if (on) next.add(sku)
    else next.delete(sku)
    put(next)
  }

  function save() {
    if (!preview?.ok) return
    const add = (preview.new ?? [])
      .filter((r) => addOn.has(r.sku))
      .map((r) => ({ sku: r.sku, name: r.name, price: r.price }))

    const update = (preview.differs ?? []).flatMap((d) => {
      const patch: { sku: string; name?: string; price?: number } = { sku: d.sku }
      if (nameOn.has(d.sku)) patch.name = d.fileName
      if (priceOn.has(d.sku) && d.filePrice !== null) patch.price = d.filePrice
      return patch.name !== undefined || patch.price !== undefined ? [patch] : []
    })

    start(async () => {
      const r = await applyStockList({
        add, update,
        // Every code in the file, so a product it merely CONFIRMS is
        // recorded as one AdaPOS carries. 107.
        seen: preview.seen ?? [],
        seenIn: preview.branchCode ?? null,
      })
      setResult(r)
      if (r.ok) { setPreview(null); if (input.current) input.current.value = "" }
    })
  }

  const newRows = preview?.ok ? preview.new ?? [] : []
  const diffRows = preview?.ok ? preview.differs ?? [] : []
  const nameDiffCount = diffRows.filter((d) => d.nameDiffers).length
  const priceDiffCount = diffRows.filter((d) => d.priceDiffers).length
  const chosen = addOn.size + diffRows.filter(
    (d) => nameOn.has(d.sku) || priceOn.has(d.sku)).length

  const status = !mayLoad ? "not-yours"
    : result?.ok ? "uploaded"
    : preview?.ok ? "differs"
    : "missing"

  return (
    <SlotCard
      n={n}
      title={optional ? "Fill the product list from AdaPOS" : "Stock on hand"}
      requirement={mayLoad ? "Optional" : null}
      blurb={
        "AdaPOS is the product master: its code, name and selling price win. " +
        "This reads them out of the stock-on-hand report, shows what would " +
        "change, and saves nothing until you press the button. The quantities " +
        "in this file are NOT loaded — our stock comes from our own counts " +
        "and movements, and Warehouse is not open yet."
      }
      status={status}
      detail={
        result?.ok
          ? `${result.added} added, ${result.namesChanged} name${result.namesChanged === 1 ? "" : "s"}` +
            ` and ${result.pricesChanged} price${result.pricesChanged === 1 ? "" : "s"} changed.`
          : preview?.ok
            ? `${preview.inFile} products in the file — ${newRows.length} new, ` +
              `${diffRows.length} different, ${preview.same} already agree.`
            : undefined
      }
    >
      {!mayLoad ? (
        <p className="text-[13px] text-muted">
          The product list is loaded by an admin or a manager. Uploading the
          bill file above is unaffected.
        </p>
      ) : (
      <>
        {result?.ok && (
          <div className="note note-g mb-3">
            <span aria-hidden="true">✓</span>
            <span>
              <strong className="font-medium">{result.added}</strong> product
              {result.added === 1 ? "" : "s"} added
              {!!result.namesChanged && `, ${result.namesChanged} name${result.namesChanged === 1 ? "" : "s"} changed`}
              {!!result.pricesChanged && `, ${result.pricesChanged} price${result.pricesChanged === 1 ? "" : "s"} changed`}
              . {result.confirmed ? `${result.confirmed} products confirmed as AdaPOS's. ` : ""}
              Nothing else was touched, and no stock quantity was loaded.
              {result.alreadyThere && result.alreadyThere.length > 0 && (
                <> {result.alreadyThere.length} were added by somebody else
                since the preview and were left exactly as they are
                ({result.alreadyThere.slice(0, 3).join(", ")}
                {result.alreadyThere.length > 3 ? "…" : ""}).</>
              )}
            </span>
          </div>
        )}
        {result && !result.ok && <div className="note note-r mb-3">{result.error}</div>}
        {preview && !preview.ok && <div className="note note-r mb-3">{preview.error}</div>}

        {!preview?.ok && (
          <input
            ref={input}
            type="file"
            accept=".xlsx,.xls"
            disabled={busy}
            onChange={(e) => choose(e.target.files?.[0] ?? null)}
            className="block w-full text-[13px] file:mr-3 file:py-2 file:px-3
                       file:rounded-lg file:border file:border-sand file:bg-surface
                       file:text-[13px] file:text-ink"
          />
        )}
        {busy && <p className="text-[13px] text-muted mt-2">Reading…</p>}

        {preview?.ok && (
          <div className="mt-1">
            {/* The quantities line, on screen and not only in the code. */}
            <p className="text-[12px] text-muted border border-sand rounded-lg px-3 py-2 mb-3">
              Read from this file: product code, name and selling price.
              <strong className="font-medium"> Not read: the stock quantities.</strong>
              {" "}Nothing is saved until you press the button at the foot.
            </p>

            {preview.conflicts && preview.conflicts.length > 0 && (
              <div className="note note-a mb-3">
                <span aria-hidden="true">!</span>
                <span>
                  {preview.conflicts.length} product
                  {preview.conflicts.length === 1 ? " gives" : "s give"} two
                  different values in this file and {preview.conflicts.length === 1 ? "is" : "are"} left
                  out rather than guessed:{" "}
                  {preview.conflicts.slice(0, 4).map((c) =>
                    `${c.sku} (${c.field}: ${c.values.join(" / ")})`).join("; ")}
                  {preview.conflicts.length > 4 ? "…" : ""}
                </span>
              </div>
            )}

            {preview.skipped && preview.skipped.length > 0 && (
              <div className="note note-a mb-3">
                <span aria-hidden="true">!</span>
                <span>
                  {preview.skipped.length} row
                  {preview.skipped.length === 1 ? "" : "s"} could not be used:{" "}
                  {preview.skipped.slice(0, 4).map((s) => `${s.sku} — ${s.why}`).join("; ")}
                  {preview.skipped.length > 4 ? "…" : ""}
                </span>
              </div>
            )}

            {/* ── NEW ─────────────────────────────────────────────────── */}
            {newRows.length > 0 && (
              <>
                <div className="flex items-baseline gap-2 mt-4 mb-1 flex-wrap">
                  <p className="text-[11px] text-subtle uppercase tracking-wide flex-1">
                    New — not in the product list ({newRows.length})
                  </p>
                  <button
                    type="button"
                    onClick={() => setAddOn(addOn.size === newRows.length
                      ? new Set() : new Set(newRows.map((r) => r.sku)))}
                    className="text-[12px] text-brown underline"
                  >
                    {addOn.size === newRows.length ? "Tick none" : "Tick all"}
                  </button>
                </div>
                <div className="overflow-x-auto max-h-[300px] overflow-y-auto">
                  <table className="w-full text-[13px]">
                    <thead>
                      <tr className="text-left text-muted">
                        <th className="py-1.5 pr-2 font-medium w-8"> </th>
                        <th className="py-1.5 pr-2 font-medium">Code</th>
                        <th className="py-1.5 pr-2 font-medium">Name from the file</th>
                        <th className="py-1.5 font-medium text-right">Selling price</th>
                      </tr>
                    </thead>
                    <tbody>
                      {newRows.map((r) => (
                        <tr key={r.sku} className="border-t border-sand">
                          <td className="py-1.5 pr-2">
                            <input
                              type="checkbox"
                              checked={addOn.has(r.sku)}
                              onChange={(e) => toggle(addOn, setAddOn, r.sku, e.target.checked)}
                              aria-label={`Add ${r.sku}`}
                            />
                          </td>
                          <td className="py-1.5 pr-2 whitespace-nowrap num-c">{r.sku}</td>
                          <td className="py-1.5 pr-2">{r.name}</td>
                          <td className="py-1.5 text-right num-c">{money(r.price)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {/* ── DIFFERS ─────────────────────────────────────────────── */}
            {diffRows.length > 0 && (
              <>
                <div className="flex items-baseline gap-2 mt-5 mb-1 flex-wrap">
                  <p className="text-[11px] text-subtle uppercase tracking-wide flex-1">
                    Different from ours ({diffRows.length})
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      const allOn = nameOn.size === nameDiffCount
                                 && priceOn.size === priceDiffCount
                      setNameOn(allOn ? new Set()
                        : new Set(diffRows.filter((d) => d.nameDiffers).map((d) => d.sku)))
                      setPriceOn(allOn ? new Set()
                        : new Set(diffRows.filter((d) => d.priceDiffers).map((d) => d.sku)))
                    }}
                    className="text-[12px] text-brown underline"
                  >
                    {nameOn.size === nameDiffCount && priceOn.size === priceDiffCount
                      ? "Use none" : "Use AdaPOS for all"}
                  </button>
                </div>
                <p className="text-[12px] text-muted mb-2">
                  AdaPOS is the product master, so its name and price win.
                  &ldquo;Use AdaPOS for all&rdquo; accepts every row below in one
                  press; untick a row to keep ours instead. Nothing is saved
                  until you press the button at the foot.
                </p>
                <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
                  <table className="w-full text-[13px]">
                    <thead>
                      <tr className="text-left text-muted">
                        <th className="py-1.5 pr-2 font-medium">Code</th>
                        <th className="py-1.5 pr-2 font-medium">Ours</th>
                        <th className="py-1.5 pr-2 font-medium">The file says</th>
                        <th className="py-1.5 font-medium w-24">Use the file&rsquo;s</th>
                      </tr>
                    </thead>
                    <tbody>
                      {diffRows.map((d) => (
                        <tr key={d.sku} className="border-t border-sand align-top">
                          <td className="py-2 pr-2 whitespace-nowrap num-c">
                            {d.sku}
                            {d.ourSource === "manual" && (
                              <span className="block text-[10px] text-subtle">typed by hand</span>
                            )}
                          </td>
                          <td className="py-2 pr-2">
                            {d.nameDiffers && <span className="block">{d.ourName}</span>}
                            {d.priceDiffers && (
                              <span className="block num-c text-muted">{money(d.ourPrice)}</span>
                            )}
                          </td>
                          <td className="py-2 pr-2">
                            {d.nameDiffers && <span className="block">{d.fileName}</span>}
                            {d.priceDiffers && (
                              <span className="block num-c text-muted">{money(d.filePrice)}</span>
                            )}
                          </td>
                          <td className="py-2">
                            {d.nameDiffers && (
                              <label className="flex items-center gap-1.5 text-[12px]">
                                <input
                                  type="checkbox"
                                  checked={nameOn.has(d.sku)}
                                  onChange={(e) => toggle(nameOn, setNameOn, d.sku, e.target.checked)}
                                  aria-label={`Use the file's name for ${d.sku}`}
                                />
                                name
                              </label>
                            )}
                            {d.priceDiffers && (
                              <label className="flex items-center gap-1.5 text-[12px]">
                                <input
                                  type="checkbox"
                                  checked={priceOn.has(d.sku)}
                                  onChange={(e) => toggle(priceOn, setPriceOn, d.sku, e.target.checked)}
                                  aria-label={`Use the file's price for ${d.sku}`}
                                />
                                price
                              </label>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {newRows.length === 0 && diffRows.length === 0 && (
              <p className="text-center py-5 px-4 text-muted text-[13px]">
                Every product in this file is already in the list with the same
                name and price. There is nothing to save.
              </p>
            )}

            {/* A product we have and the file does NOT is left alone, and
                that is said rather than assumed. A stock report from one
                shop does not describe the whole company's product list, so
                "missing from this file" must never read as "discontinued". */}
            <p className="text-[11px] text-subtle mt-3">
              {preview.same} product{preview.same === 1 ? "" : "s"} in this file
              already agree with ours. Products we have that are not in this
              file are not touched and not deactivated — one shop&rsquo;s stock
              report does not describe the whole list.
            </p>

            <div className="flex gap-2 mt-3">
              <button
                onClick={save}
                disabled={busy || chosen === 0}
                className="btn-primary flex-1"
              >
                {busy ? "Saving…"
                  : chosen === 0 ? "Nothing ticked"
                  : `Save ${chosen} change${chosen === 1 ? "" : "s"}`}
              </button>
              <button onClick={reset} disabled={busy} className="btn-ghost">
                Cancel
              </button>
            </div>
          </div>
        )}
      </>
      )}
    </SlotCard>
  )
}
