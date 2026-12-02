#!/usr/bin/env bash
# Regenerate src/types/supabase.ts from the live UAT schema.
#
#   scripts/uat/gen-types.sh          write the file
#   scripts/uat/gen-types.sh --check  fail if the committed file is stale
#
# UAT is the source of truth for the shape, because it is the database that has
# every migration applied. Production is behind; generating from it would bake
# in the old schema.
set -euo pipefail
cd "$(dirname "$0")/../.."

UAT_REF=jgijsurgbciuopicqceo
PROD_REF=gwncamipwckpknxpiksv
PW=$(cat "$HOME/.store-ops-uat-db-password")
ENC=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=''))" "$PW")
URL="postgresql://postgres.${UAT_REF}:${ENC}@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres"

case "$URL" in
  *"$PROD_REF"*) echo "REFUSING: connection string references the production project"; exit 2;;
esac

OUT=src/types/supabase.ts
TMP=$(mktemp)

# ── RETRY, because the failure is the NETWORK and not the schema ──────────
#
# This reaches the pooler every run. Measured 2026-12-02: two consecutive
# pushes were refused and the third succeeded on identical code — the call
# simply failed twice. The guard below was right to refuse (unknown is not
# a pass) and a transient blip should still not cost somebody a push.
#
# Three attempts, then the guard has the last word. The rule is unchanged:
# if the schema could not be read after three tries, nothing is claimed
# about the file and the exit is non-zero.
attempt=1
while [ "$attempt" -le 3 ]; do
  : > "$TMP"
  {
  echo "// GENERATED FILE — DO NOT EDIT."
  echo "//"
  echo "// Produced by scripts/uat/gen-types.sh from the live UAT schema."
  echo "// Regenerate after every migration:  npm run types:generate"
  echo "//"
  echo "// Hand-written interfaces drift. src/types/retail.ts described shop_traffic"
  echo "// as thai_count/foreigner_count for eight migrations after 010 reshaped it"
  echo "// into one row per nationality, and the compiler cheerfully agreed — which"
  echo "// is how two screens stayed broken without anyone noticing."
  echo ""
    # `|| true` is LOAD-BEARING, not sloppiness. Under `set -e` a non-zero
    # exit here kills the script on the spot — and the three-outcome guard
    # below, written to explain exactly this, is never reached. The hook then
    # refuses the push with a silent exit 1 and no line saying why. Measured:
    # that is precisely what happened. Let it fail, and let the grep decide.
    supabase gen types typescript --db-url "$URL" 2>/dev/null || true
  } > "$TMP"

  grep -q "export type Database" "$TMP" && break
  if [ "$attempt" -lt 3 ]; then
    echo "  (could not read the schema, attempt $attempt of 3 — retrying)" >&2
    sleep 3
  fi
  attempt=$((attempt + 1))
done

# ── "I could not ask" is NOT "the file is stale" ──────────────────────────
#
# This reaches the live database over the network every run. When that call
# fails or is slow, `supabase gen types` writes nothing and the comparison
# below sees an almost-empty file — and reported
#
#     FAIL: src/types/supabase.ts is stale
#
# which sends somebody to regenerate a file that was perfectly correct.
# Measured: `npm test` passed, the pre-push hook ran the same check a minute
# later on the same code and it failed, and only the hook's run log showed
# which check it was.
#
# A generated file with no `export type Database` in it did not come from a
# schema. Three outcomes, not two: matches, differs, COULD NOT ASK.
if ! grep -q "export type Database" "$TMP"; then
  echo "COULD NOT CHECK: the schema could not be read from UAT after 3 tries."
  echo "                 (exit 1, because unknown is not a pass — a push"
  echo "                  must not go green on a check that never ran.)"
  echo "                 This is a network or Supabase CLI failure, NOT a"
  echo "                 stale file. Nothing about src/types/supabase.ts is"
  echo "                 known either way. Try again."
  rm -f "$TMP"
  exit 1
fi

if [ "${1:-}" = "--check" ]; then
  if ! diff -q "$TMP" "$OUT" >/dev/null 2>&1; then
    echo "FAIL: $OUT is stale — the schema has moved since it was generated."
    echo "      Run: npm run types:generate"
    echo ""
    diff "$OUT" "$TMP" | head -40 || true
    rm -f "$TMP"
    exit 1
  fi
  rm -f "$TMP"
  echo "OK: $OUT matches the live schema."
else
  mv "$TMP" "$OUT"
  echo "Wrote $OUT ($(wc -l < "$OUT" | tr -d ' ') lines)."
fi
