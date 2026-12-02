/** @type {import('next').NextConfig} */
const nextConfig = {
  async redirects() {
    return [
      // ── Sales by payment method, retired ──────────────────────────────
      //
      // The page is gone and the DATA is not: `sales_bill_payments` and
      // `branch_payment_mix` still feed Cash, which reconciles a counted
      // drawer against what the POS says was taken, and the Import page's
      // payment-report check. Removing the screen removes a second way to
      // read the same figures, not the figures.
      //
      // A REDIRECT rather than a 404, because the address is in people's
      // history and on the sidebar they used yesterday. Done in config
      // rather than as a stub page on purpose: a stub would be a screen
      // under src/app/(app), which phone-reach would then require to be
      // declared UNLISTED — a declaration that outlives what it was about
      // is the stale-decision case that test already fails on.
      //
      // TEMPORARY, by design: step 3(b) folds Daily sales and Daily bill
      // into one page, and this should point there when it exists.
      { source: "/records/payments", destination: "/records/sales", permanent: false },

      // ── Daily bill, folded into Daily sales ───────────────────────────
      //
      // Step 3(b). Not a removal — every bill is still on screen, inside
      // the day it belongs to, which is where somebody looking at a
      // suspicious day total is already pointing. The address is in
      // people's history and on the sidebar they used yesterday, so it
      // redirects rather than 404ing.
      { source: "/records/bills", destination: "/records/sales", permanent: false },
    ]
  },
}

export default nextConfig
