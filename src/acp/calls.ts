/** A tool call as an editor shows it: its kind, its title, the files it is
 *  about and what it did. */

import { argContent, argEdits, argNew, argOld, argPath, type ToolCall, type ToolStep } from "../lib/agentLoop";
import { toolSummary } from "../lib/codeTurn";
import { activeMcpTools } from "../lib/mcp";

export type Kind = "read" | "edit" | "search" | "execute" | "fetch" | "other";

const KINDS: Record<string, Kind> = {
  read_file: "read", multi_read: "read", outline: "read", list_dir: "read", view_image: "read",
  read_history: "read", bg_output: "read", use_skill: "read", recall: "read",
  glob: "search", grep: "search", search_files: "search", search_code: "search", search_docs: "search",
  search_history: "search", understand_repo: "search",
  write_file: "edit", edit_file: "edit", multi_edit: "edit", edit_lines: "edit",
  bash: "execute", bash_bg: "execute", bg_input: "execute", bg_kill: "execute", validate_change: "execute",
  web_search: "fetch", web_fetch: "fetch", web_download: "fetch",
};

export function kindOf(name: string): Kind {
  return KINDS[name] ?? (name.startsWith("browser_") ? "fetch" : "other");
}

/** `p` as the editor can open it: from the root of the disk. */
export function absolute(p: string, cwd: string, home?: string): string {
  if (/^([\\/]|[A-Za-z]:[\\/])/.test(p)) return p;
  if (home && /^~(?=[\\/]|$)/.test(p)) return home.replace(/[\\/]$/, "") + p.slice(1);
  const win = /^[A-Za-z]:\\/.test(cwd);
  const parts = cwd.replace(/[\\/]+$/, "").split(/[\\/]/);
  for (const seg of p.split(/[\\/]/)) {
    if (seg === "" || seg === ".") continue;
    if (seg === ".." && parts.length > 1) parts.pop();
    else parts.push(seg);
  }
  return parts.join(win ? "\\" : "/") || "/";
}

/** The files a call is about. */
export function pathsOf(call: ToolCall, cwd: string, home?: string): string[] {
  const a = call.args as Record<string, unknown>;
  const raw = (call.name as string) === "multi_read" ? (a.paths ?? a.files ?? a.path) : argPath(call.args) || a.path;
  const list = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split((call.name as string) === "multi_read" ? /\s*,\s*/ : /$^/) : [];
  return [...new Set(list.map((p) => p.trim()).filter(Boolean))].slice(0, 32).map((p) => absolute(p, cwd, home));
}

const VERBS: Record<string, string> = {
  write_file: "Write", edit_file: "Edit", multi_edit: "Edit", edit_lines: "Edit", read_file: "Read",
  outline: "Outline", list_dir: "List", view_image: "View",
};

/** The server and tool of a call to an MCP server the editor gave. */
export function mcpOf(name: string): { server: string; tool: string } | null {
  if (!activeMcpTools().includes(name)) return null;
  const at = name.indexOf("__");
  return { server: name.slice(0, at), tool: name.slice(at + 2) };
}

export function titleOf(call: ToolCall): string {
  const name = call.name as string;
  if (mcpOf(name)) return `mcp__${name}`;
  const a = call.args as Record<string, unknown>;
  if (name === "bash" || name === "bash_bg") return String(a.command ?? "").trim() || name;
  if (VERBS[name]) return `${VERBS[name]} ${argPath(call.args) || a.path || (name === "list_dir" ? "." : "")}`.trim();
  if (name.startsWith("search_") && name !== "search_files") return `Search ${String(a.query ?? "")}`.trim();
  const said = toolSummary(call);
  return said.charAt(0).toUpperCase() + said.slice(1);
}

const LONG = 2000;

/** The arguments, without the file bodies the diff shows. */
export function rawInput(call: ToolCall, cwd: string, home?: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(call.args as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v.length > LONG && k !== "command" ? `${v.slice(0, LONG)}…` : v;
    else if ((JSON.stringify(v) ?? "").length <= LONG) out[k] = v;
  }
  // An editor that checks where a change goes reads it here too.
  if (kindOf(call.name) === "edit") {
    const [path] = pathsOf(call, cwd, home);
    if (path) out.path = path;
  }
  return out;
}

export interface Diff {
  path: string;
  before: string;
  after: string;
  created?: boolean;
}

export type Content = Record<string, unknown>;

export const textContent = (text: string): Content => ({ type: "content", content: { type: "text", text } });

export const diffContent = (d: Diff, cwd: string, home?: string): Content => ({
  type: "diff",
  path: absolute(d.path, cwd, home),
  oldText: d.created || d.before === "" ? null : d.before,
  newText: d.after,
});

/** What a file change is about to do, for the question of whether it may. */
export function proposed(call: ToolCall, cwd: string, home?: string): Content[] {
  const path = argPath(call.args);
  if (!path || kindOf(call.name) !== "edit") return [];
  if ((call.name as string) === "write_file") return [diffContent({ path, before: "", after: argContent(call.args) }, cwd, home)];
  const edits = argEdits(call.args);
  const one = { old_string: argOld(call.args), new_string: argNew(call.args) };
  return (edits.length ? edits : one.old_string || one.new_string ? [one] : [])
    .map((e) => diffContent({ path, before: e.old_string, after: e.new_string }, cwd, home));
}

/** The command a change to a file runs, for working it out beforehand. */
export function changeOf(call: ToolCall): { cmd: string; args: Record<string, unknown> } | null {
  const path = argPath(call.args);
  if (!path) return null;
  const edits = argEdits(call.args);
  switch (call.name as string) {
    case "write_file":
      return { cmd: "agent_write_file", args: { path, content: argContent(call.args) } };
    case "edit_file":
    case "multi_edit":
      return edits.length
        ? { cmd: "agent_multi_edit", args: { path, edits } }
        : { cmd: "agent_edit_file", args: { path, old_string: argOld(call.args), new_string: argNew(call.args), replace_all: call.args.replace_all === true } };
    case "edit_lines":
      return { cmd: "agent_edit_lines", args: { path, edits: call.args.edits ?? null } };
    default:
      return null;
  }
}

/** The first line a change touches, from 1. */
export function lineOf(d: Diff): number {
  const a = d.before.split("\n");
  const b = d.after.split("\n");
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return Math.min(i, Math.max(0, b.length - 1)) + 1;
}

/** What a finished step has to show. */
export function resultOf(step: ToolStep, full: ToolStep["diff"] | undefined, cwd: string, home?: string): Content[] {
  const diff = full ?? step.diff;
  if (diff && step.status === "done") return [diffContent(diff, cwd, home)];
  return step.result ? [textContent(step.result)] : [];
}
