/** A tool reached for through the shell.
 *
 *  A small model that has just sent three bash calls sends a fourth, with the
 *  next tool's name inside it: `browser_navigate http://localhost:8080` as a
 *  command, or `bash_bg "python3 -m http.server"`. Where that says one thing
 *  only, it is that tool's call. And one that thinks "now browser_navigate"
 *  may write `echo 'Browser opened...'` and take it for done: Qwen3.5 9B did,
 *  three times, and the turn was paused with the page never opened. */
import { ARG_EXAMPLE, NATIVE_TOOL_NAMES, REQUIRED_ARGS, toolSpec } from "./toolRegistry";
import type { AgentToolName, ToolCall } from "./agentLoop";

const NAME = /^\s*([a-z]+(?:_[a-z]+)+)\b/;

/** `"a b"` or `'a b'` whole, or words with nothing in them that is the
 *  shell's; null where there is more to the command than one argument. */
function oneArgument(rest: string, shellText: boolean): string | null {
  const quoted = /^(["'])([\s\S]*)\1$/.exec(rest);
  if (quoted && !quoted[2].includes(quoted[1])) return quoted[2].trim() || null;
  if (shellText) return rest;
  return /["'`$|;<>\n\\]|&&|\s--?\w/.test(rest) || /\s/.test(rest) ? null : rest;
}

/** The call a bash command stands for when it is one of the tools by name,
 *  with its one argument after it or its arguments as JSON. Null for a
 *  program, for a tool that changes a file, and for anything not plain. */
export function toolInShell(command: string): ToolCall | null {
  const m = NAME.exec(command);
  const name = m?.[1] as AgentToolName | undefined;
  if (!m || !name || !NATIVE_TOOL_NAMES.includes(name)) return null;
  const rest = command.slice(m[0].length).trim();
  const need = REQUIRED_ARGS[name] ?? [];
  const json = /^\(?\s*(\{[\s\S]*\})\s*\)?$/.exec(rest);
  if (json) {
    try {
      const args = JSON.parse(json[1]) as Record<string, unknown>;
      return need.every((k) => k.split("|").some((alt) => alt in args)) ? { name, args } : null;
    } catch {
      return null;
    }
  }
  if (!rest || rest === "()") return need.length ? null : { name, args: {} };
  if (need.length !== 1 || (toolSpec(name)?.mutating && name !== "bash_bg")) return null;
  const value = oneArgument(rest, name === "bash_bg");
  if (!value) return null;
  return { name, args: { [need[0].split("|")[0]]: value } };
}

/** A background command without a `&` of its own. With it the shell ends at
 *  once, the job with it, and the server it left runs on with nothing to stop
 *  it by. */
export function notTwice(command: string): string {
  if (/^\s*(?:ba|z|da)?sh\s+-l?c\s/.test(command)) return command.replace(/([^&\s])\s*&\s*(["'])\s*$/, "$1$2");
  return command.replace(/([^&\s])\s*&\s*$/, "$1");
}

/** A command that waits and prints a sentence, and does nothing else. */
export function printsOnly(command: string): boolean {
  const inner = /^\s*(?:ba|z)?sh\s+-l?c\s+(["'])([\s\S]*)\1\s*$/.exec(command)?.[2] ?? command;
  if (/[`>|]|\$\(|(?:^|[^&])&(?:$|[^&])/.test(inner)) return false;
  const parts = inner.split(/&&|;|\n/).map((p) => p.trim()).filter(Boolean);
  return parts.some((p) => /^(?:echo|printf)\s/.test(p)) && parts.every((p) => /^(?:echo|printf|sleep|true|:)(?:\s|$)/.test(p));
}

/** The address of a page of one's own whose source a command fetches to look
 *  through — `curl -s localhost:8080 | grep …` — and null for anything else,
 *  an API's answer among them. */
export function readsPageSource(command: string): string | null {
  const m = /\bcurl\b[^|;&\n]*?(https?:\/\/)?((?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/(?:[^\s"'|;?]*\.html?)?)?)(?:\?[^\s"'|;]*)?["']?\s*(?:2>\S+\s*)?\|\s*(?:e?grep|rg|head|tail|sed|awk|cat|less)\b/.exec(command);
  return m ? `http://${m[2]}` : null;
}

/** The tool a thought ends on, when it is not the one called. */
export function toolMeant(thinking: string, called: string): string | null {
  const names = [...thinking.slice(-400).matchAll(/\b(?:bash|[a-z]+(?:_[a-z]+)+)\b/g)].map((m) => m[0]);
  const last = names.filter((n) => NATIVE_TOOL_NAMES.includes(n as AgentToolName)).slice(-1)[0];
  return last && last !== called ? last : null;
}

/** Example arguments for a tool, with the page at hand where one is. */
export function exampleArgs(name: string, url?: string): string {
  return name === "browser_navigate" && url ? JSON.stringify({ url }) : (ARG_EXAMPLE[name] ?? "{}");
}
