#!/usr/bin/env node
/**
 * Every list read in the app, and whether it can be cut short silently.
 *
 * ── WHY THIS EXISTS ───────────────────────────────────────────────────────
 *
 * **PostgREST caps a read at 1,000 rows and `.limit(n)` does not raise it.**
 * `db-max-rows` is a server setting; a request cannot ask for more. So a
 * read that returns exactly 1,000 rows has almost certainly been truncated,
 * and nothing errors, nothing warns, and the page renders a plausible
 * short answer.
 *
 * It has now bitten twice:
 *
 *   · the feedback API served a partial history to Port's dashboard
 *   · Daily bill showed 1,000 of Song Wat's 1,120 bills for a month, with
 *     its own "N bills, ฿total" header short by the difference, and its
 *     "showing the first 2,000" note unreachable because it triggered at
 *     2,000 and the ceiling was 1,000
 *
 * Twice is a pattern, so it becomes a rule.
 *
 * ── WHY A DECLARED LIST AND NOT 162 INLINE MARKERS ───────────────────────
 *
 * The first draft demanded a `rows:` comment on every list read and found
 * 162 of them. A rule that needs 162 comments is a rule nobody can review:
 * the reasons end up scattered, most of them say the same thing, and the
 * two that matter are lost among them.
 *
 * So the reasons live HERE, in one list, the way `check:cascades` keeps its
 * declarations — and the question each entry answers is the one that
 * decides the bug: **can this table reach 1,000 rows?** A table that cannot
 * is safe to read whole, for ever, and saying why once is better than
 * saying it sixteen times.
 *
 * A table NOT in the list is treated as able to grow, so a NEW table fails
 * the build until somebody decides which it is. That is the default this
 * check exists to have.
 *
 * ── THE RULE ──────────────────────────────────────────────────────────────
 *
 * Every read that can return a LIST must be one of:
 *
 *   paged    it loops `.range(from, to)` until the rows run out
 *   capped   it has an explicit `.limit(n)` AND the screen says so when the
 *            cap bites — the check can see the limit; only a person can see
 *            the sentence, which is why the marker names where it is
 *   bounded  the row count cannot reach 1,000 by the nature of the table —
 *            seven branches, nine roles, 199 nationalities
 *
 * declared with a marker on the statement:
 *
 *     // rows: bounded — seven branches
 *     // rows: paged
 *     // rows: capped — the card says "showing the first 50"
 *
 * A list read with no marker FAILS. The marker is a comment and cannot be
 * verified by machine; what it buys is the author being made to NOTICE,
 * which is the same bargain `-- rebuild-safe:` makes and for the same
 * reason.
 *
 * ── WHAT THIS DOES NOT COVER, SO IT IS NOT TRUSTED TOO FAR ────────────────
 *
 *   · `.rpc()` — a function returns what it returns, and the cap applies to
 *     those too. They are COUNTED and listed, not failed, because the fix
 *     for one is inside SQL and not expressible as a marker here.
 *   · reads built dynamically (a query assembled across `if` branches) are
 *     followed only as far as the chain goes textually.
 *   · a `.limit(1200)` is reported as capped at 1,200 and it will still
 *     only ever return 1,000. The number is not checked against the server
 *     cap, because the server cap is not knowable from here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

const ROOT = "src"
const SKIP = new Set(["supabase.ts"])

/** Every .ts/.tsx under src/, except the generated types. */
function files(dir) {
  const out = []
  for (const e of readdirSync(dir)) {
    const p = join(dir, e)
    if (statSync(p).isDirectory()) { out.push(...files(p)); continue }
    if (!/\.tsx?$/.test(e) || SKIP.has(e)) continue
    out.push(p)
  }
  return out
}

/** Consume a balanced (...) starting at `i` (which must be "("). */
function balanced(src, i) {
  let depth = 0
  for (let j = i; j < src.length; j++) {
    const c = src[j]
    if (c === '"' || c === "'" || c === "`") {
      const q = c
      j++
      while (j < src.length && src[j] !== q) { if (src[j] === "\\") j++; j++ }
      continue
    }
    if (c === "(") depth++
    else if (c === ")") { depth--; if (depth === 0) return j + 1 }
  }
  return -1
}

/** From a `.from(` at `i`, walk the whole chain and return its methods. */
function chain(src, i) {
  const methods = []
  let j = src.indexOf("(", i)
  j = balanced(src, j)
  if (j < 0) return { methods, end: i }
  for (;;) {
    let k = j
    while (k < src.length && /\s/.test(src[k])) k++
    if (src[k] !== ".") break
    const m = /^\.([A-Za-z_$][\w$]*)\s*\(/.exec(src.slice(k))
    if (!m) break
    const open = src.indexOf("(", k)
    const close = balanced(src, open)
    if (close < 0) break
    methods.push({ name: m[1], args: src.slice(open + 1, close - 1) })
    j = close
  }
  return { methods, end: j }
}

/**
 * Tables whose row count cannot reach 1,000, with the reason. Counts are
 * from UAT on 2026-12-02 and are evidence, not the rule — the rule is the
 * sentence after the dash.
 */
const BOUNDED = {
  branches: "one row per shop — 7, and a new shop is an event, not a transaction",
  warehouses: "one or two per shop — 22",
  profiles: "one per person employed — 14",
  roster_staff: "a view over profiles — one per person",
  nationalities: "the ISO country list — 201, and it is fixed",
  roles: "the role vocabulary",
  departments: "the department list",
  user_departments: "people x departments",
  company_settings: "feature flags — a handful",
  role_capabilities: "the permission matrix — 104, and 004 owns it",
  shift_templates: "a few named shifts per shop — 4",
  profile_branches: "people x their shops — at most a few per person",
  commission_branches: "who earns at which shop — one row per person per shop",
  suppliers: "the supplier list",
  countable_products: "the weekly count list, chosen by hand — 15",
  feedback_touchpoints: "the places vocabulary — 19",
  feedback_categories: "the feedback categories — 5",
  feedback_scents: "the scent list — 10",
  feedback_product_categories: "the product-category vocabulary — 14",
  delivery_difference_reasons: "the reason vocabulary — 5",
  branch_monthly_goals: "one per shop per month — 7 a month",
  bill_history_span: "one row, by construction",
  product_price_from_bills: "one row per product code — read only via .in()",
}

/**
 * Tables that CAN pass 1,000 given enough time, but only over a range no
 * screen asks for — one row per shop per day, or per parent. These are
 * accepted ONLY when the read carries a filter that bounds it, and the
 * check verifies that rather than taking the author's word: a date range
 * (`gte`/`lte`), or an `eq`/`in` on something that scopes it.
 *
 * The residual risk is stated rather than hidden: a date range of several
 * YEARS on one of these could still pass 1,000. Every screen that reads
 * them defaults to a month, and none offers a year.
 */
const SCOPED = {
  bill_nationalities: "one per shop per day per country",
  shop_traffic: "one per shop per day per country",
  daily_sales_value: "one per shop per day",
  pos_money_records: "one per shop per day",
  npd_daily_sales: "one per shop per day per new product",
  sales_daily_totals: "one per shop per day",
  branch_daily_metrics: "one per shop per day",
  calendar_events: "a handful per month",
  work_schedules: "one per person per day",
  leave_requests: "one per person per day off",
  overtime_with_cost: "one per person per overtime night",
  sales_postings: "one per shop per keyed day",
  sales_imports: "one per upload",
  sales_import_mappings: "one per shop",
  deliveries: "one per delivery",
  delivery_lines: "lines of one delivery",
  delivery_photos: "photos of one delivery",
  stock_discrepancies: "one per short line on one delivery",
  stock_counts: "one per count",
  stock_count_progress: "one per count",
  shift_swap_requests: "one per request",
  shift_swap_days: "days of one swap request",
  training_sessions: "one per session",
  training_progress: "one per person per session",
  fg_stock_withdrawals: "one per withdrawal",
  stock_adjustments: "one per adjustment",
  transfers: "one per transfer",
  transfer_lines: "lines of one transfer",
  membership_counts: "one per shop per day",
  pay_rates: "one per person per effective date",
  product_units: "the unit vocabulary",
  unmatched_sales_skus: "one per unknown code seen",
  erp_sync_runs: "one per sync; the feature is closed",
  erp_import_rows: "rows of one sync run; the feature is closed",
}

/** Filters that genuinely narrow a read. `select` and `order` do not. */
const SCOPING = new Set(["eq", "in", "gte", "lte", "gt", "lt", "match", "filter", "contains"])

const WRITES = new Set(["insert", "update", "upsert", "delete"])
const SINGLE = new Set(["single", "maybeSingle"])

let unmarked = 0
let marked = 0
let singles = 0
let writes = 0
const rpcs = []
const problems = []

/**
 * Blank out comments, keeping length and newlines so every offset still
 * maps to the right line. Found by this check reporting an example inside
 * its OWN helper's doc comment — a scanner that reads comments as code
 * will eventually report a line somebody wrote to explain the rule.
 */
function stripComments(src) {
  let out = ""
  for (let i = 0; i < src.length; i++) {
    const two = src.slice(i, i + 2)
    if (two === "//") {
      while (i < src.length && src[i] !== "\n") { out += " "; i++ }
      out += "\n"
      continue
    }
    if (two === "/*") {
      const end = src.indexOf("*/", i + 2)
      const stop = end < 0 ? src.length : end + 2
      for (; i < stop; i++) out += src[i] === "\n" ? "\n" : " "
      i--
      continue
    }
    out += src[i]
  }
  return out
}

for (const file of files(ROOT)) {
  const raw = readFileSync(file, "utf8")
  const src = stripComments(raw)

  for (const m of src.matchAll(/\.rpc\(\s*["'`]([^"'`]+)/g)) {
    rpcs.push({ file, name: m[1], line: src.slice(0, m.index).split("\n").length })
  }

  for (const m of src.matchAll(/\.from\(\s*["'`]([^"'`]+)["'`]/g)) {
    const table = m[1]
    const { methods } = chain(src, m.index)
    const names = new Set(methods.map((x) => x.name))

    if ([...names].some((n) => WRITES.has(n))) { writes++; continue }
    if ([...names].some((n) => SINGLE.has(n))) { singles++; continue }
    if (!names.has("select")) continue

    // `select(..., { head: true })` asks for a COUNT and returns no rows at
    // all, so the row cap cannot bite it.
    const sel = methods.find((x) => x.name === "select")
    if (sel && /head\s*:\s*true/.test(sel.args)) { singles++; continue }

    const line = src.slice(0, m.index).split("\n").length

    // The marker may sit on any of the six lines above the statement —
    // enough for a comment block, not enough to catch an unrelated one.
    const before = raw.split("\n").slice(Math.max(0, line - 7), line - 1).join("\n")
    const hasMarker = /\/\/\s*rows:/.test(before) || /\*\s*rows:/.test(before)

    if (hasMarker) { marked++; continue }

    // `.range(` alone is enough: it is the paged form and cannot be
    // written by accident.
    if (names.has("range")) { marked++; continue }

    // Declared as unable to reach the cap.
    if (table in BOUNDED) { marked++; continue }

    // Declared as bounded BY ITS FILTER — and the filter is checked for,
    // not assumed. A scoped table read with nothing narrowing it is the
    // whole table, which is the case this is meant to catch.
    if (table in SCOPED) {
      if ([...names].some((n) => SCOPING.has(n))) { marked++; continue }
      unmarked++
      problems.push({ file, line, table, limit: null, unscoped: true })
      continue
    }

    unmarked++
    problems.push({
      file, line, table,
      limit: methods.find((x) => x.name === "limit")?.args.trim() ?? null,
    })
  }
}

console.log(`Walked every .from(...) chain under ${ROOT}/.`)
console.log(`  ${writes} write(s), ${singles} single-row read(s) — not in scope.`)
console.log(`  ${marked} list read(s) declared.`)
console.log("")

if (problems.length) {
  console.log(`${problems.length} list read(s) with no \`rows:\` marker:\n`)
  for (const p of problems) {
    console.log(`  ${p.file}:${p.line}  ${p.table}` +
      (p.unscoped ? "  (SCOPED table read with NO filter — that is the whole table)"
       : p.limit ? `  (has .limit(${p.limit}) — say so with a marker)`
       : "  (NO LIMIT)"))
  }
  console.log("")
  console.log("Either add the table to BOUNDED in this file, with the reason")
  console.log("its row count cannot reach 1,000 — or mark the statement:")
  console.log("  // rows: bounded — <why it cannot reach 1,000>")
  console.log("  // rows: paged")
  console.log("  // rows: capped — <where the screen says the list is cut short>")
  console.log("")
  console.log("PostgREST stops at 1,000 rows and .limit() does not raise it.")
  console.log("A read that returns exactly 1,000 has probably been truncated,")
  console.log("and nothing will tell you.")
  process.exit(1)
}

console.log("OK: every list read says how it is bounded.")
console.log(`    ${rpcs.length} .rpc() call(s) are NOT covered — a function`)
console.log("    returns what it returns, and the 1,000 cap applies to those")
console.log("    too. Fixing one is SQL, not a marker. Listed by --rpc.")

if (process.argv.includes("--rpc")) {
  console.log("")
  for (const r of rpcs) console.log(`  ${r.file}:${r.line}  ${r.name}()`)
}
