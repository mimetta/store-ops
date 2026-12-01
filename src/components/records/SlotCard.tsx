"use client"

/**
 * One AdaPOS report, one card, one status.
 *
 * ── WHY ALL FOUR ARE ALWAYS SHOWN ─────────────────────────────────────────
 *
 * The first version hid the payment and product slots at a branch with no
 * POS, which is defensible until you see what it does: a manager opened
 * Import on a consignment shop and saw ONE upload box, with no sign that
 * three others exist. "There is nothing to upload here" and "this feature
 * does not exist" look identical when the card is simply absent.
 *
 * So the card is always there and the STATUS carries the news. Absence is
 * never the message.
 *
 * ── THE STATUSES, AND WHAT EACH ONE PROMISES ──────────────────────────────
 *
 *   missing       nothing uploaded for this branch and month yet
 *   uploaded      bills are in for this month
 *   matches       the file agrees with our figures, to the satang
 *   differs       it does not, and the card says by how much
 *   n/a           this branch has no POS, so the report cannot exist
 *   closed        built, working, and shut for this stage
 *
 * `matches` is only ever shown after a real comparison. A card that said
 * "matches" because nothing had been checked would be the most expensive
 * kind of wrong on this screen.
 */
import type { ReactNode } from "react"
import { ClosedTag, Icon, LOCK_ICON } from "@/components/layout/nav-items"

export type SlotStatus =
  | "missing" | "uploaded" | "matches" | "differs" | "n/a" | "closed" | "not-yours"

const CHIP: Record<SlotStatus, { label: string; cls: string }> = {
  missing:  { label: "Not uploaded", cls: "border-amber-30 text-amber-70 bg-amber-50" },
  uploaded: { label: "Uploaded",     cls: "border-green-30 text-green-70 bg-green-50" },
  matches:  { label: "Matches",      cls: "border-green-30 text-green-70 bg-green-50" },
  differs:  { label: "Differs",      cls: "border-amber-30 text-amber-70 bg-amber-50" },
  "n/a":    { label: "No POS here",  cls: "border-sand text-subtle bg-panel" },
  closed:   { label: "",             cls: "" },
  // NOT the same as `closed`, and the difference is the whole reason it
  // exists. `closed` draws a padlock and means "this is not built yet";
  // using it for a permission would tell a KA the feature does not exist.
  // This one means "it is built, it is somebody else's job".
  "not-yours": { label: "Admin or manager", cls: "border-sand text-subtle bg-panel" },
}

export default function SlotCard({
  n, title, requirement, blurb, status, detail, children,
}: {
  /** 1-4. The reports arrive as a set and people refer to them by order. */
  n: number
  title: string
  requirement: "Required" | "Optional" | null
  blurb: string
  status: SlotStatus
  /** A figure or a sentence under the chip — the difference, usually. */
  detail?: string
  children?: ReactNode
}) {
  const chip = CHIP[status]
  const shut = status === "closed"
  return (
    <div className={`card card-pad ${shut ? "opacity-60" : ""}`}>
      <div className="flex items-baseline gap-2 mb-1 flex-wrap">
        <span className="text-[11px] text-subtle tabular-nums">{n}</span>
        {shut && <span className="text-stone/60 self-center"><Icon d={LOCK_ICON} /></span>}
        <h2 className={`text-[15px] font-medium flex-1 min-w-0 ${shut ? "text-stone/70" : ""}`}>
          {title}
        </h2>
        {requirement && (
          <span className="text-[10px] uppercase tracking-wide text-subtle">{requirement}</span>
        )}
        {shut ? <ClosedTag /> : (
          <span className={`shrink-0 text-[10px] leading-none uppercase tracking-wide
                            rounded-full border px-1.5 py-[3px] ${chip.cls}`}>
            {chip.label}
          </span>
        )}
      </div>
      <p className={`text-[13px] mb-3 ${shut ? "text-stone/60" : "text-muted"}`}>{blurb}</p>
      {detail && <p className="text-[13px] text-ink mb-2 num-c">{detail}</p>}
      {children}
    </div>
  )
}
