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
 * ── .rpc() IS COVERED TOO, BY DECLARATION ─────────────────────────────────
 *
 * The 1,000-row cap applies to a function's result exactly as it does to a
 * table read. This check cannot ask the database whether a function returns
 * a set — it runs offline — so every `.rpc()` name must appear in `RPC`
 * below with how it is bounded, and an undeclared one FAILS.
 *
 * Measured against the catalogue on 2026-12-02: of 30 distinct functions,
 * The breakdown below is COUNTED from the RPC map at the end of this file
 * rather than written here, because a hand-maintained tally goes stale: at
 * the time of writing 14 returned a scalar and 16 were declared `TABLE(...)`,
 * of which nine
 * are the plpgsql `return query select …` idiom and hand back exactly ONE
 * row. The remaining seven are bounded by people or shops. **None of the
 * 32 call sites can reach 1,000 rows today** — which is a fact about this
 * database and not a property of the code, so it is declared and checked
 * rather than remembered.
 *
 * ── WHAT THIS DOES NOT COVER, SO IT IS NOT TRUSTED TOO FAR ────────────────
 *
 *   · A declared `rpc` reason is a comment. If a function is changed to
 *     return more, nothing here notices — the same bargain every marker in
 *     this project makes.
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

/**
 * Every function reached by `.rpc()`, and how its result is bounded.
 * Verified against pg_proc on 2026-12-02; `returns a set` below means
 * `proretset`, and the reason says why that set is small.
 */
const RPC = {
  // ── 120: the roster across the shops somebody works at ───────────────
  //
  // Bounded in SQL: roster_grid REFUSES a range longer than two months, so
  // the ceiling is people-at-one-shop x 62 days. roster_default_branch
  // returns a single uuid; roster_people one row per person at a shop.
  roster_grid: "one row per person at this shop x day — 62 days max, refused beyond",
  roster_default_branch: "scalar — uuid",
  // Shops x days. Both halves are bounded: the function refuses a range over
  // 62 days, and the shop list is `active and has_staff`, which is 5 today and
  // cannot plausibly reach 16 (1000/62). A WEEK of to-dos reads 7 days.
  coverage_grid: "one row per staffed shop x day — 62 days max, refused beyond",
  // One row per shop this person may key for: 5 staffed shops today, and
  // bounded by how many shops the company has, not by anything a screen asks.
  my_keyin_shops: "one row per shop the person works at — 13 shops exist in total",
  remove_pos_money_record: "void — removes one row and logs it",
  log_activity: "scalar — the uuid of the one row it wrote",
  // 131. Shops x days, and the function REFUSES a range over 62 days — so
  // the ceiling is 13 shops x 62 = 806, under the cap and bounded in SQL
  // rather than by whoever calls it.
  delivery_board: "one row per shop x day — 62 days max, refused beyond",
  // 7 days across the shops ONE person works at, and refused beyond 31.
  deliveries_coming: "one row per shipment to this person's shops — 31 days max",
  request_shipment: "scalar — the uuid of the shipment it made",
  schedule_shipment: "void",
  dispatch_shipment: "void",
  check_in_shipment: "void",
  cancel_shipment: "void",
  required_request_document: "scalar — 'doi' or 'so'",

  // ── 118: a key-in page's own figures ─────────────────────────────────
  //
  // Bounded by `report_buckets`, which clamps to 60 WHATEVER is asked for —
  // in SQL, not in the caller, so a screen passing 5000 gets 60 rather than
  // a timeout. Proved over HTTP in exercise:key-in-reports, because a cap
  // written in a comment is not a cap.
  //
  // Bill by country, Cash and Key in the day take the same signature and
  // the same bound when they land.
  // All four take the same signature and the same bound. Listed separately
  // rather than as one entry, because a declaration that covers four things
  // is one somebody changes for one of them.
  traffic_report: "one row per bucket — 60 max, clamped in report_buckets",
  bills_report: "one row per bucket — 60 max, clamped in report_buckets",
  cash_report: "one row per bucket — 60 max, clamped in report_buckets",
  keyed_day_report: "one row per bucket — 60 max, clamped in report_buckets",

  // ── 114: the notification pair. BOTH are bounded in SQL, not here ────
  //
  // my_todos() generates its own rows rather than reading a table, so the
  // ceiling is arithmetic rather than a filter: at most 3 days (it clamps
  // to business_today() - 2, cut from 14 by 116) x the STAFFED shops in
  // my_branch_ids() x 6 item kinds, plus one row per outstanding delivery.
  // A KA at two shops tops out around 40. Both the clamp and the removal of
  // the old one are asserted by 116's verify block, so this declaration
  // cannot quietly stop being true.
  my_todos: "one row per staffed shop x day x item kind — 3 days max, see 116",
  // Ages out at 90 days for unread and 30 for read, INSIDE the function,
  // so the bound does not depend on a sweeper nobody has scheduled.
  my_notifications: "one row per event addressed to me — aged out at 90 days",

  // ── one value, no set at all ─────────────────────────────────────────
  approve_stock_adjustment: "scalar — uuid",
  business_today: "scalar — date",
  copy_roster_from_previous: "scalar — integer",
  decide_day_off: "scalar — text",
  discard_roster_draft: "scalar — integer",
  mark_not_worked: "scalar — text",
  next_transfer_reference: "scalar — text",
  open_count_for_today: "scalar — uuid",
  remove_person: "scalar — text",
  request_day_off: "scalar — integer",
  request_recount: "scalar — void",
  resolve_shortage: "scalar — void",
  set_delivery_status: "scalar — text",
  today_count_id: "scalar — uuid",

  // ── TABLE(...) but exactly one row: `return query select …` ──────────
  dashboard_availability: "one row — three booleans about today",
  import_sales_bills: "one row — the import's own summary",
  publish_roster: "one row — published and conflict counts",
  receive_delivery: "one row — what the check-in did",
  receive_transfer: "one row — what the receipt did",
  save_daily_entry: "one row — what the save did",
  save_keyed_sales_day: "one row — what the save did",
  schedule_delivery: "one row — the delivery it created",
  send_transfer: "one row — what the send did",

  // ── genuinely several rows, bounded by people or shops ───────────────
  commission_attendance: "one row per person per shop they earn at",
  commission_for_month: "one row per person paid that month",
  commission_inputs: "one row per active shop — 7",
  my_branch_ids: "one row per shop the CALLER works at — at most a few",
  person_footprint: "one row per column referencing profiles — about 62, fixed by the schema",
  roster_conflicts: "one row per conflict in one month at one shop",
  swap_candidates: "one row per person who could take the shift",
}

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

// ── .rpc() ────────────────────────────────────────────────────────────────
const undeclaredRpc = []
for (const r of rpcs) {
  if (!(r.name in RPC)) undeclaredRpc.push(r)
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

if (undeclaredRpc.length) {
  console.log(`${undeclaredRpc.length} .rpc() call(s) to an undeclared function:\n`)
  for (const r of undeclaredRpc) console.log(`   ${r.file}:${r.line}  ${r.name}()`)
  console.log("")
  console.log("Add each to RPC in this file, with how its result is bounded:")
  console.log("  scalar — <type>            returns one value")
  console.log("  one row — <what>           TABLE(...) but `return query select …`")
  console.log("  one row per <thing>        several rows, and what limits them")
  console.log("")
  console.log("The 1,000-row cap applies to a function's result exactly as it")
  console.log("does to a table read. A function nobody has thought about is one")
  console.log("that can quietly return 1,000 of something.")
  process.exit(1)
}

// COUNTED from the declarations, not written down. The previous version of
// these three lines said "14 scalar, 9 one row, 7 bounded" as literal text,
// and adding two functions made the sentence disagree with the number
// printed directly above it. A summary that has to be edited by hand is a
// summary that is eventually wrong — which is the same defect as a comment
// saying "~1,100 rows" above a read that caps at 1,000.
const kinds = Object.values(RPC)
const scalar = kinds.filter((d) => d.startsWith("scalar")).length
const oneRow = kinds.filter((d) => d.startsWith("one row —")).length
const sets   = kinds.length - scalar - oneRow

console.log("OK: every list read says how it is bounded.")
console.log(`    ${rpcs.length} .rpc() call(s) across ${kinds.length} function(s),`)
console.log("    each declared with how its result is bounded. None can reach")
console.log(`    1,000 rows: ${scalar} return a scalar, ${oneRow} return exactly one`)
console.log(`    row, and ${sets} are bounded by people, shops or days.`)

if (process.argv.includes("--rpc")) {
  console.log("")
  for (const r of rpcs) console.log(`  ${r.file}:${r.line}  ${r.name}()`)
}
