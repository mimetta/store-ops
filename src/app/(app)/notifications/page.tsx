import { createClient } from "@/lib/supabase/server"
import { readInbox } from "@/lib/notifications"
import NotificationsClient from "./NotificationsClient"

/**
 * To do, and what happened.
 *
 * No capability gate: every row is already addressed to the signed-in
 * person, and the to-dos are already scoped to their shops and their
 * capabilities inside `my_todos()`. A gate here would be a second opinion
 * about a question SQL has already answered, free to drift from it.
 *
 * `force-dynamic` because a to-do's whole value is being current. A cached
 * "today's file is not in" shown after somebody uploaded it is the stale
 * to-do this design was shaped to avoid, arriving by a different route.
 */

export const dynamic = "force-dynamic"

export default async function NotificationsPage() {
  const sb = createClient()
  const inbox = await readInbox(sb)

  return <NotificationsClient inbox={inbox} />
}
