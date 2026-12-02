"use server"

/**
 * Loading the product list out of the AdaPOS stock-on-hand report.
 *
 * ── TWO RULES, AND THEY SHAPE THE WHOLE FILE ──────────────────────────────
 *
 * **1. Code, name and selling price. Never the quantities.** The file holds
 * `จำนวนคงเหลือ` for every product and our stock does not come from it —
 * it comes from our own counts and movements, and Warehouse is closed. The
 * quantity is not read by the parser, is not in `StockListItem`, and is not
 * in anything this file returns. It cannot be written by accident because it
 * never enters the program.
 *
 * **2. Nothing a person set by hand is overwritten unless they choose it.**
 * Where the file disagrees with us about a name or a price, the preview
 * shows BOTH and the save applies only what was ticked. The default is to
 * keep ours. That matters more here than anywhere else in the product work:
 * the file is AdaPOS's opinion of a name, and 41 of our 735 prices were put
 * in deliberately.
 *
 * ── PREVIEW AND APPLY ARE TWO CALLS ───────────────────────────────────────
 *
 * `previewStockList` writes nothing at all. `applyStockList` takes the rows
 * the person ticked and writes exactly those. The decision is not re-derived
 * from the file on save: if it were, re-reading it would silently pick up a
 * row the preview never showed, and the preview would stop being a promise.
 */

import { createClient } from "@/lib/supabase/server"
import { can } from "@/lib/permissions"
import type { Profile } from "@/types/database"
import { sheetRows, parseStockOnHand } from "@/lib/adapos-reports"
import { compareToProductList, type OurProduct, type NewRow, type DiffRow }
  from "@/lib/stock-list-compare"

export type { NewRow, DiffRow }

export interface StockListPreview {
  ok: boolean
  error?: string
  branchCode?: string | null
  /** Everything in the file, counted, so the groups below can be checked. */
  inFile?: number
  new?: NewRow[]
  differs?: DiffRow[]
  /** We have it and the file agrees. Counted only — nothing to decide. */
  same?: number
  /** Rows the file could not describe, with the reason. */
  skipped?: { sku: string; why: string }[]
  /** A SKU the file gives two names or two prices for. */
  conflicts?: { sku: string; field: "name" | "price"; values: string[] }[]
  /** EVERY code in the file, changed or not. 107: a product the file
   *  confirms unchanged is still a product AdaPOS has, and that is the
   *  question `products_not_in_adapos` answers. */
  seen?: string[]
}

export async function previewStockList(form: FormData): Promise<StockListPreview> {
  const sb = createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) return { ok: false, error: "Not signed in." }
  const { data: profileRow } = await sb
    .from("profiles").select("*").eq("id", user.id).single()
  if (!can(profileRow as Profile | null, "settings")) {
    return { ok: false, error: "Only an admin or a manager can load the product list." }
  }

  const file = form.get("file")
  if (!(file instanceof File)) return { ok: false, error: "No file." }

  let parsed
  try {
    parsed = parseStockOnHand(sheetRows(await file.arrayBuffer()))
  } catch {
    return { ok: false, error: "That file could not be read as a spreadsheet." }
  }
  if (!parsed.ok) return { ok: false, error: parsed.error }

  const items = parsed.items ?? []

  // Read back ONLY the SKUs in the file. The product list is 735 rows and
  // growing; selecting all of it to compare a 48-row file would work today
  // and be the thing somebody has to fix later.
  //
  // Chunked, because a PostgREST `in` list goes in the URL and a 700-row
  // file would produce a URI nothing will serve.
  const ours = new Map<string, OurProduct>()
  const skus = items.map((i) => i.sku)
  const CHUNK = 200
  for (let i = 0; i < skus.length; i += CHUNK) {
    // rows: paged — chunked in 200s by the loop above, so every code in the file is asked about
    const { data, error } = await sb
      .from("products")
      .select("sku, name, selling_price, source")
      .in("sku", skus.slice(i, i + CHUNK))
    if (error) return { ok: false, error: `Could not read the product list: ${error.message}` }
    for (const r of data ?? []) {
      ours.set(r.sku, {
        name: r.name,
        price: r.selling_price === null ? null : Number(r.selling_price),
        source: r.source,
      })
    }
  }

  // The decision itself lives in a pure function so a probe can call it.
  const { fresh, differs, same } = compareToProductList(items, ours)

  return {
    ok: true,
    branchCode: parsed.branchCode,
    inFile: items.length,
    new: fresh,
    differs,
    same,
    skipped: parsed.skipped ?? [],
    conflicts: parsed.conflicts ?? [],
    seen: items.map((i) => i.sku),
  }
}

/** What the person actually ticked. Only these are written. */
export interface StockListChoice {
  add: { sku: string; name: string; price: number | null }[]
  /** Per product, which of the two fields to take from the file. */
  update: { sku: string; name?: string; price?: number }[]
  /** Every code the file carried. Recorded as "AdaPOS has this", whether or
   *  not anything about it changed. 107. */
  seen?: string[]
  /** The AdaPOS branch code the report came from. */
  seenIn?: string | null
}

export interface StockListResult {
  ok: boolean
  error?: string
  added?: number
  namesChanged?: number
  pricesChanged?: number
  /** SKUs that were in the choice and already existed — never overwritten. */
  alreadyThere?: string[]
  /** How many products this file confirmed AdaPOS carries. */
  confirmed?: number
}

export async function applyStockList(choice: StockListChoice): Promise<StockListResult> {
  // Checked here for a message somebody can act on. The POLICY is the real
  // control — `products` has one write policy, has_capability('settings') —
  // and a server action is not the only way to reach a table.
  const sb = createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) return { ok: false, error: "Not signed in." }
  const { data: profileRow } = await sb
    .from("profiles").select("*").eq("id", user.id).single()
  if (!can(profileRow as Profile | null, "settings")) {
    return { ok: false, error: "Only an admin or a manager can load the product list." }
  }
  const add = choice.add ?? []
  const update = choice.update ?? []

  const seen = choice.seen ?? []
  // A file where EVERYTHING already agrees changes nothing and is still
  // worth saving: it is the file saying "AdaPOS has all of these", which is
  // what takes them off the list of products AdaPOS does not carry. The old
  // refusal would have thrown that away as "nothing ticked".
  if (add.length === 0 && update.length === 0 && seen.length === 0) {
    return { ok: false, error: "Nothing was ticked, so nothing was saved." }
  }

  // A row with no name cannot be created. The parser already drops these,
  // so reaching here means the payload was edited on the way — refuse the
  // whole batch rather than writing a product called nothing.
  const nameless = add.find((r) => !r.name?.trim())
  if (nameless) {
    return { ok: false, error: `${nameless.sku} has no name. Nothing was saved.` }
  }

  // ── additions ───────────────────────────────────────────────────────────
  //
  // Which of these already exist is asked FIRST and re-checked, because the
  // preview was taken at some point in the past and somebody else may have
  // added one since. An insert that collided would fail the whole batch and
  // lose the other 600.
  const alreadyThere: string[] = []
  let added = 0
  if (add.length) {
    const have = new Set<string>()
    const CHUNK = 200
    for (let i = 0; i < add.length; i += CHUNK) {
      // rows: paged — chunked in 200s by the loop above, so every code in the file is asked about
      const { data, error } = await sb.from("products").select("sku")
        .in("sku", add.slice(i, i + CHUNK).map((r) => r.sku))
      if (error) return { ok: false, error: `Could not re-check the product list: ${error.message}` }
      for (const r of data ?? []) have.add(r.sku)
    }

    const toInsert = add.filter((r) => {
      if (have.has(r.sku)) { alreadyThere.push(r.sku); return false }
      return true
    }).map((r) => ({
      sku: r.sku,
      name: r.name.trim(),
      selling_price: r.price,
      type: "fg",
      active: true,
      // 105. The row was created from an AdaPOS file — not typed by a
      // person, and not by the AccCloud sync, which is closed.
      source: "adapos",
    }))

    for (let i = 0; i < toInsert.length; i += CHUNK) {
      const { data, error } = await sb.from("products")
        .insert(toInsert.slice(i, i + CHUNK)).select("id")
      if (error) return { ok: false, error: `Could not add the products: ${error.message}` }
      added += data?.length ?? 0
    }
  }

  // ── chosen changes ──────────────────────────────────────────────────────
  //
  // One statement per product, because each one changes a different set of
  // columns: name only, price only, or both. There is no batch form of that.
  //
  // `source` is deliberately NOT in any payload. It records who CREATED the
  // row; correcting a name is not a change of provenance. This is the exact
  // defect the AccCloud sync shipped — restamping hand-entered rows while
  // leaving the hand-entered figures it does not write standing.
  let namesChanged = 0
  let pricesChanged = 0
  for (const u of update) {
    const patch: { name?: string; selling_price?: number } = {}
    if (u.name !== undefined) patch.name = u.name.trim()
    if (u.price !== undefined) patch.selling_price = u.price
    if (Object.keys(patch).length === 0) continue

    // `.select()` so the row is READ BACK. An UPDATE filtered to zero rows
    // by RLS returns no error — PostgREST reports success for having changed
    // nothing — so a count of returned rows is the only evidence it landed.
    const { data, error } = await sb.from("products")
      .update(patch).eq("sku", u.sku).select("sku")
    if (error) return { ok: false, error: `Could not update ${u.sku}: ${error.message}` }
    if (!data || data.length === 0) {
      return { ok: false, error:
        `${u.sku} was not changed and the database reported no error — ` +
        `that is what a refused write looks like. Nothing further was saved.` }
    }
    if (patch.name !== undefined) namesChanged++
    if (patch.selling_price !== undefined) pricesChanged++
  }

  // ── what this file says AdaPOS carries ──────────────────────────────────
  //
  // Stamped for EVERY code in the file, not only the ones that changed. The
  // whole point of the column is to answer "has any AdaPOS file ever
  // carried this product", and a row the file confirms unchanged answers
  // yes just as loudly as a row it corrects.
  //
  // `source` is NOT in this payload. Being seen in a file is not how a row
  // was created.
  let confirmed = 0
  if (seen.length) {
    const stamp = new Date().toISOString()
    const CHUNK = 200
    for (let i = 0; i < seen.length; i += CHUNK) {
      const { data, error } = await sb.from("products")
        .update({ adapos_seen_at: stamp, adapos_seen_in: choice.seenIn ?? null })
        .in("sku", seen.slice(i, i + CHUNK))
        .select("sku")
      if (error) return { ok: false, error: `Could not record the file: ${error.message}` }
      confirmed += data?.length ?? 0
    }
  }

  return { ok: true, added, namesChanged, pricesChanged, alreadyThere, confirmed }
}
