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
const { countdown, ticking, waitFor } = await import("./pageWait");

const call = (name: string, args: Record<string, string>) =>
  `<tool_call>\n<function=${name}>\n${Object.entries(args).map(([k, v]) => `<parameter=${k}>\n${v}\n</parameter>`).join("\n")}\n</function>\n</tool_call>`;
const reply = (thought: string, rest: string) => `<think>\n${thought}\n</think>\n\n${rest}`;

async function run(replies: string[], job: { listening?: number; tail: string; running?: boolean; code?: number }, maxSteps = 8, pages: string[] = []) {
  const main: string[] = [];
  const started: string[] = [];
  const clicks: string[] = [];
  const cards = new Map<string, string>();
  let reaped = false;
  let reads = 0;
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
      return `Clicked: ${a.text}\n\n${a.text === "Start" ? "Running" : "Paused"}\n24:${59 - clicks.length}`;
    }
    if (cmd === "browser_read") return pages[Math.min(reads++, pages.length - 1)];
    if (cmd === "agent_bg_reap") {
      if (job.running !== false || !started.length || reaped) return [];
      reaped = true;
      return [{ id: 7, command: started[0], elapsedSecs: 1, interactive: false, ...job }];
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
    onThinking: () => {}, onAssistantText: () => {}, onStep: (s: { id: string; status: string }) => { cards.set(s.id, s.status); },
    onFinal: (text: string, _p: unknown, reason: unknown) => { final = text; why = reason; },
    onError: (e: string) => { final = `ERROR ${e}`; },
    onAskUser: async () => "",
  } as never);
  return { main, started, clicks, final, why, reads, cards: [...cards.values()] };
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
  it("that ended as it started is told of once, as what failed", async () => {
    const r = await run([SERVE, "The port is taken."], { running: false, code: 1, tail: "OSError: Address already in use" });
    expect(r.main[1]).toContain("has already ended (exit 1)");
    expect(r.main[1]).toContain("Address already in use");
    expect(r.cards).toEqual(["error"]);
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
    const r = await run([...presses(7), "The timer starts and pauses. I did not see it run out."], { tail: "" }, 30);
    expect(r.clicks).toHaveLength(6);
    expect(r.main[7]).toContain("browser_eval");
    expect(r.why).not.toBe("steps");
    expect(r.final).toContain("The timer starts and pauses.");
  });
  it("pauses the turn where it goes on, in words for the user", async () => {
    const r = await run(presses(30), { tail: "" }, 30);
    expect(r.clicks).toHaveLength(10);
    expect(r.why).toBe("steps");
    expect(r.final).toContain("paused here");
    expect(r.final).not.toContain("browser_read");
  });
});

describe("a page read while its clock runs", () => {
  const at = (time: string, rest = "Pause\nDone today: 0") => `Timer\n${time}\n${rest}`;
  it("is told from one that changed by the lines that moved", () => {
    expect([...(ticking(at("00:56"), at("00:51")) ?? [])]).toEqual([1]);
    expect(ticking(at("00:56"), at("00:56"))).toBeNull();
    expect(ticking(at("00:01"), at("05:00", "Start\nDone today: 1"))).toBeNull();
    expect(ticking(at("00:56"), at("00:51", "Pause"))).toBeNull();
  });
  it("has a countdown read off it, on one line or three", () => {
    expect(countdown(at("30:00"), at("29:56"))).toBe(1796);
    expect(countdown(at("24\n:\n56"), at("24\n:\n53"))).toBe(1493);
    expect(countdown(at("1:00:05"), at("0:59:58"))).toBe(3598);
    expect(countdown(at("00:03"), at("00:07"))).toBeNull(); // counts up
    expect(countdown("Left: 9", "Left: 7")).toBeNull();
  });
  it("is waited for to the end where that is near, and not at all where it is far", () => {
    expect(waitFor(20, 1)).toBe(22_000);
    expect(waitFor(100, 1)).toBe(45_000);
    expect(waitFor(1700, 1)).toBe(0);
    expect(waitFor(null, 1)).toBe(8000);
    expect(waitFor(null, 4)).toBe(30_000);
    expect(waitFor(20, 6)).toBe(0);
  });
  it("with half an hour to go is not read on: said with the page, and then without it", async () => {
    const READ = reply("Still waiting for it to end.", call("browser_read", {}));
    const pages = ["29:56", "29:52", "29:48", "29:44", "29:40"].map((t) => at(t));
    const r = await run([READ, READ, READ, READ, "It runs. Its end was not tried."], { tail: "" }, 8, pages);
    expect(r.reads).toBe(4);
    expect(r.main[2]).not.toContain("to go");
    expect(r.main[3]).toContain("29:48 to go");
    expect(r.main[3]).toContain("Done today: 0");
    expect(r.main[4]).toContain("29:44 to go");
    expect(r.main[4]).not.toContain("Done today: 0");
    expect(r.final).toContain("Its end was not tried.");
  });
  it("is watched until something else on it changes", async () => {
    const READ = reply("Now to wait for it to run out.", call("browser_read", {}));
    const r = await run([READ, READ, "It counted the session."], { tail: "" }, 8, [
      at("00:06"), at("00:03"), at("00:02"), at("00:00", "Start\nDone today: 1"), "never read",
    ]);
    expect(r.reads).toBe(4);
    expect(r.main[1]).toContain("00:06");
    expect(r.main[1]).not.toContain("Waited");
    expect(r.main[2]).toContain("Done today: 1");
    expect(r.main[2]).toContain("Waited 2 s");
    expect(r.final).toContain("It counted the session.");
  });
});
