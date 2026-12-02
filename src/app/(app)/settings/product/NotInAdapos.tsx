"use client"

/**
 * Products AdaPOS does not carry.
 *
 * AdaPOS is the product master (107). Anything active that no AdaPOS file
 * has ever carried — not a bill, not a stock-on-hand report — is either a
 * consumable of ours or something that should not be in the list.
 *
 * ── TWO GROUPS, TWO DIFFERENT ANSWERS ─────────────────────────────────────
 *
 *   Consumables   bags, papers, stickers, and anything on the weekly count
 *                 list. KEPT. AdaPOS sells finished goods and knows nothing
 *                 about a roll of stickers. Listed, never offered for
 *                 switching off, and there is no control here that could.
 *
 *   Everything    switched off in one press. Off, not deleted — history
 *   else          points at these rows and 059 makes deleting them
 *                 impossible anyway.
 *
 * The count is shown per group before anything is pressed, because "switch
 * off 226 products" and "switch off 3" deserve different amounts of
 * hesitation from the person pressing it.
 */

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { switchOffNotInAdapos } from "./not-in-adapos-actions"

export interface OrphanProduct {
  id: string
  sku: string
  name: string
  type: string | null
  grouping: string
  onCountList: boolean
}

export default function NotInAdapos({ rows, mayManage }: {
  rows: OrphanProduct[]
  mayManage: boolean
}) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [off, setOff] = useState<Set<string>>(new Set())
  const [showConsumables, setShowConsumables] = useState(false)

  const consumables = rows.filter((r) => r.grouping === "consumable")
  const others = rows.filter((r) => r.grouping === "other")

  function switchOff() {
    setMsg(null)
    start(async () => {
      const r = await switchOffNotInAdapos([...off])
      if (!r.ok) { setMsg({ ok: false, text: r.error ?? "That did not save." }); return }
      setOff(new Set())
      setMsg({
        ok: true,
        text: `${r.switchedOff} product${r.switchedOff === 1 ? "" : "s"} switched off. ` +
          `Nothing was deleted — their history is intact, and they can be switched ` +
          `back on from the product list.` +
          (r.refused && r.refused.length
            ? ` ${r.refused.length} were left alone: an AdaPOS file has since carried them.`
            : ""),
      })
      router.refresh()
    })
  }

  if (rows.length === 0) {
    return (
      <div className="card card-pad mt-3">
        <h2 className="text-[15px] font-medium mb-1">Products AdaPOS does not have</h2>
        <p className="text-[13px] text-muted">
          Every active product has been carried by an AdaPOS file — a bill or a
          stock-on-hand report. Nothing to review.
        </p>
      </div>
    )
  }

  return (
    <div className="card card-pad mt-3">
      <div className="flex items-baseline gap-2.5 mb-1 flex-wrap">
        <h2 className="text-[15px] font-medium flex-1 min-w-0">
          Products AdaPOS does not have
        </h2>
        <span className="text-xs text-muted">{rows.length} active</span>
      </div>
      <p className="text-[13px] text-muted mb-3">
        AdaPOS is the product master. These are active products that no AdaPOS
        file has ever carried — neither a bill nor a stock-on-hand report. Load
        a stock-on-hand report for each shop first, or this list will name
        products AdaPOS does have.
      </p>

      {msg && (
        <div className={`note ${msg.ok ? "note-g" : "note-r"} mb-3`}>
          {msg.ok && <span aria-hidden="true">✓</span>}
          <span>{msg.text}</span>
        </div>
      )}

      {/* ── consumables: listed, kept, not switchable ──────────────────── */}
      <div className="border border-sand rounded-lg px-3 py-2.5 mb-3">
        <div className="flex items-baseline gap-2 flex-wrap">
          <span className="text-[13px] text-ink flex-1">
            <strong className="font-medium">{consumables.length}</strong> consumable
            {consumables.length === 1 ? "" : "s"} — bags, papers, stickers and the
            weekly count list
          </span>
          <button
            type="button"
            onClick={() => setShowConsumables(!showConsumables)}
            className="text-[12px] text-brown underline"
          >
            {showConsumables ? "Hide" : "Show"}
          </button>
        </div>
        <p className="text-[12px] text-muted mt-1">
          Kept as ours. AdaPOS sells finished goods and does not carry these,
          so their absence from it means nothing. There is no control here to
          switch them off.
        </p>
        {showConsumables && (
          <div className="max-h-[260px] overflow-y-auto mt-2">
            {consumables.map((r) => (
              <div key={r.id} className="flex items-center gap-2.5 py-1.5 border-t border-sand">
                <span className="flex-1 min-w-0">
                  <span className="block truncate text-[13px]">{r.name}</span>
                  <span className="text-[11px] text-subtle">
                    {r.sku}
                    {r.onCountList ? " · on the weekly count list" : ""}
                  </span>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── everything else: switch off in one step ────────────────────── */}
      {others.length === 0 ? (
        <p className="text-[13px] text-muted">
          Nothing outside the consumables. Every other active product has been
          carried by an AdaPOS file.
        </p>
      ) : (
        <>
          <div className="flex items-baseline gap-2 mb-1 flex-wrap">
            <p className="text-[11px] text-subtle uppercase tracking-wide flex-1">
              Everything else ({others.length})
            </p>
            {mayManage && (
              <button
                type="button"
                onClick={() => setOff(off.size === others.length
                  ? new Set() : new Set(others.map((r) => r.id)))}
                className="text-[12px] text-brown underline"
              >
                {off.size === others.length ? "Tick none" : "Tick all"}
              </button>
            )}
          </div>
          <div className="max-h-[340px] overflow-y-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="text-left text-muted">
                  {mayManage && <th className="py-1.5 pr-2 font-medium w-8"> </th>}
                  <th className="py-1.5 pr-2 font-medium">Code</th>
                  <th className="py-1.5 pr-2 font-medium">Name</th>
                  <th className="py-1.5 font-medium">Type</th>
                </tr>
              </thead>
              <tbody>
                {others.map((r) => (
                  <tr key={r.id} className="border-t border-sand">
                    {mayManage && (
                      <td className="py-1.5 pr-2">
                        <input
                          type="checkbox"
                          checked={off.has(r.id)}
                          onChange={(e) => {
                            const n = new Set(off)
                            if (e.target.checked) n.add(r.id)
                            else n.delete(r.id)
                            setOff(n)
                          }}
                          aria-label={`Switch off ${r.sku}`}
                        />
                      </td>
                    )}
                    <td className="py-1.5 pr-2 whitespace-nowrap num-c">{r.sku}</td>
                    <td className="py-1.5 pr-2 truncate max-w-[260px]">{r.name}</td>
                    {/* A product with no type is shown as such rather than as
                        a blank cell — 173 of UAT's carry none, and "we never
                        said" is a different answer from "finished good". */}
                    <td className="py-1.5 text-muted">{r.type ?? "not set"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {mayManage && (
            <button
              onClick={switchOff}
              disabled={busy || off.size === 0}
              className="btn-primary w-full mt-3"
            >
              {busy ? "Switching off…"
                : off.size === 0 ? "Nothing ticked"
                : `Switch off ${off.size} product${off.size === 1 ? "" : "s"}`}
            </button>
          )}
          <p className="text-[11px] text-subtle mt-2">
            Switched off, never deleted — history points at these rows, and the
            database refuses to delete a product that has ever been counted,
            moved or sold. A product switched off stops being offered; nothing
            already recorded against it changes.
          </p>
        </>
      )}
    </div>
  )
}
