#!/usr/bin/env node
/**
 * One shipment, all four stages, driven by the people who drive it.
 *
 *   npm run build && PORT=3999 npm start &
 *   node scripts/uat/exercise-shipment-path.mjs [http://127.0.0.1:3999]
 *
 * ── WHAT THIS COVERS THAT 131'S VERIFY BLOCK DOES NOT ────────────────────
 *
 * 131 has 18 assertions and they all run on the pooler as the OWNER. The
 * owner holds BYPASSRLS, is exempt from the stage trigger by design (096),
 * and never meets a storage policy at all — so the verify block can prove
 * the arithmetic of the state machine and nothing about who may drive it.
 *
 * This signs three real people in and moves one shipment from end to end:
 *
 *   a manager asks        → request_shipment, with the DOI attached
 *   logistics schedules   → a day, a half-day, an exact time
 *   logistics sends it    → refused until the DO is there, then in_transit
 *   a KA checks it in     → refused until the signed DO is there
 *   and a second one is cancelled, and the manager is TOLD
 *
 * Every document goes through the real bucket with the real policies, so
 * "the KA uploaded the signed DO" means a file landed in private storage
 * under a path their own branch claim had to satisfy.
 *
 * ── WHAT IT STILL DOES NOT COVER, SAID PLAINLY ───────────────────────────
 *
 * It calls the RPCs the screens call, as the people who use them, and it
 * fetches each screen to see which view they are given. It does NOT click
 * React. A control that is rendered disabled, or wired to the wrong
 * handler, would pass here — only looking at the screen catches that.
 */
import { readFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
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
  console.log(`  ${ok ? "PASS" : "FAIL"} | ${what.padEnd(58)}${detail ? " | " + detail : ""}`)
  if (!ok) failed++
}
const sb = () => createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)

/** The smallest thing a PDF can be. Enough for a content-type and a byte count. */
const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n")
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x00, 0xff, 0xd9])

// ── the three people ──────────────────────────────────────────────────────
//
// Manager and KA are the permanent UAT accounts. Logistics is built here and
// removed, because its password is not one this repository knows — and a
// probe that needs a password somebody has to remember is a probe that stops
// being run, which is how exercise-training-path went unrun for months.
const MANAGER = ["manager@storeops-uat.invalid", "Bamboo-River-8365"]
const KA = ["multishop-ink@storeops-uat.invalid", "MultiShop!2026"]
const LOGI_EMAIL = `shipment-path-logistics@storeops-uat.invalid`
const LOGI_PW = "Sp!" + randomBytes(16).toString("base64url")

async function removeLogistics() {
  await db.query("delete from profiles  where email = $1", [LOGI_EMAIL])
  await db.query("delete from auth.users where email = $1", [LOGI_EMAIL])
}

const made = { deliveries: [], paths: [] }
async function cleanup() {
  for (const id of made.deliveries) {
    await db.query("delete from notifications where subject_id = $1", [id])
    await db.query("delete from delivery_documents where delivery_id = $1", [id])
    await db.query("delete from deliveries where id = $1", [id])
  }
  if (made.paths.length) {
    // Files BEFORE identities: can_access_branch reads the profile, so an
    // account deleted first can no longer remove its own uploads. 082's
    // teardown orphaned files learning that.
    const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY)
    await admin.storage.from("delivery-documents").remove(made.paths)
  }
  await removeLogistics()
}

async function signIn([email, password]) {
  const c = sb()
  const { data, error } = await c.auth.signInWithPassword({ email, password })
  if (error) throw new Error(`${email}: ${error.message}`)
  return { c, session: data.session, id: data.user.id }
}

/** Fetch a screen with this person's cookie, and return only its own content. */
async function screen(session, path = "/deliveries") {
  const cookie = `sb-${REF}-auth-token=base64-${
    Buffer.from(JSON.stringify(session)).toString("base64")}`
  const r = await fetch(BASE + path, { headers: { cookie } })
  const body = await r.text()
  const i = body.indexOf("<main"), j = body.lastIndexOf("</main>")
  return { status: r.status, main: i >= 0 && j > i ? body.slice(i, j) : body }
}

/** Upload one document exactly as the screen does: fresh path, no upsert. */
async function attach(client, { deliveryId, branchId, kind, pdf }) {
  const path = `${branchId}/${deliveryId}/${kind}-${crypto.randomUUID()}.${pdf ? "pdf" : "jpg"}`
  const { error: upErr } = await client.storage.from("delivery-documents")
    .upload(path, pdf ? PDF : JPEG,
            { contentType: pdf ? "application/pdf" : "image/jpeg", upsert: false })
  if (upErr) return { ok: false, error: upErr.message }
  made.paths.push(path)
  const { error: rowErr } = await client.from("delivery_documents").insert({
    delivery_id: deliveryId, branch_id: branchId, kind,
    storage_path: path, byte_size: pdf ? PDF.length : JPEG.length,
  })
  if (rowErr) return { ok: false, error: rowErr.message }
  return { ok: true, path }
}

try {
  await removeLogistics()
  const { rows: [lu] } = await db.query(
    `insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
       email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data,
       confirmation_token, recovery_token, email_change_token_new, email_change,
       email_change_token_current, phone_change, phone_change_token, reauthentication_token)
     values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated',
       'authenticated', $1, crypt($2, gen_salt('bf')), now(), now(), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, '','','','','','','','')
     returning id`, [LOGI_EMAIL, LOGI_PW])
  await db.query(
    "update profiles set portal_role = 'logistics', full_name = 'Shipment Path' where id = $1",
    [lu.id])

  const manager = await signIn(MANAGER)
  const ka = await signIn(KA)
  const logi = await signIn([LOGI_EMAIL, LOGI_PW])

  // The shop: one the KA actually works at, so they can check it in.
  const { data: mine } = await ka.c.rpc("my_branch_ids")
  const { rows: [shop] } = await db.query(
    `select id, name, shop_group_code, deliver_to_address
       from branches where id = any($1::uuid[]) and active order by name limit 1`,
    [mine.map((m) => m.branch_id)])
  const wantsDoi = shop.shop_group_code === "owned"

  console.log(`\nA shipment to ${shop.name} (${shop.shop_group_code} → ${wantsDoi ? "DOI" : "SO"})`)

  // ── 1. the manager asks ─────────────────────────────────────────────────
  console.log("\n1. the manager asks")
  const today = (await db.query("select business_today() d")).rows[0].d
  const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString().slice(0, 10)
  const wanted = iso(new Date(today.getTime() + 3 * 86400000))

  const { data: newId, error: reqErr } = await manager.c.rpc("request_shipment", {
    p_branch: shop.id, p_date_wanted: wanted,
    p_note: "shipment-path probe", p_address: null, p_contact: null, p_conditions: null,
  })
  check(!reqErr && !!newId, "a manager can request a shipment",
    reqErr ? reqErr.message : String(newId).slice(0, 8))
  if (!newId) throw new Error("nothing to carry on with")
  made.deliveries.push(newId)

  const { rows: [d1] } = await db.query("select * from deliveries where id = $1", [newId])
  check(d1.status === "requested", "…as 'requested'", d1.status)
  check(d1.delivery_date === null && d1.slot === null,
    "…with NO day yet — the defaults 130 dropped would have given it today",
    `date=${d1.delivery_date} slot=${d1.slot}`)
  check(d1.deliver_to_address === shop.deliver_to_address,
    "…and the shop's address copied onto it, not joined live")

  const doc = await attach(manager.c, {
    deliveryId: newId, branchId: shop.id, kind: wantsDoi ? "doi" : "so", pdf: true })
  check(doc.ok, `…and the manager attaches the ${wantsDoi ? "DOI" : "SO"} as a PDF`,
    doc.ok ? "uploaded" : doc.error)

  // A KA may not ask for one.
  const { error: kaReq } = await ka.c.rpc("request_shipment", {
    p_branch: shop.id, p_date_wanted: wanted, p_note: "nope",
    p_address: null, p_contact: null, p_conditions: null })
  check(!!kaReq, "a KA cannot request a shipment", kaReq?.message ?? "IT WAS ALLOWED")

  // ── 2. logistics schedules ──────────────────────────────────────────────
  console.log("\n2. logistics schedules it")
  const { error: schedErr } = await logi.c.rpc("schedule_shipment", {
    p_delivery: newId, p_date: wanted, p_slot: "morning", p_time: "09:30" })
  check(!schedErr, "logistics puts it on a day, morning, 09:30",
    schedErr?.message ?? "scheduled")
  const { rows: [d2] } = await db.query("select * from deliveries where id = $1", [newId])
  check(d2.status === "scheduled" && d2.slot === "morning",
    "…and it is scheduled for that half-day", `${d2.status} / ${d2.slot}`)
  check(String(d2.exact_time).startsWith("09:30"),
    "…with the optional exact time kept", String(d2.exact_time))

  const { error: kaSched } = await ka.c.rpc("schedule_shipment", {
    p_delivery: newId, p_date: wanted, p_slot: "afternoon", p_time: null })
  check(!!kaSched, "a KA cannot schedule", kaSched?.message ?? "IT WAS ALLOWED")

  // ── 3. it leaves, and only with the DO ──────────────────────────────────
  console.log("\n3. it leaves")
  const { error: early } = await logi.c.rpc("dispatch_shipment", { p_delivery: newId })
  check(!!early && /DO/.test(early.message), "it cannot leave without the DO",
    early?.message ?? "IT LEFT ANYWAY")

  const doDoc = await attach(logi.c, {
    deliveryId: newId, branchId: shop.id, kind: "do", pdf: true })
  check(doDoc.ok, "logistics uploads the DO", doDoc.ok ? "uploaded" : doDoc.error)

  const { error: sendErr } = await logi.c.rpc("dispatch_shipment", { p_delivery: newId })
  check(!sendErr, "…and then it goes on the way", sendErr?.message ?? "in transit")
  const { rows: [d3] } = await db.query("select status from deliveries where id = $1", [newId])
  check(d3.status === "in_transit", "…status is on the way", d3.status)

  // ── 4. the KA checks it in ──────────────────────────────────────────────
  console.log("\n4. the KA checks it in")
  const { data: coming } = await ka.c.rpc("deliveries_coming", { p_days: 7 })
  check((coming ?? []).some((r) => r.delivery_id === newId),
    "it appears in 'Coming to your shops'", `${(coming ?? []).length} shipment(s)`)

  const { error: noSigned } = await ka.c.rpc("check_in_shipment", {
    p_delivery: newId, p_outcome: "in_full", p_note: null })
  check(!!noSigned && /signed DO/.test(noSigned.message),
    "it cannot be checked in without the signed DO", noSigned?.message ?? "IT WAS ACCEPTED")

  const signed = await attach(ka.c, {
    deliveryId: newId, branchId: shop.id, kind: "signed_do", pdf: false })
  check(signed.ok, "the KA uploads a photo of the signed DO",
    signed.ok ? "uploaded" : signed.error)

  const movesBefore = (await db.query("select count(*)::int n from stock_movements")).rows[0].n
  const { error: inErr } = await ka.c.rpc("check_in_shipment", {
    p_delivery: newId, p_outcome: "in_full", p_note: null })
  check(!inErr, "…and checks it in, received in full", inErr?.message ?? "received")

  const { rows: [d4] } = await db.query("select * from deliveries where id = $1", [newId])
  check(d4.status === "received" && d4.receipt_outcome === "in_full",
    "…the shipment is received", `${d4.status} / ${d4.receipt_outcome}`)
  check(d4.received_by === ka.id,
    "…and it records that THE SHOP confirmed it, not logistics")

  const movesAfter = (await db.query("select count(*)::int n from stock_movements")).rows[0].n
  check(movesAfter === movesBefore, "checking in wrote NO stock movement",
    `${movesBefore} → ${movesAfter}`)

  // Both documents sit on the one shipment, which is what makes them
  // matchable (D).
  const { rows: docs } = await db.query(
    "select kind from delivery_documents where delivery_id = $1 order by kind", [newId])
  check(docs.some((x) => x.kind === "do") && docs.some((x) => x.kind === "signed_do"),
    "both DOs are on the shipment, so they can be matched",
    docs.map((x) => x.kind).join(", "))

  // ── 5. a cancelled one tells the manager ────────────────────────────────
  console.log("\n5. one logistics cannot do")
  const { data: secondId } = await manager.c.rpc("request_shipment", {
    p_branch: shop.id, p_date_wanted: wanted, p_note: "shipment-path probe two",
    p_address: null, p_contact: null, p_conditions: null })
  made.deliveries.push(secondId)

  const { error: noReason } = await logi.c.rpc("cancel_shipment", {
    p_delivery: secondId, p_reason: "" })
  check(!!noReason, "a cancellation needs a reason", noReason?.message ?? "IT WAS ALLOWED")

  const REASON = "no van available that week"
  const { error: cancelErr } = await logi.c.rpc("cancel_shipment", {
    p_delivery: secondId, p_reason: REASON })
  check(!cancelErr, "logistics cancels it with a reason", cancelErr?.message ?? "cancelled")

  const { rows: notes } = await db.query(
    `select person_id, title from notifications
      where subject_id = $1 and kind = 'shipment_cancelled'`, [secondId])
  check(notes.length === 1, "the manager who asked is told", `${notes.length} notification(s)`)
  check(notes[0]?.person_id === manager.id, "…it goes to the person who ASKED")
  check((notes[0]?.title ?? "").includes(REASON), "…and carries the reason",
    notes[0]?.title ?? "(none)")

  // ── 6. the screens hand each person their own view ──────────────────────
  console.log("\n6. the screens")
  const mScreen = await screen(manager.session)
  check(mScreen.status === 200 && mScreen.main.includes("Waiting to schedule"),
    "a manager gets the board")
  check(mScreen.main.includes("New shipment request"), "…with the request button")

  const lScreen = await screen(logi.session)
  check(lScreen.main.includes("Waiting to schedule"), "logistics gets the board")
  check(!lScreen.main.includes("New shipment request"),
    "…and no request button — it holds no delivery.request")

  const kScreen = await screen(ka.session)
  check(kScreen.main.includes("Coming to your shops"), "a KA gets their own shops")
  check(!kScreen.main.includes("Waiting to schedule"), "…and not the board")

  // ── 7. the documents are private ────────────────────────────────────────
  console.log("\n7. the papers")
  const pub = `${env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/delivery-documents/${doc.path}`
  const anon = await fetch(pub)
  check(anon.status !== 200, "the bucket is private — a public URL serves nothing",
    `HTTP ${anon.status}`)
  const { data: link } = await ka.c.storage.from("delivery-documents")
    .createSignedUrl(doc.path, 60)
  const viaLink = link?.signedUrl ? await fetch(link.signedUrl) : { status: 0 }
  check(viaLink.status === 200, "…but a signed URL does, so the screen can show it",
    `HTTP ${viaLink.status}`)

  // A KA at another shop must not read these. The control first: the row IS
  // there, or "sees nothing" would prove nothing.
  const { rows: [other] } = await db.query(
    `select id from branches where active and not (id = any($1::uuid[])) limit 1`,
    [mine.map((m) => m.branch_id)])
  const { rows: [cnt] } = await db.query(
    "select count(*)::int n from delivery_documents where delivery_id = $1", [newId])
  check(cnt.n > 0, "control: the shipment HAS papers to hide", `${cnt.n} document(s)`)
  const { data: seen } = await ka.c.from("delivery_documents")
    .select("id").eq("branch_id", other.id)
  check((seen ?? []).length === 0, "a KA sees no other shop's papers",
    `${(seen ?? []).length} row(s)`)
} finally {
  await cleanup()
  const { rows: [left] } = await db.query(
    "select count(*)::int n from deliveries where notes like 'shipment-path probe%'")
  check(left.n === 0, "the probe left no shipments behind", `${left.n}`)
  await db.end()
}

console.log(failed ? `\n${failed} FAILED` : "\nall passed")
process.exit(failed ? 1 : 0)
