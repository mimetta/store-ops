import { createClient } from '@/lib/supabase/client'

/**
 * Record something a person did, in the audit trail.
 *
 * ── WHY THIS IS AN RPC AND NOT AN INSERT ────────────────────────────────
 *
 * It used to build the row here and insert it:
 *
 *     user_id:   user.id
 *     user_name: profile?.full_name || user.email
 *
 * Both are values the BROWSER chose, against a table whose insert policy
 * was `with check (true)`. The real id went in because this helper read it
 * from the session — but nothing enforced that, and the request is an
 * ordinary PostgREST insert anyone can craft with their own token and
 * somebody else's name in it.
 *
 * That was survivable while the table held settings changes. 123 made it
 * THE RECORD of a removed cash count — who removed it, why, what it said —
 * and a trail that accepts forged rows is not evidence.
 *
 * `log_activity` (124) takes no user parameter at all. The signer comes
 * from auth.uid() inside the function and the name from their profile, so
 * there is no argument left to lie in. The table now has no insert policy:
 * this is the only way in.
 */
export async function logActivity({
  action,
  module,
  recordId,
  recordLabel,
  oldValue,
  newValue,
  branchId,
}: {
  action: string
  module: string
  recordId?: string
  recordLabel?: string
  oldValue?: Record<string, unknown>
  newValue?: Record<string, unknown>
  branchId?: string
}) {
  const supabase = createClient()
  // No getUser() and no profile read: the function resolves both, and two
  // round trips to tell the database something it already knows were pure
  // cost. A signed-out caller is refused by the function, which is the
  // same outcome the old `if (!user) return` produced.
  await supabase.rpc('log_activity', {
    p_action: action,
    p_module: module,
    p_record_id: recordId ?? null,
    p_record_label: recordLabel ?? null,
    p_old_value: oldValue ?? null,
    p_new_value: newValue ?? null,
    p_branch_id: branchId ?? null,
  })
}
