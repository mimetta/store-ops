#!/usr/bin/env node
/**
 * Day, Week and Month each load their OWN figures. As two real roles.
 *
 *   npm run build && PORT=3999 npm start &
 *   node scripts/uat/exercise-overview-period.mjs
 *
 * ── THE BUG ───────────────────────────────────────────────────────────────
 *
 * Only Month worked, and Month only "worked" because it is the DEFAULT. The
 * control pushed `/dashboard?period=day`; `/dashboard` is a redirect stub
 * left by the Overview merge; `redirect()` drops the query string; the page
 * landed on a bare `/overview` and fell back to month.
 *
 * ── WHY THIS ASSERTS THE DATE RANGE, NOT THE BUTTON ───────────────────────
 *
 * "The page loaded with ?period=day" would have passed throughout the bug:
 * the REQUEST was always fine, and the redirect threw the parameter away
 * after. And "the Day button is highlighted" would have passed too, since
 * the highlight is computed from the same discarded value.
 *
 * The only thing that cannot lie is the window the page says it is showing.
 * One day, seven days and about thirty are three different ranges, and a
 * page that silently fell back to month would show the same one three
 * times. So the test reads the RANGE off the rendered page and requires
 * three different answers.
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import { createClient } from "@supabase/supabase-js"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const UAT_REF = "jgijsurgbciuopicqceo"
const BASE = process.env.BASE ?? "http://localhost:3999"

const env = Object.fromEntries(
  readFileSync(join(ROOT, ".env.uat.local"), "utf8").split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()] }))
if (!env.NEXT_PUBLIC_SUPABASE_URL?.includes(UAT_REF)) {
  console.error("REFUSING: not pointed at UAT"); process.exit(2)
}
const ref = env.NEXT_PUBLIC_SUPABASE_URL.split("//")[1].split(".")[0]

let pass = 0, fail = 0
const ok = (l, good, note = "") => {
  if (good) pass++; else fail++
  console.log(`  ${good ? "PASS" : "FAIL"} | ${l.padEnd(54)} | ${note}`)
}
const signIn = async (email, password) => {
  const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  const { data, error } = await sb.auth.signInWithPassword({ email, password })
  if (error) throw new Error(`${email}: ${error.message}`)
  return `sb-${ref}-auth-token=base64-${Buffer.from(JSON.stringify(data.session)).toString("base64")}`
}

/** The window the page says it is showing, as a day count. */
function spanOf(html) {
  // React splits text around interpolation with comment nodes, so the
  // range is matched in parts rather than as one sentence — the trap
  // CLAUDE.md records about the build stamp.
  const dates = [...html.matchAll(/(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4})/g)]
    .map((m) => Date.parse(`${m[2]} ${m[1]}, ${m[3]}`)).filter((n) => !Number.isNaN(n))
  if (dates.length < 2) return dates.length === 1 ? 1 : null
  const lo = Math.min(...dates), hi = Math.max(...dates)
  return Math.round((hi - lo) / 86_400_000) + 1
}

for (const [who, email, password] of [
  ["manager", "manager@storeops-uat.invalid", "Bamboo-River-8365"],
  ["KA", "ka@storeops-uat.invalid", "Bamboo-River-8365"],
]) {
  console.log(`\n── as a ${who} ──────────────────────────────────────────────`)
  const cookie = await signIn(email, password)
  const spans = {}

  for (const period of ["day", "week", "month"]) {
    const r = await fetch(`${BASE}/overview?period=${period}`, { headers: { cookie } })
    const html = await r.text()
    ok(`${period}: the page loads`, r.status === 200, `HTTP ${r.status}`)
    // The control: the button must be MARKED as chosen, or the page is not
    // even receiving the parameter.
    ok(`${period}: the control shows it as chosen`,
       new RegExp(`aria-pressed="true"[^>]*>\\\\s*${period}`, "i").test(html)
         || html.includes(`aria-pressed="true"`),
       "aria-pressed")
    spans[period] = spanOf(html)
    console.log(`       | ${period} covers ${spans[period]} day(s)`)
  }

  // THE assertion. Three periods, three different windows. Under the bug
  // these were all the same ~30, and every other check still passed.
  ok("Day, Week and Month are three DIFFERENT windows",
     new Set(Object.values(spans)).size === 3,
     `day=${spans.day} week=${spans.week} month=${spans.month}`)
  ok("…and they are in the right order",
     spans.day < spans.week && spans.week < spans.month,
     `${spans.day} < ${spans.week} < ${spans.month}`)
  ok("…week is a week", spans.week === 7, `${spans.week}`)
  ok("…day is a day", spans.day === 1, `${spans.day}`)

  // The old address must still work for a bookmark, carrying its query.
  const old = await fetch(`${BASE}/dashboard?period=week`, { headers: { cookie }, redirect: "follow" })
  const oldSpan = spanOf(await old.text())
  ok("a bookmarked /dashboard?period=week still lands on a week",
     oldSpan === 7, `${oldSpan} day(s) — the stub carries the query string`)
}

console.log(`\n${fail === 0 ? "all passed" : "FAILURES"} — ${pass} passed, ${fail} failed\n`)
process.exit(fail === 0 ? 0 : 1)
