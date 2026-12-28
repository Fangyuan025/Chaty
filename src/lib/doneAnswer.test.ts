/** A turn whose work is done ends with its answer: a thought that says "done,
 *  now the summary" followed by one more look is answered from what was done,
 *  asked for on its own, and the look is not taken. Through the real loop,
 *  with the engine mocked at the IPC boundary. */
import { describe, expect, it } from "vitest";

const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0,
};
g.navigator ??= { userAgent: "chaty-test" };

const { mockIPC } = await import("@tauri-apps/api/mocks");
const { runAgentTurn } = await import("./agentLoop");

const call = (name: string, args: Record<string, string>) =>
  `<tool_call>\n<function=${name}>\n${Object.entries(args).map(([k, v]) => `<parameter=${k}>\n${v}\n</parameter>`).join("\n")}\n</function>\n</tool_call>`;
const reply = (thought: string, rest: string) => `<think>\n${thought}\n</think>\n\n${rest}`;
const MADE = reply("The user wants one folder. mkdir does it.", call("bash", { command: "mkdir notes", note: "Making the folder." }));
const LOOK = reply("The folder is there. The task is complete. Now I'll give the user a short summary.", call("list_dir", { path: ".", note: "One last look." }));

async function run(replies: string[], alone: string, asked = "Make a folder called notes.") {
  const main: string[][] = [];
  const side: string[] = [];
  const ran: string[] = [];
  mockIPC((cmd, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    if (cmd === "generate") {
      const req = a.request as { messages: { content: string }[]; params: { scratch?: boolean } };
      let text: string;
      if (req.params.scratch) {
        side.push(req.messages.map((m) => m.content).join("\n"));
        text = alone;
      } else {
        main.push(req.messages.map((m) => m.content));
        text = replies[main.length - 1] ?? "Fallback answer.";
      }
      const ch = a.onEvent as { onmessage?: (ev: unknown) => void };
      ch.onmessage?.({ type: "token", text });
      ch.onmessage?.({ type: "done", stats: { completionTokens: 10, tokensPerSecond: 50, promptTokens: 50 } });
      return null;
    }
    if (cmd === "agent_bash" || cmd === "agent_run_bash") {
      ran.push("bash");
      return { stdout: "", stderr: "", code: 0, output: "[exit 0]" };
    }
    if (cmd === "agent_list_dir") {
      ran.push("list_dir");
      return [{ name: "notes", is_dir: true, isDir: true, size: 0 }];
    }
    return null;
  });
  const steps: string[] = [];
  const cards: string[] = [];
  let final = "";
  let why: unknown;
  await runAgentTurn(asked, [], "/tmp/ws", "en", {
    thinkMode: "normal", toolFormat: "xml", toolRole: false, supportsThinking: true, nCtx: 16384, maxSteps: 6, temperature: 0.3,
    signal: { cancelled: false }, approve: async () => true, approveDir: async () => false, approveSudo: async () => ({ ok: false }),
  } as never, {
    onThinking: () => {}, onAssistantText: () => {},
    onStep: (s: { status: string; result?: string; call: { name: string } }) => { if (s.status !== "running") { steps.push(s.call.name); cards.push(`${s.status}: ${s.result ?? ""}`); } },
    onFinal: (text: string, _p: unknown, reason: unknown) => { final = text; why = reason; },
    onError: (e: string) => { final = `ERROR ${e}`; },
    onAskUser: async () => "",
  } as never);
  return { main, side, steps, cards, final, why, ran };
}

describe("work done, and one more look", () => {
  it("ends with the answer, and without the look", async () => {
    const r = await run([MADE, LOOK], "I made the folder notes in the workspace.");
    expect(r.final).toBe("I made the folder notes in the workspace.");
    expect(r.why).not.toBe("steps");
    expect(r.steps).toEqual(["bash"]);
    expect(r.main).toHaveLength(2);
    // Told what was asked and what was done, and nothing of the tools.
    expect(r.side).toHaveLength(1);
    expect(r.side[0]).toContain("Make a folder called notes.");
    expect(r.side[0]).toContain("mkdir notes");
    expect(r.side[0]).not.toContain("<tool_call>");
  });
  it("takes the look where the answer did not come", async () => {
    const r = await run([MADE, LOOK, "The folder is made."], call("list_dir", { path: "." }));
    expect(r.steps).toEqual(["bash", "list_dir"]);
    expect(r.final).toBe("The folder is made.");
  });
  it("answers a question from what was read, at the length it needs", async () => {
    const first = reply("A question about the folder. A listing tells.", call("list_dir", { path: ".", note: "Looking." }));
    const more = reply("I have enough information to answer the user.", call("list_dir", { path: "notes", note: "And in there." }));
    const r = await run([first, more], "It holds one folder, notes.");
    expect(r.final).toBe("It holds one folder, notes.");
    expect(r.steps).toEqual(["list_dir"]);
    expect(r.side[0]).toContain("The user's question:");
    expect(r.side[0]).toContain("as much detail as the question calls for");
  });
  it("leaves a look the thought still wants", async () => {
    const wants = reply("mkdir succeeded. Let me verify the folder before I summarize it for the user.", call("list_dir", { path: ".", note: "Checking." }));
    const r = await run([MADE, wants, "The folder is made."], "never asked");
    expect(r.side).toHaveLength(0);
    expect(r.steps).toEqual(["bash", "list_dir"]);
  });
});

describe("a message that says nothing is to be changed", () => {
  const EDIT = reply("The comment says earliest first. I'll fix it.", call("edit_file", { path: "a.js", old_string: "b - a", new_string: "a - b", note: "Fixing the order." }));
  it("has no file changed, and is answered", async () => {
    const r = await run([EDIT, "It sorts the latest first; swap a and b for the other way."], "", "Why is b before a in the sort? No change needed, just explain.");
    expect(r.cards).toEqual([`denied: you said "No change needed": not run`]);
    expect(r.main[1].slice(-1)[0]).toContain(`The user said "No change needed"`);
    expect(r.final).toBe("It sorts the latest first; swap a and b for the other way.");
  });
  it("pauses where the model will not have it", async () => {
    const r = await run(Array(6).fill(EDIT), "", "Why is b before a in the sort? Don't change anything.");
    expect(r.why).toBe("steps");
    expect(r.final).toContain(`You said "Don't change anything"`);
    expect(r.cards.every((c) => c.startsWith("denied"))).toBe(true);
  });
});
