/** A server started in the background: where it is served is told, and asking
 *  after it again and again comes to an end; so does pressing the same two
 *  buttons by turns. Through the real loop, with the
 *  engine and the jobs mocked at the IPC boundary. */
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

async function run(replies: string[], job: { listening?: number; tail: string }, maxSteps = 8) {
  const main: string[] = [];
  const started: string[] = [];
  const clicks: string[] = [];
  mockIPC((cmd, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    if (cmd === "generate") {
      const req = a.request as { messages: { content: string }[] };
      main.push(req.messages.slice(-1)[0].content);
      const ch = a.onEvent as { onmessage?: (ev: unknown) => void };
      ch.onmessage?.({ type: "token", text: replies[main.length - 1] ?? "The page works." });
      ch.onmessage?.({ type: "done", stats: { completionTokens: 10, tokensPerSecond: 50, promptTokens: 50 } });
      return null;
    }
    if (cmd === "agent_bash_bg") {
      started.push(String(a.command));
      return 7;
    }
    if (cmd === "browser_click") {
      clicks.push(String(a.text));
      return `Clicked: ${a.text}\n\n${a.text === "Start" ? "Running" : "Paused"}`;
    }
    if (cmd === "agent_bg_output")
      return { id: 7, command: started[0], running: true, elapsedSecs: main.length * 3, interactive: true, ...job };
    return null;
  });
  let final = "";
  let why: unknown;
  await runAgentTurn("Serve the page and try it.", [], "/tmp/ws", "en", {
    thinkMode: "normal", toolFormat: "xml", toolRole: false, supportsThinking: true, nCtx: 16384, maxSteps, temperature: 0.3,
    signal: { cancelled: false }, approve: async () => true, approveDir: async () => false, approveSudo: async () => ({ ok: false }),
  } as never, {
    onThinking: () => {}, onAssistantText: () => {}, onStep: () => {},
    onFinal: (text: string, _p: unknown, reason: unknown) => { final = text; why = reason; },
    onError: (e: string) => { final = `ERROR ${e}`; },
    onAskUser: async () => "",
  } as never);
  return { main, started, clicks, final, why };
}

const SERVE = reply("A server first.", call("bash_bg", { command: "python3 -m http.server 8081 &", note: "Starting a server." }));
const LOOK = reply("The server is running, now I use browser_navigate to open the page.", call("bg_output", { id: "7" }));

describe("a server in the background", () => {
  it("is started without its own &, and says where it is served", async () => {
    const r = await run([SERVE], { listening: 8081, tail: "" });
    expect(r.started).toEqual(["python3 -m http.server 8081"]);
    expect(r.main[1]).toContain("http://localhost:8081");
    expect(r.main[1]).toContain("<function=browser_navigate>");
    // A server is not a program to be typed at.
    expect(r.main[1]).not.toContain("bg_input");
  });
  it("looked at a third time with nothing new, is left for what the thought was going to do", async () => {
    const r = await run([SERVE, LOOK, LOOK, LOOK], { listening: 8081, tail: "Serving" });
    expect(r.main[2]).not.toContain("no need to keep asking");
    expect(r.main[4]).toContain("no need to keep asking");
    expect(r.main[4]).toContain("says to use browser_navigate");
    expect(r.main[4]).toContain("http://localhost:8081");
  });
});

describe("the same two buttons by turns", () => {
  const press = (i: number) => reply("Now the other one, to see it run out.", call("browser_click", { text: i % 2 ? "Pause" : "Start" }));
  const presses = (n: number) => Array.from({ length: n }, (_, i) => press(i));
  it("is pointed out before the turn is paused for it, and the answer taken", async () => {
    const r = await run([...presses(9), "The timer starts and pauses. I did not see it run out."], { tail: "" }, 30);
    expect(r.clicks).toHaveLength(8);
    expect(r.main[9]).toContain("browser_eval");
    expect(r.why).not.toBe("steps");
    expect(r.final).toContain("The timer starts and pauses.");
  });
  it("pauses the turn where it goes on, in words for the user", async () => {
    const r = await run(presses(30), { tail: "" }, 30);
    expect(r.clicks).toHaveLength(12);
    expect(r.why).toBe("steps");
    expect(r.final).toContain("paused here");
    expect(r.final).not.toContain("browser_read");
  });
});
