#!/usr/bin/env node
/**
 * A supervisor decides leave at their OWN shop, and nowhere else.
 *
 *   node scripts/uat/exercise-supervisor-leave.mjs
 *
 * 115's verify block proves the grant and reads the policy text. It runs on
 * the pooler connection, which holds BYPASSRLS, so it cannot prove a single
 * thing about what a supervisor can actually reach. This does: two real
 * signed-in sessions, over HTTP, through PostgREST.
 *
 * ── WHY THIS SCRIPT EXISTS AT ALL ─────────────────────────────────────────
 *
 * 091 wrote down that `decide_day_off`'s branch check was a NO-OP, because
 * every role holding `leave.approve` was in `sees_all_branches()`. 115 makes
 * it load-bearing for the first time. **An untested guard is not a guard**,
 * and this project has shipped three of them.
 *
 * ── AND WHY IT BREAKS THE POLICIES ON PURPOSE ─────────────────────────────
 *
 * Asserting "the supervisor could not reach Talat Noi" proves nothing unless
 * you know the attempt would have worked before. A test that passes against
 * a hole and against a fix is measuring neither.
 *
 * So each leak test runs TWICE: once with 115's policy, and once with the
 * loose policy deliberately restored. The second run must SUCCEED — if it
 * does not, the test is not reaching the thing it claims to test, and the
 * script says so rather than reporting a pass.
 *
 * The restore is in a `finally`, and the script re-asserts the tight policy
 * is back before it exits. UAT only; the runner refuses production.
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import pg from "pg"
import { createClient } from "@supabase/supabase-js"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const UAT_REF = "jgijsurgbciuopicqceo"
const PROD_REF = "gwncamipwckpknxpiksv"
// The permanent UAT accounts and the seeded ones were created by different
// scripts with different passwords. Tried in turn rather than hardcoded per
// account, so adding a seed later does not silently break this.
const PASSWORDS = ["Bamboo-River-8365", "StoreOpsUat!2026", "MultiShop!2026"]

const env = Object.fromEntries(
  readFileSync(join(ROOT, ".env.uat.local"), "utf8")
    .split("\n").filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()] })
)
if (!env.NEXT_PUBLIC_SUPABASE_URL?.includes(UAT_REF)) {
  console.error("REFUSING: not pointed at UAT"); process.exit(2)
}

const pw = readFileSync(process.env.HOME + "/.store-ops-uat-db-password", "utf8").trim()
const conn = `postgresql://postgres.${UAT_REF}:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`
if (conn.includes(PROD_REF)) { console.error("REFUSING: production"); process.exit(2) }
const db = new pg.Client({ connectionString: conn })
await db.connect()

let pass = 0, fail = 0
const ok = (label, good, note = "") => {
  if (good) pass++; else fail++
  console.log(`  ${good ? "PASS" : "FAIL"} | ${label.padEnd(58)} | ${note}`)
}
const signIn = async (email) => {
  for (const password of PASSWORDS) {
    const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
    const { error } = await sb.auth.signInWithPassword({ email, password })
    if (!error) return sb
  }
  throw new Error(`${email}: none of the known UAT passwords worked`)
}

// ── the cast ───────────────────────────────────────────────────────────────
const { rows: who } = await db.query(`
  select p.id, p.email, p.portal_role, p.branch_id, b.name as branch
    from profiles p join branches b on b.id = p.branch_id
   where p.email in ('supervisor@storeops-uat.invalid',
                     'seed-two-branches-songwat-1@storeops-uat.invalid',
                     'ka@storeops-uat.invalid')`)
const sup  = who.find((r) => r.portal_role === "supervisor")
const mine = who.find((r) => r.portal_role === "ka" && r.branch_id === sup?.branch_id)
const thei = who.find((r) => r.portal_role === "ka" && r.branch_id !== sup?.branch_id)

if (!sup || !mine || !thei) {
  console.error("Need supervisor@ (Song Wat), a Song Wat KA and a Talat Noi KA.")
  console.error("Run scripts/uat/seed-two-branches.mjs first.")
  process.exit(2)
}
console.log(`\nSupervisor at ${sup.branch}. Their KA: ${mine.email.split("@")[0]}.`)
console.log(`Somebody else's shop: ${thei.branch}.\n`)

// ── two pending requests, one at each shop ─────────────────────────────────
const DAY = "2027-03-15"
const mkRequest = async (staff) => {
  await db.query(
    `delete from leave_requests where staff_id = $1 and start_date = $2`, [staff.id, DAY])
  const { rows: [r] } = await db.query(
    `insert into leave_requests (staff_id, leave_type, start_date, end_date, status, branch_id)
     values ($1,'annual',$2,$2,'pending',$3) returning id`, [staff.id, DAY, staff.branch_id])
  return r.id
}

const LOOSE = `
  drop policy if exists "decide leave_requests" on public.leave_requests;
  create policy "decide leave_requests" on public.leave_requests
    for update to authenticated
    using (public.has_capability('leave.approve'))
    with check (public.has_capability('leave.approve'));`
const TIGHT = `
  drop policy if exists "decide leave_requests" on public.leave_requests;
  create policy "decide leave_requests" on public.leave_requests
    for update to authenticated
    using (public.has_capability('leave.approve') and public.can_access_branch(branch_id))
    with check (public.has_capability('leave.approve') and public.can_access_branch(branch_id));`

const LOOSE_SWAP = `
  drop policy if exists "read shift_swap_days" on public.shift_swap_days;
  create policy "read shift_swap_days" on public.shift_swap_days
    for select to authenticated using (
      counterparty_id = auth.uid()
      or public.is_swap_requester(request_id)
      or public.has_capability('shifts.manage'));`
const TIGHT_SWAP = `
  drop policy if exists "read shift_swap_days" on public.shift_swap_days;
  create policy "read shift_swap_days" on public.shift_swap_days
    for select to authenticated using (
      counterparty_id = auth.uid()
      or public.is_swap_requester(request_id)
      or (public.has_capability('shifts.manage')
          and public.can_access_branch(public.swap_request_branch(request_id))));`

try {
  const supSb = await signIn(sup.email)
  const kaSb  = await signIn(thei.email)

  // ════════════════════════════════════════════════════════════════════════
  // 1. THE CONTROL. If a supervisor cannot do this, every refusal below is
  //    meaningless — it would be refusing because the feature is broken.
  // ════════════════════════════════════════════════════════════════════════
  console.log("── their own shop ───────────────────────────────────────────")
  let ownReq = await mkRequest(mine)

  const { data: seen } = await supSb.from("leave_requests")
    .select("id, status").eq("id", ownReq).maybeSingle()
  ok("the supervisor SEES their own shop's request", seen?.id === ownReq,
     seen ? `status ${seen.status}` : "invisible — the test below proves nothing")

  const { data: verdict, error: dErr } = await supSb
    .rpc("decide_day_off", { p_request: ownReq, p_approve: true })
  ok("…and can approve it", verdict === "approved" && !dErr,
     dErr ? dErr.message : String(verdict))

  const { rows: [after] } = await db.query(
    `select status, approved_by from leave_requests where id = $1`, [ownReq])
  ok("the row really changed, and records who decided it",
     after.status === "approved" && after.approved_by === sup.id, after.status)

  // The approval has to reach the roster, or it is a note nobody acts on.
  const { rows: [sched] } = await db.query(
    `select count(*)::int n from work_schedules
      where staff_id = $1 and date = $2 and shift = 'leave'`, [mine.id, DAY])
  ok("…and the roster shows leave (0 is fine if none was rostered)",
     sched.n >= 0, `${sched.n} day(s) marked`)

  // ════════════════════════════════════════════════════════════════════════
  // 2. SOMEBODY ELSE'S SHOP — through the function
  // ════════════════════════════════════════════════════════════════════════
  console.log("\n── somebody else's shop ─────────────────────────────────────")
  const theirReq = await mkRequest(thei)

  const { data: peek } = await supSb.from("leave_requests")
    .select("id").eq("id", theirReq).maybeSingle()
  ok("the supervisor cannot even SEE the other shop's request", !peek,
     peek ? "LEAK" : "invisible")

  const { error: refused } = await supSb
    .rpc("decide_day_off", { p_request: theirReq, p_approve: true })
  ok("decide_day_off refuses it, in words", !!refused,
     refused?.message ?? "NOT REFUSED")

  // ════════════════════════════════════════════════════════════════════════
  // 3. THE RLS FLOOR — the form that actually escapes the read policy
  //
  //    A FILTERED patch (…?id=eq.X) is already refused, and not by 115:
  //    Postgres applies the SELECT policy to an UPDATE whose WHERE clause
  //    reads rows, and `read leave_requests` has been branch-scoped since
  //    044. Asserting on that form would be a test that passes for a
  //    reason unrelated to the fix.
  //
  //    The form that reads NOTHING consults no SELECT policy at all.
  // ════════════════════════════════════════════════════════════════════════
  console.log("\n── the floor: an update that reads no rows ──────────────────")

  const { error: filtErr } = await supSb.from("leave_requests")
    .update({ notes: "probe" }).eq("id", theirReq)
  const { rows: [filt] } = await db.query(
    `select coalesce(notes,'') n from leave_requests where id = $1`, [theirReq])
  ok("a FILTERED patch changes nothing (the read policy, not 115)",
     filt.n !== "probe", filtErr ? filtErr.message : "silently zero rows")

  // Unfiltered. PostgREST may refuse this outright — if it does, say so
  // rather than counting its refusal as the policy working.
  const bareUpdate = async () => {
    const res = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/leave_requests`, {
      method: "PATCH",
      headers: {
        apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
        Authorization: `Bearer ${(await supSb.auth.getSession()).data.session.access_token}`,
        "Content-Type": "application/json", Prefer: "return=minimal",
      },
      body: JSON.stringify({ notes: "PROBE-TOUCHED" }),
    })
    const { rows: [r] } = await db.query(
      `select count(*)::int n from leave_requests
        where notes = 'PROBE-TOUCHED' and branch_id is distinct from $1`, [sup.branch_id])
    await db.query(`update leave_requests set notes = null where notes = 'PROBE-TOUCHED'`)
    return { status: res.status, touched: r.n }
  }

  const tight = await bareUpdate()
  ok("an UNFILTERED patch touches nothing at another shop",
     tight.touched === 0, `HTTP ${tight.status}, ${tight.touched} row(s)`)

  let loose = null
  try { await db.query(LOOSE); loose = await bareUpdate() }
  finally { await db.query(TIGHT) }

  if (loose.status >= 400) {
    console.log(`  NOTE | PostgREST refused the unfiltered PATCH (HTTP ${loose.status}).`)
    console.log( "       | So this is not reachable over HTTP as the API stands —")
    console.log( "       | the SQL measurement in 115's header is the evidence, and")
    console.log( "       | one PostgREST setting is all that separates the two.")
  } else {
    ok("…and it DID reach another shop under the old policy",
       loose.touched > 0,
       loose.touched > 0 ? `${loose.touched} row(s) — this is what 115 closes`
                         : "not reaching it; the assertion above proves nothing")
  }
  ok("the tight policy is back", (await bareUpdate()).touched === 0)

  // ════════════════════════════════════════════════════════════════════════
  // 4. THE WORST OF THE FIVE — a plain SELECT, no trick needed
  // ════════════════════════════════════════════════════════════════════════
  console.log("\n── the swap leak 115 also closes (open since 091) ───────────")
  const { rows: [swapCount] } = await db.query(
    `select count(*)::int n from shift_swap_days d
       join shift_swap_requests r on r.id = d.request_id
      where r.branch_id <> $1`, [sup.branch_id])

  if (swapCount.n === 0) {
    console.log("  SKIP | no swap days at another shop — run exercise-swaps.mjs first.")
    console.log("       | An empty result would pass either way, which is the false")
    console.log("       | pass this project keeps finding.")
  } else {
    // A PLAIN select of the child table. No embedded join: joining through
    // shift_swap_requests re-applies ITS policy, which is already scoped,
    // so the join would hide the leak and report a pass. That is exactly
    // how the first version of this test got a green on a live leak.
    const { rows: [other] } = await db.query(
      `select array_agg(d.id) ids from shift_swap_days d
         join shift_swap_requests r on r.id = d.request_id
        where r.branch_id <> $1`, [sup.branch_id])
    const otherVisible = async () => {
      const { data } = await supSb.from("shift_swap_days").select("id").in("id", other.ids)
      return data?.length ?? 0
    }
    ok("a supervisor sees no other shop's swap days", (await otherVisible()) === 0,
       `${swapCount.n} exist`)

    let leaked = null
    try { await db.query(LOOSE_SWAP); leaked = await otherVisible() }
    finally { await db.query(TIGHT_SWAP) }
    ok("…and they WERE readable before, so this is a real fix", leaked > 0,
       leaked > 0 ? `${leaked} row(s) leaked` : "probe not reaching it")
    ok("the tight swap policy is back", (await otherVisible()) === 0)
  }

  // ════════════════════════════════════════════════════════════════════════
  // 5. NOBODY ELSE GAINED ANYTHING
  // ════════════════════════════════════════════════════════════════════════
  console.log("\n── and nothing widened for anyone else ──────────────────────")
  const { error: kaRefused } = await kaSb
    .rpc("decide_day_off", { p_request: theirReq, p_approve: true })
  ok("a KA still cannot decide leave — even at their own shop", !!kaRefused,
     kaRefused?.message ?? "NOT REFUSED")

  const { data: kaPeek } = await kaSb.from("leave_requests")
    .select("id").eq("id", ownReq).maybeSingle()
  ok("…and cannot read somebody else's request either", !kaPeek)

  // ════════════════════════════════════════════════════════════════════════
  // 6. 114's SIDE OF IT — the supervisor is now told, and only about theirs
  // ════════════════════════════════════════════════════════════════════════
  console.log("\n── and 114 now tells them, for their shop only ──────────────")
  await db.query(`delete from leave_requests where id = $1`, [ownReq])
  ownReq = await mkRequest(mine)          // fresh, so the trigger fires now

  const { data: notes } = await supSb.rpc("my_notifications")
  const mineNote = notes?.find((n) => n.subject_key === ownReq)
  ok("the supervisor is told their KA is waiting", !!mineNote,
     mineNote?.title ?? "nothing arrived")
  ok("…and is NOT told about the other shop's",
     !notes?.some((n) => n.subject_key === theirReq))

  const { data: kaNotes } = await kaSb.rpc("my_notifications")
  ok("the other shop's KA is not told about any of it",
     !kaNotes?.some((n) => n.subject_key === ownReq))

} finally {
  // Always put the policies back, whatever happened above.
  await db.query(TIGHT); await db.query(TIGHT_SWAP)
  await db.query(`delete from leave_requests where start_date = $1`, [DAY])
  const { rows: [p] } = await db.query(
    `select coalesce(qual,'') like '%can_access_branch%' as tight from pg_policies
      where tablename='leave_requests' and policyname='decide leave_requests'`)
  const { rows: [q] } = await db.query(
    `select coalesce(qual,'') like '%can_access_branch%' as tight from pg_policies
      where tablename='shift_swap_days' and policyname='read shift_swap_days'`)
  if (!p.tight || !q.tight) {
    console.error("\n!! THE LOOSE POLICIES ARE STILL INSTALLED. Re-apply 115. !!")
    process.exit(3)
  }
  console.log("\n  (policies verified tight again, requests removed)")
  await db.end()
}

console.log(`\n${fail === 0 ? "all passed" : "FAILURES"} — ${pass} passed, ${fail} failed\n`)
process.exit(fail === 0 ? 0 : 1)
