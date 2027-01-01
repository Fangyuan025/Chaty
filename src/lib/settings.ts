/** What Settings stores, and what it starts from. */

import { IMAGE_SETTINGS_DEFAULTS, type ImageSettings } from "./imageGen";
import { MUSIC_SETTINGS_DEFAULTS, type MusicSettings } from "./musicGen";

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
  codeTheme: "chaty" | "github-dark" | "atom-one-dark" | "monokai" | "nord";
  /** Chat: collapse long code blocks to a header, focus-follow while streaming. */
  chatCollapseCode: boolean;
  /** Canvas iterations: search/replace patches (fast, needs verbatim SEARCH
   *  echoes) or full-document rewrite (the system diffs the stream live —
   *  the reliable choice for smaller models). */
  canvasEditMode: "patch" | "rewrite";
  /** The canvas says what it means to change, and waits for a yes. */
  canvasPlanFirst: boolean;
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
  codeTheme: "chaty",
  chatCollapseCode: true,
  canvasEditMode: "patch",
  canvasPlanFirst: true,
  uiScale: 1,
  sendKey: "enter",
  reduceMotion: false,
  answerSize: "md",
  autoTitle: true,
  autoLoadLast: true,
  notifyDone: true,
  hfEndpoint: "https://huggingface.co",
};

/** Parse the stop-sequence textarea into a clean array for the backend. */
export function parseStops(raw: string): string[] {
  return raw
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}
