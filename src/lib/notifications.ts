/**
 * Notifications: the two halves, and the one number.
 *
 * ── TWO MECHANISMS, BECAUSE THERE ARE TWO KINDS OF THING ──────────────────
 *
 * **To-dos are worked out live.** `my_todos()` asks the base tables, every
 * time anybody looks. There are no rows, so there is nothing to go stale —
 * a to-do IS the screen's own question asked again, and it disappears the
 * moment the work is done. That is the owner's decision and it is the right
 * one for this half.
 *
 * **Events are stored**, one row each, written by triggers in 114. "Your
 * leave was refused" happened at a moment; live, it would vanish exactly
 * when the person needs it.
 *
 * The price of the live half, stated once here as it is in the design:
 * **there is no record that anybody was told** a task was outstanding.
 *
 * ── WHY THESE ARE RPCs AND NOT `.from()` CHAINS ───────────────────────────
 *
 * Both questions are branch-scoped, capability-gated and date-sensitive. A
 * client-side version would re-derive all three and drift from the database
 * — which is the defect `permissions.ts` exists to prevent on the other
 * side. The scoping lives in SQL and this file only renders the answer.
 */
import type { SupabaseClient } from "@supabase/supabase-js"

export interface Todo {
  branch_id: string
  branch_name: string
  /** null for a to-do that is not about a day, like a missing closing time. */
  for_date: string | null
  kind: string
  label: string
  href: string
  /** Yesterday or earlier. Shown first and worded differently. */
  is_backlog: boolean
}

export interface StoredNotification {
  id: string
  kind: string
  subject_id: string | null
  subject_key: string
  branch_id: string | null
  title: string
  href: string | null
  created_at: string
  read_at: string | null
  dismissed_at: string | null
}

export interface Inbox {
  todos: Todo[]
  events: StoredNotification[]
  /** Unread events plus outstanding to-dos. One number, as designed. */
  badge: number
  /** True when a read failed, so an empty list is never shown as "all done". */
  failed: boolean
}

export const EMPTY_INBOX: Inbox = { todos: [], events: [], badge: 0, failed: false }

/**
 * Both halves, for the signed-in person.
 *
 * On failure this returns `failed: true` rather than an empty inbox.
 * "Nothing to do" and "the query broke" look identical on a screen, and this
 * project has shipped that confusion four times — an empty list is a
 * question, not a pass.
 *
 * rows: bounded — my_todos() caps its backlog at 3 days x one STAFFED shop
 * x 6 kinds (116 cut it from 14; a shop unkeyed for a fortnight produced 55
 * rows in one list), and my_notifications() ages out at 90 days. Declared
 * in check-unpaged-reads' RPC map.
 */
export async function readInbox(sb: SupabaseClient): Promise<Inbox> {
  const [todoRes, eventRes] = await Promise.all([
    sb.rpc("my_todos"),
    sb.rpc("my_notifications"),
  ])

  if (todoRes.error || eventRes.error) {
    return { ...EMPTY_INBOX, failed: true }
  }

  const todos = (todoRes.data ?? []) as Todo[]
  const events = (eventRes.data ?? []) as StoredNotification[]

  return {
    todos,
    events,
    badge: todos.length + events.filter((e) => !e.read_at).length,
    failed: false,
  }
}

/**
 * Just the number, for the nav badge.
 *
 * Deliberately the same two calls rather than a cheaper count query: a badge
 * that disagrees with the page it links to is worse than no badge, and two
 * different queries are two chances to disagree.
 */
export async function readBadge(sb: SupabaseClient): Promise<number> {
  const { badge, failed } = await readInbox(sb)
  // A failed read shows no badge. Showing a number nobody can act on, or a
  // zero that means "broken", are both worse than silence here — the page
  // itself says what went wrong.
  return failed ? 0 : badge
}

/** How a to-do is worded depends on whether it is today's or a leftover. */
export function todoWording(todo: Todo): string {
  if (!todo.for_date) return todo.label          // not about a day at all
  if (!todo.is_backlog) return todo.label
  return `${todo.label} — ${dayWords(todo.for_date)}`
}

/** "yesterday", or a date. Pinned to en-GB, like every other date here. */
export function dayWords(iso: string): string {
  const d = new Date(iso + "T00:00:00")
  const today = new Date()
  const bangkokToday = new Date(
    today.toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" }) + "T00:00:00")
  const days = Math.round((bangkokToday.getTime() - d.getTime()) / 86_400_000)
  if (days === 1) return "yesterday"
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })
}
