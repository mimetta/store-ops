#!/usr/bin/env node
/**
 * The feedback form, as a signed-in KA: scent, the privacy line, the new
 * product categories, and telling the lookalike places apart.
 *
 * ── A VOCABULARY IN THE PAYLOAD IS NOT A FIELD ON THE SCREEN ──────────────
 *
 * The first version of this asserted `body.includes("Charlene Rose")` and
 * passed — while the Scent select was inside the collapsed "Add detail"
 * section and never rendered at all. React serialises the whole `vocab`
 * prop into the RSC payload, so every scent name is in the HTML whether or
 * not anything shows it.
 *
 * So everything here is matched INSIDE the control it belongs to: the
 * `<select>` for scent, the right `<optgroup>` for a touchpoint. Same
 * family as "a grep for a symbol finds the comment explaining it".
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
  console.log(`  ${ok ? "PASS" : "FAIL"} | ${what.padEnd(54)} | ${detail}`)
  if (!ok) fail++
}

const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
const { error: e } = await sb.auth.signInWithPassword({
  email: "ka@storeops-uat.invalid", password: "Bamboo-River-8365" })
if (e) { console.error(e.message); process.exit(1) }
const { data: s } = await sb.auth.getSession()
const cookie = `sb-${ref}-auth-token=base64-${Buffer.from(JSON.stringify(s.session)).toString("base64")}`
const body = await (await fetch(`${BASE}/feedback`, { headers: { cookie } })).text()

/** The markup of one `<select>`, found by an option only it contains. */
const selectAround = (needle) => {
  const at = body.indexOf(needle)
  if (at < 0) return ""
  const open = body.lastIndexOf("<select", at)
  const close = body.indexOf("</select>", at)
  return open < 0 || close < 0 ? "" : body.slice(open, close)
}

console.log("\n── what the customer said ──")
ck(body.includes("Do not write customer names or contact details."),
   "the privacy line is on the form", "under the box, not a placeholder")

console.log("\n── scent ──")
const scentSelect = selectAround("Not about a scent")
ck(scentSelect.length > 0, "the Scent field is RENDERED, not just in the payload",
   scentSelect ? "found the select" : "no select — is it inside Add detail?")
const { rows: scents } = await db.query(
  `select code, label from feedback_scents where active order by sort_order`)
const missing = scents.filter((v) => !scentSelect.includes(`>${v.label}<`))
ck(missing.length === 0, `…offering all ${scents.length} scents`,
   missing.length ? `missing: ${missing.map((m) => m.label).join(", ")}` : "every one")
ck(scentSelect.includes('value=""') && scentSelect.includes("Not about a scent"),
   "…and blank says what blank MEANS", "not an em dash")

console.log("\n── the new product categories ──")
const prodSelect = selectAround("not known")
for (const want of ["Hair &amp; Body Mist", "Body Lotion", "Fabric Fragrance",
                    "Dish Soap", "Surface Cleaner"]) {
  ck(prodSelect.includes(`>${want}<`), `…${want.replace("&amp;", "&")}`)
}

console.log("\n── telling the lookalike places apart ──")
const tpSelect = selectAround("Our shops")
const shops = tpSelect.slice(tpSelect.indexOf("Our shops"), tpSelect.indexOf("Other places"))
const other = tpSelect.slice(tpSelect.indexOf("Other places"))
ck(shops.includes(">Lofteyes<"), "Lofteyes is under Our shops")
ck(!shops.includes("Loft eyes Thong Lor"), "…and Loft eyes Thong Lor is not")
ck(other.includes(">Loft eyes Thong Lor<"), "…it is under Other places")
for (const want of ["Comma And - DCP", "Central World", "Unusual &amp; Friend",
                    "Warehouse 30_6"]) {
  ck(other.includes(`>${want}<`), `…and ${want.replace("&amp;", "&")} is offered`)
}
// The pair this does NOT separate. Stated as a known limit rather than left
// for somebody to meet in front of a customer.
ck(other.includes(">DCP<") && other.includes(">Comma And - DCP<"),
   "DCP and Comma And - DCP are both under Other places",
   "only their labels tell them apart — hint is empty by design")

await sb.auth.signOut(); await db.end()
console.log(`\n${fail ? `${fail} FAILED` : "all passed"}`)
process.exit(fail ? 1 : 0)
