# Build chaty-llama — the llama.cpp engine in its own process
# (src-tauri\src\bin\chaty-llama.rs) — on Windows. `tauri build` builds it
# along with the app; this is for building it alone.
#
# Usage (from a VS developer shell, with the Vulkan SDK for the GPU build):
#   .\scripts\build-llama-sidecar.ps1
# $env:CHATY_LLAMA_REV builds it against that llama.cpp commit instead of the
# one the bindings pin — what a runtime pack is built from
# (.github/workflows/runtimes.yml). The bindings stay at the revision
# Cargo.toml pins; only their llama.cpp checkout moves.
$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location (Join-Path $root "src-tauri")

$target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { "target" }

function Test-Optional($c) {
  (git -C $script:sub log -1 --format="%(trailers:key=Chaty-Carry,valueonly)" $c | Out-String).Trim() -eq "optional"
}
# A cherry-pick stopped only on files under tests/ — which a pack does not
# build (LLAMA_BUILD_TESTS is off) — goes on with upstream's copies of them.
function Complete-TestsOnly {
  $u = @(git -C $script:sub diff --name-only --diff-filter=U | Where-Object { $_ })
  if ($u.Count -eq 0 -or @($u | Where-Object { -not $_.StartsWith("tests/") }).Count -gt 0) { return $false }
  foreach ($f in $u) {
    git -C $script:sub checkout --ours -- $f 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { git -C $script:sub rm -q -- $f | Out-Null }
    git -C $script:sub add -- $f 2>$null | Out-Null
  }
  $env:GIT_EDITOR = "true"
  git -C $script:sub -c user.name=chaty -c user.email=chaty@localhost cherry-pick --continue | Out-Null
  $ok = $LASTEXITCODE -eq 0
  Remove-Item Env:GIT_EDITOR
  return $ok
}
# Upstream made this change itself, by scripts/llama-upstreamed.txt, and $base
# has it.
function Test-Upstreamed($c) {
  $m = Select-String -Path (Join-Path $root "scripts\llama-upstreamed.txt") -Pattern "^$c ([0-9a-f]+)"
  if (-not $m) { return $false }
  git -C $script:sub merge-base --is-ancestor $m.Matches[0].Groups[1].Value $script:base 2>$null
  return $LASTEXITCODE -eq 0
}
# Carry the pin's commits onto $base, leaving out the ones in $leave. Each is
# cherry-picked with -x, so a carried commit names the one it came from.
function Invoke-Carry($leave) {
  git -C $script:sub checkout --quiet --detach $script:base
  if ($LASTEXITCODE -ne 0) { throw "llama.cpp $env:CHATY_LLAMA_REV not found" }
  $carried = @(git -C $script:sub rev-list --reverse --no-merges "$($script:upstream)..$($script:carryTip)")
  foreach ($c in $carried) {
    if (-not $c) { continue }
    $what = (git -C $script:sub log -1 --format="%h %s" $c).Trim()
    if ($leave -contains $c) { Write-Host "llama.cpp: left out $what — does not compile, optional"; continue }
    if (Test-Upstreamed $c) { Write-Host "llama.cpp: $what — upstream has it"; continue }
    $patch = Join-Path $script:tmp ("carry-" + $c.Substring(0, 12) + ".patch")
    git -C $script:sub diff --output=$patch "$c^" $c
    git -C $script:sub apply --reverse --check $patch 2>$null
    if ($LASTEXITCODE -eq 0) { Write-Host "llama.cpp: $what — upstream has it"; continue }
    git -C $script:sub -c user.name=chaty -c user.email=chaty@localhost cherry-pick -x $c | Out-Null
    $picked = $LASTEXITCODE -eq 0
    if (-not $picked -and (Complete-TestsOnly)) {
      Write-Host "llama.cpp: carried $what — its tests left as upstream's"
      continue
    }
    if (-not $picked) {
      if (-not (Test-Optional $c)) { throw "$what does not apply to llama.cpp $env:CHATY_LLAMA_REV" }
      git -C $script:sub cherry-pick --abort
      Write-Host "llama.cpp: left out $what — does not apply, optional"
      continue
    }
    Write-Host "llama.cpp: carried $what"
  }
}
# The carried commits the compiler stopped in, from a failed build's log: the
# one that wrote the line an error is on, or — for an error on upstream's own
# line — every carried commit that changed that file. Returned as the commits
# they were carried from, a required one as "required:<commit>".
function Get-Culprits($log) {
  $re = 'llama\.cpp/([^ :()]+\.(?:c|cc|cpp|h|hpp|m|mm|cu|cuh|comp))(?::(\d+):\d+: (?:fatal )?error|\((\d+)\) ?: (?:fatal )?error)'
  $hits = @{}
  foreach ($line in Get-Content $log) {
    foreach ($m in [regex]::Matches(($line -replace '\\', '/'), $re)) {
      $l = if ($m.Groups[2].Success) { $m.Groups[2].Value } else { $m.Groups[3].Value }
      $hits["$($m.Groups[1].Value) $l"] = $true
    }
  }
  $commits = @{}
  foreach ($hit in $hits.Keys) {
    $f, $l = $hit -split ' '
    # Blamed on $base (the boundary) when the line is upstream's.
    $n = ((git -C $script:sub blame --porcelain -L "$l,$l" "$($script:base)..HEAD" -- $f 2>$null | Select-Object -First 1) -split ' ')[0]
    if (-not $n -or $n -eq $script:base) {
      foreach ($c in @(git -C $script:sub rev-list "$($script:base)..HEAD" -- $f)) { if ($c) { $commits[$c] = $true } }
    } else { $commits[$n] = $true }
  }
  foreach ($n in $commits.Keys) {
    $o = git -C $script:sub log -1 --format=%B $n | ForEach-Object { if ($_ -match '^\(cherry picked from commit ([0-9a-f]+)\)$') { $Matches[1] } }
    if (-not $o) { continue }
    if (Test-Optional $o) { $o } else { "required:$o" }
  }
}

$cargoArgs = @("build", "--release", "--bin", "chaty-llama")
$script:base = $null
if ($env:CHATY_LLAMA_REV) {
  $url = "https://github.com/Fangyuan025/llama-cpp-rs"
  $pin = (Select-String -Path Cargo.toml -Pattern '^llama-cpp-2 = .*rev = "([0-9a-f]+)"').Matches[0].Groups[1].Value
  if (-not $pin) { throw "no llama-cpp-rs revision in Cargo.toml" }
  # Short: llama.cpp's tree nests deep enough to hit MAX_PATH.
  $script:tmp = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { $env:TEMP }
  $src = Join-Path $script:tmp ("lrs-" + $pin.Substring(0, 8) + "-" + $env:CHATY_LLAMA_REV.Substring(0, 8))
  $script:sub = "$src\llama-cpp-sys-2\llama.cpp"
  if (-not (Test-Path (Join-Path $src ".git"))) {
    git clone --filter=blob:none $url $src
    if ($LASTEXITCODE -ne 0) { throw "clone failed" }
    git -C $src checkout --quiet $pin
    git -C $src submodule update --init --filter=blob:none llama-cpp-sys-2/llama.cpp
    # The pinned llama.cpp can be upstream plus a fix upstream has not merged
    # yet (on our fork of it). Those commits are carried onto the newer
    # upstream: one upstream already has is skipped, and one that no longer
    # applies fails the build — a pack without the fix would replace the
    # bundled engine that has it. A commit marked `Chaty-Carry: optional` (a
    # speed-up, or an architecture upstream does not have yet, whose models then
    # fall back to the bundled engine — never a fix of results) is left out
    # instead, and so is one that applies but no longer compiles (below).
    $script:carryTip = (git -C $script:sub rev-parse HEAD).Trim()
    git -C $script:sub fetch --quiet https://github.com/ggml-org/llama.cpp master
    if ($LASTEXITCODE -ne 0) { throw "upstream llama.cpp not reachable" }
    $script:upstream = (git -C $script:sub rev-parse FETCH_HEAD).Trim()
    git -C $script:sub fetch --quiet origin $env:CHATY_LLAMA_REV
    if ($LASTEXITCODE -ne 0) { throw "llama.cpp $env:CHATY_LLAMA_REV not found" }
    $script:base = (git -C $script:sub rev-parse FETCH_HEAD).Trim()
    Invoke-Carry @()
  }
  $fwd = $src -replace '\\', '/'
  Write-Host "chaty-llama: bindings $pin, llama.cpp $env:CHATY_LLAMA_REV"
  $cargoArgs += @("--config", "patch.`"$url`".llama-cpp-2.path=`"$fwd/llama-cpp-2`"",
                  "--config", "patch.`"$url`".llama-cpp-sys-2.path=`"$fwd/llama-cpp-sys-2`"")
}

# An optional commit can apply and still not compile on the newer upstream
# (upstream changed a function it calls): it is left out and the build runs
# again, until it builds or what stops it is not an optional commit's.
New-Item -ItemType Directory -Force -Path $target | Out-Null
$log = Join-Path $target "chaty-llama-build.log"
$leave = @()
while ($true) {
  # cargo's progress is on stderr: as text, not as PowerShell errors.
  $ErrorActionPreference = "Continue"
  & cargo @cargoArgs 2>&1 | ForEach-Object { "$_" } | Tee-Object -FilePath $log
  $code = $LASTEXITCODE
  $ErrorActionPreference = "Stop"
  if ($code -eq 0) { break }
  if (-not $script:base) { throw "cargo build failed" }
  $found = @(Get-Culprits $log | Where-Object { $_ -and $_ -notlike "required:*" })
  if ($found.Count -eq 0) { throw "llama.cpp $env:CHATY_LLAMA_REV does not compile with the commits carried onto it" }
  $leave += $found
  Invoke-Carry $leave
}
Write-Host "built: $target\release\chaty-llama.exe"
