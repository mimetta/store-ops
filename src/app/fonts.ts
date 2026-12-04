/**
 * Kindfolks kit 1.0.1 — the app's fonts, as local files.
 *
 * Adapted from `brand/fonts/fonts.ts.example`; the paths are `../../brand/`
 * because this is a `src/app/` project, which the example calls out.
 *
 * ── NEVER next/font/google, AND THERE IS A REASON BEYOND THE RULE ─────────
 *
 * Store Ops previously pulled DM Sans and Noto Sans Thai from a
 * `fonts.googleapis.com` <link> in the root layout, with a comment
 * explaining that a <link> beats an `@import` by one round trip. That
 * reasoning was sound and is now beside the point: these files are
 * committed, so there is no round trip at all, and nothing in the build or
 * the page depends on a third party being up. The kit forbids the Google
 * form outright (BRAND.md rule 6) after its build-time download broke two
 * builds in Nov 2026.
 *
 * It also removes a standing lint warning — `@next/next/no-page-custom-font`
 * has been firing on that <link> in every build.
 */
import localFont from "next/font/local"

/** Montserrat 300–600: all interface text. No 700 — a 700 request renders 600. */
export const montserrat = localFont({
  src: [
    { path: "../../brand/fonts/montserrat-latin-300-normal.woff2", weight: "300", style: "normal" },
    { path: "../../brand/fonts/montserrat-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "../../brand/fonts/montserrat-latin-500-normal.woff2", weight: "500", style: "normal" },
    { path: "../../brand/fonts/montserrat-latin-600-normal.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-montserrat",
  display: "swap",
})

/**
 * IBM Plex Sans Thai 400–600: Thai and the ฿ sign, which Montserrat lacks.
 *
 * It is SECOND in the font-sans stack, so the browser reaches it only for
 * those glyphs, and the unicode-range keeps it from downloading at all on a
 * page with no Thai. That matters here more than in most Mimetta apps: every
 * money figure in Store Ops carries ฿, so this face loads on nearly every
 * screen and the subset is what keeps it small.
 */
export const plexThai = localFont({
  src: [
    { path: "../../brand/fonts/ibm-plex-sans-thai-thai-400-normal.woff2", weight: "400", style: "normal" },
    { path: "../../brand/fonts/ibm-plex-sans-thai-thai-500-normal.woff2", weight: "500", style: "normal" },
    { path: "../../brand/fonts/ibm-plex-sans-thai-thai-600-normal.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-plex-thai",
  display: "swap",
  declarations: [
    { prop: "unicode-range", value: "U+02D7, U+0303, U+0331, U+0E01-0E5B, U+200C-200D, U+25CC" },
  ],
})

/** Tinos Italic: page titles and greetings only. The wordmark is an SVG. */
export const tinos = localFont({
  src: [{ path: "../../brand/fonts/tinos-latin-400-italic.woff2", weight: "400", style: "italic" }],
  variable: "--font-tinos",
  display: "swap",
})

/** Every font's CSS variable class, for <html className>. */
export const FONT_VARIABLE_CLASSES = [
  montserrat.variable,
  plexThai.variable,
  tinos.variable,
].join(" ")
