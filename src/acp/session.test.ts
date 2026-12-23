/** A session from the editor's first line to its last, the loop and all: the
 *  process around it (session.rs) and the model are scripted. */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Json = Record<string, unknown>;
type Update = Json & { sessionUpdate: string; status?: string; title?: string; content?: Json[]; toolCallId?: string };

const g = globalThis as unknown as Json & { __agent: { line(t: string): void; event(id: number, ev: string): void; done(id: number, good: boolean, v: string): void } };

/** What the model says, a reply at a time, and what it was asked. */
let script: string[] = [];
let asked: { messages: { role: string; content: string }[]; params: Json }[] = [];
let sent: (Json & { id?: number; method?: string; params?: Json; result?: Json; error?: Json })[] = [];
let kept: Json | null = null;
/** How far a prompt has been read, a second between them. */
let reads: number[] = [];
let ahead = 0;
const now = Date.now;
vi.spyOn(Date, "now").mockImplementation(() => now() + ahead);
let answer: (msg: Json) => Json | undefined = () => undefined;

const MODEL = { name: "m", path: "/m/m.gguf", sizeMb: 100, format: "gguf", supportsThinking: false, thinkSwitch: false, thinkOnly: false, effortLevels: [], vision: false };
const INFO = { ...MODEL, kind: "chat", backend: "llama.cpp", nCtx: 32768, visionReady: false };

function answerCall(id: number, cmd: string, args: Json): unknown {
  const event = (ev: Json) => g.__agent.event(id, JSON.stringify(ev));
  switch (cmd) {
    case "acp_settings": return { values: {} };
    case "acp_models": return [MODEL];
    case "acp_memory_mb": return 32768;
    case "agent_set_workspace": return args.path;
    case "acp_acquire": return INFO;
    case "acp_session_load": return kept;
    case "acp_session_save": kept = { data: args.data, extra: args.extra, title: args.title }; return null;
    case "acp_work_out": return { before: null, after: "hi\n" };
    case "agent_write_file": return "wrote 3 bytes";
    case "generate": {
      asked.push((args as { request: (typeof asked)[number] }).request);
      for (const r of reads) {
        event({ type: "prefill", processed: r, total: 100 });
        ahead += 1000;
      }
      event({ type: "token", text: script.shift() ?? "Done." });
      event({ type: "done", stats: { completionTokens: 1, tokensPerSecond: 50, promptTokens: 10 } });
      return null;
    }
    case "agent_read_file":
    case "agent_read_file_raw": throw "read failed: no such file";
    default: return cmd.startsWith("agent_glob") || cmd.endsWith("_changes") ? [] : null;
  }
}

g.__host = {
  mode: "", os: "macos", now: () => Date.now(), exit: () => {}, log: () => {},
  call: (id: number, cmd: string, args: string) => {
    void Promise.resolve()
      .then(() => answerCall(id, cmd, JSON.parse(args)))
      .then((v) => g.__agent.done(id, true, JSON.stringify(v ?? null)), (e) => g.__agent.done(id, false, String(e)));
  },
  say: (line: string) => {
    const m = JSON.parse(line) as (typeof sent)[number];
    sent.push(m);
    if (!m.method || m.id === undefined) return;
    const result = answer(m);
    if (result) queueMicrotask(() => g.__agent.line(JSON.stringify({ id: m.id, result })));
  },
};
g.window = globalThis;
await import("./main");

let n = 100;
async function ask(method: string, params: Json): Promise<Json> {
  const id = n++;
  g.__agent.line(JSON.stringify({ id, method, params }));
  const m = await vi.waitFor(() => {
    const got = sent.find((x) => x.id === id && !x.method);
    if (!got) throw new Error(`no answer to ${method}`);
    return got;
  }, 5000);
  return m.result ?? { error: m.error };
}
const updates = () => sent.filter((m) => m.method === "session/update").map((m) => m.params!.update as Update);
const said = () => updates().filter((u) => u.sessionUpdate === "agent_message_chunk").map((u) => (u.content as unknown as { text: string }).text).join("");
const call = (name: string, args: Json) => `<tool_call>${JSON.stringify({ name, arguments: args })}</tool_call>`;
const text = (t: string) => ({ sessionId: "s", prompt: [{ type: "text", text: t }] });

async function open(client = "editor", method = "session/new"): Promise<Json> {
  g.__agent.line(JSON.stringify({ chaty: "start", sessionId: "s", client, clientCapabilities: { elicitation: { form: {} } } }));
  return ask(method, { sessionId: "s", cwd: "/w", mcpServers: [] });
}

describe("a session", () => {
  beforeEach(() => {
    script = [];
    asked = [];
    sent = [];
    kept = null;
    reads = [];
    answer = () => undefined;
  });

  it("asks before a write, showing it, and answers once it is made", async () => {
    const opened = await open();
    expect((opened.configOptions as { id: string; currentValue: string }[])[0]).toMatchObject({ id: "model", currentValue: "m" });
    answer = (m) => (m.method === "session/request_permission" ? { outcome: { outcome: "selected", optionId: "allow_once" } } : undefined);
    script = [call("write_file", { path: "a.txt", content: "hi\n" }), "Wrote it.", "A file"];
    expect(await ask("session/prompt", text("write hi to a.txt"))).toEqual({ stopReason: "end_turn" });
    const put = sent.find((m) => m.method === "session/request_permission")!.params!.toolCall as Update;
    expect(put.content).toEqual([{ type: "diff", path: "/w/a.txt", oldText: null, newText: "hi\n" }]);
    expect(updates().filter((u) => u.toolCallId === put.toolCallId).pop()).toMatchObject({ status: "completed" });
    expect(said()).toContain("Wrote it.");
    await vi.waitFor(() => expect(updates().some((u) => u.sessionUpdate === "session_info_update" && u.title === "A file")).toBe(true));
  });

  it("makes no write that is turned down", async () => {
    await open();
    answer = (m) => (m.method === "session/request_permission" ? { outcome: { outcome: "selected", optionId: "reject" } } : undefined);
    script = [call("write_file", { path: "a.txt", content: "hi\n" }), "Left as it is."];
    await ask("session/prompt", text("write hi to a.txt"));
    expect(updates().filter((u) => u.sessionUpdate === "tool_call_update").pop()?.status).toBe("failed");
    expect(said()).toContain("Left as it is.");
  });

  it("puts a question with its choices, and takes an answer that is none of them", async () => {
    await open();
    answer = (m) => (m.method === "elicitation/create" ? { action: "accept", content: { answer_other: "violet" } } : undefined);
    script = [call("ask_user", { question: "Which?", options: ["red", "green"] }), "Violet, then."];
    await ask("session/prompt", text("ask me"));
    const form = sent.find((m) => m.method === "elicitation/create")!.params!.requestedSchema as Json;
    expect(form.required).toBeUndefined();
    expect(Object.keys(form.properties as Json)).toEqual(["answer", "answer_other"]);
    expect(asked[1].messages[asked[1].messages.length - 1].content).toContain("violet");
  });

  it("says how far a long read is, and nothing of a short one", async () => {
    await open();
    script = ["Yes.", "Title"];
    reads = [0, 50];
    await ask("session/prompt", text("there?"));
    const rows = () => updates().filter((u) => u.title?.startsWith("Read the conversation"));
    expect(rows()).toEqual([]);
    script = ["Yes."];
    reads = [0, 10, 30, 35, 60];
    await ask("session/prompt", text("still there?"));
    expect(rows().map((u) => `${u.title} ${u.status}`)).toEqual([
      "Read the conversation · 30% in_progress",
      "Read the conversation · 60% in_progress",
      "Read the conversation completed",
    ]);
    expect(new Set(rows().map((u) => u.toolCallId)).size).toBe(1);
  });

  it("is stopped while a question to the user is open", async () => {
    await open();
    script = [call("write_file", { path: "a.txt", content: "hi\n" })];
    const turn = ask("session/prompt", text("write hi to a.txt"));
    await vi.waitFor(() => expect(sent.some((m) => m.method === "session/request_permission")).toBe(true), 5000);
    g.__agent.line(JSON.stringify({ method: "session/cancel", params: { sessionId: "s" } }));
    expect(await turn).toEqual({ stopReason: "cancelled" });
  });

  it("gives T3 Code the text it asks for and nothing beside it", async () => {
    await open("t3-code-session-manager");
    script = ['<think>\nshort</think>{"title":"Clamp test"}'];
    await ask("session/prompt", text("Generate a title. Return JSON."));
    expect(said()).toBe('{"title":"Clamp test"}');
    expect(asked).toHaveLength(1);
    expect(asked[0].messages).toEqual([{ role: "user", content: "Generate a title. Return JSON." }]);
    expect(asked[0].params.scratch).toBe(true);
    expect(kept).toBeNull();
  });

  it("comes back with what was said, and goes on from it", async () => {
    await open();
    script = ["Four.", "Sums"];
    await ask("session/prompt", text("two and two?"));
    await vi.waitFor(() => expect(kept?.title).toBe("Sums"));
    sent = [];
    asked = [];
    await open("editor", "session/load");
    expect(updates().map((u) => u.sessionUpdate)).toContain("user_message_chunk");
    expect(said()).toContain("Four.");
    script = ["Five."];
    await ask("session/prompt", text("and one?"));
    expect(asked[0].messages.map((m) => m.content).join("\n")).toContain("two and two?");
  });
});
