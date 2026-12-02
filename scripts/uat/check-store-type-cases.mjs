#!/usr/bin/env node
/**
 * A branch on `store_type` must say what it does with ALL FOUR values.
 *
 * ── THE FAILURE THIS PREVENTS ─────────────────────────────────────────────
 *
 * 111 gave `store_type` a third live value, `popup`. Everything that
 * branches on it was written when there were effectively two — own_store
 * and consignment — plus `office`, which is excluded everywhere.
 *
 * So a new `case when store_type = 'consignment' then … else …` reads
 * perfectly, passes every test, and **silently drops pop-ups** into the
 * else. Nothing errors. The figure is simply missing a shop, which is the
 * shape of defect this project has found four times in commission inputs
 * alone.
 *
 * ── THE RULE ──────────────────────────────────────────────────────────────
 *
 * Any place naming a `store_type` literal must either
 *
 *   · name ALL FOUR — own_store, consignment, popup, office — so the
 *     reader can see what happens to each, or
 *   · carry a marker saying which it leaves out and why:
 *
 *         -- store-type: <reason>          (SQL)
 *         // store-type: <reason>          (TypeScript)
 *
 * A NEGATED test — `store_type <> 'office'`, `not in (...)` — is
 * exhaustive by construction: a value nobody has invented yet is included
 * automatically, which is the safe direction. It still wants the marker,
 * because "everything except office" is a decision worth being able to
 * read, and because the next person may turn it into a positive list.
 *
 * ── WHAT IT CANNOT DO, SO IT IS NOT OVER-TRUSTED ──────────────────────────
 *
 *   · **In SQL, only function and view BODIES are checked.** A preflight
 *     that asserts "Song Wat is still own_store", or a verify block that
 *     counts the Shelf shops, names one value on purpose and decides
 *     nothing — requiring a marker there produced twenty-three of them in
 *     two migrations and buried the two that mattered. What selects shops
 *     for a figure is a function or a view, and that is what is read.
 *   · **Migrations below 100 are not inventoried.** They are history: 008
 *     and 012 branch on a `store_type` that had two live values when they
 *     were written, and marking fifty old files is archaeology that buys
 *     no safety. What matters is the CURRENT definition of each live
 *     object, and that was audited once against the catalogue — five
 *     functions and views read `store_type`, all five correct.
 *     `npm run probe:popup-commission` re-lists them from the database on
 *     demand, which is the only way to ask that question truthfully.
 *   · It reads `supabase/*.sql` and `src/`, not the live database. A
 *     function changed outside a migration is invisible — which this
 *     project already forbids, and `check:drift` is what catches.
 *   · It keys on the LITERALS, not on the column name. The first draft
 *     looked for `store_type` nearby and missed the most likely form of
 *     the bug entirely —
 *
 *         const bonusFor = (t: string) => t === "consignment" ? 0.5 : 1.0
 *
 *     never mentions the column, and that is exactly how somebody would
 *     write it. So any cluster of store_type VALUES is the signal, whatever
 *     the variable is called.
 *   · A value compared through a constant — `t === KIND.CONSIGNMENT` —
 *     is still invisible. Named rather than implied.
 *   · The marker is a comment. It proves somebody thought about it once,
 *     not that the thought is still right — the same bargain
 *     `-- rebuild-safe:` makes.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

const ALL = ["own_store", "consignment", "popup", "office"]
/** Migrations below this are history — see the note above. */
const SQL_FLOOR = 100

function files(dir, test) {
  const out = []
  for (const e of readdirSync(dir)) {
    const p = join(dir, e)
    if (statSync(p).isDirectory()) { out.push(...files(p, test)); continue }
    if (!test(e)) continue
    out.push(p)
  }
  return out
}

/** Comments blanked, newlines kept so line numbers hold. */
function strip(src, lineComment) {
  let out = ""
  for (let i = 0; i < src.length; i++) {
    if (src.startsWith(lineComment, i)) {
      while (i < src.length && src[i] !== "\n") { out += " "; i++ }
      out += "\n"; continue
    }
    if (src.startsWith("/*", i)) {
      const end = src.indexOf("*/", i + 2)
      const stop = end < 0 ? src.length : end + 2
      for (; i < stop; i++) out += src[i] === "\n" ? "\n" : " "
      i--; continue
    }
    out += src[i]
  }
  return out
}

const problems = []
const ok = []

/**
 * The parts of a .sql file that DECIDE something: function bodies and view
 * definitions. Everything else in a migration — preflights, verify blocks,
 * seeds — names values to assert about them, not to branch on them.
 */
function decidingParts(src) {
  const parts = []
  // create [or replace] function … $tag$ … $tag$
  for (const m of src.matchAll(/create\s+(or\s+replace\s+)?function[\s\S]*?(\$[a-z]*\$)([\s\S]*?)\2/gi)) {
    parts.push({ at: m.index + m[0].indexOf(m[3]), text: m[3] })
  }
  // create [or replace] view … as … ;
  for (const m of src.matchAll(/create\s+(or\s+replace\s+)?view[\s\S]*?\bas\b([\s\S]*?);/gi)) {
    parts.push({ at: m.index + m[0].indexOf(m[2]), text: m[2] })
  }
  return parts
}

function scan(file, lineComment, wholeFile = true) {
  const raw = readFileSync(file, "utf8")
  const src = strip(raw, lineComment)
  const lines = raw.split("\n")

  if (!wholeFile) {
    // Blank everything that is not a function or view body, so offsets —
    // and therefore line numbers — still hold.
    const keep = decidingParts(src)
    let masked = " ".repeat(src.length).split("")
    for (let i = 0; i < src.length; i++) if (src[i] === "\n") masked[i] = "\n"
    for (const p of keep) {
      for (let i = 0; i < p.text.length; i++) masked[p.at + i] = src[p.at + i]
    }
    return scanText(file, masked.join(""), lines)
  }
  return scanText(file, src, lines)
}

function scanText(file, src, lines) {

  // Every occurrence of a store_type VALUE, with the 200 characters around
  // it — enough for an `in ('a','b','c','d')` list, a `case when … then …
  // else`, or a ternary. Keyed on the values rather than the column name,
  // because the dangerous form never names the column.
  const valueRe = new RegExp(`['"](${ALL.join("|")})['"]`, "g")
  for (const m of src.matchAll(valueRe)) {
    const from = Math.max(0, m.index - 120)
    const after = src.slice(from, m.index + 200)
    const named = ALL.filter((v) => after.includes(`'${v}'`) || after.includes(`"${v}"`))

    const line = src.slice(0, m.index).split("\n").length
    // Skip a repeat on the same line — `in ('a','b')` matches once per
    // mention and would otherwise report the same site twice.
    if (problems.some((p) => p.file === file && p.line === line)) continue
    if (ok.some((p) => p.file === file && p.line === line)) continue

    const negated = /store_type\s*(<>|!=|not\s+in|!==)/i.test(after)
    const complete = ALL.every((v) => named.includes(v))

    const before = lines.slice(Math.max(0, line - 7), line - 1).join("\n")
    const marked = /(--|\/\/|\*)\s*store-type:/.test(before)

    if (complete || marked) {
      ok.push({ file, line, named, negated, marked, complete })
    } else {
      problems.push({ file, line, named, negated,
        missing: ALL.filter((v) => !named.includes(v)) })
    }
  }
}

for (const f of files("supabase", (e) => e.endsWith(".sql"))) {
  const n = /(\d{3})-/.exec(f.replace(/^.*\//, ""))
  if (n && Number(n[1]) < SQL_FLOOR) continue
  scan(f, "--", false)          // function and view bodies only
}
for (const f of files("src", (e) => /\.tsx?$/.test(e) && e !== "supabase.ts")) {
  scan(f, "//", true)           // all of it: a screen's filter decides too
}

console.log(`Checked store_type in src/ and in migrations from ${SQL_FLOOR}.`)
console.log(`  ${ok.length} branch(es) either name all four or say what they omit.`)

if (problems.length) {
  console.log("")
  console.log(`${problems.length} branch(es) name some store_type values and not others:\n`)
  for (const p of problems) {
    console.log(`   ${p.file}:${p.line}`)
    console.log(`        names:   ${p.named.join(", ")}`)
    console.log(`        missing: ${p.missing.join(", ")}${p.negated ? "   (negated — safe, but say so)" : ""}`)
  }
  console.log("")
  console.log("111 gave store_type a third live value, `popup`. A branch that")
  console.log("names consignment and not popup does not error — it silently")
  console.log("drops pop-up shops into the else, and the figure is just short")
  console.log("by a shop.")
  console.log("")
  console.log("Name all four, or say which you leave out and why:")
  console.log("    -- store-type: office never has sales, so it is excluded")
  console.log("    // store-type: …")
  process.exit(1)
}

console.log("")
console.log("OK: nothing branches on store_type without saying what it does")
console.log(`    with all of ${ALL.join(", ")}.`)
console.log("    Keyed on the VALUES, not the column name — `t === \"consignment\"`")
console.log("    never mentions store_type and is the likeliest form of the bug.")
console.log("    NOT checked: the live database (migrations are the source);")
console.log("    SQL outside a function or view body; migrations below 100;")
console.log("    and a value reached through a constant, like KIND.CONSIGNMENT.")
