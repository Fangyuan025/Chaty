/** A file call given a folder is answered with what is in it. */
import { afterEach, expect, it } from "vitest";

const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0,
};
g.navigator ??= { userAgent: "chaty-test" };

const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");
const { runAgentTurn } = await import("./agentLoop");
afterEach(() => clearMocks());

async function turn(first: string) {
  const script = [`<tool_call>${first}</tool_call>`, "All there."];
  const prompts: string[] = [];
  const steps = new Map<string, { status: string }>();
  mockIPC(async (cmd, args) => {
    if (cmd === "generate") {
      const a = args as { request: { messages: { content: string }[] }; onEvent: { onmessage?: (e: unknown) => void } };
      prompts.push(a.request.messages[a.request.messages.length - 1].content);
      a.onEvent.onmessage?.({ type: "token", text: script.shift() ?? "Done." });
      a.onEvent.onmessage?.({ type: "done", stats: { completionTokens: 1, tokensPerSecond: 50, promptTokens: 10 } });
      return null;
    }
    if (cmd === "agent_read_file" || cmd === "agent_outline") {
      const { path } = args as { path: string };
      throw path === "src" ? "that's a directory — use list_dir" : "read failed: no such file or folder";
    }
    if (cmd === "agent_list_dir") return [{ name: "lib", isDir: true, size: 0 }, { name: "app.ts", isDir: false, size: 10 }];
    return null;
  });
  await runAgentTurn(
    "look around", [], "/tmp/ws", "en",
    { thinkMode: "off", maxSteps: 4, temperature: 0.2, signal: { cancelled: false }, approve: async () => true, approveDir: async () => false, approveSudo: async () => ({ ok: false }) } as never,
    { onThinking: () => {}, onAssistantText: () => {}, onStep: (s) => steps.set(s.id, s as never), onFinal: () => {}, onError: (m) => { throw new Error(m); } },
  );
  return { back: prompts[1], step: [...steps.values()][0] };
}

for (const name of ["read_file", "outline"]) {
  it(`${name} of a folder lists it`, async () => {
    const { back, step } = await turn(`{"name":"${name}","arguments":{"path":"src"}}`);
    expect(back).toContain("src is a folder. In it:\nlib/\napp.ts");
    expect(step.status).toBe("done");
  });
}

it("what is not there is still an error", async () => {
  const { back, step } = await turn(`{"name":"read_file","arguments":{"path":"nothing.ts"}}`);
  expect(back).toContain("no such file or folder");
  expect(step.status).toBe("error");
});
