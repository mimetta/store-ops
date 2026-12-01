#!/usr/bin/env node
/**
 * Is the live system ready for shops to start recording? READ ONLY.
 *
 *   PROD_DB_URL=… node scripts/prod/readiness.mjs
 *
 * Every statement here is a SELECT. It is safe to run against production
 * and it refuses to run anywhere else, because the whole point is to
 * describe the database people are about to use — UAT's answer would be a
 * different system wearing the same name.
 */
import { readFileSync, existsSync } from "node:fs"
import pg from "pg"

const url = process.env.PROD_DB_URL
  ?? (existsSync(process.env.HOME + "/.store-ops-prod-db-url")
      ? readFileSync(process.env.HOME + "/.store-ops-prod-db-url", "utf8").trim() : "")
if (!url.includes("gwncamipwckpknxpiksv")) {
  console.error("REFUSING: this is not production. The point of this report is production.")
  process.exit(2)
}
const db = new pg.Client({ connectionString: url })
await db.connect()

console.log("\n══ 1. Every KA, with their role and their shops ══\n")
const { rows: people } = await db.query(`
  select p.full_name, p.nickname, u.email, p.portal_role,
         home.name as home_shop,
         coalesce(string_agg(b.name, ', ' order by b.name), '') as also
    from profiles p
    join auth.users u on u.id = p.id
    left join branches home on home.id = p.branch_id
    left join profile_branches pb on pb.profile_id = p.id
    left join branches b on b.id = pb.branch_id
   where p.portal_role in ('ka','supervisor') and p.removed_at is null
   group by p.id, p.full_name, p.nickname, u.email, p.portal_role, home.name
   order by p.portal_role, p.full_name`)
console.table(people.map((p) => ({
  name: p.nickname || p.full_name || p.email,
  role: p.portal_role,
  home: p.home_shop ?? "— NONE —",
  also: p.also || "—",
  shops: (p.home_shop ? 1 : 0) + (p.also ? p.also.split(", ").length : 0),
})))
const noHome = people.filter((p) => !p.home_shop)
if (noHome.length) {
  console.log(`  ${noHome.length} have NO home shop. can_access_branch(null) is false,`)
  console.log(`  so they see only themselves until one is set — go-live D26.`)
}

console.log("\n══ 2. The product master ══\n")
const { rows: [prod] } = await db.query(`
  select count(*)::int total,
         count(*) filter (where active)::int active,
         count(*) filter (where selling_price is not null)::int priced
    from products`)
console.log(`  ${prod.total} products, ${prod.active} active, ${prod.priced} with a selling price.`)
const { rows: [sync] } = await db.query(`
  select max(last_synced_at) last_sync,
         count(*) filter (where source = 'acccloud')::int from_acccloud
    from products`)
console.log(`  ${sync.from_acccloud} came from AccCloud; last sync ${sync.last_sync ?? "NEVER"}.`)

console.log("\n══ 3. What is already recorded ══\n")
const { rows: [counts] } = await db.query(`
  select (select count(*) from sales_bills)        bills,
         (select count(*) from sales_bill_lines)   lines,
         (select count(*) from sales_imports)      imports,
         (select count(*) from shop_traffic)       traffic,
         (select count(*) from bill_nationalities) countries,
         (select count(*) from customer_feedback)  feedback,
         (select count(*) from work_schedules)     shifts`)
console.table([counts])

console.log("\n══ 4. Branches ══\n")
console.table((await db.query(
  `select name, store_type, pos_branch_code, pos_export, active
     from branches order by active desc, name`)).rows)

await db.end()
console.log()
