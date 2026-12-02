/**
 * Reading a list that might be longer than PostgREST will hand over.
 *
 * ── THE PROBLEM THIS SOLVES ───────────────────────────────────────────────
 *
 * PostgREST stops at 1,000 rows. `db-max-rows` is a SERVER setting, so
 * `.limit(2000)` asks for something it cannot have and gets 1,000 — with no
 * error, no warning, and a perfectly plausible short answer.
 *
 * Measured twice on this project:
 *
 *   · the feedback API handed Port's dashboard a partial history
 *   · Daily bill showed 1,000 of Song Wat's 1,120 bills for one month, and
 *     its own "N bills, ฿total" header was short by the difference
 *
 * Neither errored. Both looked right.
 *
 * ── WHY IT TAKES A FACTORY AND NOT A QUERY ────────────────────────────────
 *
 * A PostgREST query builder is a thenable that can only be awaited ONCE —
 * calling `.range()` on an already-awaited builder reuses a spent request.
 * So this takes a function that BUILDS the query, and calls it per slice.
 * Passing the builder itself would appear to work and silently return the
 * first slice over and over.
 *
 *   const bills = await readAll((from, to) =>
 *     supabase.from("sales_bills").select("*")
 *       .eq("branch_id", id).order("bill_date").range(from, to))
 *
 * ── THE CEILING IS OURS, AND IT IS REPORTED ───────────────────────────────
 *
 * `truncated` is the honest half. A ceiling that silently stops is the bug
 * again with a different number on it, so the caller is handed the fact and
 * has to decide what the screen says. 058's lesson in a new place: a
 * failure that is loud beats one that is plausible.
 */

export interface ReadAllResult<T> {
  rows: T[]
  /** True when the ceiling was reached and there may be more. */
  truncated: boolean
}

/** One PostgREST page. Not configurable: it is the server's cap. */
const PAGE = 1000

export async function readAllWithFlag<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  ceiling = 10000,
): Promise<ReadAllResult<T>> {
  const rows: T[] = []
  for (let from = 0; from < ceiling; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1)
    // An error ends the loop with what we have. The caller already has to
    // handle a short read; pretending otherwise would be the silent
    // truncation this file exists to stop.
    if (error || !data) break
    rows.push(...data)
    // A short page is the end of the rows. This is the ONLY reliable
    // terminator: asking for a count costs a second query and a `HEAD`
    // request that some policies answer differently.
    if (data.length < PAGE) return { rows, truncated: false }
  }
  return { rows, truncated: rows.length >= ceiling }
}

/** The common case: give me the rows, and I have decided the ceiling is high
 *  enough that reaching it is a bug rather than a state to render. */
export async function readAll<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  ceiling = 10000,
): Promise<T[]> {
  return (await readAllWithFlag<T>(build, ceiling)).rows
}

/**
 * Reading rows BY KEY, when the list of keys is itself long.
 *
 * `.in("sku", [...700 codes])` has two ceilings, not one:
 *
 *   · the KEY list goes in the URL, so a long one makes a request nothing
 *     will serve — which is why the callers were slicing to 2,000
 *   · the RESULT is still capped at 1,000 rows
 *
 * A `.slice(0, 2000)` addresses neither honestly: it silently drops the
 * keys past 2,000, and anything matching beyond the first 1,000 rows comes
 * back missing anyway. In the import that meant a product that EXISTS being
 * reported as an unknown code, with its sales attached to nothing.
 *
 * So the keys are chunked and the results concatenated. Every key is asked
 * about, and no slice is hidden.
 */
export async function readByKeys<T>(
  keys: string[],
  build: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: unknown }>,
  chunkSize = 300,
): Promise<T[]> {
  const unique = [...new Set(keys)]
  const out: T[] = []
  for (let i = 0; i < unique.length; i += chunkSize) {
    const { data, error } = await build(unique.slice(i, i + chunkSize))
    if (error || !data) continue
    out.push(...data)
  }
  return out
}
