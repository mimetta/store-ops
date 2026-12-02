#!/usr/bin/env node
/**
 * Does `production-state.txt` tell the truth?
 *
 *   PROD_DB_URL=… node scripts/prod/reconcile-production-state.mjs
 *
 * READ ONLY. It opens production, reads `migrations_applied`, and compares
 * it with what this repository believes. Any difference is a failure.
 *
 * ── WHY IT HAS TO EXIST ───────────────────────────────────────────────────
 *
 * `check:deploy-order` refuses a push whose code reads a column production
 * does not have. It works out "does not have" from
 * `supabase/prod/production-state.txt` — a file maintained BY HAND, because
 * the machine that runs the push has no production credentials.
 *
 * A hand-maintained file is a belief, and a belief that nothing checks is
 * the thing this project has been bitten by repeatedly: a brief written
 * from UAT's state describing a leak production did not have; `030a`
 * reading as an unexplained deletion; four migrations assumed to have
 * bypassed a script they predated. **`migrations_applied` is the record of
 * what RAN. This file is a belief. They have to be made to agree, by
 * somebody who can reach both.**
 *
 * Run it before each session's migrations, so the guard that refuses a bad
 * push is itself known to be reading something true.
 *
 * ── WHAT COUNTS AS A DIFFERENCE ───────────────────────────────────────────
 *
 *   said applied, never ran     the dangerous one — the push guard is
 *                               switched off for that migration and will
 *                               wave through the deploy it exists to stop
 *   said pending, has run       harmless to production, but it blocks
 *                               pushes for no reason and teaches people to
 *                               ignore the check
 *   ran, not in the file        a migration applied from another checkout,
 *                               or a line someone deleted
 *   on disk, in neither         caught by check:deploy-order already; named
 *                               here too, because this is the script that
 *                               gets run before a session
 *
 * ── WHAT IT DOES NOT CHECK ────────────────────────────────────────────────
 *
 * Whether the TEXT that ran is the text on disk now. That is
 * `what-has-run --stale`, which compares the recorded sha, and it is a
 * different question with a different answer — a migration can have run
 * truthfully and still have been edited since.
 *
 * Nor does it look below the floor. Those are long applied and
 * `production-state.txt` deliberately does not inventory them.
 */
import { readFileSync, existsSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import pg from "pg"

const STATE = "supabase/prod/production-state.txt"
const MIGRATIONS = "supabase"
const FLOOR = 100
const PROD_REF = "gwncamipwckpknxpiksv"

const urlFile = join(homedir(), ".store-ops-prod-db-url")
const url = process.env.PROD_DB_URL
  ?? (existsSync(urlFile) ? readFileSync(urlFile, "utf8").trim() : null)
if (!url) {
  console.error("No connection string. Set PROD_DB_URL or ~/.store-ops-prod-db-url")
  process.exit(2)
}

// Reconciling UAT with a file about PRODUCTION would pass and mean nothing.
// Same guard check:drift carries, and for the same reason.
if (!url.includes(PROD_REF)) {
  console.error("REFUSING: that connection string does not name the production")
  console.error("project. Comparing production-state.txt against anything else")
  console.error("would report agreement that is about the wrong database.")
  process.exit(2)
}

// ── what the repository believes ──────────────────────────────────────────
const believed = new Map()
for (const line of readFileSync(STATE, "utf8").split("\n")) {
  const t = line.trim()
  if (!t || t.startsWith("#")) continue
  const m = /^(\d+)\s+(applied|pending)\b/.exec(t)
  if (!m) { console.error(`${STATE}: cannot read line: ${t}`); process.exit(2) }
  believed.set(m[1], m[2])
}

const onDisk = new Set(
  readdirSync(MIGRATIONS)
    .filter((f) => /^\d{3}-.*\.sql$/.test(f))
    .map((f) => f.slice(0, 3))
    .filter((n) => Number(n) >= FLOOR))

// ── what production actually ran ──────────────────────────────────────────
const db = new pg.Client({ connectionString: url })
await db.connect()

if (!(await db.query(
  `select to_regclass('public.migrations_applied') is not null as ok`)).rows[0].ok) {
  console.error("migrations_applied does not exist here — 083 has not been applied.")
  console.error("Until it is, every question about what ran is an inference,")
  console.error("and this script would be comparing a belief with a guess.")
  await db.end()
  process.exit(1)
}

// The date is formatted HERE, in Bangkok, and comes back as text.
//
// `String(date).slice(0, 10)` gives "Mon Nov 30", and `toISOString()` gives
// the UTC day — which for a migration applied in the Bangkok evening is the
// day before. 095 lost an afternoon to exactly that: five rows stored as
// midnight Bangkok on the 24th read back as the 23rd, and the verify block
// reported them all as wrongly dated. Business day is Bangkok, including
// when the subject is a migration.
const { rows } = await db.query(
  `select filename,
          to_char(min(applied_at) at time zone 'Asia/Bangkok', 'YYYY-MM-DD') as first_applied,
          min(applied_at) as first_raw,
          count(*) as runs
     from migrations_applied
    group by filename
    order by filename`)
await db.end()

const ran = new Map()
for (const r of rows) {
  const m = /^(\d{3})-/.exec(r.filename.replace(/^.*\//, ""))
  if (!m) continue
  if (Number(m[1]) < FLOOR) continue
  // A migration applied more than once keeps its FIRST date: that is when
  // production got it, which is what the file records.
  const prev = ran.get(m[1])
  if (!prev || r.first_raw < prev.raw) {
    ran.set(m[1], { at: r.first_applied, raw: r.first_raw, runs: Number(r.runs) })
  }
}

// ── compare ───────────────────────────────────────────────────────────────
const problems = []
const numbers = new Set([...believed.keys(), ...ran.keys(), ...onDisk])

for (const n of [...numbers].sort()) {
  const say = believed.get(n)
  const did = ran.get(n)

  if (say === "applied" && !did) {
    problems.push({ n, kind: "SAID APPLIED, NEVER RAN", detail:
      "the push guard is switched off for this one — it will wave through a " +
      "deploy that reads what production does not have" })
  } else if (say === "pending" && did) {
    problems.push({ n, kind: "SAID PENDING, HAS RUN", detail:
      `applied ${did.at} — blocks pushes for no reason` })
  } else if (!say && did) {
    problems.push({ n, kind: "RAN, NOT IN THE FILE", detail:
      `applied ${did.at} — add the line` })
  } else if (!say && onDisk.has(n)) {
    problems.push({ n, kind: "ON DISK, IN NEITHER", detail:
      "written but never declared and never run" })
  }
}

console.log(`${STATE}: ${believed.size} declared (floor ${FLOOR}).`)
console.log(`production: ${ran.size} migration(s) recorded at or above the floor.`)
console.log("")

if (problems.length) {
  console.log(`${problems.length} difference(s):\n`)
  for (const p of problems) {
    console.log(`   ${p.n}  ${p.kind}`)
    console.log(`        ${p.detail}`)
  }
  console.log("")
  console.log("Fix the FILE where production is right, or apply the migration")
  console.log("where the file is right. production-state.txt is a belief;")
  console.log("migrations_applied is the record of what ran.")
  process.exit(1)
}

console.log("OK: every migration at or above the floor is where the file says.")
for (const n of [...ran.keys()].sort()) {
  const d = ran.get(n)
  console.log(`   ${n}  applied ${d.at}` +
    (d.runs > 1 ? `  (${d.runs} runs)` : ""))
}
console.log("")
console.log("This says what RAN, not whether the text on disk still matches.")
console.log("For that: PROD_DB_URL=… npm run what-has-run -- --stale")
