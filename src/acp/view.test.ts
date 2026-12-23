import { describe, expect, it } from "vitest";
import type { ToolCall, ToolStep } from "../lib/agentLoop";
import { TurnView, replay, type Update } from "./view";

const call = (name: string, args: Record<string, unknown>) => ({ name, args }) as unknown as ToolCall;

function watch() {
  const got: Update[] = [];
  const view = new TurnView((u) => got.push(u), "/w", "/home/me");
  const said = (kind: string) =>
    got.filter((u) => u.sessionUpdate === kind).map((u) => [(u.content as { text: string }).text, u.messageId] as [string, string]);
  return { got, view, said };
}

describe("a turn as the editor hears it", () => {
  it("sends what is new of a text, once", () => {
    const { view, said } = watch();
    // The loop reports the thought again with every word of the reply.
    for (const [t, w] of [["Let me", ""], ["Let me see.", ""], ["Let me see.", "It "], ["Let me see.", "It prints"]]) {
      view.thinking(t);
      view.text(w);
    }
    expect(said("agent_thought_chunk").map(([t]) => t)).toEqual(["Let me", " see."]);
    expect(said("agent_message_chunk").map(([t]) => t)).toEqual(["It ", "prints"]);
    expect(new Set(said("agent_message_chunk").map(([, id]) => id)).size).toBe(1);
  });

  it("takes a text cut back at its end up from there, and another as another", () => {
    const { view, said } = watch();
    view.text("Done. \n");
    view.text("Done.");
    view.text("Done. Now");
    view.text("Something else");
    const got = said("agent_message_chunk");
    expect(got.map(([t]) => t).join("|")).toBe("Done. \n| Now|Something else");
    expect(got[1][1]).toBe(got[0][1]);
    expect(got[2][1]).not.toBe(got[0][1]);
  });

  it("asks about a change with the change, on the card already shown for it", () => {
    const { got, view } = watch();
    const live = { id: "s1", call: call("write_file", {}), status: "running", live: { name: "write_file", path: "a.txt", pending: true } } as unknown as ToolStep;
    view.liveStep({ ...live, live: { name: "write_file" } } as unknown as ToolStep);
    expect(got).toHaveLength(0);
    view.liveStep(live);
    view.liveStep(live);
    expect(got).toHaveLength(1);
    const c = call("write_file", { path: "a.txt", content: "hi" });
    const { toolCall } = view.asking(c);
    expect(toolCall).toMatchObject({ toolCallId: "s1", kind: "edit", locations: [{ path: "/w/a.txt" }], content: [{ type: "diff", path: "/w/a.txt", oldText: null, newText: "hi" }] });
    // The step the loop makes of it has the card's own id, or another.
    view.step({ id: "s1", call: c, status: "running" } as ToolStep);
    view.step({ id: "s1", call: c, status: "done", result: "ok", diff: { path: "a.txt", before: "", after: "hi" } } as ToolStep);
    expect(got.map((u) => [u.sessionUpdate, u.toolCallId, u.status])).toEqual([
      ["tool_call", "s1", "pending"],
      ["tool_call_update", "s1", undefined],
      ["tool_call_update", "s1", "in_progress"],
      ["tool_call_update", "s1", "completed"],
    ]);
  });

  it("sends no start of a tag that may yet be taken back", () => {
    const { got, view } = watch();
    for (const t of ["Done", "Done.\n<", "Done.\n</t", "Done.\n</think", "Done."]) view.thinking(t);
    for (const t of ["if a <", "if a <b", "if a <b then"]) view.text(t);
    view.text("if a <b then c<d", true);
    const said = (kind: string) => got.filter((u) => u.sessionUpdate === kind).map((u) => (u.content as { text: string }).text).join("");
    expect(said("agent_thought_chunk").trimEnd()).toBe("Done.");
    expect(said("agent_message_chunk")).toBe("if a <b then c<d");
    expect(new Set(got.map((u) => u.messageId)).size).toBe(2);
  });

  it("goes on from what was streamed where words end as a tag begins", () => {
    const { got, view } = watch();
    view.text("Compare a <b");
    view.aside("Compare a <b");
    expect(got.map((u) => (u.content as { text: string }).text)).toEqual(["Compare a ", "<b"]);
  });

  it("shows no card for a todo list, taken or not", () => {
    const { got, view } = watch();
    for (const status of ["error", "done"]) view.step({ id: status, call: call("update_plan", { todos: [] }), status, said: "First the tests." } as unknown as ToolStep);
    view.step({ id: "q", call: call("ask_user", { question: "?" }), status: "error" } as unknown as ToolStep);
    expect(got.filter((u) => u.sessionUpdate !== "agent_message_chunk")).toEqual([]);
    expect((got[0].content as { text: string }).text).toBe("First the tests.");
  });

  it("shows a change whole before it is allowed, and where in the file it is", () => {
    const { got, view } = watch();
    const c = call("edit_file", { path: "a.txt", old_string: "b", new_string: "B" });
    const whole = { path: "a.txt", before: "a\nb\n", after: "a\nB\n" };
    view.liveStep({ id: "s1", call: c, status: "running", live: { name: "edit_file", path: "a.txt", pending: true } } as unknown as ToolStep);
    const { toolCall } = view.asking(c, whole);
    const at = [{ path: "/w/a.txt", line: 2 }];
    expect(toolCall).toMatchObject({ toolCallId: "s1", locations: at, content: [{ type: "diff", path: "/w/a.txt", oldText: whole.before, newText: whole.after }] });
    view.step({ id: "s1", call: c, status: "running" } as ToolStep);
    view.step({ id: "s1", call: c, status: "done", result: "ok", diff: whole } as ToolStep);
    expect(got.map((u) => u.locations)).toEqual([[{ path: "/w/a.txt" }], at, at, at]);
  });

  it("keeps one card for a command that was asked about first", () => {
    const { got, view } = watch();
    const c = call("bash", { command: "npm test" });
    const { id } = view.asking(c);
    view.step({ id: "other", call: c, status: "running" } as ToolStep);
    view.step({ id: "other", call: c, status: "denied", result: "no" } as ToolStep);
    expect(new Set(got.map((u) => u.toolCallId))).toEqual(new Set([id]));
    expect(got[got.length - 1]).toMatchObject({ status: "failed" });
  });

  it("closes what is open when the turn ends, and says nothing after", () => {
    const { got, view } = watch();
    view.step({ id: "a", call: call("bash", { command: "sleep 9" }), status: "running" } as ToolStep);
    view.end();
    expect(got[got.length - 1]).toMatchObject({ toolCallId: "a", status: "failed" });
    const n = got.length;
    view.text("late");
    view.step({ id: "a", call: call("bash", {}), status: "done" } as ToolStep);
    expect(got).toHaveLength(n);
  });

  it("says the words that came with a call before it, unless they were streamed", () => {
    const { got, view } = watch();
    view.text("Reading it.");
    view.step({ id: "a", call: call("read_file", { path: "x" }), status: "running", said: "Reading it." } as ToolStep);
    view.step({ id: "b", call: call("read_file", { path: "y" }), status: "running", said: "And the other." } as ToolStep);
    expect(got.map((u) => u.sessionUpdate)).toEqual(["agent_message_chunk", "tool_call", "agent_message_chunk", "tool_call"]);
  });

  it("shows a kept session again in its order", () => {
    const got: Update[] = [];
    replay(
      [
        { role: "user", text: "look", steps: [] },
        {
          role: "assistant",
          text: "Two lines.",
          thinking: "so",
          steps: [{ id: "a", call: call("read_file", { path: "x" }), status: "done", thinking: "first", said: "I'll look.", result: "1\n2" } as ToolStep],
        },
      ],
      (u) => got.push(u),
      "/w",
    );
    expect(got.map((u) => u.sessionUpdate)).toEqual([
      "user_message_chunk",
      "agent_thought_chunk",
      "agent_message_chunk",
      "tool_call",
      "agent_thought_chunk",
      "agent_message_chunk",
    ]);
    expect(got[3]).toMatchObject({ status: "completed", content: [{ type: "content" }] });
  });
});
