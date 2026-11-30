#!/usr/bin/env node
/**
 * Remove: really delete, or keep the records and disappear.
 *
 * Driven as a real signed-in admin through PostgREST, because the decision
 * lives in a SECURITY DEFINER function gated on `people.manage` — called as
 * the owner, `auth.uid()` is NULL and every call is refused, so a verify
 * block that did not impersonate would prove nothing. (098's first draft
 * did exactly that and failed on its own assertion.)
 *
 * Two people are created for this and both are removed afterwards:
 * one who has done nothing, and one with a shift on the roster.
 */
import { readFileSync } from "node:fs"
import pg from "pg"
import { createClient } from "@supabase/supabase-js"

const env = Object.fromEntries(
  readFileSync(".env.uat.local", "utf8").split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()] }))
if (!/jgijsurgbciuopicqceo/.test(env.NEXT_PUBLIC_SUPABASE_URL ?? "")) {
  console.error("Refusing to run: this is not store-ops-uat."); process.exit(1)
}
const pw = readFileSync(process.env.HOME + "/.store-ops-uat-db-password", "utf8").trim()
const db = new pg.Client({ connectionString:
  `postgresql://postgres.jgijsurgbciuopicqceo:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres` })
await db.connect()

let fail = 0
const ck = (ok, what, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"} | ${what.padEnd(54)} | ${detail}`)
  if (!ok) fail++
}

const { rows: [branch] } = await db.query(`select id from branches where active limit 1`)
const make = async (email, name) => {
  await db.query(`delete from auth.users where email = $1`, [email])
  const { rows: [u] } = await db.query(`
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
      email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data,
      confirmation_token, recovery_token, email_change_token_new, email_change,
      email_change_token_current, phone_change, phone_change_token, reauthentication_token)
    values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated',
      'authenticated', $1, crypt('x', gen_salt('bf')), now(), now(), now(),
      '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
      '','','','','','','','') returning id`, [email])
  // 071's trigger already made the profile. UPSERT shape, not insert — the
  // mistake four probe scripts made the moment that trigger landed.
  await db.query(
    `update profiles set portal_role='ka', branch_id=$2, full_name=$3 where id=$1`,
    [u.id, branch.id, name])
  return u.id
}

const clean = await make("probe-remove-clean@storeops-uat.invalid", "Probe Clean")
const busy  = await make("probe-remove-busy@storeops-uat.invalid", "Probe Busy")
await db.query(
  `insert into work_schedules (staff_id, branch_id, date, shift, created_by)
   values ($1, $2, business_today(), 'am', $1)`, [busy, branch.id])

const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
const { error: e } = await sb.auth.signInWithPassword({
  email: "admin@storeops-uat.invalid", password: "Saffron-Teak-1087" })
if (e) { console.error(e.message); process.exit(1) }

console.log("\n── the footprint says which it will be ──")
{
  const a = await sb.rpc("person_footprint", { p_person: clean })
  ck(!a.error && (a.data ?? []).length === 0,
     "somebody who has done nothing has none", a.error?.message ?? "0 tables")
  const b = await sb.rpc("person_footprint", { p_person: busy })
  const rows = (b.data ?? [])
  ck(!b.error && rows.length > 0, "somebody with a shift has one",
     rows.map((r) => `${r.rows_found} in ${r.table_name}`).join(", "))
}

console.log("\n── with history: hidden, records kept ──")
{
  const r = await sb.rpc("remove_person", { p_person: busy })
  ck(r.data === "hidden", "the database chose to hide, not delete", String(r.data))
  const { rows: [p] } = await db.query(
    `select portal_role, removed_at is not null removed from profiles where id=$1`, [busy])
  ck(!!p, "the row is still there — that is what keeps the records")
  ck(p?.removed, "…marked removed")
  ck(p?.portal_role === "inactive", "…and holding no role", p?.portal_role)
  const { rows: [s] } = await db.query(
    `select count(*)::int n from work_schedules where staff_id=$1`, [busy])
  ck(s.n === 1, "…and their shift survived", `${s.n} shift(s)`)

  // The point of the whole thing: gone from the lists.
  const { rows: [v] } = await db.query(
    `select count(*)::int n from roster_staff where id=$1`, [busy])
  ck(v.n === 0, "…and they are off the roster view", `${v.n} row(s)`)
}

console.log("\n── with no history: really deleted ──")
{
  const r = await sb.rpc("remove_person", { p_person: clean })
  ck(r.data === "deleted", "the database chose to delete", String(r.data))
  const { rows: [p] } = await db.query(
    `select count(*)::int n from profiles where id=$1`, [clean])
  ck(p.n === 0, "…and the profile row is gone", `${p.n} row(s)`)
}

console.log("\n── and the refusals ──")
{
  const me = await db.query(
    `select p.id from profiles p join auth.users u on u.id=p.id
      where u.email='admin@storeops-uat.invalid'`)
  const r = await sb.rpc("remove_person", { p_person: me.rows[0].id })
  ck(!!r.error, "nobody can remove themselves", r.error?.message?.slice(0, 40) ?? "ALLOWED")

  const sb2 = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  await sb2.auth.signInWithPassword({
    email: "ka@storeops-uat.invalid", password: "Bamboo-River-8365" })
  const r2 = await sb2.rpc("remove_person", { p_person: busy })
  ck(!!r2.error, "a KA cannot remove anybody", r2.error?.message?.slice(0, 40) ?? "ALLOWED")
  const r3 = await sb2.rpc("person_footprint", { p_person: busy })
  ck(!!r3.error, "…nor look up somebody's records",
     r3.error?.message?.slice(0, 40) ?? "ALLOWED")
  await sb2.auth.signOut()
}

await sb.auth.signOut()
await db.query(`delete from work_schedules where staff_id=$1`, [busy])
await db.query(`delete from profiles where id=$1`, [busy])
await db.query(`delete from auth.users where email like 'probe-remove-%'`)
const { rows: [left] } = await db.query(
  `select count(*)::int n from auth.users where email like 'probe-remove-%'`)
ck(left.n === 0, "the probe left nothing behind", `${left.n} row(s)`)
await db.end()

console.log(`\n${fail ? `${fail} FAILED` : "all passed"}`)
process.exit(fail ? 1 : 0)
