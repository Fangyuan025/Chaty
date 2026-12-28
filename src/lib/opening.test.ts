/** What every new Code session begins with is read ahead by the engine, and
 *  kept for the next: it has to be the same bytes, whatever the session. */
import { afterEach, describe, expect, it } from "vitest";

const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0,
};
g.navigator ??= { userAgent: "chaty-test" };

const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");
const { primeCode, runAgentTurn, systemPrompt, systemPromptParts } = await import("./agentLoop");
const { primeOpening, utf8Length } = await import("./ipc");

type Req = { messages: { role: string; content: string }[]; params: Record<string, unknown> };
type Ev = { type: string; [k: string]: unknown };

const skill = { name: "slides", description: "Make slides", body: "…", path: "/x/SKILL.md", source: "user" };
const setup = {
  thinkMode: "normal", supportsThinking: true, thinkSwitch: false, effort: "high",
  visionReady: true, browserTextMode: false, toolFormat: "xml",
  skills: [skill], sessionId: "s1",
};

/** The request a session's first step sends. */
async function firstRequest(workspace: string, more: Record<string, unknown> = {}): Promise<Req> {
  let sent: Req | undefined;
  mockIPC(async (cmd, args) => {
    if (cmd !== "generate") return null;
    const a = args as { request: Req; onEvent: { onmessage?: (e: Ev) => void } };
    sent ??= a.request;
    a.onEvent.onmessage?.({ type: "token", text: "Done." });
    a.onEvent.onmessage?.({ type: "done", stats: { completionTokens: 1, tokensPerSecond: 50, promptTokens: 10 } });
    return null;
  });
  await runAgentTurn("hi", [], workspace, "zh", {
    ...setup, ...more, maxSteps: 2, temperature: 0.2, signal: { cancelled: false },
    approve: async () => true, approveDir: async () => false, approveSudo: async () => ({ ok: false }),
  } as never, {
    onThinking: () => {}, onAssistantText: () => {}, onCalling: () => {}, onPlan: () => {}, onAskUser: async () => "",
    onStep: () => {}, onFinal: () => {}, onStats: () => {},
  } as never);
  if (!sent) throw new Error("nothing was sent");
  return sent;
}

async function primed(run: () => Promise<void>): Promise<Req | undefined> {
  let sent: Req | undefined;
  mockIPC(async (cmd, args) => {
    if (cmd === "prime_opening") sent = (args as { request: Req }).request;
    return null;
  });
  await run();
  return sent;
}

const head = (r: Req) => {
  const bytes = new TextEncoder().encode(r.messages[0].content).slice(0, r.params.opening as number);
  return new TextDecoder().decode(bytes);
};

afterEach(() => clearMocks());

describe("the opening", () => {
  it("is the same in every workspace, and nothing of the session's own is in it", () => {
    const parts = (ws: string, doc?: string, memory?: string) =>
      systemPromptParts(ws, true, "normal", doc ? { name: "AGENTS.md", text: doc } : undefined, true, false, [skill] as never, memory, "xml");
    const a = parts("/Users/a/one");
    const b = parts("/tmp/二", "Always run the tests.", "- build rule");
    expect(a.opening).toBe(b.opening);
    expect(a.opening).not.toContain("/Users/a/one");
    expect(a.own).toContain("/Users/a/one");
    expect(b.own).toContain("Always run the tests.");
    expect(systemPrompt("/Users/a/one", true, "normal", undefined, true, false, [skill] as never, undefined, "xml")).toBe(
      a.opening + a.own,
    );
  });

  it("is said with a session's first step as the engine was asked to read it ahead", async () => {
    const ahead = await primed(() => primeCode(true, { ...setup, memoryIndex: "" } as never));
    const first = await firstRequest("/tmp/ws", { memoryIndex: "- a note", projectDoc: { name: "README.md", text: "Read me." } });
    const other = await firstRequest("/tmp/other", { memoryIndex: "", projectDoc: undefined });
    expect(ahead?.messages[0].content).toBe(head(first));
    expect(head(other)).toBe(head(first));
    // Asked for the way the step is: thinking and effort write into the prompt.
    expect([ahead?.params.think, ahead?.params.effort]).toEqual([first.params.think, first.params.effort]);
    expect(ahead?.params.prime).toBe(true);
    expect(first.params.prime).toBeUndefined();
  });

  it("follows the tools the session is offered", async () => {
    const with_ = await primed(() => primeCode(true, { ...setup } as never));
    const without = await primed(() => primeCode(true, { ...setup, skills: [] } as never));
    expect(with_?.messages[0].content).toContain("use_skill");
    expect(without?.messages[0].content).not.toContain("use_skill");
  });

  it("is counted in bytes, and an empty one is not sent", async () => {
    expect(utf8Length("中a")).toBe(4);
    expect(await primed(() => primeOpening(" \n", {}))).toBeUndefined();
  });
});
