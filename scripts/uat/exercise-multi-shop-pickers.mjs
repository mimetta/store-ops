#!/usr/bin/env node
/**
 * Every shop picker offers exactly the shops that person works at.
 *
 * ── THE POLICY IS THE RULE; THIS IS THE COURTESY ──────────────────────────
 *
 * `exercise-multi-shop.mjs` proves the boundary: Ploy cannot write at Siam
 * Discovery whatever the screen offers her. This proves the SCREEN — that
 * she is not offered a shop which would then produce an empty page and a
 * refusal she has no way to understand.
 *
 * ── FINDING A <select> IN SERVER-RENDERED HTML, PROPERLY ──────────────────
 *
 * Three attempts, three wrong answers, all of them GREEN:
 *
 *   1. anchored on `aria-label="Branch"` only — Traffic, Bill by country and
 *      Daily sales label their select with a sibling <span>, so the probe
 *      found nothing and reported "(no picker)" … and the assertion
 *      `opts.length === 0 || opts.length === n` passed on the zero.
 *   2. anchored on `>Branch<` only — Import uses the aria-label form, so it
 *      found nothing there.
 *   3. searching FORWARD from the aria-label — that attribute sits INSIDE
 *      the <select> tag, so the search skipped past it to the next select
 *      on the page.
 *
 * So: both anchors, and search backwards as well as forwards. And the
 * existence of a picker is its own assertion, because "none found" must
 * never be able to pass.
 */
import { readFileSync } from "node:fs"
import { createClient } from "@supabase/supabase-js"

const BASE = process.env.BASE ?? "http://localhost:3999"
const env = Object.fromEntries(
  readFileSync(".env.uat.local", "utf8").split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()] }))
if (!/jgijsurgbciuopicqceo/.test(env.NEXT_PUBLIC_SUPABASE_URL ?? "")) {
  console.error("Refusing to run: this is not store-ops-uat."); process.exit(1)
}
const ref = env.NEXT_PUBLIC_SUPABASE_URL.match(/https:\/\/([a-z]+)\./)[1]

let fail = 0
const ck = (ok, what, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"} | ${what.padEnd(46)} | ${detail}`)
  if (!ok) fail++
}

/** Options of the branch <select>, however this page labels it. */
function picker(html) {
  const tryAt = (at, backwards) => {
    const open = backwards ? html.lastIndexOf("<select", at) : html.indexOf("<select", at)
    if (open < 0) return null
    const close = html.indexOf("</select>", open)
    if (close < 0 || Math.abs(open - at) > 500) return null
    return [...html.slice(open, close).matchAll(/<option[^>]*>([^<]+)</g)].map((o) => o[1])
  }
  for (const m of html.matchAll(/>Branch</g)) {
    const r = tryAt(m.index, false)
    if (r?.length) return r
  }
  for (const m of html.matchAll(/aria-label="Branch"/g)) {
    const r = tryAt(m.index, true)      // the attribute is INSIDE the tag
    if (r?.length) return r
  }
  return null
}

const PEOPLE = [
  { key: "ink",  shops: ["Siam Discovery", "Song Wat", "Talat Noi"] },
  { key: "ploy", shops: ["Song Wat", "Talat Noi"] },
]
const PAGES = [
  ["/traffic", "Traffic"],
  ["/records/countries", "Bill by country"],
  ["/records/sales", "Daily sales"],
  ["/records/products", "Sales by product"],
  ["/sales/import", "Import"],
]

for (const p of PEOPLE) {
  const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  const { error } = await sb.auth.signInWithPassword({
    email: `multishop-${p.key}@storeops-uat.invalid`, password: "MultiShop!2026" })
  if (error) { console.error(`${p.key}: ${error.message}`); process.exit(1) }
  const { data: s } = await sb.auth.getSession()
  const cookie = `sb-${ref}-auth-token=base64-${Buffer.from(JSON.stringify(s.session)).toString("base64")}`

  console.log(`\n── ${p.key}: ${p.shops.join(", ")} ──`)
  for (const [path, label] of PAGES) {
    const html = await (await fetch(BASE + path, { headers: { cookie } })).text()
    const opts = picker(html)
    ck(opts !== null, `${label}: has a shop picker`,
       opts === null ? "NONE FOUND — a missing picker must not pass" : "found")
    if (!opts) continue
    const names = opts.map((o) => o.replace(" — hand-keyed", "").trim()).sort()
    ck(names.join("|") === [...p.shops].sort().join("|"),
       `${label}: offers exactly their shops`, names.join(", "))
  }
  await sb.auth.signOut()
}

console.log(`\n${fail ? `${fail} FAILED` : "all passed"}`)
process.exit(fail ? 1 : 0)
