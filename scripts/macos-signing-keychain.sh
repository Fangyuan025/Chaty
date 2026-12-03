#!/usr/bin/env bash
# CI: put the Developer ID identity in a keychain of its own, one codesign can
# use without a prompt, with Apple's Developer ID G2 intermediate beside it
# (without it the identity is not valid: "0 valid identities found").
#
# Reads APPLE_CERTIFICATE (the .p12, base64), APPLE_CERTIFICATE_PASSWORD and
# APPLE_SIGNING_IDENTITY. Writes SIGN_KEYCHAIN to $GITHUB_ENV, for
# sign-macos.sh and the clean-up step.
set -euo pipefail
: "${APPLE_CERTIFICATE:?APPLE_CERTIFICATE is not set}"
: "${APPLE_CERTIFICATE_PASSWORD:?APPLE_CERTIFICATE_PASSWORD is not set}"
: "${APPLE_SIGNING_IDENTITY:?APPLE_SIGNING_IDENTITY is not set}"

DIR="${RUNNER_TEMP:-$(mktemp -d)}"
KC="$DIR/chaty-signing.keychain-db"
PW=$(openssl rand -hex 24)

security create-keychain -p "$PW" "$KC"
security set-keychain-settings -lut 21600 "$KC"
security unlock-keychain -p "$PW" "$KC"

P12="$DIR/chaty-signing.p12"
# Pasted from `base64 -i … | pbcopy`: one line, but a line break or a space
# picked up on the way must not spoil it.
printf '%s' "$APPLE_CERTIFICATE" | tr -d ' \r\n' | base64 --decode > "$P12"
security import "$P12" -k "$KC" -P "$APPLE_CERTIFICATE_PASSWORD" \
  -T /usr/bin/codesign -T /usr/bin/security
rm -f "$P12"

CA="$DIR/DeveloperIDG2CA.cer"
curl -fsSL --retry 4 -o "$CA" https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer
# Already in the system keychain on some runners: that is fine.
security import "$CA" -k "$KC" 2>/dev/null || true

security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$PW" "$KC" >/dev/null
# Searched first, the runner's own keychains after it.
# shellcheck disable=SC2046
security list-keychains -d user -s "$KC" $(security list-keychains -d user | tr -d '"')

security find-identity -v -p codesigning "$KC"
if ! security find-identity -v -p codesigning "$KC" | grep -qF "\"$APPLE_SIGNING_IDENTITY\""; then
  echo "::error::the certificate in APPLE_CERTIFICATE is not a valid identity named as APPLE_SIGNING_IDENTITY" >&2
  exit 1
fi

if [ -n "${GITHUB_ENV:-}" ]; then echo "SIGN_KEYCHAIN=$KC" >> "$GITHUB_ENV"; fi
echo "signing keychain ready"
