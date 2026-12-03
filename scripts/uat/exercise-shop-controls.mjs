#!/usr/bin/env node
/**
 * The Shop page controls: group, sales source, and open/close periods.
 *
 * ── THE ONE THAT MATTERS ──────────────────────────────────────────────────
 *
 * `branches.active` is maintained by 111's trigger FROM the periods. So a
 * control that writes `active` directly is one the next period edit
 * silently overrules — it looks like it worked and then undoes itself. The
 * assertions below write periods and read `active` back, and separately
 * check that nothing in the shop form sends `active` at all.
 */
import { readFileSync } from "node:fs"
import pg from "pg"
import { createClient } from "@supabase/supabase-js"

const BASE = process.env.BASE ?? "http://localhost:3999"
const env = Object.fromEntries(
  readFileSync(".env.uat.local", "utf8").split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()] }))
if (!/jgijsurgbciuopicqceo/.test(env.NEXT_PUBLIC_SUPABASE_URL ?? "")) {
  console.error("Refusing to run: this is not store-ops-uat."); process.exit(1)
}
const ref = env.NEXT_PUBLIC_SUPABASE_URL.match(/https:\/\/([a-z]+)\./)[1]
const pw = readFileSync(process.env.HOME + "/.store-ops-uat-db-password", "utf8").trim()
const db = new pg.Client({ connectionString:
  `postgresql://postgres.jgijsurgbciuopicqceo:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres` })
await db.connect()

let fail = 0
const ck = (ok, what, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"} | ${what.padEnd(56)} | ${detail}`)
  if (!ok) fail++
}
const signIn = async (email, password) => {
  const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  const { error } = await sb.auth.signInWithPassword({ email, password })
  if (error) { console.error(`${email}: ${error.message}`); process.exit(1) }
  const { data: s } = await sb.auth.getSession()
  return { sb, cookie: `sb-${ref}-auth-token=base64-${Buffer.from(JSON.stringify(s.session)).toString("base64")}` }
}

const NAME = "PROBE Shop Controls"
const wipe = async () => {
  await db.query(`delete from shop_open_periods where branch_id in
    (select id from branches where name = $1)`, [NAME])
  await db.query(`delete from branches where name = $1`, [NAME])
}
await wipe()

const mgr = await signIn("manager@storeops-uat.invalid", "Coral-Lotus-4062")

console.log("\n── the group decides the type, and the form sends the group ──")
let id
{
  const r = await mgr.sb.from("branches")
    .insert({ name: NAME, shop_group_code: "popup", sales_source: "keyed" })
    .select("id, store_type").single()
  ck(!r.error, "a shop saves with a GROUP and no store_type", r.error?.message ?? "saved")
  id = r.data?.id
  ck(r.data?.store_type === "popup",
     "…and the trigger gave it the group's type", r.data?.store_type)

  const u = await mgr.sb.from("branches")
    .update({ shop_group_code: "corner" }).eq("id", id).select("store_type").single()
  ck(u.data?.store_type === "consignment",
     "changing the group changes the type", u.data?.store_type)
}

console.log("\n── one sales source, bound to the AdaPOS code ──")
{
  const bad = await mgr.sb.from("branches")
    .update({ sales_source: "adapos" }).eq("id", id).select("id")
  ck(!!bad.error, "adapos with no shop code is refused",
     bad.error?.code ?? "ACCEPTED")

  const good = await mgr.sb.from("branches")
    .update({ sales_source: "adapos", pos_branch_code: "09999" })
    .eq("id", id).select("sales_source, pos_branch_code").single()
  ck(!good.error && good.data?.pos_branch_code === "09999",
     "…and accepted WITH one", good.error?.message ?? good.data?.pos_branch_code)

  const back = await mgr.sb.from("branches")
    .update({ sales_source: "keyed", pos_branch_code: null })
    .eq("id", id).select("sales_source").single()
  ck(!back.error, "…and it can go back to keyed", back.error?.message ?? "keyed")

  const half = await mgr.sb.from("branches")
    .update({ sales_source: "keyed", pos_branch_code: "09999" }).eq("id", id).select("id")
  ck(!!half.error, "a code without adapos is refused too", half.error?.code ?? "ACCEPTED")
}

console.log("\n── open and close write PERIODS; active follows ──")
{
  await db.query(`insert into shop_open_periods (branch_id, opened_on)
    values ($1, business_today() - 30)`, [id])
  const { rows: [a1] } = await db.query(`select active from branches where id=$1`, [id])
  ck(a1.active === true, "an open period makes the shop active")

  await db.query(`update shop_open_periods set closed_on = business_today()
    where branch_id = $1 and closed_on is null`, [id])
  const { rows: [a2] } = await db.query(`select active from branches where id=$1`, [id])
  ck(a2.active === false, "closing it deactivates the shop")

  await db.query(`insert into shop_open_periods (branch_id, opened_on)
    values ($1, business_today())`, [id])
  const { rows: [a3] } = await db.query(`select active from branches where id=$1`, [id])
  const { rows: [n] } = await db.query(
    `select count(*)::int n from shop_open_periods where branch_id=$1`, [id])
  ck(a3.active === true && n.n === 2,
     "reopening is the SAME shop with a second period", `${n.n} periods`)

  // THE ASSERTION THE CONTROL EXISTS FOR. Writing `active` by hand looks
  // like it works, and the next period edit silently undoes it.
  await db.query(`update branches set active = false where id = $1`, [id])
  const { rows: [a4] } = await db.query(`select active from branches where id=$1`, [id])
  ck(a4.active === false, "writing active by hand appears to work", "…for now")
  await db.query(`update shop_open_periods set note = 'nudge'
    where branch_id = $1 and closed_on is null`, [id])
  const { rows: [a5] } = await db.query(`select active from branches where id=$1`, [id])
  ck(a5.active === true,
     "…and the next period edit silently undoes it",
     "which is why the form sends no `active`")
}

console.log("\n── the form does not send `active`, and the pickers explain ──")
{
  // Anchored on text that EXISTS. The first draft sliced to
  // `const { error } = editing`, which the same change had just replaced
  // with `let error` — so the window was nonsense and the assertion
  // reported a problem in code that was correct. An anchor that has gone
  // is not a failing test, it is a test reading the wrong lines.
  const body = readFileSync("src/app/(app)/settings/SettingsBody.tsx", "utf8")
  const from = body.indexOf("const isOffice =")
  const to = body.indexOf("let error", from)
  ck(from > 0 && to > from, "the shop save block was found to read",
     `${to - from} chars`)
  const shopPayload = body.slice(from, to)
  ck(!/\bactive\s*:/.test(shopPayload),
     "the shop form's payload has no `active`", "periods own it")
  // The control: the block must really contain the payload, or "no
  // `active` in it" is true of any empty string.
  ck(/shop_group_code:/.test(shopPayload) && /sales_source:/.test(shopPayload),
     "…and that block IS the payload", "group and sales source are in it")

  const html = await (await fetch(`${BASE}/sales/import`,
    { headers: { cookie: mgr.cookie } })).text()
  ck(html.includes("no AdaPOS file"),
     "Import names a shop it cannot import for, rather than hiding it")
  // The control: the words must occur because a KEYED shop is in the list.
  const { rows: [k] } = await db.query(
    `select count(*)::int n from branches where active and pos_branch_code is null
       and store_type <> 'office'`)
  ck(k.n > 0, "…and there IS such a shop, so that could have failed", `${k.n} keyed shops`)
}

await wipe()
{
  const { rows: [n] } = await db.query(
    `select count(*)::int n from branches where name = $1`, [NAME])
  ck(n.n === 0, "the probe left nothing behind", String(n.n))
}
await mgr.sb.auth.signOut()
await db.end()
console.log(fail === 0 ? "\nall passed" : `\n${fail} FAILED`)
process.exit(fail === 0 ? 0 : 1)
