#!/usr/bin/env bash
# Build chaty-llama — the llama.cpp engine in its own process
# (src-tauri/src/bin/chaty-llama.rs) — into src-tauri/target/release/.
# `tauri build` builds it along with the app; this is for building it alone.
#
# Env: CHATY_LLAMA_REV=<llama.cpp commit> builds it against that llama.cpp
#      instead of the one the bindings pin — what a runtime pack is built from
#      (.github/workflows/runtimes.yml). The bindings stay at the revision
#      Cargo.toml pins; only their llama.cpp checkout moves.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/src-tauri"

optional() {
  [[ "$(git -C "$SUB" log -1 --format='%(trailers:key=Chaty-Carry,valueonly)' "$1" | tr -d '[:space:]')" == optional ]]
}
# A cherry-pick stopped only on files under tests/ — which a pack does not
# build (LLAMA_BUILD_TESTS is off) — goes on with upstream's copies of them.
# SenseNova Loop's test lines met MiniCPM5 MoE's (b12845), and every carried
# architecture after it was left out with it.
tests_only() {
  local u f
  u=$(git -C "$SUB" diff --name-only --diff-filter=U)
  [[ -n "$u" ]] && ! grep -qv '^tests/' <<< "$u" || return 1
  for f in $u; do
    git -C "$SUB" checkout --ours -- "$f" 2>/dev/null || git -C "$SUB" rm -q -- "$f"
    git -C "$SUB" add -- "$f" 2>/dev/null || true
  done
  GIT_EDITOR=true git -C "$SUB" -c user.name=chaty -c user.email=chaty@localhost cherry-pick --continue >/dev/null
}
# Upstream made this change itself, by scripts/llama-upstreamed.txt, and $BASE
# has it.
upstreamed() {
  local u
  u=$(sed -n "s/^$1 \([0-9a-f]*\).*/\1/p" "$ROOT/scripts/llama-upstreamed.txt")
  [[ -n "$u" ]] && git -C "$SUB" merge-base --is-ancestor "$u" "$BASE" 2>/dev/null
}
# Carry the pin's commits onto $BASE, leaving out the ones named in $1. Each is
# cherry-picked with -x, so a carried commit names the one it came from.
carry() {
  local leave=" $1 " C what
  git -C "$SUB" checkout --quiet --detach "$BASE"
  for C in $(git -C "$SUB" rev-list --reverse --no-merges "$UPSTREAM..$CARRY_TIP"); do
    what=$(git -C "$SUB" log -1 --format='%h %s' "$C")
    if [[ "$leave" == *" $C "* ]]; then
      echo "llama.cpp: left out $what — does not compile, optional"
    elif upstreamed "$C" || git -C "$SUB" diff "$C^" "$C" | git -C "$SUB" apply --reverse --check - 2>/dev/null; then
      echo "llama.cpp: $what — upstream has it"
    elif git -C "$SUB" -c user.name=chaty -c user.email=chaty@localhost cherry-pick -x "$C" >/dev/null; then
      echo "llama.cpp: carried $what"
    elif tests_only; then
      echo "llama.cpp: carried $what — its tests left as upstream's"
    elif optional "$C"; then
      git -C "$SUB" cherry-pick --abort
      echo "llama.cpp: left out $what — does not apply, optional"
    else
      echo "error: $what does not apply to llama.cpp $CHATY_LLAMA_REV" >&2
      exit 1
    fi
  done
}
# The carried commits the compiler stopped in, from a failed build's log: the
# one that wrote the line an error is on, or — for an error on upstream's own
# line — every carried commit that changed that file. Printed as the commits
# they were carried from, a required one as `required:<commit>`.
culprits() {
  local f l n o
  tr '\\' '/' < "$1" \
    | grep -oE 'llama\.cpp/[^ :()]+\.(c|cc|cpp|h|hpp|m|mm|cu|cuh|comp)(:[0-9]+:[0-9]+: (fatal )?error|\([0-9]+\) ?: (fatal )?error)' \
    | sed -E 's#^llama\.cpp/##; s#[:(]([0-9]+)[):].*# \1#' | sort -u \
    | while read -r f l; do
        # Blamed on $BASE (the boundary) when the line is upstream's.
        n=$(git -C "$SUB" blame --porcelain -L "$l,$l" "$BASE..HEAD" -- "$f" 2>/dev/null | head -1 | cut -d' ' -f1)
        if [[ -z "$n" || "$n" == "$BASE" ]]; then
          git -C "$SUB" rev-list "$BASE..HEAD" -- "$f"
        else
          echo "$n"
        fi
      done | sort -u | while read -r n; do
        o=$(git -C "$SUB" log -1 --format=%B "$n" | sed -n 's/^(cherry picked from commit \([0-9a-f]*\))$/\1/p')
        [[ -n "$o" ]] || continue
        if optional "$o"; then echo "$o"; else echo "required:$o"; fi
      done
}

ARGS=(--release --bin chaty-llama)
if [[ -n "${CHATY_LLAMA_REV:-}" ]]; then
  URL=https://github.com/Fangyuan025/llama-cpp-rs
  PIN=$(sed -n 's/^llama-cpp-2 = .*rev = "\([0-9a-f]*\)".*/\1/p' Cargo.toml | head -1)
  [[ -n "$PIN" ]] || { echo "error: no llama-cpp-rs revision in Cargo.toml" >&2; exit 1; }
  SRC="$ROOT/src-tauri/target/llama-rs-$PIN-${CHATY_LLAMA_REV:0:12}"
  SUB="$SRC/llama-cpp-sys-2/llama.cpp"
  if [[ ! -d "$SRC/.git" ]]; then
    git clone --filter=blob:none "$URL" "$SRC"
    git -C "$SRC" checkout --quiet "$PIN"
    git -C "$SRC" submodule update --init --filter=blob:none llama-cpp-sys-2/llama.cpp
    # The pinned llama.cpp can be upstream plus a fix upstream has not merged
    # yet (on our fork of it). Those commits are carried onto the newer
    # upstream: one upstream already has is skipped, and one that no longer
    # applies fails the build — a pack without the fix would replace the
    # bundled engine that has it. A commit marked `Chaty-Carry: optional` (a
    # speed-up, or an architecture upstream does not have yet, whose models then
    # fall back to the bundled engine — never a fix of results) is left out
    # instead, and so is one that applies but no longer compiles (below).
    CARRY_TIP=$(git -C "$SUB" rev-parse HEAD)
    git -C "$SUB" fetch --quiet https://github.com/ggml-org/llama.cpp master
    UPSTREAM=$(git -C "$SUB" rev-parse FETCH_HEAD)
    git -C "$SUB" fetch --quiet origin "$CHATY_LLAMA_REV"
    BASE=$(git -C "$SUB" rev-parse FETCH_HEAD)
    carry ""
  fi
  echo "chaty-llama: bindings $PIN, llama.cpp $(git -C "$SRC/llama-cpp-sys-2/llama.cpp" rev-parse HEAD)"
  ARGS+=(--config "patch.\"$URL\".llama-cpp-2.path=\"$SRC/llama-cpp-2\""
         --config "patch.\"$URL\".llama-cpp-sys-2.path=\"$SRC/llama-cpp-sys-2\"")
  # The patch makes the bindings path dependencies, and cargo writes that into
  # Cargo.lock (their `source` lines go). Put the lock back afterwards, so a
  # local build against another llama.cpp leaves nothing to commit by mistake.
  cp Cargo.lock "$SRC.Cargo.lock"
  trap 'cp "$SRC.Cargo.lock" "$ROOT/src-tauri/Cargo.lock"' EXIT
fi

# An optional commit can apply and still not compile on the newer upstream
# (upstream changed a function it calls): it is left out and the build runs
# again, until it builds or what stops it is not an optional commit's.
LOG="${CARGO_TARGET_DIR:-$ROOT/src-tauri/target}/chaty-llama-build.log"
mkdir -p "$(dirname "$LOG")"
LEAVE=""
until cargo build "${ARGS[@]}" 2>&1 | tee "$LOG"; do
  [[ -n "${CHATY_LLAMA_REV:-}" && -n "${BASE:-}" ]] || exit 1
  FOUND=$(culprits "$LOG" | grep -v '^required:' || true)
  if [[ -z "$FOUND" ]]; then
    echo "error: llama.cpp $CHATY_LLAMA_REV does not compile with the commits carried onto it" >&2
    exit 1
  fi
  LEAVE="$LEAVE $(echo $FOUND)"
  carry "$LEAVE"
done
BIN="${CARGO_TARGET_DIR:-$ROOT/src-tauri/target}/release/chaty-llama"
"$ROOT/scripts/standalone.sh" "$BIN"
echo "built: $BIN"
