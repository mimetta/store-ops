#!/usr/bin/env node
/**
 * The four real KAs, with the shops they actually work at.
 *
 *   node scripts/uat/seed-multi-shop-kas.mjs            # create
 *   node scripts/uat/seed-multi-shop-kas.mjs --remove   # take them out
 *
 * UAT only. These are the real assignments from the business:
 *
 *   Ink                  Song Wat, Talat Noi, Siam Discovery
 *   Ploy, Jennie, Tang   Song Wat, Talat Noi
 *
 * Multi-shop is the NORMAL case here, not an exception, so the fixture is
 * the normal case too. A fixture where everybody has one shop would test
 * the path nobody uses.
 *
 * The HOME shop is the first in each list. The rest go in
 * `profile_branches`, exactly as the Team screen writes them.
 */
import { readFileSync } from "node:fs"
import pg from "pg"

const TAG = "multishop"
const remove = process.argv.includes("--remove")
const pw = readFileSync(process.env.HOME + "/.store-ops-uat-db-password", "utf8").trim()
const url = `postgresql://postgres.jgijsurgbciuopicqceo:${encodeURIComponent(pw)}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`
if (url.includes("gwncamipwckpknxpiksv")) { console.error("REFUSING: production."); process.exit(2) }
const db = new pg.Client({ connectionString: url })
await db.connect()

const PASSWORD = "MultiShop!2026"
const PEOPLE = [
  { key: "ink",    name: "Ink",    shops: ["Song Wat", "Talat Noi", "Siam Discovery"] },
  { key: "ploy",   name: "Ploy",   shops: ["Song Wat", "Talat Noi"] },
  { key: "jennie", name: "Jennie", shops: ["Song Wat", "Talat Noi"] },
  { key: "tang",   name: "Tang",   shops: ["Song Wat", "Talat Noi"] },
]
const email = (k) => `${TAG}-${k}@storeops-uat.invalid`

if (remove) {
  const ids = (await db.query(
    `select p.id from profiles p join auth.users u on u.id = p.id
      where u.email like $1`, [`${TAG}-%@storeops-uat.invalid`])).rows.map((r) => r.id)
  if (ids.length) {
    // profile_branches cascades from profiles, which cascades from
    // auth.users. Deleting the assignment first anyway, so the teardown
    // does not depend on a cascade staying a cascade.
    await db.query(`delete from profile_branches where profile_id = any($1::uuid[])`, [ids])
  }
  const r = await db.query(`delete from auth.users where email like $1`,
    [`${TAG}-%@storeops-uat.invalid`])
  console.log(`removed ${r.rowCount} account(s) and their shop assignments`)
  await db.end(); process.exit(0)
}

const { rows: [admin] } = await db.query(
  `select id from profiles where portal_role = 'admin' limit 1`)

for (const p of PEOPLE) {
  const e = email(p.key)
  await db.query(`delete from auth.users where email = $1`, [e])
  const { rows: [u] } = await db.query(`
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
      email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data,
      confirmation_token, recovery_token, email_change_token_new, email_change,
      email_change_token_current, phone_change, phone_change_token, reauthentication_token)
    values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated',
      'authenticated', $1, crypt($2, gen_salt('bf')), now(), now(), now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      jsonb_build_object('full_name', $3::text), '','','','','','','','')
    returning id`, [e, PASSWORD, p.name])

  // 071's trigger already made the profile. Fill it in — an UPSERT shape,
  // not an insert, which is what four probe scripts got wrong when that
  // trigger landed.
  const { rows: [home] } = await db.query(
    `select id from branches where name = $1`, [p.shops[0]])
  await db.query(
    `update profiles set portal_role='ka', branch_id=$2, full_name=$3,
            nickname=$3, employment_type='full_time' where id=$1`,
    [u.id, home.id, p.name])

  for (const shop of p.shops.slice(1)) {
    const { rows: [b] } = await db.query(`select id from branches where name = $1`, [shop])
    await db.query(
      `insert into profile_branches (profile_id, branch_id, assigned_by)
       values ($1,$2,$3) on conflict do nothing`, [u.id, b.id, admin?.id ?? null])
  }
  console.log(`  ${p.name.padEnd(8)} home ${p.shops[0]}` +
              (p.shops.length > 1 ? `, also ${p.shops.slice(1).join(", ")}` : ""))
}
console.log(`\n${PEOPLE.length} KAs seeded. Password for all: ${PASSWORD}`)
console.log(`Remove with: node scripts/uat/seed-multi-shop-kas.mjs --remove`)
await db.end()
