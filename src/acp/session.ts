/** One session of an editor's: the same turn Code mode runs in the window
 *  (CodeMode.tsx, runTurn), heard and answered over the protocol. */

import {
  AgentSignal,
  argPath,
  compactTail,
  markOf,
  replayableTail,
  runAgentTurn,
  stripThink,
  type StuckState,
  type ToolCall,
  type ToolStep,
} from "../lib/agentLoop";
import { resolveToolFormat } from "../lib/callFormat";
import { allowKeyFor, historyOf, loadProjectDoc, type CodeMsg } from "../lib/codeTurn";
import { detectLang, lookup, type Lang } from "../lib/i18n";
import { agentCheckpointBegin, agentCheckpointChanges, agentGlob, agentReadFile, codeStepTextPut, generate, type ChatMessage, type ModelInfo } from "../lib/ipc";
import { syncMcpServers, type McpServerCfg } from "../lib/mcp";
import { loadMemoryIndex, sessionMemoryIndex } from "../lib/memoryFiles";
import { isFileEdit, isPermMode, permVerdict } from "../lib/permMode";
import { defaultSettings, parseStops, type GenSettings } from "../lib/settings";
import { loadSkills } from "../lib/skillFiles";
import { BUILTIN_SKILLS } from "../lib/skills";
import { toTurnChange } from "../lib/turnChanges";
import { cleanTitle, titleRequest } from "../lib/voiceText";
import { changeOf, titleOf, type Diff } from "./calls";
import { call, heard, host } from "./env";
import { Models, configOptions, modes, pick, thinkAtFirst, thinkFor, type ChatModel, type Picks } from "./options";
import { isPlan, readPrompt, unlinked, type Said } from "./prompt";
import { AUTH_REQUIRED, INVALID_PARAMS, NOT_FOUND, RpcError, type Peer } from "./rpc";
import { TurnView, replay, type Update } from "./view";

type Json = Record<string, unknown>;

/** What a session keeps beside its messages. */
interface Extra {
  picks?: Picks;
  dirs?: string[];
  ctxUsed?: number;
  nCtx?: number;
  /** The model has named it. */
  named?: boolean;
}

/** T3 Code asks for a thread's title, a commit's message or a branch's name
 *  in a hidden session of its own, in an empty folder, every permission
 *  refused. Taken for work on code, the files spoken of were looked for in
 *  there: Qwen3.5 9B was at a title for 40 s, and the thread it was for waited
 *  15 of them for its first word. */
const TEXT_ONLY = "t3-code-session-manager";

/** The engine host's word for a load given up on (host.rs, CANCELLED). */
const ACQUIRE_CANCELLED = "ACQUIRE_CANCELLED";
/** How long a read goes on before it is shown. */
const READ_QUIET_MS = 1500;

const uid = () => Math.random().toString(36).slice(2);

export class Session {
  private lang: Lang = "en";
  private zh = false;
  private settings: GenSettings = defaultSettings;
  private models = new Models([]);
  private picks: Picks = { model: "", think: "off", mode: "manual" };
  private cwd = "";
  private home: string | undefined;
  private dirs: string[] = [];
  private msgs: CodeMsg[] = [];
  private title = "";
  private extra: Extra = {};
  private allowed = new Set<string>();
  private stuck: StuckState | null = null;
  private memory = new Map<string, string>();
  private mcp: Promise<unknown> = Promise.resolve();
  /** Settled once the last turn is done with the model — answered or not, it
   *  may still be winding down, or being named. */
  private last: Promise<void> = Promise.resolve();
  private stop: (() => void) | null = null;
  private naming: AgentSignal | null = null;

  constructor(
    private id: string,
    private client: Json,
    private peer: Peer,
    /** The name the client goes by. */
    private app = "",
  ) {}

  private send = (update: Update): void => this.peer.notify("session/update", { sessionId: this.id, update });

  private canDo(...path: string[]): boolean {
    let at: unknown = this.client;
    for (const k of path) at = (at as Json | undefined)?.[k];
    return at !== undefined && at !== null && at !== false;
  }

  // ── Opening ──────────────────────────────────────────────────────────────

  async open(method: string, params: Json, after: (fn: () => void) => void): Promise<Json> {
    const shared = await call<{ values: Record<string, string> }>("acp_settings");
    for (const [k, v] of Object.entries(shared.values)) localStorage.setItem(k, v);
    this.lang = detectLang();
    this.zh = this.lang === "zh";
    try {
      this.settings = { ...defaultSettings, ...JSON.parse(shared.values["chaty.settings"] ?? "{}") };
    } catch {
      this.settings = defaultSettings;
    }
    this.models = new Models(await call<ChatModel[]>("acp_models"));
    this.home = (await call<string | null>("acp_home_dir")) ?? undefined;

    const kept = method === "session/new" ? null : await call<{ data: string; extra: string; title: string | null } | null>("acp_session_load", { id: this.id });
    if (method !== "session/new" && !kept) throw new RpcError(NOT_FOUND, `Session not found: ${this.id}`);
    if (kept) {
      this.msgs = JSON.parse(kept.data || "[]") as CodeMsg[];
      this.title = kept.title ?? "";
      try {
        this.extra = JSON.parse(kept.extra || "{}") as Extra;
      } catch {
        this.extra = {};
      }
    }
    const model = this.models.get(this.extra.picks?.model ?? "") ? this.extra.picks!.model : this.models.first(localStorage.getItem("chaty.lastModel"), await call<number>("acp_memory_mb"));
    const m = this.models.get(model);
    this.picks = { model, think: this.firstThink(m), mode: "manual", ...(this.extra.picks?.model === model ? this.extra.picks : {}) };
    if (!isPermMode(this.picks.mode)) this.picks.mode = "manual";

    const cwd = String(params.cwd ?? "");
    try {
      this.cwd = await call<string>("agent_set_workspace", { path: cwd });
    } catch (e) {
      throw new RpcError(INVALID_PARAMS, String(e));
    }
    await call("agent_set_session", { id: this.id });
    await call("agent_set_lang", { lang: this.zh ? "zh" : "en" });
    await call("agent_set_shell", { id: this.settings.codeShell || null });
    await call("browser_set_headless", { on: this.settings.codeBrowserHeadless });
    this.dirs = ((params.additionalDirectories as string[] | undefined) ?? this.extra.dirs ?? []).filter(Boolean);
    for (const path of this.dirs) await call("agent_grant_dir", { path }).catch((e) => console.error("folder", e));
    this.mcp = this.connect((params.mcpServers as Json[] | undefined) ?? []);

    if (method === "session/load") replay(this.msgs, this.send, this.cwd, this.home);
    after(() => {
      this.send({ sessionUpdate: "available_commands_update", availableCommands: this.commands() });
      if (this.extra.ctxUsed && this.extra.nCtx) this.send({ sessionUpdate: "usage_update", used: this.extra.ctxUsed, size: this.extra.nCtx });
    });
    return {
      ...(method === "session/new" ? { sessionId: this.id } : {}),
      modes: modes(this.picks.mode, this.lang),
      configOptions: this.options(),
    };
  }

  private firstThink(m: ChatModel | undefined): string {
    return thinkAtFirst(m, localStorage.getItem("chaty.code.think"), localStorage.getItem("chaty.code.effort"));
  }

  /** The servers the editor gives, connected while the session is opened:
   *  the first turn waits for them, opening does not. */
  private async connect(servers: Json[]): Promise<void> {
    const pairs = (v: unknown) => Object.fromEntries(((v as { name: string; value: string }[] | undefined) ?? []).map((e) => [e.name, e.value]));
    const cfgs = servers
      .filter((s) => s.type !== "sse")
      .map((s) =>
        s.type === "http"
          ? { name: String(s.name), enabled: true, transport: "http", url: String(s.url), headers: pairs(s.headers) }
          : { name: String(s.name), enabled: true, transport: "stdio", command: String(s.command), args: (s.args as string[]) ?? [], env: pairs(s.env) },
      ) as McpServerCfg[];
    if (!cfgs.length) return;
    for (const r of await syncMcpServers(cfgs)) {
      if (!r.error) continue;
      console.error(`MCP ${r.server}: ${r.error}`);
      this.notice("warning", this.zh ? `没有连上 MCP 服务器 ${r.server}` : `Could not connect to the MCP server ${r.server}`, r.error);
    }
  }

  private notice(severity: "info" | "warning" | "error", title: string, description?: string): void {
    if (this.canDo("session", "notices")) this.send({ sessionUpdate: "notice", severity, title, ...(description ? { description } : {}) });
  }

  // ── Settings ─────────────────────────────────────────────────────────────

  private options(): Json[] {
    return this.models.byId.size ? configOptions(this.models, this.picks, this.lang) : [];
  }

  async set(id: string, value: unknown): Promise<Json> {
    const next = pick(this.models, this.picks, id, value, (m) => this.firstThink(m));
    if (!next) throw new RpcError(INVALID_PARAMS, `Unknown value for ${id}: ${String(value)}`);
    const moved = next.mode !== this.picks.mode;
    this.picks = next;
    if (moved) this.send({ sessionUpdate: "current_mode_update", currentModeId: next.mode });
    if (this.msgs.length) await this.save();
    return { configOptions: this.options() };
  }

  async setMode(mode: unknown): Promise<Json> {
    if (!isPermMode(mode)) throw new RpcError(INVALID_PARAMS, `Unknown mode: ${String(mode)}`);
    this.picks = { ...this.picks, mode };
    this.send({ sessionUpdate: "config_option_update", configOptions: this.options() });
    if (this.msgs.length) await this.save();
    return {};
  }

  private commands(): Json[] {
    const custom = this.settings.codeSkills.map((s) => ({ name: s.name, description: s.prompt.replace(/\s+/g, " ").slice(0, 100) }));
    const builtin = BUILTIN_SKILLS.filter((b) => !this.settings.codeDisabledSkills.includes(b.name) && !custom.some((c) => c.name === b.name)).map((b) => ({
      name: b.name,
      description: this.zh ? b.desc.zh : b.desc.en,
    }));
    return [
      { name: "compact", description: this.zh ? "把前面的对话压缩成摘要,腾出上下文" : "Condense the conversation so far to free up context" },
      ...[...builtin, ...custom].map((c) => ({ ...c, input: { hint: this.zh ? "补充说明(可选)" : "anything to add (optional)" } })),
    ];
  }

  // ── A turn ───────────────────────────────────────────────────────────────

  async prompt(blocks: Json[], after: (fn: () => void) => void): Promise<Json> {
    this.naming?.cancel();
    const before = this.last;
    let done: () => void = () => {};
    this.last = new Promise((r) => (done = r));
    let turn: Promise<Json> = Promise.resolve({});
    after(() => {
      void turn
        .catch(() => {})
        .then(() => this.nameIt())
        .then(() => call("acp_release"))
        .catch((e) => console.error(e))
        .finally(done);
    });
    await before;
    const model = this.models.get(this.picks.model);
    if (!model) {
      throw new RpcError(
        AUTH_REQUIRED,
        this.zh ? "还没有对话模型。先在 Chaty 的模型商店里下载一个。" : "No chat model is installed yet. Download one in Chaty's model store first.",
      );
    }
    const signal = new AgentSignal();
    const view = new TurnView(this.send, this.cwd, this.home);
    // One model serves all the editor's threads, a reply at a time.
    let wait = "";
    heard.held = (on) => {
      wait ||= `wait-${uid()}`;
      view.row(wait, this.zh ? "等待另一个会话生成完" : "Waiting for another thread's reply", on ? "in_progress" : "completed");
      if (!on) wait = "";
    };
    let stopped: (v: Json) => void = () => {};
    // A cancelled turn is answered at once; what it was doing winds down
    // behind the answer, and the next one waits for that.
    const cancelled = new Promise<Json>((r) => (stopped = r));
    this.stop = () => {
      signal.cancel();
      void call("acp_stop_commands");
      view.end();
      stopped({ stopReason: "cancelled" });
    };
    turn = this.turn(model, blocks, signal, view, cancelled);
    try {
      return await Promise.race([turn, cancelled]);
    } finally {
      this.stop = null;
      heard.held = () => {};
      view.end();
    }
  }

  cancel(): void {
    this.stop?.();
  }

  private async turn(model: ChatModel, blocks: Json[], signal: AgentSignal, view: TurnView, cancelled: Promise<unknown>): Promise<Json> {
    const said = await readPrompt(blocks, {
      vision: model.vision,
      zh: this.zh,
      save: (data, ext) => call<string>("acp_save_file", { session: this.id, data, ext }),
    });
    const [, command, rest] = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(said.text) ?? [];
    const info = await this.acquire(model, signal, view);
    if (!info || signal.cancelled) return { stopReason: "cancelled" };
    if (this.app === TEXT_ONLY) return this.plain(model, said, signal, view);
    if (command === "compact") return this.compact(info, signal, view);
    const skill = this.settings.codeSkills.find((s) => s.name === command)?.prompt ?? BUILTIN_SKILLS.find((b) => b.name === command && !this.settings.codeDisabledSkills.includes(b.name))?.prompt[this.zh ? "zh" : "en"];
    const text = skill ? [skill, rest].filter(Boolean).join("\n\n") : said.text;
    await this.mcp;
    const planned = this.picks.mode === "plan";
    const done = await this.run(info, said, text, signal, view, cancelled);
    if (!planned || done.stopReason !== "end_turn" || this.picks.mode !== "plan" || !isPlan(this.msgs[this.msgs.length - 1]?.text ?? "")) return done;
    const mode = await this.planGo(cancelled);
    if (!mode || signal.cancelled) return signal.cancelled ? { stopReason: "cancelled" } : done;
    // The editor did not ask for this one, so it hears of it both ways.
    this.send({ sessionUpdate: "current_mode_update", currentModeId: mode });
    await this.setMode(mode);
    view.aside(undefined);
    const go = lookup("planGoMsg", this.lang);
    return this.run(info, { text: go, context: "", images: [], attachments: [] }, go, signal, view, cancelled);
  }

  /** The plan is written: carry it out, its edits accepted or each one asked
   *  about, or go on planning. */
  private async planGo(cancelled: Promise<unknown>): Promise<"acceptEdits" | "manual" | null> {
    const say = (k: "planReady" | "planGoAccept" | "planGoManual" | "planKeep") => lookup(k, this.lang);
    if (this.canDo("elicitation", "form")) {
      const answer = await this.put(say("planReady"), [say("planGoAccept"), say("planGoManual"), say("planKeep")], cancelled);
      return answer === say("planGoAccept") ? "acceptEdits" : answer === say("planGoManual") ? "manual" : null;
    }
    const answer = await this.choose({ toolCallId: `plan-${uid()}`, title: say("planReady"), kind: "switch_mode", status: "pending" }, [
      { optionId: "allow_always", name: say("planGoAccept"), kind: "allow_always" },
      { optionId: "allow_once", name: say("planGoManual"), kind: "allow_once" },
      { optionId: "reject", name: say("planKeep"), kind: "reject_once" },
    ], cancelled);
    return answer === "allow_always" ? "acceptEdits" : answer === "allow_once" ? "manual" : null;
  }

  /** The model, held for this turn: a row says so when it has to be loaded
   *  or waited for. */
  private async acquire(model: ChatModel, signal: AgentSignal, view: TurnView): Promise<ModelInfo | null> {
    const row = `load-${uid()}`;
    let shown = "";
    const say = (title: string) => {
      if (title !== shown) view.row(row, (shown = title), "in_progress");
    };
    const spec = {
      path: model.path,
      nCtx: this.settings.contextLength || null,
      gpuLayers: this.settings.gpuLayers,
      speculative: this.settings.speculative,
    };
    try {
      const info = await call<ModelInfo>("acp_acquire", { spec }, (ev: { type: string; frac?: number; model?: string }) => {
        if (ev.type === "loading") {
          const pct = Math.floor((ev.frac ?? 0) * 10) * 10;
          say(`${this.zh ? "加载" : "Load"} ${model.name}${pct > 0 ? ` · ${pct}%` : ""}`);
        } else if (ev.type === "waiting") {
          say(this.zh ? `等待另一个会话用完 ${ev.model ?? "模型"}` : `Waiting for another thread to finish with ${ev.model ?? "the model"}`);
        }
      });
      if (shown) view.row(row, `${this.zh ? "加载" : "Load"} ${model.name}`, "completed");
      this.learn(model, info);
      return info;
    } catch (e) {
      if (shown) view.row(row, shown, "failed");
      if (signal.cancelled || String(e) === ACQUIRE_CANCELLED) return null;
      throw e;
    }
  }

  /** A row for a long read before the first word: a conversation another
   *  model answered last is read from its start, 40 seconds for 13,000 tokens
   *  on Qwen3.5 9B. Most reads are over before a row could be. */
  private reading(view: TurnView): (frac: number | null) => void {
    const name = this.zh ? "读取对话" : "Read the conversation";
    let id = "";
    let since = 0;
    let shown = "";
    return (frac) => {
      if (frac === null) {
        if (id) view.row(id, name, "completed");
        id = shown = "";
        since = 0;
        return;
      }
      since ||= Date.now();
      if (!id && (Date.now() - since < READ_QUIET_MS || frac > 0.8)) return;
      id ||= `read-${uid()}`;
      const pct = Math.floor(frac * 10) * 10;
      const title = pct > 0 ? `${name} · ${pct}%` : name;
      if (title !== shown) view.row(id, (shown = title), "in_progress");
    };
  }

  /** A model once loaded is known better than its file told. */
  private learn(model: ChatModel, info: ModelInfo): void {
    const before = JSON.stringify(this.options());
    model.supportsThinking = info.supportsThinking;
    model.thinkOnly = !!info.thinkOnly;
    model.effortLevels = info.effortLevels ?? [];
    model.vision = info.visionReady;
    model.nCtx = info.nCtx;
    const next = pick(this.models, this.picks, "model", this.picks.model, (m) => this.firstThink(m));
    if (next) this.picks = next;
    if (JSON.stringify(this.options()) !== before) this.send({ sessionUpdate: "config_option_update", configOptions: this.options() });
  }

  private async run(info: ModelInfo, said: Said, text: string, signal: AgentSignal, view: TurnView, cancelled: Promise<unknown>): Promise<Json> {
    const s = this.settings;
    const lang = this.zh ? "zh" : "en";
    const checkpointId = await agentCheckpointBegin().catch(() => undefined);
    const projectDoc = await loadProjectDoc();
    const memoryIndex = s.codeMemory
      ? await sessionMemoryIndex(this.memory, this.id, () => loadMemoryIndex({ readFile: (p) => agentReadFile(p) }).catch(() => ""))
      : undefined;
    const skills = await loadSkills(agentGlob, (p) => agentReadFile(p), this.home?.replace(/[/\\]$/, "")).catch(() => []);

    const user: CodeMsg = {
      id: uid(),
      role: "user",
      text: said.text,
      steps: [],
      images: said.images.length ? said.images : undefined,
      attachments: said.attachments.length ? said.attachments : undefined,
    };
    const planned = this.picks.mode === "plan";
    const asst: CodeMsg = { id: uid(), role: "assistant", text: "", steps: [], ...(planned ? { planned: true } : {}) };
    const history: ChatMessage[] = replayableTail(this.msgs) ?? historyOf(this.msgs, lang);
    this.msgs.push(user, asst);
    this.title ||= firstLine(said.text) || lookup("cmNewSession", this.lang);
    await this.save();

    const { thinkMode, effort } = thinkFor(info, this.picks.think);
    const resume = this.stuck ?? undefined;
    this.stuck = null;
    let failed = "";
    let paused = false;
    let used = 0;
    const put = (step: ToolStep) => {
      const i = asst.steps.findIndex((x) => x.id === step.id);
      // A copy: the loop goes on writing into its own.
      if (i >= 0) asst.steps[i] = { ...step };
      else asst.steps.push({ ...step });
    };
    const verdict = (c: ToolCall) =>
      permVerdict(this.picks.mode, c, {
        readOnlyAuto: s.codeAutoRunReadOnly,
        allowlist: s.codeAllowedCommands,
        sessionAllowed: this.allowed.has(allowKeyFor(c)),
        windows: host.os === "windows",
      });

    await runAgentTurn(
      [said.context, text].filter(Boolean).join("\n\n"),
      history,
      this.cwd,
      lang,
      {
        thinkMode,
        effort,
        resume,
        supportsThinking: info.supportsThinking,
        thinkSwitch: info.thinkSwitch,
        nCtx: info.nCtx ?? undefined,
        maxSteps: s.codeMaxSteps,
        temperature: s.codeTemperature,
        sampling: { topP: s.topP, topK: s.topK, minP: s.minP, repeatPenalty: s.repeatPenalty, stop: parseStops(s.stop) },
        thinkBudget: s.codeThinkBudget,
        maxGenTokens: s.limitTokens ? s.maxTokens : 0,
        bashTimeout: s.codeBashTimeout,
        projectDoc,
        skills,
        memoryIndex,
        sessionId: this.id,
        asked: said.text,
        visionReady: info.visionReady,
        mediaPrefixReuse: true,
        mediaChunked: info.backend === "llama.cpp",
        multiImage: info.multiImage !== false,
        ragTopK: s.ragTopK,
        toolRole: info.toolRole ?? false,
        reasoningField: info.reasoningField ?? false,
        toolFormat: resolveToolFormat(s.codeToolFormat, info.toolFormat, s.codeToolFallback),
        browserTextMode: !info.visionReady,
        images: said.images.length ? said.images : undefined,
        signal,
        approve: async (c) => {
          const v = verdict(c);
          if (v !== "ask") return v === "allow" ? true : "plan";
          const { toolCall } = view.asking(c, await this.workedOut(c));
          const answer = await this.ask(toolCall, cancelled, true, c);
          if (answer === "allow_always") this.allowed.add(allowKeyFor(c));
          return answer !== "reject";
        },
        // Both ask whatever the mode, as they do in the window.
        approveDir: async (dir) => {
          const id = `dir-${uid()}`;
          const title = this.zh ? `访问工作区外的文件夹 ${dir}` : `Access a folder outside the workspace: ${dir}`;
          const about = { toolCallId: id, title, kind: "other", locations: [{ path: dir }], rawInput: { path: dir } };
          view.row(id, title, "in_progress", { locations: about.locations, rawInput: about.rawInput });
          const good = (await this.ask({ ...about, status: "pending" }, cancelled, false)) !== "reject";
          view.row(id, title, good ? "completed" : "failed");
          return good;
        },
        approveSudo: async (cmd) => {
          const about = { toolCallId: `sudo-${uid()}`, title: cmd, kind: "execute", rawInput: { command: cmd } };
          view.row(about.toolCallId, cmd, "in_progress", { kind: "execute", rawInput: about.rawInput });
          const ok = (await this.ask({ ...about, status: "pending" }, cancelled, false)) !== "reject";
          view.row(about.toolCallId, cmd, ok ? "completed" : "failed");
          return { ok };
        },
        planMode: planned,
        blocked: (name) => {
          if (this.picks.mode !== "plan") return null;
          if (isFileEdit(name) || name === "web_download") return "plan";
          return name === "ask_user" ? "planAsk" : name === "update_plan" ? "planTodo" : null;
        },
        // An editor shows the thinking, so no call is sent back for a word to
        // the user. Behind the instructions T3 Code opens a thread with,
        // Qwen3.5 9B took each one sent back for run, and made up its result.
        askFirstNote: false,
      },
      {
        onPrefill: this.reading(view),
        onThinking: (t) => view.thinking(t),
        onAssistantText: (t) => {
          asst.text = t;
          view.text(t);
        },
        onLiveStep: (step) => view.liveStep(step),
        onLiveStepGone: (id) => view.liveStepGone(id),
        onStep: (step) => {
          put(step);
          if (step.said && asst.text.trim() === step.said.trim()) asst.text = "";
          view.step(step);
          this.saveSoon();
        },
        onStepDiff: (stepId, diff) => {
          view.stepDiff(stepId, diff);
          void codeStepTextPut(this.id, `${stepId}:diff`, JSON.stringify(diff)).catch((e) => console.error(e));
        },
        onStepText: (stepId, t) => {
          void codeStepTextPut(this.id, stepId, t).catch((e) => console.error(e));
          const at = asst.steps.find((x) => x.id === stepId);
          if (at) at.fullText = true;
        },
        onContext: (n) => {
          used = n;
          if (info.nCtx) view.send({ sessionUpdate: "usage_update", used: n, size: info.nCtx });
        },
        onAskUser: (question, options) => this.question(question, options, cancelled),
        onPlan: (todos) => {
          asst.plan = todos;
          view.plan(todos);
        },
        onSaid: (t) => {
          (asst.said ??= []).push({ after: asst.steps.length, text: t });
          if (asst.text.trim() === t.trim()) asst.text = "";
          view.aside(t);
        },
        onCompacted: () => {
          asst.compacted = true;
          this.compacted(view);
        },
        onFinal: (final, thinking, reason, stuck) => {
          paused = reason === "steps";
          this.stuck = paused && stuck ? stuck : null;
          Object.assign(asst, { text: final, thinking: thinking || asst.thinking, paused });
          view.text(final, true);
        },
        onTranscript: (tail) => {
          for (const m of this.msgs) if (m !== asst) delete m.prompt;
          asst.prompt = tail;
          asst.mark = markOf(tail);
        },
        onError: (m) => {
          failed = m;
          asst.text = `${asst.text ? `${asst.text}\n\n` : ""}**${m}**`;
        },
      },
    );
    if (checkpointId != null) {
      const changes = await agentCheckpointChanges(checkpointId).catch(() => []);
      if (changes.length) asst.changes = changes.map(toTurnChange);
    }
    if (used) this.extra = { ...this.extra, ctxUsed: used, nCtx: info.nCtx ?? undefined };
    await this.save();
    if (signal.cancelled) return { stopReason: "cancelled" };
    if (failed) throw new Error(failed);
    return { stopReason: paused ? "max_turn_requests" : "end_turn" };
  }

  /** The file before and after a change that has yet to be allowed. */
  private async workedOut(c: ToolCall): Promise<Diff | undefined> {
    const change = changeOf(c);
    const made = change && (await call<{ before: string | null; after: string } | null>("acp_work_out", { ...change }).catch(() => null));
    return made ? { path: argPath(c.args), before: made.before ?? "", after: made.after, created: made.before === null } : undefined;
  }

  /** Put a call to the user. */
  private async ask(toolCall: Json, cancelled: Promise<unknown>, always: boolean, c?: ToolCall): Promise<"allow_once" | "allow_always" | "reject"> {
    const zh = this.zh;
    const key = c ? allowKeyFor(c) : "";
    const every = key.startsWith("cmd:") ? `\`${key.slice(4)}\`` : c && isFileEdit(c.name) ? (zh ? "文件修改" : "file edits") : c ? titleOf(c) : "";
    const options = [
      { optionId: "allow_once", name: zh ? "允许" : "Allow", kind: "allow_once" },
      ...(always ? [{ optionId: "allow_always", name: zh ? `本次会话始终允许 ${every}` : `Always allow ${every} in this session`, kind: "allow_always" }] : []),
      { optionId: "reject", name: zh ? "拒绝" : "Reject", kind: "reject_once" },
    ];
    return this.choose(toolCall, options, cancelled);
  }

  private async choose(toolCall: Json, options: Json[], cancelled: Promise<unknown>): Promise<"allow_once" | "allow_always" | "reject"> {
    const answer = await Promise.race([
      this.peer.request("session/request_permission", { sessionId: this.id, toolCall, options }).catch((e) => {
        console.error("permission", e);
        return {} as Json;
      }),
      cancelled.then(() => ({}) as Json),
    ]);
    const outcome = (answer.outcome ?? {}) as Json;
    return outcome.outcome === "selected" && (outcome.optionId === "allow_once" || outcome.optionId === "allow_always") ? outcome.optionId : "reject";
  }

  /** A question of the model's. An editor that cannot put one leaves the
   *  choice to the model. */
  private async question(question: string, options: string[], cancelled: Promise<unknown>): Promise<string> {
    const alone = this.zh ? "(这个编辑器不能向用户提问。按最合理的假设自己决定,并在回答里说明你的假设。)" : "(this editor cannot put questions to the user. Decide on the most reasonable assumption yourself and say in your answer what you assumed.)";
    const answer = this.canDo("elicitation", "form") ? await this.put(question, options, cancelled, true) : undefined;
    if (answer === undefined) return alone;
    return answer ?? (this.zh ? "(用户没有回答)" : "(the user did not answer)");
  }

  /** Put a question to the user: null when it goes unanswered, undefined when
   *  the editor could not put it. */
  private async put(question: string, options: string[], cancelled: Promise<unknown>, own = false): Promise<string | null | undefined> {
    const title = this.zh ? "回答" : "Answer";
    const choice = options.length ? { oneOf: options.map((o) => ({ const: o, title: o })) } : {};
    // An answer of the user's own beside the choices: the form that T3 Code
    // draws as one question is an optional choice with an `_other` to it.
    const other = own && options.length ? { answer_other: { type: "string", title: this.zh ? "其他" : "Other" } } : null;
    const answer = await Promise.race([
      this.peer
        .request("elicitation/create", {
          sessionId: this.id,
          mode: "form",
          message: question,
          requestedSchema: {
            type: "object",
            properties: { answer: { type: "string", title, ...choice }, ...other },
            ...(other ? {} : { required: ["answer"] }),
          },
        })
        .catch((e) => {
          console.error("question", e);
          return { action: "failed" } as Json;
        }),
      cancelled.then(() => ({ action: "cancel" }) as Json),
    ]);
    if (answer.action === "failed") return undefined;
    const got = answer.action === "accept" ? ((answer.content ?? {}) as Json) : {};
    return [got.answer_other, got.answer].map((a) => String(a ?? "").trim()).find(Boolean) ?? null;
  }

  private compacted(view: TurnView, summary?: string): void {
    if (this.canDo("session", "compaction")) {
      view.send({ sessionUpdate: "compaction_update", compactionId: uid(), status: "completed", ...(summary ? { summary: { type: "text", text: summary } } : {}) });
    }
  }

  /** Text asked for and nothing else: answered as in a chat, with no tools,
   *  and not kept. */
  private async plain(model: ChatModel, said: Said, signal: AgentSignal, view: TurnView): Promise<Json> {
    const text = [said.context, said.text].filter(Boolean).join("\n\n") + (model.thinkSwitch ? "\n/no_think" : "");
    let out = "";
    await generate(
      {
        messages: [{ role: "user", content: text, ...(said.images.length ? { images: said.images } : {}) }],
        params: { temperature: 0.2, topP: 0.9, maxTokens: 4096, think: model.supportsThinking && !model.thinkSwitch ? false : undefined, scratch: true },
      },
      (ev) => {
        if (ev.type === "token") out += ev.text;
      },
    );
    if (signal.cancelled) return { stopReason: "cancelled" };
    view.text(stripThink(out).trim(), true);
    return { stopReason: "end_turn" };
  }

  /** `/compact`. */
  private async compact(info: ModelInfo, signal: AgentSignal, view: TurnView): Promise<Json> {
    const holder = [...this.msgs].reverse().find((m) => m.role === "assistant" && m.prompt?.length);
    const tail = replayableTail(this.msgs);
    const done = holder && tail ? await compactTail(tail, info.nCtx ?? 8192, this.zh ? "zh" : "en", signal) : null;
    if (signal.cancelled) return { stopReason: "cancelled" };
    if (!done || !holder || !tail) {
      view.text(this.zh ? "对话还很短,没有可压缩的内容。" : "There is nothing to condense yet.", true);
      return { stopReason: "end_turn" };
    }
    holder.prompt = tail;
    holder.mark = markOf(tail);
    this.extra = { ...this.extra, ctxUsed: done.after, nCtx: info.nCtx ?? undefined };
    this.compacted(view);
    if (info.nCtx) view.send({ sessionUpdate: "usage_update", used: done.after, size: info.nCtx });
    const k = (n: number) => `${(n / 1000).toFixed(1)}k`;
    view.text(this.zh ? `已压缩前面的对话:约 ${k(done.before)} → ${k(done.after)} tokens。` : `Condensed the conversation: about ${k(done.before)} → ${k(done.after)} tokens.`, true);
    await this.save();
    return { stopReason: "end_turn" };
  }

  // ── Keeping ──────────────────────────────────────────────────────────────

  /** A name for the session, in the model's words, once a turn of it is
   *  answered; the next message does not wait for it. */
  private async nameIt(): Promise<void> {
    const first = this.msgs[0];
    if (!this.settings.autoTitle || this.extra.named || !first?.text || !this.msgs[1]?.prompt?.length) return;
    const signal = (this.naming = new AgentSignal());
    let out = "";
    let cut = false;
    const model = this.models.get(this.picks.model);
    const ask = this.zh
      ? "请用一个不超过12个汉字的简短短语，概括下面这条消息的主题，作为对话标题。只输出标题本身，不要引号、标点、解释或思考过程。"
      : "Summarize the topic of the following message as a short chat title (max ~5 words). Output only the title — no quotes, punctuation, explanation, or reasoning.";
    try {
      await generate(
        {
          messages: [
            { role: "system", content: ask },
            { role: "user", content: titleRequest(first.text.slice(0, 1200), first.images?.length ?? 0, this.lang) + (model?.thinkSwitch ? "\n/no_think" : "") },
          ],
          params: { temperature: 0.2, topP: 0.9, maxTokens: 512, think: model?.supportsThinking && !model.thinkSwitch ? false : undefined, scratch: true },
        },
        (ev) => {
          if (ev.type === "token") out += ev.text;
          if (ev.type === "done") cut = ev.stats.stopReason === "length";
        },
      );
    } catch (e) {
      console.error("title", e);
    }
    if (this.naming === signal) this.naming = null;
    const title = cut || signal.cancelled ? "" : cleanTitle(out, 60);
    if (!title) return;
    this.title = title;
    this.extra = { ...this.extra, named: true };
    this.send({ sessionUpdate: "session_info_update", title, updatedAt: new Date().toISOString() });
    await this.save();
  }

  private soon = 0;
  private saveSoon(): void {
    this.soon ||= setTimeout(() => {
      this.soon = 0;
      void this.save();
    }, 2000) as unknown as number;
  }

  async save(): Promise<void> {
    this.extra = { ...this.extra, picks: this.picks, dirs: this.dirs };
    await call("acp_session_save", {
      id: this.id,
      title: this.title,
      workspace: this.cwd,
      data: JSON.stringify(this.msgs),
      extra: JSON.stringify(this.extra),
    }).catch((e) => console.error("session save failed", e));
  }

  /** The editor is gone: stop, and keep what there is. */
  async close(): Promise<void> {
    this.naming?.cancel();
    this.stop?.();
    if (this.msgs.length) await this.save();
  }
}

/** A session's name until the model gives it one. */
export function firstLine(text: string): string {
  const line = unlinked(text).split("\n").map((l) => l.replace(/\s+/g, " ").trim()).find(Boolean) ?? "";
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}
