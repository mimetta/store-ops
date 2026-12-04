"use client"

/**
 * Codes that arrived on a bill and are not in the product list.
 *
 * ── WHY THIS IS A CARD AND NOT A WARNING ──────────────────────────────────
 *
 * There is no AccCloud sync and there will not be one, so the product list
 * is ours and an unknown code is a NORMAL event — not an error, and not
 * something to apologise for. The money already landed; what is missing is
 * a name. So the card reads as a short job somebody can finish, with the
 * work already half done.
 *
 * ── PRE-FILLED, EDITABLE, AND WRITTEN ONLY ON CONFIRM ─────────────────────
 *
 * AdaPOS's own name is in the box. That is almost always right and is
 * almost never what we would have typed, so it is a starting point rather
 * than an answer: every field is editable and nothing is saved until the
 * button is pressed. Ticking is per row, because a file can bring one
 * product worth adding and three that are somebody else's.
 *
 * ── A NAME AdaPOS DID NOT GIVE ────────────────────────────────────────────
 *
 * A mapped partner file has no product-name column, so `sku_name` can be
 * null. The box is then EMPTY and the row cannot be saved until somebody
 * types one — rather than pre-filling the code as the name, which would
 * produce a product called "FG1-ABPF100-B-CM" that looks deliberate.
 */
import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { addProductsFromCodes } from "./product-actions"

export interface UnmatchedCode {
  sku: string
  name: string | null
  lines: number
  units: number
  amount: number
  firstSeen: string
  lastSeen: string
  /** What the bills say it sells for. Null when no bill gave a unit price. */
  price: number | null
  /** True when that price came from a bill carrying NO discount. */
  priceFromCleanBill: boolean | null
}

const money = (n: number) =>
  `฿${n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export default function Unmatched({ codes, mayAdd, branchName }: {
  codes: UnmatchedCode[]
  /** admin or manager — the same capability the products policy requires. */
  mayAdd: boolean
  branchName: string
}) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [names, setNames] = useState<Record<string, string>>(
    Object.fromEntries(codes.map((c) => [c.sku, c.name ?? ""])))
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  // Pre-filled from the bill's unit price and EDITABLE, like the name.
  // Blank is a real answer — "we do not know what this sells for" — and is
  // saved as no price rather than as 0. An invented price is worse than a
  // missing one: it looks answered. (015 dropped `unit DEFAULT 'piece'` for
  // exactly this, and 060 dropped `reorder_threshold DEFAULT 20`.)
  const [prices, setPrices] = useState<Record<string, string>>(
    Object.fromEntries(codes.map((c) => [c.sku, c.price === null ? "" : String(c.price)])))

  if (codes.length === 0) return null

  const picked = codes.filter((c) => chosen.has(c.sku))
  const ready = picked.length > 0 && picked.every((c) => (names[c.sku] ?? "").trim() !== "")

  function save() {
    setMsg(null)
    start(async () => {
      const r = await addProductsFromCodes(
        picked.map((c) => ({
          sku: c.sku,
          name: names[c.sku] ?? "",
          price: (prices[c.sku] ?? "").trim() === ""
            ? null : Number(prices[c.sku]),
        })))
      if (!r.ok) { setMsg({ ok: false, text: r.error ?? "Could not add them." }); return }
      setChosen(new Set())
      setMsg({
        ok: true,
        text: `${r.added} product${r.added === 1 ? "" : "s"} added.` +
          (r.adoptedLines
            ? ` ${r.adoptedLines} sales line${r.adoptedLines === 1 ? "" : "s"} already ` +
              `imported now show the real name, and came off stock where the shop holds any.`
            : "") +
          (r.skipped?.length ? ` ${r.skipped.length} already existed.` : ""),
      })
      router.refresh()
    })
  }

  return (
    <div className="card card-pad mt-3 border-amber-30">
      <div className="flex items-baseline gap-2.5 mb-1 flex-wrap">
        <h2 className="text-[15px] font-medium flex-1 min-w-0">
          Codes not in the product list
        </h2>
        <span className="text-xs text-muted">{branchName}</span>
      </div>
      <p className="text-[13px] text-muted mb-3">
        {codes.length} code{codes.length === 1 ? " has" : "s have"} arrived on a bill
        and {codes.length === 1 ? "is" : "are"} not in the product list. The money is
        already counted — what is missing is the name and the shelf group.
        {mayAdd
          ? " Add them and every sale already imported under that code picks up the real name."
          : " An admin or a manager can add them."}
      </p>

      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="text-left text-subtle text-[11px]">
              {mayAdd && <th className="py-1.5 w-8"></th>}
              <th className="py-1.5">Code</th>
              <th className="py-1.5">Name {mayAdd && <span className="text-subtle">(editable)</span>}</th>
              <th className="py-1.5 text-right">Selling price</th>
              <th className="py-1.5 text-right">Units</th>
              <th className="py-1.5 text-right">Value</th>
              <th className="py-1.5">Seen</th>
            </tr>
          </thead>
          <tbody>
            {codes.map((c) => {
              const on = chosen.has(c.sku)
              return (
                <tr key={c.sku} className="border-t border-sand">
                  {mayAdd && (
                    <td className="py-2">
                      <input
                        type="checkbox"
                        checked={on}
                        aria-label={`Add ${c.sku}`}
                        onChange={() => setChosen((s) => {
                          const n = new Set(s)
                          if (on) n.delete(c.sku)
                          else n.add(c.sku)
                          return n
                        })}
                        className="min-h-[18px] min-w-[18px]"
                      />
                    </td>
                  )}
                  <td className="py-2 font-mono text-[12px]">{c.sku}</td>
                  <td className="py-2">
                    {mayAdd ? (
                      <input
                        value={names[c.sku] ?? ""}
                        onChange={(e) =>
                          setNames((n) => ({ ...n, [c.sku]: e.target.value }))}
                        placeholder={c.name ? undefined : "No name on the file — type one"}
                        aria-label={`Name for ${c.sku}`}
                        className="input w-full min-w-[180px]"
                      />
                    ) : (
                      c.name ?? <span className="text-subtle">no name on the file</span>
                    )}
                  </td>
                  {/* Pre-filled from the bill's unit price. AdaPOS discounts
                      the BILL, never the line, so this is the list price and
                      not what one customer happened to pay — measured on the
                      real imports (108). Where a code has only ever appeared
                      on a discounted bill, that is SAID rather than hidden. */}
                  <td className="py-2 text-right">
                    {mayAdd ? (
                      <>
                        <input
                          type="number" inputMode="decimal" min="0" step="0.01"
                          value={prices[c.sku] ?? ""}
                          onChange={(e) =>
                            setPrices((n) => ({ ...n, [c.sku]: e.target.value }))}
                          placeholder={c.price === null ? "no price on the bills" : undefined}
                          aria-label={`Selling price for ${c.sku}`}
                          className="input w-[110px] text-right num-c"
                        />
                        {c.price !== null && c.priceFromCleanBill === false && (
                          <span className="block text-[10px] text-amber-70 mt-0.5">
                            from a discounted bill — check it
                          </span>
                        )}
                      </>
                    ) : (
                      c.price === null
                        ? <span className="text-subtle">—</span>
                        : <span className="num-c">{money(c.price)}</span>
                    )}
                  </td>
                  <td className="py-2 text-right num-c">{c.units}</td>
                  <td className="py-2 text-right num-c">{money(c.amount)}</td>
                  <td className="py-2 text-muted text-[11px]">
                    {c.firstSeen === c.lastSeen ? c.firstSeen : `${c.firstSeen} → ${c.lastSeen}`}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {mayAdd && (
        <div className="flex items-center gap-3 mt-3 flex-wrap">
          <button onClick={save} disabled={!ready || busy} className="btn-primary">
            {busy ? "Adding…"
              : picked.length === 0 ? "Add these products"
              : `Add ${picked.length} product${picked.length === 1 ? "" : "s"}`}
          </button>
          {picked.length > 0 && !ready && (
            <span className="text-[13px] text-amber-70">
              Every ticked row needs a name.
            </span>
          )}
          <button
            onClick={() => setChosen(new Set(codes.map((c) => c.sku)))}
            disabled={busy}
            className="btn btn-ghost text-xs"
          >
            Tick all
          </button>
        </div>
      )}
      {msg && (
        <p className={`text-[13px] mt-2 ${msg.ok ? "text-good-70" : "text-danger-70"}`}>
          {msg.text}
        </p>
      )}
    </div>
  )
}
