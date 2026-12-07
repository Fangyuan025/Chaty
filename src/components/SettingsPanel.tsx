import { cloneElement, isValidElement, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { IS_MAC, MOD } from "../lib/modKey";
import { imeEnter } from "../lib/ime";
import { createPortal } from "react-dom";
import { LANGS, agentLang, useI18n } from "../lib/i18n";
import { CAT_LABEL_KEY, flashSetting, searchSettings, settingsCatGroups } from "../lib/settingsIndex";
import { chatyFacts, chatyPrompt } from "../lib/chatyPrompt";
import { startUpdateDownload, useUpdateDownload } from "../lib/updateDownload";
import { useExitTransition } from "../lib/useExit";
import { Icon } from "./Icon";
import {
  agentSetShell,
  agentShells,
  type ShellInfo,
  openDataDir,
  clearAllConversations,
  checkUpdate,
  updateProgressText,
  dataStats,
  listModels,
  ragStatus,
  ragClearAll,
  openModelsDir,
  getModelsRoot,
  setModelsRoot,
  type ModelsRootInfo,
  openErrorLog,
  clearErrorLog,
  openExternal,
  openVoiceModelsDir,
  synthesize,
  type UpdateInfo,
} from "../lib/ipc";
import { open as openDialog } from "../lib/dialog";
import { decodeAudio, playAudio, primeAudioPlayback } from "../lib/audio";
import { CODE_THEMES, type CodeTheme } from "../lib/codeTheme";
import { useConfirm } from "./ConfirmModal";
import { Select } from "./Select";
import { useHeightOnChange } from "../lib/smoothHeight";
import { BUILTIN_SKILLS } from "../lib/skills";
import { loadMcpServers, saveMcpServers, syncMcpServers, type McpServerCfg } from "../lib/mcp";
import catalog from "../lib/mcpStore.catalog.json";
import { disabledSkills, officialSkills, setDisabledSkills } from "../lib/skillFiles";
import { skillsDeleteUser, skillsImport, skillsListUser, type UserSkill } from "../lib/ipc";
import {
  runtimesCheck,
  runtimesInfo,
  runtimesSetAuto,
  runtimesAutoPass,
  runtimesUpdate,
  runtimesUseBundled,
  type RuntimeEngine,
  type RuntimeInstallProgress,
  type RuntimesInfo,
} from "../lib/ipc";
import { listen } from "@tauri-apps/api/event";
import { fmtBytes, fmtGbFromMb } from "../lib/fmt";
import {
  ASPECTS,
  BASE_SIZES,
  IMAGE_SETTINGS_DEFAULTS,
  engineLists,
  type ImageSettings,
} from "../lib/imageGen";
import { imageHistoryClear, imageOutputDir, musicHistoryClear, musicOutputDir, type ModelInfo } from "../lib/ipc";
import {
  MUSIC_SETTINGS_DEFAULTS,
  familyParams,
  isCustom,
  paramValue,
  sessionParams,
  withParam,
  type MusicSettings,
} from "../lib/musicGen";
import { MusicParamField } from "./MusicParamField";
import logoUrl from "../assets/logo.png";

export interface PromptPreset {
  name: string;
  prompt: string;
}

export type Theme = "dark" | "light" | "system";

/** Everything Settings stores. The image studio's part (ImageSettings, all
 *  `img…`) and the music studio's (MusicSettings, all `mus…`) live beside the
 *  chat settings: which of them the panel shows follows the loaded model, but
 *  a setting outlives a model switch. */
export interface GenSettings extends ImageSettings, MusicSettings {
  theme: Theme;
  /** Chat: open the system message with what Chaty tells the model about
   *  itself — which model it is, the app, the computer, how replies are
   *  shown (lib/chatyPrompt.ts). */
  chatyPrompt: boolean;
  systemPrompt: string;
  temperature: number;
  topP: number;
  /** Whether to cap the per-reply length at `maxTokens` (off = unlimited). */
  limitTokens: boolean;
  maxTokens: number;
  topK: number;
  minP: number;
  repeatPenalty: number;
  /** Newline/comma-separated stop sequences. */
  stop: string;
  /** Saved system-prompt presets. */
  presets: PromptPreset[];
  /** Kokoro voice id (0–10). */
  voiceSid: number;
  /** Speech rate multiplier (0.5–2.0). */
  voiceSpeed: number;
  /** Recognise and speak Chinese. Defaults on in the Chinese interface and
   *  off elsewhere, and is a plain setting either way — the Chinese
   *  interface can turn it off. */
  chineseVoice: boolean;
  /** Speaker index into VOICES_ZH, independent of `voiceSid`. */
  voiceSidZh: number;
  /** GPU offload: -1 = auto‑tune by VRAM, 0 = CPU only, >0 = that many layers. */
  gpuLayers: number;
  /** Decode with the model's own multi-token-prediction head, on the models
   *  that ship one. Off by default, and experimental: measured, it is a large
   *  win on text whose continuation is obvious and a small loss on ordinary
   *  prose, and nothing the app can read beforehand says which a reply will
   *  be. A default that is sometimes slower is not a default. */
  speculative: boolean;
  /** Context window to load the model with: 0 = memory-friendly default (≤8192),
   *  >0 = that many tokens (clamped to the model's trained length). */
  contextLength: number;
  /** How many knowledge-base chunks a question may cite. Was hardcoded at 6
   *  with a ceiling of 12, so a large library answered out of six chunks no
   *  matter how much of it was relevant. */
  ragTopK: number;
  kbCaptionImages: boolean;
  /** Code mode: max agent steps per turn before it pauses. */
  codeMaxSteps: number;
  /** Code mode: default bash-command timeout in seconds. */
  codeBashTimeout: number;
  /** Chat: a thought still going at this many tokens is closed there and the
   *  answer begun, as Skip does by hand (0 = no ceiling). */
  chatThinkBudget: number;
  /** Chat (experimental): a thought may not close, nor the reply end, before
   *  `chatThinkFloor` tokens. Off by default; on, it turns the limit off —
   *  the two are one or the other. */
  chatThinkFloorOn: boolean;
  chatThinkFloor: number;
  /** Code mode: sampling temperature for agent steps (0–1). */
  codeTemperature: number;
  /** Code mode: hard ceiling on thinking tokens per agent round (0 = auto).
   *  Over budget the think block closes gracefully — reasoning kept, model
   *  told to act on it. */
  codeThinkBudget: number;
  /** Code mode: how the model writes tool calls — "auto" = the format its
   *  chat template was trained on; or one format for every model. */
  codeToolFormat: "auto" | "xml" | "json" | "gemma" | "lfm" | "ifm" | "glm" | "minicpm" | "inkling" | "olala" | "gcml" | "aion";
  /** Code mode: the format for a model whose template names none. */
  codeToolFallback: "xml" | "json";
  /** Shell id commands run in ("" = this platform's default; issue #19). */
  codeShell: string;
  /** Code mode: obviously read-only bash commands run without approval. */
  codeAutoRunReadOnly: boolean;
  /** Code mode: run the agent's browser hidden (headless). */
  codeBrowserHeadless: boolean;
  codeMemory: boolean;
  /** Code mode: the session rail grouped by workspace. */
  codeGroupByWorkspace: boolean;
  /** Code mode: a write/edit card is open while its call is being written
   *  (the diff grows in view); off, it stays folded to its header. */
  codeLiveCardsOpen: boolean;
  /** Fold the tool calls between two things the model says into one line. */
  codeCollapseTools: boolean;
  /** Code mode: user-defined skills (named prompt templates, invoked via /). */
  codeSkills: PromptPreset[];
  /** Code mode: names of built-in skills the user turned off. */
  codeDisabledSkills: string[];
  /** Code mode: command prefixes that never need approval (e.g. "npm test"). */
  codeAllowedCommands: string[];
  /** Dark palette: warm charcoal (v1.5) or the cooler pre-v1.5 charcoal. */
  darkScheme: "warm" | "cool";
  /** Light palette: paper white or the softer warm cream. */
  lightScheme: "paper" | "cream";
  /** Code-block highlight palette (chat markdown). */
  codeTheme: "github-dark" | "atom-one-dark" | "monokai" | "nord";
  /** Chat: collapse long code blocks to a header, focus-follow while streaming. */
  chatCollapseCode: boolean;
  /** Canvas iterations: search/replace patches (fast, needs verbatim SEARCH
   *  echoes) or full-document rewrite (the system diffs the stream live —
   *  the reliable choice for smaller models). */
  canvasEditMode: "patch" | "rewrite";
  /** UI zoom (0.9–1.2). Applied via the native webview page zoom. */
  uiScale: number;
  /** Composer send key: plain Enter, or ⌘/Ctrl+Enter (Enter = newline). */
  sendKey: "enter" | "modEnter";
  /** Disable in-app animations regardless of the OS setting. */
  reduceMotion: boolean;
  /** Reading size for model answers. */
  answerSize: "sm" | "md" | "lg";
  /** Auto-generate conversation titles after the first reply. */
  autoTitle: boolean;
  /** Load the last-used model automatically on startup. */
  autoLoadLast: boolean;
  /** A system notification when a reply, a Code turn, a picture, a piece or
   *  a download finishes while Chaty is not in front. */
  notifyDone: boolean;
  /** HuggingFace endpoint for search/downloads — the official host or a
   *  path-compatible mirror (e.g. https://hf-mirror.com for mainland China). */
  hfEndpoint: string;
}

export const defaultSettings: GenSettings = {
  ...IMAGE_SETTINGS_DEFAULTS,
  ...MUSIC_SETTINGS_DEFAULTS,
  theme: "system",
  chatyPrompt: true,
  systemPrompt: "",
  temperature: 0.7,
  topP: 0.95,
  limitTokens: false,
  maxTokens: 1024,
  topK: 40,
  minP: 0.05,
  repeatPenalty: 1.1,
  stop: "",
  presets: [],
  voiceSid: 0,
  voiceSidZh: 0,
  voiceSpeed: 1.0,
  // Seeded from the interface language on first run (see loadSettings) —
  // stored from then on, so the Chinese interface can turn it off.
  chineseVoice: false,
  gpuLayers: -1,
  speculative: false,
  contextLength: 0,
  ragTopK: 8,
  // On, which is what indexing has always done. It is the most
  // memory-hungry step of an import, so it is the one worth being able to
  // switch off when indexing takes the app down (issue #13).
  kbCaptionImages: true,
  // 64, was 32: the CalendarApp repro showed 32 starves app-scale one-shots,
  // and 48 still cut the model off ONE error from green (round 16: mid-fix
  // on a duplicate-struct error at the buzzer). Simple tasks end early
  // anyway, so the higher ceiling only costs anything when real work is left.
  codeMaxSteps: 64,
  codeBashTimeout: 60,
  codeTemperature: 0.3,
  codeThinkBudget: 0,
  chatThinkBudget: 0,
  chatThinkFloorOn: false,
  chatThinkFloor: 1000,
  // Each family writes calls the way its template taught it; a template that
  // names no format gets XML — nothing in it is escaped, so a long edit can't
  // come out broken the way one line of JSON does.
  codeToolFormat: "auto",
  codeToolFallback: "xml",
  codeShell: "",
  codeAutoRunReadOnly: true,
  codeBrowserHeadless: false,
  codeMemory: true,
  codeGroupByWorkspace: false,
  codeLiveCardsOpen: true,
  codeCollapseTools: true,
  codeSkills: [],
  codeDisabledSkills: [],
  codeAllowedCommands: [],
  darkScheme: "warm",
  lightScheme: "paper",
  codeTheme: "github-dark",
  chatCollapseCode: true,
  canvasEditMode: "patch",
  uiScale: 1,
  sendKey: "enter",
  reduceMotion: false,
  answerSize: "md",
  autoTitle: true,
  autoLoadLast: true,
  notifyDone: true,
  hfEndpoint: "https://huggingface.co",
};

/** The well-known HF endpoints offered as one-click choices. */
export const HF_ENDPOINT_OFFICIAL = "https://huggingface.co";
export const HF_ENDPOINT_MIRROR = "https://hf-mirror.com";

/** kokoro-en-v0_19 speakers, in sid order (the array index IS the speaker id,
 *  so the order must not change). This pack ships exactly these 11 voices;
 *  the larger Kokoro-82M set (af_heart, am_fenrir, …) needs a different model.
 *  Labels carry the Kokoro VOICES.md overall grade so users can pick good ones;
 *  ★ marks the best in each gender. */
/** The five speakers `sherpa-onnx-vits-zh-ll` declares in its own
 *  `G_multisperaker_latest.json` (`speakers`: suyingxue 0, gunian 1,
 *  fushiyu 2, bingjiao 3, bazong 4). Named as the model names them rather
 *  than translated — these are the ids it was trained with. */
export const VOICES_ZH = ["suyingxue", "gunian", "fushiyu", "bingjiao", "bazong"];

export const VOICES = [
  "af · warm female · C+",
  "★ af_bella · female · A-",
  "af_nicole · female · B-",
  "af_sarah · female · C+",
  "af_sky · female · C-",
  "am_adam · male · F+",
  "★ am_michael · male · C+",
  "bf_emma · UK female · B-",
  "bf_isabella · UK female · C",
  "bm_george · UK male · C",
  "bm_lewis · UK male · D+",
];

/** Parse the stop-sequence textarea into a clean array for the backend. */
export function parseStops(raw: string): string[] {
  return raw
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

export type CatId =
  | "general"
  | "appearance"
  | "chat"
  | "knowledge"
  | "voice"
  | "model"
  | "sampling"
  | "code"
  | "extensions"
  | "imageGen"
  | "imageModel"
  | "musicGen"
  | "musicModel"
  | "data"
  | "runtimes"
  | "about";

/** Tool-call formats by the family that trained them. */
const TOOL_FORMAT_LABEL: Record<"xml" | "json" | "gemma" | "lfm" | "ifm" | "glm" | "minicpm" | "inkling" | "olala" | "gcml" | "aion", string> = {
  xml: "XML",
  json: "JSON",
  gemma: "Gemma",
  lfm: "LFM",
  ifm: "K2",
  glm: "GLM",
  minicpm: "MiniCPM",
  inkling: "Inkling",
  olala: "Olala",
  gcml: "GigaChat",
  aion: "Aion",
};

const CAT_ICONS: Record<CatId, string> = {
  general: "M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18",
  appearance: "M12 21a9 9 0 110-18c4.97 0 9 3.58 9 8 0 2.2-1.8 3.5-3.5 3.5H15a1.8 1.8 0 00-1.3 3.05A2.03 2.03 0 0112 21zM7.5 11.5h.01M10.5 7.5h.01M15.5 8.5h.01",
  knowledge: "M4 19.5A2.5 2.5 0 016.5 17H20V3H6.5A2.5 2.5 0 004 5.5zM4 19.5A2.5 2.5 0 006.5 22H20v-5",
  extensions: "M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 01-.837.276c-.47-.07-.802-.48-.968-.925a2.501 2.501 0 10-3.214 3.214c.446.166.855.497.925.968a.979.979 0 01-.276.837l-1.61 1.61a2.404 2.404 0 01-1.705.707 2.402 2.402 0 01-1.704-.706l-1.568-1.568a1.026 1.026 0 00-.877-.29c-.493.074-.84.504-1.02.968a2.5 2.5 0 11-3.237-3.237c.464-.18.894-.527.967-1.02a1.026 1.026 0 00-.289-.877l-1.568-1.568A2.402 2.402 0 011.998 12c0-.617.236-1.234.706-1.704L4.23 8.77c.24-.24.581-.353.917-.303.515.077.877.528 1.073 1.01a2.5 2.5 0 103.259-3.259c-.482-.196-.933-.558-1.01-1.073-.05-.336.062-.676.303-.917l1.525-1.525A2.402 2.402 0 0112 1.998c.617 0 1.234.236 1.704.706l1.568 1.568c.23.23.556.338.877.29.493-.074.84-.504 1.02-.968a2.5 2.5 0 113.237 3.237c-.464.18-.894.527-.967 1.02z",
  chat: "M21 12a8 8 0 01-8 8H5l-2 2V12a8 8 0 018-8h2a8 8 0 018 8z",
  sampling: "M4 20V10M10 20V4M16 20v-8M22 20H2",
  model: "M4 7l8-4 8 4v10l-8 4-8-4zM4 7l8 4m0 0l8-4m-8 4v10",
  code: "M8 6l-6 6 6 6M16 6l6 6-6 6",
  voice: "M12 3a3 3 0 013 3v6a3 3 0 11-6 0V6a3 3 0 013-3zM19 11a7 7 0 11-14 0M12 18v3",
  imageGen: "M4 5h16v14H4zM4 15l4.5-4.5 4 4 2.5-2.5L20 17M15.5 9.5h.01",
  imageModel: "M12 2.5l2.2 6.3L20.5 11l-6.3 2.2L12 19.5l-2.2-6.3L3.5 11l6.3-2.2z",
  musicGen: "M9 18V5.5l11-2V16M9 18a3 3 0 11-6 0 3 3 0 016 0zM20 16a3 3 0 11-6 0 3 3 0 016 0z",
  musicModel: "M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2",
  data: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  about: "M12 3a9 9 0 100 18 9 9 0 000-18zM12 8h.01M12 12v5",
  runtimes: "M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4",
};

/** The nav, group by group (lib/settingsIndex). */
function catGroupsFor(mode: "chat" | "image" | "music"): CatId[][] {
  return settingsCatGroups(mode) as CatId[][];
}

/** Modifier-key glyph for the current platform (send-shortcut labels). */



/** Aggregated numbers behind the Data-category statistics tiles. */
interface StatsView {
  convs: number;
  msgs: number;
  code: number;
  images: number;
  music: number;
  db: number;
  models: number;
  modelBytes: number;
  kbDocs: number;
  kbChunks: number;
}

/** LM-Studio-style row: label (+hint) left, control right. */
/** What Chaty's own prompt says, for the model loaded now — read, not
 *  edited: the system prompt below is where the user's words go. */
function ChatyPromptPeek({ model, on }: { model?: ModelInfo | null; on: boolean }) {
  const { t, lang } = useI18n();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const shown = open && on && !!text;
  const box = useHeightOnChange<HTMLDivElement>(shown);
  useEffect(() => {
    if (!open || !model) return;
    let alive = true;
    void chatyFacts(model, agentLang(lang)).then((f) => {
      if (alive) setText(chatyPrompt(f));
    });
    return () => {
      alive = false;
    };
  }, [open, model, lang]);
  return (
    <div ref={box} className="chaty-peek-wrap">
      <button
        type="button"
        className="chaty-peek-btn"
        aria-expanded={shown}
        disabled={!model || !on}
        onClick={() => setOpen((o) => !o)}
      >
        {!model ? t("chatyPromptNoModel") : t(shown ? "chatyPromptHide" : "chatyPromptShow")}
        {model && on && <Icon name="chevron-right" size={11} strokeWidth={2.2} className={shown ? "chaty-peek-chev open" : "chaty-peek-chev"} />}
      </button>
      {shown && <pre className="chaty-peek">{text}</pre>}
    </div>
  );
}

function SetRow({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  // A switch takes its row's label as its name: a bare toggle announced as
  // just "switch, on".
  const id = useId();
  const control = isValidElement(children) && children.type === Switch
    ? cloneElement(children as React.ReactElement<{ labelledBy?: string }>, { labelledBy: id })
    : children;
  return (
    <div className="field field-row">
      <div className="field-row-text">
        <span id={id}>{label}</span>
        {hint && <span className="field-row-hint">{hint}</span>}
      </div>
      {control}
    </div>
  );
}

/**
 * A number that can be switched off entirely: the off/custom pair, with the
 * slider showing only while it is on.
 *
 * Three settings are this control — Sampling's max length and Code's step and
 * timeout ceilings — and each had grown its own copy inline. They had drifted:
 * two said "Limit / No limit" in that order against the third's "No limit /
 * Custom", and their sliders lived in a bordered card of their own holding
 * nothing but a bare bar. One component, so the next one cannot drift either.
 */
function LimitField({
  label,
  tip,
  offLabel,
  onLabel,
  off,
  onOff,
  value,
  children,
}: {
  label: string;
  tip?: string;
  offLabel: string;
  onLabel: string;
  off: boolean;
  onOff: (off: boolean) => void;
  /** Shown beside the label while the setting is on. */
  value?: React.ReactNode;
  /** The slider — rendered only while the setting is on. */
  children: React.ReactNode;
}) {
  return (
    <label className="field">
      <span>
        {tip ? (
          <em className="has-tip" data-tip={tip}>
            {label}
          </em>
        ) : (
          label
        )}
        {!off && value != null && <> <b>{value}</b></>}
      </span>
      <div className="lang-switch">
        <button type="button" className={off ? "active" : ""} onClick={() => onOff(true)}>
          {offLabel}
        </button>
        <button type="button" className={off ? "" : "active"} onClick={() => onOff(false)}>
          {onLabel}
        </button>
      </div>
      {!off && children}
    </label>
  );
}

function Switch({
  on,
  onToggle,
  disabled,
  labelledBy,
}: {
  on: boolean;
  onToggle: () => void;
  disabled?: boolean;
  labelledBy?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-labelledby={labelledBy}
      disabled={disabled}
      className={`set-switch ${on ? "on" : ""}`}
      onClick={onToggle}
    >
      <span className="set-knob" />
    </button>
  );
}

/** The engines' own names, as their projects call them. */
const RUNTIME_NAME: Record<RuntimeEngine, string> = {
  llama: "llama.cpp",
  sd: "stable-diffusion.cpp",
  audio: "audio.cpp",
  mlx: "MLX",
};

/** What each engine runs, in the UI's words. */
const RUNTIME_ROLE = {
  llama: "rtRole_llama",
  sd: "rtRole_sd",
  audio: "rtRole_audio",
  mlx: "rtRole_mlx",
} as const satisfies Record<RuntimeEngine, string>;

/**
 * Settings → Runtimes: each engine the app runs models on, what version it is,
 * and a newer one to switch to — by hand, or automatically when turned on.
 * A newer engine is used the next time a model of its kind loads.
 */
function RuntimesPane() {
  const { t } = useI18n();
  const [info, setInfo] = useState<RuntimesInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState<Partial<Record<RuntimeEngine, RuntimeInstallProgress | null>>>({});
  const [errors, setErrors] = useState<Partial<Record<RuntimeEngine | "check", string>>>({});
  const errText = (e: unknown) => (typeof e === "string" ? e : ((e as Error)?.message ?? String(e)));

  useEffect(() => {
    runtimesInfo().then(setInfo).catch(() => {});
    // With automatic updates on, opening the page looks for newer engines:
    // what it shows is current without a click.
    void runtimesAutoPass().catch(() => {});
    // An automatic update, shown on its row as it goes: its progress, then
    // the engine it switched to, or why it did not.
    const done = (engine: RuntimeEngine) =>
      setInstalling((x) => {
        const next = { ...x };
        delete next[engine];
        return next;
      });
    const offs: (() => void)[] = [];
    let gone = false;
    const keep = (u: () => void) => (gone ? u() : offs.push(u));
    void listen<{ engine: RuntimeEngine; progress: RuntimeInstallProgress }>("runtime-progress", (e) => {
      setErrors((x) => ({ ...x, [e.payload.engine]: "" }));
      setInstalling((x) => ({ ...x, [e.payload.engine]: e.payload.progress }));
    }).then(keep);
    void listen("runtime-checked", () => void runtimesInfo().then(setInfo).catch(() => {})).then(keep);
    void listen<{ engine: RuntimeEngine }>("runtime-updated", (e) => {
      done(e.payload.engine);
      void runtimesInfo().then(setInfo).catch(() => {});
    }).then(keep);
    void listen<{ engine: RuntimeEngine; message: string }>("runtime-failed", (e) => {
      done(e.payload.engine);
      setErrors((x) => ({ ...x, [e.payload.engine]: e.payload.message }));
    }).then(keep);
    return () => {
      gone = true;
      offs.forEach((u) => u());
    };
  }, []);

  const check = () => {
    setChecking(true);
    setErrors((e) => ({ ...e, check: "" }));
    runtimesCheck()
      .then(setInfo)
      .catch((e) => setErrors((x) => ({ ...x, check: errText(e) })))
      .finally(() => setChecking(false));
  };
  const update = (engine: RuntimeEngine) => {
    setInstalling((x) => ({ ...x, [engine]: null }));
    setErrors((x) => ({ ...x, [engine]: "" }));
    runtimesUpdate(engine, (p) => setInstalling((x) => ({ ...x, [engine]: p })))
      .then(setInfo)
      .catch((e) => setErrors((x) => ({ ...x, [engine]: errText(e) })))
      .finally(() =>
        setInstalling((x) => {
          const next = { ...x };
          delete next[engine];
          return next;
        }),
      );
  };
  const progressText = (p: RuntimeInstallProgress | null | undefined) => {
    if (!p || p.stage === "download") {
      const pct = p?.total ? `${Math.min(100, Math.floor((p.downloaded / p.total) * 100))}%` : p ? `${(p.downloaded / 1e6).toFixed(1)} MB` : "";
      return t("updateDownloadingAt", { x: pct }).trim();
    }
    return p.stage === "verify" ? t("rtVerifying") : t("rtStarting");
  };
  // As the engines' own dates read (2026-10-28), to the minute, and today or
  // yesterday by name. It was the system's locale with seconds — another
  // language than the window's when they differ, and a different shape from
  // every date beside it.
  const when = (secs: number) => {
    if (!secs) return "";
    const d = new Date(secs * 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    const day = (x: Date) => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const name = day(d) === day(now) ? t("recencyToday") : day(d) === day(yesterday) ? t("recencyYesterday") : day(d);
    // Mid-sentence: "Last checked today 17:30".
    return `${name.toLowerCase()} ${time}`;
  };

  if (!info) return null;
  return (
    <>
      <SetRow label={t("rtAuto")} hint={t("rtAutoHint")}>
        <Switch on={info.autoUpdate} onToggle={() => void runtimesSetAuto(!info.autoUpdate).then(setInfo)} />
      </SetRow>
      <div className="rt-check">
        <button type="button" className="data-btn" disabled={checking} onClick={check}>
          {checking ? t("rtChecking") : t("rtCheck")}
        </button>
        <span className="rt-check-when">
          {info.lastCheck ? t("rtLastCheck", { x: when(info.lastCheck) }) : t("rtNeverChecked")}
        </span>
      </div>
      {errors.check && <div className="rt-error">{errors.check}</div>}
      <div className="rt-list">
        {info.runtimes.map((r) => {
          const busy = r.engine in installing;
          return (
            <div key={r.engine} className="rt-row">
              <div className="rt-main">
                <div className="rt-name">
                  {RUNTIME_NAME[r.engine]}
                  <span className="rt-role">{t(RUNTIME_ROLE[r.engine])}</span>
                </div>
                <div className="rt-version">
                  {r.active === "bundled" ? t("rtBundled") : t("rtPack")}
                  {" · "}
                  <span className="rt-rev" title={`${r.upstream}@${r.rev}`}>{r.rev.slice(0, 7)}</span>
                  {" · "}
                  {r.date.slice(0, 10)}
                </div>
                {errors[r.engine] && <div className="rt-error">{errors[r.engine]}</div>}
              </div>
              <div className="rt-actions">
                {!r.swappable ? (
                  <span className="rt-muted">{t("rtWithApp")}</span>
                ) : busy ? (
                  <span className="rt-progress">{progressText(installing[r.engine])}</span>
                ) : r.update ? (
                  <button type="button" className="data-btn accent" onClick={() => update(r.engine)}>
                    {t("rtUpdateTo", { x: r.update.date.slice(0, 10) })}
                  </button>
                ) : r.needsApp ? (
                  <span className="rt-muted">{t("rtNeedsApp", { x: r.needsApp })}</span>
                ) : info.lastCheck ? (
                  <span className="rt-muted">{t("rtLatest")}</span>
                ) : null}
                {r.swappable && r.active !== "bundled" && !busy && (
                  <button type="button" className="rt-link" onClick={() => void runtimesUseBundled(r.engine).then(setInfo)}>
                    {t("rtUseBundled")}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <p className="rt-note">{t("rtNote")}</p>
    </>
  );
}

export function SettingsPanel({
  open,
  value,
  onChange,
  onClose,
  maxTokensLimit = 4096,
  ctxTrainLimit,
  layersLimit,
  specSupported,
  onReloadModel,
  onModelsChanged,
  reloading = false,
  reloadHeld = false,
  onDataCleared,
  mode = "chat",
  imageModel,
  focusCat,
  focusRow,
  onManageComponents,
  onImageHistoryCleared,
  musicModel,
  onManageMusicComponents,
  onMusicHistoryCleared,
  chatModel,
}: {
  open: boolean;
  value: GenSettings;
  onChange: (next: GenSettings) => void;
  onClose: () => void;
  /** Upper bound for the max-length slider — adapts to the loaded model's context. */
  maxTokensLimit?: number;
  /** The loaded model's layer count — ceiling for the GPU-offload slider
   *  (a hardcoded 80 clipped every deeper model). */
  layersLimit?: number | null;
  /** The loaded model carries a multi-token-prediction head. `false`/absent
   *  greys the speculative-decoding switch out: there is nothing for it to do
   *  on a model that has no head. */
  specSupported?: boolean;
  /** The loaded model's trained context length, used as the slider ceiling. */
  ctxTrainLimit?: number | null;
  /** Reload the current model so context/GPU changes take effect. Absent = no model. */
  onReloadModel?: () => void;
  /** The set of installed models may have changed — e.g. the models folder
   *  now points somewhere else, so the picker is listing the wrong disk. */
  onModelsChanged?: () => void;
  reloading?: boolean;
  /** The model is in use — a reply, a Code turn: reloading waits for it. */
  reloadHeld?: boolean;
  /** Called after the user clears all conversations, so the app can reset. */
  onDataCleared?: () => void;
  /** "image" when an image model is loaded: the panel offers the image
   *  studio's settings and hides the ones only a language model uses. */
  mode?: "chat" | "image" | "music";
  /** The loaded image model — its recommended values label the "auto"
   *  choices, and its companion files are listed. */
  imageModel?: ModelInfo | null;
  /** Open on this category (the studio's "more settings" link). */
  focusCat?: CatId | null;
  /** A row to show once the category is open — its label, as the search
   *  found it (⌘K). */
  focusRow?: string | null;
  /** Show the loaded image model's companion files dialog. */
  onManageComponents?: () => void;
  /** The image history was cleared here. */
  onImageHistoryCleared?: () => void;
  /** The loaded music model: its family's parameters and engine options,
   *  and the files it runs from. */
  musicModel?: ModelInfo | null;
  /** The loaded language model — what Chaty's own prompt is shown for. */
  chatModel?: ModelInfo | null;
  /** Show the loaded music model's companion files dialog. */
  onManageMusicComponents?: () => void;
  /** The music history was cleared here. */
  onMusicHistoryCleared?: () => void;
}) {
  const { t, lang, setLang } = useI18n();
  const confirm = useConfirm();
  const [cat, setCat] = useState<CatId>("general");
  // Every slider in here is controlled, so each drag re-renders: after each
  // render, tell each one how full it is, for the track to draw its fill.
  const modalRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    modalRef.current?.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach((r) => {
      const min = Number(r.min || 0);
      const max = Number(r.max || 100);
      const pct = max > min ? ((Number(r.value) - min) / (max - min)) * 100 : 0;
      r.style.setProperty("--fill", `${Math.max(0, Math.min(100, pct))}%`);
    });
  });
  // Every category shares one scrolling body: a new one starts at its top,
  // not wherever the last one was scrolled to.
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [cat]);
  const [presetName, setPresetName] = useState("");
  const [upd, setUpd] = useState<UpdateInfo | null>(null);
  const [checking, setChecking] = useState(false);
  // The update's download — the same one the banner shows.
  const updateDl = useUpdateDownload();
  const updating = updateDl.running;
  const updProgress = updateDl.progress;
  const updError = updateDl.error;
  const set = <K extends keyof GenSettings>(key: K, v: GenSettings[K]) =>
    onChange({ ...value, [key]: v });

  /** The hover bubble for a `data-tip` label: its text and where to draw it.
   *
   *  This used to be a `::after` on the label, positioned `fixed` and clamped
   *  to the window. It could not work. A fixed box is positioned against — and
   *  clipped by — the nearest ancestor carrying a transform, and the panel's
   *  open animation (`ui-pop-in`, `both`) leaves one on `.settings-modal`,
   *  which is also `overflow: hidden`. So the bubble was measured against the
   *  window, drawn against a `.field` 362px away, and then cut off by the
   *  panel's own edge — the "sometimes hangs off the window" report, and why
   *  clamping harder never fixed it. A real element under `document.body` has
   *  no such ancestor: viewport coordinates mean the viewport, and nothing
   *  clips it. It also has a measurable height, so the placement below reads
   *  the box it is actually placing instead of estimating from text length. */
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const [modelsRoot, setModelsRootState] = useState<ModelsRootInfo | null>(null);
  const [rootError, setRootError] = useState("");
  const [rootHidden, setRootHidden] = useState(0);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const tipAnchor = useRef<DOMRect | null>(null);

  useEffect(() => {
    if (!open) {
      setTip(null);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onOver = (e: globalThis.MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.("[data-tip]");
      const text = el instanceof HTMLElement ? el.getAttribute("data-tip") : null;
      if (!text || !(el instanceof HTMLElement)) return;
      clearTimeout(timer);
      // The same short delay the CSS transition used to carry, so sweeping the
      // pointer across a column of labels does not strobe.
      timer = setTimeout(() => {
        tipAnchor.current = el.getBoundingClientRect();
        // Provisional: placed for real once the box below has been measured.
        setTip({ text, x: -9999, y: -9999 });
      }, 150);
    };
    const onOut = (e: globalThis.MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.("[data-tip]");
      if (!el) return;
      clearTimeout(timer);
      setTip(null);
    };
    document.addEventListener("mouseover", onOver, true);
    document.addEventListener("mouseout", onOut, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("mouseover", onOver, true);
      document.removeEventListener("mouseout", onOut, true);
    };
  }, [open]);

  // Place the bubble once it has a box: above its label, below when there is no
  // room above, and clamped into the window either way.
  useLayoutEffect(() => {
    const box = tipRef.current;
    const anchor = tipAnchor.current;
    if (!box || !anchor || !tip || tip.x !== -9999) return;
    const MARGIN = 12;
    const { width: w, height: h } = box.getBoundingClientRect();
    const x = Math.min(Math.max(MARGIN, anchor.left), window.innerWidth - w - MARGIN);
    const above = anchor.top - 7 - h;
    const want = above >= MARGIN ? above : anchor.bottom + 7;
    const y = Math.max(MARGIN, Math.min(want, window.innerHeight - h - MARGIN));
    setTip({ text: tip.text, x: Math.round(x), y: Math.round(y) });
  }, [tip]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // Mounted through the exit animation; fully unmounted after.
  const { mounted, closing } = useExitTransition(open);

  // ---- Data-category statistics ----
  const [stats, setStats] = useState<StatsView | null>(null);
  const refreshStats = () => {
    Promise.all([
      dataStats(),
      listModels().catch(() => []),
      ragStatus().catch(() => null),
    ])
      .then(([ds, models, rs]) =>
        setStats({
          convs: ds.conversations,
          msgs: ds.messages,
          code: ds.codeSessions,
          images: ds.images ?? 0,
          music: ds.music ?? 0,
          db: ds.dbBytes,
          models: models.length,
          // sizeMb is mebibytes (bytes / 1024²) — scaling it by 1e6 quietly
          // shaved ~4.6% off every model folder the panel reported.
          modelBytes: models.reduce((a, m) => a + (m.sizeMb ?? 0) * 1024 * 1024, 0),
          kbDocs: rs?.docs ?? 0,
          kbChunks: rs?.chunks ?? 0,
        }),
      )
      .catch(console.error);
  };
  useEffect(() => {
    if (open && cat === "data") refreshStats();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, cat]);

  const refreshModelsRoot = () => {
    getModelsRoot()
      .then(setModelsRootState)
      .catch((e) => console.error("models root:", e));
  };
  useEffect(() => {
    if (open && (cat === "model" || cat === "imageModel" || cat === "musicModel")) refreshModelsRoot();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, cat]);

  // The studio's "more settings" link opens straight onto its category; and a
  // model switch that takes a category away lands back on General.
  useEffect(() => {
    if (open && focusCat) setCat(focusCat);
  }, [open, focusCat]);
  // A row a search found: shown once its category has drawn.
  const [flash, setFlash] = useState<{ label: string; n: number } | null>(null);
  useEffect(() => {
    if (open && focusRow) setFlash({ label: focusRow, n: Date.now() });
  }, [open, focusRow]);
  useEffect(() => {
    if (!flash) return;
    const id = window.setTimeout(() => flashSetting(bodyRef.current, flash.label), 120);
    return () => window.clearTimeout(id);
  }, [flash, cat]);
  // Searching the settings, from the top of the nav.
  const [sq, setSq] = useState("");
  useEffect(() => {
    if (!open) setSq("");
  }, [open]);
  useEffect(() => {
    if (!catGroupsFor(mode).some((g) => g.includes(cat))) setCat("general");
  }, [mode, cat]);

  // Where pictures are saved when no folder is chosen, for the hint.
  const [defaultImageDir, setDefaultImageDir] = useState("");
  useEffect(() => {
    if (open && cat === "imageGen" && !defaultImageDir) {
      void imageOutputDir().then((d) => setDefaultImageDir(d ?? "")).catch(() => {});
    }
  }, [open, cat, defaultImageDir]);

  async function chooseImageDir() {
    const dir = await openDialog({ directory: true });
    if (typeof dir === "string") set("imgOutputDir", dir);
  }

  // Where pieces are saved when no folder is chosen, for the hint.
  const [defaultMusicDir, setDefaultMusicDir] = useState("");
  useEffect(() => {
    if (open && cat === "musicGen" && !defaultMusicDir) {
      void musicOutputDir().then((d) => setDefaultMusicDir(d ?? "")).catch(() => {});
    }
  }, [open, cat, defaultMusicDir]);

  async function chooseMusicDir() {
    const dir = await openDialog({ directory: true });
    if (typeof dir === "string") set("musOutputDir", dir);
  }

  const patchMusic = (patch: Partial<MusicSettings>) => onChange({ ...value, ...patch });

  /** Pick a folder for models. The backend refuses one it cannot write to, and
   *  that refusal is shown here rather than surfacing on a later download. */
  async function applyModelsRoot(dir: string | null) {
    setRootError("");
    setRootHidden(0);
    try {
      const change = await setModelsRoot(dir);
      refreshModelsRoot();
      // The picker is now listing a different disk. Without this the setting
      // only appeared to work after a restart, which reads as not working.
      onModelsChanged?.();
      // A chosen folder replaces the old locations, so models kept there stop
      // being listed. Say how many rather than letting the list quietly shrink.
      setRootHidden(change.hidden);
    } catch (e) {
      setRootError(e instanceof Error ? e.message : String(e));
    }
  }

  async function chooseModelsFolder() {
    const dir = await openDialog({ directory: true });
    if (typeof dir !== "string") return;
    await applyModelsRoot(dir);
  }

  const resetModelsFolder = () => applyModelsRoot(null);

  // ---- Voice preview ----
  /** Which sample is playing — the two voices are separate models, so each
   *  gets its own button and its own busy state. */
  const [voiceTesting, setVoiceTesting] = useState<"" | "en" | "zh">("");
  const [voiceTestError, setVoiceTestError] = useState("");
  const SAMPLE = {
    zh: "你好，这是我的中文声音。很高兴认识你。",
    en: "Hi! This is how I sound. Nice to meet you.",
  };
  // Routing is by the TEXT: Chinese in it reaches the Chinese voice, English
  // never does. So the flag rides along unchanged and the sample decides.
  const testVoice = (which: "en" | "zh") => {
    if (voiceTesting) return;
    // Must happen synchronously inside the click handler. Waiting until the
    // async native synthesis returns loses Safari/WKWebView user activation.
    primeAudioPlayback();
    setVoiceTestError("");
    setVoiceTesting(which);
    synthesize(
      SAMPLE[which],
      value.voiceSpeed,
      value.voiceSid,
      value.chineseVoice,
      value.voiceSidZh,
    )
      .then((a) => playAudio(decodeAudio(a.audio), a.sampleRate).done)
      .catch((e) => {
        console.error(e);
        setVoiceTestError(typeof e === "string" ? e : ((e as Error)?.message ?? String(e)));
      })
      .finally(() => setVoiceTesting(""));
  };

  const savePreset = () => {
    const name = presetName.trim();
    const prompt = value.systemPrompt.trim();
    if (!name || !prompt) return;
    const presets = [...value.presets.filter((p) => p.name !== name), { name, prompt }];
    onChange({ ...value, presets });
    setPresetName("");
  };
  const deletePreset = (name: string) =>
    onChange({ ...value, presets: value.presets.filter((p) => p.name !== name) });

  const [skillName, setSkillName] = useState("");
  const [skillPrompt, setSkillPrompt] = useState("");
  const saveSkill = () => {
    // Skill names become /slash entries — keep them single-token.
    const name = skillName.trim().replace(/^\/+/, "").replace(/\s+/g, "-");
    const prompt = skillPrompt.trim();
    if (!name || !prompt) return;
    const codeSkills = [...value.codeSkills.filter((s) => s.name !== name), { name, prompt }];
    onChange({ ...value, codeSkills });
    setSkillName("");
    setSkillPrompt("");
  };
  const deleteSkill = (name: string) =>
    onChange({ ...value, codeSkills: value.codeSkills.filter((s) => s.name !== name) });

  const [allowInput, setAllowInput] = useState("");
  const [mcpServers, setMcpServers] = useState<McpServerCfg[]>(loadMcpServers);
  const [mcpStatus, setMcpStatus] = useState<Record<string, string>>({});
  const [mcpName, setMcpName] = useState("");
  const [mcpCmd, setMcpCmd] = useState("");
  const [mcpToken, setMcpToken] = useState("");
  /** Store entry pending placeholder/token input before it can be added. */
  const [skillOff, setSkillOff] = useState<string[]>(disabledSkills);
  // Skill files the user imported (or dropped into ~/.chaty/skills/ by hand).
  const [userSkills, setUserSkills] = useState<UserSkill[]>([]);
  const [skillImportNote, setSkillImportNote] = useState("");
  // The shells this machine has (issue #19). Read when the Code page opens —
  // one installed since the app started should be there without a restart.
  const [shells, setShells] = useState<ShellInfo[]>([]);
  // Read afresh whenever the Code page is shown: the panel stays mounted, and
  // a file put in the folder by hand used to appear only after a restart.
  useEffect(() => {
    if (open && (cat === "code" || cat === "extensions")) {
      // `?? []` on both: an older backend (or the browser preview) answers a
      // command it does not have with null, and a null list here took the
      // whole settings page down with it.
      void skillsListUser().then((l) => setUserSkills(l ?? [])).catch(() => {});
      void agentShells().then((l) => setShells(l ?? [])).catch(() => {});
    }
  }, [open, cat]);
  async function importSkillFiles() {
    // Several at once — and the dialog's own title says so, since a file
    // picker gives no hint that ctrl-click works (issue #18).
    const picked = await openDialog({
      multiple: true,
      title: t("cmSkillImportTitle"),
      filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
    });
    const paths = picked == null ? [] : Array.isArray(picked) ? picked : [picked];
    if (paths.length === 0) return;
    // The new rows are the confirmation; only a file that failed says anything.
    const failures: string[] = [];
    for (const p of paths) {
      try {
        await skillsImport(p);
      } catch (e) {
        failures.push(`${p.split(/[\\/]/).pop()}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setUserSkills(await skillsListUser().catch(() => []));
    setSkillImportNote(failures.join("\n"));
  }
  async function removeUserSkill(s: UserSkill) {
    setSkillImportNote("");
    await skillsDeleteUser(s.path).catch((e) => setSkillImportNote(e instanceof Error ? e.message : String(e)));
    setUserSkills(await skillsListUser().catch(() => []));
  }
  const toggleSkill = (name: string) => {
    const next = skillOff.includes(name) ? skillOff.filter((n) => n !== name) : [...skillOff, name];
    setSkillOff(next);
    setDisabledSkills(next);
  };
  const [storeOpen, setStoreOpen] = useState<string | null>(null);
  const storeRowsRef = useHeightOnChange<HTMLDivElement>(storeOpen);
  const [storeInput, setStoreInput] = useState<Record<string, string>>({});
  const addFromStore = (entry: (typeof catalog)["entries"][number]) => {
    const values = storeInput;
    if (entry.transport === "http") {
      const token = (values.token ?? "").trim();
      if ((entry as { needsToken?: boolean }).needsToken && !token) return;
      applyMcp([
        ...mcpServers,
        {
          name: entry.id,
          enabled: true,
          transport: "http",
          url: (entry as { url?: string }).url ?? "",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        },
      ]);
    } else {
      const args = ((entry as { args?: string[] }).args ?? []).map((a) => {
        let out = a;
        for (const ph of (entry as { placeholders?: { key: string }[] }).placeholders ?? []) {
          out = out.split(`{${ph.key}}`).join((values[ph.key] ?? "").trim());
        }
        return out;
      });
      if (args.some((a) => /\{[a-z]+\}/.test(a))) return; // unfilled placeholder
      applyMcp([
        ...mcpServers,
        { name: entry.id, enabled: true, transport: "stdio", command: (entry as { command?: string }).command ?? "npx", args },
      ]);
    }
    setStoreOpen(null);
    setStoreInput({});
  };
  const applyMcp = (list: McpServerCfg[]) => {
    setMcpServers(list);
    saveMcpServers(list);
    void syncMcpServers(list).then((rs) => {
      setMcpStatus((prev) => {
        const st: Record<string, string> = { ...prev };
        for (const r of rs) st[r.server] = r.error ? `✗ ${r.error.slice(0, 240)}` : `✓ ${r.tools} tools`;
        return st;
      });
    });
  };
  const addMcp = () => {
    const name = mcpName.trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 16);
    const cmd = mcpCmd.trim();
    if (!name || !cmd || mcpServers.some((x) => x.name === name)) return;
    const token = mcpToken.trim();
    const cfg: McpServerCfg = /^https?:\/\//.test(cmd)
      ? { name, enabled: true, transport: "http", url: cmd, headers: token ? { Authorization: `Bearer ${token}` } : {} }
      : { name, enabled: true, transport: "stdio", command: cmd.split(/\s+/)[0], args: cmd.split(/\s+/).slice(1) };
    applyMcp([...mcpServers, cfg]);
    setMcpName("");
    setMcpCmd("");
    setMcpToken("");
  };
  const addAllow = () => {
    const p = allowInput.trim();
    if (!p) return;
    if (!value.codeAllowedCommands.includes(p)) {
      set("codeAllowedCommands", [...value.codeAllowedCommands, p]);
    }
    setAllowInput("");
  };

  // With an image model loaded the panel is the image studio's: its own two
  // categories, the general ones, and none of what only a language model
  // reads (sampling, context, thinking, tools, voice, Code). Categories come
  // in groups — the app, chat, the model, Code, the image studio, your data —
  // and the groups are set apart in the nav.
  const catLabel = Object.fromEntries(Object.entries(CAT_LABEL_KEY).map(([k, v]) => [k, t(v)])) as Record<CatId, string>;
  const catGroups = catGroupsFor(mode);
  const hits = useMemo(
    () => searchSettings(sq, lang, catGroups.flat(), (c) => catLabel[c as CatId] ?? c),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sq, lang, mode],
  );
  const goTo = (h: { cat: string; label: string }) => {
    setCat(h.cat as CatId);
    if (h.label) setFlash({ label: h.label, n: Date.now() });
  };
  const musInfo = musicModel?.music ?? null;
  const musParams = useMemo(() => (musInfo ? familyParams(musInfo.family, musInfo.requestOptions) : []), [musInfo]);
  const musSession = useMemo(() => sessionParams(musInfo?.sessionOptions), [musInfo]);

  if (!mounted) return null;

  // Where pictures go when no folder is chosen — shown as the path hint.
  const imgDefaults = imageModel?.image?.defaults ?? null;
  const imgInfo = imageModel?.image ?? null;
  const roleLabel: Record<string, string> = {
    vae: t("imgRoleVae"),
    llm: t("imgRoleLlm"),
    llmVision: t("imgRoleLlmVision"),
    clipL: t("imgRoleClipL"),
    clipG: t("imgRoleClipG"),
    t5xxl: t("imgRoleT5"),
    tokenizer: t("imgRoleTokenizer"),
  };
  const baseName = (p: string) => p.split(/[/\\]/).pop() || p;

  // Where models live and how they are found — the same whichever kind of
  // model is loaded, so both model categories show these rows.
  const modelLibraryRows = (
    <>
      <SetRow label={t("modelsFolder")} hint={t(IS_MAC ? "modelsFolderHint" : "modelsFolderHintGguf")}>
        {/* Three independent actions, not a choice between three
            states — `lang-switch` would draw them as one segmented
            control with an active segment, which is a lie about what
            they do. `row-btns` is what the voice-sample buttons use. */}
        <div className="row-btns">
          <button type="button" className="data-btn" onClick={() => void openModelsDir().catch(console.error)}>
            {t("openModelsDir")}
          </button>
          <button type="button" className="data-btn" onClick={() => void chooseModelsFolder()}>
            {t("changeModelsDir")}
          </button>
          {modelsRoot?.custom && (
            <button type="button" className="data-btn" onClick={() => void resetModelsFolder()}>
              {t("resetModelsDir")}
            </button>
          )}
        </div>
      </SetRow>
      {modelsRoot && (
        <div className="settings-hint">
          <code>{modelsRoot.custom ?? modelsRoot.effective}</code>
          {modelsRoot.custom && !modelsRoot.available && (
            <> — {t("modelsDirMissing")}</>
          )}
        </div>
      )}
      {rootHidden > 0 && (
        <div className="settings-hint">{t("modelsDirHidden").replace("{n}", String(rootHidden))}</div>
      )}
      {rootError && <div className="settings-hint settings-error">{rootError}</div>}

      <label className="field">
        <span><em className="has-tip" data-tip={t("tipHfEndpoint")}>{t("hfEndpoint")}</em></span>
        <div className="lang-switch">
          <button
            type="button"
            className={value.hfEndpoint === HF_ENDPOINT_OFFICIAL ? "active" : ""}
            onClick={() => set("hfEndpoint", HF_ENDPOINT_OFFICIAL)}
          >
            {t("hfEndpointOfficial")}
          </button>
          <button
            type="button"
            className={value.hfEndpoint === HF_ENDPOINT_MIRROR ? "active" : ""}
            onClick={() => set("hfEndpoint", HF_ENDPOINT_MIRROR)}
          >
            hf-mirror.com
          </button>
          <button
            type="button"
            className={
              value.hfEndpoint !== HF_ENDPOINT_OFFICIAL && value.hfEndpoint !== HF_ENDPOINT_MIRROR
                ? "active"
                : ""
            }
            onClick={() => {
              if (value.hfEndpoint === HF_ENDPOINT_OFFICIAL || value.hfEndpoint === HF_ENDPOINT_MIRROR) {
                set("hfEndpoint", "https://");
              }
            }}
          >
            {t("hfEndpointCustom")}
          </button>
        </div>
      </label>
      {value.hfEndpoint !== HF_ENDPOINT_OFFICIAL && value.hfEndpoint !== HF_ENDPOINT_MIRROR && (
        <div className="preset-add">
          <input
            type="text"
            placeholder="https://…"
            value={value.hfEndpoint}
            onChange={(e) => set("hfEndpoint", e.target.value)}
            spellCheck={false}
          />
        </div>
      )}
      <div className="settings-hint">{t("hfEndpointHint")}</div>
    </>
  );

  return createPortal(
    <>
    {tip && (
      // Outside the overlay on purpose: the overlay's descendants establish
      // containing blocks and clip, which is the whole reason this is not a
      // pseudo-element on the label any more.
      <div
        ref={tipRef}
        className={`settings-tip ${tip.x === -9999 ? "" : "placed"}`}
        style={{ left: tip.x, top: tip.y }}
      >
        {tip.text}
      </div>
    )}
    <div className={`settings-overlay ${closing ? "closing" : ""}`} onMouseDown={onClose}>
      <div className="settings-modal" ref={modalRef} onMouseDown={(e) => e.stopPropagation()}>
        <aside className="settings-nav">
          <div className="settings-nav-title">{t("settingsTitle")}</div>
          <div className="settings-search">
            <Icon name="search" size={13} strokeWidth={1.9} />
            <input
              type="text"
              value={sq}
              placeholder={t("setSearch")}
              aria-label={t("setSearch")}
              onChange={(e) => setSq(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && sq) {
                  e.stopPropagation();
                  setSq("");
                } else if (e.key === "Enter" && !imeEnter(e) && hits[0]) {
                  e.preventDefault();
                  goTo(hits[0]);
                }
              }}
            />
            {sq && (
              <button type="button" className="settings-search-clear" onClick={() => setSq("")} aria-label={t("cancel")} title={t("cancel")}>
                <Icon name="x" size={10} strokeWidth={2.2} />
              </button>
            )}
          </div>
          {sq.trim() ? (
            <div className="settings-hits">
              {hits.length === 0 ? (
                <div className="settings-hits-empty">{t("noMatches")}</div>
              ) : (
                hits.map((h, i) => (
                  <button
                    key={`${h.cat}:${h.label}:${i}`}
                    type="button"
                    className={`settings-hit ${cat === h.cat && flash?.label === h.label ? "active" : ""}`}
                    onClick={() => goTo(h)}
                    title={h.hint}
                  >
                    <span className="settings-hit-label">{h.label || catLabel[h.cat as CatId]}</span>
                    <span className="settings-hit-cat">{h.label ? catLabel[h.cat as CatId] : t("setSearchCategory")}</span>
                  </button>
                ))
              )}
            </div>
          ) : catGroups.map((group, gi) => (
            <div key={group[0]} className="settings-nav-group">
              {gi > 0 && <div className="settings-nav-sep" aria-hidden="true" />}
              {group.map((id) => (
                <button
                  key={id}
                  className={`settings-nav-item ${cat === id ? "active" : ""}`}
                  onClick={() => setCat(id)}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                    <path d={CAT_ICONS[id]} />
                  </svg>
                  {catLabel[id]}
                </button>
              ))}
            </div>
          ))}
        </aside>

        <div className="settings-pane">
          {/* Fixed pane header: category title + close. Only the body scrolls. */}
          <div className="settings-pane-head">
            <span className="settings-pane-title">{catLabel[cat]}</span>
            <button className="settings-close" onClick={onClose} aria-label={t("cancel")}>
              <Icon name="x" size={11} strokeWidth={2.2} />
            </button>
          </div>

          <div className="settings-pane-body" ref={bodyRef}>
          {cat === "general" && (
            <>
              <SetRow label={t("language")}>
                <div className="lang-switch">
                  {LANGS.map((l) => (
                    <button key={l.id} type="button" className={lang === l.id ? "active" : ""} onClick={() => setLang(l.id)}>
                      {l.label}
                    </button>
                  ))}
                </div>
              </SetRow>
              <SetRow label={t("setSendKey")} hint={t("setSendKeyHint")}>
                <div className="lang-switch">
                  <button type="button" className={value.sendKey === "enter" ? "active" : ""} onClick={() => set("sendKey", "enter")}>Enter</button>
                  <button type="button" className={value.sendKey === "modEnter" ? "active" : ""} onClick={() => set("sendKey", "modEnter")}>{IS_MAC ? "⌘ Enter" : `${MOD}Enter`}</button>
                </div>
              </SetRow>
              <SetRow label={t("setAutoTitle")} hint={t("setAutoTitleHint")}>
                <Switch on={value.autoTitle} onToggle={() => set("autoTitle", !value.autoTitle)} />
              </SetRow>
              <SetRow label={t("setAutoLoadLast")} hint={t("setAutoLoadLastHint")}>
                <Switch on={value.autoLoadLast} onToggle={() => set("autoLoadLast", !value.autoLoadLast)} />
              </SetRow>
              <SetRow label={t("setNotifyDone")} hint={t("setNotifyDoneHint")}>
                <Switch on={value.notifyDone} onToggle={() => set("notifyDone", !value.notifyDone)} />
              </SetRow>
            </>
          )}

          {cat === "appearance" && (
            <>
              <SetRow label={t("theme")}>
                <div className="lang-switch">
                  <button type="button" className={value.theme === "system" ? "active" : ""} onClick={() => set("theme", "system")}>{t("themeSystem")}</button>
                  <button type="button" className={value.theme === "light" ? "active" : ""} onClick={() => set("theme", "light")}>{t("themeLight")}</button>
                  <button type="button" className={value.theme === "dark" ? "active" : ""} onClick={() => set("theme", "dark")}>{t("themeDark")}</button>
                </div>
              </SetRow>
              <SetRow label={t("setDarkScheme")} hint={t("setDarkSchemeHint")}>
                <div className="lang-switch">
                  <button type="button" className={value.darkScheme === "warm" ? "active" : ""} onClick={() => set("darkScheme", "warm")}>
                    <span className="scheme-dot" style={{ background: "#201f1d" }} />
                    {t("schemeWarmCharcoal")}
                  </button>
                  <button type="button" className={value.darkScheme === "cool" ? "active" : ""} onClick={() => set("darkScheme", "cool")}>
                    <span className="scheme-dot" style={{ background: "#0e0f12" }} />
                    {t("schemeCoolCharcoal")}
                  </button>
                </div>
              </SetRow>
              <SetRow label={t("setLightScheme")} hint={t("setLightSchemeHint")}>
                <div className="lang-switch">
                  <button type="button" className={value.lightScheme === "paper" ? "active" : ""} onClick={() => set("lightScheme", "paper")}>
                    <span className="scheme-dot" style={{ background: "#faf9f7" }} />
                    {t("schemePaper")}
                  </button>
                  <button type="button" className={value.lightScheme === "cream" ? "active" : ""} onClick={() => set("lightScheme", "cream")}>
                    <span className="scheme-dot" style={{ background: "#f3eee4" }} />
                    {t("schemeCream")}
                  </button>
                </div>
              </SetRow>
              <SetRow label={t("setUiScale")} hint={t("setUiScaleHint")}>
                <div className="lang-switch">
                  {[0.9, 1, 1.1, 1.2].map((s) => (
                    <button key={s} type="button" className={Math.abs(value.uiScale - s) < 0.01 ? "active" : ""} onClick={() => set("uiScale", s)}>
                      {Math.round(s * 100)}%
                    </button>
                  ))}
                </div>
              </SetRow>
              <SetRow label={t("setAnswerSize")} hint={t("setAnswerSizeHint")}>
                <div className="lang-switch">
                  <button type="button" className={value.answerSize === "sm" ? "active" : ""} onClick={() => set("answerSize", "sm")}>{t("sizeSm")}</button>
                  <button type="button" className={value.answerSize === "md" ? "active" : ""} onClick={() => set("answerSize", "md")}>{t("sizeMd")}</button>
                  <button type="button" className={value.answerSize === "lg" ? "active" : ""} onClick={() => set("answerSize", "lg")}>{t("sizeLg")}</button>
                </div>
              </SetRow>
              <SetRow label={t("setCodeTheme")} hint={t("setCodeThemeHint")}>
                <div className="lang-switch">
                  {(Object.keys(CODE_THEMES) as CodeTheme[]).map((k) => (
                    <button key={k} type="button" className={value.codeTheme === k ? "active" : ""} onClick={() => set("codeTheme", k)}>
                      {CODE_THEMES[k].label}
                    </button>
                  ))}
                </div>
              </SetRow>
              <SetRow label={t("setReduceMotion")} hint={t("setReduceMotionHint")}>
                <Switch on={value.reduceMotion} onToggle={() => set("reduceMotion", !value.reduceMotion)} />
              </SetRow>
            </>
          )}

          {cat === "chat" && (
            <>
              <div className="field chaty-prompt-field">
                <SetRow label={t("chatyPrompt")} hint={t("chatyPromptHint")}>
                  <Switch on={value.chatyPrompt} onToggle={() => set("chatyPrompt", !value.chatyPrompt)} />
                </SetRow>
                <ChatyPromptPeek model={chatModel} on={value.chatyPrompt} />
              </div>
              <label className="field">
                <span>{t("systemPrompt")}</span>
                <textarea
                  rows={4}
                  placeholder={t("systemPromptPh")}
                  value={value.systemPrompt}
                  onChange={(e) => set("systemPrompt", e.target.value)}
                />
              </label>
              <div className="field">
                <span>{t("presets")}</span>
                {value.presets.length > 0 && (
                  <div className="preset-chips">
                    {value.presets.map((p) => (
                      <span key={p.name} className="preset-chip">
                        <button type="button" className="preset-apply" title={p.prompt} onClick={() => set("systemPrompt", p.prompt)}>
                          {p.name}
                        </button>
                        <button type="button" className="preset-del" title={t("cancel")} onClick={() => deletePreset(p.name)}><Icon name="x" size={11} strokeWidth={2.2} /></button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="preset-add">
                  <input
                    type="text"
                    placeholder={t("presetNamePh")}
                    value={presetName}
                    onChange={(e) => setPresetName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !imeEnter(e)) {
                        e.preventDefault();
                        savePreset();
                      }
                    }}
                  />
                  <button type="button" onClick={savePreset} disabled={!presetName.trim() || !value.systemPrompt.trim()}>
                    {t("presetSave")}
                  </button>
                </div>
              </div>
              <label className="field">
                <span>
                  {t("chatThinkBudget")}{" "}
                  <b>
                    {value.chatThinkBudget > 0
                      ? Math.min(value.chatThinkBudget, maxTokensLimit)
                      : t("cmThinkBudgetOff")}
                  </b>
                </span>
                <input
                  type="range"
                  min={0}
                  max={maxTokensLimit}
                  step={250}
                  value={Math.min(value.chatThinkBudget, maxTokensLimit)}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    // A limit and a floor are one or the other.
                    onChange({ ...value, chatThinkBudget: v, chatThinkFloorOn: v > 0 ? false : value.chatThinkFloorOn });
                  }}
                />
              </label>
              <div className="settings-hint">{t("chatThinkBudgetHint")}</div>
              <SetRow label={`${t("chatThinkFloor")} · ${t("experimental")}`} hint={t("chatThinkFloorHint")}>
                <Switch
                  on={value.chatThinkFloorOn}
                  onToggle={() =>
                    onChange({
                      ...value,
                      chatThinkFloorOn: !value.chatThinkFloorOn,
                      chatThinkBudget: value.chatThinkFloorOn ? value.chatThinkBudget : 0,
                    })
                  }
                />
              </SetRow>
              {value.chatThinkFloorOn && (() => {
                // Half the window at most: the prompt and the answer need the rest.
                const floorMax = Math.max(250, Math.floor(maxTokensLimit / 2 / 250) * 250);
                const floor = Math.min(value.chatThinkFloor, floorMax);
                return (
                  <label className="field">
                    <span>
                      {t("chatThinkFloorAt")} <b>{floor}</b>
                    </span>
                    <input
                      type="range"
                      min={250}
                      max={floorMax}
                      step={250}
                      value={floor}
                      onChange={(e) => set("chatThinkFloor", Number(e.target.value))}
                    />
                  </label>
                );
              })()}
              <SetRow label={t("chatCollapseCode")} hint={t("chatCollapseCodeHint")}>
                <Switch
                  on={value.chatCollapseCode}
                  onToggle={() => set("chatCollapseCode", !value.chatCollapseCode)}
                />
              </SetRow>
              <SetRow label={t("canvasEditModeLabel")} hint={t("canvasEditModeHint")}>
                <div className="lang-switch">
                  <button type="button" className={value.canvasEditMode === "patch" ? "active" : ""} onClick={() => set("canvasEditMode", "patch")}>{t("canvasEditModePatch")}</button>
                  <button type="button" className={value.canvasEditMode === "rewrite" ? "active" : ""} onClick={() => set("canvasEditMode", "rewrite")}>{t("canvasEditModeRewrite")}</button>
                </div>
              </SetRow>
            </>
          )}

          {cat === "knowledge" && (
            <>
              <label className="field">
                <span>
                  <em className="has-tip" data-tip={t("tipRagTopK")}>{t("ragTopK")}</em> <b>{value.ragTopK}</b>
                </span>
                <input
                  type="range"
                  min={1}
                  max={32}
                  step={1}
                  value={value.ragTopK}
                  onChange={(e) => set("ragTopK", Number(e.target.value))}
                />
              </label>
              <div className="settings-hint">{t("ragTopKHint")}</div>
              <SetRow label={t("kbCaptionImages")} hint={t("kbCaptionImagesHint")}>
                <Switch
                  on={value.kbCaptionImages}
                  onToggle={() => set("kbCaptionImages", !value.kbCaptionImages)}
                />
              </SetRow>
            </>
          )}

          {cat === "voice" && (
            <>
              <SetRow label={t("chineseVoice")} hint={t("chineseVoiceHint")}>
                <Switch
                  on={value.chineseVoice}
                  onToggle={() => set("chineseVoice", !value.chineseVoice)}
                />
              </SetRow>
              <label className="field">
                <span>{value.chineseVoice ? t("voiceEn") : t("voice")}</span>
                <Select
                  className="field-select"
                  value={value.voiceSid}
                  ariaLabel={value.chineseVoice ? t("voiceEn") : t("voice")}
                  onChange={(v) => set("voiceSid", v)}
                  options={VOICES.map((name, i) => ({ value: i, label: name }))}
                />
              </label>
              {value.chineseVoice && (
                <label className="field">
                  <span>{t("voiceZh")}</span>
                  <Select
                    className="field-select"
                    value={value.voiceSidZh}
                    ariaLabel={t("voiceZh")}
                    onChange={(v) => set("voiceSidZh", v)}
                    options={VOICES_ZH.map((name, i) => ({ value: i, label: name }))}
                  />
                </label>
              )}
              {value.chineseVoice && <div className="settings-hint">{t("voiceZhHint")}</div>}
              <label className="field">
                <span>
                  {t("voiceSpeed")} <b>{value.voiceSpeed.toFixed(2)}×</b>
                </span>
                <input type="range" min={0.5} max={2} step={0.05} value={value.voiceSpeed} onChange={(e) => set("voiceSpeed", Number(e.target.value))} />
              </label>
              <SetRow label={t("voicePreview")} hint={t("voicePreviewHint")}>
                {value.chineseVoice ? (
                  <div className="row-btns">
                    <button
                      type="button"
                      className="data-btn"
                      disabled={!!voiceTesting}
                      onClick={() => testVoice("zh")}
                    >
                      {voiceTesting === "zh" ? "…" : t("voicePreviewZh")}
                    </button>
                    <button
                      type="button"
                      className="data-btn"
                      disabled={!!voiceTesting}
                      onClick={() => testVoice("en")}
                    >
                      {voiceTesting === "en" ? "…" : t("voicePreviewEn")}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="data-btn"
                    disabled={!!voiceTesting}
                    // Without Chinese support every reply is read by the
                    // English voice, and so is the sample: the Chinese one
                    // came out a string of "Chinese letter".
                    onClick={() => testVoice("en")}
                  >
                    {voiceTesting ? "…" : t("voicePreviewBtn")}
                  </button>
                )}
              </SetRow>
              {voiceTestError && <div className="settings-hint settings-error">{voiceTestError}</div>}
              <SetRow label={t("voiceModelsDir")} hint={t("voiceModelsDirHint")}>
                <button
                  type="button"
                  className="data-btn"
                  onClick={() => void openVoiceModelsDir().catch(() => {})}
                >
                  {t("voiceModelsDirOpen")}
                </button>
              </SetRow>
              <div className="settings-hint">{t("voiceEngineHint")}</div>
            </>
          )}

          {cat === "model" && (
            <>
              <div className="settings-section">{t("secLoad")}</div>
              <label className="field">
                <span><em className="has-tip" data-tip={t("tipGpuAccel")}>{t("gpuAccel")}</em></span>
                <div className="lang-switch">
                  <button type="button" className={value.gpuLayers < 0 ? "active" : ""} onClick={() => set("gpuLayers", -1)}>{t("gpuAuto")}</button>
                  <button type="button" className={value.gpuLayers === 0 ? "active" : ""} onClick={() => set("gpuLayers", 0)}>{t("gpuOff")}</button>
                  <button
                    type="button"
                    className={value.gpuLayers > 0 ? "active" : ""}
                    onClick={() => set("gpuLayers", value.gpuLayers > 0 ? value.gpuLayers : 20)}
                  >
                    {t("gpuCustom")}
                  </button>
                </div>
              </label>
              {value.gpuLayers > 0 && (
                <label className="field">
                  <span>
                    {t("gpuLayersLabel")} <b>{value.gpuLayers}</b>
                  </span>
                  <input
                    type="range"
                    min={1}
                    max={Math.max(1, layersLimit ?? 80)}
                    step={1}
                    value={value.gpuLayers}
                    onChange={(e) => set("gpuLayers", Number(e.target.value))}
                  />
                </label>
              )}
              <div className="settings-hint">{t("gpuHint")}</div>
              <label className="field">
                <span><em className="has-tip" data-tip={t("tipCtxLength")}>{t("ctxLength")}</em></span>
                <div className="lang-switch">
                  <button type="button" className={value.contextLength <= 0 ? "active" : ""} onClick={() => set("contextLength", 0)}>{t("ctxAuto")}</button>
                  <button
                    type="button"
                    className={value.contextLength > 0 ? "active" : ""}
                    onClick={() => set("contextLength", value.contextLength > 0 ? value.contextLength : 8192)}
                  >
                    {t("gpuCustom")}
                  </button>
                </div>
              </label>
              {value.contextLength > 0 &&
                (() => {
                  // Slider ceiling = the loaded model's trained context (fallback
                  // 32768 when nothing is loaded) — no point offering more.
                  const ctxMax = Math.max(4096, ctxTrainLimit ?? 32768);
                  return (
                    <label className="field">
                      <span>
                        {t("ctxTokens")} <b>{Math.min(value.contextLength, ctxMax)}</b>
                      </span>
                      <input
                        type="range"
                        min={2048}
                        max={ctxMax}
                        step={2048}
                        value={Math.min(value.contextLength, ctxMax)}
                        onChange={(e) => set("contextLength", Number(e.target.value))}
                      />
                    </label>
                  );
                })()}
              <div className="settings-hint">{t("ctxHint")}</div>
              <SetRow
                label={`${t("specDecode")} · ${t("experimental")}`}
                hint={specSupported ? t("specDecodeHint") : t("specDecodeUnsupported")}
              >
                <Switch
                  on={value.speculative && !!specSupported}
                  disabled={!specSupported}
                  onToggle={() => set("speculative", !value.speculative)}
                />
              </SetRow>
              {onReloadModel && (
                <button className="settings-reload" onClick={onReloadModel} disabled={reloading || reloadHeld}>
                  {reloading ? "…" : reloadHeld ? t("busyReload") : t("reloadApply")}
                </button>
              )}
              <div className="settings-section">{t("secLibrary")}</div>
              {modelLibraryRows}
            </>
          )}

          {cat === "sampling" && (
            <>
              <div className="settings-hint">{t("samplingScopeHint")}</div>
              <label className="field">
                <span>
                  <em className="has-tip" data-tip={t("tipTemperature")}>{t("temperature")}</em> <b>{value.temperature.toFixed(2)}</b>
                </span>
                <input type="range" min={0} max={1.5} step={0.05} value={value.temperature} onChange={(e) => set("temperature", Number(e.target.value))} />
              </label>
              <label className="field">
                <span>
                  <em className="has-tip" data-tip={t("tipTopP")}>Top-P</em> <b>{value.topP.toFixed(2)}</b>
                </span>
                <input type="range" min={0.1} max={1} step={0.01} value={value.topP} onChange={(e) => set("topP", Number(e.target.value))} />
              </label>
              <label className="field">
                <span>
                  <em className="has-tip" data-tip={t("tipTopK")}>Top-K</em> <b>{value.topK === 0 ? t("off") : value.topK}</b>
                </span>
                <input type="range" min={0} max={100} step={1} value={value.topK} onChange={(e) => set("topK", Number(e.target.value))} />
              </label>
              <label className="field">
                <span>
                  <em className="has-tip" data-tip={t("tipMinP")}>Min-P</em> <b>{value.minP.toFixed(2)}</b>
                </span>
                <input type="range" min={0} max={0.5} step={0.01} value={value.minP} onChange={(e) => set("minP", Number(e.target.value))} />
              </label>
              <label className="field">
                <span>
                  <em className="has-tip" data-tip={t("tipRepeatPenalty")}>{t("repeatPenalty")}</em> <b>{value.repeatPenalty.toFixed(2)}</b>
                </span>
                <input type="range" min={1} max={1.5} step={0.01} value={value.repeatPenalty} onChange={(e) => set("repeatPenalty", Number(e.target.value))} />
              </label>
              <LimitField
                label={t("maxTokens")}
                tip={t("tipMaxTokens")}
                offLabel={t("noLimit")}
                onLabel={t("gpuCustom")}
                off={!value.limitTokens}
                onOff={(o) => set("limitTokens", !o)}
                value={Math.min(value.maxTokens, maxTokensLimit)}
              >
                <input
                  type="range"
                  min={128}
                  max={maxTokensLimit}
                  step={128}
                  value={Math.min(value.maxTokens, maxTokensLimit)}
                  onChange={(e) => set("maxTokens", Number(e.target.value))}
                />
              </LimitField>
              <label className="field">
                <span><em className="has-tip" data-tip={t("tipStopSeqs")}>{t("stopSeqs")}</em></span>
                <textarea rows={2} placeholder={t("stopSeqsPh")} value={value.stop} onChange={(e) => set("stop", e.target.value)} />
              </label>
              <button
                className="settings-reset"
                onClick={() =>
                  onChange({
                    ...value,
                    temperature: defaultSettings.temperature,
                    topP: defaultSettings.topP,
                    limitTokens: defaultSettings.limitTokens,
                    maxTokens: defaultSettings.maxTokens,
                    topK: defaultSettings.topK,
                    minP: defaultSettings.minP,
                    repeatPenalty: defaultSettings.repeatPenalty,
                    stop: defaultSettings.stop,
                  })
                }
              >
                {t("resetDefaults")}
              </button>
            </>
          )}

          {cat === "code" && (
            <>
              <div className="settings-section">{t("secGeneration")}</div>
              <label className="field">
                <span>
                  {t("cmTemp")} <b>{value.codeTemperature.toFixed(2)}</b>
                </span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={value.codeTemperature}
                  onChange={(e) => set("codeTemperature", Number(e.target.value))}
                />
              </label>
              <div className="settings-hint">{t("cmTempHint")}</div>
              <label className="field">
                <span>
                  {t("cmThinkBudget")}{" "}
                  <b>{value.codeThinkBudget > 0 ? value.codeThinkBudget : t("cmThinkBudgetOff")}</b>
                </span>
                <input
                  type="range"
                  min={0}
                  max={maxTokensLimit}
                  step={250}
                  value={value.codeThinkBudget}
                  onChange={(e) => set("codeThinkBudget", Number(e.target.value))}
                />
              </label>
              <div className="settings-hint">{t("cmThinkBudgetHint")}</div>
              {/* Eight formats and counting: a menu, not a row of buttons
                  that squeezes the label into a column. */}
              <SetRow label={t("cmToolFormat")} hint={t("cmToolFormatHint")}>
                <Select
                  className="field-select"
                  value={value.codeToolFormat}
                  ariaLabel={t("cmToolFormat")}
                  onChange={(v) => set("codeToolFormat", String(v) as GenSettings["codeToolFormat"])}
                  options={(["auto", "xml", "json", "gemma", "lfm", "ifm", "glm", "minicpm", "inkling", "olala", "gcml", "aion"] as const).map((f) => ({
                    value: f,
                    label: f === "auto" ? t("cmToolFormatAuto") : TOOL_FORMAT_LABEL[f],
                  }))}
                />
              </SetRow>
              {value.codeToolFormat === "auto" && (
                <SetRow label={t("cmToolFallback")} hint={t("cmToolFallbackHint")}>
                  <div className="lang-switch">
                    {(["xml", "json"] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        className={value.codeToolFallback === f ? "active" : ""}
                        onClick={() => set("codeToolFallback", f)}
                      >
                        {TOOL_FORMAT_LABEL[f]}
                      </button>
                    ))}
                  </div>
                </SetRow>
              )}
              <div className="settings-section">{t("secRunning")}</div>
              <LimitField
                label={t("cmMaxSteps")}
                offLabel={t("noLimit")}
                onLabel={t("gpuCustom")}
                off={value.codeMaxSteps <= 0}
                onOff={(o) => set("codeMaxSteps", o ? 0 : 64)}
                value={value.codeMaxSteps}
              >
                <input
                  type="range"
                  min={8}
                  max={256}
                  step={4}
                  value={value.codeMaxSteps}
                  onChange={(e) => set("codeMaxSteps", Number(e.target.value))}
                />
              </LimitField>
              <div className="settings-hint">{t("cmMaxStepsHint")}</div>
              <LimitField
                label={t("cmBashTimeout")}
                offLabel={t("noLimit")}
                onLabel={t("gpuCustom")}
                off={value.codeBashTimeout <= 0}
                onOff={(o) => set("codeBashTimeout", o ? 0 : 60)}
                value={`${value.codeBashTimeout}s`}
              >
                <input
                  type="range"
                  min={10}
                  max={1800}
                  step={10}
                  value={value.codeBashTimeout}
                  onChange={(e) => set("codeBashTimeout", Number(e.target.value))}
                />
              </LimitField>
              <div className="settings-hint">{t("cmBashTimeoutHint")}</div>
              {shells.length > 1 && (
                <SetRow label={t("cmShell")} hint={t("cmShellHint")}>
                  <Select
                    className="field-select"
                    value={shells.some((sh) => sh.id === value.codeShell) ? value.codeShell : ""}
                    ariaLabel={t("cmShell")}
                    onChange={(v) => {
                      const id = String(v);
                      set("codeShell", id);
                      void agentSetShell(id || null).catch(() => {});
                    }}
                    options={[
                      {
                        value: "",
                        label: `${t("cmShellDefault")} · ${shells.find((sh) => sh.default)?.name ?? ""}`,
                      },
                      ...shells.map((sh) => ({ value: sh.id, label: sh.name })),
                    ]}
                  />
                </SetRow>
              )}
              <SetRow label={t("cmHeadless")} hint={t("cmHeadlessHint")}>
                <Switch
                  on={value.codeBrowserHeadless}
                  onToggle={() => set("codeBrowserHeadless", !value.codeBrowserHeadless)}
                />
              </SetRow>
              <SetRow label={t("cmMemory")} hint={t("cmMemoryHint")}>
                <Switch
                  on={value.codeMemory}
                  onToggle={() => set("codeMemory", !value.codeMemory)}
                />
              </SetRow>
              <div className="settings-section">{t("secPermissions")}</div>
              <SetRow label={t("cmAutoReadOnly")} hint={t("cmAutoReadOnlyHint")}>
                <Switch
                  on={value.codeAutoRunReadOnly}
                  onToggle={() => set("codeAutoRunReadOnly", !value.codeAutoRunReadOnly)}
                />
              </SetRow>
              <div className="field">
                <span>{t("cmAllowlist")}</span>
                {value.codeAllowedCommands.length > 0 && (
                  <div className="preset-chips">
                    {value.codeAllowedCommands.map((p) => (
                      <span key={p} className="preset-chip">
                        <span className="preset-apply allow-chip">{p}</span>
                        <button
                          type="button"
                          className="preset-del"
                          title={t("cancel")}
                          onClick={() =>
                            set("codeAllowedCommands", value.codeAllowedCommands.filter((x) => x !== p))
                          }
                        ><Icon name="x" size={11} strokeWidth={2.2} /></button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="preset-add">
                  <input
                    type="text"
                    placeholder={t("cmAllowlistPh")}
                    value={allowInput}
                    onChange={(e) => setAllowInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !imeEnter(e)) {
                        e.preventDefault();
                        addAllow();
                      }
                    }}
                  />
                  <button type="button" onClick={addAllow} disabled={!allowInput.trim()}>
                    {t("presetSave")}
                  </button>
                </div>
              </div>
              <div className="settings-hint">{t("cmAllowlistHint")}</div>
              <div className="settings-section">{t("secDisplay")}</div>
              <SetRow label={t("cmLiveCardsOpen")} hint={t("cmLiveCardsOpenHint")}>
                <Switch
                  on={value.codeLiveCardsOpen}
                  onToggle={() => set("codeLiveCardsOpen", !value.codeLiveCardsOpen)}
                />
              </SetRow>
              <SetRow label={t("cmCollapseTools")} hint={t("cmCollapseToolsHint")}>
                <Switch
                  on={value.codeCollapseTools}
                  onToggle={() => set("codeCollapseTools", !value.codeCollapseTools)}
                />
              </SetRow>
              <SetRow label={t("cmGroupByWs")} hint={t("cmGroupByWsHint")}>
                <Switch
                  on={value.codeGroupByWorkspace}
                  onToggle={() => set("codeGroupByWorkspace", !value.codeGroupByWorkspace)}
                />
              </SetRow>
            </>
          )}

          {cat === "extensions" && (
            <>
              <div className="settings-section">{t("secSkills")}</div>
              <div className="field">
                <span>{t("cmBuiltinSkills")}</span>
                <div className="skill-rows">
                  {BUILTIN_SKILLS.map((s) => {
                    const enabled = !value.codeDisabledSkills.includes(s.name);
                    return (
                      <button
                        key={s.name}
                        type="button"
                        className={`skill-row ${enabled ? "on" : ""}`}
                        onClick={() =>
                          set(
                            "codeDisabledSkills",
                            enabled
                              ? [...value.codeDisabledSkills, s.name]
                              : value.codeDisabledSkills.filter((n) => n !== s.name),
                          )
                        }
                      >
                        <span className="skill-row-name">/{s.name}</span>
                        <span className="skill-row-desc">{lang === "zh" ? s.desc.zh : s.desc.en}</span>
                        <span className="skill-row-toggle" aria-hidden="true">
                          <span className="skill-row-knob" />
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="field">
                <span>{t("cmSkillFiles")}</span>
                <div className="skill-rows">
                  {userSkills.map((sk) => {
                    const on = !skillOff.includes(sk.name);
                    return (
                      // Laid out as the built-in rows are — the whole row
                      // toggles, its switch in the same column — with a
                      // remove button just before the switch. A div, since a
                      // button cannot hold the remove button.
                      <div
                        key={sk.path}
                        role="button"
                        tabIndex={0}
                        aria-pressed={on}
                        className={`skill-row ${on ? "on" : ""}`}
                        onClick={() => toggleSkill(sk.name)}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
                          e.preventDefault();
                          toggleSkill(sk.name);
                        }}
                      >
                        <span className="skill-row-name">{sk.name}</span>
                        <span className="skill-row-desc">{sk.description}</span>
                        <button
                          type="button"
                          className="skill-row-del"
                          title={t("cmSkillRemove")}
                          aria-label={t("cmSkillRemove")}
                          onClick={(e) => {
                            e.stopPropagation();
                            void removeUserSkill(sk);
                          }}
                        >
                          <Icon name="x" size={11} strokeWidth={2.2} />
                        </button>
                        <span className="skill-row-toggle" aria-hidden="true">
                          <span className="skill-row-knob" />
                        </span>
                      </div>
                    );
                  })}
                  {officialSkills().map((sk) => {
                    const on = !skillOff.includes(sk.name);
                    return (
                      <button
                        key={sk.name}
                        type="button"
                        className={`skill-row ${on ? "on" : ""}`}
                        onClick={() => toggleSkill(sk.name)}
                      >
                        <span className="skill-row-name">{sk.name}</span>
                        <span className="skill-row-desc">{sk.description}</span>
                        <span className="skill-row-toggle" aria-hidden="true">
                          <span className="skill-row-knob" />
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="preset-add">
                <button type="button" onClick={() => void importSkillFiles()}>
                  {t("cmSkillImport")}
                </button>
              </div>
              {skillImportNote && <div className="settings-hint skill-import-note">{skillImportNote}</div>}
              <div className="settings-hint">{t("cmSkillFilesHint")}</div>
              <div className="field">
                <span>{t("cmSkills")}</span>
                {value.codeSkills.length > 0 && (
                  <div className="preset-chips">
                    {value.codeSkills.map((s) => (
                      <span key={s.name} className="preset-chip">
                        <button
                          type="button"
                          className="preset-apply"
                          title={s.prompt}
                          onClick={() => {
                            setSkillName(s.name);
                            setSkillPrompt(s.prompt);
                          }}
                        >
                          /{s.name}
                        </button>
                        <button type="button" className="preset-del" title={t("cancel")} onClick={() => deleteSkill(s.name)}><Icon name="x" size={11} strokeWidth={2.2} /></button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="preset-add">
                  <input
                    type="text"
                    placeholder={t("cmSkillNamePh")}
                    value={skillName}
                    onChange={(e) => setSkillName(e.target.value)}
                  />
                  <button type="button" onClick={saveSkill} disabled={!skillName.trim() || !skillPrompt.trim()}>
                    {t("presetSave")}
                  </button>
                </div>
                <textarea
                  rows={3}
                  placeholder={t("cmSkillPromptPh")}
                  value={skillPrompt}
                  onChange={(e) => setSkillPrompt(e.target.value)}
                />
              </div>
              <div className="settings-hint">{t("cmSkillsHint")}</div>
              <div className="settings-section">{t("secMcp")}</div>
              <div className="field">
                <span>{t("cmMcp")}</span>
                {mcpServers.length > 0 && (
                  <div className="skill-rows">
                    {mcpServers.map((sv) => (
                      <div key={sv.name} className={`skill-row mcp-row ${sv.enabled ? "on" : ""}`}>
                        <button
                          type="button"
                          className="skill-row-toggle"
                          title={sv.enabled ? "on" : "off"}
                          onClick={() =>
                            applyMcp(mcpServers.map((x) => (x.name === sv.name ? { ...x, enabled: !x.enabled } : x)))
                          }
                        >
                          <span className="skill-row-knob" />
                        </button>
                        <span className="skill-row-name">{sv.name}</span>
                        <span className="skill-row-desc">
                          {sv.transport === "http" ? sv.url : [sv.command, ...(sv.args ?? [])].join(" ")}
                          {mcpStatus[sv.name] ? ` · ${mcpStatus[sv.name]}` : ""}
                        </span>
                        <label className="mcp-trust" title={t("cmMcpHint")}>
                          <input
                            type="checkbox"
                            checked={sv.trusted === true}
                            onChange={(e) =>
                              applyMcp(mcpServers.map((x) => (x.name === sv.name ? { ...x, trusted: e.target.checked } : x)))
                            }
                          />
                          {t("cmMcpTrusted")}
                        </label>
                        <button type="button" className="preset-del" title={t("cancel")} onClick={() => applyMcp(mcpServers.filter((x) => x.name !== sv.name))}>
                          <Icon name="x" size={11} strokeWidth={2.2} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="preset-add">
                  <input type="text" placeholder={t("cmMcpNamePh")} value={mcpName} onChange={(e) => setMcpName(e.target.value)} style={{ maxWidth: 120 }} />
                  <input type="text" placeholder={t("cmMcpCmdPh")} value={mcpCmd} onChange={(e) => setMcpCmd(e.target.value)} />
                  <button type="button" onClick={addMcp} disabled={!mcpName.trim() || !mcpCmd.trim()}>
                    {t("presetSave")}
                  </button>
                </div>
                {/^https?:\/\//.test(mcpCmd.trim()) && (
                  <input type="password" placeholder={t("cmMcpTokenPh")} value={mcpToken} onChange={(e) => setMcpToken(e.target.value)} />
                )}
              </div>
              <div className="settings-hint">{t("cmMcpHint")}</div>
              <div className="field">
                <span>{t("cmMcpStore")}</span>
                <div className="skill-rows" ref={storeRowsRef}>
                  {catalog.entries.map((en) => {
                    const installed = mcpServers.some((x) => x.name === en.id);
                    const needsInput =
                      (en as { needsToken?: boolean }).needsToken === true ||
                      ((en as { placeholders?: unknown[] }).placeholders?.length ?? 0) > 0;
                    const open = storeOpen === en.id;
                    return (
                      <div key={en.id} className="skill-row mcp-row on">
                        <span className="skill-row-name">{lang === "zh" ? en.title.zh : en.title.en}</span>
                        <span className="skill-row-desc" title={lang === "zh" ? en.permNote.zh : en.permNote.en}>
                          {lang === "zh" ? en.desc.zh : en.desc.en}
                        </span>
                        {en.probe != null && <span className="mcp-cert"><Icon name="check" size={11} strokeWidth={2.2} /> {t("cmMcpCertified")}</span>}
                        <button
                          type="button"
                          className="preset-apply"
                          disabled={installed}
                          onClick={() => {
                            if (installed) return;
                            if (needsInput && !open) {
                              setStoreOpen(en.id);
                              setStoreInput({});
                              return;
                            }
                            addFromStore(en);
                          }}
                        >
                          {installed ? t("cmMcpAdded") : t("cmMcpAddBtn")}
                        </button>
                        {open && !installed && (
                          <div className="mcp-store-inputs">
                            {((en as { placeholders?: { key: string; label: { zh: string; en: string } }[] }).placeholders ?? []).map((ph) => (
                              <input
                                key={ph.key}
                                type="text"
                                placeholder={lang === "zh" ? ph.label.zh : ph.label.en}
                                value={storeInput[ph.key] ?? ""}
                                onChange={(ev) => setStoreInput((v) => ({ ...v, [ph.key]: ev.target.value }))}
                              />
                            ))}
                            {(en as { needsToken?: boolean }).needsToken && (
                              <input
                                type="password"
                                placeholder={t("cmMcpTokenPh")}
                                value={storeInput.token ?? ""}
                                onChange={(ev) => setStoreInput((v) => ({ ...v, token: ev.target.value }))}
                              />
                            )}
                            <button type="button" className="preset-apply" onClick={() => addFromStore(en)}>
                              {t("cmMcpAddBtn")}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="settings-hint">{t("cmMcpStoreHint")}</div>
            </>
          )}

          {cat === "imageGen" && (
            <>
              {!imgDefaults && <div className="settings-hint">{t("imgSetNoModel")}</div>}
              <div className="settings-section">{t("secSize")}</div>
              <label className="field">
                <span>{t("imgAspect")}</span>
                <div className="lang-switch is-set-wrap">
                  {ASPECTS.map((a) => (
                    <button key={a} type="button" className={value.imgAspect === a ? "active" : ""} onClick={() => set("imgAspect", a)}>
                      {a}
                    </button>
                  ))}
                  <button type="button" className={value.imgAspect === "custom" ? "active" : ""} onClick={() => set("imgAspect", "custom")}>
                    {t("imgAspectCustom")}
                  </button>
                </div>
              </label>
              {value.imgAspect === "custom" ? (
                <div className="field">
                  <span>{t("imgCustomSize")}</span>
                  <div className="is-set-size">
                    <input type="number" min={64} max={4096} step={imgDefaults?.align ?? 64} value={value.imgCustomW} onChange={(e) => set("imgCustomW", Number(e.target.value))} />
                    <span>×</span>
                    <input type="number" min={64} max={4096} step={imgDefaults?.align ?? 64} value={value.imgCustomH} onChange={(e) => set("imgCustomH", Number(e.target.value))} />
                  </div>
                  {imgDefaults && <div className="settings-hint">{t("imgAlignHint", { n: imgDefaults.align })}</div>}
                </div>
              ) : (
                <label className="field">
                  <span><em className="has-tip" data-tip={t("imgResolutionTip")}>{t("imgResolution")}</em></span>
                  <div className="lang-switch is-set-wrap">
                    <button type="button" className={value.imgBase <= 0 ? "active" : ""} onClick={() => set("imgBase", 0)}>
                      {t("imgAuto")}{imgDefaults ? ` (${imgDefaults.baseSize})` : ""}
                    </button>
                    {BASE_SIZES.filter((b) => b !== imgDefaults?.baseSize).map((b) => (
                      <button key={b} type="button" className={value.imgBase === b ? "active" : ""} onClick={() => set("imgBase", b)}>
                        {b}
                      </button>
                    ))}
                  </div>
                </label>
              )}
              <label className="field">
                <span>
                  {t("imgBatch")} <b>{value.imgBatch}</b>
                </span>
                <input type="range" min={1} max={8} step={1} value={value.imgBatch} onChange={(e) => set("imgBatch", Number(e.target.value))} />
              </label>
              <div className="settings-section">{t("setCatSampling")}</div>
              <LimitField
                label={t("imgSteps")}
                tip={t("imgStepsTip")}
                offLabel={`${t("imgRecommended")}${imgDefaults ? ` ${imgDefaults.steps}` : ""}`}
                onLabel={t("gpuCustom")}
                off={value.imgSteps <= 0}
                onOff={(o) => set("imgSteps", o ? 0 : imgDefaults?.steps ?? 20)}
                value={value.imgSteps}
              >
                <input type="range" min={1} max={100} step={1} value={value.imgSteps > 0 ? value.imgSteps : imgDefaults?.steps ?? 20} onChange={(e) => set("imgSteps", Number(e.target.value))} />
              </LimitField>
              <LimitField
                label="CFG"
                tip={t("imgCfgTip")}
                offLabel={`${t("imgRecommended")}${imgDefaults ? ` ${imgDefaults.cfgScale}` : ""}`}
                onLabel={t("gpuCustom")}
                off={value.imgCfg <= 0}
                onOff={(o) => set("imgCfg", o ? 0 : imgDefaults?.cfgScale ?? 7)}
                value={value.imgCfg}
              >
                <input type="range" min={1} max={20} step={0.5} value={value.imgCfg > 0 ? value.imgCfg : imgDefaults?.cfgScale ?? 7} onChange={(e) => set("imgCfg", Number(e.target.value))} />
              </LimitField>
              {imgDefaults?.guidance != null && (
                <LimitField
                  label={t("imgGuidance")}
                  tip={t("imgGuidanceTip")}
                  offLabel={`${t("imgRecommended")} ${imgDefaults.guidance}`}
                  onLabel={t("gpuCustom")}
                  off={value.imgGuidance <= 0}
                  onOff={(o) => set("imgGuidance", o ? 0 : imgDefaults.guidance ?? 3.5)}
                  value={value.imgGuidance}
                >
                  <input type="range" min={0.1} max={10} step={0.1} value={value.imgGuidance > 0 ? value.imgGuidance : imgDefaults.guidance} onChange={(e) => set("imgGuidance", Number(e.target.value))} />
                </LimitField>
              )}
              <LimitField
                label={t("imgFlowShift")}
                tip={t("imgFlowShiftTip")}
                offLabel={t("imgRecommended")}
                onLabel={t("gpuCustom")}
                off={value.imgFlowShift <= 0}
                onOff={(o) => set("imgFlowShift", o ? 0 : imgDefaults?.flowShift || 3)}
                value={value.imgFlowShift}
              >
                <input type="range" min={0.5} max={12} step={0.5} value={value.imgFlowShift > 0 ? value.imgFlowShift : imgDefaults?.flowShift || 3} onChange={(e) => set("imgFlowShift", Number(e.target.value))} />
              </LimitField>
              <SetRow label={t("imgSampler")} hint={t("imgSamplerHint")}>
                <Select
                  value={value.imgSampler}
                  ariaLabel={t("imgSampler")}
                  options={[
                    { value: "", label: `${t("imgAuto")} (${imgDefaults?.sampler || imgInfo?.defaultSampler || "—"})` },
                    ...engineLists(imgInfo).samplers.map((x) => ({ value: x, label: x })),
                  ]}
                  onChange={(v) => set("imgSampler", v)}
                />
              </SetRow>
              <SetRow label={t("imgScheduler")} hint={t("imgSchedulerHint")}>
                <Select
                  value={value.imgScheduler}
                  ariaLabel={t("imgScheduler")}
                  options={[
                    { value: "", label: `${t("imgAuto")} (${imgDefaults?.scheduler || imgInfo?.defaultScheduler || "—"})` },
                    ...engineLists(imgInfo).schedulers.map((x) => ({ value: x, label: x })),
                  ]}
                  onChange={(v) => set("imgScheduler", v)}
                />
              </SetRow>
              {(imgInfo?.family === "sd1" || imgInfo?.family === "sdxl") && (
                <LimitField
                  label="CLIP skip"
                  tip={t("imgClipSkipTip")}
                  offLabel={t("imgAuto")}
                  onLabel={t("gpuCustom")}
                  off={value.imgClipSkip <= 0}
                  onOff={(o) => set("imgClipSkip", o ? -1 : 2)}
                  value={value.imgClipSkip}
                >
                  <input type="range" min={1} max={12} step={1} value={value.imgClipSkip > 0 ? value.imgClipSkip : 2} onChange={(e) => set("imgClipSkip", Number(e.target.value))} />
                </LimitField>
              )}
              <SetRow label={t("imgAccel")} hint={t("imgAccelHint")}>
                <div className="lang-switch">
                  <button type="button" className={value.imgAccel === "off" ? "active" : ""} onClick={() => set("imgAccel", "off")}>{t("off")}</button>
                  <button type="button" className={value.imgAccel === "balanced" ? "active" : ""} onClick={() => set("imgAccel", "balanced")}>{t("imgAccelBalanced")}</button>
                  <button type="button" className={value.imgAccel === "fast" ? "active" : ""} onClick={() => set("imgAccel", "fast")}>{t("imgAccelFast")}</button>
                </div>
              </SetRow>
              <SetRow label={t("imgSeed")} hint={t("imgSeedHint")}>
                <div className="row-btns">
                  <div className="lang-switch">
                    <button type="button" className={!value.imgSeedLock ? "active" : ""} onClick={() => set("imgSeedLock", false)}>
                      {t("imgSeedRandom")}
                    </button>
                    <button type="button" className={value.imgSeedLock ? "active" : ""} onClick={() => set("imgSeedLock", true)}>
                      {t("imgSeedFixed")}
                    </button>
                  </div>
                  {value.imgSeedLock && (
                    <input className="is-set-seed" type="number" min={0} value={value.imgSeed} onChange={(e) => set("imgSeed", Math.max(0, Number(e.target.value) || 0))} />
                  )}
                </div>
              </SetRow>
              <div className="settings-section">{t("secPromptRef")}</div>
              {(!imgDefaults || imgDefaults.negativePrompt) ? (
                <label className="field">
                  <span><em className="has-tip" data-tip={t("imgNegativeTip")}>{t("imgNegativeDefault")}</em></span>
                  <textarea rows={2} placeholder={t("imgNegativePh")} value={value.imgNegative} onChange={(e) => set("imgNegative", e.target.value)} />
                </label>
              ) : (
                <div className="settings-hint">{t("imgNegativeUnused")}</div>
              )}
              <label className="field">
                <span>
                  <em className="has-tip" data-tip={t("imgStrengthHint")}>{t("imgStrength")}</em> <b>{value.imgStrength.toFixed(2)}</b>
                </span>
                <input type="range" min={0.05} max={1} step={0.05} value={value.imgStrength} onChange={(e) => set("imgStrength", Number(e.target.value))} />
              </label>
              <SetRow label={t("imgAutoChain")} hint={t("imgAutoChainHint")}>
                <Switch on={value.imgAutoChain} onToggle={() => set("imgAutoChain", !value.imgAutoChain)} />
              </SetRow>
              <div className="settings-section">{t("secPreviewOutput")}</div>
              <SetRow label={t("imgPreview")} hint={t("imgPreviewHint")}>
                <div className="lang-switch">
                  <button type="button" className={value.imgPreview === "proj" ? "active" : ""} onClick={() => set("imgPreview", "proj")}>{t("imgPreviewFast")}</button>
                  <button type="button" className={value.imgPreview === "vae" ? "active" : ""} onClick={() => set("imgPreview", "vae")}>{t("imgPreviewExact")}</button>
                  <button type="button" className={value.imgPreview === "none" ? "active" : ""} onClick={() => set("imgPreview", "none")}>{t("off")}</button>
                </div>
              </SetRow>
              {value.imgPreview !== "none" && (
                <label className="field">
                  <span>
                    {t("imgPreviewEvery")} <b>{value.imgPreviewInterval}</b>
                  </span>
                  <input type="range" min={1} max={10} step={1} value={value.imgPreviewInterval} onChange={(e) => set("imgPreviewInterval", Number(e.target.value))} />
                </label>
              )}
              <SetRow label={t("imgVaeTiling")} hint={t("imgVaeTilingHint")}>
                <Switch on={value.imgVaeTiling} onToggle={() => set("imgVaeTiling", !value.imgVaeTiling)} />
              </SetRow>
              <SetRow label={t("imgFormat")} hint={t("imgFormatHint")}>
                <div className="lang-switch">
                  <button type="button" className={value.imgFormat === "png" ? "active" : ""} onClick={() => set("imgFormat", "png")}>PNG</button>
                  <button type="button" className={value.imgFormat === "jpg" ? "active" : ""} onClick={() => set("imgFormat", "jpg")}>JPG</button>
                </div>
              </SetRow>
              <SetRow label={t("imgOutputDir")} hint={t("imgOutputDirHint")}>
                <div className="row-btns">
                  <button type="button" className="data-btn" onClick={() => void openExternal(value.imgOutputDir.trim() || defaultImageDir).catch(console.error)}>
                    {t("imgOpenFolder")}
                  </button>
                  <button type="button" className="data-btn" onClick={() => void chooseImageDir()}>
                    {t("changeModelsDir")}
                  </button>
                  {value.imgOutputDir.trim() && (
                    <button type="button" className="data-btn" onClick={() => set("imgOutputDir", "")}>
                      {t("resetModelsDir")}
                    </button>
                  )}
                </div>
              </SetRow>
              <div className="settings-hint">
                <code>{value.imgOutputDir.trim() || defaultImageDir}</code>
              </div>
              <button
                className="settings-reset"
                onClick={() =>
                  onChange({
                    ...value,
                    imgAspect: IMAGE_SETTINGS_DEFAULTS.imgAspect,
                    imgBase: IMAGE_SETTINGS_DEFAULTS.imgBase,
                    imgSteps: IMAGE_SETTINGS_DEFAULTS.imgSteps,
                    imgCfg: IMAGE_SETTINGS_DEFAULTS.imgCfg,
                    imgGuidance: IMAGE_SETTINGS_DEFAULTS.imgGuidance,
                    imgFlowShift: IMAGE_SETTINGS_DEFAULTS.imgFlowShift,
                    imgSampler: IMAGE_SETTINGS_DEFAULTS.imgSampler,
                    imgScheduler: IMAGE_SETTINGS_DEFAULTS.imgScheduler,
                    imgBatch: IMAGE_SETTINGS_DEFAULTS.imgBatch,
                    imgClipSkip: IMAGE_SETTINGS_DEFAULTS.imgClipSkip,
                    imgStrength: IMAGE_SETTINGS_DEFAULTS.imgStrength,
                    imgSeedLock: IMAGE_SETTINGS_DEFAULTS.imgSeedLock,
                  })
                }
              >
                {t("resetDefaults")}
              </button>
            </>
          )}

          {cat === "imageModel" && (
            <>
              {imageModel && imgInfo && (
                <div className="is-set-model">
                  <div className="is-set-model-name">{imageModel.name}</div>
                  <div className="is-set-model-meta">
                    {[
                      imgInfo.familyName,
                      // The engine's own name for it, when it says more than the family.
                      imgInfo.engineVersion.toLowerCase().replace(/[^a-z0-9]/g, "") !== imgInfo.familyName.toLowerCase().replace(/[^a-z0-9]/g, "")
                        ? imgInfo.engineVersion
                        : null,
                      imageModel.quant,
                      imageModel.sizeMb ? fmtGbFromMb(imageModel.sizeMb) : null,
                      imgInfo.onCpu ? "CPU" : imgInfo.device || "GPU",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                  {imgInfo.components.length > 0 && (
                    <div className="is-set-comps">
                      {imgInfo.components.map((c) => (
                        <div key={c.role} className="is-set-comp" title={c.path}>
                          <span>{roleLabel[c.role] ?? c.role}</span>
                          <code>{baseName(c.path)}</code>
                        </div>
                      ))}
                    </div>
                  )}
                  {onManageComponents && (
                    <button type="button" className="data-btn" onClick={onManageComponents}>
                      {t("imgManageComponents")}
                    </button>
                  )}
                </div>
              )}
              <div className="settings-section">{t("secDevice")}</div>
              {/* An MLX image model runs whole on the GPU, from unified
                  memory; the device and placement options are
                  stable-diffusion.cpp's. */}
              {imgInfo?.engine === "mlx" ? (
                <div className="settings-hint">{t("imgMlxEngineHint")}</div>
              ) : (
                <>
                  <label className="field">
                    <span><em className="has-tip" data-tip={t("imgDeviceTip")}>{t("imgDevice")}</em></span>
                    <div className="lang-switch">
                      <button type="button" className={value.imgDevice === "gpu" ? "active" : ""} onClick={() => set("imgDevice", "gpu")}>{t("imgDeviceGpu")}</button>
                      <button type="button" className={value.imgDevice === "cpu" ? "active" : ""} onClick={() => set("imgDevice", "cpu")}>{t("imgDeviceCpu")}</button>
                    </div>
                  </label>
                  <div className="settings-hint">{t("imgDeviceHint")}</div>
                  <SetRow label={t("imgOffload")} hint={t("imgOffloadHint")}>
                    <Switch on={value.imgOffload && value.imgDevice === "gpu"} disabled={value.imgDevice === "cpu"} onToggle={() => set("imgOffload", !value.imgOffload)} />
                  </SetRow>
                  <SetRow label={t("imgTeCpu")} hint={t("imgTeCpuHint")}>
                    <Switch on={value.imgTeCpu} disabled={value.imgDevice === "cpu"} onToggle={() => set("imgTeCpu", !value.imgTeCpu)} />
                  </SetRow>
                  <SetRow label={t("imgVaeCpu")} hint={t("imgVaeCpuHint")}>
                    <Switch on={value.imgVaeCpu} disabled={value.imgDevice === "cpu"} onToggle={() => set("imgVaeCpu", !value.imgVaeCpu)} />
                  </SetRow>
                  <SetRow label={t("imgFlashAttn")} hint={t("imgFlashAttnHint")}>
                    <Switch on={value.imgFlashAttn} onToggle={() => set("imgFlashAttn", !value.imgFlashAttn)} />
                  </SetRow>
                  <LimitField
                    label={t("imgMaxVram")}
                    tip={t("imgMaxVramTip")}
                    offLabel={t("noLimit")}
                    onLabel={t("gpuCustom")}
                    off={value.imgMaxVram <= 0}
                    onOff={(o) => set("imgMaxVram", o ? 0 : 8)}
                    value={`${value.imgMaxVram} GB`}
                  >
                    <input type="range" min={1} max={96} step={1} value={value.imgMaxVram > 0 ? value.imgMaxVram : 8} onChange={(e) => set("imgMaxVram", Number(e.target.value))} />
                  </LimitField>
                  <LimitField
                    label={t("imgThreads")}
                    offLabel={t("imgAuto")}
                    onLabel={t("gpuCustom")}
                    off={value.imgThreads <= 0}
                    onOff={(o) => set("imgThreads", o ? 0 : 4)}
                    value={value.imgThreads}
                  >
                    <input type="range" min={1} max={64} step={1} value={value.imgThreads > 0 ? value.imgThreads : 4} onChange={(e) => set("imgThreads", Number(e.target.value))} />
                  </LimitField>
                  <SetRow label={t("imgMmap")} hint={t("imgMmapHint")}>
                    <Switch on={value.imgMmap} onToggle={() => set("imgMmap", !value.imgMmap)} />
                  </SetRow>
                  {onReloadModel && (
                    <button className="settings-reload" onClick={onReloadModel} disabled={reloading || reloadHeld}>
                      {reloading ? "…" : reloadHeld ? t("busyReload") : t("reloadApply")}
                    </button>
                  )}
                </>
              )}
              <div className="settings-section">{t("secLibrary")}</div>
              {modelLibraryRows}
            </>
          )}

          {cat === "musicGen" && (
            <>
              {!musInfo && <div className="settings-hint">{t("musSetNoModel")}</div>}
              {musInfo && (
                <>
                  <div className="settings-hint">{t("musSetIntro", { family: musInfo.familyName })}</div>
                  {([
                    ["main", t("musSecMain")],
                    ["sampling", t("musSecSampling")],
                    ["score", t("musSecScore")],
                    ["more", t("musSecMore")],
                  ] as const).map(([group, title]) => {
                    const ps = musParams.filter((p) => p.group === group);
                    if (ps.length === 0) return null;
                    return (
                      <div key={group} className="ms-set-group">
                        <div className="settings-section">{title}</div>
                        {group === "score" && <div className="settings-hint">{t("musSecScoreHint")}</div>}
                        {group === "more" && musParams.some((p) => p.label.en === p.key) && (
                          <div className="settings-hint">{t("musSecMoreHint")}</div>
                        )}
                        {ps.map((p) => (
                          <MusicParamField
                            key={p.key}
                            p={p}
                            value={paramValue(value, musInfo.family, p)}
                            custom={isCustom(value, musInfo.family, p.key)}
                            onChange={(v) => patchMusic(withParam(value, musInfo.family, p.key, v))}
                          />
                        ))}
                      </div>
                    );
                  })}
                  <button
                    type="button"
                    className="data-btn"
                    onClick={() =>
                      patchMusic({
                        musParams: { ...value.musParams, [musInfo.family]: {} },
                        musLength: { ...value.musLength, [musInfo.family]: 0 },
                        musPlanning: "full",
                      })
                    }
                  >
                    {t("musResetRecommended")}
                  </button>
                </>
              )}
              <div className="settings-section">{t("musSecOutput")}</div>
              <SetRow label={t("musAutoPlay")} hint={t("musAutoPlayHint")}>
                <Switch on={value.musAutoPlay} onToggle={() => set("musAutoPlay", !value.musAutoPlay)} />
              </SetRow>
              <SetRow label={t("musOutputDir")} hint={t("musOutputDirHint")}>
                <div className="row-btns">
                  <button type="button" className="data-btn" onClick={() => void openExternal(value.musOutputDir.trim() || defaultMusicDir).catch(console.error)}>
                    {t("imgOpenFolder")}
                  </button>
                  <button type="button" className="data-btn" onClick={() => void chooseMusicDir()}>
                    {t("changeModelsDir")}
                  </button>
                  {value.musOutputDir.trim() && (
                    <button type="button" className="data-btn" onClick={() => set("musOutputDir", "")}>
                      {t("resetModelsDir")}
                    </button>
                  )}
                </div>
              </SetRow>
              <div className="settings-hint">
                <code>{value.musOutputDir.trim() || defaultMusicDir}</code>
              </div>
            </>
          )}

          {cat === "musicModel" && (
            <>
              {musicModel && musInfo && (
                <div className="is-set-model">
                  <div className="is-set-model-name">{musicModel.name}</div>
                  <div className="is-set-model-meta">
                    {[
                      musInfo.familyName,
                      musicModel.quant,
                      musicModel.sizeMb ? fmtGbFromMb(musicModel.sizeMb) : null,
                      musInfo.onCpu ? "CPU" : musInfo.device || "GPU",
                      musInfo.engineVersion ? `audio.cpp ${musInfo.engineVersion.slice(0, 7)}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                  {musInfo.components.length > 0 && (
                    <div className="is-set-comps">
                      {musInfo.components.map((c) => (
                        <div key={c.file} className="is-set-comp" title={c.file}>
                          <span>{t(c.role === "vae" ? "musRoleVae" : c.role === "weights" ? "musRoleWeights" : c.role === "tokenizer" ? "musRoleTokenizer" : "musRoleConfig")}</span>
                          <code>{c.file}</code>
                        </div>
                      ))}
                    </div>
                  )}
                  {onManageMusicComponents && (
                    <button type="button" className="data-btn" onClick={onManageMusicComponents}>
                      {t("musManageComponents")}
                    </button>
                  )}
                </div>
              )}
              <div className="settings-section">{t("secDevice")}</div>
              <label className="field">
                <span><em className="has-tip" data-tip={t("musDeviceTip")}>{t("imgDevice")}</em></span>
                <div className="lang-switch">
                  <button type="button" className={value.musDevice === "gpu" ? "active" : ""} onClick={() => set("musDevice", "gpu")}>{t("imgDeviceGpu")}</button>
                  <button type="button" className={value.musDevice === "cpu" ? "active" : ""} onClick={() => set("musDevice", "cpu")}>{t("imgDeviceCpu")}</button>
                </div>
              </label>
              <div className="settings-hint">{t("musDeviceHint")}</div>
              <LimitField
                label={t("imgThreads")}
                offLabel={t("imgAuto")}
                onLabel={t("gpuCustom")}
                off={value.musThreads <= 0}
                onOff={(o) => set("musThreads", o ? 0 : 4)}
                value={value.musThreads}
              >
                <input type="range" min={1} max={64} step={1} value={value.musThreads > 0 ? value.musThreads : 4} onChange={(e) => set("musThreads", Number(e.target.value))} />
              </LimitField>
              {musInfo && musSession.length > 0 && (
                <>
                  <div className="settings-section">{t("musSecEngine")}</div>
                  <div className="settings-hint">{t("musSecEngineHint")}</div>
                  {musSession.map((p) => {
                    const cur = value.musSession[musInfo.family]?.[p.key];
                    const custom = cur != null && cur !== "";
                    return (
                      <MusicParamField
                        key={p.key}
                        p={p}
                        value={custom ? cur : p.def}
                        custom={custom}
                        onChange={(v) => {
                          const next = { ...(value.musSession[musInfo.family] ?? {}) };
                          if (v == null) delete next[p.key];
                          else next[p.key] = v;
                          patchMusic({ musSession: { ...value.musSession, [musInfo.family]: next } });
                        }}
                      />
                    );
                  })}
                </>
              )}
              {onReloadModel && (
                <button className="settings-reload" onClick={onReloadModel} disabled={reloading || reloadHeld}>
                  {reloading ? "…" : reloadHeld ? t("busyReload") : t("reloadApply")}
                </button>
              )}
              <div className="settings-section">{t("secLibrary")}</div>
              {modelLibraryRows}
            </>
          )}

          {cat === "data" && (
            <>
              <div className="stats-grid">
                <div className="stat-tile">
                  <span className="stat-num">{stats ? stats.convs : "–"}</span>
                  <span className="stat-label">{t("statConvs")}</span>
                </div>
                <div className="stat-tile">
                  <span className="stat-num">{stats ? stats.msgs : "–"}</span>
                  <span className="stat-label">{t("statMsgs")}</span>
                </div>
                <div className="stat-tile">
                  <span className="stat-num">{stats ? stats.code : "–"}</span>
                  <span className="stat-label">{t("statCodeSessions")}</span>
                </div>
                <div className="stat-tile">
                  <span className="stat-num">{stats ? stats.images : "–"}</span>
                  <span className="stat-label">{t("statImages")}</span>
                </div>
                <div className="stat-tile">
                  <span className="stat-num">{stats ? stats.music : "–"}</span>
                  <span className="stat-label">{t("statMusic")}</span>
                </div>
                <div className="stat-tile">
                  <span className="stat-num">
                    {stats ? stats.models : "–"}
                    {stats && stats.modelBytes > 0 && <em className="stat-sub">{fmtBytes(stats.modelBytes)}</em>}
                  </span>
                  <span className="stat-label">{t("statModels")}</span>
                </div>
                <div className="stat-tile">
                  <span className="stat-num">{stats ? stats.kbDocs : "–"}</span>
                  <span className="stat-label">{t("statKbDocs")}</span>
                </div>
                <div className="stat-tile">
                  <span className="stat-num">{stats ? stats.kbChunks : "–"}</span>
                  <span className="stat-label">{t("statKbChunks")}</span>
                </div>
              </div>
              <div className="settings-hint stats-db-line">
                {t("statDbSize")}{lang === "zh" ? "：" : ": "}{stats ? fmtBytes(stats.db) : "–"}
              </div>
              <div className="settings-section">{t("secStorage")}</div>
              <SetRow label={t("dataFolder")} hint={t("dataHint")}>
                <button type="button" className="data-btn" onClick={() => void openDataDir().catch(console.error)}>
                  {t("openDataDir")}
                </button>
              </SetRow>
              <SetRow label={t("errorLog")} hint={t("errorLogHint")}>
                {/* Open and clear act on the same file: one row, two buttons. */}
                <div className="row-btns">
                  <button type="button" className="data-btn" onClick={() => { void openErrorLog().catch(() => {}); }}>
                    {t("errorLogOpen")}
                  </button>
                  <button
                    type="button"
                    className="data-btn danger"
                    onClick={async () => {
                      if (
                        !(await confirm({
                          message: t("confirmClearErrorLog"),
                          title: t("errorLogClear"),
                          confirmLabel: t("errorLogClear"),
                          danger: true,
                        }))
                      ) {
                        return;
                      }
                      void clearErrorLog().catch(console.error);
                    }}
                  >
                    {t("errorLogClear")}
                  </button>
                </div>
              </SetRow>
              <div className="settings-section">{t("secClear")}</div>
              <SetRow label={t("clearAllChats")} hint={t("clearChatsHint")}>
                <button
                  type="button"
                  className="data-btn danger"
                  onClick={async () => {
                    if (
                      !(await confirm({
                        message: t("confirmClearChats"),
                        title: t("clearAllChats"),
                        confirmLabel: t("clearAllChats"),
                        danger: true,
                      }))
                    ) {
                      return;
                    }
                    clearAllConversations()
                      .then(() => {
                        onDataCleared?.();
                        refreshStats();
                      })
                      .catch(console.error);
                  }}
                >
                  {t("clearAllChats")}
                </button>
              </SetRow>
              <SetRow label={t("imgClearHistory")} hint={t("imgClearHistoryHint")}>
                <button
                  type="button"
                  className="data-btn danger"
                  onClick={async () => {
                    if (
                      !(await confirm({
                        message: t("imgClearHistoryConfirm"),
                        title: t("imgClearHistory"),
                        confirmLabel: t("imgClearHistory"),
                        danger: true,
                      }))
                    ) {
                      return;
                    }
                    imageHistoryClear(true)
                      .then(() => {
                        onImageHistoryCleared?.();
                        refreshStats();
                      })
                      .catch(console.error);
                  }}
                >
                  {t("imgClearHistory")}
                </button>
              </SetRow>
              <SetRow label={t("musClearHistory")} hint={t("musClearHistoryHint")}>
                <button
                  type="button"
                  className="data-btn danger"
                  onClick={async () => {
                    if (
                      !(await confirm({
                        message: t("musClearHistoryConfirm"),
                        title: t("musClearHistory"),
                        confirmLabel: t("musClearHistory"),
                        danger: true,
                      }))
                    ) {
                      return;
                    }
                    musicHistoryClear(true)
                      .then(() => {
                        onMusicHistoryCleared?.();
                        refreshStats();
                      })
                      .catch(console.error);
                  }}
                >
                  {t("musClearHistory")}
                </button>
              </SetRow>
              <SetRow label={t("clearKb")} hint={t("clearKbHint")}>
                <button
                  type="button"
                  className="data-btn danger"
                  onClick={async () => {
                    if (
                      !(await confirm({
                        message: t("clearKbConfirm"),
                        title: t("clearKb"),
                        confirmLabel: t("clearKb"),
                        danger: true,
                      }))
                    ) {
                      return;
                    }
                    ragClearAll().then(refreshStats).catch(console.error);
                  }}
                >
                  {t("clearKb")}
                </button>
              </SetRow>
            </>
          )}

          {cat === "runtimes" && <RuntimesPane />}

          {cat === "about" && (
            <div className="about-card">
              <img className="about-logo" src={logoUrl} alt="Chaty" draggable={false} />
              <div className="about-name">Chaty</div>
              <div className="about-version">v{__APP_VERSION__}</div>
              <div className="about-tagline">{t("aboutTagline")}</div>
              <div className="about-actions">
                <button
                  type="button"
                  className="data-btn"
                  disabled={checking}
                  onClick={() => {
                    setChecking(true);
                    setUpd(null);
                    checkUpdate()
                      .then(setUpd)
                      .catch(() => setUpd({ available: false, current: __APP_VERSION__, latest: __APP_VERSION__ }))
                      .finally(() => setChecking(false));
                  }}
                >
                  {checking ? "…" : t("aboutCheckUpdate")}
                </button>
                {upd?.available && upd.url && (
                  <button
                    type="button"
                    className="data-btn accent"
                    disabled={updating}
                    onClick={() => void startUpdateDownload(upd.url!)}
                  >
                    {updating
                      ? updProgress
                        ? t("updateDownloadingAt", { x: updateProgressText(updProgress) })
                        : t("updateDownloading")
                      : t("aboutUpdateNow")}
                  </button>
                )}
              </div>
              {upd && (
                <div className="about-status">
                  {upd.available
                    ? `${t(upd.rebuilt ? "aboutNewBuild" : "aboutNewVersion")}: v${upd.latest}`
                    : t("aboutUpToDate")}
                </div>
              )}
              {updating && updProgress?.total ? (
                <div className="about-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100}
                  aria-valuenow={Math.floor((updProgress.downloaded / updProgress.total) * 100)}>
                  <div style={{ width: `${Math.min(100, (updProgress.downloaded / updProgress.total) * 100)}%` }} />
                </div>
              ) : null}
              {updError && <div className="about-status about-error">{updError}</div>}
              <div className="about-links">
                <button type="button" onClick={() => void openExternal("https://chaty.ca").catch(console.error)}>
                  chaty.ca
                </button>
                <span aria-hidden="true">·</span>
                <button type="button" onClick={() => void openExternal("https://github.com/Fangyuan025/Chaty").catch(console.error)}>
                  GitHub
                </button>
              </div>
            </div>
          )}
          </div>
        </div>
      </div>
    </div>
    </>,
    document.body,
  );
}
