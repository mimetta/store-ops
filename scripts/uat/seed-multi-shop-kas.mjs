#!/usr/bin/env node
/**
 * The seven multi-shop KAs, and a fortnight of their shifts.
 *
 *   node scripts/uat/seed-multi-shop-kas.mjs            # create
 *   node scripts/uat/seed-multi-shop-kas.mjs --remove   # take them out
 *
 * UAT only.
 *
 * ── THE SHAPE IS PRODUCTION'S, AS THE OWNER GAVE IT ───────────────────────
 *
 *   Ink                      Song Wat, Talat Noi, Siam Discovery
 *   the other six            Song Wat, Talat Noi
 *
 * Seven KAs working two or three shops each, since 1 December. That is the
 * NORMAL case on production — not an exception — so the fixture is the
 * normal case too. A fixture where everybody has one shop tests the path
 * nobody uses.
 *
 * ── WHICH PARTS ARE REAL ──────────────────────────────────────────────────
 *
 * The SHAPE is: seven people, one of them across three shops, the rest
 * across two, those specific shops. That came from the business.
 *
 * The NAMES are not, beyond Ink. Ploy, Jennie and Tang were already in this
 * file; Fai, Beam and Mint are fixtures I added to reach seven. Nobody has
 * told me the other six people's names, and the emails say so — every one
 * is `multishop-*@storeops-uat.invalid`. If the real names matter for a
 * screenshot, they are one line each to change.
 *
 * ── AND WHY IT SEEDS SHIFTS TOO ───────────────────────────────────────────
 *
 * Assignments alone give you seven people and an empty roster, which is
 * exactly the state every Management screen has already been seen in. The
 * point of this fixture is to see them NOT empty, so it rosters a real
 * fortnight — including the two things that only exist when somebody works
 * at more than one shop:
 *
 *   · a week that moves between shops mid-week
 *   · the SAME DAY at two different shops, which is the clash the roster
 *     redesign is meant to make visible and which no screen can currently
 *     draw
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


/**
 * Everything these accounts OWN, before anything tries to delete them.
 *
 * 059 made every key pointing at `profiles` RESTRICT, so an account that
 * has created a roster row cannot be deleted while that row exists —
 * `work_schedules.created_by` refuses it. Re-running this seed therefore
 * failed on its SECOND run, not its first: the accounts had shifts by then.
 *
 * That is `seed-training-kas --remove` again, which died on its first real
 * run for the same reason: what a script deletes is not what the accounts
 * own. Shared by the create path and the teardown so the two cannot drift.
 *
 * 046 refuses to move a PUBLISHED shift, and every shift here is published.
 * It uses the guard's own door — transaction-local, scoped to these people
 * — rather than disabling the trigger for everybody.
 */
async function clearOwned(ids) {
  if (!ids.length) return
  await db.query(`select set_config('app.roster_change_reason', 'seed-multi-shop', false)`)
  await db.query(`delete from work_schedules where staff_id = any($1::uuid[])`, [ids])
  await db.query(`delete from work_schedules where created_by = any($1::uuid[])`, [ids])
  await db.query(`select set_config('app.roster_change_reason', '', false)`)
  await db.query(`delete from profile_branches where profile_id = any($1::uuid[])`, [ids])
}

const seededIds = async () => (await db.query(
  `select p.id from profiles p join auth.users u on u.id = p.id
    where u.email like $1`, [`${TAG}-%@storeops-uat.invalid`])).rows.map((r) => r.id)

const PASSWORD = "MultiShop!2026"
const PEOPLE = [
  { key: "ink",    name: "Ink",    shops: ["Song Wat", "Talat Noi", "Siam Discovery"] },
  { key: "ploy",   name: "Ploy",   shops: ["Song Wat", "Talat Noi"] },
  { key: "jennie", name: "Jennie", shops: ["Song Wat", "Talat Noi"] },
  { key: "tang",   name: "Tang",   shops: ["Song Wat", "Talat Noi"] },
  // Fixture names — see the header. The shape is the business's; these
  // three are not anybody.
  { key: "fai",    name: "Fai",    shops: ["Song Wat", "Talat Noi"] },
  { key: "beam",   name: "Beam",   shops: ["Song Wat", "Talat Noi"] },
  { key: "mint",   name: "Mint",   shops: ["Song Wat", "Talat Noi"] },
]
const email = (k) => `${TAG}-${k}@storeops-uat.invalid`

if (remove) {
  await clearOwned(await seededIds())
  const r = await db.query(`delete from auth.users where email like $1`,
    [`${TAG}-%@storeops-uat.invalid`])
  console.log(`removed ${r.rowCount} account(s), their shops and their shifts`)
  await db.end(); process.exit(0)
}

// Re-running is a teardown followed by a build. Without this, the SECOND
// run dies deleting an account that now owns roster rows.
await clearOwned(await seededIds())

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
// ══════════════════════════════════════════════════════════════════════════
// A FORTNIGHT OF SHIFTS
// ══════════════════════════════════════════════════════════════════════════
//
// Seven people and an empty roster is the state every Management screen has
// already been seen in. The point of this fixture is to see them NOT empty.
//
// `shift` is am | pm | off — read from the table, not assumed. 046 guards
// published rows against being moved, so the seed announces itself through
// `app.roster_change_reason` exactly as the swap and day-off functions do,
// rather than disabling a trigger.
const { rows: [{ d0 }] } = await db.query(
  `select (date_trunc('week', business_today()) - interval '7 days')::date d0`)

await db.query(`select set_config('app.roster_change_reason', 'seed-multi-shop', false)`)

const ids = (await db.query(
  `select p.id, p.nickname, p.branch_id from profiles p join auth.users u on u.id = p.id
    where u.email like $1 order by u.email`, [`${TAG}-%@storeops-uat.invalid`])).rows
const shopIds = Object.fromEntries((await db.query(
  `select name, id from branches where name in ('Song Wat','Talat Noi','Siam Discovery')`
)).rows.map((r) => [r.name, r.id]))

let written = 0
for (const [i, person] of ids.entries()) {
  const p = PEOPLE.find((x) => x.name === person.nickname)
  for (let day = 0; day < 14; day++) {
    // Everybody gets one day off a week, on a different day each, so the
    // grid is not a block of identical rows.
    if (day % 7 === (i % 7)) {
      await db.query(
        `insert into work_schedules (staff_id, branch_id, date, shift, published_at, published_by, created_by)
         values ($1,$2,($3::date + $4::int), 'off', now(), $5, $5)`,
        [person.id, person.branch_id, d0, day, person.id])
      written++
      continue
    }
    // The shop ROTATES through the ones this person works at, so a week
    // visibly moves between shops mid-week — the thing that cannot be seen
    // on a per-branch roster at all.
    const shopName = p.shops[(day + i) % p.shops.length]
    await db.query(
      `insert into work_schedules (staff_id, branch_id, date, shift, published_at, published_by, created_by)
       values ($1,$2,($3::date + $4::int), $5, now(), $6, $6)`,
      [person.id, shopIds[shopName], d0, day, day % 2 ? "pm" : "am", person.id])
    written++
  }
}

// ── THERE CANNOT BE A CLASH, AND THAT IS A SCHEMA FACT ──────────────────
//
// This block used to seed one: Ink at two shops on the same day, so the
// roster redesign could be looked at in the state it exists to make
// visible.
//
// It is impossible. `work_schedules` carries
//
//     UNIQUE (staff_id, date)
//
// so one person has at most ONE shift per day, across every shop. The
// insert fails on `work_schedules_staff_id_date_key`.
//
// That is not a limitation to work around — it is the business rule,
// already enforced, and 045 relies on it (its comment: "the unique
// (staff_id, date) key stays satisfied"). A multi-shop KA works at one
// shop per day and moves between shops across the week.
//
// It is recorded here rather than silently dropped because the Management
// redesign asked "a clash — warn, or refuse?" as an open question, and the
// answer turns out to have been settled in the schema long before the
// question was asked.

await db.query(`select set_config('app.roster_change_reason', '', false)`)
console.log(`  ${written} shift(s) across ${ids.length} people — one shop per day,\n    moving between shops across the week. A same-day clash is impossible:\n    work_schedules is UNIQUE (staff_id, date).`)

console.log(`\n${PEOPLE.length} KAs seeded. Password for all: ${PASSWORD}`)
console.log(`Remove with: node scripts/uat/seed-multi-shop-kas.mjs --remove`)
await db.end()
