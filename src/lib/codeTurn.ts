/** A Code turn's parts that do not depend on the window: what a session keeps
 *  of its messages, how a call reads in a line, what a turn's prompt opens
 *  with. Code mode (CodeMode.tsx) and an editor's session (src/acp) both run
 *  on these. */

import { argEdits, argPath, type PlanItem, type TailMark, type ThinkMode, type ToolCall, type ToolStep } from "./agentLoop";
import { agentGlob, agentReadFile, type ChatMessage } from "./ipc";
import type { TurnChange } from "./turnChanges";

export interface CodeMsg {
  id: string;
  role: "user" | "assistant";
  text: string;
  /** Attached image paths (vision models) shown in the user bubble. */
  images?: string[];
  /** All attachments (docs + images) shown as chips in the user bubble. */
  attachments?: { name: string; kind: string; path?: string }[];
  /** The exact message tail the turn ended with, as the model saw it — kept so
   *  the NEXT turn continues from it verbatim. Only the newest assistant turn
   *  holds one; older turns drop it, since only the tail is ever replayed. */
  prompt?: ChatMessage[];
  /** Where that tail ended, kept by every assistant turn: a rewind finds the
   *  turn's tail again at the head of the newest one by it. */
  mark?: TailMark;
  /** Reasoning shown before the final answer (collapsible). */
  thinking?: string;
  /** Live reasoning streaming for the in-flight step. */
  liveThinking?: string;
  steps: ToolStep[];
  /** The agent's current task plan (todo list), updated in place. */
  plan?: PlanItem[];
  /** Words the model said with a call that has no step card (update_plan),
   *  after how many steps — kept for the session's trace. */
  said?: { after: number; text: string }[];
  /** Sent in plan mode: its answer is a plan to carry out or keep working on. */
  planned?: boolean;
  /** Context was auto-compacted during this turn. */
  compacted?: boolean;
  /** The turn paused at the step limit (offer a Continue button). */
  paused?: boolean;
  /** Checkpoint opened before this user message's turn — enables rewind. */
  checkpointId?: number;
  /** Assistant turns: every file the turn changed (the card under its answer). */
  changes?: TurnChange[];
  /** The checkpoint those changes are undone through, while the app holds it. */
  changesCp?: number;
}

/** thinkMode → the native rung it maps onto, for a model whose ladder happens
 *  to carry those names. Only a starting point now: a model with its own
 *  ladder shows that ladder, however many rungs it has. */
export const EFFORT_OF: Partial<Record<ThinkMode, string>> = {
  low: "low",
  normal: "medium",
  deep: "xhigh",
};

/** The rung a turn runs at on the model's own ladder: the one picked while
 *  this model still offers it, otherwise what Chaty's intensity maps onto,
 *  otherwise the ladder's second. */
export function rungOf(levels: string[], picked: string, think: ThinkMode): string {
  if (levels.includes(picked)) return picked;
  const mapped = EFFORT_OF[think];
  if (mapped && levels.includes(mapped)) return mapped;
  return levels[Math.min(1, levels.length - 1)] ?? "";
}

/** One line on what a call does, for its card. */
export function toolSummary(call: ToolCall): string {
  const a = call.args as Record<string, string>;
  // Tools that exist only at runtime (history, skills, MCP) aren't in the
  // native name union, so they are named before the switch.
  if ((call.name as string) === "search_history") {
    return `history? ${a.query ?? a.session ?? ""}`;
  }
  if ((call.name as string) === "read_history") {
    if (a.step) return `history step ${a.step}`;
    return a.turn ? `history #${a.turn}` : "history (whole session)";
  }
  switch (call.name) {
    case "read_file":
      return `read ${argPath(call.args) || "?"}`;
    case "multi_read": {
      // Named as the model wrote it — the tool takes the list under any of
      // these, so the card must read them all too.
      const raw = call.args.paths ?? call.args.files ?? call.args.path;
      const paths = (Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(/\s*,\s*/) : [])
        .map((p) => p.trim())
        .filter(Boolean);
      // Counted, the way multi_edit counts its edits: several files have no
      // one name to show.
      return paths.length > 1 ? `read ×${paths.length}` : `read ${paths[0] ?? "?"}`;
    }
    case "write_file":
      return `write ${argPath(call.args) || "?"}`;
    case "edit_file":
    case "multi_edit": {
      const n = argEdits(call.args).length;
      const p = argPath(call.args) || "?";
      return n > 1 ? `edit ×${n} ${p}` : `edit ${p}`;
    }
    case "outline":
      return `outline ${argPath(call.args) || "?"}`;
    case "list_dir":
      // NOT "ls" — that read as a successful shell `ls` on Windows (where
      // cmd.exe has no ls) and sent users chasing a phantom bug.
      return `list ${a.path ?? "."}`;
    case "glob":
      return `glob ${a.pattern ?? ""}`;
    case "grep":
      return `grep ${a.pattern ?? ""}`;
    case "search_files":
      return `find ${a.query ?? ""}`;
    case "understand_repo":
      return "understand repo";
    case "validate_change":
      return `validate ${Array.isArray(call.args.files) ? (call.args.files as string[]).join(" ") : "changes"}`;
    case "search_code":
      return `code? ${a.query ?? ""}`;
    case "search_docs":
      return `docs? ${a.query ?? ""}`;
    case "bash":
      return `$ ${a.command ?? ""}`;
    case "bash_bg":
      return `bg $ ${a.command ?? ""}`;
    case "bg_output":
      return `bg output #${a.id ?? "?"}`;
    case "bg_input": {
      const keys = Array.isArray(call.args.keys) ? (call.args.keys as unknown[]).map(String) : [];
      const typed = a.text ? ` ${a.text}` : "";
      return `input #${a.id ?? "?"}${typed}${keys.length ? ` [${keys.join(" ")}]` : ""}`;
    }
    case "bg_kill":
      return `bg kill #${a.id ?? "?"}`;
    case "web_search":
      return a.site ? `search ${a.site}: ${a.query ?? ""}` : `search ${a.query ?? ""}`;
    case "web_fetch":
      return `fetch ${a.url ?? ""}`;
    case "web_download":
      return `download → ${argPath(call.args) || a.path || "?"}`;
    case "ask_user":
      return a.question ?? "ask user";
    case "view_image":
      return `view ${argPath(call.args) || a.path || "image"}`;
    case "browser_navigate":
      return `open ${a.url ?? ""}`;
    case "browser_screenshot":
      return "screenshot";
    case "browser_snapshot":
      return "snapshot";
    case "browser_scroll":
      return `scroll ${(a.to as string) ?? (a.by ? a.by + "px" : "")}`;
    case "browser_close":
      return "close browser";
    case "browser_console":
      return "console";
    case "browser_read":
      return "read page";
    case "browser_click":
      return `click ${a.text ?? a.selector ?? ""}`;
    case "browser_type":
      return `type → ${a.label ?? a.selector ?? ""}`;
    case "browser_eval":
      return `eval ${(a.expression ?? "").slice(0, 40)}`;
    case "browser_tabs":
      return `tabs ${a.action ?? "list"}${a.index != null ? ` ${a.index}` : ""}`;
    default:
      return call.name;
  }
}

/** "Always allow" grant key for a call: a two-token command prefix for shells
 *  (`npm test`, `cargo build`), the tool name for file edits. */
export function allowKeyFor(call: ToolCall): string {
  if (call.name === "bash" || call.name === "bash_bg") {
    const cmd = String((call.args as Record<string, unknown>).command ?? "").trim();
    return `cmd:${cmd.split(/\s+/).slice(0, 2).join(" ")}`;
  }
  return `tool:${call.name}`;
}

/** The conversation as a turn is given it when no transcript of the last one
 *  can be replayed: what was said, and which tools ran. */
export function historyOf(msgs: Pick<CodeMsg, "role" | "text" | "steps">[], lang: "zh" | "en"): ChatMessage[] {
  return msgs.map((m) => {
    if (m.role !== "assistant" || m.steps.length === 0) return { role: m.role, content: m.text };
    const done = m.steps
      .filter((s) => s.status === "done")
      .map((s) => toolSummary(s.call))
      .join("; ");
    const prefix = done ? (lang === "zh" ? `(已执行:${done})\n` : `(tools run: ${done})\n`) : "";
    return { role: m.role, content: prefix + m.text };
  });
}

/** Project guide auto-load: AGENTS.md (the emerging standard) > PROJECT.md
 *  (what /init writes) > CLAUDE.md > Cursor/Copilot rule files, so projects
 *  configured for other agents work here unchanged. Re-read each turn —
 *  /init may have just written it. Capped so it can't crowd the context. */
export async function loadProjectDoc(): Promise<{ name: string; text: string } | undefined> {
  // read_file may be in hashline-anchor mode — rule text must go into the
  // system prompt clean, not with "12:abc→" prefixes.
  const deanchor = (s: string) => s.replace(/^\d+:[a-z]{2,4}→/gm, "");
  for (const name of [
    "AGENTS.md",
    "PROJECT.md",
    "CLAUDE.md",
    ".cursorrules",
    ".github/copilot-instructions.md",
  ]) {
    try {
      const text = deanchor(await agentReadFile(name));
      if (text.trim()) return { name, text: text.slice(0, 6000) };
    } catch {
      /* try the next candidate */
    }
  }
  try {
    // Cursor's split rules: concatenate the first few .mdc files.
    const files = (await agentGlob(".cursor/rules/*.mdc")).filter((f) => f.endsWith(".mdc")).slice(0, 3);
    const parts: string[] = [];
    for (const f of files) {
      try {
        parts.push(deanchor(await agentReadFile(f)));
      } catch {
        /* skip unreadable rule */
      }
    }
    const text = parts.join("\n\n").trim();
    if (text) return { name: ".cursor/rules", text: text.slice(0, 6000) };
  } catch {
    /* no cursor rules */
  }
  return undefined;
}
