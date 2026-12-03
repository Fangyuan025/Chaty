#!/usr/bin/env bash
# Would a Mac take this .dmg as a browser download? Marks a copy of it with
# the quarantine a browser sets, then asks Gatekeeper about the image and about
# the app inside it, as it is opened from there and once dragged out. Each must
# be accepted as "Notarized Developer ID", with the ticket stapled.
#
# Usage: scripts/gatekeeper-check.sh <Chaty.dmg>
set -euo pipefail
DMG="${1:?usage: gatekeeper-check.sh <Chaty.dmg>}"
WORK=$(mktemp -d)
MNT="$WORK/mnt"
cleanup() { hdiutil detach "$MNT" -quiet 2>/dev/null || true; rm -rf "$WORK"; }
trap cleanup EXIT

Q="0083;$(printf '%x' "$(date +%s)");Safari;$(uuidgen)"
cp "$DMG" "$WORK/download.dmg"
xattr -w com.apple.quarantine "$Q" "$WORK/download.dmg"

FAIL=0
accepted() { # <what> <spctl output>
  printf '%s\n' "$2"
  if printf '%s' "$2" | grep -q "accepted" && printf '%s' "$2" | grep -q "source=Notarized Developer ID"; then
    echo "ok: $1"
  else
    echo "::error::Gatekeeper does not take $1 as notarized" >&2; FAIL=1
  fi
}

accepted "the .dmg" "$(spctl -a -vv -t open --context context:primary-signature "$WORK/download.dmg" 2>&1 || true)"
xcrun stapler validate "$WORK/download.dmg" || FAIL=1

mkdir -p "$MNT"
hdiutil attach "$WORK/download.dmg" -nobrowse -readonly -mountpoint "$MNT" -quiet
APP="$MNT/Chaty.app"
[ -d "$APP" ] || { echo "::error::no Chaty.app in the .dmg" >&2; exit 1; }
accepted "Chaty.app in the .dmg" "$(spctl -a -vv -t exec "$APP" 2>&1 || true)"
xcrun stapler validate "$APP" || FAIL=1

# Dragged to Applications: Finder carries the quarantine across.
ditto "$APP" "$WORK/Chaty.app"
xattr -w com.apple.quarantine "$Q" "$WORK/Chaty.app"
accepted "Chaty.app dragged out" "$(spctl -a -vv -t exec "$WORK/Chaty.app" 2>&1 || true)"
codesign --verify --deep --strict "$WORK/Chaty.app" || FAIL=1

# Apple's own distribution check, where the runner has it (macOS 14+).
if command -v syspolicy_check >/dev/null 2>&1; then
  syspolicy_check distribution "$WORK/Chaty.app" || FAIL=1
fi

[ "$FAIL" = 0 ] || exit 1
echo "Gatekeeper takes it"
