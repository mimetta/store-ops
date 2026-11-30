#!/usr/bin/env node
/**
 * Where does the time go when a KA switches pages?
 *
 *   BASE=https://… node scripts/uat/measure-pages.mjs
 *
 * ── MEASURE BEFORE CHANGING ANYTHING ──────────────────────────────────────
 *
 * "Feels slow" is not a measurement and neither is a guess about the cause.
 * This times the SAME pages a KA actually opens, signed in, five times
 * each, and reports the median — a mean is dragged around by one cold
 * start and would make any "improvement" unreadable.
 *
 * It also reports `x-vercel-id`, which names the edge that took the request
 * and, when they differ, the region the function ran in:
 *
 *   sin1::abc           served at Singapore
 *   sin1::iad1::abc     entered at Singapore, RAN in Washington DC
 *
 * That second shape is the finding worth having: the database is in
 * Singapore, so a function in iad1 crosses the Pacific for every query, and
 * a page making four queries pays that four times unless they are parallel.
 */
import { readFileSync } from "node:fs"
import { createClient } from "@supabase/supabase-js"

const BASE = process.env.BASE ?? "http://localhost:3999"
const RUNS = Number(process.env.RUNS ?? 5)
const env = Object.fromEntries(
  readFileSync(".env.uat.local", "utf8").split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()] }))
const ref = env.NEXT_PUBLIC_SUPABASE_URL.match(/https:\/\/([a-z]+)\./)[1]

const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
const { error } = await sb.auth.signInWithPassword({
  email: process.env.AS_EMAIL ?? "ka@storeops-uat.invalid",
  password: process.env.AS_PASSWORD ?? "Bamboo-River-8365" })
if (error) { console.error(error.message); process.exit(1) }
const { data: s } = await sb.auth.getSession()
const cookie = `sb-${ref}-auth-token=base64-${Buffer.from(JSON.stringify(s.session)).toString("base64")}`

const PAGES = [
  "/dashboard", "/traffic", "/records/countries", "/pos-money",
  "/records/sales", "/records/products", "/sales/import", "/deliveries",
  "/feedback", "/shifts?view=month",
]

const median = (a) => { const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length / 2)] }

console.log(`\n${BASE}`)
console.log(`${RUNS} runs per page, median reported. Signed in as a KA.\n`)
console.log("  page                      median   min    max  http   size  region")
const rows = []
for (const p of PAGES) {
  const times = []
  let region = "?", status = 0, bytes = 0
  for (let i = 0; i < RUNS; i++) {
    const t0 = Date.now()
    const r = await fetch(BASE + p, { headers: { cookie }, redirect: "manual" })
    const body = await r.text()
    times.push(Date.now() - t0)
    status = r.status; bytes = body.length
    const id = r.headers.get("x-vercel-id")
    if (id) {
      const parts = id.split("::")
      region = parts.length > 2 ? `${parts[0]}→${parts[1]}` : parts[0]
    }
  }
  const m = median(times)
  rows.push({ page: p, median: m, status })
  // A 307 to /login is answered by the middleware in milliseconds and is
  // NOT the page. Timing it and calling it fast is measuring the wrong
  // artifact — the thing this project has done four times. The status and
  // the body size are printed so that cannot pass unnoticed.
  console.log(`  ${p.padEnd(24)} ${String(m).padStart(5)}ms ${String(Math.min(...times)).padStart(5)} ` +
              `${String(Math.max(...times)).padStart(6)}  ${String(status).padStart(4)} ` +
              `${String(Math.round(bytes / 1024)).padStart(5)}kB  ${region}`)
}
const notPages = rows.filter((r) => r.status !== 200)
if (notPages.length) {
  console.log(`\n  ${notPages.length} of ${rows.length} never returned a page:`)
  for (const r of notPages) console.log(`    ${r.page} -> HTTP ${r.status}`)
  console.log(`  Those timings are a redirect, not a screen. Fix the session first.`)
}
const all = rows.filter((r) => r.status === 200).map((r) => r.median)
if (all.length === 0) { console.log("\n  NOTHING was measured."); process.exit(1) }
const real = rows.filter((r) => r.status === 200).sort((a, b) => b.median - a.median)
console.log(`\n  median across ${real.length} real page(s): ${median(all)}ms` +
            (real.length ? `   slowest: ${real[0].page} at ${real[0].median}ms` : ""))
await sb.auth.signOut()
