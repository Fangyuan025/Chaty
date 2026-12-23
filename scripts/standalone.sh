#!/usr/bin/env bash
# Make a Linux chaty-llama or chaty-headless start where the app's libraries
# are not.
#
# Both link the app's crate, and with it the voice library's (sherpa-onnx,
# ONNX Runtime) DT_NEEDED entries, though none of their symbols is left in
# them once unused code is dropped. A runtime pack runs from the data folder,
# and an editor runs the agent's archive from a folder of its own, so those
# entries would keep them from starting. They are removed here; the macOS
# build weak-links the same library (build.rs), and Windows delay-loads it.
#
# Usage: scripts/standalone.sh path/to/binary [rpath]
#   rpath: also set this RPATH (the AppImage's '$ORIGIN/../lib').
set -euo pipefail
BIN="$1"
NAME=$(basename "$BIN")
[ "$(uname -s)" = Linux ] || exit 0
command -v patchelf >/dev/null || { echo "error: patchelf is needed" >&2; exit 1; }
for lib in $(patchelf --print-needed "$BIN" | grep -Ei 'sherpa|onnxruntime' || true); do
  patchelf --remove-needed "$lib" "$BIN"
  echo "$NAME: no longer needs $lib"
done
if [ -n "${2:-}" ]; then
  patchelf --set-rpath "$2" "$BIN"
fi
echo "$NAME needs: $(patchelf --print-needed "$BIN" | tr '\n' ' ')"
