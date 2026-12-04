import type { Config } from "tailwindcss"

/**
 * Store Ops is a Kindfolks module. Its look comes from the kit at `brand/`,
 * version `brand/KIT_VERSION` (1.0.1), copied in at the kit's commit c1367f0
 * and NEVER edited in place — a change to the look is a new kit version,
 * copied in. `brand/BRAND.md` is the guide; `.claude/rules/kindfolks-ui.md`
 * is the short form.
 *
 * ── THE APP'S OWN NAMES ARE KEPT, AND POINTED AT THE KIT ──────────────────
 *
 * Store Ops had its own vocabulary — `cream`, `sand`, `ink`, `brown`,
 * `muted` — used about 1,100 times across 98 components. The alternative to
 * this file was rewriting all of them to `kf-` classes, which is a very
 * large diff whose only content is a rename, and which would have thrown
 * away the one thing already true here: **there is not a single hex literal
 * anywhere under `src/`**. The app was already token-based; it just had its
 * own token names.
 *
 * So every name below resolves to a kit variable. No hex survives in this
 * file either. `bg-cream` IS the kit's page colour; change the kit and the
 * whole app follows. The `kf-*` classes exist too, from the preset, and new
 * work should prefer them — but a name that already means the right thing is
 * not worth 1,100 edits to spell differently.
 *
 * The kit's own instruction for this case: "If your app needs a role the kit
 * doesn't have, add it to the app's own token file with a palette value."
 * These are that, plus aliases for the roles it does have.
 */

const config: Config = {
  presets: [
    // The kit: every --kf-* token as a `kf-` class, plus the three font
    // families. Never edited — a look change is a new kit version.
    require("./brand/tokens/tailwind-preset.cjs"),
    // Store Ops' own names, pointed at those same tokens. A separate .cjs
    // because its values are functions (so an alpha modifier works) and
    // TypeScript's Config type rejects that form — the same reason the kit
    // ships a .cjs. See the file for why the names were kept.
    require("./tailwind-app-tokens.cjs"),
  ],
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      // fontFamily comes from the preset: Montserrat, then IBM Plex Sans
      // Thai for Thai and ฿. `font-title` is Tinos Italic, page titles only.
      fontSize: {
        base: ["14px", "1.5"],
      },
      borderRadius: {
        card: "10px",
      },
    },
  },
  plugins: [],
}
export default config
