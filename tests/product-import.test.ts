/**
 * The CSV import must refuse a bad unit and SAY WHICH ROW.
 *
 * /settings was restyled the day after this validation was added, and a
 * restyle touching the file that was just changed is where behaviour gets
 * quietly broken — the build still passes, because a message is just a
 * string. So this parses a real CSV the way the screen does and asserts on
 * the refusal itself.
 */
import { findUnitProblems, unitProblemMessage, priceFromCell, type CsvRow } from "../src/lib/product-import"
import { parseCsv, parseCsvRows, csvCell, csvLine } from "../src/lib/csv"

const CODES = ["PCS", "SET", "BOX", "PACK", "KG", "GRAM", "UNIT", "CENTIMETER", "SQM"]

/**
 * The screen's own parse — THE SAME FUNCTION, imported.
 *
 * This file used to carry its own copy of the parser, and that is why it
 * never caught the comma bug: the copy split on commas exactly as the
 * screen did, so a file that broke on the screen broke identically here
 * and the assertions still passed. A test that restates the code it tests
 * agrees with whichever of the two is wrong.
 */
const parse = (csv: string): CsvRow[] => parseCsvRows(csv) as CsvRow[]

let failed = 0
const check = (ok: boolean, label: string, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"} | ${label}${detail ? `  — ${detail}` : ""}`)
  if (!ok) failed++
}

// ── a file with one bad unit, among good ones and a deliberate blank ───────
const csv = `sku,name,unit,cost_price
FG1-ABPF100-B-CM,Ambient parfum,BOX,120
BAG-PP-GR-15X20,Bag 15x20,pieces,2
GE-PAPER-TEST,Test paper,,5
FG-SET-STU2,Studio set 2,SET,300`

const rows = parse(csv)
const problems = findUnitProblems(rows, CODES)

check(problems.length === 1, "one row is refused", `${problems.length} problem(s)`)
check(problems[0]?.line === 3, "the FILE line number is reported", `line ${problems[0]?.line}`)
check(problems[0]?.sku === "BAG-PP-GR-15X20", "the SKU is named", problems[0]?.sku)
check(problems[0]?.value === "pieces", "the offending value is quoted", problems[0]?.value)

const msg = unitProblemMessage(problems, CODES)
check(msg.includes("line 3"), "the message names the row")
check(msg.includes("BAG-PP-GR-15X20"), "the message names the SKU")
check(msg.includes('"pieces"'), "the message quotes the value")
check(msg.includes("Nothing imported"), "the message says nothing was written")
check(msg.includes("PCS, SET, BOX"), "the message lists what is allowed")

// ── a blank unit is a question, not an error ──────────────────────────────
check(!problems.some((p) => p.sku === "GE-PAPER-TEST"),
      "a blank unit is NOT refused", "blank means nobody has said yet")

// ── a clean file passes ───────────────────────────────────────────────────
const clean = parse(`sku,name,unit
FG-SET-STU2,Studio set 2,SET
GE-PAPER-TEST,Test paper,`)
check(findUnitProblems(clean, CODES).length === 0, "a clean file raises nothing")

// ── many bad rows: first five named, the rest counted ─────────────────────
const manyCsv = ["sku,name,unit"]
  .concat(Array.from({ length: 7 }, (_, i) => `SKU-${i},Name ${i},nope`))
  .join("\n")
const many = findUnitProblems(parse(manyCsv), CODES)
const manyMsg = unitProblemMessage(many, CODES)
check(many.length === 7, "all bad rows are found", `${many.length}`)
check(manyMsg.includes("…and 2 more"), "the rest are counted, not dumped")
check((manyMsg.match(/line \d+/g) ?? []).length === 5, "five are named by line")

// ── case matters: the vocabulary is upper-case codes ──────────────────────
check(findUnitProblems(parse("sku,name,unit\nA,B,pcs"), CODES).length === 1,
      "lower-case 'pcs' is refused", "the codes are PCS, SET, BOX…")



// ── AdaPOS's own names, which contain commas ──────────────────────────────
//
// The real file that was refused. "Studio set 2 (pine forest,serene tea)"
// gained a field under `split(",")`, every column after the name shifted
// by one, "Product Set" landed in `unit`, and the unit check rejected the
// whole import. The data was fine; the parser was not.
console.log("\n── a product name containing a comma ──")
{
  const csv = [
    "sku,name,unit,selling_price",
    'FG-SET-STU2,"Studio set 2 (pine forest,serene tea)",SET,2500.00',
    'FG-SET-STU3,"Studio set 3 (white tea retreats,neroli garden)",SET,2500.00',
  ].join("\n")
  const rows = parse(csv)

  check(rows.length === 2, "both rows survive", `${rows.length} rows`)
  check(rows[0].name === "Studio set 2 (pine forest,serene tea)",
    "the comma stays INSIDE the name", rows[0].name)
  check(rows[1].name === "Studio set 3 (white tea retreats,neroli garden)",
    "…and on the second one too", rows[1].name)
  // The column that actually broke. "Product Set" landing here is what the
  // unit check reported, which sent somebody looking at their data.
  check(rows[0].unit === "SET", "the unit column is not shifted", rows[0].unit)
  check(rows[1].selling_price === "2500.00",
    "…and neither is the price", rows[1].selling_price)

  const problems = findUnitProblems(rows, CODES)
  check(problems.length === 0,
    "so the file is ACCEPTED, where it used to be refused entirely",
    problems.length ? unitProblemMessage(problems, CODES) : "no unit problems")
}

// ── the rest of RFC 4180, because half a parser is its own trap ───────────
console.log("\n── quotes, newlines and blanks ──")
{
  const rows = parseCsv('a,b\n"he said ""hi""",2')
  check(rows[1][0] === 'he said "hi"', "a doubled quote is one literal quote", rows[1][0])

  const multi = parseCsv('sku,name\nX,"two\nlines"')
  check(multi.length === 2, "a NEWLINE inside quotes does not split the row",
    `${multi.length} rows`)
  check(multi[1][1] === "two\nlines", "…and is kept", JSON.stringify(multi[1][1]))

  const bom = parseCsvRows("\ufeffsku,name\nX,Thing")
  check(bom[0].sku === "X",
    "a spreadsheet's BOM does not become part of the first header",
    JSON.stringify(Object.keys(bom[0])))

  const crlf = parseCsv("a,b\r\n1,2\r\n")
  check(crlf.length === 2 && crlf[1][1] === "2",
    "CRLF line endings read the same as LF", `${crlf.length} rows`)

  const empty = parseCsv('a,b\n"",2')
  check(empty[1][0] === "", "an empty quoted field is empty, not a quote mark",
    JSON.stringify(empty[1][0]))

  const trailing = parseCsv("a,b\n1,2\n")
  check(trailing.length === 2, "a trailing newline makes no phantom row",
    `${trailing.length} rows`)
}

// ── 0.00 is not a price ──────────────────────────────────────────────────
//
// AdaPOS writes 0.00 where it has no value. Stored as 0 the product drops
// off `products_without_selling_price` while still having no price, which
// is the "looks answered" defect 015 and 060 were about.
console.log("\n── zero is not a price ──")
{
  check(priceFromCell("0.00") === null, "0.00 is not set", String(priceFromCell("0.00")))
  check(priceFromCell("0") === null, "…nor is 0", String(priceFromCell("0")))
  check(priceFromCell("") === null, "…nor is an empty cell", String(priceFromCell("")))
  check(priceFromCell("   ") === null,
    "…nor a cell of spaces, which parseFloat made NaN", String(priceFromCell("   ")))
  // The control: a real price still comes through, or the four above would
  // pass against a function that returns null for everything.
  check(priceFromCell("1550.00") === 1550, "but 1550.00 is", String(priceFromCell("1550.00")))
  check(priceFromCell("0.50") === 0.5, "…and so is 0.50, which is not zero",
    String(priceFromCell("0.50")))

  // `minimum` keeps zero as a real answer — "reorder when it reaches
  // zero" is a decision. Asserted by reading the import's own expression
  // shape rather than priceFromCell, which is deliberately not used there.
  const minimumOf = (v: string) => (v?.trim() ? parseInt(v) : null)
  check(minimumOf("0") === 0, "minimum keeps zero, which IS an answer",
    String(minimumOf("0")))
  check(minimumOf("") === null, "…and an empty minimum is still not set",
    String(minimumOf("")))
}

// ── writing a CSV, which is the same bug facing the other way ────────────
console.log("\n── the export quotes what it must ──")
{
  check(csvCell("Ink") === "Ink", "a plain value is not quoted", csvCell("Ink"))
  check(csvCell("Studio set 2 (pine forest,serene tea)")
      === '"Studio set 2 (pine forest,serene tea)"',
    "a value with a comma IS quoted", csvCell("Studio set 2 (pine forest,serene tea)"))
  check(csvCell('he said "hi"') === '"he said ""hi"""',
    "a quote is doubled", csvCell('he said "hi"'))
  check(csvCell(null) === "" && csvCell(undefined) === "",
    "null and undefined are empty, not the word null")

  // Round trip: what the export writes, the import reads back unchanged.
  // Two halves of one format, and this is the assertion that keeps them
  // honest about each other.
  const name = "Studio set 3 (white tea retreats,neroli garden)"
  const line = csvLine(["FG-SET-STU3", name, "SET"])
  const back = parseCsv(`sku,name,unit\n${line}`)
  check(back[1][1] === name, "what the export writes, the import reads back",
    back[1][1])
}

console.log(`\n${failed ? `${failed} FAILED` : "all passed"}`)
process.exit(failed ? 1 : 0)