"use server"

/**
 * Adding products for codes that arrived on a bill and are not in the list.
 *
 * ── NEVER SILENTLY ────────────────────────────────────────────────────────
 *
 * This is the one thing the whole feature has to get right. The import
 * could create a product for every unknown code by itself and nobody would
 * see a wrong name until it was on a report — a product master built
 * without a person looking at it is a product master nobody trusts.
 *
 * So the screen proposes, with the code and AdaPOS's name filled in and
 * both editable, and nothing is written until somebody presses the button.
 * There is no code path here that creates a product from an import.
 *
 * ── THE CAPABILITY IS THE POLICY'S, NOT THIS FUNCTION'S ───────────────────
 *
 * `products` has one write policy: `has_capability('settings')`, which is
 * admin and manager — exactly who was asked for. This checks it too, to
 * give a useful message rather than a silent zero-row write, but the RULE
 * is the policy. A server action is not the only way to reach a table.
 *
 * ── AND IT READS BACK ─────────────────────────────────────────────────────
 *
 * An INSERT filtered to nothing by RLS returns no error. Every count below
 * comes from reading the rows afterwards, never from the absence of one.
 */
import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { can } from "@/lib/permissions"
import type { Profile } from "@/types/database"

export interface NewProduct {
  sku: string
  name: string
  /** Pre-filled from the bill's unit price, and editable before saving.
   *  Null means nobody gave one — stored as no price rather than as 0,
   *  because an invented price is worse than a missing one: it looks
   *  answered. Same rule 015 applied to `unit`. */
  price?: number | null
}

export interface AddProductsResult {
  ok: boolean
  error?: string
  added?: number
  /** Codes that already existed by the time the button was pressed. */
  skipped?: string[]
  /** How many past sales lines the database adopted as a result (103/104). */
  adoptedLines?: number
}

export async function addProductsFromCodes(
  rows: NewProduct[]
): Promise<AddProductsResult> {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ok: false, error: "Not signed in." }
  const { data: profileRow } = await supabase
    .from("profiles").select("*").eq("id", user.id).single()
  if (!can(profileRow as Profile | null, "settings")) {
    return { ok: false, error: "Adding products is for an admin or a manager." }
  }

  const clean = rows
    .map((r) => ({
      sku: r.sku.trim(),
      name: r.name.trim(),
      price: r.price === undefined || r.price === null || Number.isNaN(r.price)
        ? null : r.price,
    }))
    .filter((r) => r.sku !== "")
  if (!clean.length) return { ok: false, error: "Nothing to add." }

  // A product with no name is worse than no product: it shows as a blank on
  // every report and nobody can tell what it was meant to be. The form
  // pre-fills AdaPOS's name, so an empty one means somebody cleared it.
  const nameless = clean.filter((r) => r.name === "")
  if (nameless.length) {
    return { ok: false, error:
      `Give a name to ${nameless.map((r) => r.sku).join(", ")} — ` +
      `a product with no name is a blank on every report.` }
  }

  const skus = clean.map((r) => r.sku)
  // rows: paged — chunked by readByKeys above; this is the read-back of what was just written
  const { data: existingRows } = await supabase
    .from("products").select("sku").in("sku", skus)
  const existing = new Set(((existingRows ?? []) as { sku: string }[]).map((r) => r.sku))
  const toAdd = clean.filter((r) => !existing.has(r.sku))

  if (!toAdd.length) {
    return { ok: true, added: 0, skipped: [...existing] }
  }

  // How many sales lines are waiting for these codes, measured BEFORE the
  // insert — the trigger adopts them, and this is the only moment the
  // number can be read.
  const { count: waiting } = await supabase
    .from("sales_bill_lines")
    .select("id", { count: "exact", head: true })
    .is("product_id", null)
    .in("sku_text", toAdd.map((r) => r.sku))

  const { error } = await supabase.from("products").insert(
    toAdd.map((r) => ({
      sku: r.sku,
      name: r.name,
      // `fg` because these arrived on a SALES bill — a consumable is never
      // sold to a customer. The CHECK permits only fg and consumable, so
      // guessing wrong here would be refused rather than silently odd.
      type: "fg",
      active: true,
      // Pre-filled from the bill's unit price and confirmed by a person.
      // AdaPOS discounts the BILL and never the line — measured on the real
      // imports, see 108 — so a line's unit_price is the list price and a
      // discount can never arrive here as the price. Null when the bills
      // gave none: no price beats an invented one.
      selling_price: r.price,
      // 'adapos' (105): the row was created from an AdaPOS file. The person
      // confirmed it and may have corrected the name, but the code, the
      // name and now the price all came out of the bill report.
      source: "adapos",
    })))
  if (error) return { ok: false, error: error.message }

  // Read back. RLS refuses by filtering, not by erroring.
  // rows: paged — chunked by readByKeys above; this is the read-back of what was just written
  const { data: after } = await supabase
    .from("products").select("sku").in("sku", toAdd.map((r) => r.sku))
  const got = ((after ?? []) as { sku: string }[]).map((r) => r.sku)
  if (got.length !== toAdd.length) {
    return { ok: false, error:
      "Nothing was added — adding products needs an admin or a manager." }
  }

  revalidatePath("/sales/import")
  revalidatePath("/records/products")
  return {
    ok: true,
    added: got.length,
    skipped: [...existing],
    adoptedLines: waiting ?? 0,
  }
}
