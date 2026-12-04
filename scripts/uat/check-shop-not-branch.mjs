#!/usr/bin/env node
/**
 * "Branch" is the database's word. "Shop" is the person's.
 *
 * Renamed everywhere a person reads it — menus, headings, pickers, column
 * titles, messages — and the DATABASE names are deliberately unchanged:
 * `branches`, `branch_id`, `can_access_branch`. Renaming those would be a
 * migration touching every policy, every function and kcp-portal too, for
 * a word nobody sees.
 *
 * That split only holds if nothing drifts back, and the obvious way it
 * drifts back is somebody writing a new screen with `<th>Branch</th>` in
 * it. So this reads the user-facing strings and fails on one.
 *
 * ── WHAT IT LOOKS AT, AND WHAT IT CANNOT ──────────────────────────────────
 *
 * JSX text between tags, and the value of a `placeholder`, `aria-label`,
 * `title` or `label` attribute. Not identifiers, not import paths, not
 * `.from("branches")`, not a comment — those are the database's word used
 * correctly.
 *
 * It also reads user-facing strings held in DATA — `label: "Branches"` in a
 * tabs array, a column list, the nav. That half was missing and the Settings
 * page rendered "Branches" as its heading for weeks with this check green;
 * it was found by looking at a screenshot. Keys are deliberately not matched
 * (`key: "branches"` is a lookup key, and renaming a key to fix a label is
 * the `services.name` mistake).
 *
 * It cannot see a label built at runtime (`${noun} not found`), and it
 * cannot see the database's own text: a `feedback_touchpoints.label` of
 * "Branch something" would render untouched. Named rather than implied.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

function files(dir) {
  const out = []
  for (const e of readdirSync(dir)) {
    const p = join(dir, e)
    if (statSync(p).isDirectory()) { out.push(...files(p)); continue }
    if (!/\.tsx?$/.test(e) || e === "supabase.ts") continue
    out.push(p)
  }
  return out
}

/** Comments are not what a person reads. The database's word is correct there. */
function stripComments(src) {
  let out = ""
  for (let i = 0; i < src.length; i++) {
    if (src.startsWith("//", i)) {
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

const WORD = /\bbranch(es)?\b/i
const hits = []

for (const file of files("src")) {
  const src = stripComments(readFileSync(file, "utf8"))
  const lineOf = (i) => src.slice(0, i).split("\n").length

  // JSX text between tags.
  //
  // `>…<` alone is far too naive for TSX: `useState<Branch[]>([])` and any
  // comparison put code between a `>` and a `<`, and the first draft
  // reported fourteen lines of JavaScript as user-facing prose. So a
  // candidate must look like PROSE — no code punctuation at all — and an
  // interpolation like {branch.name} renders a shop's NAME, not the word.
  const CODEY = /[={};()[\]$|&`<>+*/\\]/
  for (const m of src.matchAll(/>([^<>{}]{2,200})</g)) {
    const text = m[1].trim()
    if (!WORD.test(text)) continue
    if (CODEY.test(text)) continue
    if (!/^[A-Za-z]/.test(text)) continue
    hits.push({ file, line: lineOf(m.index), what: text.slice(0, 70) })
  }

  // Attributes a person reads.
  for (const m of src.matchAll(/\b(placeholder|aria-label|title|label)=\{?"([^"]{2,200})"/g)) {
    if (!WORD.test(m[2])) continue
    hits.push({ file, line: lineOf(m.index), what: `${m[1]}="${m[2].slice(0, 60)}"` })
  }

  // ── THE SAME WORDS, HELD IN DATA ────────────────────────────────────
  //
  // The attribute pass above matches `label="…"` — an equals sign, in JSX.
  // It could not see
  //
  //     { key: "branches", label: "Branches" }
  //
  // which is a COLON, in an array. The Settings page rendered "Branches" as
  // its heading for weeks with this check green, and it was found by
  // looking at a screenshot rather than by any test.
  //
  // That is not a stray case: it is how this codebase writes nav
  // (`nav-items.tsx`), tabs (`TABS`), and column headers. The check was
  // weakest exactly where the app is most consistent.
  //
  // Keys are deliberately NOT matched — `key: "branches"` is a lookup key
  // and must not be renamed to fix a label, which is the `services.name`
  // rule. Only the property names a person actually reads.
  for (const m of src.matchAll(
    /\b(label|title|heading|caption|name|text|placeholder|blurb|subtitle|description)\s*:\s*"([^"]{2,200})"/g,
  )) {
    if (!WORD.test(m[2])) continue
    hits.push({ file, line: lineOf(m.index), what: `${m[1]}: "${m[2].slice(0, 60)}"` })
  }
}

if (hits.length) {
  console.log(`${hits.length} user-facing use(s) of "branch":\n`)
  for (const h of hits) console.log(`   ${h.file}:${h.line}  ${h.what}`)
  console.log("")
  console.log('A person reads "Shop". "Branch" is the database\'s word and stays')
  console.log("in table names, columns and functions, where nobody sees it.")
  process.exit(1)
}

console.log('OK: nothing a person reads says "branch".')
console.log("    The database still does — branches, branch_id,")
console.log("    can_access_branch — and deliberately: renaming those is a")
console.log("    migration across every policy and kcp-portal too, for a")
console.log("    word nobody sees.")
