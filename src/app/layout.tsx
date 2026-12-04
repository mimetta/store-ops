import type { Metadata } from "next"
import "./globals.css"
import EnvBanner from "@/components/layout/EnvBanner"
import { FONT_VARIABLE_CLASSES } from "./fonts"

/**
 * "Kindfolks · Store Ops" — the module naming the kit requires
 * (brand/CHECKLIST.md). The tab says "Kindfolks · <Module>"; on screen, top
 * left, the lockup reads "kindfolks / Store Ops". Two forms on purpose.
 *
 * NO web manifest, deliberately: only Kindfolks itself installs as an app,
 * and a module adds none. There is no manifest.ts here and
 * `metadata.manifest` is not set.
 */
export const metadata: Metadata = {
  title: "Kindfolks · Store Ops",
  description: "Store operations for Mimetta",
  /* The icons load WITHOUT a session already: src/middleware.ts's matcher
     excludes .svg, .png and .ico, so a signed-out tab still shows the ripple
     rather than a broken square. Checked rather than assumed — it is a
     checklist line (brand/CHECKLIST.md) and it happens to be satisfied by a
     rule that predates the kit. */
  icons: {
    icon: "/brand/icon.svg",
    apple: "/brand/apple-touch-icon.png",
  },
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    /* The three font variables the Tailwind preset reads. No <head> font
       links any more — see src/app/fonts.ts. */
    <html lang="en" className={FONT_VARIABLE_CLASSES}>
      {/* Banner sits above everything — including the login page, where
          confusing UAT for production is easiest to do. */}
      <body className="flex flex-col h-screen overflow-hidden">
        <EnvBanner />
        <div className="flex-1 min-h-0">{children}</div>
      </body>
    </html>
  )
}
