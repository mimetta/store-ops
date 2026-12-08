#!/usr/bin/env node
/**
 * The five-minute path a trainee follows, walked as a trainee.
 *
 *   npm run build && PORT=3999 npm start &
 *   node scripts/uat/exercise-training-path.mjs
 *
 * Every screen in the Data Record and Customer sections, fetched as a real
 * Talat Noi KA through the same cookie the browser sends. A menu item that
 * refuses, 404s or shows an empty table is a trainee stuck in front of a
 * room, so each one is asked and the answer is read.
 *
 * And the boundary, as the same user: Song Wat's figures must not appear.
 */
import { readFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import pg from "pg"
import { createClient } from "@supabase/supabase-js"

const env = Object.fromEntries(readFileSync(".env.uat.local", "utf8").split("\n")
  .filter((l) => l.includes("=") && !l.startsWith("#"))
  .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()] }))
const BASE = process.env.BASE_URL ?? "http://localhost:3999"
const pw = readFileSync(process.env.HOME + "/.store-ops-uat-db-password", "utf8").trim()
const db = new pg.Client({ connectionString:
  `postgresql://postgres.jgijsurgbciuopicqceo:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres` })
await db.connect()

const { rows: [talat] } = await db.query(`select id from branches where name='Talat Noi'`)
const { rows: [songwat] } = await db.query(`select id from branches where name='Song Wat'`)

// ── THIS PROBE BUILDS ITS OWN TRAINEE ─────────────────────────────────────
//
// It used to require the training-session fixtures and a password read aloud
// in a room:
//
//     TRAINEE_PASSWORD=… node scripts/uat/exercise-training-path.mjs
//
// which meant it could only be run in the days around a training session, and
// the rest of the time it exited 1 with instructions. A probe nobody can run
// is a probe nobody runs — `seed-training-kas --remove` had never been
// executed once when it was finally tried, and died on its first statement.
//
// So it creates a trainee, uses it, and removes it, like every other probe
// here. The fixtures it genuinely needs are small and it makes those too: one
// published shift so the roster has something to show, and one training
// progress row so "has their own progress row to mark" is about this account
// rather than whoever the seed made.
//
// What it does NOT create is the shared reference data — the training session
// and the month's calendar events. Those belong to UAT, not to a probe, and a
// probe that seeded them would be asserting its own setup. Where they are
// absent the assertion says so rather than inventing them.
const TAG = "training-path-probe"
const TRAINEE = `${TAG}@storeops-uat.invalid`
// Generated per run and never written down. A probe password that lives in
// the repository is one anybody who reads the repository can sign in with.
const TRAINEE_PW = "Tp!" + randomBytes(18).toString("base64url")

/**
 * Remove everything this run created, in an order that works.
 *
 * `work_schedules` first and through 046's own door: the guard refuses to
 * move a published shift, and `app.roster_change_reason` is the sanctioned
 * way past it — transaction-local, scoped to this staff id, and the trigger
 * is never disabled. 059 made every key pointing at profiles RESTRICT, so a
 * trainee who owns a row cannot be deleted while that row exists; the
 * profile therefore goes LAST.
 */
async function removeTrainee() {
  const { rows } = await db.query(
    `select id from auth.users where email = $1`, [TRAINEE])
  if (!rows.length) return
  const id = rows[0].id
  await db.query("begin")
  await db.query(
    `select set_config('app.roster_change_reason',
       'training-path probe teardown', true)`)
  await db.query(`delete from work_schedules   where staff_id = $1`, [id])
  await db.query(`delete from training_progress where staff_id = $1`, [id])
  await db.query("commit")

  // Anything else pointing at this profile would block the delete with a
  // RESTRICT, and silently leaving the account behind is how UAT accumulates
  // probe users. Ask the catalogue rather than a list somebody remembered.
  const { rows: owners } = await db.query(`
    select c.conrelid::regclass::text as tbl, a.attname as col
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and c.confrelid = 'public.profiles'::regclass
       and array_length(c.conkey, 1) = 1`)
  const left = []
  for (const o of owners) {
    const { rows: [r] } = await db.query(
      `select count(*)::int n from ${o.tbl} where ${o.col} = $1`, [id])
    if (r.n > 0) left.push(`${o.tbl}.${o.col} (${r.n})`)
  }
  if (left.length) {
    console.error(`\nThe trainee still owns rows, so the account stays:`)
    for (const l of left) console.error(`   ${l}`)
    console.error("Delete those first, or add them to removeTrainee().")
    return
  }
  await db.query(`delete from profiles  where id = $1`, [id])
  await db.query(`delete from auth.users where id = $1`, [id])
}

await removeTrainee()   // a previous run that died before its teardown

const { rows: [tu] } = await db.query(
  `insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
     email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data,
     confirmation_token, recovery_token, email_change_token_new, email_change,
     email_change_token_current, phone_change, phone_change_token, reauthentication_token)
   values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated',
     'authenticated', $1, crypt($2, gen_salt('bf')), now(), now(), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, '','','','','','','','')
   returning id`, [TRAINEE, TRAINEE_PW])

// 071's trigger has already written the profile row, so this updates rather
// than inserts — check:probe-profiles requires an on-conflict clause on any
// insert into profiles in a file that creates auth users, and an UPDATE
// sidesteps the question honestly.
await db.query(
  `update profiles set portal_role = 'ka', full_name = 'Training Path Probe',
          branch_id = $2 where id = $1`, [tu.id, talat.id])

// One published shift, so "shows this trainee's own shifts" has something to
// find. Published, because an unpublished roster is invisible to a KA — which
// is the state the assertion would otherwise be measuring.
await db.query(
  `insert into work_schedules (staff_id, branch_id, date, shift, published_at,
                               published_by, created_by)
   values ($1, $2, public.business_today(), 'am', now(), $1, $1)
   on conflict (staff_id, date) do update set published_at = now()`, [tu.id, talat.id])

// One progress row, against whatever session UAT holds. If there is none the
// insert writes nothing and the assertion below reports the absence.
const { rowCount: progressRows } = await db.query(
  `insert into training_progress (staff_id, session_id, status, assigned_by)
   select $1, s.id, 'not_started', $1 from public.training_sessions s
    order by s.created_at limit 1`, [tu.id])

const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
const { data, error } = await sb.auth.signInWithPassword({
  email: TRAINEE, password: TRAINEE_PW })
if (error) {
  console.error("A trainee cannot sign in:", error.message)
  await removeTrainee(); await db.end(); process.exit(1)
}

const ref = env.NEXT_PUBLIC_SUPABASE_URL.match(/https:\/\/([a-z]+)\./)[1]
const cookie = `sb-${ref}-auth-token=base64-${Buffer.from(JSON.stringify(data.session)).toString("base64")}`
/**
 * The page's OWN content, without the chrome around it.
 *
 * Every locked nav item renders "Not open yet" — as a title attribute and as
 * a visible pill — in the sidebar of EVERY page. The refusal checks below
 * tested the whole document for that string, so they reported REFUSED for
 * every screen a trainee can perfectly well open: Import, Daily sales, Cash,
 * Sales by product, Bill by country and Customer feedback, six false
 * failures in one run.
 *
 * Nothing caught it because the probe could not run at all without the
 * training fixtures' password — a test that cannot be run is a test whose
 * failures nobody sees.
 *
 * `<main>` is where the page itself renders, so a refusal found in there is
 * the page refusing, and one found outside it is the sidebar doing its job.
 */
const mainOf = (body) => {
  const i = body.indexOf("<main")
  const j = body.lastIndexOf("</main>")
  return i >= 0 && j > i ? body.slice(i, j) : body
}
const get = async (p) => {
  const r = await fetch(BASE + p, { headers: { cookie }, redirect: "manual" })
  const body = r.status === 200 ? await r.text() : ""
  return { status: r.status, body, main: mainOf(body) }
}

let fail = 0
const ok = (what, cond, detail = "") => {
  console.log(`  ${cond ? "PASS" : "FAIL"} | ${what.padEnd(46)} | ${detail}`)
  cond ? 0 : fail++
}
/** A screen "works" when it loads AND does not refuse AND is not blank. */
const works = async (label, path, mustContain) => {
  const r = await get(path)
  const refused = r.main.includes("do not have access") || r.main.includes("Not open yet")
  const has = mustContain ? r.body.includes(mustContain) : true
  ok(label, r.status === 200 && !refused && has,
     r.status !== 200 ? `HTTP ${r.status}`
     : refused ? "REFUSED" : has ? "" : `missing "${mustContain}"`)
}

const OCT = `branch=${talat.id}&from=2026-10-01&to=2026-10-31`

console.log("\n── DATA RECORD, as a Talat Noi trainee ──")
await works("Import",                  "/sales/import", null)
await works("Daily sales",             `/records/sales?${OCT}`, "134,919.00")
// Daily bill folded into Daily sales (step 3b) — the bills are inside the
// day rows now, and /records/bills redirects here.
// Sales by payment method is RETIRED (step 3a). The figures it showed are
// still read by Cash, which reconciles a counted drawer against them.
await works("Cash reads the payment figures", "/pos-money", null)
await works("Sales by product",        `/records/products?${OCT}`, "134,918.50")
await works("Bill by country",         "/records/countries", "Bill by country")

console.log("\n── CUSTOMER ──")
await works("Customer feedback",   "/feedback", null)
// Membership & review was removed: new members come from the CRM, so a KA
// no longer keys either count. The table and its rows are kept.
// A redirect stub answers 307 and a browser follows it. Asserting a 200
// here tested the fetch option, not the journey — so follow it and check
// where it LANDS, which is the thing a trainee experiences.
{
  const r = await fetch(BASE + "/traffic", { headers: { cookie } })
  const landed = new URL(r.url).pathname
  const body = await r.text()
  ok("Traffic opens the Traffic page, not a redirect",
     r.status === 200 && landed === "/traffic", `HTTP ${r.status} at ${landed}`)
  // One place to key a thing. The combined form carried four cards, so
  // "Traffic" used to land on a page titled End of day with Bill by country
  // on it — two routes to the same keystroke and a title naming neither.
  ok("…titled Traffic, with Bill by country NOT on it",
     body.includes(">Traffic<") && !body.includes("Add country"),
     body.includes("Add country") ? "Bill by country is still on it" : "clean")
  ok("…and nothing on it says End of day", !body.includes("End of day"),
     body.includes("End of day") ? "the stale label is back" : "clean")
}

console.log("\n── MANAGEMENT: what a trainee may and may not see ──")
// Each of these is asked for CONTENT, not just a 200. A screen that opens
// empty is a trainee staring at nothing in front of a room, and "it
// loaded" would have passed.
const roster = await get("/shifts")
ok("Roster opens", roster.status === 200 && !roster.main.includes("do not have access"), "")
ok("…and shows this trainee's own shifts",
   /\bam\b|\bpm\b|Morning|Afternoon/i.test(roster.body), "a published month exists")
// "Edit roster" / "Shift times" are the manager-only controls that are
// ALWAYS rendered (ShiftsClient line 242, `isManager && tab === "roster"`).
//
// This used to look for "Publish", which renders only when there are
// unpublished DRAFT changes — `isManager && draftCount > 0`. With no draft
// it is absent for everyone, so the KA half passed without testing
// anything and the manager half failed against a working app. One wrong
// landmark, two wrong answers.
ok("…and offers NO edit control to a KA",
   !roster.main.includes("Edit roster") && !roster.main.includes("Shift times"),
   roster.main.includes("Edit roster") ? "EDIT CONTROL VISIBLE TO A KA" : "read-only")

// ── /training and /calendar render CLIENT-SIDE ─────────────────────────
//
// Both fetch after hydration, so the server HTML carries no rows and a
// raw fetch can never see them. Asserting on the HTML reported "no
// session visible" about a session the trainee can read perfectly well —
// the test was measuring the wrong artefact, which is the same mistake
// that made `build {sha}` look broken.
//
// So: the PAGE is checked for opening without refusal, and the DATA is
// checked through the same API the page uses, as the same signed-in
// trainee. Between them that is the claim. What neither can prove is
// that the component puts it on screen — only looking does that.
const training = await get("/training")
ok("Training opens", training.status === 200 && !training.main.includes("do not have access"), "")
// ── THREE OUTCOMES, because UAT may hold no session at all ─────────────
//
// This used to assert a session titled "Using Store Ops" — a row the
// training SEED created. With the seed gone the assertion would fail about
// the probe's own setup rather than about the trainee path, which is a
// false alarm, and a false alarm teaches people to ignore the output.
//
// What the probe can honestly make is the PROGRESS row (above), and only if
// a session exists to attach it to. So: no session is reported as absent,
// not as a failure; a session present is asserted readable by the trainee.
const { data: sess } = await sb.from("training_sessions").select("id, title")
if (!(sess ?? []).length) {
  console.log(`  ABSENT | ${"no training session on UAT to read".padEnd(46)} | reference data, not this probe's to create`)
} else {
  ok("…and the trainee can read a session", (sess ?? []).length > 0,
     `${sess.length} session(s)`)
  const { data: prog } = await sb.from("training_progress").select("id, status")
  ok("…and has their own progress row to mark",
     (prog ?? []).length === 1 && prog[0].status === "not_started",
     `${(prog ?? []).length} row(s), ${prog?.[0]?.status ?? "none"}`)
  // The control: the row above is the one THIS run made. If the insert wrote
  // nothing, "exactly one row" would still pass on somebody else's.
  ok("…control: this run created that row", progressRows === 1,
     `${progressRows} inserted`)
}

const cal = await get("/calendar")
ok("Calendar opens", cal.status === 200 && !cal.main.includes("do not have access"), "")
// `${month}-31` is not a date in a 30-day month, and PostgREST answered
// with an error I was not reading — so "0 events" was my query failing,
// not the calendar being empty. The first of NEXT month, exclusive, has
// no such edge.
const now = new Date()
const monthNow = now.toISOString().slice(0, 7)
const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
  .toISOString().slice(0, 10)
const { data: evs, error: evErr } = await sb.from("calendar_events")
  .select("title, event_type, start_date")
  .gte("start_date", `${monthNow}-01`).lt("start_date", nextMonth)
// `>= 4` counted the TRAINING SEED's events. With the seed gone the number
// is whatever UAT holds, and the claim worth making is that the trainee can
// READ them at all — an RLS question — not how many somebody seeded.
ok("…and the trainee can read this month's events",
   !evErr && (evs ?? []).length > 0,
   evErr ? `ERROR ${evErr.message}` : `${(evs ?? []).length} event(s)`)
ok("…one of them a public holiday",
   (evs ?? []).some((e) => e.event_type === "holiday"),
   (evs ?? []).filter((e) => e.event_type === "holiday").map((e) => e.start_date).join(", ") || "none")
const comm = await get("/commission")
ok("Commission is refused", comm.main.includes("do not have access") || comm.status !== 200,
   comm.status === 200 ? "rendered" : `HTTP ${comm.status}`)
const kap = await get("/kindness-assistant")
ok("Kindness Assistant is refused", kap.main.includes("do not have access"),
   kap.status === 200 && !kap.main.includes("do not have access") ? "RENDERED — pay may be visible" : "")

console.log("\n── the boundary: Song Wat is another shop ──")
const sw = await get(`/records/sales?branch=${songwat.id}&from=2026-09-01&to=2026-09-30`)
ok("a Talat Noi trainee sees no Song Wat money",
   !sw.body.includes("1,261,081") && !sw.body.includes("1261081"),
   sw.body.includes("1,261,081") ? "SONG WAT TOTAL VISIBLE" : "")

console.log("\n── closed sections still refuse ──")
for (const p of ["/count", "/stock", "/receiving"]) {
  const r = await get(p)
  ok(`${p} refuses`, r.main.includes("Not open yet"), r.main.includes("Not open yet") ? "" : `HTTP ${r.status}`)
}

await sb.auth.signOut()

// ── and the same three as a MANAGER, who should see more ────────────────
//
// THIS BLOCK NEVER RAN. It sat after `process.exit()`, so all four of its
// assertions were unreachable from the day they were written — the same
// built-but-unreachable shape as a DELETE endpoint with no button. Moved
// above the exit, where it executes.
console.log("\n── the same three as manager@ ──")
{
  const m = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  const { data: md, error: me } = await m.auth.signInWithPassword({
    email: process.env.MGR_EMAIL ?? "manager@storeops-uat.invalid",
    password: process.env.MGR_PASSWORD ?? "Bamboo-River-8365" })
  if (me) {
    console.log(`  SKIPPED | could not sign in as the manager (${me.message}).`)
    console.log(`          | MGR_EMAIL/MGR_PASSWORD to include the manager half.`)
  } else {
    const mc = `sb-${ref}-auth-token=base64-${Buffer.from(JSON.stringify(md.session)).toString("base64")}`
    const mget = async (p) => (await fetch(BASE + p, { headers: { cookie: mc } })).text()
    // Two separate claims, because they failed together and only one of
    // them is about the edit control.
    //
    // Asked with an explicit shop, so this tests whether a manager GETS the
    // edit control — not whether the default picked a shop that has one.
    const rb = await mget(`/shifts?branch=${talat.id}`)
    ok("a manager CAN edit the roster", /Edit roster|Shift times/.test(rb),
       /Edit roster/.test(rb) ? "" : "no edit control at a named shop")

    // And the default landing, which is a different question and currently
    // a real gap. 120 settled it: "Roster must not open on an empty shop…
    // for roles that see every shop, open on the shop with the most people
    // rostered this week, and never on a closed shop or one with nobody
    // there." When NOBODY is rostered anywhere this week — a quiet week, or
    // before a month's roster is published — "the most rostered this week"
    // has nothing to pick and it falls back to an empty shop, which is the
    // state that rule exists to prevent.
    // NOT asserted here, deliberately. This probe publishes a shift for its
    // own trainee TODAY, which gives roster_default_branch() a rostered week
    // to pick from — so an assertion about the default landing would be
    // measuring the probe's own fixture, and would pass whether or not the
    // app handles a week with nobody rostered anywhere.
    //
    // The gap is real and was seen before the fixture existed: with no shift
    // in the current week, a manager lands on "Nobody is assigned to this
    // shop yet", which is the state 120 said must never happen. It needs its
    // own probe, with no roster seeded, and is written up rather than
    // asserted falsely here.
    ok("a manager sees Commission", !(await mget("/commission")).includes("do not have access"), "")
    const ka = await mget("/kindness-assistant")
    ok("a manager sees the KA list", !ka.includes("do not have access"), "")
    ok("…with the pay-rate column", ka.includes("Pay rate"), ka.includes("Pay rate") ? "" : "column absent")
    await m.auth.signOut()
  }
}

// ── always, whatever happened above ───────────────────────────────────────
//
// In a finally-equivalent position rather than after the assertions: a probe
// that leaves its trainee behind on a failure is one that poisons the next
// run, and the next run is exactly when something has already gone wrong.
await removeTrainee()
await db.end()

console.log(`\n${fail === 0 ? "the whole trainee path works" : `${fail} FAILED`}`)
process.exit(fail === 0 ? 0 : 1)
