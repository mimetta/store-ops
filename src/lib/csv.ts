/**
 * Reading a CSV properly, which `split(",")` does not.
 *
 * ── THE FAILURE THIS COMES FROM ───────────────────────────────────────────
 *
 * Setting › Product split every line on commas. AdaPOS's own product names
 * contain commas —
 *
 *     Studio set 2 (pine forest,serene tea)
 *     Studio set 3 (white tea retreats,neroli garden)
 *
 * — so those rows gained a field, every column after the name shifted by
 * one, "Product Set" landed in the `unit` column, and the unit check
 * refused the WHOLE FILE. The refusal was the system working: 062's foreign
 * key and the pre-flight meant a bad unit could not land quietly. But the
 * file was fine and the parser was wrong, and the message sent somebody
 * looking at their data.
 *
 * ── WHAT A REAL CSV IS ────────────────────────────────────────────────────
 *
 * RFC 4180, which is what every spreadsheet writes:
 *
 *   · a field may be quoted, and a quoted field may contain commas
 *   · a quoted field may contain NEWLINES — which is why this cannot be
 *     done line by line, and why `text.split("\n")` is wrong before you
 *     even reach the commas
 *   · a quote inside a quoted field is written twice: "" is one quote
 *   · a field may be quoted and still contain nothing
 *
 * ── WHY NOT A LIBRARY ─────────────────────────────────────────────────────
 *
 * `xlsx` is already a dependency and parses CSV, but through the same
 * workbook machinery used for the AdaPOS .xlsx files — it would couple the
 * product list to the spreadsheet reader, and its cell-type guessing turns
 * a SKU like `1-2` into a date. A character loop is forty lines and does
 * exactly what the format says.
 */

/** One row of raw fields, in order. Nothing is trimmed or interpreted. */
export type CsvRow = string[]

export function parseCsv(text: string): CsvRow[] {
  // A spreadsheet writes a BOM; left in place it becomes part of the first
  // header name and every lookup for `sku` fails on a file that looks right.
  let s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  // CRLF and lone CR both appear in the wild. Normalised once here rather
  // than guarded at every comparison below.
  s = s.replace(/\r\n?/g, "\n")

  const rows: CsvRow[] = []
  let row: string[] = []
  let field = ""
  let quoted = false
  let any = false        // did this row have any content at all?

  for (let i = 0; i < s.length; i++) {
    const c = s[i]

    if (quoted) {
      if (c === '"') {
        // "" inside a quoted field is a single literal quote.
        if (s[i + 1] === '"') { field += '"'; i++ }
        else quoted = false
      } else {
        field += c
      }
      continue
    }

    if (c === '"') { quoted = true; any = true; continue }
    if (c === ",") { row.push(field); field = ""; any = true; continue }
    if (c === "\n") {
      row.push(field)
      // A trailing newline must not produce a phantom empty row, but a
      // genuinely blank line in the middle of a file is also not a row.
      if (any || row.length > 1 || row[0] !== "") rows.push(row)
      row = []; field = ""; any = false
      continue
    }
    field += c
    any = true
  }

  // Whatever is left when the text ends is the last field of the last row.
  if (any || field !== "" || row.length) {
    row.push(field)
    if (any || row.length > 1 || row[0] !== "") rows.push(row)
  }

  return rows
}

/**
 * A CSV as objects, keyed by its header row.
 *
 * Headers are lower-cased and trimmed — the one normalisation everything
 * here already relied on. Values are trimmed but NOT otherwise touched: a
 * blank cell stays "" so the caller can tell it from a zero, which is a
 * distinction this project cares about in several places.
 */
export function parseCsvRows(
  text: string,
  normaliseHeader: (h: string) => string = (h) => h.trim().toLowerCase(),
): Record<string, string>[] {
  const rows = parseCsv(text)
  if (rows.length < 2) return []
  const headers = rows[0].map(normaliseHeader)
  return rows.slice(1).map((vals) =>
    Object.fromEntries(headers.map((h, i) => [h, (vals[i] ?? "").trim()])))
}

/**
 * One CSV field, quoted when it has to be.
 *
 * The mirror of the parsing bug, and it was live in the same codebase: the
 * Leave HR export did `[...fields].join(",")` with no quoting at all, so a
 * nickname or branch name containing a comma would shift every column
 * after it in whatever the recipient opened the file with. Nothing would
 * error; the spreadsheet would simply be wrong, in somebody else's hands.
 *
 * Quoted when the value contains a comma, a quote, or a newline — and a
 * literal quote is doubled, which is what `parseCsv` above reads back.
 */
export function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value)
  if (!/[",\n\r]/.test(s)) return s
  return `"${s.replace(/"/g, '""')}"`
}

/** A whole row, each field quoted as needed. */
export function csvLine(values: unknown[]): string {
  return values.map(csvCell).join(",")
}
