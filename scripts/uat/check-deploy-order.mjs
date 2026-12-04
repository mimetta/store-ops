#!/usr/bin/env node
/**
 * Refuse a deploy whose code reads something production does not have yet.
 *
 * ── THE FAILURE THIS PREVENTS ─────────────────────────────────────────────
 *
 * 109 added `sales_bills.vip_override`. The build went out before the
 * migration was applied, and Daily sales — a page people use daily —
 * errored on every load until it was. Nothing in the suite objected,
 * because every check that knows about the column reads UAT, where it
 * existed.
 *
 * The rule is simply: **migration first, deploy second.** This makes
 * forgetting it fail the push instead of the page.
 *
 * ── HOW IT KNOWS ──────────────────────────────────────────────────────────
 *
 * `supabase/prod/production-state.txt` says which migrations production
 * has. For every one marked `pending`, this works out the identifiers it
 * INTRODUCES — columns added, tables and views created — and fails if
 * anything under `src/` mentions one.
 *
 * A migration at or above the floor with no line in that file also fails,
 * so a new migration cannot quietly skip the question. That is the same
 * bargain `check:state` makes about `where-is-production.sql`.
 *
 * ── WHAT IT CANNOT DO, STATED SO IT IS NOT OVER-TRUSTED ───────────────────
 *
 *   · It believes the file. If a line says `applied` and it was not, this
 *     check is silent. `PROD_DB_URL=… npm run what-has-run` is the
 *     authority on what actually ran; this is the authority on what the
 *     repository believes, and they are reconciled by a person.
 *   · It only sees identifiers NEW in a pending migration. A column that
 *     already existed and gained a meaning is invisible here.
 *   · It matches TEXT. A column named `name` or `active` would match half
 *     the codebase, so short and non-distinctive identifiers are skipped
 *     and listed, rather than silently ignored.
 *   · It says nothing about `supabase/prod/` one-off scripts, which change
 *     data rather than shape.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

/**
 * SQL with its comments blanked out, newlines kept so line numbers hold.
 *
 * Every migration ends in a commented-out ROLLBACK, and that block names
 * the very columns the migration adds — `drop column if exists
 * vip_override`. Read as code it says "109 drops vip_override, so it must
 * already exist", and the check then waves through the exact deploy it was
 * written to stop. Measured: that is what the first draft did.
 *
 * This is the SECOND checker on this project to read its own comments as
 * code. It is apparently the default mistake, so: strip first, always.
 */
function stripSql(sql) {
  let out = ""
  for (let i = 0; i < sql.length; i++) {
    if (sql.startsWith("--", i)) {
      while (i < sql.length && sql[i] !== "\n") { out += " "; i++ }
      out += "\n"
      continue
    }
    if (sql.startsWith("/*", i)) {
      const end = sql.indexOf("*/", i + 2)
      const stop = end < 0 ? sql.length : end + 2
      for (; i < stop; i++) out += sql[i] === "\n" ? "\n" : " "
      i--
      continue
    }
    out += sql[i]
  }
  return out
}

const MIGRATIONS = "supabase"
const STATE = "supabase/prod/production-state.txt"
const SRC = "src"
/** Below this, migrations are long applied and not inventoried. */
const FLOOR = 100

// ── what the repository believes ──────────────────────────────────────────
const state = new Map()
for (const line of readFileSync(STATE, "utf8").split("\n")) {
  const t = line.trim()
  if (!t || t.startsWith("#")) continue
  const m = /^(\d+)\s+(applied|pending)\b/.exec(t)
  if (!m) {
    console.error(`${STATE}: cannot read line: ${t}`)
    process.exit(1)
  }
  state.set(m[1], m[2])
}

// ── the migrations on disk ────────────────────────────────────────────────
const files = readdirSync(MIGRATIONS)
  .filter((f) => /^\d{3}-.*\.sql$/.test(f))
  .sort()

const undeclared = []
const pending = []
for (const f of files) {
  const n = f.slice(0, 3)
  if (Number(n) < FLOOR) continue
  const s = state.get(n)
  if (!s) { undeclared.push(f); continue }
  if (s === "pending") pending.push(f)
}

if (undeclared.length) {
  console.log(`${undeclared.length} migration(s) at or above ${FLOOR} are not in ${STATE}:\n`)
  for (const f of undeclared) console.log(`   ${f}`)
  console.log("")
  console.log("Add a line for each — `pending` until it has been applied to")
  console.log("production, then `applied <date>`. A migration nobody has")
  console.log("decided about is one that can ship ahead of its deploy.")
  process.exit(1)
}

// ── what a pending migration introduces ───────────────────────────────────
//
// Only identifiers that are NEW. A column re-mentioned by a later migration
// is not something production lacks.
const earlier = new Set()
for (const f of files) {
  if (pending.includes(f)) continue
  const sql = stripSql(readFileSync(join(MIGRATIONS, f), "utf8"))
  for (const m of sql.matchAll(/\badd column\s+(?:if not exists\s+)?([a-z_][a-z0-9_]*)/gi)) {
    earlier.add(m[1].toLowerCase())
  }
  for (const m of sql.matchAll(/\bcreate\s+(?:or replace\s+)?(?:temporary\s+)?(?:table|view)\s+(?:if not exists\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi)) {
    earlier.add(m[1].toLowerCase())
  }
  // FUNCTIONS. Production already has these, so a pending migration that
  // `create or replace`s one is redefining something, not introducing it —
  // and a screen may go on reading it. 121 replaces my_todos exactly so.
  for (const m of sql.matchAll(/\bcreate\s+(?:or replace\s+)?function\s+(?:public\.)?([a-z_][a-z0-9_]*)/gi)) {
    earlier.add(m[1].toLowerCase())
  }
  // Columns declared INSIDE a create-table body. Without these, a column
  // born with its table looks new to the first migration that touches it.
  for (const body of sql.matchAll(/\bcreate table[^(]*\(([\s\S]*?)\n\);/gi)) {
    for (const line of body[1].split("\n")) {
      const m = /^\s{2,}([a-z_][a-z0-9_]*)\s+\S/.exec(line)
      if (m && !/^(constraint|primary|unique|foreign|check)$/i.test(m[1])) {
        earlier.add(m[1].toLowerCase())
      }
    }
  }
}

/** Too common to match on without drowning in false positives. */
const tooGeneric = (id) => id.length < 6 || !id.includes("_")

const introduced = []
const skipped = []
for (const f of pending) {
  const sql = stripSql(readFileSync(join(MIGRATIONS, f), "utf8"))
  const ids = new Set()
  for (const m of sql.matchAll(/\badd column\s+(?:if not exists\s+)?([a-z_][a-z0-9_]*)/gi)) {
    ids.add(m[1].toLowerCase())
  }
  for (const m of sql.matchAll(/\bcreate\s+(?:or replace\s+)?(?:table|view)\s+(?:if not exists\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi)) {
    ids.add(m[1].toLowerCase())
  }
  // ── FUNCTIONS, and why they were missing ────────────────────────────────
  //
  // This guard was written after 109 shipped a build that read a column
  // production did not have. It matched columns, tables and views — and not
  // FUNCTIONS, which is most of what this system actually adds. Every
  // `.rpc()` on a brand-new function sailed through it.
  //
  // Measured on 121: `coverage_grid` is read by the Coverage tab and created
  // only there, and the check reported "nothing in src/ reads what they add".
  // Pushing on that green would have broken the tab on production in exactly
  // the way 109 broke Daily sales — PostgREST answers an unknown function
  // with an error, and the screen renders the failure.
  //
  // 118, 119 and 120 all added functions the app calls. They went out in the
  // right order by discipline, not because anything checked.
  for (const m of sql.matchAll(/\bcreate\s+(?:or replace\s+)?function\s+(?:public\.)?([a-z_][a-z0-9_]*)/gi)) {
    ids.add(m[1].toLowerCase())
  }
  // A column the migration DROPS and re-adds is a redefinition, not a new
  // column — production already has it. 109 does exactly this to `is_vip`
  // to change its generated expression, and the first draft reported it as
  // missing from production, which was wrong and would have blocked a push
  // for no reason.
  const redefined = new Set(
    [...sql.matchAll(/\bdrop column\s+(?:if exists\s+)?([a-z_][a-z0-9_]*)/gi)]
      .map((m) => m[1].toLowerCase()))

  for (const id of ids) {
    if (earlier.has(id)) continue
    if (redefined.has(id)) continue
    if (id.startsWith("_")) continue          // temp scratch tables
    if (tooGeneric(id)) { skipped.push({ f, id }); continue }
    introduced.push({ f, id })
  }
}

// ── does the app read any of them? ────────────────────────────────────────
function sources(dir) {
  const out = []
  for (const e of readdirSync(dir)) {
    const p = join(dir, e)
    if (statSync(p).isDirectory()) { out.push(...sources(p)); continue }
    // The generated types describe UAT and legitimately name everything.
    if (!/\.tsx?$/.test(e) || e === "supabase.ts") continue
    out.push(p)
  }
  return out
}

const hits = []
if (introduced.length) {
  for (const file of sources(SRC)) {
    const text = readFileSync(file, "utf8")
    for (const { f, id } of introduced) {
      if (!text.includes(id)) continue
      const line = text.slice(0, text.indexOf(id)).split("\n").length
      hits.push({ file, line, id, migration: f })
    }
  }
}

console.log(`Read ${STATE}: ${pending.length} pending, ` +
  `${state.size - pending.length} applied (floor ${FLOOR}).`)

if (hits.length) {
  console.log("")
  console.log(`${hits.length} place(s) read something production does not have yet:\n`)
  for (const h of hits) {
    console.log(`   ${h.file}:${h.line}  ${h.id}   (added by ${h.migration})`)
  }
  console.log("")
  console.log("Apply the migration to production FIRST, then move its line in")
  console.log(`${STATE} to \`applied <date>\`, then push.`)
  console.log("")
  console.log("Deploying first leaves the page reading a column that is not")
  console.log("there — which is not a slow page or a wrong figure, it is an")
  console.log("error on every load until somebody notices.")
  process.exit(1)
}

if (pending.length) {
  console.log("")
  console.log(`OK: ${pending.length} migration(s) pending, and nothing in src/ reads`)
  console.log("    what they add — so this deploy does not need them first:")
  for (const f of pending) console.log(`      ${f}`)
} else {
  console.log("")
  console.log("OK: production has every migration this repository knows about.")
}

if (skipped.length) {
  console.log("")
  console.log(`    ${skipped.length} identifier(s) too generic to match on, not checked:`)
  for (const s of skipped.slice(0, 8)) console.log(`      ${s.id} (${s.f})`)
  console.log("    A column called `name` would match half the codebase. Named")
  console.log("    here rather than silently ignored.")
}
