/** A command re-sent after it failed is told where the fault is. A failed
 *  build names the file and line, and the fix is there; a failed command that
 *  names none — macOS's sed refusing GNU's `sed -i 's/…/'` — is wrong itself.
 *  Telling flint 1.1 "the error lives in the code, open the file:line" sent it
 *  back to the same sed until the turn paused. */
import { afterEach, describe, expect, it } from "vitest";

const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0,
};
g.navigator ??= { userAgent: "chaty-test" };

const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");
const { runAgentTurn, bsdSedInPlaceHint } = await import("./agentLoop");
const { namesSourceLine, failureIsInCode, failureSite, onlyHandlesFiles, plainCommand, printedAt, sameFailure } = await import("./failedCommand");

type Chan = { onmessage?: (ev: { type: string; [k: string]: unknown }) => void };

const call = (name: string, args: Record<string, unknown>) =>
  `<tool_call>${JSON.stringify({ name, arguments: { note: "继续处理。", ...args } })}</tool_call>`;

async function run(command: string, stderr: string) {
  const results: string[] = [];
  const outputs = [call("bash", { command }), call("bash", { command }), call("bash", { command }), "改不动了。"];
  mockIPC(async (cmd, args) => {
    if (cmd === "generate") {
      const a = args as { request: { messages: { role: string; content: string }[] }; onEvent: Chan };
      const last = a.request.messages[a.request.messages.length - 1];
      if (/tool_result/.test(last.content)) results.push(last.content);
      a.onEvent.onmessage?.({ type: "token", text: outputs.shift() ?? "完成。" });
      a.onEvent.onmessage?.({ type: "done", stats: { promptTokens: 100, completionTokens: 1, tokensPerSecond: 1, stopReason: "eos" } });
      return null;
    }
    if (cmd === "agent_bash") return { stdout: "", stderr, code: 1, timedOut: false, bgId: null };
    return null;
  });
  await runAgentTurn(
    "把 config.json 的 port 改成 8080", [], "/tmp/ws", "zh",
    {
      thinkMode: "off", maxSteps: 8, nCtx: 32768,
      signal: { cancelled: false },
      approve: async () => true, approveDir: async () => false, approveSudo: async () => ({ ok: false }),
    } as never,
    {
      onThinking: () => {}, onAssistantText: () => {}, onStep: () => {},
      onFinal: () => {},
      onError: (m: string) => { throw new Error(m); },
    } as never,
  );
  return results;
}

describe("a failed command sent again", () => {
  afterEach(() => clearMocks());

  it("tells a command that names no line of code to change the command", async () => {
    const results = await run(`sed -i 's/"port": 3000/"port": 8080/' config.json`, 'sed: 1: "config.json\n": command c expects \\ followed by text');
    // The first failure already says what BSD sed wants.
    expect(results[0]).toContain("sed -i ''");
    const intercepted = results.slice(1).join("\n");
    expect(intercepted).toContain("问题出在命令本身");
    expect(intercepted).toContain("edit_file");
    expect(intercepted).not.toContain("错误在代码里");
  });

  it("sends a failed build to the file and line it names", async () => {
    const results = await run("cargo build", "error[E0308]: mismatched types\n --> src/main.rs:4:5");
    const intercepted = results.slice(1).join("\n");
    expect(intercepted).toContain("错误在代码里");
    expect(intercepted).not.toContain("问题出在命令本身");
  });

  it("explains GNU's sed -i only where BSD sed refused it", () => {
    // Messages as macOS's sed writes them, which depend on the file's name.
    expect(bsdSedInPlaceHint(`sed -i 's/a/b/' config.json`, 'sed: 1: "config.json\n": command c expects \\ followed by text', 1)).toContain("sed -i ''");
    expect(bsdSedInPlaceHint(`sed -E -i "s/a/b/" sedt.json`, 'sed: 1: "sedt.json\n": unterminated substitute pattern', 1)).toContain("sed -i ''");
    // Given a suffix, it ran; on GNU sed, it ran; a sed that failed otherwise is left be.
    expect(bsdSedInPlaceHint(`sed -i '' 's/a/b/' config.json`, "", 0)).toBeNull();
    expect(bsdSedInPlaceHint(`sed -i 's/a/b/' config.json`, "", 0)).toBeNull();
    expect(bsdSedInPlaceHint(`sed -i '' 's/a/b/' missing.json`, "sed: missing.json: No such file or directory", 1)).toBeNull();
    expect(bsdSedInPlaceHint(`grep -i 'port' config.json`, "", 1)).toBeNull();
  });

  it("takes a red build as the code's, whatever it printed", () => {
    expect(failureIsInCode("swift build", "error: build failed")).toBe(true);
    expect(failureIsInCode("python3 -m pytest -q", "1 failed")).toBe(true);
    expect(failureIsInCode("npm run test", "npm ERR! code ELIFECYCLE")).toBe(true);
    expect(failureIsInCode("python3 tool.py", '  File "tool.py", line 3')).toBe(true);
    expect(failureIsInCode(`sed -i 's/a/b/' config.json`, 'sed: 1: "config.json\n": command c expects \\ followed by text')).toBe(false);
    expect(failureIsInCode("cat conf.json", "cat: conf.json: No such file or directory")).toBe(false);
  });

  it("knows a source line when an output names one", () => {
    for (const named of [
      " --> src/main.rs:4:5",
      "app.test.ts:12: expected 3",
      "    at Object.<anonymous> (src/x.test.ts:5:3)",
      "src/a.ts(3,5): error TS2322",
      '  File "/w/tool.py", line 3, in <module>',
      "./main.go:5:2: undefined: x",
      "    at file:///private/tmp/ws/count.js:17:20",
      "C:\\work\\app.js:3",
      "/Users/me/我的项目/主程序.py:8: SyntaxWarning",
    ]) {
      expect(namesSourceLine(named), named).toBe(true);
    }
    for (const none of [
      'sed: 1: "config.json\n": command c expects \\ followed by text',
      "cat: config.json: No such file or directory",
      "zsh: command not found: pyhton",
      "npm ERR! Missing script: \"build\"",
      "[exit 1]",
      "    at Object.readFileSync (node:fs:539:20)",
      "http://localhost:3000 refused",
    ]) {
      expect(namesSourceLine(none), none).toBe(false);
    }
  });
});

const ENOENT = `node:fs:539
Error: ENOENT: no such file or directory, open '--top'
    at Object.readFileSync (node:fs:539:20)
    at file:///private/tmp/ws/count.js:17:20
    at ModuleJob.run (node:internal/modules/esm/module_job:569:25)
[exit 1]`;

describe("the line a failure names", () => {
  it("is the workspace's own, by its path in it", () => {
    expect(failureSite(ENOENT, "/tmp/ws")).toEqual({ path: "count.js", line: 17 });
    expect(failureSite('  File "/usr/lib/python3/json.py", line 9\n  File "/tmp/ws/a b/tool.py", line 3, in <module>', "/tmp/ws")).toEqual({ path: "a b/tool.py", line: 3 });
    expect(failureSite("at x (/tmp/ws/node_modules/y/i.js:4:1)\n at main (/tmp/ws/src/i.js:9:1)", "/tmp/ws/")).toEqual({ path: "src/i.js", line: 9 });
    expect(failureSite("./main.go:5:2: undefined: x", "/tmp/ws")).toEqual({ path: "main.go", line: 5 });
    expect(failureSite("C:\\Work\\app.js:3", "c:\\work")).toEqual({ path: "app.js", line: 3 });
    expect(failureSite("file:///tmp/ws/%E8%AF%8D.js:2", "/tmp/ws")).toEqual({ path: "词.js", line: 2 });
    expect(failureSite("/tmp/wsother/a.js:2", "/tmp/ws")).toBeNull();
  });

  it("the same failure is the same however long it took, wherever it moved", () => {
    const f = (output: string, code = "") => ({ output, code });
    expect(sameFailure(f("1 failed in 0.12s"), f("1 failed in 0.34s"))).toBe(true);
    expect(sameFailure(f("1 failed in 0.12s"), f("2 failed in 0.12s"))).toBe(false);
    // Moved down by an edit above it; and another place that fails alike.
    const moved = ENOENT.replace("count.js:17:20", "count.js:24:20");
    expect(sameFailure(f(ENOENT, "read(p)"), f(moved, "  read(p)"))).toBe(true);
    expect(sameFailure(f(ENOENT, "read(p)"), f(moved, "read(q)"))).toBe(false);
    expect(sameFailure(f('File "a.py", line 3'), f('File "a.py", line 9'))).toBe(true);
  });
});

describe("a command by what it runs", () => {
  it("is the same with the workspace's path in it and without", () => {
    const ws = "/var/folders/x/ws";
    for (const c of [
      "node count.js --top 2",
      "node ./count.js  --top 2",
      "node /var/folders/x/ws/count.js --top 2",
      "node /private/var/folders/x/ws/count.js --top 2",
      "cd /var/folders/x/ws && node count.js --top 2",
      'cd "/var/folders/x/ws" && node count.js --top 2',
    ]) expect(plainCommand(c, ws), c).toBe("node count.js --top 2");
    expect(plainCommand("cd sub && npm test", ws)).toBe("cd sub && npm test");
    expect(plainCommand("node ../count.js", ws)).toBe("node ../count.js");
  });
  it("that only handles files says nothing of the code", () => {
    for (const c of ["sed -i 's/a/b/' x.js", "cd app && mv a b", "git diff count.js", "npm install left-pad", "pip3 install x"]) expect(onlyHandlesFiles(c), c).toBe(true);
    for (const c of ["npm test", "node count.js", "npm run build", "cd app && python3 -m pytest", "npx tsc --noEmit"]) expect(onlyHandlesFiles(c), c).toBe(false);
  });
});

describe("the line that printed a failure", () => {
  const text = "const fs = 1;\n  console.error(`错误:无法读取 ${name}`);\n  throw new Error(`could not open the file ${name} for reading`);\n";
  const files = [{ path: "a.js", text: "let a;\n" }, { path: "count.js", text }];
  it("is found by the words that are the program's own", () => {
    expect(printedAt("\n[stderr]\n错误:无法读取 5\n\n[exit 1]", files)).toMatchObject({ path: "count.js", line: 2 });
    expect(printedAt("Error: could not open the file 5 for reading", [{ path: "b.js", text: "x\nthrow new Error(`could not open the file ${n}`)" }])).toBeNull();
    expect(printedAt("could not open the file\n[exit 1]", files)).toMatchObject({ line: 3 });
  });
  it("is not guessed at", () => {
    // In two places; in none; and nothing to go by.
    expect(printedAt("错误:无法读取 5", [...files, { path: "c.js", text }])).toBeNull();
    expect(printedAt("Segmentation fault: 11", files)).toBeNull();
    expect(printedAt("[exit 1]", files)).toBeNull();
  });
});

describe("a command that goes on failing alike", () => {
  afterEach(() => clearMocks());
  async function goesOn(rounds: number, stderr: (i: number) => string) {
    const results: string[] = [];
    const asked: string[] = [];
    let final = "";
    let paused: unknown;
    let ran = 0;
    const outputs = [call("bash", { command: "node count.js --top 5" })];
    for (let i = 0; i < rounds; i++) outputs.push(call("write_file", { path: "count.js", content: `${i}` }), call("bash", { command: "node count.js --top 5" }));
    outputs.push("说明卡在哪里。");
    mockIPC(async (cmd, args) => {
      if (cmd === "generate") {
        const a = args as { request: { messages: { role: string; content: string }[] }; onEvent: Chan };
        const last = a.request.messages[a.request.messages.length - 1].content;
        if (/tool_result name="bash"/.test(last)) results.push(last);
        if (last.includes("本轮在这里暂停")) asked.push(last);
        a.onEvent.onmessage?.({ type: "token", text: asked.length ? "说明卡在哪里。" : (outputs.shift() ?? "完成。") });
        a.onEvent.onmessage?.({ type: "done", stats: { promptTokens: 100, completionTokens: 1, tokensPerSecond: 1, stopReason: "eos" } });
        return null;
      }
      if (cmd === "agent_bash") return { stdout: "", stderr: stderr(ran++), code: 1, timedOut: false, bgId: null };
      if (cmd === "agent_read_file_raw") return "const n = 1;\nconsole.error(`错误:无法读取 ${name}`);\n";
      return null;
    });
    await runAgentTurn("加一个 --top N", [], "/tmp/ws", "zh",
      { thinkMode: "off", maxSteps: 40, nCtx: 32768, signal: { cancelled: false }, approve: async () => true, approveDir: async () => false, approveSudo: async () => ({ ok: false }) } as never,
      { onThinking: () => {}, onAssistantText: () => {}, onStep: () => {}, onFinal: (t: string, _s: unknown, _k: unknown, st: unknown) => { final = t; paused = st; }, onError: (m: string) => { throw new Error(m); } } as never);
    return { results, final, paused, asked, ran };
  }

  it("is told how many edits left it so, with the line that says it, and then pauses", async () => {
    const r = await goesOn(9, () => "错误:无法读取 5");
    expect(r.results[1]).toContain("一模一样");
    expect(r.results[1]).toContain("count.js:2");
    expect(r.results[2]).toContain("已经改了 2 次");
    expect(r.results[2]).toContain("console.error(`错误:无法读取 ${name}`);");
    expect(r.ran).toBe(7);
    // What it came back with stays, and it says what it is stuck on.
    expect(r.asked[0]).toContain("无法读取 5");
    expect(r.asked[0]).not.toContain("没有执行");
    expect(r.final).toContain("说明卡在哪里。");
    expect(r.final).toContain("改了 6 次");
    expect(r.paused).toMatchObject({ kind: "cycle" });
  });

  it("goes on where the error changes", async () => {
    const r = await goesOn(9, (i) => `错误:无法读取 ${"abcdefghijkl"[i]}`);
    expect(r.ran).toBe(10);
    expect(r.results.join("\n")).not.toContain("一模一样");
    expect(r.paused).toBeUndefined();
  });
});

describe("a command that fails after an edit as it did before", () => {
  afterEach(() => clearMocks());
  async function edited(second: string) {
    const results: string[] = [];
    const outputs = [
      call("bash", { command: "node count.js --top 2" }),
      call("write_file", { path: "other.js", content: "1" }),
      call("bash", { command: "node count.js --top 2" }),
      "没修好。",
    ];
    const errs = [ENOENT, second];
    mockIPC(async (cmd, args) => {
      if (cmd === "generate") {
        const a = args as { request: { messages: { role: string; content: string }[] }; onEvent: Chan };
        const last = a.request.messages[a.request.messages.length - 1];
        if (/tool_result/.test(last.content)) results.push(last.content);
        a.onEvent.onmessage?.({ type: "token", text: outputs.shift() ?? "完成。" });
        a.onEvent.onmessage?.({ type: "done", stats: { promptTokens: 100, completionTokens: 1, tokensPerSecond: 1, stopReason: "eos" } });
        return null;
      }
      if (cmd === "agent_bash") return { stdout: "", stderr: errs.shift(), code: 1, timedOut: false, bgId: null };
      if (cmd === "agent_read_file_raw") return `${"\n".repeat(16)}const content = readFileSync(filePath);\n`;
      return null;
    });
    await runAgentTurn("加一个 --top N", [], "/tmp/ws", "zh",
      { thinkMode: "off", maxSteps: 8, nCtx: 32768, signal: { cancelled: false }, approve: async () => true, approveDir: async () => false, approveSudo: async () => ({ ok: false }) } as never,
      { onThinking: () => {}, onAssistantText: () => {}, onStep: () => {}, onFinal: () => {}, onError: (m: string) => { throw new Error(m); } } as never);
    return results;
  }

  it("is told the edit was not where the fault is, with the line it names", async () => {
    const r = await edited(ENOENT);
    expect(r[0]).not.toContain("一模一样");
    expect(r[2]).toContain("一模一样");
    expect(r[2]).toContain("count.js:17");
    expect(r[2]).toContain("const content = readFileSync(filePath);");
  });

  it("is not where it fails another way", async () => {
    expect((await edited("TypeError: x is undefined\n    at file:///private/tmp/ws/count.js:20:3"))[2]).not.toContain("一模一样");
  });
});

