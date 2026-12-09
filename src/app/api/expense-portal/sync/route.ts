import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { can } from "@/lib/permissions"
import { pullFromPortal } from "@/lib/expense-portal/pull"
import type { Profile } from "@/types/database"

/**
 * POST /api/expense-portal/sync
 *
 *   { "fiscalYear": 2026, "dryRun": true }   report, write nothing  (default)
 *   { "fiscalYear": 2026, "dryRun": false }  apply
 *
 * Following /api/acccloud/sync: a route rather than a server action, because
 * this is an administrative job triggered deliberately, and a dry run by
 * default because a pull that silently rewrote every shop's goal on its
 * first invocation is the wrong default for something that decides pay.
 *
 * Not a cron. The portal syncs daily and `stale` means over 48 hours, so
 * nothing is gained by running this more often than a person would — and a
 * figure that moves pay should move while somebody is watching.
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 120

export async function POST(request: Request) {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 })

  const { data: profile } = await supabase
    .from("profiles").select("*").eq("id", user.id).single()

  // `settings` is what gates the AccCloud sync and the Shop page where the
  // channel link is set. Reading a goal is a separate, wider permission.
  if (!can(profile as Profile | null, "settings")) {
    return NextResponse.json({ error: "You cannot run this." }, { status: 403 })
  }

  const body = await request.json().catch(() => ({}))
  const fiscalYear = Number(body?.fiscalYear) || new Date().getFullYear()
  const dryRun = body?.dryRun !== false

  const report = await pullFromPortal({
    fiscalYear, dryRun, runBy: profile ? (profile as Profile).id : null,
  })

  // 200 even on a failed pull: the REQUEST succeeded and the report is the
  // answer. A 500 here would lose the report, which is the only thing that
  // says what went wrong.
  return NextResponse.json(report)
}
