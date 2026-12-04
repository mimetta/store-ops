#!/usr/bin/env node
/**
 * Nothing may navigate to a page whose only job is to redirect.
 *
 *   npm run check:nav-stubs
 *
 * ── THE BUG THIS IS FOR ───────────────────────────────────────────────────
 *
 * Overview's period filter could not be set to Day or Week. Only Month
 * worked — and Month only "worked" because it is the DEFAULT.
 *
 * The Overview/Dashboard merge moved the page to `/overview` and left
 * `/dashboard` as a redirect stub. The period control still pushed
 * `/dashboard?period=day`. **`redirect()` drops the query string**, so every
 * click landed on a bare `/overview` and the page fell back to its default.
 *
 * Nothing errored. No 404, no blank screen — the figures simply never
 * changed, which reads as "the data is the same" rather than "the control
 * is dead". It survived a nav rename, a kit adoption and two full reviews.
 *
 * ── WHAT IT CHECKS ────────────────────────────────────────────────────────
 *
 *   1. Find every page under src/app/(app) whose body is just a redirect.
 *   2. Find every router.push / router.replace / <Link href> aiming at one.
 *   3. Fail, naming the stub's real destination.
 *
 * A stub is for BOOKMARKS and old links. Code knows where the page went and
 * should say so.
 *
 * ── WHAT IT CANNOT DO ─────────────────────────────────────────────────────
 *
 *   · It only sees literal paths. `router.push(someVar)` is invisible.
 *   · It does not check that the destination exists — `check:nav` and
 *     `phone-reach` cover reachability.
 *   · A stub that DOES carry the query string is still flagged. That is
 *     deliberate: the extra hop is free to break again, and the call site
 *     knowing the real address costs nothing.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

const APP = "src/app/(app)"
const walk = (d) => readdirSync(d).flatMap((f) => {
  const p = join(d, f)
  return statSync(p).isDirectory() ? walk(p) : [p]
})

/** Comments blanked, so prose about a route is not read as a route. */
const strip = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
  .replace(/^\s*\/\/.*$/gm, "")

// ── 1. the stubs ──────────────────────────────────────────────────────────
const stubs = new Map()
for (const f of walk(APP).filter((f) => f.endsWith("page.tsx"))) {
  const src = strip(readFileSync(f, "utf8"))
  // A page that redirects and does nothing else: no data, no JSX returned.
  const m0 = /\bredirect\(/.exec(src)
  if (!m0) continue
  if (/return\s*\(/.test(src) || /await\s+supabase/.test(src)) continue
  // The call may be a ternary — `redirect(s ? \`/x?${s}\` : "/x")` — which
  // the obvious `redirect\(\s*["'\`]` pattern does not match. The first
  // version of this check silently stopped seeing four stubs the moment
  // they learned to carry the query string, which is the reader-is-wrong
  // trap: the detector broke and reported a clean result.
  //
  // So: take everything up to the end of the call and pull the first
  // path-looking literal out of it.
  const call = src.slice(m0.index, src.indexOf(")", m0.index) + 1)
  // Trailing `?` or `&` is the seam where the query string was going to be
  // interpolated; it is not part of the address.
  const to = (/[`"'](\/[A-Za-z0-9/_?=&-]*)/.exec(call)?.[1] ?? "").replace(/[?&]$/, "")
  if (!to) continue
  const route = f.replace(APP, "").replace("/page.tsx", "") || "/"
  stubs.set(route, to)
}

console.log(`${stubs.size} redirect stub(s):`)
for (const [from, to] of stubs) console.log(`   ${from.padEnd(16)} -> ${to}`)

// A stub pointing at another stub is two hops, and each hop is another
// chance to drop the query string.
const chains = [...stubs].filter(([, to]) => stubs.has(to.split("?")[0]))
if (chains.length) {
  console.log("")
  for (const [from, to] of chains) {
    console.log(`   NOTE: ${from} -> ${to} -> ${stubs.get(to.split("?")[0])}`)
    console.log( "         two hops. Each one can drop the query string.")
  }
}
console.log("")

// ── 2. navigation aimed at one ────────────────────────────────────────────
const problems = []
for (const f of walk("src").filter((f) => /\.tsx?$/.test(f))) {
  const src = strip(readFileSync(f, "utf8"))
  const lines = src.split("\n")
  for (const m of src.matchAll(
    /(?:router\.(?:push|replace)\(|href=["'`]|href=\{["'`])\s*[`"']?(\/[A-Za-z0-9/_-]*)/g,
  )) {
    const path = m[1]
    if (!stubs.has(path)) continue
    // `/` is the conventional "home" link — a wordmark, a logo. It carries
    // no query string, so the hop costs nothing and writing `/overview`
    // there would make the lockup wrong the next time home moves. Exempt
    // only for the BARE root; `/?period=day` would still be flagged.
    if (path === "/" && !/^\/\?/.test(src.slice(m.index + m[0].length - 1))) continue
    // The stub's own file naturally mentions its own address.
    if (f.includes(path === "/" ? "/(app)/page.tsx" : `(app)${path}/page.tsx`)) continue
    problems.push({
      file: f, line: src.slice(0, m.index).split("\n").length,
      path, to: stubs.get(path),
    })
  }
}

if (problems.length) {
  console.log(`${problems.length} place(s) navigate to a redirect stub:\n`)
  for (const p of problems) {
    console.log(`   ${p.file}:${p.line}`)
    console.log(`        goes to ${p.path}, which only redirects to ${p.to}`)
  }
  console.log("")
  console.log("redirect() DROPS THE QUERY STRING. This is how Overview's")
  console.log("period filter died: it pushed /dashboard?period=day, landed on")
  console.log("a bare /overview, and fell back to its default of month — so")
  console.log("Month looked like the only period that worked.")
  console.log("")
  console.log("Point the link at the real address. The stub is for bookmarks.")
  process.exit(1)
}

console.log("OK: nothing in the app navigates to a redirect stub.")
console.log("    Stubs exist for bookmarks and old links, and they carry the")
console.log("    query string on. Code uses the real address.")
console.log("    NOT checked: a path built at runtime, or whether the")
console.log("    destination itself is reachable — check:nav does that.")
