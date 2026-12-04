"use client"

/**
 * The end-of-day form for a shop with no till of ours.
 *
 * Three things, in the order a KA knows them: what the shop took, how many
 * sales that was, and what each new product did.
 *
 * ── SEEDING FROM PROPS BELONGS IN AN EFFECT, NOT useState ─────────────────
 *
 * Changing the date is a `router.push`, which keeps this component MOUNTED.
 * A `useState` initialiser runs once per mount, so seeding the figures there
 * would carry yesterday's takings into today's blank form — the exact bug
 * already recorded against /daily. The effect below re-seeds whenever the
 * shop or the date changes.
 *
 * ── A SAVED FIGURE IS SHOWN BACK ──────────────────────────────────────────
 *
 * /daily cleared its fields on success, so a day with money in it looked
 * exactly like a day nobody had touched, and "correcting" it by typing into
 * the blank form changed nothing. Nothing is cleared here: after a save the
 * page refreshes and the fields show what is stored.
 */

import { useEffect, useState, useTransition } from "react"
import KeyInReport from "@/components/records/KeyInReport"
import {
  useKeyInReport, type SharedRow,
} from "@/components/records/useKeyInReport"

interface KeyedDayRow extends SharedRow {
  takings: number; bills: number; vip: number
}
import { useRouter } from "next/navigation"
import { saveKeyedDay, removeNpdLine } from "./actions"

export interface NpdProduct {
  id: string
  sku: string
  name: string
  selling_price: number | null
}

export interface KeyedLine {
  productId: string
  sku: string
  name: string
  unitsSold: number
  salesAmount: number
}

const money = (n: number) =>
  "฿" + n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })

interface Draft { productId: string; units: string; amount: string }

export default function DayClient({
  branches, posShops, branchId, branchName, date, today, mayKey,
  existingTotal, existingVip, existingBills, splitBills,
  npdProducts, keyed, earlierUnits,
}: {
  branches: { id: string; name: string }[]
  /** Shops the person works at that take their sales from AdaPOS, so are
   *  deliberately not in the picker. Named rather than hidden. */
  posShops: string[]
  branchId: string
  branchName: string
  date: string
  today: string
  mayKey: boolean
  existingTotal: number | null
  existingVip: number | null
  existingBills: number | null
  splitBills: number
  npdProducts: NpdProduct[]
  keyed: KeyedLine[]
  earlierUnits: { name: string; units: number }[]
}) {
  const router = useRouter()

  // ── the figures, on the same page ──────────────────────────────────────
  // VIP is carried but NOT given a column. These shops give no VIP
  // discounts at all (the 2026-12-01 decision), so the column would read 0
  // on every row for ever — and a column that is always zero is one
  // somebody eventually fills in. The figure is in the report for the day
  // somebody needs it; the screen does not ask about it.
  const {
    period, setPeriod, rows: reportRows, reading: reportReading,
    failed: reportFailed, reload: reloadReport,
  } = useKeyInReport<KeyedDayRow>("keyed_day_report", branchId, (r) => ({
    takings: Number(r.takings), bills: Number(r.bills),
  }))
  const [busy, start] = useTransition()
  const [total, setTotal] = useState("")
  const [bills, setBills] = useState("")
  const [lines, setLines] = useState<Draft[]>([])
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  // Re-seed on every change of shop or day. See the note at the top.
  useEffect(() => {
    setTotal(existingTotal === null ? "" : String(existingTotal))
    setBills(existingBills === null ? "" : String(existingBills))
    setLines([])
    setMsg(null)
  }, [branchId, date, existingTotal, existingBills])

  const go = (next: { branch?: string; date?: string }) => {
    const p = new URLSearchParams()
    p.set("branch", next.branch ?? branchId)
    p.set("date", next.date ?? date)
    router.push(`/records/day?${p.toString()}`)
  }

  const alreadyKeyed = new Set(keyed.map((k) => k.productId))
  const available = npdProducts.filter(
    (p) => !alreadyKeyed.has(p.id) && !lines.some((l) => l.productId === p.id))

  const npdDraftAmount = lines.reduce((a, l) => a + (Number(l.amount) || 0), 0)
  const keyedAmount = keyed.reduce((a, k) => a + k.salesAmount, 0)
  const npdTotal = npdDraftAmount + keyedAmount
  const totalNum = Number(total)
  const overDay = total !== "" && npdTotal > totalNum

  function save() {
    setMsg(null)
    const npd = lines
      .filter((l) => l.productId)
      .map((l) => ({
        productId: l.productId,
        unitsSold: Number(l.units) || 0,
        salesAmount: Number(l.amount) || 0,
      }))
    start(async () => {
      const r = await saveKeyedDay({
        branchId,
        date,
        // Blank is "not keying the money on this save", which is NOT zero.
        // Zero is a real answer: the shop took nothing.
        totalSales: total === "" ? null : Number(total),
        totalBills: bills === "" ? null : Number(bills),
        npd,
      })
      if (!r.ok) { setMsg({ ok: false, text: r.error ?? "That did not save." }); return }
      setLines([])
      setMsg({
        ok: true,
        text:
          `Saved${r.moneySaved ? ` — ${money(Number(total))} taken` : ""}` +
          `${r.billsSaved ? `, ${bills} sale${bills === "1" ? "" : "s"}` : ""}` +
          `${r.npdRows ? `, ${r.npdRows} new-product line${r.npdRows === 1 ? "" : "s"}` : ""}.`,
      })
      router.refresh()
      void reloadReport(period)
    })
  }

  function drop(productId: string) {
    start(async () => {
      const r = await removeNpdLine(branchId, date, productId)
      if (!r.ok) { setMsg({ ok: false, text: r.error ?? "That did not save." }); return }
      router.refresh()
      void reloadReport(period)
    })
  }

  return (
    <div className="p-4 md:p-6 max-w-2xl mx-auto pb-24">
      <div className="flex items-center gap-2 mb-1 flex-wrap">
        <h1 className="text-[22px] font-medium mr-auto">Key in the day</h1>
      </div>
      <p className="text-[13px] text-muted mb-4">
        {branchName} has no AdaPOS file, so its day is keyed here — what the
        shop took, how many sales, and what each new product did. This is the
        only place to key it: the money card on Daily sales and the units
        form on Sales by product are gone for this shop.
      </p>

      <div className="flex gap-2 mb-4 flex-wrap">
        <label className="pill">
          <span className="text-xs text-muted">Shop</span>
          <select
            value={branchId}
            onChange={(e) => go({ branch: e.target.value })}
            aria-label="Shop"
            disabled={branches.length <= 1}
            className="bg-transparent text-xs text-ink outline-none"
          >
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
        <label className="pill">
          <span className="text-xs text-muted">Day</span>
          <input
            type="date"
            value={date}
            max={today}
            onChange={(e) => e.target.value && go({ date: e.target.value })}
            aria-label="Day"
            className="bg-transparent text-xs text-ink outline-none"
          />
        </label>
      </div>

      {posShops.length > 0 && (
        <p className="text-[12px] text-muted mb-3">
          {posShops.join(" and ")} {posShops.length === 1 ? "is" : "are"} not in
          this list: {posShops.length === 1 ? "it takes" : "they take"} sales
          from an AdaPOS file, so {posShops.length === 1 ? "its" : "their"} day
          comes from Import rather than being keyed.
        </p>
      )}

      {msg && (
        <div className={`note ${msg.ok ? "note-g" : "note-r"} mb-3`}>
          {msg.ok && <span aria-hidden="true">✓</span>}
          <span>{msg.text}</span>
        </div>
      )}

      {!mayKey && (
        <div className="note note-a mb-3">
          <span aria-hidden="true">!</span>
          <span>
            You can see what was keyed for this day, and keying it is done by
            somebody with the sales permission.
          </span>
        </div>
      )}

      {/* ── what the shop took ──────────────────────────────────────────── */}
      <div className="card card-pad mb-3">
        <h2 className="text-[15px] font-medium mb-1">What the shop took</h2>
        <p className="text-[13px] text-muted mb-3">
          The money actually received for the day, after any discount. This is
          the figure commission reads.
        </p>
        <label className="block text-[13px] text-muted mb-1" htmlFor="total">
          Total sales
        </label>
        <input
          id="total"
          type="number"
          inputMode="decimal"
          min="0"
          step="0.01"
          value={total}
          disabled={!mayKey || busy}
          onChange={(e) => setTotal(e.target.value)}
          placeholder="0.00"
          className="w-full rounded-lg border border-sand px-3 py-2.5 text-[16px] num-c
                     bg-surface text-ink"
        />
        {existingVip !== null && existingVip > 0 && (
          /* There is no VIP field on this page and there is a VIP figure on
             this row. Saying so beats leaving somebody to wonder whether
             keying here wiped it — it does not; the save never names that
             column. */
          <p className="text-[12px] text-muted mt-2">
            {money(existingVip)} of this day is recorded as VIP, from before.
            Keying here leaves that untouched.
          </p>
        )}
      </div>

      {/* ── how many sales ──────────────────────────────────────────────── */}
      <div className="card card-pad mb-3">
        <h2 className="text-[15px] font-medium mb-1">How many sales</h2>
        <p className="text-[13px] text-muted mb-3">
          How many separate sales the shop made.
        </p>
        <label className="block text-[13px] text-muted mb-1" htmlFor="bills">
          Total bills
        </label>
        <input
          id="bills"
          type="number"
          inputMode="numeric"
          min="0"
          step="1"
          value={bills}
          disabled={!mayKey || busy}
          onChange={(e) => setBills(e.target.value)}
          placeholder="0"
          className="w-full rounded-lg border border-sand px-3 py-2.5 text-[16px] num-c
                     bg-surface text-ink"
        />
        {/* Bill by country is a SECOND, different observation: what could be
            attributed to a country. Shown beside this, never used to
            overwrite it — they can legitimately differ. */}
        {splitBills > 0 && (
          <p className="text-[12px] text-muted mt-2">
            Bill by country adds up to {splitBills} for this day
            {bills !== "" && Number(bills) !== splitBills && (
              <> — {Math.abs(Number(bills) - splitBills)} different from what is
              typed here. Both are kept; neither changes the other.</>
            )}
            {bills !== "" && Number(bills) === splitBills && <> — the same.</>}
          </p>
        )}
      </div>

      {/* ── new products ────────────────────────────────────────────────── */}
      <div className="card card-pad mb-3">
        <h2 className="text-[15px] font-medium mb-1">New products</h2>
        <p className="text-[13px] text-muted mb-3">
          What each new product sold today — part of the total above, not on
          top of it.
        </p>

        {keyed.length > 0 && (
          <div className="mb-3">
            {keyed.map((k) => (
              <div key={k.productId}
                   className="flex items-center gap-2.5 py-2 border-t border-sand">
                <span className="flex-1 min-w-0">
                  <span className="block truncate text-[13px] text-ink">{k.name || k.sku}</span>
                  <span className="text-[11px] text-subtle">{k.sku}</span>
                </span>
                <span className="text-[13px] num-c text-muted whitespace-nowrap">
                  {k.unitsSold} · {money(k.salesAmount)}
                </span>
                {mayKey && (
                  <button
                    type="button"
                    onClick={() => drop(k.productId)}
                    disabled={busy}
                    className="text-[12px] text-amber-70 underline shrink-0"
                    aria-label={`Remove ${k.name || k.sku}`}
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {npdProducts.length === 0 ? (
          /* Nothing is marked as a new product yet, and that is a decision
             somebody has to make rather than something this page can infer.
             Said plainly, with who can fix it, instead of an empty picker
             that looks broken. */
          <p className="text-[13px] text-muted border border-sand rounded-lg px-3 py-2.5">
            No product is marked as new yet, so there is nothing to pick. An
            admin or a manager marks one on Setting &rsaquo; Product. The
            takings and the number of sales above save without it.
          </p>
        ) : (
          <>
            {lines.map((l, i) => (
              <div key={i} className="border-t border-sand pt-2.5 mb-2.5">
                <select
                  value={l.productId}
                  disabled={!mayKey || busy}
                  onChange={(e) => setLines(lines.map((x, j) =>
                    j === i ? { ...x, productId: e.target.value } : x))}
                  aria-label="Product"
                  className="w-full rounded-lg border border-sand px-3 py-2.5 text-[15px]
                             bg-surface text-ink mb-2"
                >
                  <option value="">Choose a product…</option>
                  {available.concat(
                    npdProducts.filter((p) => p.id === l.productId)
                  ).map((p) => (
                    <option key={p.id} value={p.id}>{p.name} · {p.sku}</option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <label className="flex-1">
                    <span className="block text-[12px] text-muted mb-1">Units sold</span>
                    <input
                      type="number" inputMode="numeric" min="0" step="1"
                      value={l.units}
                      disabled={!mayKey || busy}
                      onChange={(e) => setLines(lines.map((x, j) =>
                        j === i ? { ...x, units: e.target.value } : x))}
                      placeholder="0"
                      className="w-full rounded-lg border border-sand px-3 py-2.5
                                 text-[16px] num-c bg-surface text-ink"
                    />
                  </label>
                  <label className="flex-1">
                    <span className="block text-[12px] text-muted mb-1">Sales amount</span>
                    <input
                      type="number" inputMode="decimal" min="0" step="0.01"
                      value={l.amount}
                      disabled={!mayKey || busy}
                      onChange={(e) => setLines(lines.map((x, j) =>
                        j === i ? { ...x, amount: e.target.value } : x))}
                      placeholder="0.00"
                      className="w-full rounded-lg border border-sand px-3 py-2.5
                                 text-[16px] num-c bg-surface text-ink"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => setLines(lines.filter((_, j) => j !== i))}
                    disabled={busy}
                    className="text-[12px] text-muted underline self-end pb-3"
                    aria-label="Remove this line"
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}

            {mayKey && available.length > 0 && (
              <button
                type="button"
                onClick={() => setLines([...lines, { productId: "", units: "", amount: "" }])}
                disabled={busy}
                className="btn-ghost w-full"
              >
                Add a new product
              </button>
            )}
            {mayKey && available.length === 0 && lines.length === 0 && (
              <p className="text-[13px] text-muted">
                Every new product already has a figure for this day.
              </p>
            )}
          </>
        )}

        {overDay && (
          <div className="note note-a mt-3">
            <span aria-hidden="true">!</span>
            <span>
              The new-product sales come to {money(npdTotal)}, which is more
              than the {money(totalNum)} taken. New-product sales are part of
              the day, not on top of it.
            </span>
          </div>
        )}
      </div>

      {/* ── what was keyed before, kept ─────────────────────────────────── */}
      {earlierUnits.length > 0 && (
        <div className="card card-pad mb-3">
          <h2 className="text-[15px] font-medium mb-1">
            Units keyed for this day on Sales by product
          </h2>
          <p className="text-[13px] text-muted mb-2">
            Recorded before this page existed. It is every unit the shop sold,
            which is a different figure from the new-product lines above, so it
            is kept as it is rather than folded in.
          </p>
          {earlierUnits.map((u, i) => (
            <div key={i} className="flex items-center gap-2.5 py-1.5 border-t border-sand">
              <span className="flex-1 min-w-0 truncate text-[13px]">{u.name}</span>
              <span className="text-[13px] num-c text-muted">{u.units}</span>
            </div>
          ))}
        </div>
      )}

      {mayKey && (
        <button
          onClick={save}
          disabled={busy || (total === "" && bills === "" && lines.length === 0)}
          className="btn-primary w-full"
        >
          {busy ? "Saving…" : "Save the day"}
        </button>
      )}

      {reportFailed ? (
        <div className="note note-a mt-6">
          The figures could not be read. Nothing you keyed has been lost.
        </div>
      ) : (
        <KeyInReport
          title="What the shop took"
          period={period}
          onPeriod={setPeriod}
          busy={reportReading}
          rows={reportRows}
          columns={[
            { key: "takings", label: "Takings", money: true, lead: true },
            { key: "bills", label: "Bills" },
          ]}
          onEdit={(day) => {
            const next = new URLSearchParams(window.location.search)
            next.set("date", day)
            router.push(`/records/day?${next.toString()}`)
          }}
        />
      )}
    </div>
  )
}
