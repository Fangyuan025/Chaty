#!/usr/bin/env python3
"""Decide which runtime packs to build (.github/workflows/runtimes.yml).

A pack is the engine wrapper of the newest Chaty release (its source, by tag:
what users run, not what main has yet) built against a newer upstream engine:

  llama  the newest build ggml-org/llama.cpp publishes (one per commit that
         passed its CI)
  sd     the newest stable-diffusion.cpp commit
  audio  the newest audio.cpp commit
  mlx    the newest mlx-swift-lm commit

A revision already published for a platform from this release's own commit,
or the one that release ships with, is skipped — one published from an older
release, or from this release before a re-cut moved its tag, is built again:
an app runs only packs of its own build (runtimes.rs, built_for_this_app).
Prints the build matrix as JSON.

Env: ENGINES ("llama,sd,audio,mlx" …), LLAMA_REV, SD_REV, AUDIO_REV, MLX_REV
     (blank = newest upstream), SOURCE (a tag; blank = the latest release),
     INDEX (path of the published runtimes.json, may be missing),
     GITHUB_REPOSITORY.
"""
import base64
import datetime
import json
import os
import re
import subprocess
import sys

UPSTREAM = {
    "llama": ("ggml-org/llama.cpp", None),
    "sd": ("leejet/stable-diffusion.cpp", "master"),
    "audio": ("0xShug0/audio.cpp", "main"),
    "mlx": ("ml-explore/mlx-swift-lm", "main"),
}
DESKTOP = [("macos-arm64", "macos-15"), ("windows-x64", "windows-latest"), ("linux-x64", "ubuntu-22.04")]
PLATFORMS = {
    "llama": DESKTOP,
    "sd": DESKTOP,
    "audio": DESKTOP,
    # mlx-swift-lm's main follows the newest Swift, as its own CI does
    # (Xcode-latest): Xcode 26.6, macOS 26's newest, crashes in the
    # region-based isolation checker on code 27 compiles (ChatSession.swift,
    # December 18). The Xcode 27 image's newest Xcode builds it; the pack
    # still runs on macOS 14, its deployment target.
    "mlx": [("macos-arm64", "xcode-27")],
}


def gh(path):
    out = subprocess.run(["gh", "api", path], check=True, capture_output=True, text=True).stdout
    return json.loads(out)


def bundled(source):
    """engine id -> (upstream, rev) the release ships with, from its runtimes.rs."""
    repo = os.environ.get("GITHUB_REPOSITORY", "Fangyuan025/Chaty")
    try:
        src = base64.b64decode(gh(f"repos/{repo}/contents/src-tauri/src/runtimes.rs?ref={source}")["content"]).decode()
    except subprocess.CalledProcessError:
        return None
    found = {}
    for m in re.finditer(r'Engine::(\w+) => Bundled \{ upstream: "([^"]+)", rev: "([0-9a-f]+)"', src):
        found[m.group(1).lower()] = (m.group(2), m.group(3))
    return found


def newest(engine):
    repo, branch = UPSTREAM[engine]
    if branch is None:
        # llama.cpp tags every build it publishes; the newest one, prerelease or not.
        tag = gh(f"repos/{repo}/releases?per_page=1")[0]["tag_name"]
        return gh(f"repos/{repo}/commits/{tag}")["sha"]
    return gh(f"repos/{repo}/commits/{branch}")["sha"]


# stable-diffusion.cpp's C API has moved past the wrapper more than once; a
# wrapper from before a move cannot build against it. Each move as the header's
# marker and the wrapper's, newest first: progress and previews registered on
# the context (2759cb0) and the log callback's thread (825c96f), both 2026-12-05;
# options, pictures and results made opaque, set and read by key (532d2c1).
SD_API_MOVES = [
    ("use_output_thread", "CHATY_SD_LOG_THREAD"),
    ("sd_ctx_set_progress_callback", "CHATY_SD_CTX_PROGRESS"),
    ("sd_ctx_opt_create", "CHATY_SD_OPT_API"),
]


def file_at(repo, path, ref):
    try:
        return base64.b64decode(gh(f"repos/{repo}/contents/{path}?ref={ref}")["content"]).decode()
    except subprocess.CalledProcessError:
        return ""


def sd_rev_for(source, rev):
    """The newest stable-diffusion.cpp commit the release's wrapper builds
    against: `rev`, unless upstream's API moved past the wrapper — then the
    commit before the move. A release from before a move keeps its packs
    coming, not a build that fails every day until the next release."""
    repo = os.environ.get("GITHUB_REPOSITORY", "Fangyuan025/Chaty")
    upstream = UPSTREAM["sd"][0]
    wrapper = file_at(repo, "src-tauri/sd-sidecar/main.cpp", source)
    for header_marker, wrapper_marker in SD_API_MOVES:
        if wrapper_marker in wrapper:
            continue
        if header_marker not in file_at(upstream, "include/stable-diffusion.h", rev):
            continue
        # The commit that brought the marker in: the oldest of the header's
        # recent changes that has it. Its parent is the newest without.
        changes = gh(f"repos/{upstream}/commits?path=include/stable-diffusion.h&sha={rev}&per_page=30")
        introduced = None
        for c in changes:
            if header_marker in file_at(upstream, "include/stable-diffusion.h", c["sha"]):
                introduced = c
            else:
                break
        if introduced is None or not introduced.get("parents"):
            continue
        rev = introduced["parents"][0]["sha"]
        print(f"sd: {source}'s wrapper predates upstream's {header_marker} ({introduced['sha'][:7]}); building {rev[:7]}", file=sys.stderr)
    return rev


# What mlx-swift-lm's manifest asks of mlx-swift, the MLX core under it.
MLX_CORE = re.compile(r'ml-explore/mlx-swift"\s*,\s*\.upToNextMinor\(from:\s*"(\d+)\.(\d+)\.(\d+)"\)')


def takes_core(manifest, core):
    m = MLX_CORE.search(manifest)
    if not m:
        return False
    low, have = tuple(map(int, m.groups())), tuple(map(int, core.split(".")))
    return low <= have and low[:2] == have[:2]


def mlx_core_of(source):
    """The mlx-swift version the release's chaty-mlx was built and measured on."""
    repo = os.environ.get("GITHUB_REPOSITORY", "Fangyuan025/Chaty")
    resolved = file_at(repo, "src-tauri/mlx-sidecar/Package.resolved", source)
    for pin in json.loads(resolved or "{}").get("pins", []):
        if pin["identity"] == "mlx-swift":
            return pin["state"].get("version", "")
    return ""


def mlx_rev_for(core, rev):
    """The newest mlx-swift-lm commit up to `rev` that builds on `core`, or
    None. A pack moves the library, not the core below it: a new core comes
    with a release, whose models have been timed on it. mlx-swift 0.33.1 (MLX
    0.32.5) came in with a day's pack, which answered its handshake like any
    other and ran Inkling 2 at 11 tokens a second instead of 24."""
    upstream = UPSTREAM["mlx"][0]
    if takes_core(file_at(upstream, "Package.swift", rev), core):
        return rev
    changes = gh(f"repos/{upstream}/commits?path=Package.swift&sha={rev}&per_page=60")
    for past, change in zip(changes, changes[1:]):
        if takes_core(file_at(upstream, "Package.swift", change["sha"]), core):
            return past["parents"][0]["sha"]
    return None


def main():
    repo = os.environ.get("GITHUB_REPOSITORY", "Fangyuan025/Chaty")
    source = os.environ.get("SOURCE", "").strip() or gh(f"repos/{repo}/releases/latest")["tag_name"]
    ships = bundled(source)
    source_sha = gh(f"repos/{repo}/commits/{source}")["sha"]
    if ships is None:
        # A release from before runtime packs: nothing to build them from.
        print(f"{source} has no runtime packs", file=sys.stderr)
        print("[]")
        return
    engines = [e.strip() for e in os.environ.get("ENGINES", "llama,sd,audio,mlx").split(",") if e.strip()]
    index = {"packs": []}
    path = os.environ.get("INDEX", "")
    if path and os.path.exists(path):
        index = json.load(open(path, encoding="utf-8"))
    # By platform: one that failed to build is tried again next time, while
    # the others of that revision stay published.
    published = {(p["engine"], p["rev"], p["platform"], p.get("source", "")) for p in index.get("packs", [])}
    matrix = []
    for engine in engines:
        if engine not in UPSTREAM:
            print(f"unknown engine {engine}", file=sys.stderr)
            sys.exit(1)
        repo_up = UPSTREAM[engine][0]
        rev = os.environ.get(f"{engine.upper()}_REV", "").strip()
        core, held = "", False
        if not rev:
            rev = newest(engine)
            if engine == "sd":
                rev = sd_rev_for(source, rev)
            if engine == "mlx":
                core = mlx_core_of(source)
                rev, top = mlx_rev_for(core, rev), rev
                if rev is None:
                    print(f"mlx: no {repo_up} commit builds on {source}'s mlx-swift {core}", file=sys.stderr)
                    continue
                held = rev != top
                if held:
                    print(f"mlx: {top[:7]} needs a newer MLX than {source}'s mlx-swift {core}; building {rev[:7]}", file=sys.stderr)
        commit = gh(f"repos/{repo_up}/commits/{rev}")
        rev, date = commit["sha"], commit["commit"]["committer"]["date"]
        if held:
            # Dated by its build, so an app that has already taken a pack from
            # past this commit moves on to it: apps take the later date.
            date = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        if ships.get(engine, ("", ""))[1] == rev:
            print(f"{engine}: {rev[:7]} is what {source} ships with", file=sys.stderr)
            continue
        version = f"{date[:10].replace('-', '.')}-{rev[:7]}"
        for platform, runner in PLATFORMS[engine]:
            if (engine, rev, platform, source_sha) in published:
                print(f"{engine}: {rev[:7]} for {platform} is published from {source} already", file=sys.stderr)
                continue
            matrix.append({"engine": engine, "platform": platform, "runner": runner, "source": source,
                           "upstream": repo_up, "rev": rev, "date": date, "version": version, "core": core})
    print(json.dumps(matrix))


if __name__ == "__main__":
    main()
