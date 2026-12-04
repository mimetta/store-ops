"use client"

/**
 * The two halves on one screen, kept visibly apart.
 *
 * ── WHY A TO-DO HAS NO "MARK AS READ" ─────────────────────────────────────
 *
 * It is outstanding or it is gone. A control that let somebody dismiss
 * "today's file is not in" would hide a job that still needs doing, which is
 * the worst thing this screen could do. So to-dos carry a LINK and nothing
 * else: the only way to clear one is to do it.
 *
 * Events are the opposite — they are about a moment that has passed, so they
 * can be read and dismissed, and they grey out rather than vanishing.
 */

import { useState } from "react"
import Link from "next/link"
import { createClient } from "@/lib/supabase/client"
import { todoWording, dayWords, type Inbox, type Todo, type StoredNotification } from "@/lib/notifications"

export default function NotificationsClient({ inbox }: { inbox: Inbox }) {
  const sb = createClient()
  const [events, setEvents] = useState<StoredNotification[]>(inbox.events)

  // read_at and dismissed_at are the ONLY two columns `authenticated` may
  // update — 114 grants those two and revokes the rest, so a hand-crafted
  // request cannot rewrite a title or a link either.
  const markRead = async (id: string) => {
    const at = new Date().toISOString()
    setEvents((e) => e.map((n) => (n.id === id ? { ...n, read_at: n.read_at ?? at } : n)))
    await sb.from("notifications").update({ read_at: at }).eq("id", id).is("read_at", null)
  }
  const dismiss = async (id: string) => {
    setEvents((e) => e.filter((n) => n.id !== id))
    await sb.from("notifications")
      .update({ dismissed_at: new Date().toISOString() }).eq("id", id)
  }

  const todos = inbox.todos
  const backlog = todos.filter((t) => t.is_backlog)
  const today = todos.filter((t) => !t.is_backlog)

  // An empty list is a question, not a pass. A failed read must never be
  // rendered as "nothing to do" — that is the shape of defect this codebase
  // has shipped four times.
  if (inbox.failed) {
    return (
      <div className="p-4 sm:p-6">
        <h1 className="text-xl text-ink">Notifications</h1>
        <p className="mt-4 note note-a">
          This could not be loaded, so the list below is empty for a reason that
          is nothing to do with your work. Nothing has been marked as done.
          Reload, and if it keeps happening say so rather than assuming there
          is nothing outstanding.
        </p>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6">
      <h1 className="text-xl text-ink">Notifications</h1>

      {/* ── to do ─────────────────────────────────────────────────────── */}
      <section className="mt-6">
        <h2 className="text-xs uppercase tracking-wide text-muted">
          To do
        </h2>

        {todos.length === 0 ? (
          <p className="card card-pad mt-3 text-sm text-muted">
            Nothing outstanding at your shop.
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {backlog.map((t, i) => (
              <TodoRow key={`b${i}`} todo={t} overdue />
            ))}
            {today.map((t, i) => (
              <TodoRow key={`t${i}`} todo={t} />
            ))}
          </ul>
        )}
      </section>

      {/* ── what happened ─────────────────────────────────────────────── */}
      <section className="mt-8">
        <h2 className="text-xs uppercase tracking-wide text-muted">
          What happened
        </h2>

        {events.length === 0 ? (
          <p className="card card-pad mt-3 text-sm text-muted">
            Nothing new.
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {events.map((n) => {
              const read = !!n.read_at
              const body = (
                <>
                  <span className={read ? "text-muted" : "font-medium text-ink"}>
                    {n.title}
                  </span>
                  <span className="mt-0.5 block text-xs text-subtle">
                    {dayWords(n.created_at.slice(0, 10))}
                  </span>
                </>
              )
              return (
                <li
                  key={n.id}
                  className={`flex items-start gap-3 rounded-lg border p-3 ${
                    read ? "border-sand bg-panel/50" : "border-sand bg-surface"
                  }`}
                >
                  {!read && (
                    <span
                      className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brown"
                      aria-label="unread"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    {n.href ? (
                      <Link href={n.href} onClick={() => markRead(n.id)} className="block">
                        {body}
                      </Link>
                    ) : (
                      body
                    )}
                  </div>
                  <div className="flex shrink-0 gap-2 text-xs">
                    {!read && (
                      <button
                        onClick={() => markRead(n.id)}
                        className="btn btn-ghost text-xs"
                      >
                        Mark read
                      </button>
                    )}
                    <button
                      onClick={() => dismiss(n.id)}
                      className="btn btn-ghost text-xs"
                    >
                      Dismiss
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        <p className="mt-3 text-xs text-subtle">
          Read notifications disappear after 30 days. Unread ones stay until you
          read them, up to 90.
        </p>
      </section>
    </div>
  )
}

function TodoRow({ todo, overdue }: { todo: Todo; overdue?: boolean }) {
  return (
    <li>
      <Link
        href={todo.href}
        className={`flex items-center gap-3 rounded-lg border p-3 transition
                    hover:bg-panel/50 ${
          overdue ? "border-amber-60 bg-amber-50" : "border-sand bg-surface"
        }`}
      >
        <span className="min-w-0 flex-1">
          <span className="block font-medium text-ink">{todoWording(todo)}</span>
          <span className="mt-0.5 block text-xs text-muted">{todo.branch_name}</span>
        </span>
        <span className="shrink-0 text-muted" aria-hidden>
          &rsaquo;
        </span>
      </Link>
    </li>
  )
}
