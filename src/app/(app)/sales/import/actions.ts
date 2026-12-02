"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { readByKeys } from "@/lib/supabase/read-all"
import { can } from "@/lib/permissions"
import { parseSalesFile, toDate, toNumber, ParseError, type SheetColumn } from "@/lib/sales-import/parse"
import { detectMapping, missingRequired, type ColumnMap } from "@/lib/sales-import/fields"
import { isAdapos, parseAdapos, readGrid, AdaposError, type AdaposFile } from "@/lib/sales-import/adapos"
import { fixFilename } from "@/lib/sales-import/filename"
import type { Profile } from "@/types/database"

export interface PreflightCheck {
  ok: boolean
  text: string
}

export interface Analysis {
  ok: boolean
  error?: string
  fileName?: string
  sheetName?: string
  rowCount?: number
  columns?: SheetColumn[]
  /** The saved mapping if there is one, otherwise a guess. */
  mapping?: ColumnMap
  /** True when the mapping came from the database rather than a guess. */
  mappingSaved?: boolean
  formatLabel?: string
  /** Set when a saved mapping was built against a different header row. */
  headerChanged?: boolean
  /** True when the file was recognised as an AdaPOS export, which skips mapping. */
  adapos?: boolean
  /** The branch code printed in the file, and the branch it was matched to. */
  fileBranchCode?: string
  fileBranchName?: string
  /** Set when the selected branch has no POS code recorded yet. */
  needsBranchCodeConfirm?: boolean
  preview?: { date: string; sku: string; name: string; qty: number; amount: number }[]
  checks?: PreflightCheck[]
  summary?: { bills: number; units: number; sales: number; vipBills: number }
  missing?: string[]
}

async function actor() {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { supabase, user: null, profile: null }
  const { data } = await supabase.from("profiles").select("*").eq("id", user.id).single()
  return { supabase, user, profile: data as Profile | null }
}

/**
 * Read a file and say what would happen, without writing anything.
 *
 * Everything the import will do is decided here and shown first: the date
 * range, how many bills already exist, which product codes are unknown. A
 * screen that imports first and reports afterwards gives someone a month of
 * wrong figures and no way to tell which upload caused it.
 */
export async function analyseFile(form: FormData): Promise<Analysis> {
  const { supabase, profile } = await actor()
  if (!profile) return { ok: false, error: "Not signed in." }
  if (!can(profile, "sales.import")) {
    return { ok: false, error: "You do not have permission to import sales." }
  }

  const branchId = String(form.get("branchId") ?? "")
  const file = form.get("file")
  if (!branchId) return { ok: false, error: "Choose a branch first." }
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose a file." }
  if (file.size > 12 * 1024 * 1024) {
    return { ok: false, error: "That file is over 12 MB. Export a single month at a time." }
  }

  const fileName = fixFilename(file.name)
  const buffer = await file.arrayBuffer()

  // AdaPOS first. Its export is nested, so the column mapper cannot read it at
  // all — recognising it and skipping the mapping step entirely is the point.
  if (isAdapos(readGrid(buffer))) {
    return analyseAdapos(supabase, branchId, buffer, fileName)
  }

  let sheet
  try {
    sheet = parseSalesFile(buffer, fileName)
  } catch (e) {
    return { ok: false, error: e instanceof ParseError ? e.message : "Could not read that file." }
  }
  if (sheet.rowCount === 0) {
    return { ok: false, error: `${fileName} has a header but no rows under it.` }
  }

  const { data: saved } = await supabase
    .from("sales_import_mappings")
    .select("column_map, format_label, header_signature")
    .eq("branch_id", branchId)
    .maybeSingle()

  const savedRow = saved as
    | { column_map: ColumnMap; format_label: string; header_signature: string | null }
    | null

  const mapping: ColumnMap = savedRow?.column_map ?? detectMapping(sheet.columns)
  const missing = missingRequired(mapping)

  const base: Analysis = {
    ok: true,
    fileName,
    sheetName: sheet.sheetName,
    rowCount: sheet.rowCount,
    columns: sheet.columns,
    mapping,
    mappingSaved: !!savedRow,
    formatLabel: savedRow?.format_label,
    headerChanged:
      !!savedRow?.header_signature && savedRow.header_signature !== sheet.headerSignature,
    missing: missing.map((f) => f.label),
  }
  if (missing.length > 0) return base

  // ── everything below needs a complete mapping ────────────────────────────
  const rows = sheet.rows
  const dates: string[] = []
  const bills = new Map<string, { date: string; amount: number; disc: number }>()
  const skus = new Set<string>()
  let units = 0

  for (const r of rows) {
    const date = toDate(r[mapping.date!])
    const billNo = r[mapping.bill!]?.trim()
    const sku = r[mapping.sku!]?.trim()
    if (!date || !billNo || !sku) continue
    dates.push(date)
    skus.add(sku)
    const qty = Math.round(toNumber(r[mapping.qty!]))
    const amt = toNumber(r[mapping.amt!])
    units += qty
    const disc = mapping.disc ? toNumber(r[mapping.disc]) : 0
    const b = bills.get(billNo) ?? { date, amount: 0, disc }
    b.amount += amt
    b.disc = Math.max(b.disc, disc)
    bills.set(billNo, b)
  }

  if (bills.size === 0) {
    return {
      ...base,
      ok: false,
      error:
        "No usable rows: every row was missing a date, a bill number or a product code. " +
        "Check the column mapping.",
    }
  }

  dates.sort()
  const periodStart = dates[0]
  const periodEnd = dates[dates.length - 1]

  // rows: paged — readByKeys chunks the code list. `.slice(0, 2000)` used
  // to sit here and dropped every code past 2,000, while PostgREST capped
  // the ANSWER at 1,000 — so a product that exists came back missing and
  // was reported as an unknown code.
  const known = await readByKeys<{ id: string; sku: string; name: string }>(
    [...skus], (chunk) => supabase.from("products").select("id, sku, name").in("sku", chunk))
  const bySku = new Map(known.map((p) => [p.sku, p]))
  const unmatched = [...skus].filter((s) => !bySku.has(s))

  // rows: paged — chunked, so every bill number is asked about. The
  // `.slice(0, 2000)` that was here dropped the rest, and the answer was
  // capped at 1,000 anyway: a bill already imported would look new.
  const existing = await readByKeys<{ bill_number: string }>(
    [...bills.keys()], (chunk) => supabase
      .from("sales_bills").select("bill_number").eq("branch_id", branchId)
      .in("bill_number", chunk))
  const already = new Set(existing.map((b) => b.bill_number))

  const { data: branch } = await supabase
    .from("branches").select("name").eq("id", branchId).maybeSingle()
  const branchName = (branch as { name: string } | null)?.name ?? "this branch"

  const vipBills = [...bills.values()].filter((b) => b.disc >= 20).length
  const sales = [...bills.values()].reduce((a, b) => a + b.amount, 0)

  const checks: PreflightCheck[] = [
    {
      ok: true,
      text: `${bills.size} bills for ${branchName}, ${periodStart} to ${periodEnd}`,
    },
    already.size === 0
      ? { ok: true, text: "No bills in this file have been imported before" }
      : {
          ok: false,
          text: `${already.size} bill${already.size > 1 ? "s" : ""} already imported — these will be updated, not duplicated`,
        },
    unmatched.length === 0
      ? { ok: true, text: "Every product code matches your product list" }
      : {
          ok: false,
          text: `${unmatched.length} product code${unmatched.length > 1 ? "s are" : " is"} not in your product list — the sales are kept, the lines just will not link to a product (${unmatched.slice(0, 3).join(", ")}${unmatched.length > 3 ? "…" : ""})`,
        },
  ]
  if (!mapping.disc) {
    checks.push({
      ok: false,
      text: "No discount column, so no bill can be marked VIP — commission will treat every bill as counting",
    })
  }

  const preview = rows.slice(0, 5).flatMap((r) => {
    const date = toDate(r[mapping.date!])
    const sku = r[mapping.sku!]?.trim()
    if (!date || !sku) return []
    return [{
      date,
      sku,
      name: bySku.get(sku)?.name ?? "— not in the product list —",
      qty: Math.round(toNumber(r[mapping.qty!])),
      amount: toNumber(r[mapping.amt!]),
    }]
  })

  return {
    ...base,
    checks,
    preview,
    summary: { bills: bills.size, units, sales, vipBills },
  }
}

export interface ImportResult {
  ok: boolean
  error?: string
  billsInserted?: number
  billsUpdated?: number
  linesWritten?: number
  unmatched?: string[]
  mappingSaved?: boolean
  /** Units taken out of stock. Zero for a branch with no warehouse. */
  unitsOut?: number
  /** False when the branch holds no stock of ours — a consignment partner does. */
  movedStock?: boolean
}

/** Write the bills. Re-running the same file updates rather than duplicates. */
export async function runImport(form: FormData): Promise<ImportResult> {
  const { supabase, user, profile } = await actor()
  if (!user || !profile) return { ok: false, error: "Not signed in." }
  if (!can(profile, "sales.import")) {
    return { ok: false, error: "You do not have permission to import sales." }
  }

  const branchId = String(form.get("branchId") ?? "")
  const file = form.get("file")
  const mapping = JSON.parse(String(form.get("mapping") ?? "{}")) as ColumnMap
  const confirmBranch = String(form.get("confirmBranchCode") ?? "") === "1"
  const saveMapping = String(form.get("saveMapping") ?? "") === "1"
  const formatLabel = String(form.get("formatLabel") ?? "Custom format")

  if (!branchId) return { ok: false, error: "Choose a branch first." }
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose a file." }

  const fileName = fixFilename(file.name)
  const buffer = await file.arrayBuffer()
  if (isAdapos(readGrid(buffer))) {
    return importAdapos(supabase, user.id, branchId, buffer, fileName, confirmBranch)
  }

  const missing = missingRequired(mapping)
  if (missing.length) {
    return { ok: false, error: `Still to map: ${missing.map((f) => f.label).join(", ")}.` }
  }

  let sheet
  try {
    sheet = parseSalesFile(buffer, fileName)
  } catch (e) {
    return { ok: false, error: e instanceof ParseError ? e.message : "Could not read that file." }
  }

  // Collapse to bills and lines. Two rows for the same product on one bill are
  // summed rather than fighting over the unique key.
  type Line = { sku: string; qty: number; amount: number }
  const bills = new Map<string, { date: string; amount: number; disc: number | null; pay: string | null; lines: Line[] }>()
  const dates: string[] = []

  for (const r of sheet.rows) {
    const date = toDate(r[mapping.date!])
    const billNo = r[mapping.bill!]?.trim()
    const sku = r[mapping.sku!]?.trim()
    if (!date || !billNo || !sku) continue
    dates.push(date)
    const qty = Math.round(toNumber(r[mapping.qty!]))
    const amount = toNumber(r[mapping.amt!])
    const disc = mapping.disc ? toNumber(r[mapping.disc]) : null
    const pay = mapping.pay ? r[mapping.pay]?.trim() || null : null

    const bill = bills.get(billNo) ?? { date, amount: 0, disc, pay, lines: [] }
    bill.amount += amount
    if (disc !== null) bill.disc = Math.max(bill.disc ?? 0, disc)
    if (pay && !bill.pay) bill.pay = pay
    // One row in, one row out — see the AdaPOS path for why nothing is merged.
    bill.lines.push({ sku, qty, amount })
    bills.set(billNo, bill)
  }

  if (bills.size === 0) {
    return { ok: false, error: "No usable rows in that file. Check the column mapping." }
  }
  dates.sort()

  const allSkus = [...new Set([...bills.values()].flatMap((b) => b.lines.map((l) => l.sku)))]
  // rows: paged — every code is asked about, in chunks.
  const known = await readByKeys<{ id: string; sku: string }>(
    allSkus, (chunk) => supabase.from("products").select("id, sku").in("sku", chunk))
  const bySku = new Map(known.map((p) => [p.sku, p.id]))
  const unmatched = allSkus.filter((s) => !bySku.has(s))

  // rows: paged — the same slice-and-cap trap, on bill numbers.
  const before = await readByKeys<{ bill_number: string }>(
    [...bills.keys()], (chunk) => supabase
      .from("sales_bills").select("bill_number").eq("branch_id", branchId)
      .in("bill_number", chunk))
  const already = new Set(((before ?? []) as { bill_number: string }[]).map((b) => b.bill_number))

  const { data: run, error: runErr } = await supabase
    .from("sales_imports")
    .insert({
      branch_id: branchId,
      file_name: fileName,
      period_start: dates[0],
      period_end: dates[dates.length - 1],
      rows_read: sheet.rowCount,
      unmatched_skus: unmatched.slice(0, 200),
      imported_by: user.id,
    })
    .select("id")
    .single()
  if (runErr || !run) return { ok: false, error: runErr?.message ?? "Could not start the import." }

  const billRows = [...bills.entries()].map(([bill_number, b]) => ({
    branch_id: branchId,
    bill_number,
    bill_date: b.date,
    net_amount: b.amount,
    discount_pct: b.disc,
    payment_method: b.pay,
    import_id: run.id,
    updated_at: new Date().toISOString(),
  }))

  const { data: saved, error: billErr } = await supabase
    .from("sales_bills")
    .upsert(billRows, { onConflict: "branch_id,bill_number" })
    .select("id, bill_number")
  if (billErr) {
    await supabase.from("sales_imports").delete().eq("id", run.id)
    return { ok: false, error: `Could not save the bills: ${billErr.message}` }
  }

  const idFor = new Map(((saved ?? []) as { id: string; bill_number: string }[]).map((b) => [b.bill_number, b.id]))

  // Replace each bill's lines rather than merging: a corrected re-export may
  // have fewer lines, and merging would leave the removed ones behind.
  const billIds = [...idFor.values()]
  await supabase.from("sales_bill_lines").delete().in("bill_id", billIds)

  const lineRows = [...bills.entries()].flatMap(([bill_number, b]) => {
    const billId = idFor.get(bill_number)
    if (!billId) return []
    return b.lines.map((l, n) => ({
      bill_id: billId,
      product_id: bySku.get(l.sku) ?? null,
      sku_text: l.sku,
      // 103, and NULL on purpose. A mapped partner file has no product-name
      // column in `FIELDS` — only AdaPOS carries one. The unmatched list
      // then shows the code with no name and says so, which is true;
      // inventing a name from the code would be worse than having none.
      sku_name: null,
      quantity: l.qty,
      net_amount: l.amount,
      line_no: n + 1,
    }))
  })

  const { error: lineErr } = await supabase.from("sales_bill_lines").insert(lineRows)
  if (lineErr) return { ok: false, error: `Could not save the bill lines: ${lineErr.message}` }

  const inserted = billRows.length - already.size
  await supabase
    .from("sales_imports")
    .update({
      bills_inserted: inserted,
      bills_updated: already.size,
      lines_written: lineRows.length,
    })
    .eq("id", run.id)

  if (saveMapping) {
    await supabase.from("sales_import_mappings").upsert(
      {
        branch_id: branchId,
        column_map: mapping,
        format_label: formatLabel,
        header_signature: sheet.headerSignature,
        created_by: user.id,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "branch_id" }
    )
  }

  revalidatePath("/sales/import")
  return {
    ok: true,
    billsInserted: inserted,
    billsUpdated: already.size,
    linesWritten: lineRows.length,
    unmatched,
    mappingSaved: saveMapping,
  }
}

// ── AdaPOS ──────────────────────────────────────────────────────────────────

type Supa = Awaited<ReturnType<typeof actor>>["supabase"]

/**
 * Preflight for an AdaPOS export.
 *
 * No mapping step: the layout is known, so the only question left is whether
 * this file belongs to the branch that was chosen. Column 0 answers that, and
 * until now nothing asked — a Talat Noi file imported against Song Wat with
 * nothing to stop it.
 */
async function analyseAdapos(
  supabase: Supa, branchId: string, buffer: ArrayBuffer, fileName: string
): Promise<Analysis> {
  let file: AdaposFile
  try {
    file = parseAdapos(buffer)
  } catch (e) {
    return { ok: false, error: e instanceof AdaposError ? e.message : "Could not read that export." }
  }

  const { data: branchRow } = await supabase
    .from("branches").select("name, pos_branch_code").eq("id", branchId).maybeSingle()
  const branch = branchRow as { name: string; pos_branch_code: string | null } | null
  const branchName = branch?.name ?? "this branch"

  const base: Analysis = {
    ok: true,
    adapos: true,
    fileName,
    rowCount: file.bills.length,
    fileBranchCode: file.branchCode,
    fileBranchName: file.branchName,
  }

  if (file.branchCodes.length > 1) {
    return {
      ...base, ok: false,
      error: `This export covers more than one branch (${file.branchCodes.join(", ")}). Export one branch at a time.`,
    }
  }

  // THE BRANCH CHECK. A mismatch is refused outright rather than warned about:
  // importing another shop's month is not something to let through on a nod.
  if (branch?.pos_branch_code && branch.pos_branch_code !== file.branchCode) {
    return {
      ...base, ok: false,
      error:
        `This file is from branch ${file.branchCode} (${file.branchName}), but you chose ` +
        `${branchName}, which is branch ${branch.pos_branch_code}. Pick the matching branch.`,
    }
  }

  const needsConfirm = !branch?.pos_branch_code

  const dates = file.bills.map((b) => b.date).sort()
  const skus = [...new Set(file.bills.flatMap((b) => b.lines.map((l) => l.code)))]
  // rows: paged — every code is asked about, in chunks.
  const known = await readByKeys<{ id: string; sku: string; name: string }>(
    skus, (chunk) => supabase.from("products").select("id, sku, name").in("sku", chunk))
  const bySku = new Map(known.map((p) => [p.sku, p]))
  const unmatched = skus.filter((s) => !bySku.has(s))

  const numbers = file.bills.map((b) => b.billNumber)
  const already = new Set<string>()
  // rows: paged — chunked in 500s below, so every bill number is asked
  // about and no answer is cut short at the 1,000-row cap.
  for (let i = 0; i < numbers.length; i += 500) {
    const { data } = await supabase
      .from("sales_bills").select("bill_number")
      .eq("branch_id", branchId).in("bill_number", numbers.slice(i, i + 500))
    for (const b of (data ?? []) as { bill_number: string }[]) already.add(b.bill_number)
  }

  const units = file.bills.reduce((a, b) => a + b.lines.reduce((x, l) => x + l.quantity, 0), 0)
  const sales = file.bills.reduce((a, b) => a + b.netAmount, 0)
  const vipBills = file.bills.filter((b) => b.discountPct >= 20).length
  const returns = file.bills.filter((b) => b.netAmount < 0).length
  const multiPay = file.bills.filter((b) => b.payments.length > 1).length

  const checks: PreflightCheck[] = [
    needsConfirm
      ? { ok: false, text: `This file says branch ${file.branchCode} — ${file.branchName}. Confirm that is ${branchName} and it will be remembered.` }
      : { ok: true, text: `Branch ${file.branchCode} matches ${branchName}` },
    { ok: true, text: `${file.bills.length} bills, ${file.productLineCount} product lines, ${dates[0]} to ${dates[dates.length - 1]}` },
    already.size === 0
      ? { ok: true, text: "No bills in this file have been imported before" }
      : { ok: false, text: `${already.size} bill${already.size > 1 ? "s" : ""} already imported — these will be updated, not duplicated` },
    unmatched.length === 0
      ? { ok: true, text: "Every product code matches your product list" }
      : { ok: false, text: `${unmatched.length} product code${unmatched.length > 1 ? "s are" : " is"} not in your product list — the sales are kept, the lines just will not link to a product (${unmatched.slice(0, 3).join(", ")}${unmatched.length > 3 ? "…" : ""})` },
  ]
  if (returns > 0) {
    checks.push({ ok: true, text: `${returns} return${returns > 1 ? "s" : ""} (negative bills) — imported as they stand` })
  }
  if (multiPay > 0) {
    checks.push({ ok: true, text: `${multiPay} bill${multiPay > 1 ? "s" : ""} settled by more than one payment` })
  }
  checks.push({
    ok: true,
    text: vipBills === 0
      ? "No bill is discounted 20% or more, so none counts as VIP"
      : `${vipBills} bill${vipBills > 1 ? "s" : ""} discounted 20% or more, which excludes them from the commission pool`,
  })

  return {
    ...base,
    needsBranchCodeConfirm: needsConfirm,
    checks,
    summary: { bills: file.bills.length, units, sales, vipBills },
    preview: file.bills.slice(0, 5).flatMap((b) =>
      b.lines.slice(0, 1).map((l) => ({
        date: b.date,
        sku: l.code,
        name: bySku.get(l.code)?.name ?? l.name ?? "— not in the product list —",
        qty: l.quantity,
        amount: l.amount,
      }))
    ),
  }
}

/** Write an AdaPOS export: bills, their lines, and every payment row. */
async function importAdapos(
  supabase: Supa, userId: string, branchId: string, buffer: ArrayBuffer,
  fileName: string, confirmBranchCode: boolean
): Promise<ImportResult> {
  let file: AdaposFile
  try {
    file = parseAdapos(buffer)
  } catch (e) {
    return { ok: false, error: e instanceof AdaposError ? e.message : "Could not read that export." }
  }

  const { data: branchRow } = await supabase
    .from("branches").select("name, pos_branch_code").eq("id", branchId).maybeSingle()
  const branch = branchRow as { name: string; pos_branch_code: string | null } | null

  if (branch?.pos_branch_code && branch.pos_branch_code !== file.branchCode) {
    return {
      ok: false,
      error: `This file is from branch ${file.branchCode}, not ${branch.pos_branch_code}. Pick the matching branch.`,
    }
  }
  if (!branch?.pos_branch_code) {
    if (!confirmBranchCode) {
      return { ok: false, error: `Confirm that branch ${file.branchCode} is ${branch?.name} before importing.` }
    }
    await supabase.from("branches").update({ pos_branch_code: file.branchCode, pos_export: true }).eq("id", branchId)
  }

  const dates = file.bills.map((b) => b.date).sort()
  const skus = [...new Set(file.bills.flatMap((b) => b.lines.map((l) => l.code)))]
  // rows: paged — every code is asked about, in chunks.
  const known = await readByKeys<{ id: string; sku: string }>(
    skus, (chunk) => supabase.from("products").select("id, sku").in("sku", chunk))
  const bySku = new Map(known.map((p) => [p.sku, p.id]))
  const unmatched = skus.filter((s) => !bySku.has(s))

  const { data: run, error: runErr } = await supabase
    .from("sales_imports")
    .insert({
      branch_id: branchId, file_name: fileName,
      period_start: dates[0], period_end: dates[dates.length - 1],
      rows_read: file.bills.length + file.productLineCount + file.paymentRowCount,
      unmatched_skus: unmatched.slice(0, 200), imported_by: userId,
    })
    .select("id").single()
  if (runErr || !run) return { ok: false, error: runErr?.message ?? "Could not start the import." }

  // ONE call, ONE transaction. Chunked through PostgREST this was 22 round
  // trips and 7.4 seconds for the Song Wat export — and twenty-two places to
  // fail halfway, leaving a month of bills with no lines under them.
  const { data: res, error: impErr } = await supabase.rpc("import_sales_bills", {
    p_branch: branchId,
    p_import: run.id,
    p_bills: file.bills.map((b) => ({
      bill_number: b.billNumber,
      bill_date: b.date,
      net_amount: b.netAmount,
      gross_amount: b.grossAmount,
      discount_amount: b.discountAmount,
      discount_pct: b.discountPct,
      payment_method: b.payments.map((p) => p.method).join(" + ") || null,
      // Array order is the line's position on the bill, so a product rung up
      // twice keeps both rows.
      lines: b.lines.map((l) => ({
        sku_text: l.code,
        // THEIR name, kept beside their code (103). Without it the Import
        // screen can say "FG1-ABPF100-B-CM is unknown" and nothing about
        // what that is — and nobody can add a product from a code alone.
        sku_name: l.name ?? null,
        quantity: l.quantity, net_amount: l.amount,
        // Column 23, the price before any discount. The parser has always read
        // it; until 050 nothing stored it, which left consignment branches
        // with no way to value their units.
        unit_price: l.pricePerUnit,
      })),
      payments: b.payments.map((p) => ({
        method: p.method, bank: p.bank, reference: p.reference, amount: p.amount,
      })),
    })),
  })

  if (impErr) {
    // Nothing was written — the function is one transaction — so the run row
    // would otherwise claim an import that did not happen.
    await supabase.from("sales_imports").delete().eq("id", run.id)
    return { ok: false, error: impErr.message }
  }

  const out = (Array.isArray(res) ? res[0] : res) as
    | {
        bills_inserted: number; bills_updated: number; lines_written: number
        units_out: number; moved_stock: boolean
      }
    | undefined

  await supabase.from("sales_imports").update({
    bills_inserted: out?.bills_inserted ?? 0,
    bills_updated: out?.bills_updated ?? 0,
    lines_written: out?.lines_written ?? 0,
  }).eq("id", run.id)

  revalidatePath("/sales/import")
  return {
    ok: true,
    billsInserted: out?.bills_inserted ?? 0,
    billsUpdated: out?.bills_updated ?? 0,
    linesWritten: out?.lines_written ?? 0,
    unitsOut: Number(out?.units_out ?? 0),
    movedStock: out?.moved_stock ?? false,
    unmatched, mappingSaved: false,
  }
}
