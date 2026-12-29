/** The run-check wrap-up note, end to end through the REAL loop: write code,
 *  try to deliver without running anything → exactly one nudge; run it for
 *  real → silence; fake a check with a read-only command → still nudged.
 *  Threshold behavior itself is unit-tested in wrapupGate.test.ts — this
 *  file proves the LOOP feeds the gate honest state. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0,
};
g.navigator ??= { userAgent: "chaty-test" };

const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");
const { runAgentTurn } = await import("./agentLoop");

type Ev = { type: string; [k: string]: unknown };
type Chan = { onmessage?: (ev: Ev) => void };

const BIG_PY = Array.from({ length: 40 }, (_, i) => `print(${i})`).join("\n");
const call = (name: string, args: Record<string, unknown>) =>
  `<tool_call>${JSON.stringify({ name, arguments: args })}</tool_call>`;

async function runRounds(
  rounds: string[],
  // What browser_refresh reports having reloaded — the page the browser
  // was left on, possibly by an earlier turn.
  opts: { refreshUrl?: string; workspace?: string } = {},
): Promise<{ injects: string[]; final: string }> {
  const script = [...rounds];
  const files = new Map<string, string>();
  mockIPC(async (cmd, args) => {
    if (cmd === "browser_refresh")
      return `Reloaded (cache ignored): ${opts.refreshUrl ?? "http://localhost:5173/"}\nTitle: app\n\n[page]`;
    // A page that is not up: navigating to any ".../down" URL fails.
    const url = (args as { url?: unknown } | undefined)?.url;
    if (typeof url === "string" && url.includes("/down")) throw new Error("net::ERR_CONNECTION_REFUSED");
    if (cmd === "generate") {
      const ch = (args as { onEvent: Chan }).onEvent;
      ch.onmessage?.({ type: "token", text: script.shift() ?? "Done." });
      ch.onmessage?.({ type: "done", stats: { completionTokens: 8, tokensPerSecond: 50, promptTokens: 100 } });
      return null;
    }
    if (cmd === "agent_write_file") {
      const a = args as { path?: string; content?: string };
      files.set(String(a.path), String(a.content ?? ""));
      return "written";
    }
    if (cmd === "agent_bash") {
      // Commands containing "fail" exit 1; "eperm" produces a permission
      // error — lets scripts exercise those paths without a second mock.
      const c = String((args as { command?: string }).command ?? "");
      if (c.includes("eperm"))
        return { stdout: "", stderr: "rm: /Users/x/.npm: Operation not permitted", code: 1, timedOut: false, bgId: null };
      if (c.includes("pipeswallow"))
        return { stdout: "error: Invalid manifest\nsandbox-exec: sandbox_apply: Operation not permitted", stderr: "", code: 0, timedOut: false, bgId: null };
      return c.includes("fail")
        ? { stdout: "", stderr: "error: build failed", code: 1, timedOut: false, bgId: null }
        : { stdout: "ok", stderr: "", code: 0, timedOut: false, bgId: null };
    }
    if (cmd === "agent_validate_change") {
      const f = String(((args as { files?: string[] }).files ?? []).join(","));
      if (f.includes("red")) return "验证目标: red.py\n\n$ pytest red\n✗ 失败 (exit 1)\nFAILED red";
      if (f.includes("green")) return "验证目标: green.py\n\n$ pytest green\n✓ 通过\n";
      return "验证目标: tool.py\n\n没有发现与改动相关的测试(按 test_*.py 约定查找)。";
    }
    if (cmd === "agent_read_file" || cmd === "agent_read_file_raw") {
      const p = String((args as { path?: string }).path);
      if (files.has(p)) return files.get(p);
      throw new Error("no such file");
    }
    if (cmd === "agent_list_files") {
      const q = String((args as { query?: string }).query ?? "");
      if (q.includes(".app/Contents")) return []; // no packaged bundle in tests
      return ["kept.py"];
    }
    if (cmd === "agent_gone_files") {
      return (args as { paths: string[] }).paths.filter((p) => p !== "kept.py");
    }
    if (cmd === "agent_list_dir") {
      const p = (args as { path?: string }).path;
      if (!p) return [{ name: "CalendarApp", isDir: true, size: 0 }];
      return [
        { name: "App.swift", isDir: false, size: 100 },
        { name: "Views", isDir: true, size: 0 },
      ];
    }
    return null;
  });
  const injects: string[] = [];
  let final = "";
  await runAgentTurn(
    "build the tool",
    [],
    opts.workspace ?? "/tmp/ws",
    "en",
    {
      thinkMode: "off", maxSteps: 12,
      signal: { cancelled: false },
      approve: async () => true,
      approveDir: async () => false,
      approveSudo: async () => ({ ok: false }),
    } as never,
    {
      onThinking: () => {}, onAssistantText: () => {}, onStep: () => {},
      onFinal: (t) => { final = t; },
      onError: (m) => { throw new Error(`loop errored: ${m}`); },
      onTrace: (ev) => { if (ev.kind === "inject") injects.push(ev.text); },
    },
  );
  return { injects, final };
}

const RUN_MARK = "read-only commands don't count";
// The browser note's own wording — tool results echo "browser_navigate" too.
const WEB_MARK = "changed after the last browser check";

describe("run-check through the real loop", () => {
  beforeEach(() => {});
  afterEach(() => clearMocks());

  it("write big code, keep delivering without a single run → two nudges (2nd sharpened), then stands", async () => {
    const { injects, final } = await runRounds([
      call("write_file", { path: "tool.py", content: BIG_PY }),
      "All done, tool.py is ready.",
      "Final: shipped without a run, as instructed.",
      "Truly final.",
    ]);
    expect(injects.filter((i) => i.includes(RUN_MARK))).toHaveLength(1);
    expect(injects.filter((i) => i.includes("Second reminder"))).toHaveLength(1);
    expect(final).toContain("Truly final");
  });

  it("write big code, actually run it → no nudge", async () => {
    const { injects, final } = await runRounds([
      call("write_file", { path: "tool.py", content: BIG_PY }),
      call("bash", { command: "python3 tool.py" }),
      "All done, ran clean.",
    ]);
    expect(injects.some((i) => i.includes(RUN_MARK))).toBe(false);
    expect(final).toContain("All done");
  });

  it("a read-only command is not verification → still nudged (both shots)", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "tool.py", content: BIG_PY }),
      call("bash", { command: "ls -la" }),
      "All done.",
      "Final.",
      "Final final.",
    ]);
    expect(injects.filter((i) => i.includes(RUN_MARK))).toHaveLength(1);
    expect(injects.filter((i) => i.includes("Second reminder"))).toHaveLength(1);
  });

  it("nudge answered with a real green run → no second reminder", async () => {
    const { injects, final } = await runRounds([
      call("write_file", { path: "tool.py", content: BIG_PY }),
      "All done.",
      call("bash", { command: "python3 tool.py" }),
      "Verified and done.",
    ]);
    expect(injects.filter((i) => i.includes(RUN_MARK))).toHaveLength(1);
    expect(injects.some((i) => i.includes("Second reminder"))).toBe(false);
    expect(final).toContain("Verified");
  });

  it("small single edit stays frictionless — no nudge below the bar", async () => {
    const { injects, final } = await runRounds([
      call("write_file", { path: "tiny.py", content: "print('hi')" }),
      "Done, one-liner written.",
    ]);
    expect(injects.some((i) => i.includes(RUN_MARK))).toBe(false);
    expect(final).toContain("one-liner");
  });

  // ── CalendarApp audit scenarios: the exploits that shipped a project ──
  // ── that didn't compile must each still end in a nudge.              ──

  it("failed build + symbolic checks (the audit's exact combo) → red-build nudge", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "app.swift", content: BIG_PY }),
      call("bash", { command: "xcodebuild build # fail" }),
      call("bash", { command: "swift --version" }),
      call("bash", { command: "cd CalendarApp && swiftc -parse a.swift b.swift" }),
      "All done, project delivered.",
      "Final: shipping anyway.",
      "Final final.",
    ]);
    const red = injects.filter((i) => i.includes("FAILED") && i.includes("until it passes"));
    expect(red.length).toBeGreaterThanOrEqual(1);
    expect(red.length).toBeLessThanOrEqual(2); // one extra push-back max
  });

  it("symbolic probe after edits → in-flight hint pointing at validate_change, twice max", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "app.swift", content: BIG_PY }),
      call("bash", { command: "swift --version" }),
      call("bash", { command: "swiftc -parse app.swift" }),
      call("bash", { command: "swiftc -parse app.swift 2>&1 | head -5" }),
      "All done.",
      "Final.",
    ]);
    const hints = injects.filter((i) => i.includes("version/syntax probe"));
    expect(hints).toHaveLength(2);
  });

  it("failed build then a real green run → silence", async () => {
    const { injects, final } = await runRounds([
      call("write_file", { path: "app.swift", content: BIG_PY }),
      call("bash", { command: "xcodebuild build # fail" }),
      call("bash", { command: "xcodebuild build" }),
      "All done, build is green.",
    ]);
    expect(injects.some((i) => i.includes(RUN_MARK) || i.includes("FAILED"))).toBe(false);
    expect(final).toContain("green");
  });

  it("validate_change that found nothing to run is a no-op → still nudged", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "tool.py", content: BIG_PY }),
      call("validate_change", { files: ["tool.py"] }),
      "All done.",
      "Final.",
      "Final final.",
    ]);
    expect(injects.filter((i) => i.includes(RUN_MARK))).toHaveLength(1);
    expect(injects.filter((i) => i.includes("Second reminder"))).toHaveLength(1);
  });

  it("identical read_file repeats → soft-locked act-instead notes, turn survives", async () => {
    const rd = call("read_file", { path: "kept.py" });
    const { injects, final } = await runRounds([
      call("write_file", { path: "kept.py", content: "print(1)" }),
      rd,
      rd,
      rd,
      rd,
      call("bash", { command: "python3 kept.py" }),
      "Acted and done.",
    ]);
    expect(injects.filter((i) => i.includes("reading again reveals nothing new"))).toHaveLength(2);
    expect(final).toContain("Acted and done");
  });

  it("hand-writing project.pbxproj → one scaffold steer to SwiftPM", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "X.xcodeproj/project.pbxproj", content: "// !$*UTF8*$!\n{}" }),
      call("write_file", { path: "X.xcodeproj/project.pbxproj", content: "// !$*UTF8*$!\n{ objects = {}; }" }),
      "Done.",
    ]);
    expect(injects.filter((i) => i.includes("[scaffold]"))).toHaveLength(1);
  });

  it("minesweeper shape: edit after release build, package+launch old binary → stale warning, ledger stays dirty", async () => {
    const swiftApp = "import SwiftUI\n@main\nstruct M: App { var body: some Scene { WindowGroup { Text(\"x\") } } }";
    const { injects } = await runRounds([
      call("write_file", { path: "Sources/M/App.swift", content: swiftApp }),
      call("write_file", { path: "Sources/M/GameLogic.swift", content: BIG_PY }),
      call("bash", { command: "swift build -c release" }),
      call("bash", { command: 'mkdir -p M.app/Contents/MacOS && cp .build/release/M M.app/Contents/MacOS/' }),
      call("edit_file", { path: "Sources/M/GameLogic.swift", old_string: "print(0)", new_string: "print(9)" }),
      call("bash", { command: "swift test" }),
      call("bash", { command: 'cp .build/release/M M.app/Contents/MacOS/ && ./M.app/Contents/MacOS/M' }),
      "All done, LAUNCH OK.",
      "Final.",
      "Final final.",
    ]);
    expect(injects.some((i) => i.includes("[stale artifact]"))).toBe(true);
    expect(injects.some((i) => i.includes("predates your last source edits"))).toBe(true);
  });

  it("edit then rebuild then repackage → fresh, silent", async () => {
    const swiftApp = "import SwiftUI\n@main\nstruct M: App { var body: some Scene { WindowGroup { Text(\"x\") } } }";
    const { injects } = await runRounds([
      call("write_file", { path: "Sources/M/App.swift", content: swiftApp }),
      call("bash", { command: "swift build -c release" }),
      call("edit_file", { path: "Sources/M/App.swift", old_string: "x", new_string: "y" }),
      call("bash", { command: "swift build -c release" }),
      call("bash", { command: "swift test" }),
      call("bash", { command: 'cp .build/release/M M.app/Contents/MacOS/ && ./M.app/Contents/MacOS/M' }),
      "All done.",
    ]);
    expect(injects.some((i) => i.includes("[stale artifact]"))).toBe(false);
    expect(injects.some((i) => i.includes("predates"))).toBe(false);
  });

  it("test-file edits don't stale the artifact", async () => {
    const swiftApp = "import SwiftUI\n@main\nstruct M: App { var body: some Scene { WindowGroup { Text(\"x\") } } }";
    const { injects } = await runRounds([
      call("write_file", { path: "Sources/M/App.swift", content: swiftApp }),
      call("bash", { command: "swift build -c release" }),
      call("bash", { command: 'mkdir -p M.app/Contents/MacOS && cp .build/release/M M.app/Contents/MacOS/' }),
      call("write_file", { path: "Tests/MTests/CoreTests.swift", content: BIG_PY }),
      call("bash", { command: "swift test" }),
      call("bash", { command: './M.app/Contents/MacOS/M' }),
      "All done.",
    ]);
    expect(injects.some((i) => i.includes("[stale artifact]"))).toBe(false);
  });

  it("app-scale build green but zero executed functions → functional bar nudge, twice max", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "a.py", content: BIG_PY }),
      call("write_file", { path: "b.py", content: BIG_PY }),
      call("write_file", { path: "c.py", content: BIG_PY }),
      call("bash", { command: "make build" }),
      "All done.",
      "Final.",
      "Final final.",
    ]);
    const bar = injects.filter((i) => i.includes("entry ticket"));
    expect(bar.length).toBeGreaterThanOrEqual(1);
    expect(bar.length).toBeLessThanOrEqual(2);
  });

  it("a page that opens from disk is to be opened as the file it is, and gone through", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "index.html", content: "<html><body><input><button>add</button></body></html>" }),
      "All done, todo app delivered.",
      "Final.",
      "Final final.",
    ]);
    const said = injects.join("\n");
    expect(said).toContain("Open the file itself with");
    expect(said).toContain("index.html");
    expect(said).toContain("needs no server");
    // Nothing of a dev server it does not have, nor of test runners.
    expect(said).not.toContain("the dev server,");
    expect(said).not.toContain("entry ticket");
  });

  it("a page is said to open as it is when it is written, once", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "a.html", content: "<html><body>a</body></html>" }),
      call("write_file", { path: "b.html", content: "<html><body>b</body></html>" }),
      call("browser_navigate", { url: "a.html" }),
      "All done.",
    ]);
    const told = injects.filter((i) => i.includes("look at it with"));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("a.html");
    const served = await runRounds([
      call("write_file", { path: "a.html", content: '<html><script type="module" src="/m.js"></script></html>' }),
      "All done.",
    ]);
    expect(served.injects.join("\n")).not.toContain("look at it with");
  });

  it("a page that needs a server → both web and functional notes fire", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "index.html", content: '<html><body><script type="module" src="/src/main.tsx"></script></body></html>' }),
      "All done, todo app delivered.",
      "Final.",
      "Final final.",
    ]);
    expect(injects.some((i) => i.includes("entry ticket"))).toBe(true);
    expect(injects.some((i) => i.includes("browser_navigate to the dev server"))).toBe(true);
  });

  it("html app followed by a browser walkthrough → silent", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "index.html", content: "<html><body>app</body></html>" }),
      call("browser_navigate", { url: "http://127.0.0.1:8000/index.html" }),
      call("browser_click", { text: "add" }),
      "All done, walked through.",
    ]);
    expect(injects.some((i) => i.includes("entry ticket"))).toBe(false);
  });

  it("a green test run is a functional receipt → silent", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "a.py", content: BIG_PY }),
      call("write_file", { path: "b.py", content: BIG_PY }),
      call("write_file", { path: "c.py", content: BIG_PY }),
      call("bash", { command: "pytest -q" }),
      "All done.",
    ]);
    expect(injects.some((i) => i.includes("entry ticket"))).toBe(false);
  });

  it("really invoking the built thing (CLI run / curl) is a functional receipt → silent", async () => {
    const invoked = await runRounds([
      call("write_file", { path: "a.js", content: BIG_PY }),
      call("write_file", { path: "b.js", content: BIG_PY }),
      call("write_file", { path: "c.js", content: BIG_PY }),
      call("bash", { command: "node a.js --input sample.txt" }),
      "All done.",
    ]);
    expect(invoked.injects.some((i) => i.includes("entry ticket"))).toBe(false);
    const curled = await runRounds([
      call("write_file", { path: "a.py", content: BIG_PY }),
      call("write_file", { path: "b.py", content: BIG_PY }),
      call("write_file", { path: "s.py", content: BIG_PY }),
      call("bash", { command: "curl -s http://127.0.0.1:8123/api/books" }),
      "All done.",
    ]);
    expect(curled.injects.some((i) => i.includes("entry ticket"))).toBe(false);
  });

  // ── A walkthrough is verification (owner report: the gate fired on turns
  // that had walked every path in the browser) ──

  it("page code walked through in the browser after the edit → no run-check note", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "src/App.tsx", content: BIG_PY }),
      call("write_file", { path: "src/main.tsx", content: "render()" }),
      call("browser_navigate", { url: "http://localhost:5173/" }),
      call("browser_click", { text: "add" }),
      "All done, walked through every path.",
    ]);
    expect(injects.some((i) => i.includes(RUN_MARK))).toBe(false);
    expect(injects.some((i) => i.includes(WEB_MARK))).toBe(false);
  });

  // Bench, multi-file-walk: plain .js served by `python3 -m http.server`,
  // whose banner (http://[::]:port/, often block-buffered away) never told
  // the loop a server was up — so the .js files weren't page code and the
  // walk cleared nothing. A page that loads from a local http URL is proof
  // enough that one is.
  it("plain .js behind a server that printed no banner: the walk still counts", async () => {
    const { injects } = await runRounds([
      call("bash_bg", { command: "python3 -m http.server 8000" }),
      call("write_file", { path: "utils.js", content: BIG_PY }),
      call("write_file", { path: "app.js", content: "wire()" }),
      call("browser_navigate", { url: "http://localhost:8000/" }),
      call("browser_click", { text: "Total" }),
      "All done, #total shows 12.",
    ]);
    expect(injects.some((i) => i.includes(RUN_MARK))).toBe(false);
  });

  it("a three-file .js app behind a bannerless server, walked → no 'nothing was executed' either", async () => {
    const { injects } = await runRounds([
      call("bash_bg", { command: "python3 -m http.server 8000" }),
      call("write_file", { path: "a.js", content: BIG_PY }),
      call("write_file", { path: "b.js", content: BIG_PY }),
      call("write_file", { path: "c.js", content: BIG_PY }),
      call("browser_navigate", { url: "http://127.0.0.1:8000/" }),
      call("browser_click", { text: "go" }),
      "All done.",
    ]);
    expect(injects.some((i) => i.includes("entry ticket"))).toBe(false);
    expect(injects.some((i) => i.includes(RUN_MARK))).toBe(false);
  });

  // A follow-up turn: the browser is still on the local page from the last
  // one, so the model reloads it rather than navigating — the verb the
  // webFlow hint teaches after an edit.
  it("a follow-up turn that reloads the local page and walks it → no run-check note", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "src/App.tsx", content: BIG_PY }),
      call("write_file", { path: "src/main.tsx", content: "render()" }),
      call("browser_refresh", {}),
      call("browser_click", { text: "add" }),
      "All done, reloaded and checked.",
    ]);
    expect(injects.some((i) => i.includes(RUN_MARK))).toBe(false);
    expect(injects.some((i) => i.includes(WEB_MARK))).toBe(false);
  });

  it("reloading a page out on the web is still no walkthrough", async () => {
    const { injects } = await runRounds(
      [
        call("write_file", { path: "src/App.tsx", content: BIG_PY }),
        call("write_file", { path: "src/main.tsx", content: "render()" }),
        call("browser_refresh", {}),
        "All done.",
        "Final.",
        "Final final.",
      ],
      { refreshUrl: "https://developer.mozilla.org/en-US/" },
    );
    expect(injects.some((i) => i.includes(RUN_MARK))).toBe(true);
  });

  it("a fix after the walkthrough asks for another look, but no longer claims nothing was walked", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "index.html", content: "<html><body><button>add</button></body></html>" }),
      call("browser_navigate", { url: "http://127.0.0.1:8000/index.html" }),
      call("browser_click", { text: "add" }),
      call("edit_file", { path: "index.html", old_string: "add", new_string: "Add" }),
      "All done.",
      "Final.",
      "Final final.",
    ]);
    expect(injects.some((i) => i.includes(WEB_MARK))).toBe(true);
    expect(injects.some((i) => i.includes("entry ticket"))).toBe(false);
  });

  it("a walkthrough does not vouch for code outside the page — the script still needs a run", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "src/App.tsx", content: BIG_PY }),
      call("write_file", { path: "tools/gen.py", content: BIG_PY }),
      call("browser_navigate", { url: "http://localhost:5173/" }),
      "All done.",
      "Final.",
      "Final final.",
    ]);
    const note = injects.find((i) => i.includes(RUN_MARK)) ?? "";
    expect(note).toContain("tools/gen.py");
    expect(note).not.toContain("App.tsx");
  });

  it("a walk does not paper over a red build — the failed run still has to go green", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "src/App.tsx", content: BIG_PY }),
      call("write_file", { path: "src/main.tsx", content: "render()" }),
      call("bash", { command: "npm run build # fail" }),
      call("browser_navigate", { url: "http://localhost:5173/" }),
      call("browser_click", { text: "add" }),
      "All done, the page works.",
      "Final.",
      "Final final.",
    ]);
    expect(injects.some((i) => i.includes("most recent verification FAILED"))).toBe(true);
  });

  it("a navigation that failed is not a walkthrough", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "src/App.tsx", content: BIG_PY }),
      call("write_file", { path: "src/main.tsx", content: "render()" }),
      call("browser_navigate", { url: "http://localhost:5999/down" }),
      "All done.",
      "Final.",
      "Final final.",
    ]);
    expect(injects.some((i) => i.includes(RUN_MARK))).toBe(true);
  });

  it("reading docs on the web is not a walkthrough of the page", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "src/App.tsx", content: BIG_PY }),
      call("write_file", { path: "src/main.tsx", content: "render()" }),
      call("browser_navigate", { url: "https://developer.mozilla.org/en-US/docs/Web/API/fetch" }),
      "All done.",
      "Final.",
      "Final final.",
    ]);
    expect(injects.some((i) => i.includes(RUN_MARK))).toBe(true);
  });

  it("exit 0 with compiler-failure output (pipe-swallowed code) is not a receipt", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "a.swift", content: BIG_PY }),
      call("write_file", { path: "b.swift", content: BIG_PY }),
      call("bash", { command: "swift build 2>&1 | tail -5 # pipeswallow" }),
      "All done.",
      "Final.",
      "Final final.",
    ]);
    expect(injects.some((i) => i.includes("FAILED") && i.includes("until it passes"))).toBe(true);
  });

  it("failed bash repeated 4x → soft-locked (not paused), turn survives to fix and finish", async () => {
    const fb = call("bash", { command: "swift build # fail" });
    const { injects, final } = await runRounds([
      call("write_file", { path: "a.swift", content: BIG_PY }),
      fb,
      fb,
      fb,
      fb,
      call("edit_file", { path: "a.swift", old_string: "print(0)", new_string: "print(9)" }),
      call("bash", { command: "swift build" }),
      call("bash", { command: "swift test" }),
      "Fixed and done.",
    ]);
    expect(injects.filter((i) => i.includes("Command LOCKED"))).toHaveLength(2);
    expect(final).toContain("Fixed and done");
  });

  it("re-sending a failed build verbatim → code-fix advice, not args advice", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "a.swift", content: BIG_PY }),
      call("bash", { command: "swift build # fail" }),
      call("bash", { command: "swift build # fail" }),
      call("edit_file", { path: "a.swift", old_string: "x", new_string: "y" }),
      "Done.",
      "Final.",
      "Final final.",
    ]);
    const advice = injects.find((i) => i.includes("cannot go green"));
    expect(advice).toBeTruthy();
    expect(advice).toContain("edit_file");
  });

  it("plan-prose 'final' is intercepted once; a real summary passes through", async () => {
    const { injects, final } = await runRounds([
      call("write_file", { path: "a.py", content: "print(1)" }),
      "Let me check the project structure first, I need to...",
      "Done: wrote a.py, verified by running it.",
    ]);
    expect(injects.some((i) => i.includes("planning/inner monologue"))).toBe(true);
    expect(final).toContain("Done: wrote a.py");
  });

  it("an answer that only says what it will do is intercepted too", async () => {
    for (const said of ["I'll create the file hello.txt with the specified content.", "我先读取 config.json 确认当前内容。"]) {
      const { injects } = await runRounds([said, call("write_file", { path: "hello.txt", content: "hi" }), "Done: wrote hello.txt."]);
      expect(injects.some((i) => i.includes("planning/inner monologue") || i.includes("计划/内心过程")), said).toBe(true);
    }
  });

  it("permission error → sandbox-vs-TCC attribution note, twice max", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "a.py", content: "print(1)" }),
      call("bash", { command: "rm -rf ~/.npm # eperm" }),
      call("bash", { command: "screencapture x.png # eperm" }),
      call("bash", { command: "codesign y # eperm" }),
      "Done.",
      "Final.",
    ]);
    expect(injects.filter((i) => i.includes("[permissions]"))).toHaveLength(2);
  });

  it("second parallel app stack → one stack warning naming both", async () => {
    const swiftApp = "import SwiftUI\n@main\nstruct A: App { var body: some Scene { WindowGroup { Text(\"x\") } } }";
    const { injects } = await runRounds([
      call("write_file", { path: "App.swift", content: swiftApp }),
      call("write_file", { path: "calculator.py", content: "import webview\nwebview.create_window('c','x')" }),
      call("write_file", { path: "calc2.py", content: "import webview\n# more pywebview" }),
      "Done.",
      "Final.",
    ]);
    const warn = injects.filter((i) => i.includes("[stack warning]"));
    expect(warn).toHaveLength(1);
    expect(warn[0]).toContain("pywebview");
    expect(warn[0]).toContain("swift");
  });

  it("mac-app entry write → immediate use_skill hint", async () => {
    const swiftApp = "import SwiftUI\n@main\nstruct A: App { var body: some Scene { WindowGroup { Text(\"x\") } } }";
    const { injects } = await runRounds([
      call("write_file", { path: "App.swift", content: swiftApp }),
      "Done.",
    ]);
    expect(injects.filter((i) => i.includes("[skill hint]"))).toHaveLength(1);
  });

  it("byte-identical write_file repeats → soft-locked with a move-on order, turn survives", async () => {
    const w = call("write_file", { path: "same.py", content: "print(1)" });
    const { injects, final } = await runRounds([
      w,
      w,
      w,
      w,
      call("bash", { command: "python3 same.py" }),
      "Recovered and done.",
    ]);
    expect(injects.filter((i) => i.includes("already on disk"))).toHaveLength(2);
    expect(final).toContain("Recovered");
  });

  it("update_plan pattern-lock → soft-locked rejections, turn survives to a real final", async () => {
    const plan = { todos: [{ content: "step one", status: "pending" }] };
    const { injects, final } = await runRounds([
      call("update_plan", plan),
      call("update_plan", plan),
      call("update_plan", plan),
      call("update_plan", plan),
      call("write_file", { path: "a.py", content: "print(1)" }),
      "Recovered and done.",
      "Truly done.", // the unfinished-todo wrap-up note consumes one answer
    ]);
    expect(injects.filter((i) => i.includes("LOCKED"))).toHaveLength(2);
    expect(final).toContain("Truly done");
  });

  it("a rewrite of an existing file is written as given — no bounce to edit_file, no tip", async () => {
    // The bounce sent partial rewrites back to edit_file; measured, it mostly
    // derailed the model into failed edits of a file it had already written.
    const tweaked = BIG_PY.replace("print(0)", "print(999)");
    const partial = BIG_PY.split("\n").map((l, i) => (i % 6 === 0 ? l + " # x" : l)).join("\n");
    const { injects } = await runRounds([
      call("write_file", { path: "tool.py", content: BIG_PY }),
      call("write_file", { path: "tool.py", content: tweaked }),
      call("write_file", { path: "tool.py", content: partial }),
      call("bash", { command: "python3 tool.py" }),
      "Done.",
    ]);
    expect(injects.some((i) => i.includes("not written"))).toBe(false);
    expect(injects.some((i) => i.includes("prefer edit_file next time"))).toBe(false);
  });

  it("five consecutive pure-observation steps → act-now breaker", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "a.py", content: "print(1)" }),
      call("list_dir", { path: "x" }),
      call("list_dir", { path: "y" }),
      call("list_dir", { path: "x" }),
      call("list_dir", { path: "y" }),
      call("list_dir", { path: "x" }),
      "Done.",
    ]);
    expect(injects.filter((i) => i.includes("[act now]"))).toHaveLength(1);
  });

  it("4th unverified source file → one incremental-cadence hint", async () => {
    const rounds = [1, 2, 3, 4, 5].map((i) => call("write_file", { path: `f${i}.py`, content: "print(1)" }));
    const { injects } = await runRounds([...rounds, call("bash", { command: "python3 f1.py" }), "Done."]);
    expect(injects.filter((i) => i.includes("[incremental]"))).toHaveLength(1);
  });

  it("red result after a green point → regression hint naming the edits since green", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "core.py", content: BIG_PY }),
      call("bash", { command: "python3 core.py" }),
      call("write_file", { path: "extra.py", content: BIG_PY }),
      call("bash", { command: "python3 fail.py # fail" }),
      "Done.",
      "Final.",
      "Final final.",
    ]);
    const reg = injects.find((i) => i.includes("[regression]"));
    expect(reg).toBeTruthy();
    expect(reg).toContain("extra.py");
    expect(reg).not.toContain("core.py,");
  });

  it("mac-app entry written but no packaged .app → delivery demands the bundle, twice max", async () => {
    const swiftApp = "import SwiftUI\n@main\nstruct CalApp: App { var body: some Scene { WindowGroup { Text(\"hi\") } } }\n" + BIG_PY;
    const { injects, final } = await runRounds([
      call("write_file", { path: "Sources/App/CalApp.swift", content: swiftApp }),
      call("write_file", { path: "Sources/App/Views.swift", content: BIG_PY }),
      call("bash", { command: "swift build" }),
      "All done, app is ready.",
      "Final: delivering without packaging.",
      "Final final.",
    ]);
    const demands = injects.filter((i) => i.includes("Contents/MacOS") && i.includes("mac-app"));
    expect(demands.length).toBeGreaterThanOrEqual(1);
    expect(demands.length).toBeLessThanOrEqual(2);
    expect(final).toContain("Final final");
  });

  it("rm that swallowed own-written files → immediate accounting warning", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "kept.py", content: BIG_PY }),
      call("write_file", { path: "gone.py", content: BIG_PY }),
      call("bash", { command: "rm -rf gone.py" }),
      "Done.",
      "Final.",
      "Final final.",
    ]);
    const warn = injects.find((i) => i.includes("[warning]"));
    expect(warn).toBeTruthy();
    expect(warn).toContain("gone.py");
    expect(warn).not.toContain("kept.py,");
  });

  it("lonely-folder listing auto-descends one level — the repeat bait is gone", async () => {
    const { injects } = await runRounds([
      call("list_dir", {}),
      "Done looking.",
    ]);
    const listing = injects.find((i) => i.includes("list_dir") && i.includes("CalendarApp/"));
    expect(listing).toBeTruthy();
    expect(listing).toContain("App.swift");
    expect(listing).toContain("Views/");
  });

  it("wind-down warning fires once, two steps before the ceiling", async () => {
    const rounds = Array.from({ length: 11 }, (_, i) =>
      call("write_file", { path: `f${i}.py`, content: "print(1)" }),
    );
    const { injects } = await runRounds([...rounds, "Done."]);
    expect(injects.filter((i) => i.includes("step warning"))).toHaveLength(1);
  });

  it("validate_change reporting ✗ → red-build nudge; ✓ → silence", async () => {
    const failed = await runRounds([
      call("write_file", { path: "red.py", content: BIG_PY }),
      call("validate_change", { files: ["red.py"] }),
      "All done.",
      "Final.",
      "Final final.",
    ]);
    expect(failed.injects.some((i) => i.includes("FAILED"))).toBe(true);
    const passed = await runRounds([
      call("write_file", { path: "green.py", content: BIG_PY }),
      call("validate_change", { files: ["green.py"] }),
      "All done.",
    ]);
    expect(passed.injects.some((i) => i.includes(RUN_MARK) || i.includes("FAILED"))).toBe(false);
  });
});

// ── A page opened from disk (owner report, Qwen3.5 4B: a single-page Y2K
// site, walked twice from file://, held back twice, the answer the user
// asked for replaced by "all checks passed ✅") ──
describe("wrap-up gate: pages opened as files, and the answer it holds back", () => {
  afterEach(() => clearMocks());
  const BIG_JS = Array.from({ length: 40 }, (_, i) => `console.log(${i});`).join("\n");
  const PAGE = '<html><head><link rel="stylesheet" href="styles/y2k.css"></head><body><button>Emoji</button><script src="js/y2k.js"></script></body></html>';
  const HELD =
    "Done! Built the Y2K page: index.html holds the layout, styles/y2k.css the neon gradient theme, js/y2k.js the emoji rain, cursor stars and scroll progress bar. Open index.html to see it.";
  const AGENT_NOTES = (injects: string[]) => injects.filter((i) => /Don't deliver yet/.test(i));

  it("walked from file:// after writing it → its scripts ran: no note of any kind", async () => {
    const { injects, final } = await runRounds([
      call("write_file", { path: "site/index.html", content: PAGE }),
      call("write_file", { path: "site/styles/y2k.css", content: "body{}" }),
      call("write_file", { path: "site/js/y2k.js", content: BIG_JS }),
      call("browser_navigate", { url: "file:///tmp/ws/site/index.html" }),
      call("browser_click", { text: "Emoji" }),
      HELD,
    ]);
    expect(AGENT_NOTES(injects)).toHaveLength(0);
    expect(final).toBe(HELD);
  });

  it("the repro's spelling — page relative, script absolute — is the same page", async () => {
    const { injects } = await runRounds(
      [
        call("write_file", { path: "index.html", content: PAGE }),
        call("write_file", { path: "/Users/x/Desktop/1/js/y2k.js", content: BIG_JS }),
        call("browser_navigate", { url: "file:///Users/x/Desktop/1/index.html" }),
        call("browser_click", { text: "Emoji" }),
        HELD,
      ],
      { workspace: "/Users/x/Desktop/1" },
    );
    expect(AGENT_NOTES(injects)).toHaveLength(0);
  });

  it("Windows paths and a file:///C:/ URL are the same page too", async () => {
    const { injects } = await runRounds(
      [
        call("write_file", { path: "C:\\Users\\x\\site\\index.html", content: PAGE }),
        call("write_file", { path: "js\\y2k.js", content: BIG_JS }),
        call("browser_navigate", { url: "file:///C:/Users/x/site/index.html" }),
        call("browser_click", { text: "Emoji" }),
        HELD,
      ],
      { workspace: "C:\\Users\\x\\site" },
    );
    expect(AGENT_NOTES(injects)).toHaveLength(0);
  });

  it("not walked → the browser note (not a run-check on the page script); walked, then a check report → it stands, under the held answer", async () => {
    const { injects, final } = await runRounds([
      call("write_file", { path: "index.html", content: PAGE }),
      call("write_file", { path: "js/y2k.js", content: BIG_JS }),
      HELD,
      call("browser_navigate", { url: "file:///tmp/ws/index.html" }),
      call("browser_click", { text: "Emoji" }),
      "All checks passed ✅",
      "UNREACHED",
    ]);
    const notes = AGENT_NOTES(injects);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain(WEB_MARK);
    expect(notes[0]).not.toContain("y2k.js) changed after the last run");
    expect(notes[0]).not.toContain(RUN_MARK);
    expect(final).toBe(`${HELD}\n\nAll checks passed ✅`);
  });

  it("a script outside the page is still asked for a run", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "site/index.html", content: PAGE }),
      call("write_file", { path: "site/js/y2k.js", content: BIG_JS }),
      call("write_file", { path: "tools/build.js", content: BIG_JS }),
      call("browser_navigate", { url: "file:///tmp/ws/site/index.html" }),
      call("browser_click", { text: "Emoji" }),
      "All done.",
      "Final.",
      "Final final.",
    ]);
    const note = injects.find((i) => i.includes(RUN_MARK)) ?? "";
    expect(note).toContain("tools/build.js");
    expect(note).not.toContain("y2k.js");
  });

  it("verification attempted after the nudge → no 'Second reminder', the answer stands under the held one", async () => {
    const { injects, final } = await runRounds([
      call("write_file", { path: "tools/gen.py", content: BIG_PY }),
      call("write_file", { path: "tools/gen2.py", content: BIG_PY }),
      HELD,
      call("browser_navigate", { url: "http://localhost:5173/" }),
      "Checked.",
      "UNREACHED",
    ]);
    expect(injects.filter((i) => i.includes(RUN_MARK))).toHaveLength(1);
    expect(injects.some((i) => i.includes("Second reminder"))).toBe(false);
    expect(final).toBe(`${HELD}\n\nChecked.`);
  });

  it("a run that FAILED after the nudge still earns the red-build push-back", async () => {
    const { injects } = await runRounds([
      call("write_file", { path: "tool.py", content: BIG_PY }),
      HELD,
      call("bash", { command: "python3 tool.py # fail" }),
      "Shipping anyway.",
      "Final.",
    ]);
    expect(injects.filter((i) => i.includes(RUN_MARK))).toHaveLength(1);
    expect(injects.some((i) => i.includes("most recent verification FAILED"))).toBe(true);
  });

  it("the answer given again in full after the check → shown once, as rewritten", async () => {
    const again = `${HELD.replace("Done!", "Done and verified!")} Walked it in the browser: no console errors.`;
    const { final } = await runRounds([
      call("write_file", { path: "tool.py", content: BIG_PY }),
      HELD,
      call("bash", { command: "python3 tool.py" }),
      again,
    ]);
    expect(final).toBe(again);
  });

  it("a turn that stalls after the gate held its answer still shows that answer above the pause", async () => {
    const ls = call("bash", { command: "ls" });
    const { final } = await runRounds([
      call("write_file", { path: "tool.py", content: BIG_PY }),
      HELD,
      ls, ls, ls, ls, ls, ls, ls, ls, ls, ls,
    ]);
    expect(final.startsWith(HELD)).toBe(true);
    expect(final).toMatch(/paused|Paused/);
  });
});

