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
const { runAgentTurn, bsdSedInPlaceHint, emptyArgvHint, inlineArgvHint, nodeOwnOptionHint } = await import("./agentLoop");
const { optionValue, sameOutputNote, sameTextNote, unusedNames, askedWithABlank, namesSourceLine, failureIsInCode, failureSite, onlyHandlesFiles, optionTakenForFile, outOfScopeNote, plainCommand, printedAt, sameFailure, sameFailureNote, TriedTexts, urlTakenForFile } = await import("./failedCommand");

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

  it("says whose option it was that node refused", () => {
    expect(nodeOwnOptionHint(`node -e "console.log(1)" --top 2`, "node: bad option: --top\n", 9)).toContain('node -e "…" -- --top');
    expect(nodeOwnOptionHint(`node --input-type=module -e 'x' --top 2`, "/opt/homebrew/bin/node: bad option: --top", 9)).toContain("--top");
    expect(nodeOwnOptionHint("node --tpo x.js", "node: bad option: --tpo", 9)).toBeNull();
    expect(nodeOwnOptionHint(`node -e "1"`, "", 0)).toBeNull();
  });

  it("says that a one-liner was given no arguments", () => {
    for (const c of [`node -e "console.log(process.argv)"`, `bash -c "node -e \\"console.log(process.argv.slice(2))\\""`, `python3 -c 'import sys; print(sys.argv)'`])
      expect(emptyArgvHint(c, 0), c).toContain("没有给代码传参数");
    for (const c of [`node -e "console.log(process.argv)" -- --top 2`, `node -e "console.log(1)"`, "node count.js", `python3 -c "print(1)"`]) expect(emptyArgvHint(c, 0), c).toBeNull();
  });

  it("says where a name that is not defined was declared", () => {
    const text = [
      "import fs from 'fs';",
      "const re = /[{\"'`]/g; // a { in a comment, it's fine",
      "let content;",
      "try {",
      "  const filename = process.argv[2] || 'notes.txt';",
      "  content = fs.readFileSync(filename, 'utf8');",
      "} catch (err) {",
      "  console.error(`无法读取 ${filename || `{${1}`}:`, err.message);",
      "}",
      "function f(a) { const inner = a; return { inner }; }",
      "console.log(inner, content, missing);",
      "if (content) { const { size, kind: b } = fs.statSync('x'); }",
      "console.log(size);",
    ].join("\n");
    const n = outOfScopeNote("ReferenceError: filename is not defined\n    at count.js:8:25", 8, text, true);
    expect(n).toContain("第 5 行用 const 声明");
    expect(n).toContain("第 4 行到第 7 行");
    expect(n).toContain("在第 4 行前面加一行 `let filename;`");
    expect(outOfScopeNote("ReferenceError: inner is not defined", 11, text, false)).toContain("have the function return it");
    expect(outOfScopeNote("ReferenceError: size is not defined", 13, text, false)).toContain("move the declaration out");
    // Not declared at all, in scope where the error is, or braces that are off.
    expect(outOfScopeNote("ReferenceError: missing is not defined", 11, text, true)).toBeNull();
    expect(outOfScopeNote("ReferenceError: content is not defined", 11, text, true)).toBeNull();
    expect(outOfScopeNote("ReferenceError: filename is not defined", 8, `${text}\n}`, true)).toBeNull();
    expect(outOfScopeNote("TypeError: filename.x is not a function", 8, text, true)).toBeNull();
  });

  it("shows the script's own lines, and a way that reads both `--top 3` and `--top=3`", () => {
    const text = "// args: a file\nconst args = process.argv.slice(2);\nconst filename = args[0] || 'notes.txt';\nconsole.log(args);\n";
    const told = optionTakenForFile("node count.js --top=3", "Error: ENOENT: no such file or directory, open '/w/--top=3'", false, text)!;
    expect(told).toContain("count.js:2  const args");
    expect(told).toContain("count.js:3  const filename");
    expect(told).not.toMatch(/count\.js:[14]/);
    const how = told.slice(told.indexOf("const args = process.argv.slice(2);\n    const at")).split("\n").slice(1, 4).join("\n");
    const run = (argv: string[]) => new Function("args", `${how}\nreturn [value, file];`)(argv);
    expect(run(["--top=3"])).toEqual(["3", "…"]);
    expect(run(["--top", "3", "a.txt"])).toEqual(["3", "a.txt"]);
    expect(run(["a.txt"])).toEqual([undefined, "a.txt"]);
    // The number, as the last of a path.
    expect(optionTakenForFile("node count.js --top 2", "错误：无法读取 /private/w/2\n\n[exit 1]", true)).toContain("--top");
    expect(optionTakenForFile("node count.js 2", "错误：无法读取 /private/w/2", true)).toBeNull();
  });

  it("knows a value that changes nothing, and what is not used", () => {
    const a = optionValue("node count.js --top 3")!;
    const b = optionValue("node count.js --top=2")!;
    expect(a).toMatchObject({ value: "3", script: "count.js" });
    expect(b.key).toBe(a.key);
    expect(optionValue("node count.js notes.txt --top 3")!.key).not.toBe(a.key);
    for (const c of ["node count.js", "node count.js --all", "node count.js --top 3 | head -6", "ls -n 3", "npm test -- --top 3"]) expect(optionValue(c), c).toBeNull();
    const text = "const top = 3;\nconst sorted = list(top);\nconst shown = sorted.slice(0, top);\nfor (const x of sorted) console.log(x);\n";
    expect(unusedNames(text)).toEqual([{ name: "shown", line: 3 }]);
    expect(unusedNames("import sys\nn = int(sys.argv[1])\nrows = load()\nhead = rows[:n]\nprint(rows)\n")).toEqual([{ name: "head", line: 4 }]);
    expect(sameOutputNote("node c.js --top 3", "node c.js --top 2", "c.js", text, false)).toContain("c.js:3 `shown`");
    expect(sameOutputNote("node c.js --top 3", "node c.js --top 2", "c.js", "", true)).toContain("一字不差");
  });

  it("knows inline code that drops its first argument", () => {
    expect(inlineArgvHint(`node -e "const a = process.argv.slice(2); console.log(a)" -- --top 3`, 0)).toContain("process.argv[1]");
    for (const c of [`node -e "console.log(process.argv.slice(1))" -- --top 3`, `node -e "console.log(process.argv.slice(2))"`, "node count.js --top 3"]) expect(inlineArgvHint(c, 0), c).toBeNull();
  });

  it("knows a file written again as it was", () => {
    const tried = new TriedTexts();
    tried.edited("/w/a.js", "one");
    expect(tried.failedNow()).toBeNull();
    tried.ran("node a.js", false);
    expect(tried.failedNow()).toBe("node a.js");
    expect(sameTextNote("a.js", tried.failedNow(), false)).toContain("`node a.js` failed on this very code");
    expect(sameTextNote("a.js", null, true)).toContain("一字不差");
  });

  it("wants an option tried the way the user wrote it", () => {
    const ask = "再加一个 --top N 参数,只显示前 N 个单词";
    expect(askedWithABlank(ask, "node count.js --top=3")).toEqual({ option: "--top", as: "--top 3" });
    expect(askedWithABlank("add --top 5 please", 'node count.js a.txt --top="3"')).toEqual({ option: "--top", as: "--top 3" });
    for (const [a, c] of [
      [ask, "node count.js --top 3"],
      ["加一个 --top=N 参数", "node count.js --top=3"],
      ["加一个 --top 参数", "node count.js --top=3"].map((x) => x.replace("--top 参数", "--top,只显示前几个")),
      ["加 --topmost N", "node count.js --top=3"],
      ["改一下标题", "npm test --reporter=dot"],
    ]) expect(askedWithABlank(a, c), a).toBeNull();
  });

  it("knows a text it has seen fail", () => {
    const t = new TriedTexts();
    expect(t.edited("/w/a.js", "one")).toBeNull();
    t.ran("node a.js --top 2", false);
    expect(t.edited("/w/a.js", "two")).toBeNull();
    t.ran("node a.js --top 2", true);
    t.ran("node a.js b.txt", false);
    expect(t.edited("/w/a.js", "one")).toBe("node a.js --top 2");
    expect(t.edited("/w/a.js", "two")).toBe("node a.js b.txt");
    // Another file is changed too: not the same any more.
    expect(t.edited("/w/b.js", "x")).toBeNull();
    expect(t.edited("/w/a.js", "one")).toBeNull();
    // One it was made to work on is not one that fails.
    t.ran("npm test", false);
    t.ran("npm test", true);
    t.edited("/w/a.js", "three");
    expect(t.edited("/w/a.js", "one")).toBeNull();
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
      'bash -c "node count.js --top 2"',
      "/bin/sh -c 'cd /var/folders/x/ws && node count.js --top 2'",
    ]) expect(plainCommand(c, ws), c).toBe("node count.js --top 2");
    expect(plainCommand("cd sub && npm test", ws)).toBe("cd sub && npm test");
    expect(plainCommand(`bash -c "a" && echo "b"`, ws)).toBe(`bash -c "a" && echo "b"`);
    expect(plainCommand("node ../count.js", ws)).toBe("node ../count.js");
  });
  it("that only handles files says nothing of the code", () => {
    for (const c of ["sed -i 's/a/b/' x.js", "cd app && mv a b", "git diff count.js", "npm install left-pad", "pip3 install x"]) expect(onlyHandlesFiles(c), c).toBe(true);
    for (const c of ["npm test", "node count.js", "npm run build", "cd app && python3 -m pytest", "npx tsc --noEmit"]) expect(onlyHandlesFiles(c), c).toBe(false);
  });
});

describe("an option taken for a file's name", () => {
  const node = "[stderr]\nnode:fs:539\nError: ENOENT: no such file or directory, open '--top'\n    at file:///w/count.js:9:17 {\n  path: '--top'\n}\n\n[exit 1]";
  it("is told as that, with what each argument is", () => {
    const n = optionTakenForFile("node count.js --top 2", node, true)!;
    expect(n).toContain("process.argv[2] 是 --top,process.argv[3] 是 2");
    expect(n).toContain("没有写文件名");
    expect(n).toContain('args.splice(at, 2)[1];\n    const file = args[0]');
    expect(optionTakenForFile("node count.js --top 2 notes.txt", node, true)).toContain("这条命令里是 notes.txt");
    expect(optionTakenForFile("python3 greet.py --shout", "FileNotFoundError: [Errno 2] No such file or directory: '--shout'\n[exit 1]", false)).toContain('given = "--shout" in args');
    expect(optionTakenForFile("python3 top.py -n 3", "FileNotFoundError: [Errno 2] No such file or directory: '3'", false)).toContain('del args[at:at + 2]');
    expect(optionTakenForFile("ruby top.rb -n 3", "No such file or directory @ rb_sysopen - -n", false)).not.toContain("One way");
    expect(optionTakenForFile("node count.js --top 5", "无法读取 5\n\n[exit 1]", true)).toContain("报错里的 5 不是文件");
    expect(optionTakenForFile("node count.js --top 2 | head", "Error: ENOENT, open '/w/--top'", true)).not.toContain("head");
  });
  it("is not said of a file that is missing, or of another failure", () => {
    for (const [c, o] of [
      ["node count.js missing.txt --top 2", "Error: ENOENT: no such file or directory, open 'missing.txt'"],
      ["node build.js --config prod.json", "Error: ENOENT: no such file or directory, open 'prod.json'"],
      ["node count.js --top 2", "TypeError: x is not a function\n    at count.js:2:2"],
      ["node count.js --top 2", "2 files not found: a.txt"],
      ["node --test count.test.js", "Error: ENOENT, open 'a.txt'"],
      ["grep --top x", "grep: --top: No such file or directory"],
      ["npm test -- --top 2", "Error: Cannot find module 'x'"],
    ]) expect(optionTakenForFile(c, o, true), c).toBeNull();
  });
  it("nor is an address a path", () => {
    expect(urlTakenForFile("错误：无法读取 file:///private/var/w/notes.txt\n\n[exit 1]", true)).toContain("fileURLToPath");
    expect(urlTakenForFile("Error: ENOENT: no such file or directory, open 'file:///w/notes.txt'", false)).toContain("URL object itself");
    for (const o of [
      "Error: ENOENT: no such file or directory, open 'a.txt'\n    at file:///w/count.js:9:17",
      "Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'file:///w/x.js'",
      "file:///w/count.js:3\nReferenceError: require is not defined",
    ]) expect(urlTakenForFile(o, true), o).toBeNull();
  });
  it("and an error that comes back is said to be back", () => {
    expect(sameFailureNote(null, "", true, 3, true)).toContain("又回到了这个报错,这是第 4 次");
    expect(sameFailureNote(null, "", true, 3)).toContain("已经改了 3 次");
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
    expect(r.results[2]).toContain("2 次修改之后");
    // What the 5 is that it cannot read is said each time.
    for (const x of r.results) expect(x).toContain("报错里的 5 不是文件");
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
    expect(r[0]).toContain("process.argv[2] 是 --top");
    expect(r[2]).toContain("一模一样");
    expect(r[2]).toContain("count.js:17");
    expect(r[2]).toContain("const content = readFileSync(filePath);");
  });

  it("is not where it fails another way", async () => {
    expect((await edited("TypeError: x is undefined\n    at file:///private/tmp/ws/count.js:20:3"))[2]).not.toContain("一模一样");
  });
});

