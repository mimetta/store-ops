"use client"

/**
 * Products we have, that AdaPOS calls something else.
 *
 * The bill report carries a name for every code on it, so every upload is
 * a chance for the product list to drift back into step. AdaPOS is the
 * master (107): where the name on the latest bill differs from ours, ours
 * is the one that is wrong.
 *
 * ── WHY THIS IS NOT THE UNKNOWN-CODES CARD ────────────────────────────────
 *
 * They look alike and are different jobs. An unknown CODE is a product that
 * does not exist here and has sales attached to nothing. A differing NAME
 * is a product that exists, works, and is called the wrong thing. Folding
 * them into one list would put "nothing records these sales" next to "this
 * says 100ml and AdaPOS says 100 ml" at the same urgency.
 *
 * ── ADMIN AND MANAGER ONLY ────────────────────────────────────────────────
 *
 * `products` has one write policy, `has_capability('settings')`. A KA sees
 * nothing here — not a disabled button, which invites a question nobody can
 * answer for them, but no card at all.
 */

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { takeAdaposNames } from "./name-actions"

export interface NameDifference {
  productId: string
  sku: string
  ourName: string
  adaposName: string
  lastSeenOn: string
}

export default function NameDifferences({ rows }: { rows: NameDifference[] }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [on, setOn] = useState<Set<string>>(new Set())
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  if (rows.length === 0) return null

  function save() {
    setMsg(null)
    start(async () => {
      const r = await takeAdaposNames([...on])
      if (!r.ok) { setMsg({ ok: false, text: r.error ?? "That did not save." }); return }
      setOn(new Set())
      setMsg({
        ok: true,
        text: `${r.changed} product${r.changed === 1 ? "" : "s"} renamed to match AdaPOS.` +
          (r.skipped ? ` ${r.skipped} had already moved on and were left alone.` : ""),
      })
      router.refresh()
    })
  }

  const allOn = on.size === rows.length

  return (
    <div className="card card-pad mt-3">
      <div className="flex items-baseline gap-2.5 mb-1 flex-wrap">
        <h2 className="text-[15px] font-medium flex-1 min-w-0">
          Products AdaPOS calls something else
        </h2>
        <span className="text-xs text-muted">{rows.length}</span>
      </div>
      <p className="text-[13px] text-muted mb-3">
        These products are in the list and working — only the name differs
        from the one on the latest bill. AdaPOS is the product master, so its
        name wins. Nothing is saved until you press the button.
      </p>

      {msg && (
        <div className={`note ${msg.ok ? "note-g" : "note-r"} mb-3`}>
          {msg.ok && <span aria-hidden="true">✓</span>}
          <span>{msg.text}</span>
        </div>
      )}

      <div className="flex items-baseline gap-2 mb-1 flex-wrap">
        <span className="text-[11px] text-subtle uppercase tracking-wide flex-1">
          Ours, and what the bill says
        </span>
        <button
          type="button"
          onClick={() => setOn(allOn ? new Set() : new Set(rows.map((r) => r.productId)))}
          className="text-[12px] text-brown underline"
        >
          {allOn ? "Use none" : "Use AdaPOS for all"}
        </button>
      </div>

      <div className="overflow-x-auto max-h-[320px] overflow-y-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="text-left text-muted">
              <th className="py-1.5 pr-2 font-medium w-8"> </th>
              <th className="py-1.5 pr-2 font-medium">Code</th>
              <th className="py-1.5 pr-2 font-medium">Ours</th>
              <th className="py-1.5 pr-2 font-medium">The bill says</th>
              <th className="py-1.5 font-medium">Last bill</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.productId} className="border-t border-sand align-top">
                <td className="py-2 pr-2">
                  <input
                    type="checkbox"
                    checked={on.has(r.productId)}
                    onChange={(e) => {
                      const n = new Set(on)
                      if (e.target.checked) n.add(r.productId)
                      else n.delete(r.productId)
                      setOn(n)
                    }}
                    aria-label={`Use AdaPOS's name for ${r.sku}`}
                  />
                </td>
                <td className="py-2 pr-2 whitespace-nowrap num-c">{r.sku}</td>
                <td className="py-2 pr-2">{r.ourName}</td>
                <td className="py-2 pr-2">{r.adaposName}</td>
                <td className="py-2 text-muted whitespace-nowrap">{r.lastSeenOn}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <button
        onClick={save}
        disabled={busy || on.size === 0}
        className="btn-primary w-full mt-3"
      >
        {busy ? "Renaming…"
          : on.size === 0 ? "Nothing ticked"
          : `Rename ${on.size} product${on.size === 1 ? "" : "s"}`}
      </button>
      <p className="text-[11px] text-subtle mt-2">
        Only the name changes. The code, the price and everything recorded
        against the product stay exactly as they are.
      </p>
    </div>
  )
}
