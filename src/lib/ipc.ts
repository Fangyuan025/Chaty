// Typed bridge to the Rust backend. Keep this the single source of truth for
// the IPC contract so the UI never touches `invoke` string names directly.
import { invoke, Channel, convertFileSrc } from "@tauri-apps/api/core";
import { open, save } from "./dialog";
import { asJob, type Job } from "./busy";
import { voiceError } from "./voiceError";
import { DOC_EXTS } from "./docTypes";

export type Role = "system" | "user" | "assistant" | "tool";

export interface ChatMessage {
  role: Role;
  content: string;
  /** The turn's thinking, kept out of `content`. Some templates read reasoning
   *  only from this field and never split it back out of the content — sent
   *  only where the model is probed to use it (`ModelInfo.reasoningField`). */
  reasoning_content?: string;
  /** Image attachment paths — only honoured by vision-ready models (mmproj loaded). */
  images?: string[];
}

export interface GenParams {
  temperature: number;
  topP: number;
  maxTokens: number;
  seed?: number | null;
  topK?: number;
  minP?: number;
  repeatPenalty?: number;
  stop?: string[];
  /** Reasoning control for switch-less models (Qwen3.5+): false force-disables
   *  thinking, true/undefined leaves the model default. */
  think?: boolean | null;
  /** A side generation (a title, a search-query rewrite) that must leave the
   *  conversation's cache as it was — see GenParams::scratch in the engine. */
  scratch?: boolean;
  /** Whose turn this is — the conversation's or the Code session's id — so
   *  the engine knows what it keeps of it by it (the model menu says which
   *  model still holds a conversation's cache). A chat turn given `save` is
   *  tagged with its conversation. */
  keepTag?: string;
  /** How much of the system message every new conversation of its kind begins
   *  with too, in UTF-8 bytes (`utf8Length`): the engine keeps what it read
   *  of that, and the next one's first word does not wait for it. */
  opening?: number;
  /** Read the opening and write nothing — see `primeOpening`. */
  prime?: boolean;
  /** Native reasoning-effort rung for models whose chat template takes a
   *  `reasoning_effort` kwarg (Qwen3.8: "low" | "medium" | "xhigh"). Ignored
   *  by every other model. */
  effort?: string | null;
  /** The think ceiling in tokens (chat's per reply, Code's per step): a
   *  thought still open there is closed as a Skip closes it, and the answer
   *  or the step's action begins. 0/absent = none. */
  thinkBudget?: number;
  /** Chat's think floor (experimental): before this many tokens a thought may
   *  not close, nor the reply end. 0/absent = none. */
  thinkFloor?: number;
}

export interface GenRequest {
  messages: ChatMessage[];
  params?: Partial<GenParams>;
  /** Where the finished reply belongs. Given this, the app keeps the reply
   *  itself: a turn outlives the page that asked for it, and one that ends
   *  after the webview was replaced is written down rather than lost. */
  save?: { conversationId: string; messageId: string; model?: string; sources?: SearchResult[] };
}

export interface ModelInfo {
  name: string;
  path: string;
  backend: string;
  loaded: boolean;
  arch?: string | null;
  sizeMb?: number | null;
  paramsB?: number | null;
  nCtxTrain?: number | null;
  nCtx?: number | null;
  nLayer?: number | null;
  /** The model file carries a multi-token-prediction head, so speculative
   *  decoding is available for it. Stays true when the setting is off — it is
   *  what the settings switch is enabled on. */
  speculative: boolean;
  /** Speculative decoding is actually running for this load. */
  speculativeOn: boolean;
  gpuLayers: number;
  gpuName?: string | null;
  modelName?: string | null;
  quant?: string | null;
  nEmbd?: number | null;
  hasChatTemplate: boolean;
  supportsThinking: boolean;
  /** The chat template honours the `/no_think` soft switch (Qwen3, not 3.5+). */
  thinkSwitch: boolean;
  /** The model cannot be asked not to think (Qwen3's -Thinking releases, QwQ,
   *  DeepSeek-R1's distills): thinking shows on and cannot be turned off. */
  thinkOnly?: boolean;
  /** Native reasoning-effort ladder, weakest first (Qwen3.8:
   *  ["low","medium","xhigh"]). Empty ⇒ plain on/off thinking. */
  effortLevels?: string[];
  /** The rung the template uses when asked for none (Qwen4 "high", Qwen3.8
   *  "xhigh") — where the menu starts until the user picks a rung. */
  effortDefault?: string | null;
  /** The chat template renders a tool result under its own role AND keeps the
   *  assistant reasoning before it — probed at load, never assumed. */
  toolRole?: boolean;
  /** The template reads a turn's thinking from a structured field rather than
   *  splitting it out of the content (Qwen3.8). */
  reasoningField?: boolean;
  /** The tool-call format the chat template was trained on — read from the
   *  template at load. null ⇒ the template names none (unknown family). */
  toolFormat?: "xml" | "json" | "gemma" | "lfm" | "ifm" | "glm" | "minicpm" | "inkling" | "olala" | "gcml" | "aion" | null;
  supportsTools: boolean;
  multimodal: boolean;
  /** The vision encoder (mmproj) is loaded — images actually work this session. */
  visionReady: boolean;
  /** Whether one prompt may carry several pictures. False for Gemma-4 on MLX,
   *  which encodes the first and rejects the rest. */
  multiImage?: boolean;
  /** Path of the paired mmproj GGUF, when one was found. */
  mmproj?: string | null;
  /** Non-fatal load warning code (e.g. "gpu-oom"), or null. */
  warning?: string | null;
  /** "chat" for a language model, "image" for a diffusion model, "music" for
   *  a text-to-music model — an image or music model turns the whole app into
   *  its studio. */
  kind?: "chat" | "image" | "music";
  /** What the image engine loaded, when `kind` is "image". */
  image?: ImageModelInfo | null;
  /** What the music engine loaded, when `kind` is "music". */
  music?: MusicModelInfo | null;
}

// ---- Text-to-music ----

/** An edit of an earlier piece of the session. */
export type MusicEditKind = "rearrange" | "continue" | "repaint" | "cover" | "variation" | "inpaint";

/** One of a family's options, as the engine describes it. */
export interface EngineOption {
  name: string;
  /** "int", "float", "bool", "string", "path", or the choices "a|b|c". */
  kind: string;
  description: string;
  default: string;
  min: string;
  max: string;
  required: boolean;
}

/** How the studio drives a music family (from the backend's descriptor). */
export interface MusicFamilySpec {
  id: string;
  name: string;
  repo: string;
  repoDir: string;
  layout: "single" | "yue2" | "miniMax";
  /** The description goes into the request text… */
  promptText: boolean;
  /** …and/or this request option. */
  promptOption: string | null;
  /** The option lyrics go into; null = the family sings nothing. */
  lyrics: string | null;
  lyricsRequired: boolean;
  /** Lyrics asking for an instrumental; null = it cannot make one. */
  instrumentalLyrics: string | null;
  length: {
    option: string;
    perSecond: number;
    /** 0 = the model decides. */
    defaultS: number;
    minS: number;
    maxS: number;
    autoValue: string | null;
    /** A budget the model may stop short of. */
    isLimit: boolean;
  } | null;
  /** Plans a score before the music (YuE2). */
  planning: boolean;
  fixed: [string, string][];
  edits: MusicEditKind[];
  /** Stages in order with their share of the work. */
  stages: [string, number][];
  /** Music tokens a second, where the tokens stage ends under a far larger
   *  budget; 0 = the stage total is exact. */
  tokenRate: number;
  promptTemplate: string | null;
}

export interface MusicModelInfo {
  family: string;
  familyName: string;
  engineVersion: string;
  device: string;
  onCpu: boolean;
  components: MusicComponent[];
  /** Package files the engine was told to use (session option → file). */
  files: Record<string, string>;
  spec: MusicFamilySpec;
  requestOptions: EngineOption[];
  sessionOptions: EngineOption[];
}

export interface MusicComponent {
  role: "vae" | "config" | "tokenizer" | "weights";
  file: string;
  size: number;
}

export interface MusicSuggestion {
  role: MusicComponent["role"];
  repo: string;
  /** Repo-relative path. */
  file: string;
  /** Where it goes, relative to the model's folder. */
  dest: string;
  size: number;
}

/** A music model before it is loaded. */
export interface MusicProbe {
  path: string;
  family: string;
  familyName: string;
  supported: boolean;
  quant?: string | null;
  paramsB?: number | null;
  sizeMb: number;
  components: MusicComponent[];
  missing: string[];
  suggestions: MusicSuggestion[];
  modelPath: string;
  files: Record<string, string>;
}

/** How a music model is loaded (Settings → Music model). */
export interface MusicLoadOptions {
  device: "gpu" | "cpu";
  threads: number;
  /** The engine's session options, by family then by name; the loaded
   *  model's family's are used, empty values are not sent. */
  sessionOptions: Record<string, Record<string, string>>;
}

export interface MusicEdit {
  kind: MusicEditKind;
  parentId: string;
  /** Seconds: a stretch's start, or how much a continuation keeps (0 = all). */
  start: number;
  /** A stretch's end; 0 = the end. */
  end: number;
  /** A variation's strength (0..1); 0 = recommended. */
  strength: number;
}

/** A piece asked for by the studio. */
export interface MusicRequest {
  prompt: string;
  lyrics: string;
  instrumental: boolean;
  /** 0 = recommended (or the model decides). */
  seconds: number;
  /** Negative = random. */
  seed: number;
  /** The family's request options moved off their recommended values. */
  options: Record<string, string>;
  /** A score (ABC) to follow (YuE2). */
  scorePath?: string | null;
  edit?: MusicEdit | null;
  outDir?: string | null;
  sessionId?: string | null;
}

export interface MusicAudio {
  path: string;
  seconds: number;
  sampleRate: number;
  channels: number;
  seed: number;
  scorePath?: string | null;
  tokensPath?: string | null;
}

/** One round of a music session. */
export interface MusicRecord {
  id: string;
  sessionId: string;
  parentId?: string | null;
  prompt: string;
  lyrics: string;
  params: Partial<MusicRequest>;
  audio: MusicAudio;
  /** Waveform outline, 0..1 per bar. */
  peaks: number[];
  model: string;
  family: string;
  createdAt: number;
  elapsedMs: number;
}

export interface MusicSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  pinned: boolean;
}

export interface MusicSessionData {
  session: MusicSession;
  draft: string;
  records: MusicRecord[];
}

export type MusicEngineEvent =
  | { type: "stage"; stage: string; seed?: number | null }
  | { type: "progress"; stage: string; done: number; total: number }
  | { type: "info"; key: string; value: number }
  | { type: "audio"; audio: MusicAudio };

export type MusicEvent =
  | { type: "started"; id: string; request: MusicRequest; startedAt: number }
  | { type: "engine"; event: MusicEngineEvent }
  | { type: "done"; record: MusicRecord | null; cancelled: boolean }
  | { type: "error"; message: string };

export interface LiveMusicInfo {
  id: string;
  request: MusicRequest;
  startedAt: number;
  events: MusicEngineEvent[];
}

export async function musicModelProbe(path: string): Promise<MusicProbe | null> {
  return await invoke<MusicProbe | null>("music_model_probe", { path });
}

export async function musicGenerate(request: MusicRequest, onEvent: (ev: MusicEvent) => void): Promise<MusicRecord | null> {
  return asJob(async (job) => {
    const channel = new Channel<MusicEvent>();
    channel.onmessage = (ev) => {
      if (ev.type === "engine" && ev.event.type === "progress" && ev.event.total > 0) {
        job.update(ev.event.done / ev.event.total);
      }
      onEvent(ev);
    };
    return await invoke<MusicRecord | null>("music_generate", { request, onEvent: channel });
  });
}

export async function musicCancel(): Promise<void> {
  await invoke("music_cancel");
}

/** Take over a piece already being made (after a page reload). */
export async function musicAttach(onEvent: (ev: MusicEvent) => void): Promise<LiveMusicInfo | null> {
  const channel = new Channel<MusicEvent>();
  channel.onmessage = onEvent;
  return await invoke<LiveMusicInfo | null>("music_attach", { onEvent: channel });
}

export async function musicOutputDir(): Promise<string> {
  return await invoke<string>("music_output_dir");
}

export async function musicSessionSave(id: string, title: string): Promise<void> {
  await invoke("music_session_save", { id, title });
}
export async function musicSessionList(): Promise<MusicSession[]> {
  return (await invoke<MusicSession[]>("music_session_list")) ?? [];
}
export async function musicSessionGet(id: string): Promise<MusicSessionData | null> {
  return await invoke<MusicSessionData | null>("music_session_get", { id });
}
export async function musicSessionDraft(id: string, draft: string): Promise<void> {
  await invoke("music_session_draft", { id, draft });
}
export async function musicSessionRename(id: string, title: string): Promise<void> {
  await invoke("music_session_rename", { id, title });
}
export async function musicSessionSetPinned(id: string, pinned: boolean): Promise<void> {
  await invoke("music_session_set_pinned", { id, pinned });
}
export async function musicSessionDelete(id: string, deleteFiles: boolean): Promise<void> {
  await invoke("music_session_delete", { id, deleteFiles });
}
export async function musicSessionSearch(query: string): Promise<string[]> {
  return (await invoke<string[]>("music_session_search", { query })) ?? [];
}
export async function musicTrackDelete(id: string, deleteFiles: boolean): Promise<void> {
  await invoke("music_track_delete", { id, deleteFiles });
}
export async function musicHistoryClear(deleteFiles: boolean): Promise<void> {
  await invoke("music_history_clear", { deleteFiles });
}

/** The URL the player reads a piece through (the backend's media scheme). */
export function musicMediaUrl(path: string): string {
  return convertFileSrc(path, "chatymedia");
}

// ---- Text-to-image ----

/** A file an image model needs besides its own weights. */
export type ImageRole = "vae" | "llm" | "llmVision" | "clipL" | "clipG" | "t5xxl" | "tokenizer";

/** The settings a model family was made to be run with. */
export interface ImageDefaults {
  steps: number;
  cfgScale: number;
  /** Distilled guidance (FLUX-dev); null for models without it. */
  guidance: number | null;
  /** "" = the engine's default for the model. */
  sampler: string;
  scheduler: string;
  /** 0 = the engine's default. */
  flowShift: number;
  /** Side of a square at the model's native resolution. */
  baseSize: number;
  /** Width and height must be multiples of this. */
  align: number;
  /** Whether a negative prompt does anything (it does not at CFG 1). */
  negativePrompt: boolean;
}

export interface ImageComponent {
  role: ImageRole;
  path: string;
  sizeMb: number;
  /** "override" (chosen in Settings) | "folder" (beside the model) | "shared". */
  source: "override" | "folder" | "shared";
}

/** A download that would supply a missing companion. */
export interface ImageSuggestion {
  role: ImageRole;
  repo: string;
  file: string;
  size: number;
}

/** An image model before it is loaded: family, needs, what is there. */
export interface ImageProbe {
  path: string;
  family: string;
  familyName: string;
  allInOne: boolean;
  paramsB?: number | null;
  quant?: string | null;
  sizeMb: number;
  components: ImageComponent[];
  missing: ImageRole[];
  suggestions: ImageSuggestion[];
  requires: ImageRole[];
  optional: ImageRole[];
  defaults: ImageDefaults;
  edits: boolean;
}

export interface ImageModelInfo {
  family: string;
  familyName: string;
  /** What stable-diffusion.cpp identified the weights as. */
  engineVersion: string;
  components: ImageComponent[];
  defaults: ImageDefaults;
  /** Reference-picture editing is available. */
  edits: boolean;
  defaultSampler: string;
  defaultScheduler: string;
  /** The GPU the engine runs on, "" on the CPU. */
  device: string;
  onCpu: boolean;
  /** "sd.cpp" (GGUF and safetensors denoisers) or "mlx" (MLX image models). */
  engine?: string;
  /** The engine's own samplers and schedulers; absent or empty =
   *  stable-diffusion.cpp's full lists. */
  samplers?: string[];
  schedulers?: string[];
}

/** How the image engine is loaded (Settings → Image model). Everything on
 *  the GPU by default, spilling only what does not fit. */
export interface ImageLoadOptions {
  components: Record<string, string>;
  device: "gpu" | "cpu";
  offloadToCpu: boolean;
  textEncoderOnCpu: boolean;
  vaeOnCpu: boolean;
  flashAttn: boolean;
  threads: number;
  maxVramGb: number;
  mmap: boolean;
}

/** One generation request. */
export interface ImageRequest {
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  steps: number;
  cfgScale: number;
  guidance?: number | null;
  sampler: string;
  scheduler: string;
  /** Negative = random (the engine reports the one it chose). */
  seed: number;
  batchCount: number;
  flowShift: number;
  vaeTiling: boolean;
  clipSkip: number;
  preview: "proj" | "vae" | "none";
  previewInterval: number;
  format: "png" | "jpg";
  initImage?: string | null;
  strength: number;
  refImages: string[];
  /** Sampling acceleration: "off", "balanced" or "fast". */
  accel?: "off" | "balanced" | "fast";
  outDir?: string | null;
  /** The session this round belongs to. */
  sessionId?: string | null;
  /** The round whose picture this one starts from (multi-turn editing). */
  parentId?: string | null;
}

export interface ImageItem {
  path: string;
  width: number;
  height: number;
  seed: number;
}

/** One round of an image session: a prompt and the pictures it made. */
export interface ImageRecord {
  id: string;
  prompt: string;
  negativePrompt: string;
  /** The request as sent. */
  params: Partial<ImageRequest>;
  images: ImageItem[];
  /** The model that drew it (a session can span several). */
  model: string;
  family: string;
  createdAt: number;
  elapsedMs: number;
  sessionId: string;
  /** The round whose picture this one started from. */
  parentId?: string | null;
}

/** An image session — the image studio's conversation. */
export interface ImageSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  pinned: boolean;
}

export interface ImageSessionData {
  session: ImageSession;
  /** The unsent prompt it was left with (JSON the studio owns). */
  draft: string;
  /** Its rounds, oldest first. */
  records: ImageRecord[];
}

/** What the engine reports while it draws. */
export type SdEvent =
  | { type: "stage"; stage: "encode" | "weights" | "sample" | "decode" | string; index: number; count: number; seed?: number | null }
  | { type: "progress"; stage: string; step: number; steps: number; secs: number }
  | { type: "preview"; step: number; width: number; height: number; dataUrl: string }
  | { type: "image"; index: number; path: string; width: number; height: number; seed: number }
  /** A cache saved work: the prompt's encoding reused, or denoising steps. */
  | { type: "cache"; kind: "conditioning" | "steps" | string; skipped: number; total: number };

export type ImageEvent =
  | { type: "started"; id: string; request: ImageRequest; startedAt: number }
  | { type: "engine"; event: SdEvent }
  | { type: "done"; record: ImageRecord | null; cancelled: boolean }
  | { type: "error"; message: string };

export interface LiveImageInfo {
  id: string;
  request: ImageRequest;
  startedAt: number;
  events: SdEvent[];
}

/** Probe an image model (file or folder): family, companions found and
 *  missing, and the downloads that fill the gap. null = not an image model. */
export async function imageModelProbe(
  path: string,
  components?: Record<string, string>,
): Promise<ImageProbe | null> {
  return await invoke<ImageProbe | null>("image_model_probe", { path, components: components ?? null });
}

/** Generate with the loaded image model; events stream to `onEvent`. */
export async function imageGenerate(
  request: ImageRequest,
  onEvent: (ev: ImageEvent) => void,
): Promise<ImageRecord | null> {
  return asJob(async (job) => {
    // Pictures done so far, and of how many: one bar over the whole batch.
    let index = 0;
    let count = 1;
    const channel = new Channel<ImageEvent>();
    channel.onmessage = (ev) => {
      if (ev.type === "engine") {
        const e = ev.event;
        if (e.type === "stage" && e.count > 0) {
          index = e.index;
          count = e.count;
        } else if (e.type === "progress" && e.steps > 0 && e.stage === "sample") {
          job.update((index + e.step / e.steps) / count);
        }
      }
      onEvent(ev);
    };
    return await invoke<ImageRecord | null>("image_generate", { request, onEvent: channel });
  });
}

/** Stop the running generation: now, or once the current picture is done. */
export async function imageCancel(mode: "all" | "after_current" = "all"): Promise<void> {
  await invoke("image_cancel", { mode });
}

/** Rejoin a generation already running (after the page reloaded). */
export async function imageAttach(onEvent: (ev: ImageEvent) => void): Promise<LiveImageInfo | null> {
  const channel = new Channel<ImageEvent>();
  channel.onmessage = onEvent;
  return await invoke<LiveImageInfo | null>("image_attach", { onEvent: channel });
}

/** The default folder pictures are saved in (app-data/images). */
export async function imageOutputDir(): Promise<string> {
  return await invoke<string>("image_output_dir");
}

/** Put a picture on the clipboard as an image. */
export async function imageCopy(path: string): Promise<void> {
  await invoke("image_copy", { path });
}

/** Create or rename an image session (id supplied by the caller). */
export async function imageSessionSave(id: string, title: string): Promise<void> {
  await invoke("image_session_save", { id, title });
}

/** Every image session, pinned first, then most recently used. */
export async function imageSessionList(): Promise<ImageSession[]> {
  return (await invoke<ImageSession[]>("image_session_list")) ?? [];
}

export async function imageSessionGet(id: string): Promise<ImageSessionData | null> {
  return await invoke<ImageSessionData | null>("image_session_get", { id });
}

export async function imageSessionDraft(id: string, draft: string): Promise<void> {
  await invoke("image_session_draft", { id, draft });
}

export async function imageSessionRename(id: string, title: string): Promise<void> {
  await invoke("image_session_rename", { id, title });
}

export async function imageSessionSetPinned(id: string, pinned: boolean): Promise<void> {
  await invoke("image_session_set_pinned", { id, pinned });
}

/** Delete a session; `deleteFiles` also removes the pictures it made. */
export async function imageSessionDelete(id: string, deleteFiles: boolean): Promise<void> {
  await invoke("image_session_delete", { id, deleteFiles });
}

/** Ids of sessions whose prompts contain `query`. */
export async function imageSessionSearch(query: string): Promise<string[]> {
  return (await invoke<string[]>("image_session_search", { query })) ?? [];
}

/** Delete one round of a session. */
export async function imageGenerationDelete(id: string, deleteFiles: boolean): Promise<void> {
  await invoke("image_generation_delete", { id, deleteFiles });
}

/** Delete every image session. */
export async function imageHistoryClear(deleteFiles: boolean): Promise<void> {
  await invoke("image_history_clear", { deleteFiles });
}

export interface GpuInfo {
  name: string;
  /** Vulkan runtime budget on Linux, not physical VRAM capacity. */
  vramMb: number;
  /** Physical dedicated VRAM in MiB, when known. */
  dedicatedVramMb?: number;
  /** Vulkan device type; currently reported on Linux. */
  kind?: "discrete" | "integrated" | "virtual" | "other";
}

export interface HardwareInfo {
  cpu: string;
  cpuThreads: number;
  ramMb: number;
  gpu?: GpuInfo | null;
  /** Compiled GPU backend for the LLM ("Vulkan" | "CPU"). */
  gpuBackend: string;
}

export async function getHardwareInfo(): Promise<HardwareInfo> {
  return await invoke<HardwareInfo>("get_hardware_info");
}

export interface GpuUsage {
  usedMb: number;
  totalMb: number;
}

export async function getGpuUsage(): Promise<GpuUsage | null> {
  return await invoke<GpuUsage | null>("get_gpu_usage");
}

export interface UpdateInfo {
  available: boolean;
  /** The same version as this one, built again. */
  rebuilt?: boolean;
  current: string;
  latest: string;
  url?: string | null;
  notes?: string | null;
}

/** Check GitHub Releases for a newer version (never throws). */
export async function checkUpdate(): Promise<UpdateInfo> {
  return await invoke<UpdateInfo>("check_update");
}

// ---------- Runtimes: the engines, updated apart from the app ----------

export type RuntimeEngine = "llama" | "sd" | "audio" | "mlx";

export interface RuntimePack {
  engine: RuntimeEngine;
  version: string;
  platform: string;
  protocol: string;
  minApp: string;
  upstream: string;
  rev: string;
  /** The upstream commit's date (ISO). */
  date: string;
  url: string;
  size: number;
  sha256: string;
}

export interface RuntimeStatus {
  engine: RuntimeEngine;
  /** Runs as its own process, so a pack can replace it; llama.cpp cannot yet. */
  swappable: boolean;
  /** "bundled", or the pack version in use. */
  active: string;
  upstream: string;
  rev: string;
  date: string;
  /** A newer pack this app can use. */
  update: RuntimePack | null;
  /** A newer engine that needs a newer Chaty — that version. */
  needsApp: string | null;
}

export interface RuntimesInfo {
  autoUpdate: boolean;
  /** Unix seconds; 0 = never. */
  lastCheck: number;
  runtimes: RuntimeStatus[];
}

export interface RuntimeInstallProgress {
  downloaded: number;
  total: number | null;
  stage: "download" | "verify" | "start";
}

export async function runtimesInfo(): Promise<RuntimesInfo> {
  return await invoke<RuntimesInfo>("runtimes_info");
}

/** Fetch the newest list of runtime packs (signature-checked). */
export async function runtimesCheck(): Promise<RuntimesInfo> {
  return await invoke<RuntimesInfo>("runtimes_check");
}

/** Download, check and switch to the newest pack for `engine` — in use the
 *  next time that engine starts. */
export async function runtimesUpdate(
  engine: RuntimeEngine,
  onProgress?: (p: RuntimeInstallProgress) => void,
): Promise<RuntimesInfo> {
  return asJob(async (job) => {
    const ch = new Channel<RuntimeInstallProgress>();
    ch.onmessage = (p) => {
      job.update(p.stage === "download" && p.total ? p.downloaded / p.total : null);
      onProgress?.(p);
    };
    return await invoke<RuntimesInfo>("runtimes_update", { engine, onProgress: ch });
  });
}

export async function runtimesUseBundled(engine: RuntimeEngine): Promise<RuntimesInfo> {
  return await invoke<RuntimesInfo>("runtimes_use_bundled", { engine });
}

export async function runtimesSetAuto(on: boolean): Promise<RuntimesInfo> {
  return await invoke<RuntimesInfo>("runtimes_set_auto", { on });
}

/** With automatic updates on, look for newer engines now (in the background;
 *  `runtime-checked` / `runtime-progress` / `runtime-updated` follow). */
export async function runtimesAutoPass(): Promise<void> {
  await invoke("runtimes_auto_pass");
}

/** How far the new version's download has got. */
export interface UpdateProgress {
  downloaded: number;
  /** null when the server does not say how big it is. */
  total: number | null;
}

/** Download the installer — reporting how far it has got — and launch it
 *  (the app will exit). */
export async function runUpdate(url: string, onProgress?: (p: UpdateProgress) => void): Promise<void> {
  await asJob(async (job) => {
    const onProgressCh = new Channel<UpdateProgress>();
    onProgressCh.onmessage = (p) => {
      job.update(p.total ? p.downloaded / p.total : null);
      onProgress?.(p);
    };
    await invoke("run_update", { url, onProgress: onProgressCh });
  });
}

/** The words for an update's download so far: "42%", or the megabytes when
 *  the size is not known. */
export function updateProgressText(p: UpdateProgress | null): string {
  if (!p) return "";
  if (p.total && p.total > 0) return `${Math.min(100, Math.floor((p.downloaded / p.total) * 100))}%`;
  return `${(p.downloaded / 1e6).toFixed(1)} MB`;
}

export interface GenStats {
  promptTokens: number;
  completionTokens: number;
  tokensPerSecond: number;
  /** Why generation ended: "eos" | "length" | "context" | "stop" | "cancelled". */
  stopReason: string;
}

// ---------- Local RAG (knowledge base) ----------

export interface RagStatus {
  modelReady: boolean;
  docs: number;
  chunks: number;
}

export interface RagDoc {
  id: number;
  name: string;
  chunks: number;
  /** Whether this document participates in retrieval (custom query scope). */
  enabled: boolean;
}

export interface RagHit {
  docName: string;
  seq: number;
  text: string;
  score: number;
}

export interface RagProgress {
  /** "extract" | "wait" (for the model, which is answering) | "vision" |
   *  "embed" | "done" */
  phase: string;
  frac: number;
}

export async function ragStatus(): Promise<RagStatus> {
  return invoke<RagStatus>("rag_status");
}

export async function ragListDocuments(): Promise<RagDoc[]> {
  return invoke<RagDoc[]>("rag_list_documents");
}

export async function ragRemoveDocument(id: number): Promise<void> {
  await invoke("rag_remove_document", { id });
}

/** Empty the whole knowledge base (all documents + chunks). */
export async function ragClearAll(): Promise<void> {
  await invoke("rag_clear_all");
}

export async function ragSetDocEnabled(id: number, enabled: boolean): Promise<void> {
  await invoke("rag_set_doc_enabled", { id, enabled });
}

/** Concatenated text from the enabled KB documents (for podcast transcript). */
export async function ragCorpus(maxChars?: number): Promise<string> {
  return invoke<string>("rag_corpus", { maxChars });
}

export interface RagDocText {
  name: string;
  text: string;
}

/** Per-document text from the enabled KB (fair per-file budget) — for grounding
 *  an overview report with one citation per file. */
export async function ragCorpusDocs(maxChars?: number): Promise<RagDocText[]> {
  return invoke<RagDocText[]>("rag_corpus_docs", { maxChars });
}

/** Tell the backend the page has booted. A second call in one process lifetime
 *  is the webview having reloaded — see `note_frontend_ready`. */
/** The page is drawn: its window can be seen. */
export async function windowReady(): Promise<void> {
  await invoke("window_ready");
}

export async function noteFrontendReady(): Promise<void> {
  await invoke("note_frontend_ready");
}

export async function ragSearch(query: string, k?: number): Promise<RagHit[]> {
  return invoke<RagHit[]>("rag_search", { query, k });
}

export async function ragAddDocument(
  path: string,
  onProgress: (p: RagProgress) => void,
  /** When ingesting from a folder, the selected folder path — the document is
   *  then named by its path relative to that folder (preserving structure). */
  root?: string,
  /** Send a document's embedded images to the vision model. Costs a vision run
   *  per image on top of the resident chat model; off indexes the text alone. */
  captionImages?: boolean,
  /** Whether it was read: one of a folder that has not changed is not. */
): Promise<boolean> {
  const channel = new Channel<RagProgress>();
  channel.onmessage = onProgress;
  return invoke<boolean>("rag_add_document", {
    path,
    root: root ?? null,
    captionImages: captionImages ?? null,
    onProgress: channel,
  });
}

/** Drop the document being read, and have its call end. */
export async function ragStopIndexing(): Promise<void> {
  await invoke("rag_stop_indexing");
}

/** Recursively list ingestable files under a folder (for folder import). */
export async function ragListSupportedFiles(dir: string): Promise<string[]> {
  return invoke<string[]>("rag_list_supported_files", { dir });
}

// ---------- Agentic coding (Code mode) ----------
// All file/bash ops are confined to the workspace on the Rust side; paths that
// escape it are rejected. Bash is sandboxed (seatbelt) on macOS.

export interface AgentDirEntry {
  name: string;
  isDir: boolean;
  size: number;
}

export interface AgentBashResult {
  stdout: string;
  stderr: string;
  code: number;
  timedOut: boolean;
  /** Set when a still-running dev server was auto-moved to the background:
   *  the background job's id (see agent.rs run_bash). */
  bgId?: number;
  /** With bgId: the command stopped to ask for input (or only works typed
   *  into) and waits in the background for bg_input. */
  awaitingInput?: boolean;
  /** The line it stopped on, when that reads as a question. */
  prompt?: string;
  /** It waits for keys (a menu, an editor), not a line of text. */
  keyMode?: boolean;
  /** With bgId: the command itself finished (`code` is its exit); the job is
   *  what it left running behind it (a `cmd &` child, a forked helper). */
  detached?: boolean;
}

export async function agentSetWorkspace(path: string): Promise<string> {
  return invoke<string>("agent_set_workspace", { path });
}
/** Language for model-visible tool output (Rust renders one language, not both). */
export async function agentSetLang(lang: "zh" | "en"): Promise<void> {
  return invoke<void>("agent_set_lang", { lang });
}
/** A shell commands can run in, as found on this machine. */
export interface ShellInfo {
  id: string;
  name: string;
  path: string;
  default: boolean;
}

/** The shells installed here, the platform default first. */
export async function agentShells(): Promise<ShellInfo[]> {
  return invoke<ShellInfo[]>("agent_shells");
}

/** Run commands in this shell (null = the platform default). Returns the list
 *  it chose from, so a choice that is no longer installed is visible. */
export async function agentSetShell(id: string | null): Promise<ShellInfo[]> {
  return invoke<ShellInfo[]>("agent_set_shell", { id });
}

export async function agentSetEditAnchorsIpc(on: boolean): Promise<void> {
  return invoke<void>("agent_set_edit_anchors", { on });
}
export async function agentEditLines(path: string, edits: unknown): Promise<string> {
  return invoke<string>("agent_edit_lines", { path, edits });
}
export async function agentGetWorkspace(): Promise<string | null> {
  return invoke<string | null>("agent_get_workspace");
}
/** Session directory grants: access beyond the workspace, user-approved. */
export async function agentGrantDir(path: string): Promise<string> {
  return invoke<string>("agent_grant_dir", { path });
}
export async function agentRevokeDir(path: string): Promise<void> {
  await invoke("agent_revoke_dir", { path });
}
export async function agentListGrants(): Promise<string[]> {
  return invoke<string[]>("agent_list_grants");
}
export async function agentClearGrants(): Promise<void> {
  await invoke("agent_clear_grants");
}
/** Live upstream support layer for an official directory-shaped skill
 *  (skill sync). null when offline / disabled / never synced — bundled files
 *  are always the fallback. */
export async function skillLiveSupport(
  name: string,
): Promise<{ rev: string; files: { path: string; text: string }[] } | null> {
  return ((await invoke("skill_live_support", { name })) as { rev: string; files: { path: string; text: string }[] } | null) ?? null;
}

export async function agentReadFile(
  path: string,
  offset?: number,
  limit?: number,
  maxChars?: number,
  symbol?: string,
): Promise<string> {
  return invoke<string>("agent_read_file", { path, offset, limit, maxChars, symbol });
}

/** A file's text as it is on disk (no anchors, no page footer) — for diff snapshots. */
export async function agentReadFileRaw(path: string): Promise<string> {
  return invoke<string>("agent_read_file_raw", { path });
}

/** Extract text (+ cached embedded images) from a workspace document —
 *  pdf / docx / xlsx / pptx. Scanned PDFs get automatic OCR. */
export async function agentReadDoc(path: string, offset?: number): Promise<string> {
  return await invoke<string>("agent_read_doc", { path, offset: offset ?? null });
}

/** Run the minimal set of tests related to the changed files, summarized. */
export async function agentValidateChange(files?: string[]): Promise<string> {
  return await invoke<string>("agent_validate_change", { files: files ?? null });
}

/** One-call repo orientation digest (README lede, manifests, tree, census). */
export async function agentUnderstandRepo(): Promise<string> {
  return await invoke<string>("agent_understand_repo");
}
export async function agentWriteFile(path: string, content: string): Promise<string> {
  return invoke<string>("agent_write_file", { path, content });
}
export async function agentEditFile(
  path: string,
  oldString: string,
  newString: string,
  replaceAll?: boolean,
): Promise<string> {
  return invoke<string>("agent_edit_file", { path, oldString, newString, replaceAll });
}
export async function agentListDir(path?: string): Promise<AgentDirEntry[]> {
  return invoke<AgentDirEntry[]>("agent_list_dir", { path });
}
export async function agentGlob(pattern: string): Promise<string[]> {
  return invoke<string[]>("agent_glob", { pattern });
}
/** Filename search for the @-mention picker (substring, best match first, capped, skips VCS/build dirs). */
export async function agentListFiles(query?: string, limit?: number): Promise<string[]> {
  return invoke<string[]>("agent_list_files", { query, limit });
}
/** Those of `paths` that are no longer on disk. */
export async function agentGoneFiles(paths: string[]): Promise<string[]> {
  return invoke<string[]>("agent_gone_files", { paths });
}

/** Fused, file-ranked code search digest (BM25 + filename + exact-phrase,
 *  with matching definition lines) — ready to show the model as-is. */
export async function agentSearchCode(query: string, k?: number): Promise<string> {
  return invoke<string>("agent_search_code", { query, k });
}

// ---------- Background commands (Code mode) ----------

export interface AgentBgInfo {
  id: number;
  command: string;
  running: boolean;
  code?: number | null;
  /** Stopped on request rather than ended by itself. */
  killed?: boolean;
  /** Running time — up to now while it runs, up to its end once it ended. */
  elapsedSecs: number;
  tail: string;
  /** Running and able to take typed input (agentBgInput). For such a job the
   *  tail is the terminal screen. */
  interactive?: boolean;
  /** …in a terminal of its own: a REPL, an editor, a questionnaire — not a
   *  server, which takes input too and has no use for it. */
  terminal?: boolean;
  /** The port it serves on, where that could be told. */
  listening?: number;
  /** …and waits for keys (a menu, an editor) rather than a line. */
  keyMode?: boolean;
}

/** Start a background command; returns its id immediately. `interactive`
 *  runs it in a terminal of its own, to be typed into. */
export async function agentBashBg(command: string, interactive?: boolean): Promise<number> {
  return invoke<number>("agent_bash_bg", { command, interactive });
}
/** Type into a running background command: `text` as written, then named
 *  `keys`; Enter after the text unless `enter` says otherwise. Resolves once
 *  the job has answered, with what it now shows. */
export async function agentBgInput(
  id: number,
  text?: string,
  keys?: string[],
  enter?: boolean,
): Promise<AgentBgInfo> {
  return invoke<AgentBgInfo>("agent_bg_input", { id, text, keys, enter });
}
/** Current status + output tail of one background command. */
export async function agentBgOutput(id: number): Promise<AgentBgInfo> {
  return invoke<AgentBgInfo>("agent_bg_output", { id });
}
/** Kill a background command (whole process tree). */
export async function agentBgKill(id: number): Promise<string> {
  return invoke<string>("agent_bg_kill", { id });
}
/** Finished-but-unreported background commands (each returned exactly once). */
export async function agentBgReap(): Promise<AgentBgInfo[]> {
  return invoke<AgentBgInfo[]>("agent_bg_reap");
}
/** Every background command the tasks panel shows: running first, then finished. */
export async function agentBgAll(): Promise<AgentBgInfo[]> {
  return invoke<AgentBgInfo[]>("agent_bg_all");
}
/** One background command with all the output it still holds (in `tail`). */
export async function agentBgLog(id: number): Promise<AgentBgInfo> {
  return invoke<AgentBgInfo>("agent_bg_log", { id });
}
/** Tell the agent which Code session it is working for: background commands
 *  started from now on belong to it, and the tasks panel shows only its own. */
export async function agentSetSession(id: string): Promise<void> {
  await invoke("agent_set_session", { id });
}
/** Clear finished background commands from the tasks panel; returns how many. */
export async function agentBgClearFinished(): Promise<number> {
  return invoke<number>("agent_bg_clear_finished");
}

// ---------- Checkpoints (Code mode rewind) ----------

/** Open a checkpoint for the coming turn; agent writes/edits journal into it. */
export async function agentCheckpointBegin(): Promise<number> {
  return invoke<number>("agent_checkpoint_begin");
}
/** One file a turn changed, net (see `agentCheckpointChanges`). */
export interface CpChange {
  /** Absolute path — what undo is keyed by. */
  path: string;
  /** Relative to the workspace when inside it. */
  rel: string;
  before?: string | null;
  after?: string | null;
  created: boolean;
  deleted: boolean;
  binary: boolean;
}
/** Every file checkpoint `id`'s turn changed, net of edits it took back. */
export async function agentCheckpointChanges(id: number): Promise<CpChange[]> {
  return invoke<CpChange[]>("agent_checkpoint_changes", { id });
}
/** Undo one file of a turn, byte for byte, from the turn's checkpoint. */
export async function agentCheckpointRevertFile(id: number, path: string): Promise<void> {
  await invoke("agent_checkpoint_revert_file", { id, path });
}
/** Put a workspace file back from a kept copy (null = remove it). Not journaled. */
export async function agentRestoreFile(path: string, content: string | null): Promise<void> {
  await invoke("agent_restore_file", { path, content });
}
/** Restore the workspace to the state before checkpoint `id` (reverts newer turns too). */
export async function agentCheckpointRevertTo(id: number): Promise<string> {
  return invoke<string>("agent_checkpoint_revert_to", { id });
}
/** Literal keyword search across file names AND contents (no regex). */
export async function agentSearchFiles(query: string, path?: string, namesOnly?: boolean): Promise<string> {
  return invoke<string>("agent_search_files", { query, path, namesOnly });
}

export async function agentGrep(pattern: string, path?: string, glob?: string): Promise<string> {
  return invoke<string>("agent_grep", { pattern, path, glob });
}
export async function agentBash(
  command: string,
  timeoutSecs?: number,
  /** User's sudo password, when a sudo command was approved — piped to
   *  `sudo -S` on stdin, never placed in argv or logs. */
  sudoPassword?: string,
): Promise<AgentBashResult> {
  return invoke<AgentBashResult>("agent_bash", {
    command,
    timeoutSecs,
    sudoPassword: sudoPassword ?? null,
  });
}

// ---------- Code-mode session persistence ----------

export interface CodeSessionMeta {
  id: string;
  title: string;
  workspace: string | null;
  updatedAt: number;
}

/** Persist a whole coding session as a JSON blob (frontend owns the shape). */
export async function codeSessionSave(
  id: string,
  title: string,
  workspace: string | null,
  data: string,
): Promise<void> {
  await invoke("code_session_save", { id, title, workspace, data });
}
export async function codeSessionList(): Promise<CodeSessionMeta[]> {
  return invoke<CodeSessionMeta[]>("code_session_list");
}
export async function codeSessionLoad(id: string): Promise<string | null> {
  return invoke<string | null>("code_session_load", { id });
}
/** Code sessions whose words contain `query`, most recent first — the
 *  sidebar's search (titles are matched as the user types). */
export async function codeSessionFind(query: string): Promise<string[]> {
  return (await invoke<string[]>("code_session_find", { query })) ?? [];
}
/** Name a Code session by hand (its place in the list stays). */
export async function codeSessionRename(id: string, title: string): Promise<void> {
  await invoke("code_session_rename", { id, title });
}
export async function codeSessionDelete(id: string): Promise<void> {
  await invoke("code_session_delete", { id });
}

/** One place in a past session's transcript where the words were found. */
export interface SessionHit {
  sessionId: string;
  title: string;
  updatedAt: number;
  /** 1-based position of the message inside that session. */
  turn: number;
  /** "user", "assistant", or the tool the step called. */
  role: string;
  text: string;
  /** Set when the hit is inside a tool step: its id (read the whole result
   *  with codeStepTextGet) and whether that step succeeded. */
  stepId?: string | null;
  status?: string | null;
}

/** One tool step of a past turn, named but not spelled out. */
export interface HistoryStep {
  stepId: string;
  name: string;
  args: string;
  status: string;
  resultChars: number;
  /** What the model said with this call, outside its reasoning. */
  said?: string;
}

export interface HistoryTurn {
  turn: number;
  role: string;
  text: string;
  steps: HistoryStep[];
  /** Words said with a call that has no step (a plan update), after how many steps. */
  said?: { after: number; text: string }[];
}

export interface HistoryRead {
  sessionId: string;
  title: string;
  updatedAt: number;
  totalTurns: number;
  turns: HistoryTurn[];
}

/** Read a past session back — the whole thing, or one turn of it. Tool steps
 *  come back named, with their outcome; their results are read one at a time
 *  with codeStepTextGet. */
export async function codeSessionRead(
  sessionId: string,
  turn?: number,
  textCap?: number,
): Promise<HistoryRead | null> {
  return invoke<HistoryRead | null>("code_session_read", { sessionId, turn, textCap });
}

/** Search past coding sessions — this one beyond what the context still
 *  holds, one the user pointed at (`sessionId`), or all of them. An empty
 *  query with a session asks what that session was about. */
export async function codeSessionSearch(
  query: string,
  sessionId?: string,
  limit?: number,
): Promise<SessionHit[]> {
  return invoke<SessionHit[]>("code_session_search", { query, sessionId, limit });
}
/** The exact text the model was given for a code step, kept apart from the
 *  session so its card can show it when opened. */
export async function codeStepTextPut(sessionId: string, stepId: string, text: string): Promise<void> {
  await invoke("code_step_text_put", { sessionId, stepId, text });
}
export async function codeStepTextGet(sessionId: string, stepId: string): Promise<string | null> {
  return invoke<string | null>("code_step_text_get", { sessionId, stepId });
}

export async function ragDownloadModel(
  onProgress: (p: DownloadProgress) => void,
): Promise<void> {
  await asJob(async (job) => {
    await invoke("rag_download_model", { endpoint: hfBase(), onProgress: downloadChannel(job, onProgress) });
  });
}

/** Reveal the writable models folder in Finder/Explorer (creates it if needed). */
export async function openModelsDir(): Promise<string> {
  return invoke<string>("open_models_dir");
}

/** Where models are kept, and whether a chosen folder is currently reachable. */
export interface ModelsRootInfo {
  /** The folder the user chose, if any — reported even when it is missing, so
   *  Settings can say "not reachable" instead of quietly showing the default. */
  custom: string | null;
  /** Where models are actually read from and written to right now. */
  effective: string;
  /** False when a chosen folder is not there (disk unplugged, share down). */
  available: boolean;
}

export async function getModelsRoot(): Promise<ModelsRootInfo> {
  return invoke<ModelsRootInfo>("get_models_root");
}

/** What a models-folder change did to the picker. */
export interface ModelsRootChange {
  /** Models that were listed before and are not any more: they live in the
   *  locations this choice replaced. Nothing was moved or deleted. */
  hidden: number;
}

/** Choose where models live; `null` restores the default folder. Rejects a
 *  folder that does not exist or cannot be written to, so the failure surfaces
 *  here rather than on some later download. */
export async function setModelsRoot(path: string | null): Promise<ModelsRootChange> {
  return invoke<ModelsRootChange>("set_models_root", { path });
}

/** Reveal the app data folder (DB, models, indexes) for manual backup. */
export async function openDataDir(): Promise<string> {
  return invoke<string>("open_data_dir");
}

/** Write an HTML doc and open it in the default browser (used to export a Deep
 *  Research report → print to PDF, since WKWebView can't print itself). */
export async function openHtmlReport(html: string, name?: string): Promise<string> {
  return invoke<string>("open_html_report", { html, name });
}

/** Canvas session persistence: one JSON per opened document (key = content
 *  hash), so version history survives an app restart. */
export async function canvasSessionSave(key: string, data: string): Promise<void> {
  await invoke("canvas_session_save", { key, data });
}
export async function canvasSessionLoad(key: string): Promise<string | null> {
  return invoke<string | null>("canvas_session_load", { key });
}

/** Open a URL/file in the default browser. Routed through Rust (fork-free
 *  posix_spawn) instead of the opener plugin, which forks and crashes libmalloc
 *  in this multithreaded WebKit process on macOS. */
export async function openExternal(target: string): Promise<void> {
  return invoke<void>("open_external", { target });
}

/** Native webview page zoom (Settings → UI scale). CSS `zoom` breaks fixed/vw
 *  layout, so the platform zoom does the scaling instead. */
export async function setUiZoom(factor: number): Promise<void> {
  return invoke<void>("set_ui_zoom", { factor });
}

export type StreamEvent =
  | { type: "started" }
  /** Prompt-processing progress (long prefills only): `processed`/`total` prompt tokens. */
  | { type: "prefill"; processed: number; total: number }
  | { type: "token"; text: string }
  | { type: "done"; stats: GenStats }
  | { type: "error"; message: string };

/**
 * Open a native folder picker and return the absolute path. Folders are the
 * one loading entry point — GGUF (main + optional mmproj) and MLX
 * (config.json + safetensors) alike; the backend resolves the format.
 */
export async function pickModelFolder(): Promise<string | null> {
  const selected = await open({ multiple: false, directory: true });
  return typeof selected === "string" ? selected : null;
}

/**
 * Load a GGUF. `gpuLayers`: omit/-1 = auto‑tune by VRAM, 0 = CPU, n = n layers.
 * `nCtx`: omit = as long as memory holds (up to the trained length), n = desired context window
 * (clamped to the model's trained length).
 */
export interface LoadProgress {
  /** "eject" (freeing the old model) | "rewrite" (a GGUF converted to the
   *  layout llama.cpp reads, once) | "weights" (loading) | "ready". */
  phase: string;
  frac: number;
}

/// `speculative` is required rather than optional on purpose. It is a property
/// of the loaded engine, which chat and code mode share — one of them cannot
/// have the head and the other not — so the only way the two could ever
/// disagree is a load path that forgot to pass the setting. Requiring it here
/// makes that a compile error instead of something to notice later.
export async function loadModel(
  path: string,
  gpuLayers: number | undefined,
  nCtx: number | undefined,
  speculative: boolean,
  onProgress?: (p: LoadProgress) => void,
  /** How an image model is loaded; ignored for chat models. */
  image?: ImageLoadOptions,
  /** How a music model is loaded; ignored for every other kind. */
  music?: MusicLoadOptions,
): Promise<ModelInfo> {
  return asJob(async (job) => {
    const channel = new Channel<LoadProgress>();
    channel.onmessage = (p) => {
      // The weights are the long part; ejecting the old model is not counted.
      job.update(p.phase === "weights" ? p.frac : null);
      onProgress?.(p);
    };
    return await invoke<ModelInfo>("load_model", {
      path,
      gpuLayers,
      nCtx,
      speculative,
      image: image ?? null,
      music: music ?? null,
      onProgress: channel,
    });
  });
}

export async function getModel(): Promise<ModelInfo | null> {
  return await invoke<ModelInfo | null>("get_model");
}

/** Unload the active model and return to the empty state (frees its memory). */
export async function ejectModel(): Promise<void> {
  await invoke("eject_model");
}

/** What a load stopped by `cancelModelLoad` rejects with. */
export const LOAD_CANCELLED = "LOAD_CANCELLED";

/** Stop the model load in progress, at whatever stage: its engine is ended,
 *  and the app is left with no model (the old one went as the load began). */
export async function cancelModelLoad(): Promise<void> {
  await invoke("cancel_load");
}

export interface ModelEntry {
  name: string;
  path: string;
  sizeMb?: number;
  /** Paired vision encoder (mmproj) path, for the picker's vision badge. */
  mmproj?: string | null;
  /** Weight format: "gguf" (llama.cpp), "mlx" (Apple-Silicon sidecar folder)
   *  or "safetensors" (an image model's denoiser). */
  format?: "gguf" | "mlx" | "safetensors";
  /** Vision-capable once loaded (GGUF: paired mmproj; MLX: built-in tower). */
  vision?: boolean;
  /** "image" = a text-to-image model (opens the image studio), "music" = a
   *  text-to-music model (opens the music studio). */
  kind?: "chat" | "image" | "music";
  /** An image or music model's family, for the badge. */
  family?: string | null;
  /** What an image model still lacks (before hand-picked ones), or a music
   *  model's missing files; of a chat model, the files that are not there or
   *  were cut short. */
  missing?: string[];
}

/** A chat model whose files are not all there: it does not load. */
export const isCutShort = (m: ModelEntry): boolean => (m.kind ?? "chat") === "chat" && (m.missing?.length ?? 0) > 0;

// ---- HuggingFace endpoint (Settings → Model) ----
// The official host, or a path-compatible mirror like https://hf-mirror.com
// for networks where huggingface.co is unreachable. App.tsx mirrors the
// setting here; every HF-touching call below sends it to the backend.

export const HF_OFFICIAL = "https://huggingface.co";

let hfEndpoint = HF_OFFICIAL;

/** Mirror the Settings value into this module (empty/invalid → official). */
export function setHfEndpoint(url: string | undefined | null): void {
  const clean = (url ?? "").trim().replace(/\/+$/, "");
  hfEndpoint = /^https?:\/\/.+/.test(clean) ? clean : HF_OFFICIAL;
}

/** The active HF base URL (no trailing slash). */
export function hfBase(): string {
  return hfEndpoint;
}

export type DownloadProgress =
  | { type: "progress"; downloaded: number; total: number }
  /** The connection is gone, and is being tried again. */
  | { type: "waiting" }
  /** `fresh`: there was no such file before. */
  | { type: "done"; path: string; fresh?: boolean }
  | { type: "error"; message: string };

/** Download a GGUF into the models folder, streaming progress to `onProgress`. */
export async function downloadModel(
  url: string,
  filename: string,
  onProgress: (p: DownloadProgress) => void,
  /** Optional folder under models/ — the vision-model layout (main + mmproj side by side). */
  subdir?: string,
  /** An existing model folder to download into instead (an image model's
   *  companions go beside it). Must be inside a models root. */
  dir?: string,
  /** The files this one belongs with and their size in all: room for them is
   *  looked for before the first. */
  group?: { files: string[]; bytes: number },
  /** What `cancelDownload` calls it, where the file's name is not enough. */
  key: string = filename,
): Promise<void> {
  await asJob(async (job) => {
    await invoke("download_model", {
      url,
      filename,
      subdir: subdir ?? null,
      dir: dir ?? null,
      group: group ?? null,
      key,
      onProgress: downloadChannel(job, onProgress),
    });
  });
}

/** A download's progress, to its caller and onto the Dock icon. */
function downloadChannel(job: Job, onProgress: (p: DownloadProgress) => void): Channel<DownloadProgress> {
  const channel = new Channel<DownloadProgress>();
  channel.onmessage = (p) => {
    if (p.type === "progress") job.update(p.total > 0 ? p.downloaded / p.total : null);
    onProgress(p);
  };
  return channel;
}

/** Sentinel rejection message of a user-cancelled download. */
export const DOWNLOAD_CANCELLED = "DOWNLOAD_CANCELLED";

// ---- HF model store (search / browse / quant-level detail) ----

export interface HfModelHit {
  /** Repo id, `owner/name`. */
  id: string;
  name: string;
  author: string;
  downloads: number;
  likes: number;
  updatedAt: string;
  vision: boolean;
  /** A text-to-image model. */
  image?: boolean;
  /** A text-to-music model. */
  music?: boolean;
  paramsB?: number | null;
}

/** One downloadable variant — a GGUF quant (maybe multi-part) or the MLX build. */
export interface QuantOption {
  label: string;
  size: number;
  /** Repo-relative paths in download order; empty for MLX (whole-repo unit). */
  files: string[];
  /** What comes along, estimated (a music model's VAE, configs, parts). */
  extra?: number;
}

export interface HfModelDetail {
  id: string;
  format: "gguf" | "mlx";
  vision: boolean;
  paramsB?: number | null;
  arch?: string | null;
  quants: QuantOption[];
  mmproj?: string | null;
  mmprojSize: number;
  readme: string;
  totalRamMb: number;
  /** A text-to-image model. */
  image?: boolean;
  /** Its VAE / text encoder, fetched into the same folder with the quant. */
  companions?: ImageSuggestion[];
  /** An image model needing a file nothing here downloads — added by hand
   *  after the download. */
  imageIncomplete?: boolean;
  /** Why Chaty could not run it once downloaded; absent = no known obstacle. */
  unsupported?: string | null;
  /** A text-to-music model. */
  music?: boolean;
  /** Its music family's name ("YuE2"). */
  musicFamily?: string | null;
  /** The repo files are fetched from (`id` may name a folder inside it). */
  repo?: string;
}

/** One of the store's lists. When Hugging Face could not list models just
 *  now, `error` says why and `hits` are what could be shown instead: the
 *  storefront as last fetched (`cachedAt`, ms), or only the official music
 *  packages (no `cachedAt`). */
export interface HfShelf {
  hits: HfModelHit[];
  error?: string | null;
  cachedAt?: number | null;
}

/** Search/browse HF models. Empty query = trending storefront. */
export async function hfSearch(
  query: string,
  format: "gguf" | "mlx",
  sort: "trending" | "downloads" | "likes" | "updated",
  /** "text" = text-output models including Vision; other tasks = studios. */
  task: "all" | "text" | "image" | "music" = "all",
): Promise<HfShelf> {
  return await invoke<HfShelf>("hf_search", {
    query,
    format,
    sort,
    limit: 30,
    endpoint: hfEndpoint,
    task,
  });
}

/** Quant-level detail for one repo (auto-detects MLX when it has no GGUFs). */
export async function hfModelDetail(repo: string, format: "gguf" | "mlx"): Promise<HfModelDetail> {
  return await invoke<HfModelDetail>("hf_model_detail", { repo, format, endpoint: hfEndpoint });
}

/** The author's official HF avatar URL (org or user), or null. */
export async function hfAuthorAvatar(author: string): Promise<string | null> {
  return await invoke<string | null>("hf_author_avatar", { author });
}

/** Resolve-URL for a repo file (store downloads reuse the file downloader).
 *  Follows the configured HF endpoint. */
export function hfResolveUrl(repo: string, path: string): string {
  return `${hfEndpoint}/${repo}/resolve/main/${path}?download=true`;
}

/**
 * Download a whole MLX repo into `models/<Name>/` with aggregate progress.
 * Cancel with `cancelDownload(key)`.
 * Resolves to the model folder path.
 */
export async function downloadMlxRepo(
  repo: string,
  onProgress: (p: DownloadProgress) => void,
  key: string,
): Promise<string> {
  return asJob(async (job) =>
    invoke<string>("download_mlx_repo", {
      repo,
      endpoint: hfEndpoint,
      key,
      onProgress: downloadChannel(job, onProgress),
    }),
  );
}

/** Folder name for the vision-model layout ("owner/Name-GGUF" → "Name"). */
export function modelFolderFor(repo: string): string {
  const base = repo.split("/").filter(Boolean).pop() ?? repo;
  const clean = base.replace(/-gguf$/i, "").replace(/[/\\:*?"<>|]/g, "_").trim();
  return clean || "model";
}

/** Ask an in-flight `downloadModel` or `downloadMlxRepo` to stop (partial file
 *  removed), by the key it was given — a file's name where none was. */
export async function cancelDownload(key: string): Promise<void> {
  await invoke("cancel_download", { key });
}

/** Take away what a download stopped or put away had brought into `folder`:
 *  of `files` what is unfinished, and `parts`, those of a split model. */
export async function discardDownload(folder: string, files: string[], parts: string[]): Promise<void> {
  await invoke("discard_download", { folder, files, parts });
}

/** Ask the in-flight knowledge-base embedding-model download to stop. */
export async function ragCancelDownload(): Promise<void> {
  await invoke("cancel_download", { key: "rag-embed" });
}

/** List `.gguf` models found in the install/app-data `models/` folders. */
export async function listModels(): Promise<ModelEntry[]> {
  return await invoke<ModelEntry[]>("list_models");
}

/** Permanently delete a GGUF file from the models folder (not the active one). */
export async function deleteModelFile(path: string): Promise<void> {
  await invoke("delete_model_file", { path });
}

/** Re-label the system-tray menu to the given UI language. */
export async function setTrayLanguage(lang: string): Promise<void> {
  await invoke("set_tray_language", { lang });
}

/**
 * Stream a completion. `onEvent` fires for every backend event; the returned
 * promise resolves when generation has fully finished.
 */
export async function generate(
  request: GenRequest,
  onEvent: (event: StreamEvent) => void,
  /** Where the reply belongs. With it, the app owns the turn: generation is
   *  not stopped by this page going away, and a page that comes back can pick
   *  the stream up where it left off. */
  save?: { conversationId: string; messageId: string; model?: string; sources?: SearchResult[] },
): Promise<void> {
  const tagged =
    save?.conversationId && !request.params?.keepTag && !request.params?.scratch
      ? { ...request, params: { ...request.params, keepTag: save.conversationId } }
      : request;
  await asJob(
    async () => {
      const channel = new Channel<StreamEvent>();
      channel.onmessage = onEvent;
      await invoke("generate", { request: tagged, save: save ?? null, onEvent: channel });
    },
    { show: false },
  );
}

export function utf8Length(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** Have the engine read what the next new conversation begins with (`opening`,
 *  the start of its system message) while nothing else is asked of it, so that
 *  its first word does not wait for that. It steps aside for whatever is asked
 *  next, keeping what it had read. `params`: what the reply will be asked for
 *  with, as far as it changes how the prompt is written (thinking, effort).
 *  Says nothing, and fails quietly: it is only ever a head start. */
export async function primeOpening(opening: string, params: Pick<GenParams, "think" | "effort">): Promise<void> {
  if (!opening.trim()) return;
  await invoke("prime_opening", {
    request: {
      messages: [
        { role: "system", content: opening },
        { role: "user", content: "." },
      ],
      // An engine that does not know what `prime` asks writes one token.
      params: { ...params, prime: true, opening: utf8Length(opening), maxTokens: 1, temperature: 0 },
    },
  }).catch(() => {});
}

/** A conversation's cache that a model's engine saved: `model` holds the
 *  cache of conversation (or Code session) `tag`, last used at `at` (ms). */
export interface KeptCache {
  model: string;
  tag: string;
  at: number;
}

/** What each model's engine saved of the conversations it ran, as of its
 *  last unload (the model loaded now: as of before it). */
export async function keptCaches(): Promise<KeptCache[]> {
  return await invoke<KeptCache[]>("kept_caches");
}

/** Settings → Model → Cache: whether what is kept of conversations and Code
 *  sessions goes to disk, and the bytes it takes there. */
export interface KeepDiskState {
  on: boolean;
  bytes: number;
}

export async function keepDiskGet(): Promise<KeepDiskState> {
  return await invoke<KeepDiskState>("keep_disk_get");
}

/** Off, what is on disk goes. */
export async function keepDiskSet(on: boolean): Promise<void> {
  await invoke("keep_disk_set", { on });
}

/** What is on disk goes; what the loaded model holds in memory stays. */
export async function keepDiskClear(): Promise<void> {
  await invoke("keep_disk_clear");
}

/** The Code session in view, for the model menu (CodeMode sets it). */
let codeSessionInView = "";
export function setCodeSessionInView(sid: string) {
  codeSessionInView = sid;
}
export function codeSessionInViewNow(): string {
  return codeSessionInView;
}

/** A turn that was still generating when this page loaded. */
export interface LiveTurnInfo {
  conversationId: string;
  messageId: string;
  /** Everything generated before this page arrived. */
  text: string;
}

/** Take over an in-flight turn, if there is one.
 *
 *  Called once as the interface comes up. Normally there is nothing and this
 *  answers null. After the webview was replaced mid-generation there is: the
 *  app kept generating, and this hands over the text so far and makes this
 *  page the listener for the rest. */
export async function attachGeneration(
  onEvent: (event: StreamEvent) => void,
): Promise<LiveTurnInfo | null> {
  const channel = new Channel<StreamEvent>();
  channel.onmessage = onEvent;
  return (await invoke("attach_generation", { onEvent: channel })) as LiveTurnInfo | null;
}

/** Request the in-flight generation to stop early. */
export async function cancelGeneration(): Promise<void> {
  await invoke("cancel_generation");
}

/** End the thought the reply being written is in; it answers from there. */
export async function skipThinking(): Promise<void> {
  await invoke("skip_thinking");
}

// ---------- Conversation persistence ----------

export interface Conversation {
  id: string;
  title: string;
  modelPath?: string | null;
  createdAt: number;
  updatedAt: number;
  pinned: boolean;
}

export interface StoredMessage {
  id: string;
  role: Role;
  content: string;
  createdAt: number;
  images?: string[];
  /** An answer's sources — what its 【n】 marks point at. */
  sources?: SearchResult[];
  /** The model that wrote a reply. */
  model?: string;
  /** What the model was given for a question besides it — today's date, the
   *  search results — when it was more than the question. */
  modelContent?: string;
}

export async function saveConversation(
  id: string,
  title: string,
  modelPath: string | null,
): Promise<void> {
  await invoke("save_conversation", { id, title, modelPath });
}

export async function saveMessage(
  id: string,
  conversationId: string,
  role: Role,
  content: string,
  images?: string[],
  /** Left out: the message keeps the sources it already has. */
  sources?: SearchResult[],
  /** The model that wrote a reply; left out, the message keeps the one it has. */
  model?: string,
): Promise<void> {
  await invoke("save_message", { id, conversationId, role, content, images: images ?? null, sources: sources ?? null, model: model ?? null });
}

/** Keep what the model was given for a question, with it: every later prompt
 *  repeats the turn so, after the conversation is opened again too. */
export async function messageModelContentSet(id: string, modelContent: string): Promise<void> {
  await invoke("message_model_content_set", { id, modelContent });
}

/** What a conversation's ("chat") or a Code session's ("code") last reply
 *  counted — its context ring — as kept with it; "" when nothing has. */
export async function sessionStatsGet(kind: "chat" | "code", id: string): Promise<string> {
  return await invoke<string>("session_stats_get", { kind, id });
}

/** Keep what a reply counted with its conversation or Code session. */
export async function sessionStatsSet(kind: "chat" | "code", id: string, stats: string): Promise<void> {
  await invoke("session_stats_set", { kind, id, stats });
}

export async function listConversations(): Promise<Conversation[]> {
  return await invoke<Conversation[]>("list_conversations");
}

export async function getMessages(conversationId: string): Promise<StoredMessage[]> {
  return await invoke<StoredMessage[]>("get_messages", { conversationId });
}

/** Replace all messages of a conversation (for edit / regenerate truncation). */
export async function replaceMessages(
  conversationId: string,
  messages: { id: string; role: Role; content: string; images?: string[]; sources?: SearchResult[]; model?: string; modelContent?: string }[],
): Promise<void> {
  await invoke("replace_messages", { conversationId, messages });
}

export async function deleteConversation(id: string): Promise<void> {
  await invoke("delete_conversation", { id });
}

/** Delete every conversation and message (Settings → clear all chats). */
export interface DataStats {
  conversations: number;
  messages: number;
  codeSessions: number;
  /** Pictures made in the image studio. */
  images?: number;
  /** Pieces made in the music studio. */
  music?: number;
  /** Sessions of Deep Research. */
  research?: number;
  dbBytes: number;
}
/** Aggregate counters for the Settings → Data statistics panel. */
export async function dataStats(): Promise<DataStats> {
  return await invoke<DataStats>("data_stats");
}

export async function clearAllConversations(): Promise<void> {
  await invoke("clear_all_conversations");
}

/** Conversation ids whose message bodies match `query` (case-insensitive). */
export async function searchConversations(query: string): Promise<string[]> {
  return await invoke<string[]>("search_conversations", { query });
}

/** Show a save dialog and write `content`; returns true if the user saved. */
export async function exportTextFile(
  defaultName: string,
  content: string,
  ext: "md" | "json" | "jsonl" | "csv" | "txt",
): Promise<boolean> {
  const name = { md: "Markdown", json: "JSON", jsonl: "JSON Lines", csv: "CSV", txt: "Text" }[ext];
  const path = await save({
    defaultPath: defaultName,
    filters: [{ name, extensions: [ext] }],
  });
  if (!path) return false;
  await invoke("write_text_file", { path, content });
  return true;
}

/** Show a save dialog and write an HTML file (used by the Canvas studio). */
export async function exportHtmlFile(defaultName: string, content: string): Promise<boolean> {
  const path = await save({
    defaultPath: defaultName,
    filters: [{ name: "HTML", extensions: ["html"] }],
  });
  if (!path) return false;
  await invoke("write_text_file", { path, content });
  return true;
}

/** Show a save dialog and print a page (built for it) to a PDF there, laid
 *  out by the system's web view as the app is (pdfexport.rs). `background`:
 *  the theme's, laid under each whole page. */
export async function exportPdfFile(
  defaultName: string,
  html: string,
  title: string,
  background: [number, number, number],
): Promise<boolean> {
  const path = await save({
    defaultPath: defaultName,
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  });
  if (!path) return false;
  // Letter where it is the paper in use, A4 elsewhere (macOS asks the system).
  const region = (navigator.languages?.[0] ?? navigator.language ?? "").split("-")[1]?.toUpperCase() ?? "";
  const letter = ["US", "CA", "MX", "PH", "CL", "CO", "VE", "PR", "GT", "CR", "PA", "DO", "SV", "NI", "HN"].includes(region);
  await invoke("export_pdf", { path, html, title, background, letter });
  return true;
}

export async function renameConversation(id: string, title: string): Promise<void> {
  await invoke("rename_conversation", { id, title });
}

/** Pin/unpin a conversation (pinned ones sort to the top of the sidebar). */
export async function setConversationPinned(id: string, pinned: boolean): Promise<void> {
  await invoke("set_conversation_pinned", { id, pinned });
}

/** Show a save dialog and write a code block as a file of its language. */
export async function exportCodeFile(defaultName: string, ext: string, content: string): Promise<boolean> {
  const path = await save({ defaultPath: defaultName, filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : undefined });
  if (!path) return false;
  await invoke("write_text_file", { path, content });
  return true;
}

/** Show a save dialog and write a diagram: SVG text, or PNG bytes (base64). */
export async function exportDiagramFile(defaultName: string, kind: "svg" | "png", content: string): Promise<boolean> {
  const path = await save({
    defaultPath: defaultName,
    filters: [{ name: kind.toUpperCase(), extensions: [kind] }],
  });
  if (!path) return false;
  if (kind === "svg") await invoke("write_text_file", { path, content });
  else await invoke("write_base64_file", { path, data: content });
  return true;
}

/** Save base64 f32 mono PCM as a .wav (16-bit) via a native save dialog. */
export async function exportWavFile(
  defaultName: string,
  audioBase64: string,
  sampleRate: number,
): Promise<boolean> {
  const path = await save({
    defaultPath: defaultName,
    filters: [{ name: "WAV audio", extensions: ["wav"] }],
  });
  if (!path) return false;
  await invoke("write_wav_file", { path, audio: audioBase64, sampleRate });
  return true;
}

// ---------- Web search ----------

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** `patient`: the answer can wait, so where a search engine has had enough of
 *  us for now, wait until it has not. */
export async function webSearch(query: string, patient?: boolean): Promise<SearchResult[]> {
  return await invoke<SearchResult[]>("web_search", { query, patient });
}

// ---------- Deep Research's sessions ----------

export interface ResearchSession {
  id: string;
  title: string;
  /** `kb`: a report on the knowledge base, which the web has no part in. */
  kind: "web" | "kb";
  createdAt: number;
  updatedAt: number;
  pinned: boolean;
}

/** One thing asked in a session and what came of it; `data` is the page's
 *  own (see researchStore). */
export interface ResearchRoundRow {
  id: string;
  sessionId: string;
  topic: string;
  report: string;
  data: string;
  createdAt: number;
}

export interface ResearchSessionData {
  session: ResearchSession;
  draft: string;
  rounds: ResearchRoundRow[];
}

/** A session that is there keeps its name. */
export async function researchSessionSave(id: string, title: string, kind: "web" | "kb"): Promise<void> {
  await invoke("research_session_save", { id, title, kind });
}
export async function researchSessionList(): Promise<ResearchSession[]> {
  return (await invoke<ResearchSession[]>("research_session_list")) ?? [];
}
export async function researchSessionGet(id: string): Promise<ResearchSessionData | null> {
  return await invoke<ResearchSessionData | null>("research_session_get", { id });
}
export async function researchSessionDraft(id: string, draft: string): Promise<void> {
  await invoke("research_session_draft", { id, draft });
}
export async function researchSessionRename(id: string, title: string): Promise<void> {
  await invoke("research_session_rename", { id, title });
}
export async function researchSessionSetPinned(id: string, pinned: boolean): Promise<void> {
  await invoke("research_session_set_pinned", { id, pinned });
}
export async function researchSessionDelete(id: string): Promise<void> {
  await invoke("research_session_delete", { id });
}
/** Sessions by what was asked and written in them. */
export async function researchSessionSearch(query: string): Promise<string[]> {
  return (await invoke<string[]>("research_session_search", { query })) ?? [];
}
/** Without `material`, what is kept of it stays. False: the session is gone. */
export async function researchRoundSave(round: ResearchRoundRow, material?: string): Promise<boolean> {
  return await invoke<boolean>("research_round_save", { round, material });
}
export async function researchRoundDelete(id: string): Promise<void> {
  await invoke("research_round_delete", { id });
}
/** What each round was written from, oldest first. */
export async function researchMaterial(sessionId: string): Promise<{ id: string; material: string }[]> {
  return (await invoke<{ id: string; material: string }[]>("research_material", { sessionId })) ?? [];
}
export async function researchHistoryClear(): Promise<void> {
  await invoke("research_history_clear");
}

export interface PageContent {
  title: string;
  url: string;
  text: string;
}

export interface WebResearch {
  results: SearchResult[];
  pages: PageContent[];
}

export async function webResearch(query: string): Promise<WebResearch> {
  return await invoke<WebResearch>("web_research", { query });
}

// ---- extended web tools (coding agent) ----

export interface SiteResult {
  /** repo | issue | code | post | web */
  kind: string;
  title: string;
  url: string;
  snippet: string;
}

export interface LinkRef {
  url: string;
  text: string;
}

export interface PageEx {
  url: string;
  /** markdown | source | text | pdf | binary */
  kind: string;
  contentType: string;
  title: string;
  text: string;
  truncated: boolean;
  links: LinkRef[];
  images: string[];
  bytes?: number | null;
}

/** Structured in-site search: GitHub API + code search, Reddit RSS, or an
 *  engine `site:` query for any other domain. */
export async function siteSearch(site: string, query: string): Promise<SiteResult[]> {
  return await invoke<SiteResult[]>("site_search", { site, query });
}

/** Content-type-aware fetch: markdown for articles, raw source on demand,
 *  text passthrough for code/JSON, PDF extraction, metadata for binaries. */
export async function fetchPageEx(url: string, raw?: boolean): Promise<PageEx> {
  return await invoke<PageEx>("fetch_page_ex", { url, raw });
}

/** Download a URL into the agent workspace (sandboxed + rewind-journaled). */
export async function agentWebDownload(url: string, path: string): Promise<string> {
  return await invoke<string>("agent_web_download", { url, path });
}
/** A background download's live status (progress badge / reap). */
export interface AgentDlInfo {
  id: number;
  url: string;
  path: string;
  downloaded: number;
  total: number | null;
  done: boolean;
  error: string | null;
}
export async function agentDlList(): Promise<AgentDlInfo[]> {
  return invoke<AgentDlInfo[]>("agent_dl_list");
}
export async function agentDlReap(): Promise<AgentDlInfo[]> {
  return invoke<AgentDlInfo[]>("agent_dl_reap");
}

export interface EditOp {
  old_string: string;
  new_string: string;
  replace_all?: boolean;
}

/** Several exact-match edits to one file, applied atomically. */
export async function agentMultiEdit(path: string, edits: EditOp[]): Promise<string> {
  return await invoke<string>("agent_multi_edit", { path, edits });
}

/** Whether an edit still being written can land: resolves when it can (or
 *  cannot be judged), rejects with the message the finished call would get
 *  when it cannot. `done`: old_string is complete; otherwise only its complete
 *  lines are judged. */
export async function agentEditCheck(path: string, prior: EditOp[], oldString: string, done: boolean): Promise<void> {
  await invoke<null>("agent_edit_check", { path, prior, oldString, done });
}

/** Definition lines (functions/classes/…) of a file, with line numbers. */
export async function agentOutline(path: string): Promise<string> {
  return await invoke<string>("agent_outline", { path });
}

/** Resolve a workspace image path to a confined absolute path for `view_image`. */
/** Of these pictures, the ones whose files are no longer there. */
export async function missingPictures(paths: string[]): Promise<string[]> {
  return await invoke<string[]>("missing_pictures", { paths });
}
export async function agentResolveImage(path: string): Promise<string> {
  return await invoke<string>("agent_resolve_image", { path });
}

// ---------- Browser automation (Code mode, CDP-driven Chrome) ----------
export async function browserNavigate(url: string): Promise<string> {
  return await invoke<string>("browser_navigate", { url });
}
/** Reload the current page, cache ignored — the local-dev verb. */
export async function browserRefresh(): Promise<string> {
  return await invoke<string>("browser_refresh");
}
/** Full-page screenshot (auto-scrolls to trigger lazy content) → temp PNG path. */
export async function browserScreenshot(): Promise<string> {
  return await invoke<string>("browser_screenshot");
}
/** Snapshot of just the current viewport (immediate) → temp PNG path. */
export async function browserSnapshot(): Promise<string> {
  return await invoke<string>("browser_snapshot");
}
/** Scroll the page (to "bottom"/"top" or by pixels) to trigger lazy loading. */
export async function browserScroll(to?: "bottom" | "top", by?: number): Promise<string> {
  return await invoke<string>("browser_scroll", { to: to ?? null, by: by ?? null });
}
/** The current Code session's browser tabs: list (default), new [url],
 *  select <index>, close [index]. */
export async function browserTabs(action?: string, index?: number, url?: string): Promise<string> {
  return await invoke<string>("browser_tabs", { action: action ?? null, index: index ?? null, url: url ?? null });
}
export async function browserEval(expression: string): Promise<string> {
  return await invoke<string>("browser_eval", { expression });
}
export interface ClickStep {
  selector?: string;
  text?: string;
}
export interface TypeStep {
  selector?: string;
  label?: string;
  text: string;
}
export async function browserClick(
  selector?: string,
  text?: string,
  steps?: ClickStep[],
): Promise<string> {
  return await invoke<string>("browser_click", {
    selector: selector ?? null,
    text: text ?? null,
    steps: steps ?? null,
  });
}
export async function browserType(
  selector?: string,
  label?: string,
  text = "",
  steps?: TypeStep[],
): Promise<string> {
  return await invoke<string>("browser_type", {
    selector: selector ?? null,
    label: label ?? null,
    text,
    steps: steps ?? null,
  });
}
/** Press keys in the page — Enter to submit, Escape to dismiss, Tab to move on,
 *  arrows to walk a list, Ctrl/Cmd combos for shortcuts. `selector`/`label`
 *  focuses a field first; without one the keys go wherever focus already is. */
export async function browserKey(
  keys: string[],
  selector?: string,
  label?: string,
): Promise<string> {
  return await invoke<string>("browser_key", {
    keys,
    key: null,
    selector: selector ?? null,
    label: label ?? null,
  });
}
export async function browserConsole(): Promise<string> {
  return await invoke<string>("browser_console");
}
export async function browserRead(selector?: string): Promise<string> {
  return await invoke<string>("browser_read", { selector: selector ?? null });
}
export async function browserClose(): Promise<string> {
  return await invoke<string>("browser_close");
}
/** Settings → Code: run the agent's browser hidden (applies on next launch). */
export async function browserSetHeadless(on: boolean): Promise<void> {
  await invoke("browser_set_headless", { on });
}
/** Render self-contained HTML in a dedicated headless browser (no window),
 *  returning a screenshot path + the page's console output (Canvas). */
export interface CanvasCapture {
  image: string;
  console: string;
}
export async function browserRenderHtml(html: string): Promise<CanvasCapture> {
  return await invoke<CanvasCapture>("browser_render_html", { html });
}

// ---------- Voice (STT / TTS) ----------

export interface SynthAudio {
  audio: string; // base64 of little-endian f32 PCM
  sampleRate: number;
}

/** Transcribe base64 f32 PCM audio → text (Whisper base.en by default). */
export async function transcribe(
  audio: string,
  sampleRate: number,
  multilingual = false,
): Promise<string> {
  // Voice models download through the same HF endpoint as everything else,
  // so a mirror set for the store reaches them too (issue #14).
  try {
    return await invoke<string>("transcribe", {
      audio,
      sampleRate,
      multilingual,
      endpoint: hfEndpoint,
      onProgress: voiceProgressChannel(),
    });
  } catch (e) {
    throw voiceError(e);
  }
}

/** A voice model download in progress — the first use of voice input or of
 *  read-aloud fetches its model. `done` ends it, however it went. */
export interface VoiceDownload {
  model: "stt" | "tts";
  /** Which model: its folder name — `kokoro-en-v0_19` is the English voice,
   *  `sherpa-onnx-vits-zh-ll` the Chinese one. */
  voice: string;
  downloaded: number;
  /** 0 when the source did not say. */
  total: number;
  done: boolean;
}

let voiceDownloadListener: ((d: VoiceDownload) => void) | null = null;

/** Where voice model download progress goes: the app shows it, so a first
 *  download no longer sits behind a bare spinner (issue #14). */
export function setVoiceDownloadListener(fn: ((d: VoiceDownload) => void) | null): void {
  voiceDownloadListener = fn;
}

function voiceProgressChannel(): Channel<VoiceDownload> {
  const channel = new Channel<VoiceDownload>();
  channel.onmessage = (d) => voiceDownloadListener?.(d);
  return channel;
}

/** Synthesize speech (Kokoro, or Chinese VITS when explicitly enabled). */
export async function synthesize(
  text: string,
  speed?: number,
  sid?: number,
  chineseEnabled = false,
  /** Speaker for the Chinese voice, chosen from its own list. The engine
   *  decides per utterance which of the two speaks, so both travel. */
  sidZh?: number,
  /** The reply this is part of is Chinese: a stretch of it without a Han
   *  character stays with the Chinese voice rather than fetching the English
   *  one (issue #20). */
  replyIsChinese = false,
): Promise<SynthAudio> {
  try {
    return await invoke<SynthAudio>("synthesize", {
      text,
      speed,
      sid,
      sidZh,
      chineseEnabled,
      replyIsChinese,
      endpoint: hfEndpoint,
      onProgress: voiceProgressChannel(),
    });
  } catch (e) {
    throw voiceError(e);
  }
}

/** Stop the voice model download in progress (the × on its bar). The call
 *  waiting on it fails with a cancellation, which says nothing. */
export async function cancelVoiceDownload(): Promise<void> {
  await invoke("cancel_voice_download");
}

/** Has a Han character — a Chinese reply, for choosing its voice. */
export function hasHan(s: string): boolean {
  return /\p{Script=Han}/u.test(s);
}

/** Reveal the folder the offline voice models live in (created if absent) —
 *  where a model goes when its download can't get through. */
export async function openVoiceModelsDir(): Promise<string> {
  return invoke<string>("open_voice_models_dir");
}

// ---------- Attachments ----------

export interface Attachment {
  name: string;
  kind: string;
  text: string;
  chars: number;
  truncated: boolean;
  /** Original file path — set for vision-image attachments (sent as pixels, not OCR text). */
  path?: string;
  /** Images embedded INSIDE the document (extracted copies) — vision models see them too. */
  images?: string[];
  /** Of a scan (`kind: "scan"`, whose `images` are its pages): how many it has. */
  pages?: number;
}

/** Pick a file to attach; `filterName` names the picker's filter (Windows
 *  and Linux show it), in the app's language. */
export async function pickAttachmentFile(filterName: string): Promise<string | null> {
  const selected = await open({
    multiple: false,
    directory: false,
    filters: [{ name: filterName, extensions: DOC_EXTS }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function readAttachment(path: string): Promise<Attachment> {
  return await invoke<Attachment>("read_attachment", { path });
}

/** Downscaled data-URL thumbnail of a local image (chat-bubble preview). */
export async function imageThumb(path: string, maxDim?: number): Promise<string> {
  return await invoke<string>("image_thumb", { path, maxDim: maxDim ?? null });
}

/** Full-resolution image as a data URL (no downscaling) — crisp preview. */
export async function imageDataUrl(path: string): Promise<string> {
  return await invoke<string>("image_data_url", { path });
}

/** Copy `src` to `dest` (a user-chosen path from the save dialog). */
export async function saveFile(src: string, dest: string): Promise<void> {
  await invoke("save_file", { src, dest });
}

/** Save an image to a user-picked location via the native dialog. Returns the
 *  destination path, or null if the user cancelled. */
export async function saveImageAs(src: string, suggestedName = "screenshot.png"): Promise<string | null> {
  const jpeg = /\.jpe?g$/i.test(suggestedName);
  const dest = await save({
    defaultPath: suggestedName,
    filters: [jpeg ? { name: "JPEG", extensions: ["jpg", "jpeg"] } : { name: "PNG", extensions: ["png"] }],
  });
  if (!dest) return null;
  await saveFile(src, dest);
  return dest;
}

/** Save a copy of a file where the user chooses (a piece from the music
 *  studio). The filter follows the file's extension. */
export async function saveFileCopy(src: string, suggestedName: string): Promise<string | null> {
  const ext = (suggestedName.split(".").pop() || "").toLowerCase();
  const dest = await save({
    defaultPath: suggestedName,
    filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : [],
  });
  if (!dest) return null;
  await saveFile(src, dest);
  return dest;
}

/** File extensions the vision pipeline accepts as direct image input. */
export const VISION_IMAGE_EXTS = ["png", "jpg", "jpeg", "webp", "bmp", "gif"];

/** True when `path` looks like an image a vision model can consume directly. */
export function isVisionImagePath(path: string): boolean {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return VISION_IMAGE_EXTS.includes(ext);
}

/** Append a front-end error to the user-attachable error log. */
export async function logAppError(kind: string, detail: string): Promise<void> {
  await invoke("log_app_error", { kind, detail });
}
/** Open logs/chaty-error.log in the OS default viewer. */
export async function clearErrorLog(): Promise<void> {
  await invoke("clear_error_log");
}

export async function openErrorLog(): Promise<void> {
  await invoke("open_error_log");
}

/** A global skill in ~/.chaty/skills/ — imported in Settings, or dropped there. */
export interface UserSkill {
  name: string;
  description: string;
  path: string;
}

export async function skillsListUser(): Promise<UserSkill[]> {
  return await invoke<UserSkill[]>("skills_list_user");
}

/** Copy a markdown file into ~/.chaty/skills/, giving it a usable name. */
export async function skillsImport(path: string): Promise<UserSkill> {
  return await invoke<UserSkill>("skills_import", { path });
}

export async function skillsDeleteUser(path: string): Promise<void> {
  await invoke("skills_delete_user", { path });
}

/** The versions of a conversation's turns that a regenerate or an edit set
 *  aside (src/lib/branches.ts); "" when it has none. */
export async function conversationBranchesGet(id: string): Promise<string> {
  return invoke<string>("conversation_branches_get", { id });
}

export async function conversationBranchesSet(id: string, data: string): Promise<void> {
  await invoke("conversation_branches_set", { id, data });
}

/** The document a conversation is about (`keepDoc`), "" for none. */
export async function conversationDocGet(id: string): Promise<string> {
  return invoke<string>("conversation_doc_get", { id });
}

export async function conversationDocSet(id: string, data: string): Promise<void> {
  await invoke("conversation_doc_set", { id, data });
}

/** What a system notification opens when clicked ("" id for the store). */
export interface NotifyTarget {
  kind: "chat" | "code" | "image" | "music" | "store" | "research";
  id: string;
}

/** Say that something finished — sent only when Chaty is not in front
 *  (src-tauri notify.rs). A click on it comes back as `notify-open`. */
export async function notifyDone(title: string, body: string, target: NotifyTarget): Promise<boolean> {
  try {
    return await invoke<boolean>("notify_done", { title, body, target });
  } catch {
    return false;
  }
}
