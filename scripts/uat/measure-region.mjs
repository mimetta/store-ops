#!/usr/bin/env node
/**
 * How long does one database round trip cost from where the function runs?
 *
 *   node scripts/uat/measure-region.mjs https://store-ops-psi.vercel.app
 *
 * ── WHY THIS ROUTE ────────────────────────────────────────────────────────
 *
 * `/api/v1/feedback` with NO key is the cleanest probe in the app:
 *
 *   - it is `force-dynamic`, so a function always runs
 *   - `/api/v1/` is exempt from the session gate, so no redirect to measure
 *     by mistake
 *   - the refusal path does exactly ONE database write — the access-log row
 *   - and it returns 401 without reading any data, so the figure is almost
 *     entirely function cold/warm time plus one round trip to the database
 *
 * A page would mix in rendering, several queries and a session lookup, and
 * none of those separate cleanly. This is the one number that moves when
 * the function region moves.
 *
 * `x-vercel-id` carries the regions: `sin1::iad1::…` means the request
 * entered at Singapore and the function ran in Washington DC.
 */
const BASE = process.argv[2] ?? "https://store-ops-psi.vercel.app"
const RUNS = Number(process.env.RUNS ?? 10)
const median = (a) => { const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length / 2)] }

const probe = async (path, label) => {
  const times = []
  let id = "", status = 0
  for (let i = 0; i < RUNS; i++) {
    const t0 = Date.now()
    const r = await fetch(BASE + path, { redirect: "manual" })
    await r.text()
    times.push(Date.now() - t0)
    id = r.headers.get("x-vercel-id") ?? ""
    status = r.status
  }
  const parts = id.split("::")
  const where = parts.length > 2 ? `${parts[0]} → ${parts[1]}` : (parts[0] || "?")
  console.log(`  ${label.padEnd(34)} median ${String(median(times)).padStart(5)}ms  ` +
              `min ${String(Math.min(...times)).padStart(4)}  max ${String(Math.max(...times)).padStart(5)}  ` +
              `http ${status}  ${where}`)
  return median(times)
}

console.log(`\n${BASE}   ${RUNS} runs each\n`)
const fn = await probe("/api/v1/feedback?from=2026-10-01&to=2026-10-31",
                       "function + one DB write (401)")
const edge = await probe("/login", "a page served at the edge")
console.log(`\n  the function path costs ${fn - edge}ms more than the edge path.`)
console.log(`  The database is in Singapore (ap-southeast-1). If the region`)
console.log(`  above reads "sin1 → iad1", that gap is mostly the Pacific.`)
