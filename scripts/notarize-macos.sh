#!/usr/bin/env bash
# Notarize a signed Chaty.app or .dmg and staple the ticket to it, so it opens
# on a Mac that has not been online since.
#
# Reads APPLE_API_KEY_ID, APPLE_API_ISSUER (empty for an individual key) and
# APPLE_API_KEY_P8, the App Store Connect API key's text (BEGIN/END lines
# included; base64 of it works too).
#
# NOTARY_WAIT_HOURS (default 3) is how long to wait on Apple: a new team's
# first submissions sat for over a day. A submission is of these exact bytes:
# the same app signed again gets other code hashes, and no ticket for them.
#
# Usage: scripts/notarize-macos.sh <Chaty.app | Chaty.dmg>
set -euo pipefail
T="${1:?usage: notarize-macos.sh <Chaty.app | Chaty.dmg>}"
T="${T%/}"
: "${APPLE_API_KEY_ID:?APPLE_API_KEY_ID is not set}"
: "${APPLE_API_KEY_P8:?APPLE_API_KEY_P8 is not set}"

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
KEY="$WORK/AuthKey_$APPLE_API_KEY_ID.p8"
case "$APPLE_API_KEY_P8" in
  *"-----BEGIN"*) printf '%s\n' "$APPLE_API_KEY_P8" > "$KEY" ;;
  *) printf '%s' "$APPLE_API_KEY_P8" | tr -d ' \r\n' | base64 --decode > "$KEY" ;;
esac
AUTH=(--key "$KEY" --key-id "$APPLE_API_KEY_ID")
if [ -n "${APPLE_API_ISSUER:-}" ]; then AUTH+=(--issuer "$APPLE_API_ISSUER"); fi

# An app goes up as a zip that keeps its symlinks and attributes.
SUBMIT="$T"
if [ -d "$T" ]; then
  SUBMIT="$WORK/$(basename "$T").zip"
  ditto -c -k --keepParent "$T" "$SUBMIT"
fi

echo "notarizing $(basename "$T") ($(du -sh "$SUBMIT" | cut -f1))"
# notarytool's own --wait gives up at the first network error while it polls
# (a runner that dropped off the network for a moment, 58 minutes into a
# first submission): the upload is tried again, and the wait is ours. Only
# stdout is read for the JSON; what notarytool says on stderr goes to the log.
field() { python3 -c '
import json, sys
t = sys.stdin.read()
try:
    d = json.loads(t[t.index("{"):])
except Exception:
    d = {}
print(d.get(sys.argv[1]) or "")' "$1"; }

SUB=""
for i in 1 2 3; do
  OUT=$(xcrun notarytool submit "$SUBMIT" "${AUTH[@]}" --output-format json) || true
  SUB=$(printf '%s' "$OUT" | field id)
  [ -n "$SUB" ] && break
  echo "$OUT"
  echo "upload failed (try $i of 3)"
  sleep $((i * 30))
done
[ -n "$SUB" ] || { echo "::error::could not submit $(basename "$T") for notarization" >&2; exit 1; }
echo "submission $SUB"

STATUS=""
HOURS="${NOTARY_WAIT_HOURS:-3}"
DEADLINE=$(( $(date +%s) + HOURS * 3600 ))
while :; do
  OUT=$(xcrun notarytool info "$SUB" "${AUTH[@]}" --output-format json) || true
  STATUS=$(printf '%s' "$OUT" | field status)
  case "$STATUS" in
    Accepted|Invalid|Rejected) break ;;
    "In Progress") ;;
    *) echo "no status this time: $(printf '%s' "$OUT" | head -c 300)" ;;
  esac
  if [ "$(date +%s)" -ge "$DEADLINE" ]; then
    echo "::error::notarization of $(basename "$T") still '$STATUS' after $HOURS hours (submission $SUB)" >&2
    exit 1
  fi
  echo "$(date -u +%H:%M:%S) ${STATUS:-?}"
  sleep 30
done
echo "$(date -u +%H:%M:%S) $STATUS"

# The log names each file Apple took issue with, and the warnings an accepted
# submission can still carry.
xcrun notarytool log "$SUB" "${AUTH[@]}" || true
if [ "$STATUS" != "Accepted" ]; then
  echo "::error::notarization of $(basename "$T") ended as '$STATUS'" >&2
  exit 1
fi

# Apple's CDN can lag the acceptance by a little.
for i in 1 2 3 4 5; do
  if xcrun stapler staple "$T"; then break; fi
  [ "$i" = 5 ] && exit 1
  sleep $((i * 15))
done
xcrun stapler validate "$T"
echo "notarized and stapled: $T"
