/** What Code says while a call's first words are coming in. A call's note
 *  comes ahead of its file, and a model at 15 tokens a second took seconds
 *  over it: "Writing" stood there with no file beside it. The note is words
 *  and is shown as they come; the line names a tool once there is a file, or
 *  a command, to name it with. Every format, grown a character at a time. */
import { describe, expect, it } from "vitest";

const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0 };
g.navigator ??= { userAgent: "chaty-test" };

const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");
const { renderCall } = await import("./callFormat");
const { runAgentTurn, turnCall } = await import("./agentLoop");
const { callOpening, callingName, liveFileCall } = await import("./liveCall");
const { activityOf } = await import("./toolGroups");

const FORMATS = ["json", "xml", "gemma", "lfm", "ifm", "glm", "minicpm", "inkling", "olala", "gcml", "aion"] as const;
const NOTE = "工作区是空的，先写页面，再写 \"样式\"。";
const PAGE = "<!doctype html>\n<html>\n<body>\n  <p class=\"a\">{\"a\": 1}</p>\n</body>\n</html>";
const span = (to: string, body: string) =>
  ` to=self<|message|>写。<|eom|><|start|>assistant to=commentary<|message|>开始写。<|eom|><|start|>assistant to=${to}<|message|>${body}`;

/** Muse Glimmer's ways of writing a file, the recipient the only name in most. */
const BODIES: Record<string, string> = {
  "a function without a name": `<function>\n<parameter name=note>${NOTE}</parameter>\n<parameter name=path>a.html</parameter>\n<parameter name=content>\n${PAGE}\n</parameter>\n</function>`,
  "the arguments alone": `<parameter name=note>${NOTE}</parameter>\n<parameter name=path>a.html</parameter>\n<parameter name=content>${PAGE}</parameter>`,
  "a function with its name": `<function=write_file>\n<parameter=note>${NOTE}</parameter>\n<parameter=path>a.html</parameter>\n<parameter=content>\n${PAGE}\n</parameter>\n</function>`,
  "another family's wrapper": `<function_calls>\n<parameter name=note>${NOTE}</parameter>\n<parameter name=path>a.html</parameter>\n<parameter name=content>${PAGE}</parameter>\n</function_calls>`,
  "the tool's name as a tag": `<write_file>\n<note>${NOTE}</note>\n<path>a.html</path>\n<content>\n${PAGE}\n</content>\n</write_file>`,
  "typed atem parameters": `<atem:invoke name="write_file">\n<atem:parameter name="note" string="true">${NOTE}</atem:parameter>\n<atem:parameter name="path" string="true">a.html</atem:parameter>\n<atem:parameter name="content" string="true">${PAGE}</atem:parameter>\n</atem:invoke>`,
  "JSON in a fence": "```json\n" + JSON.stringify({ note: NOTE, path: "a.html", content: PAGE }) + "\n```",
  "JSON with the arguments named": JSON.stringify({ arguments: { note: NOTE, path: "a.html", content: PAGE } }),
};

/** Every prefix: the note only grows, and once the call is more than its note
 *  a file call has its file. */
function grows(raw: string, from: number) {
  let note = "";
  let named = false;
  for (let i = from; i <= raw.length; i++) {
    const s = raw.slice(0, i);
    const o = callOpening(s);
    if (!o) { expect(named, `gone at ${i}`).toBe(false); continue; }
    if (o.pending) expect(named, `pending again at ${i}: ${s.slice(-30)}`).toBe(false);
    if (o.note) {
      expect(NOTE.startsWith(o.note), JSON.stringify(o.note)).toBe(true);
      expect(o.note.length).toBeGreaterThanOrEqual(note.length);
      note = o.note;
    }
    if (!o.pending) {
      named = true;
      expect(o.name).toBe("write_file");
      expect(liveFileCall(s)?.path, `at ${i}: ${s.slice(-40)}`).toBe("a.html");
    }
  }
  expect(named).toBe(true);
  expect(note).toBe(NOTE);
}

describe("a call's first words", () => {
  for (const f of FORMATS) {
    it(`are said, then its file is named, in ${f}`, () => {
      grows(`<think>\n写。\n</think>\n\n${renderCall("write_file", { note: NOTE, path: "a.html", content: PAGE }, f)}`, 22);
    });
  }
  for (const [what, body] of Object.entries(BODIES)) {
    for (const to of ["write_file", "functions.write_file"]) {
      it(`are said, then its file is named: ${what}, to ${to}`, () => {
        const raw = span(to, body);
        grows(raw, raw.length - body.length);
        expect(turnCall(raw)).toEqual({ name: "write_file", args: { note: NOTE, path: "a.html", content: PAGE } });
      });
    }
  }

  it("leave a call without them named as soon as it has an argument", () => {
    const call = renderCall("bash", { command: "npm test" }, "xml");
    expect(callOpening(call.slice(0, call.indexOf("<parameter")))?.pending).toBe(true);
    expect(callOpening(call.slice(0, call.indexOf("npm") + 1))).toEqual({ name: "bash", note: "", pending: false });
  });

  it("do not hold back a call written in no way known here", () => {
    const raw = span("write_file", `write_file(path="a.html", content="""${PAGE}""")`);
    expect(callOpening(raw)?.pending).toBe(false);
    expect(callingName(raw)).toBe("write_file");
  });

  it("are not the … a call was sent back with", () => {
    expect(callOpening(renderCall("bash", { note: "…", command: "ls" }, "xml"))?.note).toBe("");
  });
});

describe("the status line while a file is written", () => {
  type Step = { id: string; status: string; said?: string; live?: unknown; call: { name: string; args: Record<string, unknown> } };

  /** What Code mode shows, frame by frame: the words in the box or on the
   *  step, and the line (foldOf in CodeMode.tsx). */
  async function frames(raw: string, format: string) {
    const out: { words: string; line: string }[] = [];
    let words = "", calling: string | null = null, step: Step | null = null, n = 0;
    const look = () => {
      const a = step?.status === "running" ? activityOf(step as never)
        : calling !== null ? activityOf({ id: "", status: "running", call: { name: calling, args: {} } } as never)
        : { key: words.trim() ? "actReplying" : "actThinking" };
      out.push({ words: [step?.said, words].filter((t) => t?.trim()).join(" | "), line: `${a.key.slice(3)} ${(a as { x?: string }).x ?? ""}`.trim() });
    };
    const take = (st: Step) => { step = st; if (st.said?.trim() === words.trim()) words = ""; look(); };
    mockIPC(async (cmd, args) => {
      if (cmd === "agent_read_file_raw") return "";
      if (cmd === "agent_write_file") return "wrote a.html";
      if (cmd !== "generate") return null;
      const ch = (args as { onEvent: { onmessage?: (e: unknown) => void } }).onEvent;
      for (const text of n++ === 0 ? raw.match(/[\s\S]{1,3}/g)! : ["写好了。"]) {
        ch.onmessage?.({ type: "token", text });
        await new Promise((r) => setTimeout(r, 1));
      }
      ch.onmessage?.({ type: "done", stats: { completionTokens: 1, tokensPerSecond: 1, promptTokens: 1 } });
      return null;
    });
    let end = 0;
    await runAgentTurn("写一个页面", [], "/tmp/ws", "zh",
      { thinkMode: "off", maxSteps: 3, temperature: 0.3, toolFormat: format, signal: { cancelled: false },
        approve: async () => true, approveDir: async () => false, approveSudo: async () => ({ ok: false }) } as never,
      {
        onThinking: () => {}, onPlan: () => {}, onFinal: () => {}, onLiveStepGone: () => { step = null; },
        onAssistantText: (t: string) => { words = t; if (!end) look(); },
        onCalling: (c: string | null) => { calling = c; if (!end) look(); },
        onLiveStep: take,
        onStep: (st: Step) => { if (st.status !== "running") end ||= out.length; take(st); },
        onError: (m: string) => { throw new Error(m); },
      } as never);
    clearMocks();
    return out.slice(0, end);
  }

  it("goes from the words to the call, and not back before it runs", async () => {
    for (const [f, call] of [["xml", { name: "bash", args: { command: "npm test -- --run" } }], ["json", { name: "read_file", args: { path: "a.ts" } }]] as const) {
      const seen = await frames(renderCall(call.name, { note: NOTE, ...call.args }, f), f);
      const lines = seen.map((x) => x.line).filter((l, i, a) => l !== a[i - 1]);
      const what = call.name === "bash" ? "Running" : "Reading";
      expect(lines).toEqual(["Thinking", "Replying", what, `${what} ${Object.values(call.args)[0]}`]);
    }
  });

  const LONG = { note: NOTE, path: "a.html", content: PAGE + "\n<!-- and more -->".repeat(12) };
  for (const [what, raw, format, said] of [
    ["in XML", `\n${renderCall("write_file", LONG, "xml")}`, "xml", NOTE],
    ["in JSON", renderCall("write_file", LONG, "json"), "json", NOTE],
    ["after words", `开始写。\n${renderCall("write_file", LONG, "xml")}`, "xml", "开始写。"],
    ["by Muse Glimmer", span("write_file", `<function>\n${Object.entries(LONG).map(([k, v]) => `<parameter name=${k}>${v}</parameter>`).join("\n")}\n</function>`), "xml", "开始写。"],
  ] as const) {
    it(`never says "Writing" without its file, nor the same words twice, ${what}`, async () => {
      const seen = await frames(raw, format);
      const lines = [...new Set(seen.map((f) => f.line))];
      expect(lines).toContain("Writing a.html");
      expect(lines).toContain("Replying");
      expect(lines.filter((l) => !/^(Thinking|Replying|Writing a\.html)$/.test(l))).toEqual([]);
      expect(seen.slice(seen.findIndex((f) => f.line === "Writing a.html")).every((f) => f.line === "Writing a.html")).toBe(true);
      // Words come in, and stay as they are once they are all there.
      for (const f of seen) expect(said.startsWith(f.words), JSON.stringify(f.words)).toBe(true);
      const whole = seen.findIndex((f) => f.words === said);
      expect(whole).toBeGreaterThan(0);
      expect(seen.slice(whole).every((f) => f.words === said)).toBe(true);
    });
  }
});

describe("a GLM call that lost its openers", () => {
  // flint's, as it wrote it: the page was the turn's answer.
  const BROKEN = `write_file\npath</arg_key> index.html\ncontent</arg_key> ${PAGE}`;
  async function answers(format: string, first: string) {
    const sent: string[] = [], out: string[] = [];
    let n = 0;
    mockIPC(async (cmd, args) => {
      if (cmd !== "generate") return null;
      const a = args as { request: { messages: { content: string }[] }; onEvent: { onmessage?: (e: unknown) => void } };
      sent.push(a.request.messages[a.request.messages.length - 1].content);
      a.onEvent.onmessage?.({ type: "token", text: n++ === 0 ? first : "写好了。" });
      a.onEvent.onmessage?.({ type: "done", stats: { completionTokens: 1, tokensPerSecond: 1, promptTokens: 1 } });
      return null;
    });
    await runAgentTurn("说说这个格式", [], "/tmp/ws", "zh",
      { thinkMode: "off", maxSteps: 4, temperature: 0.3, toolFormat: format, signal: { cancelled: false },
        approve: async () => true, approveDir: async () => false, approveSudo: async () => ({ ok: false }) } as never,
      { onThinking: () => {}, onPlan: () => {}, onAssistantText: () => {}, onStep: () => {}, onFinal: (t: string) => out.push(t), onError: (m: string) => { throw new Error(m); } } as never);
    clearMocks();
    return { sent, out };
  }
  it("is sent back, and is not the answer", async () => {
    const { sent, out } = await answers("glm", BROKEN);
    expect(out[0]).toBe("写好了。");
    expect(sent[1]).toContain("<arg_key>");
  });
  it("is what it is for a model that does not call so", async () => {
    const { sent, out } = await answers("xml", "GLM 的参数以 </arg_key> 结束。");
    expect(out[0]).toContain("</arg_key>");
    expect(sent.length).toBe(1);
  });
});
