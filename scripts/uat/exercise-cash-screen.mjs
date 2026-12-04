#!/usr/bin/env node
/**
 * Cash: key at one shop, switch, key at the other — as a real signed-in KA.
 *
 *   npm run build && PORT=3999 npm start &
 *   node scripts/uat/exercise-cash-screen.mjs [http://127.0.0.1:3999]
 *
 * ── WHAT WENT WRONG, AND WHY A PROBE ─────────────────────────────────────
 *
 * A KA keyed a day's cash against Central Chiang Mai — a pop-up nobody
 * works at — because the picker offered every active shop in the company
 * and defaulted to the first ALPHABETICALLY. Then the form appeared to
 * vanish after switching shop.
 *
 * Three separate defects sat behind that, and not one of them is visible to
 * a test that reads source or runs on the owner connection:
 *
 *   · the picker was `select * from branches where active` — no filter for
 *     staffing, store type, open period, or whether the shop is YOURS
 *   · `loadData` had no catch, and `setLoading(false)` sat at the end of the
 *     happy path, so anything that threw left the page showing a topbar and
 *     nothing else — a picker, a date, and a greyed Save
 *   · `cash_report` read `pos_money_records.pay_cash`, which is `DEFAULT 0`
 *     and which nothing writes, so a day with no imported bill file
 *     reconciled against a till that had supposedly taken ฿0
 *
 * The last one is the reason this script seeds. "POS said unknown" cannot
 * be asserted on a database where every counted day happens to have a bill
 * file — the assertion passes without ever reaching the branch it is about,
 * which is the failure mode this project keeps shipping.
 */
import { readFileSync } from "node:fs"
import { createClient } from "@supabase/supabase-js"
import pg from "pg"

const BASE = process.argv[2] ?? "http://127.0.0.1:3999"
const env = Object.fromEntries(
  readFileSync(".env.local", "utf8").split("\n")
    .filter((l) => l.includes("=") && !l.trim().startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]))

const REF = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0]
if (REF === "gwncamipwckpknxpiksv") {
  console.error("REFUSING: .env.local points at production")
  process.exit(2)
}

const pw = readFileSync(process.env.HOME + "/.store-ops-uat-db-password", "utf8").trim()
const db = new pg.Client({ connectionString:
  `postgresql://postgres.${REF}:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres` })
await db.connect()

let failed = 0
const check = (ok, what, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"} | ${what.padEnd(60)}${detail ? " | " + detail : ""}`)
  if (!ok) failed++
}

// A real multi-shop KA — the shape production has had since 1 December.
const KA = "multishop-ink@storeops-uat.invalid"
const KA_PASSWORD = "MultiShop!2026"

const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
const { data: signIn, error: signInError } =
  await sb.auth.signInWithPassword({ email: KA, password: KA_PASSWORD })
if (signInError) {
  console.error(`cannot sign in as ${KA}: ${signInError.message}`)
  console.error("run `npm run seed:multi-shop` first")
  process.exit(2)
}
const kaId = signIn.user.id

const created = []          // every row this script writes, by id
async function cleanup() {
  for (const id of created) {
    await db.query("delete from pos_money_records where id = $1", [id])
  }
  await db.query(
    "delete from activity_logs where module = 'pos_money' and user_id = $1", [kaId])
}

try {
  // ── 1. what the picker offers ──────────────────────────────────────────
  console.log("\nThe picker, as a KA who works at three shops")

  const { data: offered } = await sb.rpc("my_keyin_shops")
  const names = (offered ?? []).map((b) => b.name)
  check(names.length > 0, "the KA is offered shops at all", names.join(", "))
  check(!names.includes("Central Chiang Mai"),
    "Central Chiang Mai — a pop-up with nobody in it — is NOT offered")

  const { count: allShops } = await sb.from("branches")
    .select("id", { count: "exact", head: true })
    .eq("active", true).in("store_type", ["own_store", "consignment", "popup"])
  // The control: "offers nothing unwanted" is also true of a broken picker
  // that offers nothing at all, and of one that offers everything if the
  // company happens to own only shops this person works at.
  check(allShops > names.length,
    "control: the company HAS shops this filters out",
    `${allShops} active shops, ${names.length} offered`)

  const { data: staffed } = await sb.from("branches")
    .select("name, has_staff").in("name", names)
  check((staffed ?? []).every((b) => b.has_staff),
    "every shop offered has somebody there")

  // ── 2. key, switch, key — the thing that broke ─────────────────────────
  console.log("\nKeying at one shop, switching, keying at the other")

  const [shopA, shopB] = offered.slice(0, 2)
  check(!!shopA && !!shopB, "the KA has two shops to move between",
    `${shopA?.name} → ${shopB?.name}`)

  const today = (await db.query("select business_today() as d")).rows[0].d
  const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString().slice(0, 10)
  const day = iso(today)

  async function keyCash(shop, note) {
    // Exactly what the screen sends: branch, date, recorder, denominations.
    const { data, error } = await sb.from("pos_money_records").upsert({
      branch_id: shop.id, recorded_by: kaId, record_date: day,
      denom_1000: 1, denom_500: 2, denom_100: 3,
    }, { onConflict: "branch_id,record_date" }).select("id, total_amount").single()
    check(!error, `${note}: the count saves at ${shop.name}`,
      error ? error.message : `฿${data.total_amount}`)
    if (data?.id && !created.includes(data.id)) created.push(data.id)
    return data
  }

  const a = await keyCash(shopA, "first shop")
  const b = await keyCash(shopB, "after switching")

  // THE POINT. Both rows exist, against the right shops, at the same time —
  // which is what "switch and key again" has to mean.
  const { data: both } = await sb.from("pos_money_records")
    .select("branch_id, total_amount")
    .in("branch_id", [shopA.id, shopB.id]).eq("record_date", day)
  check((both ?? []).length === 2,
    "both shops hold their own count for the day",
    `${(both ?? []).length} row(s)`)
  check(a?.total_amount === b?.total_amount && a?.id !== b?.id,
    "…and they are two separate records, not one that moved")

  // ── WHAT FETCH CAN AND CANNOT SEE HERE ─────────────────────────────────
  //
  // /pos-money is a client component: `loading` starts true, `branches`
  // starts empty, so the server HTML is the pre-hydration shell and holds
  // neither the denomination fields nor the picker's options.
  //
  // The first draft asserted `html.includes("Denomination Count")` and
  // FAILED against a page that works, and asserted `!html.includes("Central
  // Chiang Mai")` and PASSED — because the shell's picker is empty. One
  // false failure and one false pass from the same mistake: testing the
  // wrong artifact.
  //
  // Nor does it hold "POS Money": the page returns `Loading…` until the
  // profile arrives, so even the topbar is post-hydration. That was the
  // second wrong artifact in a row, and the lesson is the same one twice.
  //
  // So this asserts what the request genuinely establishes — the route
  // answers this KA rather than bouncing them to sign in — and the picker's
  // contents are proven above, against my_keyin_shops() itself, which is
  // where the filtering actually lives.
  const cookie = `sb-${REF}-auth-token=base64-${
    Buffer.from(JSON.stringify(signIn.session)).toString("base64")}`
  const page = await fetch(`${BASE}/pos-money`, { headers: { cookie } })
  const html = await page.text()
  check(page.status === 200 && !/sign in|Sign in/.test(html),
    "the Cash route answers this KA rather than the sign-in page",
    `HTTP ${page.status}, ${html.length} bytes`)

  // ── 3. a day with no bill file says UNKNOWN, not ฿0 ────────────────────
  console.log("\nThe report, on a counted day with no imported bills")

  // Seeded on purpose: on a database where every counted day has bills, the
  // assertion below passes without reaching the case it is about.
  const { data: mixRow } = await sb.from("branch_payment_mix")
    .select("entry_date").eq("branch_id", shopA.id).eq("entry_date", day).maybeSingle()
  check(!mixRow, "control: the seeded day really has no imported bill file",
    mixRow ? "IT HAS ONE — the assertion below would be vacuous" : "none")

  const { data: report, error: repErr } = await sb.rpc("cash_report", {
    p_branch: shopA.id, p_period: "day", p_buckets: 30 })
  check(!repErr, "the report reads", repErr?.message ?? "")
  const row = (report ?? []).find((r) => r.bucket_start === day)
  check(!!row, "…and has a row for the day just keyed")
  check(Number(row?.counted) > 0,
    "control: the drawer DID hold money, so this is not an empty day",
    `counted ฿${row?.counted}`)
  check(row?.pos_said === null,
    "POS said is UNKNOWN, not ฿0",
    `pos_said=${row?.pos_said === null ? "null → renders —" : row?.pos_said}`)
  check(row?.difference === null,
    "…and the day is left out of the difference",
    `difference=${row?.difference === null ? "null → renders —" : row?.difference}`)

  // ── 4. removing a count filed against the wrong shop ───────────────────
  console.log("\nRemoving a wrong-shop count")

  const { error: noReason } = await sb.rpc("remove_pos_money_record",
    { p_id: b.id, p_reason: "" })
  check(!!noReason, "a removal with no reason is refused",
    noReason?.message ?? "IT WAS ACCEPTED")

  const { error: removeErr } = await sb.rpc("remove_pos_money_record",
    { p_id: b.id, p_reason: "keyed against the wrong shop" })
  check(!removeErr, "the KA can fix their own wrong-shop count the same day",
    removeErr?.message ?? "removed")

  const { data: gone } = await sb.from("pos_money_records")
    .select("id").eq("id", b.id).maybeSingle()
  check(!gone, "…and it is actually gone")

  const { rows: logged } = await db.query(
    `select user_name, record_label, old_value->>'removal_reason' as reason,
            old_value->>'total_amount' as was
       from activity_logs
      where module = 'pos_money' and record_id = $1`, [b.id])
  check(logged.length === 1, "the removal is on the record", `${logged.length} log row(s)`)
  check(!!logged[0]?.reason && !!logged[0]?.was,
    "…with who, why, and what the count said",
    logged[0] ? `${logged[0].user_name}: "${logged[0].reason}" — ฿${logged[0].was}` : "")

  // Somebody else's count, and an older one, are not a KA's to remove.
  const { rows: older } = await db.query(
    `insert into pos_money_records (branch_id, recorded_by, record_date, denom_100)
     values ($1, $2, business_today() - 3, 5)
     on conflict (branch_id, record_date) do update set denom_100 = 5
     returning id`, [shopA.id, kaId])
  created.push(older[0].id)
  const { error: tooOld } = await sb.rpc("remove_pos_money_record",
    { p_id: older[0].id, p_reason: "trying to remove an old one" })
  check(!!tooOld, "a KA cannot remove a count from another day",
    tooOld?.message ?? "IT WAS ACCEPTED")
  const { data: stillThere } = await sb.from("pos_money_records")
    .select("id").eq("id", older[0].id).maybeSingle()
  check(!!stillThere, "control: …and that count is still there")
} finally {
  await cleanup()
  await db.end()
}

console.log(failed ? `\n${failed} FAILED` : "\nall passed")
process.exit(failed ? 1 : 0)
