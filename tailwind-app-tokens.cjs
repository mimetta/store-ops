/**
 * Store Ops' own colour names, pointed at the Kindfolks kit.
 *
 * ── WHY THIS IS A .cjs PRESET AND NOT PART OF tailwind.config.ts ─────────
 *
 * Every value here is a FUNCTION, not a string, so that an alpha modifier
 * works: Tailwind 3 cannot put an opacity on a variable holding a whole
 * colour, so `bg-surface/95` would silently render fully opaque — a bug
 * that looks like a design choice. `color-mix` is the fix, and the kit's
 * own preset does exactly this.
 *
 * TypeScript's `Config` type declares colours as
 * `string | RecursiveKeyValuePair<string, string>` and rejects the function
 * form outright, which is why the kit ships `tailwind-preset.cjs` rather
 * than a `.ts`. Same reason, same shape, same file extension.
 *
 * ── WHY THE APP KEEPS ITS OWN NAMES ──────────────────────────────────────
 *
 * `cream`, `sand`, `ink`, `brown`, `muted` are used about 1,100 times across
 * 98 components, and there was not a single hex literal among them — the app
 * was already token-based, with its own vocabulary. Rewriting all of them to
 * `kf-` classes would be a very large diff whose entire content is a rename.
 *
 * So every name below resolves to a kit variable instead. `bg-cream` IS the
 * kit's page colour. The `kf-*` classes exist too, from the kit's preset,
 * and new work should prefer them.
 *
 * The kit's instruction for this case: "If your app needs a role the kit
 * doesn't have, add it to the app's own token file with a palette value."
 * This is that file, plus aliases for the roles it does have.
 */

const round = (n) => Math.round(n * 10000) / 100

/** A kit variable by role or palette name. Never a hex. */
function kf(name) {
  return ({ opacityValue } = {}) =>
    opacityValue === undefined || /var\(--tw-/.test(String(opacityValue))
      ? `var(--kf-${name})`
      : `color-mix(in srgb, var(--kf-${name}) ${round(Number(opacityValue))}%, transparent)`
}

module.exports = {
  theme: {
    extend: {
      colors: {
        // ── the shell ──────────────────────────────────────────────────
        cream: kf("bg-page"),          // was #FAF8F4 → kit cream #FEFFE9
        surface: kf("bg-surface"),     // NEW: replaces every bare `bg-white`
        panel: kf("bg-muted"),         // was #F9F8F6 → warm-2
        sand: kf("border"),            // was #D8CBB0 → beige. The card edge.
        hairline: kf("border-subtle"), // NEW: the lighter line, inside cards
        ink: kf("text-primary"),       // was #1A1A1A → #1E1E1E

        // `brown` is Store Ops' primary action colour and was ALREADY a
        // deep green (#1F3A2B) despite the name, so it lands on the kit's
        // deep green with no change of meaning. Left named as it is rather
        // than renamed across 272 uses; this comment is the explanation
        // that would otherwise have to live in all of them.
        brown: kf("bg-brand"),
        "on-brand": kf("text-on-brand"),  // cream — text ON deep green

        // Terracotta. The kit is strict: late, overdue, errors and delete
        // only, never decoration.
        accent: kf("status-late-strong"),

        sage: kf("palette-sage"),
        muted: kf("text-muted"),
        subtle: kf("text-hint"),
        label: kf("text-accent"),      // NEW: small uppercase labels

        // ── status: a MARK and its TEXT are different colours ──────────
        // "A mark is not text": dots, bars, edges and fills take the status
        // colour; text takes the -strong shade. The 50/60/70 shape is kept
        // so nothing has to be re-spelled.
        amber: {                       // at risk / warning
          50: kf("palette-brown-tint"),
          60: kf("status-at-risk"),
          70: kf("status-at-risk-strong"),
        },
        danger: {                      // late / error / delete
          50: kf("palette-terracotta-tint"),
          60: kf("status-late"),
          70: kf("status-late-strong"),
          80: kf("palette-terracotta-deep"),
        },
        good: {                        // on track / done / approved
          50: kf("palette-olive-tint"),
          70: kf("status-on-track-strong"),
        },

        // ── info: the one role the kit has no colour for ───────────────
        // The kit has no blue, deliberately. Rather than invent one, `info`
        // becomes the neutral warm scale: it marks neutral notices, not a
        // state needing its own hue. Named here rather than left as a
        // violet nobody chose.
        info: {
          50: kf("palette-warm-2"),
          60: kf("palette-warm-5"),
          65: kf("palette-warm-10"),
          70: kf("palette-warm-9"),
        },

        // ── legacy kcp-portal dark scale ───────────────────────────────
        // Down to THREE references in src/. Kept so those keep working, and
        // pointed at the kit's deep green rather than its old near-black,
        // so a page using it reads as brand chrome instead of as a hole in
        // a cream app. Remove it when the last three go.
        brand: {
          DEFAULT: kf("bg-brand"),
          50: kf("palette-warm-1"),
          100: kf("palette-warm-2"),
          200: kf("palette-warm-3"),
          300: kf("palette-warm-4"),
          400: kf("palette-warm-7"),
          500: kf("palette-warm-9"),
          600: kf("bg-brand"),
          700: kf("bg-brand"),
          800: kf("bg-brand"),
          900: kf("bg-brand"),
          950: kf("bg-brand"),
        },
      },
    },
  },
}
