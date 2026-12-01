"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { can } from "@/lib/permissions"
import type { Profile } from "@/types/database"

export interface PeopleResult { ok: boolean; error?: string }

/**
 * Every refusal here comes from the DATABASE, not from a check repeated in
 * TypeScript.
 *
 * 042's trigger, as 064 rewrote it, decides who may change what: role and
 * email are an administrator's; branch, employment type, start date and work
 * days need `people.manage` AND a different person. Re-deciding any of that
 * in this file would be a second answer free to drift from the first, and the
 * database's is the one that actually holds.
 *
 * So these functions send the change and report what came back. The screen
 * hides what you cannot do; the trigger is what makes that true.
 */

/** Columns an administrator alone may set. */
interface IdentityPatch { portalRole?: string }

/** Columns `people.manage` may set, on somebody else. */
interface EmploymentPatch {
  branchId?: string | null
  employmentType?: string | null
  defaultWorkDays?: number | null
}

export async function updatePerson(
  personId: string,
  patch: IdentityPatch & EmploymentPatch,
): Promise<PeopleResult> {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ok: false, error: "Not signed in." }

  const row: Record<string, unknown> = {}
  if (patch.portalRole !== undefined)      row.portal_role = patch.portalRole
  if (patch.branchId !== undefined)        row.branch_id = patch.branchId
  if (patch.employmentType !== undefined)  row.employment_type = patch.employmentType
  if (patch.defaultWorkDays !== undefined) row.default_work_days = patch.defaultWorkDays
  if (Object.keys(row).length === 0) return { ok: true }

  const { error } = await supabase.from("profiles").update(row).eq("id", personId)
  if (error) return { ok: false, error: error.message }

  // An UPDATE filtered to zero rows by RLS returns no error — PostgREST
  // reports success for having changed nothing. So read the row back rather
  // than inferring that it worked.
  const { data: after } = await supabase
    .from("profiles")
    .select("portal_role, branch_id, employment_type, default_work_days")
    .eq("id", personId)
    .maybeSingle()
  if (!after) return { ok: false, error: "Saved nothing — that person is not visible to you." }

  revalidatePath("/people")
  return { ok: true }
}

/**
 * Deactivating records what the person WAS, so reactivating is not a guess.
 *
 * The recording is done by a trigger (063), not here — a deactivation done in
 * the Supabase dashboard has to leave the same trail, and the dashboard is
 * exactly where it happens when something has gone wrong.
 */
export async function deactivatePerson(personId: string): Promise<PeopleResult> {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ok: false, error: "Not signed in." }
  if (user.id === personId) {
    return { ok: false, error: "You cannot deactivate yourself." }
  }

  const { error } = await supabase
    .from("profiles").update({ portal_role: "inactive" }).eq("id", personId)
  if (error) return { ok: false, error: error.message }

  const { data: after } = await supabase
    .from("profiles").select("portal_role").eq("id", personId).maybeSingle()
  if (after?.portal_role !== "inactive") {
    return { ok: false, error: "Nothing changed — only an administrator can deactivate." }
  }

  revalidatePath("/people")
  return { ok: true }
}

/** Reactivating restores the stored role. It never invents one. */
export async function reactivatePerson(personId: string): Promise<PeopleResult> {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ok: false, error: "Not signed in." }

  const { data: person } = await supabase
    .from("profiles").select("portal_role, role_before_inactive").eq("id", personId).maybeSingle()
  if (!person) return { ok: false, error: "That person is not visible to you." }
  if (person.portal_role !== "inactive") return { ok: false, error: "They are not deactivated." }

  // Anybody deactivated before 063 has no stored role. Say so and ask for a
  // choice rather than putting them back as something plausible — that guess
  // is the bug this screen exists to stop making.
  if (!person.role_before_inactive) {
    return {
      ok: false,
      error: "No stored role — they were deactivated before this was recorded. "
           + "Choose a role for them instead.",
    }
  }

  const { error } = await supabase
    .from("profiles").update({ portal_role: person.role_before_inactive }).eq("id", personId)
  if (error) return { ok: false, error: error.message }

  revalidatePath("/people")
  return { ok: true }
}

/**
 * Invite somebody. This is the only thing in store-ops that creates an
 * account, and it finishes the kcp-portal retirement — that invite route was
 * the last reason to keep its /admin screen alive.
 *
 * ── NO ROLE, NO BRANCH ────────────────────────────────────────────────────
 *
 * Deliberately. They arrive with nothing and get a role in this screen
 * afterwards. An invite form that also assigns a role is two decisions in one
 * form, and the second one gets rushed — which is how somebody ends up a
 * manager because it was the next option in a list.
 *
 * 071's trigger creates the profile row, so there is no second step to miss
 * and no window where an account exists without one.
 *
 * ── THE CAPABILITY IS CHECKED HERE, NOT BY RLS ────────────────────────────
 *
 * The admin client bypasses every policy, so RLS cannot protect this call.
 * The check below IS the gate — which is why it reads the caller's own
 * profile through their own session first.
 */
export async function invitePerson(input: {
  email: string
  fullName?: string
}): Promise<PeopleResult> {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ok: false, error: "Not signed in." }

  const { data: me } = await supabase
    .from("profiles").select("*").eq("id", user.id).single()
  if (!can(me as Profile | null, "people.manage")) {
    return { ok: false, error: "You do not have permission to invite people." }
  }

  const email = input.email.trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return { ok: false, error: "That does not look like an email address." }
  }

  // 056 made profiles unique on lower(email). Catching it here gives a
  // sentence somebody can act on instead of a constraint name — and reading
  // through the user's own client means RLS still applies to the lookup.
  const { data: existing } = await supabase
    .from("profiles").select("id, full_name, portal_role").ilike("email", email).maybeSingle()
  if (existing) {
    return {
      ok: false,
      error: `${existing.full_name ?? email} already has an account`
           + (existing.portal_role ? "." : " and is waiting for a role."),
    }
  }

  let admin
  try {
    admin = createAdminClient()
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Cannot invite." }
  }

  const { error } = await admin.auth.admin.inviteUserByEmail(email, {
    data: input.fullName?.trim() ? { full_name: input.fullName.trim() } : undefined,
  })
  if (error) {
    // The common one is email delivery, and "AuthApiError" tells nobody that.
    return {
      ok: false,
      error: error.message.toLowerCase().includes("email")
        ? `${error.message} — check that an SMTP sender is configured for this project.`
        : error.message,
    }
  }

  revalidatePath("/people")
  return { ok: true }
}

// ── Remove ──────────────────────────────────────────────────────────────────

export interface Footprint { table: string; column: string; rows: number }

/**
 * What would be lost by deleting this person — before anybody is asked to
 * confirm.
 *
 * Shown in the confirmation, because "Remove" has two very different
 * outcomes and which one you get depends on a fact nobody can see. A dialog
 * that says "are you sure?" without saying WHICH thing it is about to do is
 * a dialog people learn to click through.
 */
export async function personFootprint(
  personId: string
): Promise<{ ok: true; rows: Footprint[]; total: number } | { ok: false; error: string }> {
  const supabase = createClient()
  const { data, error } = await supabase.rpc("person_footprint", { p_person: personId })
  if (error) return { ok: false, error: error.message }
  const rows = ((data ?? []) as { table_name: string; column_name: string; rows_found: number }[])
    .map((r) => ({ table: r.table_name, column: r.column_name, rows: Number(r.rows_found) }))
  return { ok: true, rows, total: rows.reduce((a, r) => a + r.rows, 0) }
}

/**
 * Remove a person: really delete them, or hide them and keep their records.
 *
 * The DATABASE decides which, by counting every row that points at them
 * (098). The application does not guess and does not try the delete and
 * read the error — 059 made all 62 keys RESTRICT, so the error would name
 * one constraint when the honest answer is a list.
 *
 * ── THE ORDER MATTERS ───────────────────────────────────────────────────
 *
 * `profiles.id -> auth.users` is CASCADE, so deleting the AUTH user deletes
 * the profile. The profile goes first, inside `remove_person`; only if that
 * returns 'deleted' is the auth user removed. The other order would leave,
 * on any failure, an account that can still sign in with no profile — which
 * is precisely the state `071` and `086` exist to prevent.
 *
 * If the auth delete then fails, the person is already gone from every
 * screen and the leftover account cannot sign in to anything, because
 * `layout.tsx` requires a profile row. That is the safe side to fail on,
 * and it is reported rather than swallowed.
 */
export async function removePerson(
  personId: string
): Promise<PeopleResult & { outcome?: "deleted" | "hidden"; kept?: number }> {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ok: false, error: "Not signed in." }
  if (user.id === personId) return { ok: false, error: "You cannot remove yourself." }

  const before = await personFootprint(personId)
  const kept = before.ok ? before.total : undefined

  const { data, error } = await supabase.rpc("remove_person", { p_person: personId })
  if (error) return { ok: false, error: error.message }
  const outcome = data as "deleted" | "hidden"

  if (outcome === "deleted") {
    const admin = createAdminClient()
    const { error: authErr } = await admin.auth.admin.deleteUser(personId)
    if (authErr) {
      // Said out loud, not swallowed. The profile is gone, so they are off
      // every screen and cannot sign in — but the account still exists and
      // somebody has to know.
      return {
        ok: true, outcome, kept,
        error: `Removed, but their sign-in account could not be deleted: ${authErr.message}`,
      }
    }
  }

  revalidatePath("/people")
  return { ok: true, outcome, kept }
}

// ── which shops a person works at ───────────────────────────────────────────

/**
 * Assign the shops somebody works at, besides their home shop.
 *
 * ── THIS IS THE MOST POWERFUL WRITE IN THE APPLICATION ────────────────────
 *
 * `can_access_branch` is read by 67 policies, and 102 made it consult
 * `profile_branches`. A row here widens what that person may see AND write,
 * everywhere, at once. So:
 *
 *   - the capability is checked by the POLICY, not here. `people.manage` on
 *     three explicit write policies is the rule; this function cannot be
 *     the rule, because a server action is not the only way to reach a
 *     table.
 *   - the HOME shop is never written here. It is `profiles.branch_id`,
 *     edited by `updatePerson`, and 62 foreign keys depend on it. Storing
 *     it in both places would be two answers to one question.
 *   - the result is read back. An UPDATE filtered to zero rows by RLS
 *     returns no error, so "no error" is not evidence the write happened —
 *     this project has the rule written down and has still been caught by
 *     it.
 */
export async function setPersonBranches(
  personId: string, branchIds: string[]
): Promise<PeopleResult & { assigned?: number }> {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ok: false, error: "Not signed in." }

  // The home shop is not an assignment. Including it would make the person
  // appear twice in every picker and would survive a change of home shop as
  // a stale extra.
  const { data: person } = await supabase
    .from("profiles").select("branch_id").eq("id", personId).maybeSingle()
  const home = (person as { branch_id: string | null } | null)?.branch_id ?? null
  const wanted = [...new Set(branchIds.filter((b) => b && b !== home))]

  const { data: existingRows } = await supabase
    .from("profile_branches").select("branch_id").eq("profile_id", personId)
  const existing = ((existingRows ?? []) as { branch_id: string }[]).map((r) => r.branch_id)

  const toAdd = wanted.filter((b) => !existing.includes(b))
  const toDrop = existing.filter((b) => !wanted.includes(b))

  if (toDrop.length) {
    const { error } = await supabase.from("profile_branches")
      .delete().eq("profile_id", personId).in("branch_id", toDrop)
    if (error) return { ok: false, error: error.message }
  }
  if (toAdd.length) {
    const { error } = await supabase.from("profile_branches").insert(
      toAdd.map((branch_id) => ({ profile_id: personId, branch_id, assigned_by: user.id })))
    if (error) return { ok: false, error: error.message }
  }

  // Read it back. RLS refuses by filtering, not by erroring.
  const { data: after } = await supabase
    .from("profile_branches").select("branch_id").eq("profile_id", personId)
  const got = ((after ?? []) as { branch_id: string }[]).map((r) => r.branch_id).sort()
  if (got.join("|") !== [...wanted].sort().join("|")) {
    return {
      ok: false,
      error: "Nothing changed — assigning shops needs People management.",
    }
  }

  revalidatePath("/people")
  return { ok: true, assigned: got.length }
}
