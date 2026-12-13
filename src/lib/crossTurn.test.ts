import { describe, expect, test } from "vitest";

(globalThis as Record<string, unknown>).window = globalThis;
const { mockIPC } = await import("@tauri-apps/api/mocks");
mockIPC(() => Promise.resolve(null));
const { replayableTail, storeAssistantTurn, markOf, rewound } = await import("./agentLoop");

type Tail = NonNullable<Parameters<typeof replayableTail>[0][number]["prompt"]>;
type Msg = { role: string; prompt?: Tail };
const tail = (n: number): Tail =>
  Array.from({ length: n }, (_, i) => ({ role: "user" as const, content: `m${i}` }));

describe("a turn continues from what the last one actually sent", () => {
  test("the newest recorded tail is replayed", () => {
    const t = tail(6);
    const msgs: Msg[] = [{ role: "user" }, { role: "assistant", prompt: t }];
    expect(replayableTail(msgs)).toBe(t);
  });

  test("only the newest — an older turn's record is behind", () => {
    const old = tail(2);
    const fresh = tail(9);
    const msgs: Msg[] = [
      { role: "user" },
      { role: "assistant", prompt: old },
      { role: "user" },
      { role: "assistant", prompt: fresh },
    ];
    expect(replayableTail(msgs)).toBe(fresh);
  });

  test("a user message after the record means the record is stale", () => {
    // Cannot normally happen — a turn answering that message would record its
    // own tail — so seeing it means something rewrote the conversation.
    const msgs: Msg[] = [{ role: "assistant", prompt: tail(4) }, { role: "user" }];
    expect(replayableTail(msgs)).toBeNull();
  });

  test("locally injected assistant text after it is harmless", () => {
    // /help appends an assistant bubble the model never produced.
    const t = tail(4);
    const msgs: Msg[] = [{ role: "assistant", prompt: t }, { role: "assistant" }];
    expect(replayableTail(msgs)).toBe(t);
  });

  test("a conversation with no record falls back", () => {
    expect(replayableTail([{ role: "user" }, { role: "assistant" }])).toBeNull();
    expect(replayableTail([])).toBeNull();
  });

  test("an empty record is not a record", () => {
    expect(replayableTail([{ role: "assistant", prompt: [] }])).toBeNull();
  });
});

describe("a stored turn reproduces what the model generated", () => {
  test("the tool-call closer trimmed by the stop sequence is put back", () => {
    const msgs: { role: string; content: string; reasoning_content?: string }[] = [];
    // What the app receives: generation stopped AT `</tool_call>`, so the
    // closer is not in the text even though the model produced it.
    storeAssistantTurn(msgs as never, '<think>\nplan\n</think>\n\n<tool_call>{"name":"ls"}', false);
    expect(msgs[0].content.endsWith("</tool_call>")).toBe(true);
  });

  test("a turn that already closes its call is left alone", () => {
    const msgs: { role: string; content: string }[] = [];
    const turn = '<tool_call>{"name":"ls"}</tool_call>';
    storeAssistantTurn(msgs as never, turn, false);
    expect(msgs[0].content).toBe(turn);
  });

  test("prose with no call is untouched", () => {
    const msgs: { role: string; content: string }[] = [];
    storeAssistantTurn(msgs as never, "all done", false);
    expect(msgs[0].content).toBe("all done");
  });
});

describe("a rewind goes on from the turn before, as an edited question does", () => {
  type M = { id: string; role: string; prompt?: Tail; mark?: ReturnType<typeof markOf> };
  const msg = (role: string, content: string) => ({ role: role as "user", content });
  // Three turns, each extending the last; only the newest keeps its tail.
  const t1 = [msg("user", "q1"), msg("assistant", "call"), msg("user", "result"), msg("assistant", "a1")];
  const t2 = [...t1, msg("user", "q2"), msg("assistant", "a2")];
  const t3 = [...t2, msg("user", "q3"), msg("assistant", "a3")];
  const session = (newest: Tail = t3): M[] => [
    { id: "u1", role: "user" },
    { id: "a1", role: "assistant", mark: markOf(t1) },
    { id: "u2", role: "user" },
    { id: "a2", role: "assistant", mark: markOf(t2) },
    { id: "u3", role: "user" },
    { id: "a3", role: "assistant", mark: markOf(t3), prompt: newest },
  ];

  test("rewinding the last question gives the turn before its tail back", () => {
    const next = rewound(session(), 4);
    expect(next.map((m) => m.id)).toEqual(["u1", "a1", "u2", "a2"]);
    expect(replayableTail(next)).toEqual(t2);
  });

  test("rewinding further back finds that turn's tail too", () => {
    expect(replayableTail(rewound(session(), 2))).toEqual(t1);
  });

  test("rewinding to the first question leaves nothing to replay", () => {
    expect(rewound(session(), 0)).toEqual([]);
  });

  test("a newest tail that no longer begins with it is not cut from", () => {
    // Compaction rewrote an earlier result: what the turn before sent is gone.
    const compacted = [msg("user", "q1"), msg("assistant", "call"), msg("user", "(elided)"), ...t3.slice(3)];
    const next = rewound(session(compacted), 4);
    expect(next.map((m) => m.id)).toEqual(["u1", "a1", "u2", "a2"]);
    expect(replayableTail(next)).toBeNull();
  });

  test("a session saved before turns were marked rewinds as it did", () => {
    const old = session().map(({ mark: _m, ...m }) => m);
    expect(replayableTail(rewound(old, 4))).toBeNull();
  });

  test("the mark tells apart what the role, the reasoning or an image changes", () => {
    const base = markOf([msg("user", "x")]);
    expect(markOf([msg("assistant", "x")]).sig).not.toBe(base.sig);
    expect(markOf([{ ...msg("user", "x"), reasoning_content: "r" }]).sig).not.toBe(base.sig);
    expect(markOf([{ ...msg("user", "x"), images: ["/a.png"] }]).sig).not.toBe(base.sig);
    expect(markOf([msg("user", "ab"), msg("user", "c")]).sig).not.toBe(markOf([msg("user", "a"), msg("user", "bc")]).sig);
    expect(markOf([msg("user", "x")])).toEqual(base);
  });
});
