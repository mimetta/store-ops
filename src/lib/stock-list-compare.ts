/**
 * Deciding what an AdaPOS stock-on-hand file would change in our product
 * list. PURE — no database, no auth, no file reading.
 *
 * Split out of the server action for one reason: **a server action cannot be
 * called from a probe.** Left inside it, the only way to test these rules
 * would be to restate them in the test, and a test that restates the rule it
 * is testing passes whichever of the two is wrong. The rules below are the
 * ones the user set, so they are the ones that have to be genuinely proved.
 */

import type { StockListItem } from "./adapos-reports"

export interface OurProduct {
  name: string
  price: number | null
  /** 'manual' | 'adapos' | 'acccloud' — how the row was CREATED. */
  source: string
}

export interface NewRow {
  sku: string
  name: string
  price: number | null
}

export interface DiffRow {
  sku: string
  ourName: string
  fileName: string
  nameDiffers: boolean
  ourPrice: number | null
  filePrice: number | null
  priceDiffers: boolean
  ourSource: string
}

export interface Comparison {
  fresh: NewRow[]
  differs: DiffRow[]
  same: number
}

export function compareToProductList(
  items: StockListItem[],
  ours: Map<string, OurProduct>,
): Comparison {
  const fresh: NewRow[] = []
  const differs: DiffRow[] = []
  let same = 0

  for (const it of items) {
    const mine = ours.get(it.sku)
    if (!mine) {
      fresh.push({ sku: it.sku, name: it.name, price: it.price })
      continue
    }

    // Exact text. Comparing case-insensitively or on trimmed whitespace
    // would hide "Ambient Parfum 100ml" versus "ambient parfum 100 ml",
    // which is exactly the difference somebody wants to see and decide.
    const nameDiffers = mine.name !== it.name

    // **A price the file does not give is not a disagreement.** Treating a
    // blank as "AdaPOS says no price" would offer to erase a price somebody
    // set by hand — the single worst thing this screen could do, and the
    // rule it was built around.
    const priceDiffers = it.price !== null && mine.price !== it.price

    if (!nameDiffers && !priceDiffers) { same++; continue }

    differs.push({
      sku: it.sku,
      ourName: mine.name,
      fileName: it.name,
      nameDiffers,
      ourPrice: mine.price,
      filePrice: it.price,
      priceDiffers,
      ourSource: mine.source,
    })
  }

  return { fresh, differs, same }
}
