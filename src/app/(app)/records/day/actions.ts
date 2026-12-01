"use server"

/**
 * Saving one day at a shop with no till of ours.
 *
 * `save_keyed_sales_day` (106) is the only path. It refuses a shop that has
 * an AdaPOS file, refuses anyone without `sales.manual`, refuses a branch
 * that is not theirs, refuses a date outside the keying window, and refuses
 * new-product sales larger than the day they are part of — all in words a
 * person can act on, and all in the database rather than here, because a
 * server action is not the only way to reach a table.
 *
 * The money lands in `daily_sales_value.total_sales`: the SAME row the
 * Daily sales money card wrote. That is what makes "commission reads the
 * same figures" true by construction rather than by inspection.
 */

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"

export interface NpdLine {
  productId: string
  unitsSold: number
  salesAmount: number
}

export interface SaveDayInput {
  branchId: string
  date: string
  /** Null means "not keying the money on this save", which is not zero. */
  totalSales: number | null
  totalBills: number | null
  npd: NpdLine[]
}

export interface SaveDayResult {
  ok: boolean
  error?: string
  moneySaved?: boolean
  billsSaved?: boolean
  npdRows?: number
  npdAmount?: number
  npdUnits?: number
  /** What Bill by country adds up to — reported, never reconciled. */
  splitBills?: number
}

export async function saveKeyedDay(input: SaveDayInput): Promise<SaveDayResult> {
  const supabase = createClient()

  // A line with no product cannot be saved, and a duplicate product would
  // hit the one-per-product key as a database error rather than a sentence.
  const seen = new Set<string>()
  for (const l of input.npd) {
    if (!l.productId) return { ok: false, error: "Choose a product on every new-product line." }
    if (seen.has(l.productId)) {
      return { ok: false, error: "The same product is on two lines. Put its whole day on one." }
    }
    seen.add(l.productId)
  }

  const { data, error } = await supabase.rpc("save_keyed_sales_day", {
    p_branch: input.branchId,
    p_date: input.date,
    p_total_sales: input.totalSales,
    p_total_bills: input.totalBills,
    p_npd: input.npd.map((l) => ({
      product_id: l.productId,
      units_sold: l.unitsSold,
      sales_amount: l.salesAmount,
    })),
  })

  if (error) return { ok: false, error: error.message }

  // The function returns a single row; postgrest hands it back as an array.
  const r = (Array.isArray(data) ? data[0] : data) as {
    money_saved: boolean; bills_saved: boolean; npd_rows: number
    npd_amount: number; npd_units: number; split_bills: number
  } | undefined

  revalidatePath("/records/day")
  revalidatePath("/records/sales")
  revalidatePath("/commission")

  return {
    ok: true,
    moneySaved: r?.money_saved ?? false,
    billsSaved: r?.bills_saved ?? false,
    npdRows: r?.npd_rows ?? 0,
    npdAmount: Number(r?.npd_amount ?? 0),
    npdUnits: Number(r?.npd_units ?? 0),
    splitBills: Number(r?.split_bills ?? 0),
  }
}

/** Remove one new-product line for a day. */
export async function removeNpdLine(branchId: string, date: string, productId: string) {
  const supabase = createClient()
  const { data, error } = await supabase.from("npd_daily_sales")
    .delete().eq("branch_id", branchId).eq("entry_date", date)
    .eq("product_id", productId).select("id")
  if (error) return { ok: false, error: error.message }
  // Read back: a DELETE filtered to zero rows by RLS returns no error.
  if (!data || data.length === 0) {
    return { ok: false, error: "That line was not removed — you may not key sales at this shop." }
  }
  revalidatePath("/records/day")
  return { ok: true }
}
