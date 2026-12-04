#!/usr/bin/env node
/**
 * Every link a to-do offers must go somewhere.
 *
 *   npm run check:todo-links
 *
 * ── WHY THIS EXISTS ───────────────────────────────────────────────────────
 *
 * A to-do IS a link. "Today's file is not in" is only useful because tapping
 * it lands on the screen that fixes it; without that it is a complaint.
 *
 * 114 shipped seven of them and FOUR went to the wrong place — one to a
 * route that does not exist at all (`/settings/import`; the import screen is
 * `/sales/import`), and three to `/daily`, which redirects to Sales by
 * product and so quietly cleared nothing. They were live for two migrations.
 *
 * Nothing in the suite could have seen it. An href in TSX is at least near
 * the code somebody is reading; an href in a plpgsql function is a string in
 * a text blob, and every existing check reads either `src/` or the
 * catalogue's SHAPE. This reads the SQL and resolves what it finds.
 *
 * It is the 029 shape for the third time — something collected, and the
 * person who has to act on it given no route — after the delivery note
 * nobody rendered and the discrepancy queue that linked to nothing.
 *
 * ── WHAT IT CHECKS ────────────────────────────────────────────────────────
 *
 *   1. Pull every `'/…'` string literal out of the CURRENT definition of
 *      my_todos in supabase/ — the highest-numbered migration that writes
 *      it, since that is the one installed.
 *   2. Resolve each against the real pages under src/app/(app).
 *   3. Fail on anything that does not resolve, and on anything that
 *      resolves only to a REDIRECT — landing somewhere else is the subtler
 *      half of this bug and the half that had no error to show for it.
 *
 * ── WHAT IT CANNOT DO ─────────────────────────────────────────────────────
 *
 *   · It reads the migration FILE, not the installed function. A function
 *     changed outside a migration is invisible, which this project forbids
 *     and `check:drift` is what catches.
 *   · It cannot tell you a link goes to the RIGHT screen, only that it goes
 *     to a real one. `/traffic` and `/pos-money` are both real; swapping
 *     them would pass here and be wrong. `exercise:notifications` taps them
 *     as a real user, which is the half that can tell.
 *   · Comments are stripped first. The verify block in 117 failed against
 *     its own correct code by matching a path inside a comment explaining
 *     why that path was wrong — the fourth time something here has read its
 *     own prose as code.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

const SQL_DIR = "supabase"
const APP = "src/app/(app)"

// ── the pages that actually exist ─────────────────────────────────────────
function pages(dir, prefix = "") {
  const out = new Map()
  for (const e of readdirSync(dir)) {
    const p = join(dir, e)
    if (statSync(p).isDirectory()) {
      // (group) folders do not appear in the URL; [param] ones are dynamic.
      const seg = e.startsWith("(") && e.endsWith(")") ? "" : `/${e}`
      for (const [k, v] of pages(p, prefix + seg)) out.set(k, v)
    } else if (e === "page.tsx") {
      const href = prefix === "" ? "/" : prefix
      out.set(href, readFileSync(p, "utf8"))
    }
  }
  return out
}

/** Comments blanked, so a path mentioned in prose is not read as a link. */
function strip(sql) {
  let out = ""
  for (let i = 0; i < sql.length; i++) {
    if (sql.startsWith("--", i)) {
      while (i < sql.length && sql[i] !== "\n") { out += " "; i++ }
      out += "\n"; continue
    }
    out += sql[i]
  }
  return out
}

const routes = pages(APP)

// ── the migration that currently defines my_todos ─────────────────────────
const writers = readdirSync(SQL_DIR)
  .filter((f) => /^\d{3}.*\.sql$/.test(f))
  .filter((f) => /create\s+or\s+replace\s+function\s+public\.my_todos/i
    .test(readFileSync(join(SQL_DIR, f), "utf8")))
  .sort()

if (writers.length === 0) {
  console.log("my_todos is not defined in supabase/ — nothing to check.")
  process.exit(0)
}
const current = writers[writers.length - 1]
const body = strip(readFileSync(join(SQL_DIR, current), "utf8"))

// Only the function body, so a path in a verify block or a ROLLBACK note is
// not mistaken for something a person can tap.
const fn = /create\s+or\s+replace\s+function\s+public\.my_todos[\s\S]*?(\$[a-z0-9_]*\$)([\s\S]*?)\1/i
  .exec(body)
if (!fn) {
  console.error(`Could not read my_todos' body out of ${current}.`)
  process.exit(1)
}

const hrefs = [...new Set([...fn[2].matchAll(/'(\/[A-Za-z0-9/_-]*)'/g)].map((m) => m[1]))]

console.log(`my_todos is defined by ${writers.join(" → ")}; reading ${current}.`)
console.log(`${hrefs.length} link(s) offered, against ${routes.size} real page(s).\n`)

const problems = []
for (const href of hrefs) {
  const src = routes.get(href)
  if (src === undefined) {
    problems.push({ href, why: "there is no such page" })
    continue
  }
  // A page whose whole job is to redirect is not a destination. /daily is
  // exactly this: it exists, it 200s on the way through, and it lands the
  // person on Sales by product — which clears nothing.
  if (/\bredirect\s*\(/.test(src) && !/export\s+default\s+async/.test(src)) {
    const to = /redirect\(\s*[`"']([^`"'$]*)/.exec(src)?.[1] ?? "somewhere else"
    problems.push({ href, why: `it only redirects, to ${to}` })
    continue
  }
  console.log(`  OK    ${href}`)
}

if (problems.length) {
  console.log("")
  console.log(`${problems.length} to-do link(s) go nowhere useful:\n`)
  for (const p of problems) console.log(`   ${p.href.padEnd(24)} ${p.why}`)
  console.log("")
  console.log("A to-do IS a link — tapping it is how the work gets done and")
  console.log("how the row disappears. One that 404s, or that lands on a")
  console.log("different screen, is a complaint with no action attached.")
  console.log("")
  console.log(`Fix the href in supabase/${current} and apply it.`)
  process.exit(1)
}

console.log("")
console.log("OK: every to-do link resolves to a real page.")
console.log("    NOT checked: whether it is the RIGHT page — /traffic and")
console.log("    /pos-money both resolve, and swapping them would pass here.")
console.log("    exercise:notifications taps them as a real person.")
