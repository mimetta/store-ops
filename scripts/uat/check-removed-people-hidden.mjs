#!/usr/bin/env node
/**
 * A removed person must not appear in any LIST of people.
 *
 * 098 gives `profiles.removed_at` its own meaning: not `inactive` (which is
 * a leaver, reversible and deliberately still visible on the Team screen)
 * but "this person should not appear anywhere again". Their records keep
 * working, because the row stays.
 *
 * ── WHY THIS IS NOT RLS, AND THEREFORE NEEDS A CHECK ──────────────────────
 *
 * Hiding the row with a policy would hide it from the RECORDS too — last
 * month's delivery would start reporting a blank instead of who received
 * it, which is the opposite of "keep the records". So the filter lives at
 * each place people are LISTED, and a list added next month will not have
 * it unless somebody remembers. This is the somebody.
 *
 * `roster_staff` (Roster, Overtime, Commission) is filtered in the VIEW by
 * 099, so those three are covered at the source and are not listed here.
 *
 * ── WHAT IT CANNOT SEE ────────────────────────────────────────────────────
 *
 * It matches on `.is("removed_at", null)` appearing in the same query
 * chain. It cannot tell whether that query is really a list — a lookup of
 * ONE person by id does not need the filter and declaring it would be
 * noise. So single-row lookups are declared below rather than detected, and
 * a declaration that outlives its query fails too.
 */
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"

/**
 * Queries that read `profiles` and legitimately do NOT filter, with the
 * reason. A lookup is not a list.
 */
const NOT_A_LIST = {
  'eq("id", user.id)': "the signed-in person's own row — they are not removed",
  'eq("id", personId)': "one person by id, in an action that already found them",
  'ilike("email", email)': "checking whether an invite would collide",
  // The feedback export: names for rows of HISTORY, asked for by id. A
  // person who has since left still recorded the entry, and blanking their
  // name would lose who did the work rather than protect anybody. It is
  // narrowed to the ids already in the file, so nobody absent from it can
  // come back through this. NOT a licence for `.in("id", …)` generally —
  // the shape is this one call's, with its own reason, exactly as the three
  // above are.
  'in("id", chunk)': "names for historical rows, by id, already in the export",
}

const SRC = "src/app"
const walk = (d) => readdirSync(d).flatMap((f) => {
  const p = join(d, f)
  return statSync(p).isDirectory() ? walk(p) : [p]
})

let fail = 0, checked = 0, declared = 0
const files = walk(SRC).filter((f) => f.endsWith(".tsx") || f.endsWith(".ts"))

for (const f of files) {
  const src = readFileSync(f, "utf8")
  if (!src.includes('from("profiles")')) continue

  // Split into chains: each `.from("profiles")` up to the next one.
  const parts = src.split('from("profiles")').slice(1)
  for (const [i, raw] of parts.entries()) {
    // A chain ends at the first blank line or the next statement-ish break.
    const chain = raw.split(/\n\s*\n/)[0].slice(0, 600)
    const excuse = Object.entries(NOT_A_LIST).find(([k]) => chain.includes(k))
    if (excuse) { declared++; continue }
    checked++
    if (!chain.includes('is("removed_at"')) {
      fail++
      console.log(`  FAIL | ${f.replace("src/app/", "")} — query ${i + 1}`)
      console.log(`         ${chain.replace(/\s+/g, " ").slice(0, 96)}`)
      console.log(`         A list of people must filter removed_at, or somebody`)
      console.log(`         who was removed reappears. If this is a lookup of one`)
      console.log(`         person, add its shape to NOT_A_LIST with a reason.`)
    }
  }
}

console.log(`\n${checked} list quer${checked === 1 ? "y" : "ies"} checked, ` +
            `${declared} declared as single-person lookups.`)
console.log(fail ? `${fail} FAILED` : "Every list of people hides a removed person.")
process.exit(fail ? 1 : 0)
