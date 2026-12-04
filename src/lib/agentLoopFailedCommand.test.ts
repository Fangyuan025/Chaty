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
const { runAgentTurn, namesSourceLine, failureIsInCode, bsdSedInPlaceHint } = await import("./agentLoop");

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
    ]) {
      expect(namesSourceLine(named), named).toBe(true);
    }
    for (const none of [
      'sed: 1: "config.json\n": command c expects \\ followed by text',
      "cat: config.json: No such file or directory",
      "zsh: command not found: pyhton",
      "npm ERR! Missing script: \"build\"",
      "[exit 1]",
    ]) {
      expect(namesSourceLine(none), none).toBe(false);
    }
  });
});
