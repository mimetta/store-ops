"use client"

/**
 * A select you can type into.
 *
 * ── WHY NOT A `<select>`, AND WHY NOT A `<datalist>` ──────────────────────
 *
 * The country list is 201 entries. In a native `<select>` on a phone that is
 * a drum you scroll for ten seconds to reach Switzerland, and the people
 * using it are standing at a till with a customer in front of them. It was
 * reported as exactly that.
 *
 * `<input list=…>` with a `<datalist>` was the cheap answer and is the wrong
 * one: a datalist gives back the LABEL, and what has to be stored is the
 * CODE. Matching the typed text back to a code means either accepting
 * whatever was typed — which is how a free-text country column gets 40
 * spellings of Japan — or silently dropping anything that does not match.
 * Both are worse than scrolling.
 *
 * So: a text box for searching, a real list underneath, and a value that is
 * only ever a code the caller gave us. Typing narrows; it never invents.
 *
 * ── WHAT IT DELIBERATELY DOES NOT DO ──────────────────────────────────────
 *
 * No fuzzy matching, no scoring. A substring match, case-insensitive,
 * prefix-first. Somebody typing "jap" wants Japan at the top and nothing
 * clever; a ranking nobody can predict is worse than an order they can.
 */

import { useEffect, useMemo, useRef, useState } from "react"

export interface Option { code: string; label: string }

export default function SearchableSelect({
  options, value, onChange, placeholder = "Search…",
  emptyLabel = "— not asked —", ariaLabel, id,
}: {
  options: readonly Option[]
  value: string
  onChange: (code: string) => void
  placeholder?: string
  /** What the "no answer" row says. Pass "" to remove it entirely. */
  emptyLabel?: string
  ariaLabel?: string
  id?: string
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const listId = (id ?? "ss") + "-list"

  const chosen = options.find((o) => o.code === value)

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return options
    const starts: Option[] = [], contains: Option[] = []
    for (const o of options) {
      const l = o.label.toLowerCase()
      if (l.startsWith(q)) starts.push(o)
      else if (l.includes(q)) contains.push(o)
    }
    return [...starts, ...contains]
  }, [options, query])

  // Close when the click lands anywhere else. A dropdown left open behind a
  // form somebody has moved on from is a control that eats the next tap.
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener("mousedown", away)
    return () => document.removeEventListener("mousedown", away)
  }, [open])

  useEffect(() => { setActive(0) }, [query])

  const pick = (code: string) => {
    onChange(code)
    setOpen(false)
    setQuery("")
  }

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        id={id}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="input-field flex w-full items-center justify-between text-left"
      >
        <span className={chosen ? "" : "text-muted"}>
          {chosen ? chosen.label : emptyLabel || placeholder}
        </span>
        <span className="ml-2 shrink-0 text-muted" aria-hidden>▾</span>
      </button>

      {open && (
        <div className="absolute z-30 mt-1 w-full rounded-lg border border-sand bg-surface shadow-lg">
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={placeholder}
            aria-label={`Search ${ariaLabel ?? "list"}`}
            aria-controls={listId}
            className="input-field m-2 w-[calc(100%-1rem)]"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault(); setActive((i) => Math.min(i + 1, matches.length - 1))
              } else if (e.key === "ArrowUp") {
                e.preventDefault(); setActive((i) => Math.max(i - 1, 0))
              } else if (e.key === "Enter") {
                e.preventDefault()
                // Enter picks the HIGHLIGHTED row, never the typed text.
                // There is no path here that stores something not in the list.
                if (matches[active]) pick(matches[active].code)
              } else if (e.key === "Escape") {
                e.preventDefault(); setOpen(false); setQuery("")
              }
            }}
          />

          <ul
            id={listId}
            role="listbox"
            aria-label={ariaLabel}
            className="max-h-64 overflow-y-auto pb-1"
          >
            {emptyLabel && (
              <li>
                <button
                  type="button"
                  onClick={() => pick("")}
                  className={`block w-full px-3 py-2 text-left text-sm
                              ${value === "" ? "bg-panel font-medium" : "hover:bg-panel/60"}`}
                >
                  {emptyLabel}
                </button>
              </li>
            )}

            {matches.length === 0 ? (
              // Says what is true. "No results" on a list of 201 countries
              // usually means a typo, and a blank panel reads as broken.
              <li className="px-3 py-3 text-sm text-muted">
                Nothing matches “{query}”.
              </li>
            ) : (
              matches.map((o, i) => (
                <li key={o.code} role="option" aria-selected={o.code === value}>
                  <button
                    type="button"
                    onMouseEnter={() => setActive(i)}
                    onClick={() => pick(o.code)}
                    className={`block w-full px-3 py-2 text-left text-sm
                                ${i === active ? "bg-panel" : ""}
                                ${o.code === value ? "font-medium" : ""}`}
                  >
                    {o.label}
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>
      )}
    </div>
  )
}
