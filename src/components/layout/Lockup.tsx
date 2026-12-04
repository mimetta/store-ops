/**
 * "kindfolks / Store Ops" — the on-screen half of the module naming.
 *
 * The other half is the tab title, "Kindfolks · Store Ops", set in
 * `src/app/layout.tsx`. Two forms on purpose: `brand/wordmark/README.md`.
 *
 * Sizes, spacing and colours are the kit's, not chosen here — wordmark 23px
 * on desktop and 20px on a phone, the slash in `text-hint` with 4px either
 * side (2px on a phone), the module name Montserrat 400 at 14px (13px on a
 * phone) in `text-muted`.
 *
 * ── THE WORDMARK IS AN IMAGE, AND THAT IS THE POINT ──────────────────────
 *
 * Its letters are outlined into paths from the kit's own font files, so it
 * needs no font to load and looks identical everywhere. The colours inside
 * the SVG are the logo's identity, NOT theme tokens — a theme change must
 * never repaint the logo, which is why it is not inlined and tinted with
 * `currentColor`.
 *
 * Two files, and they are not interchangeable: the light one on cream and
 * white, the dark one ONLY on deep green. Lime on anything but deep green
 * breaks the kit's second rule.
 *
 * The module-switcher menu this is normally the trigger for is deliberately
 * NOT here — that is a cross-app contract the owner is deciding separately.
 * It is a plain link home until then.
 */
export default function Lockup({ onDark = false }: { onDark?: boolean }) {
  return (
    <a
      href="/"
      className="flex items-center gap-1"
      aria-label="Kindfolks Store Ops"
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- an SVG of
          outlined paths at a fixed height; next/image would add a layout
          wrapper and a request for no benefit. */}
      <img
        src={onDark ? "/brand/kindfolks-on-dark.svg" : "/brand/kindfolks-on-light.svg"}
        alt=""
        className="h-[20px] sm:h-[23px] w-auto"
      />
      <span
        className={`mx-0.5 sm:mx-1 ${onDark ? "text-on-brand/60" : "text-subtle"}`}
        aria-hidden="true"
      >
        /
      </span>
      <span
        className={`text-[13px] sm:text-[14px] ${onDark ? "text-on-brand" : "text-muted"}`}
      >
        Store Ops
      </span>
    </a>
  )
}
