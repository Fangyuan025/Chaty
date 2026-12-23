// MCP bridge (2.0 M1): server configs live in localStorage like every other
// setting; the Rust side owns processes and wire protocol. This module turns
// a connected server's tools into ToolSpecs the agent can call — with docs
// SYNTHESIZED LEAN: community MCP schemas run thousands of tokens, which is
// exactly how 19K-token system prompts stop fitting small models. Every MCP
// tool registers untrusted (results are external content) and, unless the
// user marks the server trusted, mutating (each call rides the approval UI).

import { invoke } from "@tauri-apps/api/core";
import { registerTool, unregisterTool, type ToolSpec } from "./toolRegistry";
import { callFormat, renderCall } from "./callFormat";

export interface McpTransportCfg {
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

export interface McpServerCfg extends McpTransportCfg {
  /** Short alias; prefixes tool names (`gh__search_issues`). */
  name: string;
  enabled: boolean;
  /** Trusted servers skip per-call approval (user opt-in, off by default). */
  trusted?: boolean;
}

export interface McpToolInfo {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

const LS_KEY = "chaty.mcpServers";
/** A server with more tools than this goes deferred: one index line in the
 *  prompt instead of N doc lines — the context budget stays fixed no matter
 *  how many tools a server brings. */
const CORE_TIER_MAX_TOOLS = 8;

export function loadMcpServers(): McpServerCfg[] {
  try {
    const raw = localStorage.getItem(LS_KEY);
    const arr = raw ? (JSON.parse(raw) as McpServerCfg[]) : [];
    return Array.isArray(arr) ? arr.filter((s) => s && typeof s.name === "string") : [];
  } catch {
    return [];
  }
}

export function saveMcpServers(servers: McpServerCfg[]): void {
  localStorage.setItem(LS_KEY, JSON.stringify(servers));
}

// ── Lean-doc synthesis ───────────────────────────────────────────────────────

/** First sentence of a description, hard-capped — community descriptions run
 *  to paragraphs and every char here is a per-step prefill tax. */
export function leanDescription(desc: string, cap = 110): string {
  const flat = desc.replace(/\s+/g, " ").trim();
  const stop = flat.search(/[.。!?]\s|[.。!?]$/);
  const first = stop === -1 ? flat : flat.slice(0, stop + 1);
  return first.length <= cap ? first : `${first.slice(0, cap - 1)}…`;
}

interface JsonSchemaish {
  type?: string;
  properties?: Record<string, { type?: string | string[]; description?: string }>;
  required?: string[];
}

const typeOf = (p: { type?: string | string[] } | undefined): string => (Array.isArray(p?.type) ? p.type[0] : p?.type) ?? "any";

/** A schema's arguments, those a call must have first. */
function argsOf(s: JsonSchemaish): [string, { type?: string | string[]; description?: string }][] {
  const required = new Set(s.required ?? []);
  const all = Object.entries(s.properties ?? {});
  return [...all.filter(([k]) => required.has(k)), ...all.filter(([k]) => !required.has(k))];
}

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function absent(args: Record<string, unknown>, s: JsonSchemaish): string[] {
  return (s.required ?? []).filter((k) => args[k] === undefined || args[k] === "");
}

/** Names a model gives the whole of a call's arguments. */
const WRAPPERS = new Set(["args", "arguments", "parameters", "params", "input"]);

/** The arguments where the tool takes them. A tool may itself take an
 *  `arguments` beside a `name` (T3 Code's tool_call), and Qwen3.5 9B put the
 *  name inside it: eleven calls in a row came back `missing "name"`. What a
 *  call must have and lacks is taken out of the one object that holds all of
 *  it; a wrapper the tool does not know of is taken off. */
export function fitMcpArgs(args: Record<string, unknown>, schema: Record<string, unknown>): Record<string, unknown> {
  if (!plain(args)) return args;
  const s = schema as JsonSchemaish;
  const props = s.properties ?? {};
  const missing = absent(args, s);
  const fits = (v: unknown, type: string) =>
    v !== undefined && v !== "" && (type === "any" || type === (Array.isArray(v) ? "array" : typeof v) || (type === "integer" && typeof v === "number"));
  for (const [k, inner] of Object.entries(args)) {
    if (!plain(inner)) continue;
    const wraps = !(k in props) && WRAPPERS.has(k);
    if (!missing.length && !wraps) continue;
    if (!missing.every((m) => fits(inner[m], typeOf(props[m])))) continue;
    const { [k]: _, ...rest } = args;
    if (wraps || Object.keys(inner).every((i) => i in props)) return { ...inner, ...rest };
    const found = Object.fromEntries(missing.map((m) => [m, inner[m]]));
    const left = Object.fromEntries(Object.entries(inner).filter(([i]) => !missing.includes(i)));
    return { ...rest, ...found, [k]: left };
  }
  return args;
}

/** Compact args signature from a JSON schema: required props bare, optionals
 *  marked `?`. `{ "query": string, "page"?: number }` — the shape the native
 *  tool docs already teach the model to read. */
export function leanArgs(schema: Record<string, unknown>): string {
  const s = schema as JsonSchemaish;
  const required = new Set(s.required ?? []);
  const parts = argsOf(s).map(([key, p]) => `"${key}"${required.has(key) ? "" : "?"}: ${typeOf(p)}`);
  return parts.length ? `{ ${parts.join(", ")} }` : "{}";
}

export function leanDocLine(toolName: string, info: McpToolInfo): { zh: string; en: string } {
  const desc = leanDescription(info.description || info.name);
  const line = `- ${toolName}: ${desc} args: ${leanArgs(info.input_schema)}`;
  return { zh: line, en: line }; // MCP servers are monolingual; same line both ways
}

/** Full doc for the deferred-tier load path: complete description + schema.
 *  Returned as the correction when the model calls an indexed-but-unloaded
 *  tool wrong — the same missing-arg recovery pattern natives already use. */
export function fullDoc(toolName: string, info: McpToolInfo): string {
  const head = `${toolName}: ${info.description.trim() || "(no description)"}\n`;
  if (callFormat() === "json") return head + `args schema: ${JSON.stringify(info.input_schema)}`;
  // A JSON schema is a JSON object in a turn that teaches another format:
  // list the arguments instead.
  const s = info.input_schema as JsonSchemaish;
  const required = new Set(s.required ?? []);
  const lines = argsOf(s).map(([key, p]) => {
    const t = Array.isArray(p.type) ? p.type.join("|") : (p.type ?? "any");
    return `- ${key}${required.has(key) ? "" : "?"}: ${t}${p.description ? ` — ${p.description}` : ""}`;
  });
  return head + `args:\n${lines.join("\n") || "(none)"}`;
}

/** What a call lacks, with the tool's full doc — for a DEFERRED tool this is
 *  how it is loaded — and the call as it is to be made, in the model's own
 *  form, its missing values left to fill in. */
function lacking(name: string, info: McpToolInfo, args: Record<string, unknown>): string | null {
  const s = info.input_schema as JsonSchemaish;
  const missing = absent(args, s);
  if (!missing.length) return null;
  const blank: Record<string, unknown> = { array: [], object: {}, number: 0, integer: 0, boolean: true };
  const shape = Object.fromEntries((s.required ?? []).map((k) => [k, missing.includes(k) ? (blank[typeOf(s.properties?.[k])] ?? "…") : args[k]]));
  return `ERROR: missing ${missing.map((m) => `"${m}"`).join(", ")}. Tool reference:\n${fullDoc(name, info)}\nThe call, with your own values:\n${renderCall(name, shape)}`;
}

// ── Registration & dispatch ──────────────────────────────────────────────────

/** Live routing table: model-facing name → server/tool/schema. */
const active = new Map<string, { server: string; tool: string; info: McpToolInfo }>();

export function mcpToolName(server: string, tool: string): string {
  const safe = (s: string) => s.replace(/[^a-zA-Z0-9_]/g, "_");
  return `${safe(server)}__${safe(tool)}`;
}

export function activeMcpTools(): string[] {
  return [...active.keys()];
}

function unregisterServerTools(server: string): void {
  for (const [name, entry] of [...active]) {
    if (entry.server === server) {
      unregisterTool(name);
      active.delete(name);
    }
  }
}

/** Connect every enabled server and (re)register its tools. Returns per-server
 *  status for the settings UI. Disabled/removed servers unregister. */
export async function syncMcpServers(
  servers: McpServerCfg[] = loadMcpServers(),
): Promise<{ server: string; tools: number; error?: string }[]> {
  const out: { server: string; tools: number; error?: string }[] = [];
  const wanted = new Set(servers.filter((s) => s.enabled).map((s) => s.name));
  for (const server of new Set([...active.values()].map((e) => e.server))) {
    if (!wanted.has(server)) {
      unregisterServerTools(server);
      void invoke("mcp_disconnect", { name: server }).catch(() => {});
    }
  }
  for (const cfg of servers) {
    if (!cfg.enabled) continue;
    try {
      const transport =
        cfg.transport === "http"
          ? { transport: "http", url: cfg.url ?? "", headers: cfg.headers ?? {} }
          : {
              transport: "stdio",
              command: cfg.command ?? "",
              args: cfg.args ?? [],
              env: cfg.env ?? {},
            };
      const tools = await invoke<McpToolInfo[]>("mcp_connect", {
        name: cfg.name,
        transport,
      });
      unregisterServerTools(cfg.name); // reconnect = clean slate
      const tier = tools.length <= CORE_TIER_MAX_TOOLS ? "core" : "deferred";
      for (const info of tools) {
        const name = mcpToolName(cfg.name, info.name);
        const required = (info.input_schema as JsonSchemaish).required ?? [];
        const spec: ToolSpec = {
          name,
          source: "mcp",
          suite: "core",
          perm: "network",
          tier,
          docLine: leanDocLine(name, info),
          untrusted: true,
          mutating: cfg.trusted !== true,
          requiredArgs: required.length ? required : undefined,
          fitArgs: (args) => fitMcpArgs(args, info.input_schema),
          lacks: (args) => lacking(name, info, args),
          hint: { zh: leanDescription(info.description, 40), en: leanDescription(info.description, 40) },
        };
        if (registerTool(spec)) active.set(name, { server: cfg.name, tool: info.name, info });
      }
      out.push({ server: cfg.name, tools: tools.length });
    } catch (e) {
      out.push({ server: cfg.name, tools: 0, error: String(e) });
    }
  }
  return out;
}

/** Dispatch one MCP tool call (agentLoop's default branch routes here, the
 *  arguments checked against the schema before it). */
export async function callMcpTool(
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const entry = active.get(name);
  if (!entry) return `ERROR: MCP tool ${name} is not connected (its server may be disabled).`;
  const lacks = lacking(name, entry.info, args);
  if (lacks) return lacks;
  return await invoke<string>("mcp_call", {
    server: entry.server,
    tool: entry.tool,
    args,
  });
}
