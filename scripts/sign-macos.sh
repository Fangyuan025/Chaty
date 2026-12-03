#!/usr/bin/env bash
# Sign a built Chaty.app for distribution: inside out, every piece of code with
# the hardened runtime and a secure timestamp, as notarization requires.
#
#   1. the libraries in Contents/Frameworks (onnxruntime, sherpa-onnx: they come
#      with their builders' signatures, which notarization does not take)
#   2. the MLX resource bundles in Contents/Resources (no code; signed so the
#      app's seal names them)
#   3. every helper in Contents/MacOS (chaty-llama, chaty-mlx, chaty-sd,
#      chaty-audio, chaty-headless): the app's entitlements, which they run
#      under as the app does
#   4. the app itself
#
# Identity from APPLE_SIGNING_IDENTITY, looked up in SIGN_KEYCHAIN when that is
# set (macos-signing-keychain.sh). Without one it signs ad hoc, with no
# timestamp, so the same steps can be tried on a local build.
#
# Usage: scripts/sign-macos.sh <path/to/Chaty.app>
set -euo pipefail
APP="${1:?usage: sign-macos.sh <Chaty.app>}"
APP="${APP%/}"
ENT="$(cd "$(dirname "$0")/.." && pwd)/src-tauri/entitlements.plist"
ID="${APPLE_SIGNING_IDENTITY:--}"

[ -f "$APP/Contents/Info.plist" ] || { echo "error: $APP is not an app bundle" >&2; exit 1; }
[ -f "$ENT" ] || { echo "error: no entitlements at $ENT" >&2; exit 1; }

ARGS=(--force --sign "$ID")
if [ "$ID" = "-" ]; then ARGS+=(--timestamp=none); else ARGS+=(--timestamp); fi
if [ -n "${SIGN_KEYCHAIN:-}" ]; then ARGS+=(--keychain "$SIGN_KEYCHAIN"); fi

MAIN=$(plutil -extract CFBundleExecutable raw "$APP/Contents/Info.plist")
ismacho() { file -b "$1" | grep -q '^Mach-O'; }

# Code anywhere but where the steps below sign it would go out unsigned (or
# with someone else's signature) and fail notarization: stop at it here.
while IFS= read -r -d '' F; do
  case "$F" in
    "$APP/Contents/MacOS/"*|"$APP/Contents/Frameworks/"*.dylib) ;;
    *) if ismacho "$F"; then echo "error: code in an unexpected place: $F" >&2; exit 1; fi ;;
  esac
done < <(find "$APP" -type f -print0)

shopt -s nullglob
for F in "$APP"/Contents/Frameworks/*.dylib; do
  codesign "${ARGS[@]}" --options runtime "$F"
done
for B in "$APP"/Contents/Resources/*.bundle; do
  codesign "${ARGS[@]}" "$B"
done
for F in "$APP"/Contents/MacOS/*; do
  [ "$(basename "$F")" = "$MAIN" ] && continue
  ismacho "$F" || { echo "error: $F is not code" >&2; exit 1; }
  codesign "${ARGS[@]}" --options runtime --entitlements "$ENT" "$F"
done
codesign "${ARGS[@]}" --options runtime --entitlements "$ENT" "$APP"

# ---- what was signed is what notarization will look at ----
codesign --verify --deep --strict --verbose=2 "$APP"
TEAM=$(codesign -dv "$APP" 2>&1 | sed -n 's/^TeamIdentifier=//p')
FAIL=0
while IFS= read -r -d '' F; do
  ismacho "$F" || continue
  INFO=$(codesign -dv "$F" 2>&1)
  case "$INFO" in *"flags="*"runtime"*) ;; *) echo "error: no hardened runtime: $F" >&2; FAIL=1 ;; esac
  T=$(printf '%s\n' "$INFO" | sed -n 's/^TeamIdentifier=//p')
  [ "$T" = "$TEAM" ] || { echo "error: $F is signed for team '$T', the app for '$TEAM'" >&2; FAIL=1; }
  if [ "$ID" != "-" ]; then
    case "$INFO" in *"Timestamp="*) ;; *) echo "error: no secure timestamp: $F" >&2; FAIL=1 ;; esac
  fi
done < <(find "$APP" -type f -print0)
E=$(codesign -d --entitlements - --xml "$APP" 2>/dev/null)
case "$E" in *com.apple.security.device.audio-input*) ;; *) echo "error: the app lost its microphone entitlement" >&2; FAIL=1 ;; esac
case "$E" in *get-task-allow*) echo "error: get-task-allow is set (notarization refuses it)" >&2; FAIL=1 ;; esac
[ "$FAIL" = 0 ] || exit 1
echo "signed: $APP (team ${TEAM:-ad hoc})"
