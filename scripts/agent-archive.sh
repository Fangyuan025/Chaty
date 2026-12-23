#!/usr/bin/env bash
# Pack Chaty's agent for editors: the program that speaks the Agent Client
# Protocol (`chaty-headless acp`) with the engines it runs, in an archive that
# starts wherever it is unpacked. The ACP registry lists one per platform, and
# apps such as T3 Code fetch it from the release by its name.
#
#   macOS    chaty-headless, chaty-llama, chaty-mlx and its Metal library, out
#            of a built Chaty.app — signed and notarized with it
#   Linux    chaty-headless, chaty-llama, and in lib/ the libraries a system
#            may be without (the Vulkan loader, OpenMP, OpenSSL)
#   Windows  chaty-headless.exe, chaty-llama.exe, vulkan-1.dll
#
# Usage: scripts/agent-archive.sh <version> <Chaty.app | target/release> [out-dir]
set -euo pipefail
VERSION="${1:?usage: agent-archive.sh <version> <Chaty.app | target/release> [out-dir]}"
FROM="${2:?usage: agent-archive.sh <version> <Chaty.app | target/release> [out-dir]}"
OUT="${3:-.}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
DIR=$(mktemp -d)
trap 'rm -rf "$DIR"' EXIT

take() { for f in "$@"; do [ -f "$f" ] || { echo "error: no $f" >&2; exit 1; }; cp -p "$f" "$DIR/"; done; }

case "$(uname -s)" in
  Darwin)
    PLATFORM=darwin-aarch64
    take "$FROM/Contents/MacOS/"{chaty-headless,chaty-llama,chaty-mlx}
    # Beside the engine, where it looks for them first.
    cp -Rp "$FROM/Contents/Resources/"*.bundle "$DIR/"
    ;;
  Linux)
    PLATFORM=linux-$(uname -m)
    take "$FROM/"{chaty-headless,chaty-llama}
    mkdir "$DIR/lib"
    for bin in chaty-headless chaty-llama; do
      strip --strip-unneeded "$DIR/$bin"
      "$ROOT/scripts/standalone.sh" "$DIR/$bin" '$ORIGIN/lib'
    done
    # What every glibc desktop has stays the system's; the rest goes along.
    BASE='^(linux-vdso|ld-linux.*|libc|libm|libdl|librt|libpthread|libgcc_s|libstdc\+\+|libz)\.so'
    { ldd "$DIR/chaty-headless"; ldd "$DIR/chaty-llama"; } | sort -u | while read -r name arrow path _; do
      name=$(basename "$name")
      if [[ "$name" =~ $BASE ]]; then continue; fi
      if [ "$arrow" != "=>" ] || [ ! -f "$path" ]; then echo "error: $name is not found here" >&2; exit 1; fi
      # A library of the window's in here would bring the desktop's with it.
      case "$name" in *webkit*|libgtk*|libgdk*) echo "error: the agent links $name" >&2; exit 1 ;; esac
      cp -L "$path" "$DIR/lib/$name"
      patchelf --set-rpath '$ORIGIN' "$DIR/lib/$name"
    done
    ls "$DIR/lib"
    ;;
  MINGW*|MSYS*|CYGWIN*)
    PLATFORM=windows-x86_64
    take "$FROM/"{chaty-headless.exe,chaty-llama.exe,vulkan-1.dll}
    ;;
  *) echo "error: no agent for $(uname -s)" >&2; exit 1 ;;
esac
cp "$ROOT/LICENSE" "$DIR/"

NAME="chaty-agent-$VERSION-$PLATFORM"
if [[ "$PLATFORM" == windows-* ]]; then
  FILE="$OUT/$NAME.zip"
  rm -f "$FILE"
  pwsh -NoProfile -Command "Compress-Archive -Path '$(cygpath -w "$DIR")\\*' -DestinationPath '$(cygpath -w "$FILE")'"
else
  FILE="$OUT/$NAME.tar.gz"
  # No resource forks (._ files) from a Mac.
  COPYFILE_DISABLE=1 tar -czf "$FILE" -C "$DIR" $(ls "$DIR")
fi
echo "packed: $FILE ($(du -h "$FILE" | cut -f1))"
