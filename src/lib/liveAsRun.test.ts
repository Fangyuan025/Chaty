/** What a file call shows while it is written is what it does when it runs —
 *  also where the model writes it in none of the ways it was taught, and where
 *  the file it is for comes last. */
import { describe, expect, it } from "vitest";

const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0,
};
g.navigator ??= { userAgent: "chaty-test" };

const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");
const { parseToolCall, runAgentTurn } = await import("./agentLoop");
const { callingName, liveFileCall, liveScanOf } = await import("./liveCall");
const { activityOf } = await import("./toolGroups");

const PAGE = `"""Fruit stand, "the" stand."""\n\nRATE = 0.08\n${Array.from({ length: 24 }, (_, i) => `\ndef price_${i}(qty):\n    return {"n": qty * ${i}}["n"]`).join("\n")}\n`;
const J = JSON.stringify;
const write = J({ path: "a.py", content: PAGE });
const edit = J({ path: "a.py", old_string: "one\ntwo", new_string: "one\n2\nthree" });
const Q = '<|"|>';

const WAYS: Record<string, string> = {
  "name=": `<tool_call>{"name="write_file","arguments":${write}}</tool_call>`,
  "name= unquoted": `<tool_call>{"name=write_file","arguments":${write}}</tool_call>`,
  "name> then the object": `<tool_call>{"name="edit_file"> ${edit}</tool_call>`,
  "arguments>": `<tool_call>{"name":"edit_file","arguments>${edit}}</tool_call>`,
  "a stuttered opener": `<tool_call>{"name{"name":"write_file", "arguments":${write}}</tool_call>`,
  "a name of its own": `<tool_call>{"name":"write_file"}</tool_call>\n<tool_call>${write}</tool_call>`,
  "wrapped in args": `<tool_call>edit_file<arg_key>args</arg_key><arg_value>${edit}</arg_value><arg_key>note</arg_key><arg_value>改一处。</arg_value></tool_call>`,
  "edits with no name": `<tool_call>\n<function=edit_file>\n<parameter=path>\na.py\n</parameter>\n<parameter>\n[{"old_string":"one","new_string":"1"},{"old_string":"two","new_string":"2"}]\n</parameter>\n</function>\n</tool_call>`,
  "content, and edits too": `<tool_call>{"name":"write_file","arguments":{"path":"a.py","content":${J(PAGE)},"edits":[{"old_string":"a","new_string":"b"}]}}</tool_call>`,
  "Gemma, no quotes": `<|tool_call>call:write_file{path:${Q}a.py${Q},content:${PAGE}}<tool_call|>`,
  "Gemma, a file that opens with no quote": `<|tool_call>call:write_file{path:${Q}a.py${Q},content:${PAGE.slice(PAGE.indexOf("RATE"))}}<tool_call|>`,
  "Gemma, JSON's quotes": `<|tool_call>call:write_file{path:"a.py",content:${J(PAGE)}}<tool_call|>`,
  "Gemma, JSON's quotes, path last": `<|tool_call>call:write_file{content:${J(PAGE)},path:"a.py"}<tool_call|>`,
  "Gemma, single quotes": `<|tool_call>call:write_file{content:'it's one\nit's "two"\nthree',path:'a.py'}<tool_call|>`,
  "Gemma, a bare path": `<|tool_call>call:edit_file{path:a.py,old_string:${Q}one${Q},new_string:${Q}1${Q},replace_all:true}<tool_call|>`,
  "Gemma, quoted keys": `<|tool_call>call:edit_file{"path":${Q}a.py${Q},"old_string":${Q}one${Q},"new_string":${Q}1${Q}}<tool_call|>`,
};

describe("a file call is shown as it will run", () => {
  for (const [way, raw] of Object.entries(WAYS))
    it(way, () => {
      const run = parseToolCall(raw)!;
      expect(run).toBeTruthy();
      const args = run.args as { path: string; content?: string; old_string?: string; edits?: unknown[] };
      const shown = liveFileCall(raw)!;
      expect(shown.path).toBe(args.path);
      const edits = args.content === undefined ? (args.edits?.length ?? 1) : undefined;
      expect(shown.edits?.length).toBe(edits);
      expect(shown.content?.trimEnd()).toBe(args.content?.trimEnd());
      // At every point of it: one tool, a start of what it will say, and —
      // once the text has begun — a count that keeps up with it.
      const lines = args.content?.split("\n") ?? [];
      for (let k = 1; k <= raw.length; k++) {
        const part = raw.slice(0, k);
        const name = callingName(part);
        if (name) expect(name).toBe(run.name);
        const v = liveFileCall(part);
        if (v?.path) expect(v.path).toBe(args.path);
        if (v?.content === undefined || args.content === undefined) continue;
        const got = v.content.split("\n");
        expect(got.slice(0, -1)).toEqual(lines.slice(0, got.length - 1));
        if (got.length > 3) expect(liveScanOf(v)!.added).toBeGreaterThanOrEqual(got.length - 1);
      }
      if (args.content?.includes("price_12")) {
        const half = raw.slice(0, raw.indexOf("price_12"));
        if (half.length > 10) expect(liveScanOf(liveFileCall(half)!)!.added).toBeGreaterThan(20);
      }
    });
});

describe("a change whose file comes last", () => {
  type Step = { status: string; live?: { path?: string }; call: { name: string; args: Record<string, unknown> } };
  const FILES: Record<string, string> = {
    "a.ts": "export function price(qty: number) {\n  const base = 1.9;\n  return base * qty;\n}\n",
    "b.ts": "export const rate = 0.08;\n",
    "copy.ts": "// a copy\nexport function price(qty: number) {\n  const base = 1.9;\n  return base * qty;\n}\n",
  };
  const call = (name: string, args: object) => `<tool_call>${J({ name, arguments: args })}</tool_call>`;
  /** The line, each time it changes, while the last call of `replies` is written. */
  async function lines(reads: string[], last: string) {
    const replies = [...reads.map((path) => call("read_file", { path })), last, "改好了。"];
    const out: string[] = [], asked: unknown[] = [];
    let n = 0;
    mockIPC(async (cmd, args) => {
      const a = args as { path?: string; onEvent?: { onmessage?: (e: unknown) => void } };
      if (/^agent_read_file/.test(cmd)) return FILES[a.path!] ?? "";
      if (cmd !== "generate") return null;
      for (const text of replies[n++].match(/[\s\S]{1,4}/g)!) {
        a.onEvent!.onmessage?.({ type: "token", text });
        await new Promise((r) => setTimeout(r, 4));
      }
      a.onEvent!.onmessage?.({ type: "done", stats: { completionTokens: 1, tokensPerSecond: 1, promptTokens: 1 } });
      return null;
    });
    await runAgentTurn("把单价改成 2.1", [], "/tmp/ws", "zh",
      { thinkMode: "off", maxSteps: 6, temperature: 0.3, toolFormat: "json", signal: { cancelled: false },
        approve: async () => true, approveDir: async () => false, approveSudo: async () => ({ ok: false }),
        approveEarly: async (c: unknown) => { asked.push(c); return true; } } as never,
      {
        onThinking: () => {}, onPlan: () => {}, onFinal: () => {}, onLiveStepGone: () => {}, onAssistantText: () => {}, onStep: () => {},
        onLiveStep: (s: Step) => {
          if (s.call.name !== "edit_file") return;
          const line = `${(activityOf(s as never) as { x?: string }).x ?? ""}${s.live?.path ? " (given)" : ""}`;
          if (out[out.length - 1] !== line) out.push(line);
        },
        onError: (m: string) => { throw new Error(m); },
      } as never);
    clearMocks();
    return { out, asked };
  }
  const late = (path: string) =>
    call("edit_file", { edits: [{ old_string: "  const base = 1.9;\n  return base * qty;", new_string: "  const base = 2.1;\n  return base * qty;" }], path });

  it("is named by the text it replaces, before its path has come", async () => {
    const { out, asked } = await lines(["b.ts", "a.ts"], late("a.ts"));
    expect(out.filter(Boolean)).toEqual(["a.ts", "a.ts (given)"]);
    // What is asked about is what the call says, never what it was taken for.
    for (const c of asked) expect((c as { args: { path: string } }).args.path).toBe("a.ts");
  });
  it("is one file under two of its names", async () => {
    FILES["/tmp/ws/a.ts"] = FILES["a.ts"];
    const { out } = await lines(["/tmp/ws/a.ts", "a.ts"], late("a.ts"));
    expect(out.filter(Boolean)).toEqual(["a.ts", "a.ts (given)"]);
  });
  it("is not named where two files hold that text", async () => {
    const { out } = await lines(["a.ts", "copy.ts"], late("copy.ts"));
    expect(out.filter(Boolean)).toEqual(["copy.ts (given)"]);
  });
  it("is not named by a file that was not read", async () => {
    const { out } = await lines(["b.ts"], late("a.ts"));
    expect(out.filter(Boolean)).toEqual(["a.ts (given)"]);
  });
});
