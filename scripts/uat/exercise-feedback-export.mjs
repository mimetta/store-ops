#!/usr/bin/env node
/**
 * The customer-feedback export, downloaded as real people, and OPENED.
 *
 *   npm run build && PORT=3999 npm start &
 *   node scripts/uat/exercise-feedback-export.mjs
 *
 * ── WHY IT PARSES THE FILE ────────────────────────────────────────────────
 *
 * A 200 and a non-zero byte count prove a response, not a spreadsheet. The
 * failure that matters here is a workbook Excel refuses, or one with the
 * codes in it instead of the labels, or one short by the rows past 1,000 —
 * and all three return 200 with plenty of bytes. So it reads the sheet back
 * with the same library that wrote it and asserts on CELLS.
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import pg from "pg"
import * as XLSX from "xlsx"
import { createClient } from "@supabase/supabase-js"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const UAT_REF = "jgijsurgbciuopicqceo"
const BASE = process.env.BASE ?? "http://localhost:3999"
const PASSWORDS = ["Bamboo-River-8365", "StoreOpsUat!2026", "MultiShop!2026"]

const env = Object.fromEntries(
  readFileSync(join(ROOT, ".env.uat.local"), "utf8")
    .split("\n").filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()] }))
if (!env.NEXT_PUBLIC_SUPABASE_URL?.includes(UAT_REF)) {
  console.error("REFUSING: not pointed at UAT"); process.exit(2)
}
const pw = readFileSync(process.env.HOME + "/.store-ops-uat-db-password", "utf8").trim()
const db = new pg.Client({ connectionString:
  `postgresql://postgres.${UAT_REF}:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres` })
await db.connect()

let pass = 0, fail = 0
const ok = (l, good, note = "") => {
  if (good) pass++; else fail++
  console.log(`  ${good ? "PASS" : "FAIL"} | ${l.padEnd(56)} | ${note}`)
}
const ref = env.NEXT_PUBLIC_SUPABASE_URL.split("//")[1].split(".")[0]
const signIn = async (email) => {
  for (const password of PASSWORDS) {
    const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
    const { data, error } = await sb.auth.signInWithPassword({ email, password })
    if (!error) return `sb-${ref}-auth-token=base64-${
      Buffer.from(JSON.stringify(data.session)).toString("base64")}`
  }
  throw new Error(`${email}: no known password worked`)
}

try {
  const manager = await signIn("manager@storeops-uat.invalid")

  const res = await fetch(BASE + "/feedback/export", { headers: { cookie: manager } })
  ok("the export downloads", res.status === 200, `HTTP ${res.status}`)
  if (res.status !== 200) throw new Error("no file — nothing below would mean anything")

  ok("…as a spreadsheet, not a web page",
     (res.headers.get("content-type") ?? "").includes("spreadsheetml"),
     res.headers.get("content-type")?.slice(0, 50))
  ok("…with a filename the browser will use",
     /filename="customer-feedback-\d{4}-\d{2}-\d{2}\.xlsx"/.test(
       res.headers.get("content-disposition") ?? ""),
     res.headers.get("content-disposition"))

  const buf = Buffer.from(await res.arrayBuffer())
  const book = XLSX.read(buf, { type: "buffer" })
  ok("the file actually opens", book.SheetNames.length === 1, book.SheetNames.join(", "))

  const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]])
  const { rows: [count] } = await db.query(`select count(*)::int n from customer_feedback`)

  // THE assertion. The screen stops at 500 and PostgREST at 1,000; a file
  // somebody reconciles against must have all of them.
  ok("every entry is in it, not the 500 the screen shows",
     rows.length === count.n, `${rows.length} rows, ${count.n} in the database`)

  if (rows.length > 0) {
    const r = rows[0]
    ok("it carries LABELS, not codes",
       !Object.values(r).some((v) => typeof v === "string" && /^(tp_|fb_|sent_)/.test(v)),
       Object.entries(r).slice(0, 3).map(([k, v]) => `${k}=${v}`).join("  "))
    ok("…and a date a person can read", /^\d{4}-\d{2}-\d{2}$/.test(String(r["Date"] ?? "")),
       String(r["Date"]))
    ok("…and no column that could identify a customer",
       !Object.keys(r).some((k) => /name|phone|email|contact|address/i.test(k)),
       Object.keys(r).join(", "))
  } else {
    // An empty export still has to be a readable file with headings, or
    // "no feedback yet" and "the export is broken" look identical.
    const head = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1 })[0]
    ok("an empty export still carries its headings", (head ?? []).length === 13,
       `${(head ?? []).length} columns`)
  }

  // ══════════════════════════════════════════════════════════════════════
  // THE CAP, ACTUALLY EXERCISED
  //
  // The assertion above passed with 2 rows against 2, and 2 is not a test
  // of a 1,000-row ceiling. "every entry is in it" is true of a broken
  // export on a small table, and this project has taken four false greens
  // from a figure that was never large enough to be wrong.
  //
  // So: seed past BOTH ceilings — the screen's 500 and PostgREST's 1,000 —
  // export, count, and remove them again.
  // ══════════════════════════════════════════════════════════════════════
  console.log("\n── past both ceilings ───────────────────────────────────────")
  const MARK = "EXPORT-CAP-PROBE"
  // The five NOT NULL columns with no default, READ FROM THE CATALOGUE
  // rather than discovered one failed insert at a time:
  //   touchpoint_code, staff_id, statement, sentiment_code, recorded_by
  const { rows: [seedBits] } = await db.query(
    `select (select code from feedback_touchpoints where active limit 1) tp,
            (select code from feedback_sentiments where active limit 1) sentiment,
            (select id from profiles where removed_at is null limit 1) person`)
  await db.query(`delete from customer_feedback where statement = $1`, [MARK])
  await db.query(
    // staff_id is NOT NULL — read from the constraint, not assumed. Every
    // probe row points at the same real person and is removed again below.
    `insert into customer_feedback
       (happened_on, touchpoint_code, statement, recorded_by, staff_id, sentiment_code)
     select current_date, $1, $2, $3, $3, $4 from generate_series(1, 1100)`,
    [seedBits.tp, MARK, seedBits.person, seedBits.sentiment])

  try {
    const big = await fetch(BASE + "/feedback/export", { headers: { cookie: manager } })
    const bigRows = XLSX.utils.sheet_to_json(
      XLSX.read(Buffer.from(await big.arrayBuffer()), { type: "buffer" })
        .Sheets["Customer feedback"])
    const { rows: [now] } = await db.query(`select count(*)::int n from customer_feedback`)

    ok("1,100 extra entries all arrive", bigRows.length === now.n,
       `${bigRows.length} rows, ${now.n} in the database`)
    ok("…so it is not stopping at PostgREST's 1,000", bigRows.length > 1000,
       `${bigRows.length}`)
    ok("…nor at the screen's 500", bigRows.length > 500)
    ok("…and the last row is real, not padding",
       bigRows[bigRows.length - 1] && Object.keys(bigRows[bigRows.length - 1]).length > 0)
  } finally {
    await db.query(`delete from customer_feedback where statement = $1`, [MARK])
  }
  const { rows: [back] } = await db.query(
    `select count(*)::int n from customer_feedback where statement = $1`, [MARK])
  ok("the probe left nothing behind", back.n === 0, `${back.n} probe row(s) remain`)

  // ── and it is not open to anybody ─────────────────────────────────────
  const anon = await fetch(BASE + "/feedback/export", { redirect: "manual" })
  ok("a signed-out request gets no file", anon.status !== 200,
     `HTTP ${anon.status}`)

} finally {
  await db.end()
}

console.log(`\n${fail === 0 ? "all passed" : "FAILURES"} — ${pass} passed, ${fail} failed\n`)
process.exit(fail === 0 ? 0 : 1)
