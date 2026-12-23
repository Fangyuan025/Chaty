/** A turn as the editor hears of it. The loop reports each reply as far as it
 *  has come, whole, and a step each time it changes; the editor is sent what
 *  is new. */

import type { PlanItem, ToolCall, ToolStep } from "../lib/agentLoop";
import { diffContent, kindOf, lineOf, mcpOf, pathsOf, proposed, rawInput, resultOf, titleOf, type Content, type Diff } from "./calls";

export type Update = Record<string, unknown> & { sessionUpdate: string };

const uid = () => Math.random().toString(36).slice(2, 12);

/** The start of a tag at the end of text still being written: `</t` of a
 *  thought's end, `<tool` of a call. It is taken back once the tag is whole,
 *  and what has been sent cannot be. */
const HALF_TAG = /<[/|｜]?[\w|｜▁:=.-]{0,40}$/;

/** One stretch of text being written: what of it has been sent. */
class Stretch {
  private sent = "";
  private id = "";

  constructor(
    private kind: "agent_message_chunk" | "agent_thought_chunk",
    private send: (u: Update) => void,
  ) {}

  /** The text as it now stands; `whole` when no more of it comes. */
  show(text: string, whole = false): void {
    const full = whole ? text : text.replace(HALF_TAG, "");
    let from = 0;
    if (this.sent) {
      if (full.startsWith(this.sent)) from = this.sent.length;
      else if (this.sent.startsWith(full)) return;
      // The end was trimmed, or taken back, and it goes on from there.
      else if (full.startsWith(this.sent.trimEnd())) from = this.sent.trimEnd().length;
      // Another text altogether.
      else this.end();
    }
    const more = full.slice(from);
    if (!more || (!this.sent && !more.trim())) return;
    this.id ||= uid();
    this.sent = full;
    this.send({ sessionUpdate: this.kind, messageId: this.id, content: { type: "text", text: more } });
  }

  /** Whether `text` is what has been sent, or in it. */
  said(text: string): boolean {
    return this.sent.includes(text.trim());
  }

  end(): void {
    this.sent = "";
    this.id = "";
  }
}

export class TurnView {
  private thought: Stretch;
  private words: Stretch;
  private seen = new Set<string>();
  private open = new Map<string, ToolCall>();
  private ids = new WeakMap<object, string>();
  private live: { id: string; name: string; path: string } | null = null;
  private fullDiffs = new Map<string, NonNullable<ToolStep["diff"]>>();
  /** Where the change a call makes begins. */
  private lines = new Map<string, number>();
  private closed = false;
  private out: (u: Update) => void;

  constructor(
    send: (u: Update) => void,
    private cwd: string,
    private home?: string,
  ) {
    this.out = (u) => {
      if (!this.closed) send(u);
    };
    this.thought = new Stretch("agent_thought_chunk", this.out);
    this.words = new Stretch("agent_message_chunk", this.out);
  }

  thinking(full: string): void {
    this.thought.show(full);
  }

  text(full: string, whole = false): void {
    this.words.show(full, whole);
  }

  /** Words that came with a call: streamed already, or not at all. */
  aside(text: string | undefined): void {
    if (text?.trim() && !this.words.said(text)) this.words.show(text, true);
    this.words.end();
    this.thought.end();
  }

  liveStep(step: ToolStep): void {
    const path = step.live?.path;
    if (!path || this.seen.has(step.id)) return;
    this.live = { id: step.id, name: step.call.name, path };
    this.aside(step.said);
    this.announce(step.id, { ...step.call, args: { ...step.call.args, path } } as ToolCall, "pending");
  }

  liveStepGone(id: string): void {
    if (this.live?.id === id) this.live = null;
    this.settle(id, "failed");
  }

  /** The call `call` is about to be asked about: its id, announced. */
  asking(call: ToolCall, whole?: Diff): { id: string; toolCall: Record<string, unknown> } {
    const live = this.live && (this.live.name === call.name || kindOf(call.name) === "edit") ? this.live.id : null;
    const id = this.ids.get(call) ?? live ?? uid();
    this.ids.set(call, id);
    const content = whole ? [diffContent(whole, this.cwd, this.home)] : proposed(call, this.cwd, this.home);
    // T3 Code draws a waiting call anew only when what it shows by its name
    // changes: where the change begins does.
    if (whole) this.lines.set(id, lineOf(whole));
    const shape = this.shape(call, id);
    if (this.seen.has(id)) this.out({ sessionUpdate: "tool_call_update", toolCallId: id, ...shape, content });
    else this.announce(id, call, "pending", content);
    return { id, toolCall: { toolCallId: id, status: "pending", ...shape, content } };
  }

  step(step: ToolStep): void {
    const id = this.ids.get(step.call) ?? step.id;
    this.ids.set(step.call, id);
    if (this.live?.id === id) this.live = null;
    // A plan is shown as one. That the model was told not to make one now, or
    // to ask nothing, is between the loop and the model.
    if (step.call.name === "update_plan" || (step.call.name === "ask_user" && step.status === "error")) {
      this.aside(step.said);
      return;
    }
    const status = step.status === "running" ? "in_progress" : step.status === "done" ? "completed" : "failed";
    const changed = status === "completed" ? (this.fullDiffs.get(step.id) ?? step.diff) : undefined;
    if (changed) this.lines.set(id, lineOf(changed));
    const content = status === "in_progress" ? undefined : resultOf(step, this.fullDiffs.get(step.id), this.cwd, this.home);
    if (!this.seen.has(id)) {
      this.aside(step.said);
      this.announce(id, step.call, status, content);
    } else {
      this.words.end();
      this.thought.end();
      this.out({
        sessionUpdate: "tool_call_update",
        toolCallId: id,
        status,
        ...(status === "in_progress" || changed ? this.shape(step.call, id) : {}),
        ...(content ? { content } : {}),
      });
    }
    if (status === "in_progress") this.open.set(id, step.call);
    else {
      this.open.delete(id);
      this.fullDiffs.delete(step.id);
    }
  }

  stepDiff(stepId: string, diff: NonNullable<ToolStep["diff"]>): void {
    this.fullDiffs.set(stepId, diff);
  }

  plan(todos: PlanItem[]): void {
    this.out({
      sessionUpdate: "plan",
      entries: todos.map((t) => ({ content: t.content, priority: "medium", status: t.status === "done" ? "completed" : t.status })),
    });
  }

  /** A row that is not a call of the model's: a model loading, a question. */
  row(id: string, title: string, status: "in_progress" | "completed" | "failed", extra: Record<string, unknown> = {}): void {
    const first = !this.seen.has(id);
    this.seen.add(id);
    if (status === "in_progress") this.open.set(id, { name: "", args: {} } as unknown as ToolCall);
    else this.open.delete(id);
    this.out({ sessionUpdate: first ? "tool_call" : "tool_call_update", toolCallId: id, title, kind: "other", status, ...extra });
  }

  send(u: Update): void {
    this.out(u);
  }

  /** The turn is over: nothing is left open, and nothing more is said. */
  end(): void {
    for (const id of [...this.open.keys()]) this.settle(id, "failed");
    this.closed = true;
  }

  private settle(id: string, status: "failed"): void {
    if (!this.open.delete(id)) return;
    this.out({ sessionUpdate: "tool_call_update", toolCallId: id, status });
  }

  private shape(call: ToolCall, id: string): Record<string, unknown> {
    const line = this.lines.get(id);
    const paths = pathsOf(call, this.cwd, this.home);
    const mcp = mcpOf(call.name);
    return {
      title: titleOf(call),
      kind: kindOf(call.name),
      locations: paths.map((path) => ({ path, ...(line ? { line } : {}) })),
      rawInput: mcp
        ? { ...mcp, arguments: call.args }
        : rawInput(call, this.cwd, this.home),
      ...(mcp ? { _meta: { is_mcp_tool_call: true } } : {}),
    };
  }

  private announce(id: string, call: ToolCall, status: string, content?: Content[]): void {
    this.seen.add(id);
    this.open.set(id, call);
    this.words.end();
    this.thought.end();
    this.out({ sessionUpdate: "tool_call", toolCallId: id, status, ...this.shape(call, id), ...(content ? { content } : {}) });
  }
}

/** A kept session as the editor is shown it when it is opened again. */
export function replay(
  msgs: { role: "user" | "assistant"; text: string; thinking?: string; steps: ToolStep[]; plan?: PlanItem[] }[],
  send: (u: Update) => void,
  cwd: string,
  home?: string,
): void {
  for (const m of msgs) {
    if (m.role === "user") {
      if (m.text) send({ sessionUpdate: "user_message_chunk", messageId: uid(), content: { type: "text", text: m.text } });
      continue;
    }
    const view = new TurnView(send, cwd, home);
    for (const s of m.steps) {
      if (s.live?.pending) continue;
      if (s.thinking) view.thinking(s.thinking);
      view.step(s.status === "running" ? { ...s, status: "error" } : s);
    }
    if (m.plan?.length) view.plan(m.plan);
    if (m.thinking) view.thinking(m.thinking);
    view.text(m.text);
    view.end();
  }
}
