import { NextResponse } from "next/server"
import * as XLSX from "xlsx"
import { createClient } from "@/lib/supabase/server"
import { readAll, readByKeys } from "@/lib/supabase/read-all"
import { can } from "@/lib/permissions"
import type { Profile } from "@/types/database"

/**
 * GET /feedback/export — every entry this person may see, as a workbook.
 *
 * ── A REAL .xlsx, NOT A CSV ───────────────────────────────────────────────
 *
 * Asked for as "Excel export", and a CSV is not that. Two reasons it would
 * have been the wrong answer here specifically:
 *
 *   · **Thai.** Excel opens a UTF-8 CSV as the system codepage unless there
 *     is a BOM, so every Thai statement, shop name and category label comes
 *     out as mojibake on the machines this is for. A workbook carries its
 *     own encoding and cannot get this wrong.
 *   · **Free text.** `statement` is a sentence somebody typed. It contains
 *     commas, quotes and newlines — the exact three things that broke the
 *     product import, and that `lib/csv.ts` now handles on the way IN. A
 *     workbook cell has no delimiter to escape.
 *
 * ── THE WHOLE HISTORY, NOT THE 500 ON SCREEN ──────────────────────────────
 *
 * The page reads `.limit(500)` deliberately — it is a screen. An export that
 * quietly stopped at 500, or at PostgREST's 1,000, would be a file somebody
 * reconciles against and finds short, with nothing anywhere saying so. It
 * pages with `readAll`.
 *
 * ── SCOPE IS RLS's, NOT THIS FILE'S ───────────────────────────────────────
 *
 * The capability check below decides WHETHER somebody may export. It does
 * not decide WHICH rows — `customer_feedback`'s policies already answer
 * that, and they answer it the same way for the screen. A second opinion
 * here would be free to drift from the first, which is how a KA at one shop
 * ends up with another shop's file.
 *
 * Nothing identifying a customer is in this table and therefore none is in
 * the file: no name, no contact, no account. `statement` is what was said.
 */

export const dynamic = "force-dynamic"

/**
 * code → label, from a vocabulary table.
 *
 * Deliberately NOT filtered on `active`. The screen filters, because it is
 * offering choices and a retired one should not be offered. An export is
 * reading HISTORY: an entry filed last year under a group since switched off
 * still points at that code, and dropping it from this map would render the
 * cell as the raw code — or worse, as the blank that means "not answered".
 * Every code is a RESTRICT foreign key, so a used one can never disappear.
 *
 * rows: bounded — each is a hand-written list; the largest is 201 countries.
 */
async function vocab(
  sb: ReturnType<typeof createClient>, table: string,
): Promise<Map<string, string>> {
  const { data } = await sb.from(table).select("code, label")
  return new Map(((data ?? []) as { code: string; label: string }[])
    .map((r) => [r.code, r.label]))
}

export async function GET() {
  const sb = createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) return new NextResponse("Not signed in.", { status: 401 })

  const { data: row } = await sb.from("profiles").select("*").eq("id", user.id).single()
  if (!can(row as Profile | null, "feedback.record")) {
    return new NextResponse("Customer feedback is not part of your role.", { status: 403 })
  }

  const [
    touchpoints, sentiments, outcomes, barriers,
    categories, reasons, products, customerTypes, nationalities,
  ] = await Promise.all([
    vocab(sb, "feedback_touchpoints"),
    vocab(sb, "feedback_sentiments"),
    vocab(sb, "feedback_outcomes"),
    vocab(sb, "feedback_barriers"),
    vocab(sb, "feedback_categories"),
    vocab(sb, "feedback_reasons"),
    vocab(sb, "feedback_product_categories"),
    vocab(sb, "feedback_customer_types"),
    vocab(sb, "nationalities"),
  ])

  // rows: paged — readAll. This is the whole history and it is the one read
  // here that can exceed 1,000.
  const entries = await readAll<{
    id: string; happened_on: string; touchpoint_code: string | null
    staff_id: string | null; statement: string | null
    sentiment_code: string | null; outcome_code: string | null
    barrier_code: string | null; product_category_code: string | null
    customer_type_code: string | null; nationality: string | null
    reason_code: string | null; created_at: string
    customer_feedback_categories: { category_code: string }[] | null
  }>((from, to) =>
    sb.from("customer_feedback")
      .select(`id, happened_on, touchpoint_code, staff_id, statement, sentiment_code,
               outcome_code, barrier_code, product_category_code, customer_type_code,
               nationality, reason_code, created_at,
               customer_feedback_categories ( category_code )`)
      .order("happened_on", { ascending: false })
      .order("created_at", { ascending: false })
      .range(from, to))

  // ── WHO RECORDED IT, BY NAME ────────────────────────────────────────────
  //
  // Asked for BY ID, for exactly the people who appear in this export, and
  // not filtered on `removed_at`.
  //
  // The first version read every profile in the company and let
  // check:removed-hidden refuse it, rightly: a list of people that does not
  // exclude removed ones puts somebody who left back on a screen. This is
  // not that list. It is a name for a row of HISTORY — a person who has
  // since left still recorded the feedback, and blanking their name would
  // lose who did the work rather than protect anybody. Same reasoning as
  // the vocabulary maps above not filtering `active`.
  //
  // Narrowing it to the ids actually present is what makes that true rather
  // than merely argued: nobody who is absent from the file can be returned
  // by it. readByKeys chunks the id list, so neither the URL nor the
  // 1,000-row cap can truncate it.
  const staffIds = [...new Set(entries.map((e) => e.staff_id).filter(Boolean))] as string[]
  const people = await readByKeys<{
    id: string; full_name: string | null; nickname: string | null
  }>(staffIds, (chunk) =>
    sb.from("profiles").select("id, full_name, nickname").in("id", chunk))
  const nameOf = new Map(people.map((p) => [p.id, p.nickname ?? p.full_name ?? ""]))

  // LABELS, not codes. A spreadsheet is read by a person; `own_store` and
  // `tp_songwat` are not words anybody uses. An unrecognised code falls back
  // to the code itself rather than to a blank — a value we cannot name is
  // still evidence, and a blank would read as "not answered".
  const L = (m: Map<string, string>, code: string | null) =>
    code ? (m.get(code) ?? code) : ""

  const rows = entries.map((e) => ({
    "Date": e.happened_on,
    "Shop": L(touchpoints, e.touchpoint_code),
    "Staff": e.staff_id ? (nameOf.get(e.staff_id) ?? "") : "",
    "What was said": e.statement ?? "",
    "How they felt": L(sentiments, e.sentiment_code),
    "What happened": L(outcomes, e.outcome_code),
    "What stopped them": L(barriers, e.barrier_code),
    "About": (e.customer_feedback_categories ?? [])
      .map((c) => L(categories, c.category_code)).join("; "),
    "Product group": L(products, e.product_category_code),
    "Customer": L(customerTypes, e.customer_type_code),
    "Where from": L(nationalities, e.nationality),
    "Why they came in": L(reasons, e.reason_code),
    "Recorded": e.created_at.slice(0, 10),
  }))

  const sheet = XLSX.utils.json_to_sheet(rows, {
    // Fixed, so an export with no rows still has its headings and a person
    // can see the file is empty rather than broken. json_to_sheet infers
    // columns from the data otherwise, and infers none from [].
    header: [
      "Date", "Shop", "Staff", "What was said", "How they felt",
      "What happened", "What stopped them", "About", "Product group",
      "Customer", "Where from", "Why they came in", "Recorded",
    ],
  })
  sheet["!cols"] = [
    { wch: 11 }, { wch: 18 }, { wch: 14 }, { wch: 60 }, { wch: 14 },
    { wch: 18 }, { wch: 18 }, { wch: 28 }, { wch: 16 },
    { wch: 14 }, { wch: 14 }, { wch: 20 }, { wch: 11 },
  ]

  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, "Customer feedback")
  const buf = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer

  // The business day in Bangkok, from SQL rather than from the server's
  // clock — a file named with the UTC day is named yesterday for most of a
  // Bangkok evening. 095 made exactly this mistake once.
  const { data: today } = await sb.rpc("business_today")
  const stamp = (today as unknown as string) ?? ""

  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition":
        `attachment; filename="customer-feedback-${stamp}.xlsx"`,
      "Cache-Control": "no-store",
      // So the probe can assert the file is complete without parsing it.
      "X-Row-Count": String(rows.length),
    },
  })
}
