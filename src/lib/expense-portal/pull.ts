import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"

/**
 * Read goals and revenue from the Expense portal.
 *
 * Contract: mimetta/expense-portal › docs/external-api.md, v1.
 * Design and the four answers: docs/expense-portal-integration.md.
 *
 * ── THE RULE EVERY FAILURE PATH OBEYS ────────────────────────────────────
 *
 * A figure we could not read is ABSENT. Absent is never zero. Nothing here
 * writes a figure it did not read, and nothing here leaves a stale figure
 * looking fresh — `synced_at` moves only when a figure does.
 */

/** The portal's shape, as the contract documents it. Nothing is assumed. */
interface PortalMonth {
  month: number
  goal: number | null
  actual: number | null
  actual_source: "sheet" | "manual" | null
}
interface PortalChannel {
  company: string
  category: string
  sub_category: string
  channel: string
  active: boolean
  status: string | null
  months: PortalMonth[]
}
interface PortalFreshness {
  last_successful_sync_at: string | null
  age_hours: number | null
  stale: boolean
  last_attempt_at: string | null
  last_attempt_status: string
  channels_not_in_sheet: number
}
interface PortalResponse {
  version: string
  fiscal_year: number
  currency: string
  channels: PortalChannel[]
  freshness: PortalFreshness
}

export interface PullReport {
  outcome: "success" | "refused" | "unreachable" | "unexpected"
  httpStatus?: number
  message?: string
  fiscalYear: number
  channelsSeen?: number
  shopsLinked: number
  goalsWritten: number
  revenueWritten: number
  revenueOmitted: number
  /** Shops with a link whose channel the portal did not return. */
  missingChannels: string[]
  /** Shops with no link at all — visible, never assumed. */
  notLinked: string[]
  /** Channels the portal has that no shop here claims. */
  unclaimedChannels: string[]
  portal?: {
    lastSuccessAt: string | null
    stale: boolean
    lastAttempt: string
    channelsNotInSheet: number
  }
  /** True when nothing was written because this was a dry run. */
  dryRun: boolean
}

/**
 * Is this month's actual a figure we can stand behind?
 *
 * The contract is explicit, and this is answer 4 made exact:
 *
 *   null                      → not known. Never 0.
 *   0 from the SHEET          → unusable. "The source spreadsheet writes
 *                               0.00 into every cell it has no figure for",
 *                               so a partner posting late is
 *                               indistinguishable from one that sold
 *                               nothing. The portal investigated this and
 *                               deliberately did not guess.
 *   0 typed by a PERSON       → a real zero. Somebody vouched for it.
 *   anything above zero       → a figure.
 */
export function readActual(m: PortalMonth): { amount: number | null; omitted: string | null } {
  if (m.actual === null) {
    return { amount: null, omitted: "the portal has no figure for this month yet" }
  }
  if (m.actual === 0 && m.actual_source !== "manual") {
    return {
      amount: null,
      omitted: 'the portal reported 0 from the sheet, which it cannot tell from "not posted yet"',
    }
  }
  return { amount: m.actual, omitted: null }
}

const BASE = () => process.env.EXPENSE_PORTAL_BASE_URL?.replace(/\/+$/, "")
const KEY = () => process.env.EXPENSE_PORTAL_API_KEY

export async function pullFromPortal(opts: {
  fiscalYear: number
  dryRun: boolean
  runBy?: string | null
}): Promise<PullReport> {
  const base = BASE()
  const key = KEY()
  const report: PullReport = {
    outcome: "unexpected", fiscalYear: opts.fiscalYear,
    shopsLinked: 0, goalsWritten: 0, revenueWritten: 0, revenueOmitted: 0,
    missingChannels: [], notLinked: [], unclaimedChannels: [],
    dryRun: opts.dryRun,
  }

  // Not configured is not "no figures". It is a refusal to run, and it says
  // which variable is missing — never the value of either.
  if (!base || !key) {
    report.outcome = "refused"
    report.message = !base
      ? "EXPENSE_PORTAL_BASE_URL is not set on this deployment."
      : "EXPENSE_PORTAL_API_KEY is not set on this deployment."
    await record(report, opts.runBy)
    return report
  }

  const db = createAdminClient()

  // rows: bounded — thirteen shops.
  const { data: shops } = await db
    .from("branches")
    .select("id, name, portal_channel, sales_source")
    .eq("active", true)
    // store-type: own_store, consignment and popup can all be linked to a
    // channel and all carry a goal. Only office is excluded, by NEGATION, so
    // a value added later is included rather than quietly dropped.
    .neq("store_type", "office")
    .order("name")

  const linked = (shops ?? []).filter((b) => b.portal_channel)
  report.shopsLinked = linked.length
  report.notLinked = (shops ?? []).filter((b) => !b.portal_channel).map((b) => b.name)

  let body: PortalResponse
  try {
    // `company` is deliberately NOT passed. Our key is scoped to Physical
    // store, so this is already every channel we may read, and a channel
    // name that exists under both companies is caught below rather than
    // silently resolved to whichever came first.
    const res = await fetch(
      `${base}/api/external/v1/revenue?fiscal_year=${opts.fiscalYear}`,
      { headers: { "x-api-key": key }, cache: "no-store" })

    if (!res.ok) {
      report.httpStatus = res.status
      report.outcome = res.status === 401 || res.status === 503 ? "refused" : "unexpected"
      report.message =
        res.status === 401 ? "The portal refused our key."
        : res.status === 503 ? "The portal has no key configured for us."
        : res.status === 429 ? "Over the portal's rate limit — nothing was read."
        : `The portal answered HTTP ${res.status}.`
      await record(report, opts.runBy)
      return report
    }
    body = (await res.json()) as PortalResponse
  } catch (e) {
    // DNS, timeout, refused connection, unparseable body. Previous figures
    // stand, with their old synced_at, which is what makes them visibly old.
    report.outcome = "unreachable"
    report.message = `Could not reach the portal: ${(e as Error).message}`
    await record(report, opts.runBy)
    return report
  }

  // The contract asks for exactly this: "a consumer that rejects anything
  // other than its expected version is doing the right thing". A v2 will
  // serve alongside v1, so there is no rush and no reason to guess.
  if (body.version !== "v1") {
    report.outcome = "unexpected"
    report.message = `The portal answered version "${body.version}"; this reads v1. Nothing was written.`
    await record(report, opts.runBy)
    return report
  }

  const channels = body.channels ?? []
  report.channelsSeen = channels.length
  report.portal = {
    lastSuccessAt: body.freshness?.last_successful_sync_at ?? null,
    stale: body.freshness?.stale ?? true,
    lastAttempt: body.freshness?.last_attempt_status ?? "unknown",
    channelsNotInSheet: body.freshness?.channels_not_in_sheet ?? 0,
  }

  const byName = new Map<string, PortalChannel[]>()
  for (const c of channels) {
    const list = byName.get(c.channel) ?? []
    list.push(c)
    byName.set(c.channel, list)
  }
  report.unclaimedChannels = [...byName.keys()]
    .filter((n) => !linked.some((b) => b.portal_channel === n))

  const goals: Record<string, unknown>[] = []
  const revenue: Record<string, unknown>[] = []
  const now = new Date().toISOString()

  for (const shop of linked) {
    const matches = byName.get(shop.portal_channel as string) ?? []
    if (matches.length === 0) {
      // A channel that was renamed, retired, or never existed. The wrong
      // answer is to treat it as zero; this shop simply gets nothing and is
      // named in the report.
      report.missingChannels.push(`${shop.name} → "${shop.portal_channel}"`)
      continue
    }
    if (matches.length > 1) {
      report.missingChannels.push(
        `${shop.name} → "${shop.portal_channel}" matched ${matches.length} channels ` +
        `(${matches.map((m) => m.company).join(", ")}) — ambiguous, nothing written`)
      continue
    }
    const ch = matches[0]

    for (const m of ch.months ?? []) {
      const period = `${opts.fiscalYear}-${String(m.month).padStart(2, "0")}-01`

      // ── GOALS: every shop, answer 2 ────────────────────────────────────
      // A goal of 0 is not a goal. commission_inputs already treats
      // `goal_amount > 0` as the condition for a pool, so writing a zero
      // would be writing a row that means "no pool" in a column that means
      // "the target". Left absent instead.
      if (m.goal !== null && m.goal > 0) {
        goals.push({
          branch_id: shop.id, period_month: period, goal_amount: m.goal,
          source: "expense_portal", source_ref: ch.channel, synced_at: now,
        })
      }

      // ── REVENUE: only where the Shop page says so, answer 3 ────────────
      if (shop.sales_source === "expense_portal") {
        const { amount, omitted } = readActual(m)
        // A future month the portal has nothing for is not news. Only months
        // it has said something about, or that have begun, are recorded.
        const isFuture = period > new Date().toISOString().slice(0, 10)
        if (amount === null && isFuture) continue
        revenue.push({
          branch_id: shop.id, period_month: period,
          amount, omitted,
          actual_source: m.actual_source, source_ref: ch.channel, synced_at: now,
        })
        if (amount === null) report.revenueOmitted++
        else report.revenueWritten++
      }
    }
  }

  report.goalsWritten = goals.length

  if (!opts.dryRun) {
    // Upsert, never accumulate: a pulled month can change afterwards — the
    // portal imports the current month as it stands, a goal takes effect the
    // moment it is saved, and an admin can type over an imported actual.
    if (goals.length) {
      const { error } = await db.from("branch_monthly_goals")
        .upsert(goals, { onConflict: "branch_id,period_month" })
      if (error) {
        report.outcome = "unexpected"
        report.message = `Writing goals failed: ${error.message}`
        await record(report, opts.runBy)
        return report
      }
    }
    if (revenue.length) {
      const { error } = await db.from("branch_monthly_revenue")
        .upsert(revenue, { onConflict: "branch_id,period_month" })
      if (error) {
        report.outcome = "unexpected"
        report.message = `Writing revenue failed: ${error.message}`
        await record(report, opts.runBy)
        return report
      }
    }
  } else {
    report.goalsWritten = goals.length
  }

  report.outcome = "success"
  await record(report, opts.runBy)
  return report
}

/** Every attempt is recorded, successful or not. A run nobody can see is a run nobody trusts. */
async function record(r: PullReport, runBy?: string | null) {
  if (r.dryRun) return
  const db = createAdminClient()
  await db.from("portal_sync_runs").insert({
    fiscal_year: r.fiscalYear,
    outcome: r.outcome,
    http_status: r.httpStatus ?? null,
    message: r.message ?? null,
    channels_seen: r.channelsSeen ?? null,
    shops_linked: r.shopsLinked,
    goals_written: r.goalsWritten,
    revenue_written: r.revenueWritten,
    revenue_omitted: r.revenueOmitted,
    portal_last_success_at: r.portal?.lastSuccessAt ?? null,
    portal_stale: r.portal?.stale ?? null,
    portal_last_attempt: r.portal?.lastAttempt ?? null,
    channels_not_in_sheet: r.portal?.channelsNotInSheet ?? null,
    run_by: runBy ?? null,
  })
}
