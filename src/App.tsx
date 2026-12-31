import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, useLayoutEffect } from "react";
import { imeEnter } from "./lib/ime";
import { failedOnPictures, withoutGonePictures } from "./lib/gonePictures";
import { applyCodeTheme } from "./lib/codeTheme";
import { platform } from "@tauri-apps/plugin-os";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { attachmentName, pastedFile } from "./lib/paste";
import { docPart, docRoom, docTokens, fitDoc, fitPages, fitText, keepDoc, keptDoc, linksIn } from "./lib/attachedDoc";
import { liveRate } from "./lib/liveRate";
import { useMedia } from "./lib/useMedia";
import { escTaken, keepComposer, noteTyping, toComposer, useEsc } from "./lib/focus";
import { ConvOutline, type OutlineItem } from "./components/ConvOutline";
import { SUGGEST_KIND_KEY, drawSuggestions } from "./lib/suggestions";
import { focusBoxText, useGlide } from "./lib/composerBox";
import VersionNav from "./components/VersionNav";
import { CAT_LABEL_KEY, searchSettings, settingsCatGroups } from "./lib/settingsIndex";
import { parseBranches, serializeBranches, setAside, switchVersion, versionAt, type Branches } from "./lib/branches";
import { getCurrent as getDeepLinks, onOpenUrl } from "@tauri-apps/plugin-deep-link";
import { AssistantMessage } from "./components/AssistantMessage";
import { ContextRing } from "./components/ContextRing";
import { Exit } from "./components/Exit";
import { prefersStill, shrinking } from "./lib/smoothHeight";
import { BeforeCommit, Hold, movedByCommit, watchScrollInput } from "./lib/followEnd";
import { maybeAutorun } from "./lib/debugProbe";
import { RECENCY_LABEL, recencyGroups } from "./lib/recency";

import { ContextMenu } from "./components/ContextMenu";
import { EditBox } from "./components/EditBox";
import { FindBar } from "./components/FindBar";
import { ShortcutsSheet } from "./components/ShortcutsSheet";
import { ImagePreview } from "./components/ImagePreview";
import { keepInWindow } from "./lib/keepInWindow";
import { ImageThumb } from "./components/ImageThumb";
import { ModelPicks } from "./components/ModelPicks";
import { ThinkPicker } from "./components/ThinkPicker";
import { firstRecentModels, modelsToBeginWith, noteModelUsed, recentModels } from "./lib/recentModels";
import { UserCopy, UserText } from "./components/UserText";
import { withErrorNote } from "./lib/reasoning";
import { localSave } from "./lib/localSave";
import { DownloadModal } from "./components/DownloadModal";
import { IconSendUp } from "./components/icons";
import { HardwarePanel } from "./components/HardwarePanel";
import { LiveMode } from "./components/LiveMode";
import { ModelInfoPanel } from "./components/ModelInfoPanel";
import { WindowControls } from "./components/WindowControls";
import { useI18n, type Lang, type TKey, detectLang, agentLang } from "./lib/i18n";
import { chatyFacts, chatyPrompt, earlierModels, warmChatyFacts } from "./lib/chatyPrompt";
import { startUpdateDownload, useUpdateDownload } from "./lib/updateDownload";
import { listen } from "@tauri-apps/api/event";
import { clampRung } from "./lib/effort";
import { watchContentHeight } from "./lib/autoGrow";
/** Ceiling for the chat composer, matching `.input-row textarea` max-height. */
const COMPOSER_MAX_H = 200;
/** Browser noise that is not a fault and must not bury the log: a
 *  ResizeObserver whose callback resizes something (every auto-growing box
 *  does) makes WebKit raise this, and it arrived hundreds of times a session. */
const BENIGN_ERROR = /ResizeObserver loop (completed with undelivered notifications|limit exceeded)/i;
import {
  decodeAudio,
  encodeAudio,
  playAudio,
  SpeechQueue,
  startRecording,
  type Recorder,
} from "./lib/audio";
import { SettingsPanel, type CatId } from "./components/SettingsPanel";
import { defaultSettings, parseStops, type GenSettings } from "./lib/settings";
import { followSharedSettings } from "./lib/shareSettings";
import { SetupModal } from "./components/SetupModal";
import { KnowledgePanel } from "./components/KnowledgePanel";
import { CommandPalette, type Command } from "./components/CommandPalette";
import { Icon } from "./components/Icon";
import { SelectBar, SelectToggle, selectClick, useMultiSelect } from "./components/MultiSelect";
import { keepRows } from "./lib/keepRows";
import { ConvRow, useLive, type RowActions } from "./components/SideRow";
import { isVoiceDownloadCancelled } from "./lib/voiceError";
import { CanvasPage, type CanvasVersion } from "./components/CanvasPage";
import { fixInstruction } from "./lib/canvasSource";
import { CanvasOpenContext, CodeCollapseContext } from "./components/Markdown";
import { useConfirm } from "./components/ConfirmModal";
import { PodcastPanel } from "./components/PodcastPanel";
import { ResearchPage } from "./components/ResearchPage";
import { CodeMode, type CodeActions, type CodeActivity } from "./components/CodeMode";
import { BusyNote } from "./components/BusyNote";
import { dlOverall, onDownloadDone, useDownloads } from "./lib/downloads";
import { ImageStudio } from "./components/ImageStudio";
import { ImageSidebar } from "./components/ImageSidebar";
import { ImageComponentsModal } from "./components/ImageComponentsModal";
import { useImageStudio } from "./lib/useImageStudio";
import { loadOptions as imageLoadOptions } from "./lib/imageGen";
import { MusicStudio } from "./components/MusicStudio";
import { MusicSidebar } from "./components/MusicSidebar";
import { MusicComponentsModal } from "./components/MusicComponentsModal";
import { useMusicStudio } from "./lib/useMusicStudio";
import { musicLoadOptions } from "./lib/musicGen";
import { answerOnly, cleanTitle, cutSentences, forSpeech, lastTextBlock, stripThink, titleRequest } from "./lib/voiceText";
import { notePreview } from "./lib/notifyText";
// The reasoning/answer split the agent loop uses. Its stripThink leaves source
// markers alone, which matters here: the content has to rejoin with the
// reasoning into exactly what the model generated, or the prefix breaks.
import { thinkPart as turnReasoning, stripThink as turnAnswer } from "./lib/agentLoop";
import {
  agentSetShell,
  cancelGeneration,
  skipThinking,
  attachGeneration,
  checkUpdate,
  deleteConversation,
  fetchPageEx,
  generate,
  getMessages,
  sessionStatsGet,
  sessionStatsSet,
  getModel,
  imageModelProbe,
  musicModelProbe,
  listConversations,
  isCutShort,
  listModels,
  keptCaches,
  codeSessionInViewNow,
  loadModel,
  logAppError,
  ejectModel,
  cancelModelLoad,
  LOAD_CANCELLED,
  deleteModelFile,
  openExternal,
  setUiZoom,
  browserSetHeadless,
  openModelsDir,
  setHfEndpoint,
  openDataDir,
  ragSearch,
  ragStatus,
  pickAttachmentFile,
  pickModelFolder,
  readAttachment,
  browserRenderHtml,

  isVisionImagePath,
  renameConversation,
  setConversationPinned,
  replaceMessages,
  conversationBranchesGet,
  conversationBranchesSet,
  conversationDocGet,
  conversationDocSet,
  windowReady,
  notifyDone,
  type NotifyTarget,
  updateProgressText,
  searchConversations,
  exportTextFile,
  exportHtmlFile,
  exportPdfFile,
  openHtmlReport,
  canvasSessionSave,
  canvasSessionLoad,
  saveConversation,
  messageModelContentSet,
  saveMessage,
  setTrayLanguage,
  synthesize,
  cancelVoiceDownload,
  hasHan,
  transcribe,
  setVoiceDownloadListener,
  type VoiceDownload,
  webResearch,
  type Attachment,
  type ChatMessage,
  type Conversation,
  type GenStats,
  type LoadProgress,
  type ModelEntry,
  type ModelInfo,
  type Role,
  type SearchResult,
  type StreamEvent,
  type UpdateInfo,
  primeOpening,
  utf8Length,
} from "./lib/ipc";
import { turnMessage } from "./lib/turnPrompt";
import "./App.css";
import {
  type Compacted,
  calibrate,
  contextLimit,
  fitTranscript,
  historyPrint,
  messageTokens,
  rawMessageTokens,
  resetCalibration,
  standingTail,
} from "./lib/ctxBudget";
import { webSourceBudget, webSources } from "./lib/webSources";
import { convTitle, fmtGbFromMb } from "./lib/fmt";
import { JumpBottom } from "./components/JumpBottom";
import { Sources } from "./components/Sources";

interface UiMessage extends ChatMessage {
  id: string;
  sources?: SearchResult[];
  /** The model that wrote a reply — shown under it. */
  model?: string;
  /** What the model was given for this user turn — today's date and the
   *  search results before the question. Kept, with the message on disk too,
   *  so every later prompt repeats the turn exactly as the cache holds it —
   *  after the conversation is opened again as well. */
  modelContent?: string;
  /** A reply stopped before its first word. On screen only: it is not saved. */
  stoppedEmpty?: boolean;
}

// Host OS, resolved once at startup. Drives native window chrome on macOS
// (traffic lights instead of our custom min/max/close buttons).
const OS_PLATFORM = (() => {
  try {
    return platform();
  } catch {
    return "windows";
  }
})();
const IS_MACOS = OS_PLATFORM === "macos";
/** How the shortcut modifier is written: "⌘N" on macOS, "Ctrl+N" elsewhere. */
const MOD = IS_MACOS ? "⌘" : "Ctrl+";
/** The KaTeX the exported page's formulas are styled by (its fonts with it). */
const KATEX_VERSION = "0.19.0";
/** Whatever lies over the app and has its own Esc: a dialog, a panel, a menu. */
const OVERLAYS =
  ".preview-overlay, .popover-backdrop, .settings-overlay, .confirm-overlay, .cmdk-overlay, .dl-backdrop, .live-overlay, [role=dialog]";

const uid = () => Math.random().toString(36).slice(2);

/** A model's name from its path: the file without .gguf, or the folder an
 *  MLX model is. */
function modelNameOf(path: string): string {
  const base = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? path;
  return base.replace(/\.gguf$/i, "");
}
const SETTINGS_KEY = "chaty.settings";
/** Set once a stored dark theme has been moved to the system's (index.html
 *  reads it too, to paint the right colour before the app has loaded). */
const THEME_FOLLOWS_SYSTEM_KEY = "chaty.themeFollowsSystem";
/** Set once a stored GitHub code theme has been moved to Chaty's own. */
const CODE_THEME_OWN_KEY = "chaty.codeThemeOwn";
/** A stable "nothing picked by hand" for an image model's companions. */
const NO_OVERRIDES: Record<string, string> = {};
const NO_BRANCHES: Branches = {};
/** A message's first line with words in it, for the outline: read up to it,
 *  not the whole message — a pasted file is long, and this is drawn with
 *  every token of a reply. */
function firstLine(text: string): string {
  let from = 0;
  while (from < text.length) {
    const nl = text.indexOf("\n", from);
    const end = nl < 0 ? text.length : nl;
    // A line of a minified paste can be a megabyte: its start is enough.
    const line = text.slice(from, Math.min(end, from + 400));
    if (line.trim()) return line.trim().replace(/\s+/g, " ").slice(0, 160);
    if (nl < 0) break;
    from = nl + 1;
  }
  return "";
}
/** How far below the transcript's top edge a message jumped to lands: where
 *  the first one sits, clear of the title bar the transcript runs under. */
const JUMP_MARGIN = 64;

type ModelKind = "chat" | "image" | "music";
/** The model menu's sections, in the order they are listed. */
const MM_KINDS: ModelKind[] = ["chat", "image", "music"];
const MM_GROUP_KEY: Record<ModelKind, TKey> = { chat: "mmGroupChat", image: "mmGroupImage", music: "mmGroupMusic" };
/** The settings a model is loaded with, as one comparable string. */
function loadSig(s: GenSettings, imagePath: string): string {
  return JSON.stringify([s.gpuLayers, s.contextLength || 0, s.speculative, imageLoadOptions(s, imagePath), musicLoadOptions(s)]);
}
const LAST_MODEL_KEY = "chaty.lastModel";
/** Boot auto-load must run once per page load, not once per (Strict)mount. */
let bootLoadStarted = false;
const SIDEBAR_DEFAULT = 248;
/** The narrowest the panel beside the sidebar gets before the sidebar yields. */
const MAIN_MIN = 480;
const SIDEBAR_MIN = 200;
const SIDEBAR_MAX = 440;

/** Parse `chaty://open_from_hf?model=<repo>&file=<file>` from a deep link. */
function parseHfDeepLink(raw: string): { repo: string; file?: string } | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "chaty:") return null;
    const repo = u.searchParams.get("model");
    if (!repo) return null;
    return { repo, file: u.searchParams.get("file") || undefined };
  } catch {
    return null;
  }
}

/** Clean a model-generated search query (strip reasoning/quotes, keep it short). */
function cleanQuery(raw: string): string {
  const t = answerOnly(lastTextBlock(raw));
  const firstLine = t.split("\n").map((s) => s.trim()).find(Boolean) ?? "";
  return firstLine.replace(/^["'「『《]+|["'」』》]+$/g, "").trim().slice(0, 80);
}

/** Thrown by a search step when the stop button is pressed mid-search. */
const SEARCH_STOPPED = Symbol("search stopped");
/** How much of a message a side generation (title, search-query rewrite)
 *  reads: enough to name the topic, and within the small context those
 *  generations run in — a pasted document no longer fails its title. */
const SIDE_INPUT_CHARS = 1200;


/** System prompt for `/webdesign` mode — pushes the model to produce a single,
 *  polished, self-contained HTML UI (pairs with the in-app HTML preview). */
const WEBDESIGN_PROMPT = `You are an elite front-end designer and developer. The user will describe a UI or web page; you deliver ONE complete, self-contained HTML file that renders it beautifully.

Hard requirements:
- Output ONLY a single \`\`\`html code block containing a full document (<!doctype html> … </html>), with ALL CSS in a <style> tag and ALL JavaScript in a <script> tag. No external files and no build step (a Google Fonts <link> is allowed). It must run as-is when saved as one .html file.
- No placeholders, no "TODO", no lorem ipsum — write real, specific, relevant content and copy.

Design bar (make it look like a senior product designer built it, not a template):
- Clear visual hierarchy, generous whitespace, a deliberate type scale, and a cohesive, restrained color palette. Avoid the generic purple-gradient "AI" look.
- Polished details: consistent spacing, tasteful rounded corners, subtle shadows or hairline borders, and hover/focus states with smooth transitions.
- Responsive (mobile-first) and accessible: semantic HTML, labels, strong contrast, keyboard-focusable controls.
- Use a tasteful Google Font or clean system fonts, and inline SVG for icons.

Put at most one short sentence before the code block; let the design speak for itself.`;

function greetingKey(): TKey {
  const h = new Date().getHours();
  if (h < 6) return "greetNight";
  if (h < 12) return "greetMorning";
  if (h < 14) return "greetNoon";
  if (h < 18) return "greetAfternoon";
  return "greetEvening";
}

function formatDate(lang: Lang): string {
  return new Date().toLocaleDateString(lang === "zh" ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "long",
  });
}


function loadSettings(): GenSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const stored = JSON.parse(raw);
      // Migration: 32 was the old codeMaxSteps default. A stored 32 almost
      // certainly means "never touched" (deliberate-32 is indistinguishable,
      // and the new default exists because 32 starved app-scale deliveries),
      // so drop it and let the new default through.
      if (stored.codeMaxSteps === 32) delete stored.codeMaxSteps;
      // The theme used to start dark whatever the system was, and a stored
      // "dark" is that default far more often than a choice: once, it follows
      // the system instead. Dark stays one click away in Settings.
      if (!localStorage.getItem(THEME_FOLLOWS_SYSTEM_KEY)) {
        if (stored.theme === "dark") stored.theme = "system";
        localStorage.setItem(THEME_FOLLOWS_SYSTEM_KEY, "1");
      }
      // Likewise GitHub's code colours, the default until Chaty had its own.
      if (!localStorage.getItem(CODE_THEME_OWN_KEY)) {
        if (stored.codeTheme === "github-dark") stored.codeTheme = "chaty";
        localStorage.setItem(CODE_THEME_OWN_KEY, "1");
      }
      // "Auto-approve file edits" became the permission mode each Code
      // session keeps for itself (under its input), so it is no setting.
      delete stored.codeAutoApproveEdits;
      delete stored.codePermMode;
      const merged = { ...defaultSettings, ...stored };
      // Chinese speech is on by default in the Chinese interface — but as a
      // stored setting, not a forced one, so it can be turned back off.
      // Seeded only when nothing was stored — re-deriving it on every load
      // would turn the switch back on behind anyone who turned it off.
      if (stored.chineseVoice === undefined) merged.chineseVoice = detectLang() === "zh";
      return merged;
    }
  } catch {
    /* ignore */
  }
  return { ...defaultSettings, chineseVoice: detectLang() === "zh" };
}

/** Skip on a reply's thought (one handler for every bubble, so the memoised
 *  message is not redrawn for it). A reply that ended meanwhile has nothing
 *  to skip, and nothing to say about it. */
const skipThought = () => void skipThinking().catch(() => {});

export default function App() {
  const { t, lang } = useI18n();
  const confirm = useConfirm();
  const [model, setModel] = useState<ModelInfo | null>(null);
  const [availableModels, setAvailableModels] = useState<ModelEntry[]>([]);
  /** The start is over: which models there are is known, and whether the last
   *  one is up. Until then an empty page offers neither to pick one nor to set
   *  one up, which would only flash by. */
  const [modelsListed, setModelsListed] = useState(false);
  const [showModelMenu, setShowModelMenu] = useState(false);
  /** Models that still hold the cache of the conversation in view, and when
   *  it was last used there (see `refreshModels`). */
  const [keptHere, setKeptHere] = useState<Map<string, number>>(() => new Map());
  const [showKeys, setShowKeys] = useState(false);
  /** Typed into the model menu to find a model among many. */
  const [modelFilter, setModelFilter] = useState("");
  // The menu's models as listed: those the filter keeps, by kind.
  /** The chat models that are all there. */
  const chatModels = useMemo(() => availableModels.filter((m) => (m.kind ?? "chat") === "chat" && !isCutShort(m)), [availableModels]);
  /** The models loaded last, newest first. */
  const [usedModels, setUsedModels] = useState(recentModels);
  useEffect(() => {
    if (model?.path) setUsedModels(noteModelUsed(model.path));
  }, [model?.path]);
  /** The few offered on the empty page when no model is up. */
  const begin = useMemo(() => modelsToBeginWith(chatModels, usedModels), [chatModels, usedModels]);
  const menuGroups = useMemo(() => {
    const f = modelFilter.trim().toLowerCase();
    const kept = availableModels.filter((m) => !f || m.name.toLowerCase().includes(f) || (m.family ?? "").toLowerCase().includes(f));
    return MM_KINDS.map((k) => [k, kept.filter((m) => (m.kind ?? "chat") === k)] as const).filter(([, l]) => l.length > 0);
  }, [availableModels, modelFilter]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  /** The list as last rendered, for a reply's end, which outlives renders. */
  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;
  const [conversationId, setConversationId] = useState<string | null>(null);
  /** The conversation on screen, for a reply's callbacks that outlive a render. */
  const shownConvRef = useRef<string | null>(null);
  shownConvRef.current = conversationId;
  /** The chat turn being written, wherever you are reading: another
   *  conversation can be opened meanwhile, as another Code session can while
   *  a turn runs, and nothing sent until it is done. The ref holds what the
   *  bubble needs to be put back on coming back to it mid-reply; the state is
   *  for the row, the note over other boxes, and the stop button's place. */
  const [chatRun, setChatRun] = useState<{ convId: string; asstId: string } | null>(null);
  const chatRunRef = useRef<{
    convId: string;
    asstId: string;
    acc: { text: string };
    sources: SearchResult[];
    model?: string;
  } | null>(null);
  /** Conversations deleted while their reply was still being written: what
   *  is left of it is not saved into them. */
  const goneConvs = useRef(new Set<string>());
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [input, setInput] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Where Code stands: the session a turn runs in holds the engine until it
   *  ends — chat waits, and the model stays as it is. */
  const [codeAct, setCodeAct] = useState<CodeActivity>({ run: null, mark: null });
  const codeRunRef = useRef<CodeActivity["run"]>(null);
  codeRunRef.current = codeAct.run;
  const [streamingId, setStreamingId] = useState<string | null>(null);
  /** The last reply's numbers, and the context window it was counted
   *  against: the ring is that reply's, and stays as it was through a model or
   *  context-size change until the next reply counts again. `restored` when
   *  they came back with the conversation (a switch, a restart) rather than
   *  from a reply just written: then only the ring is shown — its speed and
   *  why it stopped are that moment's, gone once the conversation is left. */
  const [stats, setStats] = useState<(GenStats & { nCtx?: number; restored?: boolean }) | null>(null);
  /** The reply being written, counted as it comes: its tokens so far and its
   *  rate — shown in place of the last reply's, as Code mode's run bar does,
   *  while the ring stays on the last reply's count until this one is done. */
  const [liveStats, setLiveStats] = useState<{ tokens: number; tps: number } | null>(null);
  const [loadingModel, setLoadingModel] = useState(false);
  /** Models are offered on the empty page: none is up, or coming, and the app
   *  is not still starting. */
  const offering = !model && !loadingModel && modelsListed;
  // Those that are there now: one can have been deleted, or the disk it is on
  // taken out, since they were listed — while Chaty was in the background,
  // most of all.
  useEffect(() => {
    if (!offering) return;
    const look = () => void listModels().then(setAvailableModels).catch(console.error);
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [offering]);
  /** The engine is at work — a reply, a Code turn, a load: the model stays as it is. */
  const engineBusy = busy || loadingModel || !!codeAct.run;
  /** What waits on the Code turn says, wherever it waits. */
  const codeHeldText = codeAct.run
    ? t(codeAct.run.waiting ? "busyCodeWaiting" : "busyCode", { title: codeAct.run.title || t("cmUntitled") })
    : "";
  /** A run of Deep Research or a podcast holds the engine as a reply does
   *  (`busy`), but it is the panel's own: it holds the other panels, not
   *  itself. */
  const [panelRun, setPanelRun] = useState(false);
  const panelRunRef = useRef(false);
  // Only the panel's own lock is the panel's to lift. Opening one says "not
  // running" as it mounts, and that used to clear `busy` outright: a reply
  // being written went on with everything unlocked — the model menu,
  // Settings' reload, the panels — once Deep Research had been opened.
  const lockForPanel = useCallback((on: boolean) => {
    if (on === panelRunRef.current) return;
    panelRunRef.current = on;
    setPanelRun(on);
    setBusy(on);
  }, []);
  /** What a panel that uses the model says while the engine is at work
   *  elsewhere — a Code turn, a chat reply, a load — where nothing is sent
   *  but something is used. */
  const codeHeldPanel = codeAct.run
    ? t(codeAct.run.waiting ? "busyCodeWaitingUse" : "busyCodeUse", { title: codeAct.run.title || t("cmUntitled") })
    : loadingModel
      ? t("busyLoadUse")
      : busy && !panelRun
        ? t("busyChatUse")
        : null;
  /** Live voice takes the engine for as long as it is open: it starts only
   *  with the engine free, and says why not. */
  const liveHeld = codeHeldPanel ?? (busy ? t("busyChatUse") : null);
  /** The conversation a reply (or a canvas page) is being written for — its
   *  row in the sidebar says so as a Code session's does. */
  const chatGen = chatRun?.convId ?? (busy && !panelRun ? conversationId : null);
  /** You are reading the conversation the reply is being written for (or
   *  none is). */
  const chatHere = !chatRun || chatRun.convId === conversationId;
  /** What is being loaded, reloaded or unloaded — named on the model chip
   *  while it happens. It used to show the old model's name all through a
   *  switch, then the new one in a frame. */
  const [loadTarget, setLoadTarget] = useState<{ name: string; kind: "load" | "reload" | "eject" } | null>(null);
  useEffect(() => {
    if (!loadingModel) setLoadTarget(null);
  }, [loadingModel]);
  // The computer Chaty's prompt names, asked before the first message.
  useEffect(() => warmChatyFacts(), []);
  // Downloads are the app's (lib/downloads.ts): one that finishes with the
  // store closed puts its model in the menu, and says so.
  const downloads = useDownloads();
  const dlFrac = dlOverall(downloads);
  const onDlDoneRef = useRef<(name: string) => void>(() => {});
  useEffect(() => onDownloadDone((task) => onDlDoneRef.current(task.name)), []);
  // Drawn: the window opens on it, not on an empty page.
  useEffect(() => void windowReady().catch(() => {}), []);
  /** The model chip: what it says while a model loads, and a key for what
   *  it shows, so a change of it comes in (and its width goes to the new
   *  one) rather than snapping. */
  const chipRef = useRef<HTMLButtonElement>(null);
  const chipW = useRef(0);
  const [loadProgress, setLoadProgress] = useState<LoadProgress | null>(null);
  const chipLoadingLabel = (() => {
    // Switching, the old model goes first: named as it goes.
    if (loadProgress?.phase === "eject" && model && loadTarget?.kind !== "eject")
      return t("ejectingNamed", { name: model.name.replace(/\.gguf$/i, "") });
    if (!loadTarget) return t("loadingModel");
    const name = loadTarget.name.replace(/\.gguf$/i, "");
    if (loadProgress?.phase === "rewrite") return t("rewritingNamed", { name });
    return t(loadTarget.kind === "eject" ? "ejectingNamed" : loadTarget.kind === "reload" ? "reloadingNamed" : "loadingNamed", { name });
  })();
  const chipKey = loadingModel
    ? `load:${loadTarget?.kind ?? ""}:${loadTarget?.name ?? ""}:${loadProgress?.phase === "eject" || loadProgress?.phase === "rewrite" ? loadProgress.phase : ""}`
    : model
      ? `model:${model.path}`
      : "none";
  // The chip's width as it last settled, kept as it changes.
  useEffect(() => {
    const el = chipRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => {
      if (!el.style.width) chipW.current = e.borderBoxSize?.[0]?.inlineSize ?? el.getBoundingClientRect().width;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // A new state: from the width it had to the one it takes.
  useLayoutEffect(() => {
    const el = chipRef.current;
    const from = chipW.current;
    if (!el || !from || prefersStill()) return;
    const to = el.getBoundingClientRect().width;
    if (Math.abs(to - from) < 2) return;
    el.style.transition = "none";
    el.style.width = `${from}px`;
    void el.offsetWidth;
    el.style.transition = "width 0.34s cubic-bezier(0.22, 0.8, 0.24, 1)";
    el.style.width = `${to}px`;
    const timer = setTimeout(() => {
      el.style.width = "";
      el.style.transition = "";
      chipW.current = el.getBoundingClientRect().width;
    }, 380);
    return () => {
      clearTimeout(timer);
      // Cut short by the next change: go on from where it had got to. (Read
      // only then — by now the chip already holds the next state, and its
      // own width would be the one to go to, not the one to go from.)
      if (el.style.width) chipW.current = el.getBoundingClientRect().width;
      el.style.width = "";
      el.style.transition = "";
    };
  }, [chipKey]);
  // Weight ticks come from a poller thread and can race the final "ready" —
  // drop anything that would move the bar backwards or resurrect it.
  const onLoadProgress = useCallback((p: LoadProgress) => {
    setLoadProgress((prev) => {
      if (prev && p.phase === "weights") {
        if (prev.phase === "ready") return prev;
        if (prev.phase === "weights" && p.frac <= prev.frac) return prev;
      }
      return p;
    });
  }, []);
  const [settings, setSettings] = useState<GenSettings>(loadSettings);
  /** For callbacks that outlive a render (a finished stream, a studio job). */
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // Settings → Sampling governs Code mode too — everything but temperature,
  // which Code keeps as its own (Settings → Code). The stop sequences end a
  // step where they end a reply, alongside the call closers.
  const codeSampling = useMemo(
    () => ({
      topP: settings.topP,
      topK: settings.topK,
      minP: settings.minP,
      repeatPenalty: settings.repeatPenalty,
      stop: parseStops(settings.stop),
    }),
    [settings.topP, settings.topK, settings.minP, settings.repeatPenalty, settings.stop],
  );
  // An image model turns the whole app into the image studio: its own
  // canvas, history and settings, and none of the chat-only tools. A music
  // model does the same with the music studio.
  const imageMode = model?.kind === "image";
  const musicMode = model?.kind === "music";
  /** One of the studios is the app: chat and Code need a language model. */
  const studioMode = imageMode || musicMode;
  /** The music-model parts dialog: for which model, and whether to load it
   *  once nothing is missing. */
  const [musicCompFor, setMusicCompFor] = useState<{ path: string; loadAfter: boolean } | null>(null);
  /** The companion-files dialog: for which model, and whether to load it
   *  once nothing is missing. */
  const [compFor, setCompFor] = useState<{ path: string; loadAfter: boolean } | null>(null);
  /** Open Settings on one of the image categories. */
  const [settingsFocus, setSettingsFocus] = useState<CatId | null>(null);
  /** A row of it to show, as ⌘K found it. */
  const [settingsRow, setSettingsRow] = useState<string | null>(null);
  /** Where a dropped file goes in the studio (a reference picture). */
  const imageDropRef = useRef<((path: string) => void) | null>(null);
  /** The knowledge base's, while its panel is open: files dropped on the
   *  window go into it. */
  const kbDropRef = useRef<((paths: string[]) => void) | null>(null);
  const studio = useImageStudio({
    active: imageMode,
    onBusy: setBusy,
    notify: (kind, text) => showNotice(kind, text),
    stoppedText: t("imgStopped"),
    autoChain: !!model?.image?.edits && settings.imgAutoChain,
    onFinished: (f) =>
      tellDone({ kind: "image", id: f.sessionId ?? "" }, f.error ? t("notifyStudioFailed") : t("notifyImageDone"), f.error ?? f.prompt),
  });
  const music = useMusicStudio({
    active: musicMode,
    onBusy: setBusy,
    notify: (kind, text) => showNotice(kind, text),
    stoppedText: t("musStopped"),
    onFinished: (f) =>
      tellDone({ kind: "music", id: f.sessionId ?? "" }, f.error ? t("notifyStudioFailed") : t("notifyMusicDone"), f.error ?? f.prompt),
  });
  useEffect(() => {
    imageDropRef.current = imageMode
      ? (path: string) => {
          if (/\.(png|jpe?g|webp|bmp)$/i.test(path)) studio.setReference({ path });
          else showNotice("warn", t("imgDropNotImage"));
        }
      : musicMode
        ? (path: string) => {
            // A score (ABC) to follow, for the family that plans from one.
            if (/\.abc$/i.test(path) && model?.music?.spec.planning) music.patchDraft({ scorePath: path });
            else showNotice("warn", t("musDropNotScore"));
          }
        : null;
  });

  // Uncaught front-end errors land in the user-attachable error log
  // (Settings → 打开错误日志) so issue reports can carry real evidence.
  useEffect(() => {
    const onErr = (e: ErrorEvent) => {
      // Not an error: WebKit raises this when a ResizeObserver callback
      // changes layout again, which every auto-growing box does on purpose.
      // Nothing is lost — the browser simply delivers the rest next frame —
      // and logging it buried the real entries under hundreds of copies.
      if (BENIGN_ERROR.test(e.message)) return;
      void logAppError("uncaught", `${e.message}\n${e.filename}:${e.lineno}:${e.colno}\n${(e.error as Error)?.stack ?? ""}`).catch(() => {});
    };
    const onRej = (e: PromiseRejectionEvent) =>
      void logAppError("unhandledrejection", String((e.reason as Error)?.stack ?? e.reason)).catch(() => {});
    window.addEventListener("error", onErr);
    window.addEventListener("unhandledrejection", onRej);
    return () => {
      window.removeEventListener("error", onErr);
      window.removeEventListener("unhandledrejection", onRej);
    };
  }, []);
  // A turn that was still generating when this page loaded.
  //
  // The webview can be replaced under a running turn — it happens, and the
  // page it takes with it holds the only copy of the answer. The app keeps
  // generating regardless, so a page that comes up asks whether there is a
  // turn in flight; if there is, it opens that conversation, shows everything
  // generated before it arrived, and receives the rest as it is produced.
  // Nothing to rejoin is the normal answer and costs one call.
  useEffect(() => {
    let live: { conversationId: string; messageId: string } | null = null;
    let acc = "";
    // The backend makes this page the listener before `attachGeneration`
    // resolves here, and reading the conversation back takes another moment:
    // events can arrive through both windows. Dropped, they cost the tail of
    // the reply, and a `done` among them left the page busy for good, waiting
    // on a turn that had already finished.
    const early = { tokens: "", end: null as StreamEvent | null, over: false };
    const render = () =>
      setMessages((cur) => cur.map((m) => (m.id === live!.messageId ? { ...m, content: acc } : m)));
    void attachGeneration((ev) => {
      if (!live) {
        if (ev.type === "token") early.tokens += ev.text;
        else if (ev.type === "done" || ev.type === "error") early.end = ev;
        return;
      }
      if (ev.type === "token") {
        acc += ev.text;
        render();
      } else if (ev.type === "done" || ev.type === "error") {
        if (ev.type === "error") acc = withErrorNote(acc, ev.message);
        else {
          // Its numbers, kept with the conversation like any other reply's —
          // with the window they were counted against, which this page (it
          // came up mid-reply) asks the engine for.
          const conv = live.conversationId;
          const numbers = ev.stats;
          void getModel()
            .catch(() => null)
            .then((m) => {
              const counted = { ...numbers, nCtx: m?.nCtx ?? undefined };
              if (shownConvRef.current === conv) setStats(counted);
              return sessionStatsSet("chat", conv, JSON.stringify(counted));
            })
            .catch(() => {});
        }
        early.over = true;
        render();
        setBusy(false);
        setStreamingId(null);
        void refreshConversations().catch(console.error);
      }
    })
      .then(async (turn) => {
        if (!turn) return;
        live = { conversationId: turn.conversationId, messageId: turn.messageId };
        // Tokens that came in before the snapshot are not in it — the sink
        // appends to its own copy and forwards onward, so they follow it.
        acc = turn.text + early.tokens;
        if (early.end) {
          if (early.end.type === "error") acc = withErrorNote(acc, early.end.message);
          early.over = true;
        }
        const stored = await getMessages(turn.conversationId).catch(() => []);
        const rows = stored.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          images: m.images,
          sources: m.sources?.length ? m.sources : undefined,
          model: m.model || undefined,
          modelContent: m.modelContent || undefined,
        }));
        // The reply is still being written: it is in the conversation as far
        // as it had come some seconds ago, or not yet at all.
        const there = rows.find((m) => m.id === turn.messageId);
        if (there) there.content = acc;
        else {
          rows.push({ id: turn.messageId, role: "assistant", content: acc, images: undefined, sources: undefined, model: undefined, modelContent: undefined });
        }
        const doc = await conversationDocGet(turn.conversationId).catch(() => "");
        if (doc) docKept.current.set(turn.conversationId, doc);
        setAttachment(keptDoc(doc));
        setMessages(rows);
        setConversationId(turn.conversationId);
        if (early.over) {
          // It ended while this page was still putting itself back together.
          setBusy(false);
          setStreamingId(null);
          void refreshConversations().catch(console.error);
        } else {
          setStreamingId(turn.messageId);
          setBusy(true);
        }
      })
      .catch(console.error);
  }, []);

  /** The composer follows its content: a one-row textarea would otherwise keep
   *  a single line's height and scroll whatever does not fit — which at a
   *  larger UI scale is the placeholder itself, wrapped, in a box too short
   *  for it. Re-measured on width changes too, not only on typing. */
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // The new conversation's four ideas: drawn again for each new one, and on
  // asking for others (lib/suggestions).
  const [ideas, setIdeas] = useState(() => drawSuggestions(4, Date.now()));
  const redrawIdeas = () => setIdeas((cur) => drawSuggestions(4, Date.now() ^ (Math.random() * 1e9), cur));
  const ideasFor = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = inputRef.current;
    const row = el?.parentElement;
    if (!el || !row) return;
    return watchContentHeight(el, row, COMPOSER_MAX_H);
  }, [input]);

  const [showSettings, setShowSettings] = useState(false);
  const [showCmdk, setShowCmdk] = useState(false);
  const [canvasVersions, setCanvasVersions] = useState<CanvasVersion[]>([]);
  const [canvasIndex, setCanvasIndex] = useState(0);
  // Canvas iterations survive closing: sessions are keyed by the reply's
  // ORIGINAL html block, so reopening the same reply resumes its versions
  // while a different reply starts fresh. In-memory, app-session scoped.
  const canvasSessions = useRef(new Map<string, { versions: CanvasVersion[]; index: number }>());
  /** What compaction already wrote for a conversation: the summary, how many
   *  leading messages it stands in for, and a fingerprint of those messages so
   *  editing one invalidates it. Kept because re-deriving the summary every
   *  turn rewrites the system message every turn, and a system message that
   *  changes moves every token after it — see composeContext. */
  const compacted = useRef(new Map<string, Compacted>());
  /** What the engine actually charged for each conversation's last prompt.
   *  The summary above lets the tail keep growing while it stands, and it
   *  decides that on an ESTIMATE of the tail's size — see composeContext. */
  const lastPromptTokens = useRef(new Map<string, number>());
  /** Conversations whose pictures the engine could not take — over the
   *  window, or a vision prefill that failed. Their earlier pictures stay out
   *  of the prompt from then on: sent again, they failed every turn after the
   *  first (issue #25). The picture sent with the current message still goes. */
  const pictureShed = useRef(new Set<string>());
  const [canvasKey, setCanvasKey] = useState("");
  const [canvasBusy, setCanvasBusy] = useState(false);
  /** The canvas's iterations wait on the same: a Code turn, a chat reply
   *  (not its own), a load. */
  const canvasHeld = codeAct.run
    ? codeHeldText
    : loadingModel
      ? t("busyLoad")
      : busy && !canvasBusy && !panelRun
        ? t("busyChat")
        : null;
  // Set by the canvas Stop button; the generation flow then discards the
  // partial output instead of reporting a "no HTML" error.
  const canvasCancelRef = useRef(false);
  // Chat history writes fail SILENTLY otherwise — the message sits in the UI,
  // the user closes the app, the transcript is gone (same invisible-loss
  // class the code-session audit already fixed). Log to the error log, and
  // tell the user once per conversation.
  const chatSaveFailWarnedRef = useRef(new Set<string>());
  const reportChatSaveFailure = (convId: string, e: unknown) => {
    console.error("chat save FAILED", convId, e);
    void logAppError("chat-save-failed", `conversation ${convId}\n${String((e as Error)?.stack ?? e)}`).catch(() => {});
    if (!chatSaveFailWarnedRef.current.has(convId)) {
      chatSaveFailWarnedRef.current.add(convId);
      // In the window's language, as every error is (it was both at once).
      void confirm({ message: t("chatSaveFailed"), confirmLabel: t("confirm"), hideCancel: true });
    }
  };
  const [canvasStream, setCanvasStream] = useState<string | null>(null);
  const canvasStreamRef = useRef<{ acc: string; timer: number | null }>({ acc: "", timer: null });
  const [showHardware, setShowHardware] = useState(false);
  const [showModelInfo, setShowModelInfo] = useState(false);
  const [showExport, setShowExport] = useState(false);
  /** Code mode's export of the session it shows (a JSONL trace), while it
   *  shows one with turns. */
  const [codeExport, setCodeExport] = useState<(() => Promise<boolean>) | null>(null);
  const onCodeExportable = useCallback((fn: (() => Promise<boolean>) | null) => setCodeExport(() => fn), []);
  const codeActions = useRef<CodeActions | null>(null);
  const [showDownload, setShowDownload] = useState(false);
  onDlDoneRef.current = (name) => {
    void refreshModels();
    if (!showDownload && !showSetup) showNotice("info", t("dlDoneNotice", { name }));
    tellDone({ kind: "store", id: "" }, t("notifyDlDone"), name);
  };
  const [deepLink, setDeepLink] = useState<{ repo: string; file?: string } | null>(null);

  // Preview-only deep entry for the screenshot pipeline: ?open=store opens
  // the model store, &repo=Owner/Name jumps straight to a detail view,
  // &theme=light|dark overrides the theme (light-mode marketing shots).
  // Never active in the real app (VITE_UI_PREVIEW gates the mock build).
  useEffect(() => {
    if (!import.meta.env.VITE_UI_PREVIEW) return;
    const q = new URLSearchParams(window.location.search);
    const theme = q.get("theme");
    if (theme === "light" || theme === "dark") setSettings((s) => ({ ...s, theme }));
    if (q.get("open") === "store") {
      const repo = q.get("repo");
      if (repo) setDeepLink({ repo });
      setShowDownload(true);
    }
  }, []);
  // `?setup=1` in the browser preview opens "Set up for me" straight away
  // (with devMock's `?mem=N`, as a machine of that size sees it).
  const [showSetup, setShowSetup] = useState(
    () => import.meta.env.DEV && new URLSearchParams(window.location.search).get("setup") === "1",
  );
  const [notice, setNotice] = useState<{ kind: "info" | "warn" | "error"; text: string } | null>(null);
  const noticeTimer = useRef<number | null>(null);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const updateDl = useUpdateDownload();
  const updating = updateDl.running;
  const updateProgress = updateDl.progress;
  // A download that stopped says why, wherever it was started from.
  useEffect(() => {
    if (updateDl.error) showLoadError(updateDl.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updateDl.error]);
  const [webEnabled, setWebEnabled] = useState(false);
  const [ragEnabled, setRagEnabled] = useState(false);
  const [showKb, setShowKb] = useState(false);
  const [showPodcast, setShowPodcast] = useState(false);
  const [podcasted, setPodcasted] = useState(false);
  /** A page of its own in the working area, where the conversation was: they
   *  lay over it, with its words showing past their edges, its box taking
   *  what was typed and all of it laid out behind them. */
  const [chatPage, setChatPage] = useState<"" | "research" | "kbreport">("");
  // Each stays in the app once opened, with what it wrote.
  const [researched, setResearched] = useState(false);
  const [kbAsk, setKbAsk] = useState<{ n: number; docs: string } | null>(null);
  /** The mode the design canvas is the page of: a page can be opened in it
   *  from a reply in either, and it is left for the one it came from. */
  const [canvasAt, setCanvasAt] = useState<"chat" | "code">("chat");
  const [canvasOpen, setCanvasOpen] = useState(false);
  // Persisted: the webview reloads on its own (a renderer crash, a devtools
  // reload, an OOM) and the backend is written to survive it — see the model
  // hand-back below. The mode was not, so a reload silently dropped you back
  // into chat while whatever code mode was running vanished with the JS
  // context. Landing back where you were is what makes that visible as "my run
  // stopped" instead of "why am I in chat".
  const [appMode, setAppMode] = useState<"chat" | "code">(() =>
    localStorage.getItem("chaty.appMode") === "code" ? "code" : "chat",
  );
  useEffect(() => {
    localSave("chaty.appMode", appMode);
  }, [appMode]);
  /** What page is up in place of the conversation, or Code's session. */
  const page: "" | "research" | "kbreport" | "canvas" = studioMode ? "" : canvasOpen && canvasAt === appMode ? "canvas" : appMode === "chat" ? chatPage : "";
  /** Back to what the page stood in place of. One being written on holds the
   *  engine, and stays; the canvas can be left while it works. */
  const leavePage = () => {
    if (page === "canvas") setCanvasOpen(false);
    else if (!panelRunRef.current) setChatPage("");
  };
  /** All of chat's pages, for the conversation that was asked for. */
  const showChat = () => {
    setChatPage("");
    if (canvasAt === "chat") setCanvasOpen(false);
  };
  /** A reply that was finished while its conversation was not on screen:
   *  its row is bold until you open it. Only a reply counts (a canvas page
   *  is written with its conversation open), and not one whose conversation
   *  was deleted meanwhile — that left a mark nothing could ever clear. */
  const [chatUnseen, setChatUnseen] = useState<string | null>(null);
  /** …and finished while you were in Code mode: the hairline under the Chat
   *  tab says so until you are back in chat — coming back is seeing it,
   *  whichever conversation is open, as a notice on a tab is. */
  const [chatTabNews, setChatTabNews] = useState(false);
  const runConv = chatRun?.convId ?? null;
  const runConvWas = useRef<string | null>(null);
  useEffect(() => {
    const was = runConvWas.current;
    runConvWas.current = runConv;
    if (!was || runConv || goneConvs.current.has(was)) return;
    if (appMode !== "chat" || shownConvRef.current !== was) setChatUnseen(was);
    if (appMode !== "chat") setChatTabNews(true);
  }, [runConv, appMode]);
  useEffect(() => {
    if (appMode === "chat" && chatUnseen && conversationId === chatUnseen) setChatUnseen(null);
  }, [appMode, conversationId, chatUnseen]);
  useEffect(() => {
    if (appMode === "chat") setChatTabNews(false);
  }, [appMode]);
  const chatMark = chatGen ? "busy" : chatTabNews ? "done" : "";
  /** Native reasoning-effort rung for models with a ladder (Qwen3.8). Kept
   *  even while thinking is off, so toggling back restores the choice; models
   *  without a ladder never send it. Empty until the user picks one: until
   *  then each model starts at its own default rung. */
  const [effort, setEffort] = useState(() => {
    try {
      const picked = localStorage.getItem("chaty.effortPick");
      if (picked !== null) return picked;
      // Until 2.4.5 the rung was saved whether it was picked or not, "xhigh"
      // when it was not: only another value there was someone's pick.
      const before = localStorage.getItem("chaty.effort") || "";
      return before === "xhigh" ? "" : before;
    } catch {
      return "";
    }
  });
  /** The rung this model will actually use — the remembered one while it
   *  offers it, clamped to its own ladder otherwise, and the model's own
   *  default before anything was picked (Qwen4 starts at "high", not at the
   *  top of its ladder). Both the menu and the request read this, so what is
   *  ticked is what the model is asked for. */
  const effortRung = useMemo(() => {
    const levels = model?.effortLevels ?? [];
    const own = model?.effortDefault;
    if (!effort && own && levels.includes(own)) return own;
    return clampRung(levels, effort || "xhigh");
  }, [model?.effortLevels, model?.effortDefault, effort]);
  const [thinkEnabled, setThinkEnabled] = useState(() => {
    try {
      return localStorage.getItem("chaty.think") !== "0";
    } catch {
      return true;
    }
  });
  /** Thinking as the next reply has it: on for a model that cannot be asked
   *  not to think, whatever the switch was left at for the others — which
   *  keeps its own setting for when one of them is loaded again. */
  const thinkOn = thinkEnabled || !!model?.thinkOnly;
  /** The replies here that were asked for without thinking: what a model
   *  thinks all the same is not shown on them. By the reply and not by the
   *  switch, which took the thoughts off every reply above as it was turned
   *  off, and left one that was thinking blank. */
  const askedNoThought = useRef(new Set<string>());
  // The app as it starts, a conversation opened, a mode turned to, a model
  // picked: ready to be typed in.
  useEffect(() => {
    if (!showModelMenu) toComposer();
  }, [conversationId, appMode, studioMode, showModelMenu, page]);
  useEffect(() => {
    window.addEventListener("mousedown", keepComposer, true);
    window.addEventListener("keydown", noteTyping, true);
    return () => {
      window.removeEventListener("mousedown", keepComposer, true);
      window.removeEventListener("keydown", noteTyping, true);
    };
  }, []);
  /** No room in the input for the hint about its keys. */
  const narrow = useMedia("(max-width: 800px)");

  /** How the engine is asked for thinking. Switch-less reasoning models are
   *  driven through its flag; the native rung goes only to a model whose
   *  template declares the ladder, and only while it reasons. */
  const askThinking = useMemo(
    () => ({
      think: model?.supportsThinking && !model.thinkSwitch ? thinkOn : undefined,
      effort: thinkOn && model?.effortLevels?.includes(effortRung) ? effortRung : undefined,
    }),
    [model, thinkOn, effortRung],
  );

  const [webDesign, setWebDesign] = useState(() => {
    try {
      return localStorage.getItem("chaty.webdesign") === "1";
    } catch {
      return false;
    }
  });
  const [searching, setSearching] = useState<"" | "web" | "kb" | "mix">("");
  const [composing, setComposing] = useState(false);
  /** How far the engine is through a long prompt (0..1) before the reply's
   *  first token; null when it is not reading one. */
  const [prefill, setPrefill] = useState<number | null>(null);
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  /** The document a picture was attached beside: it is what the conversation
   *  is about still, the picture goes with one message. (The picture took its
   *  place, and it was gone once that was sent.) */
  const [docBeside, setDocBeside] = useState<Attachment | null>(null);
  /** The document the next question is about. */
  const chatDoc = attachment?.text.trim() && attachment.kind !== "vision" ? attachment : docBeside;
  /** The file being read, and the conversation it was attached to ("" = a new
   *  chat). A long PDF takes seconds; sent meanwhile, the question went
   *  without it. */
  const [attaching, setAttaching] = useState<{ name: string; home: string } | null>(null);
  const attachSeq = useRef(0);
  const [attachError, setAttachError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [convQuery, setConvQuery] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  // The versions a regenerate or an edit set aside, for the conversation they
  // belong to: another conversation on screen has none of them.
  const [branchState, setBranchState] = useState<{ conv: string | null; b: Branches }>({ conv: null, b: {} });
  const branches = branchState.conv && branchState.conv === conversationId ? branchState.b : NO_BRANCHES;
  /** Selecting several conversations to delete them together. */
  const convSel = useMultiSelect();
  const [renameDraft, setRenameDraft] = useState("");
  const [contentMatches, setContentMatches] = useState<Set<string>>(new Set());
  const [recorder, setRecorder] = useState<Recorder | null>(null);
  const recorderRef = useRef<Recorder | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  // A voice model's first download, shown while it runs — it used to sit
  // behind the mic's spinner and read as hung on a slow line (issue #14).
  const [voiceDl, setVoiceDl] = useState<VoiceDownload | null>(null);
  const [previewImg, setPreviewImg] = useState<string | null>(null);
  useEffect(() => {
    setVoiceDownloadListener((d) => setVoiceDl(d.done ? null : d));
    return () => setVoiceDownloadListener(null);
  }, []);
  const [speakReplies, setSpeakReplies] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [showLive, setShowLive] = useState(false);
  // Open, it holds the engine as a Deep Research run does: Code's send, the
  // model menu, Settings' reload and the panels wait until it is closed —
  // a shortcut reaches them under the overlay.
  useEffect(() => {
    if (!showLive) return;
    lockForPanel(true);
    return () => lockForPanel(false);
  }, [showLive, lockForPanel]);
  const [showToolsMenu, setShowToolsMenu] = useState(false);
  const liveConvRef = useRef<string | null>(null);
  const playbackRef = useRef<{ stop: () => void } | null>(null);
  const speechRef = useRef<SpeechQueue | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const prevMsgCount = useRef(0);
  const prevConvId = useRef<string | null>(null);
  const followRef = useRef(true);
  /** Where each chat was being read when it was left, if not at its end. */
  const readAt = useRef(new Map<string, number>());
  /** Note where the open chat is being read, before another one opens. */
  /** Your messages in the open conversation, where they are drawn. */
  const ownNodes = () => [...(scrollRef.current?.querySelectorAll<HTMLElement>(".msg.user[data-mid]") ?? [])];
  /** Bring a message to the top of the view, a little below the edge, and
   *  mark it a moment so the eye lands on it. Following the reply ends, as
   *  a scroll of the user's own would end it. */
  const jumpToMessage = (id: string) => {
    const el = scrollRef.current;
    const node = ownNodes().find((n) => n.dataset.mid === id) ?? el?.querySelector<HTMLElement>(`[data-mid="${CSS.escape(id)}"]`);
    if (!el || !node) return;
    followRef.current = false;
    const top = el.scrollTop + node.getBoundingClientRect().top - el.getBoundingClientRect().top - JUMP_MARGIN;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ top: Math.max(0, top), behavior: still ? "instant" : "smooth" });
    node.classList.remove("msg-landed");
    void node.offsetWidth;
    node.classList.add("msg-landed");
    window.setTimeout(() => node.classList.remove("msg-landed"), 1700);
  };
  /** Which of yours the view is at: the last to start above its upper third. */
  const ownAt = (): string | null => {
    const el = scrollRef.current;
    const nodes = ownNodes();
    if (!el || !nodes.length) return null;
    const box = el.getBoundingClientRect();
    // At the end, the last one in sight is the one being read.
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
    const line = atEnd ? box.bottom - 40 : box.top + el.clientHeight / 3;
    let at = nodes[0];
    for (const n of nodes) if (n.getBoundingClientRect().top <= line) at = n;
    return at.dataset.mid ?? null;
  };
  /** ⌥↑ / ⌥↓: the one of yours before or after the view's top. */
  const stepOwn = (dir: 1 | -1): boolean => {
    const el = scrollRef.current;
    const nodes = ownNodes();
    if (!el || !nodes.length) return false;
    const rel = (n: HTMLElement) => n.getBoundingClientRect().top - el.getBoundingClientRect().top;
    const hit = dir < 0 ? nodes.filter((n) => rel(n) < JUMP_MARGIN - 6).pop() : nodes.find((n) => rel(n) > JUMP_MARGIN + 6);
    if (hit?.dataset.mid) jumpToMessage(hit.dataset.mid);
    return true;
  };
  /** Where the transcript was read to, last it was on the page: out of it —
   *  another mode or a page of its own up — it has no place to be asked for. */
  const lastPlace = useRef({ top: 0, fromEnd: 0 });
  const notePlace = (el: HTMLElement) => {
    if (el.clientHeight) lastPlace.current = { top: el.scrollTop, fromEnd: el.scrollHeight - el.scrollTop - el.clientHeight };
  };
  const keepReadingPlace = () => {
    const el = scrollRef.current;
    if (!el || !conversationId) return;
    notePlace(el);
    const { top, fromEnd } = lastPlace.current;
    if (fromEnd > 240) readAt.current.set(conversationId, top);
    else readAt.current.delete(conversationId);
  };
  /** When the last wheel-up released following, and until when a smooth
   *  follow-scroll may still be moving the view. */
  const releasedAt = useRef(0);
  const pinAnimUntil = useRef(0);
  /** Where the last pin to the bottom left the view. Above it, and not at
   *  the bottom, the user moved it: nothing else scrolls the transcript up. */
  const pinnedTop = useRef(-1);
  /** The user's input that can scroll the transcript, the view held while it
   *  is learned whether they moved it, and where it was as React began
   *  changing the page (see followEnd). */
  const scrollInput = useRef<ReturnType<typeof watchScrollInput> | null>(null);
  const followHold = useRef<Hold | null>(null);
  if (!followHold.current) {
    followHold.current = new Hold(() => {
      const el = scrollRef.current;
      if (!el || !followRef.current) return;
      el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
      pinnedTop.current = el.scrollTop;
    });
  }
  const commitTop = useRef<number | null>(null);
  /** Nothing said yet: the box stands under the greeting (see composerBox). */
  const footRef = useRef<HTMLElement>(null);
  const fresh = messages.length === 0;
  const noteFoot = useGlide(footRef, fresh);
  const noteCommit = useCallback(() => {
    const el = scrollRef.current;
    commitTop.current = el ? el.scrollTop : null;
    if (el) notePlace(el);
    noteFoot();
  }, [noteFoot]);
  /** The running chat turn's stop state — see handleStop. */
  const turnStopRef = useRef<{ stopped: boolean; wake: () => void } | null>(null);
  const showJumpRef = useRef(false);
  const [showJump, setShowJump] = useState(false);
  const asideRef = useRef<HTMLElement>(null);
  /** Where Code mode puts its header (workspace, jobs): the top row. */
  const [headSlot, setHeadSlot] = useState<HTMLDivElement | null>(null);
  /** How much room the top row has over the panel. Measured, not a
   *  container query: containment would make the row the containing block
   *  of the menus and panels that open from it. */
  const tbMainRef = useRef<HTMLDivElement>(null);
  /** The top row's side half, and how wide it is folded: what its buttons
   *  take. Given as a width, so it can be gone to smoothly — it used to snap
   *  between the sidebar's width and its buttons' as the sidebar went. */
  const tbSideRef = useRef<HTMLDivElement>(null);
  const [tbFoldedW, setTbFoldedW] = useState(0);
  /** What the model in memory was loaded with — the settings a reload would
   *  change. "Reload model to apply" is offered only when one of them has
   *  changed since: always there, it reloaded the model for nothing. */
  const [loadedWith, setLoadedWith] = useState<{ sig: string; imagePath: string } | null>(null);
  const [tbFit, setTbFit] = useState<"" | "narrow" | "tight">("");
  useLayoutEffect(() => {
    const el = tbMainRef.current;
    if (!el) return;
    const FITS = ["", "narrow", "tight"] as const;
    // How far the row has stepped down because a name in it was being cut
    // short, and the width at which each step was taken. The fixed widths
    // alone left Code mode, whose row also holds the workspace and the jobs
    // badge, at full size in a half-screen window: the model's name and the
    // workspace's were both cut ("par…") with the size figures still shown,
    // and the jobs badge ran under the model's chip.
    let level = 0;
    let applied: (typeof FITS)[number] = "";
    const enteredAt = [0, 0, 0];
    const names = () => [...el.querySelectorAll<HTMLElement>(".cm-ws-name, .model-chip .chip-name")].filter((n) => n.offsetParent);
    // By the row, that is: a name longer than any is shown is cut in every row.
    const cut = () => names().some((n) => n.scrollWidth > n.clientWidth + 1 && !(n.clientWidth + 1 >= parseFloat(getComputedStyle(n).maxWidth)));
    let named = "";
    const fit = () => {
      // The chip on its way from one width to the next cuts what it shows, for
      // as long as that takes: every load left the row stepped down.
      if (el.querySelector<HTMLElement>(".model-chip")?.style.width) return later();
      // Other names: how far the row stepped down for the last says nothing.
      const shown = names().map((n) => n.textContent).join("\n");
      if (shown !== named) {
        named = shown;
        level = 0;
      }
      // What the controls have, past Windows' and Linux's window buttons.
      const w = el.clientWidth - (el.querySelector<HTMLElement>(".win-controls")?.offsetWidth ?? 0);
      const floor = w < 560 ? 2 : w < 640 ? 1 : 0;
      // Room again: take a step back up once the row is clearly wider than
      // where the step was taken — and step down again if a name is cut.
      while (level > 0 && w >= enteredAt[level] + 48) level--;
      const now = Math.max(level, floor);
      if (now < 2 && cut()) {
        for (let k = level + 1; k <= now + 1; k++) enteredAt[k] = w;
        level = now + 1;
      }
      const next = FITS[Math.max(level, floor)];
      if (next !== applied) {
        applied = next;
        setTbFit(next);
        // Laid out the new way, a name may still be cut: look again.
        requestAnimationFrame(later);
      }
    };
    // Once a frame at most: the row's text can change with every token (a
    // progress figure), and each look reads the layout.
    let queued = 0;
    const later = () => {
      if (!queued) queued = requestAnimationFrame(() => ((queued = 0), fit()));
    };
    const ro = new ResizeObserver(later);
    ro.observe(el);
    // A name changing (another model, another workspace) can cut it too.
    const mo = new MutationObserver(later);
    mo.observe(el, { subtree: true, childList: true, characterData: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
      cancelAnimationFrame(queued);
    };
  }, []);
  // The sidebar gives way in a narrow window, so the panel keeps room for its
  // header: a wide sidebar in a small window left the model menu a sliver.
  const [winW, setWinW] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWinW(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [sidebarW, setSidebarW] = useState(() => {
    try {
      const v = Number(localStorage.getItem("chaty.sidebarW"));
      if (Number.isFinite(v) && v >= SIDEBAR_MIN && v <= SIDEBAR_MAX) return v;
    } catch {
      /* ignore */
    }
    return SIDEBAR_DEFAULT;
  });
  const shownSidebarW = Math.max(SIDEBAR_MIN, Math.min(sidebarW, winW - MAIN_MIN));
  /** The sidebar folded away (⌘\\ or the button by the mode switch): the
   *  panel takes the window, for reading or a half-screen window. */
  const [sideHidden, setSideHidden] = useState(() => {
    try {
      return localStorage.getItem("chaty.sideHidden") === "1";
    } catch {
      return false;
    }
  });
  const toggleSide = () =>
    setSideHidden((v) => {
      localSave("chaty.sideHidden", v ? "0" : "1");
      return !v;
    });
  // What the side half of the top row takes folded: its padding, its buttons
  // and the gaps between them (the wordmark goes when it folds). Read from the
  // row as laid out, again when what it holds changes.
  useLayoutEffect(() => {
    const el = tbSideRef.current;
    if (!el) return;
    const cs = getComputedStyle(el);
    const kids = [...el.children].filter(
      (k): k is HTMLElement => k instanceof HTMLElement && !k.classList.contains("brand") && getComputedStyle(k).display !== "none",
    );
    const gap = parseFloat(cs.columnGap) || 0;
    const w =
      parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) +
      kids.reduce((n, k) => n + k.getBoundingClientRect().width, 0) + gap * Math.max(0, kids.length - 1);
    setTbFoldedW(Math.ceil(w));
  }, [imageMode, musicMode, appMode, lang]);

  // Drag the sidebar's right edge to resize. The width is driven through state
  // (rAF-throttled to one update per frame) so a concurrent re-render — e.g. a
  // reply streaming in — can't fight the drag and snap the width back. The
  // memoized message list doesn't re-render with it. Persists on release;
  // double-click the handle resets to the default width.
  function startSidebarResize(e: React.PointerEvent) {
    e.preventDefault();
    const startX = e.clientX;
    const startW = shownSidebarW;
    let frame: number | null = null;
    let latest = startW;
    document.body.classList.add("resizing-x");
    const onMove = (ev: PointerEvent) => {
      const most = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, window.innerWidth - MAIN_MIN));
      latest = Math.min(most, Math.max(SIDEBAR_MIN, startW + (ev.clientX - startX)));
      if (frame == null)
        frame = requestAnimationFrame(() => {
          frame = null;
          setSidebarW(latest);
        });
    };
    const onUp = () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      if (frame != null) cancelAnimationFrame(frame);
      document.body.classList.remove("resizing-x");
      setSidebarW(latest);
      try {
        localSave("chaty.sidebarW", String(latest));
      } catch {
        /* ignore */
      }
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
  }

  function resetSidebarW() {
    setSidebarW(SIDEBAR_DEFAULT);
    try {
      localSave("chaty.sidebarW", String(SIDEBAR_DEFAULT));
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    // StrictMode double-mounts this effect in dev; both invocations used to
    // race past the getModel() check and spawn TWO model loads — with a 35B
    // MLX model that's two sidecars resident at once. One boot, one load.
    if (bootLoadStarted) return;
    bootLoadStarted = true;
    (async () => {
      try {
        const models = await listModels().catch(() => [] as ModelEntry[]);
        setAvailableModels(models);
        if (recentModels().length === 0) {
          setUsedModels(firstRecentModels(localStorage.getItem(LAST_MODEL_KEY), await listConversations().catch(() => [])));
        }
        // If the backend still holds a model (e.g. after a frontend-only reload), reuse it.
        const current = await getModel();
        if (current) {
          setModel(current);
          // Development builds: a reply to reproduce, sent once the page is up.
          void maybeAutorun((t) => autorunSend.current(t), () => setAppMode("chat"));
          return;
        }
        // Otherwise auto-load: last session's model, else the first GGUF found
        // in the models/ folder.
        if (!settings.autoLoadLast) return;
        // Only ever auto-load the model the user explicitly loaded last —
        // never auto-pick models[0]. A models folder can contain something
        // far bigger than this machine (a 32B alphabetically-first model
        // froze a 48 GB Mac twice); first-run model choice belongs to the
        // user / "Set up for me", not a directory sort order.
        const last = localStorage.getItem(LAST_MODEL_KEY);
        const target = last;
        if (!target) return;
        setLoadTarget({ name: modelNameOf(target), kind: "load" });
        setLoadingModel(true);
        try {
          const info = await loadModel(target, settings.gpuLayers, settings.contextLength || undefined, settings.speculative, onLoadProgress, imageLoadOptions(settings, target), musicLoadOptions(settings));
          setLoadedWith({ sig: loadSig(settings, target), imagePath: target });
          // A different tokenizer charges differently — start the ratio over.
          resetCalibration();
          setModel(info);
          localSave(LAST_MODEL_KEY, info.path);
          noticeForLoad(info);
        } catch (e) {
          if (last) localStorage.removeItem(LAST_MODEL_KEY); // file moved/deleted
          showLoadError(e);
        } finally {
          setLoadingModel(false);
          setLoadProgress(null);
        }
      } catch (e) {
        console.error(e);
      } finally {
        setModelsListed(true);
      }
    })();
    refreshConversations();
  }, []);

  // An engine updated by itself in the background says so once.
  useEffect(() => {
    const names: Record<string, string> = { sd: "stable-diffusion.cpp", audio: "audio.cpp", mlx: "MLX", llama: "llama.cpp" };
    let off: (() => void) | undefined;
    let gone = false;
    void listen<{ engine: string }>("runtime-updated", (e) =>
      showNotice("info", t("rtUpdatedToast", { x: names[e.payload.engine] ?? e.payload.engine })),
    ).then((u) => {
      if (gone) u();
      else off = u;
    });
    return () => {
      gone = true;
      off?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A system notification clicked (src-tauri notify.rs): Chaty is already
  // brought forward; open what it was about.
  const notifyOpenRef = useRef<(tg: NotifyTarget) => void>(() => {});
  notifyOpenRef.current = (tg) => {
    if (tg.kind === "store") {
      setShowDownload(true);
    } else if (tg.kind === "code") {
      setAppMode("code");
      if (tg.id) codeActions.current?.openSession(tg.id);
    } else if (tg.kind === "chat") {
      setAppMode("chat");
      if (tg.id && !studioMode) void openConversation(tg.id);
    } else {
      setAppMode("chat");
      const st = tg.kind === "image" ? (imageMode ? studio : null) : musicMode ? music : null;
      if (st && tg.id) void st.openSession(tg.id);
    }
  };
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    void listen<NotifyTarget>("notify-open", (e) => notifyOpenRef.current(e.payload)).then((u) => {
      if (gone) u();
      else off = u;
    });
    return () => {
      gone = true;
      off?.();
    };
  }, []);

  // Keep the tray menu labels in sync with the UI language.
  useEffect(() => {
    setTrayLanguage(lang).catch(() => {});
  }, [lang]);

  // Check GitHub for a newer release shortly after launch.
  useEffect(() => {
    const id = window.setTimeout(() => {
      checkUpdate()
        .then((u) => {
          if (u.available) setUpdate(u);
        })
        .catch(() => {});
    }, 3000);
    return () => window.clearTimeout(id);
  }, []);

  // Global shortcuts, ⌘ on macOS and Ctrl elsewhere: K the command palette,
  // N new, comma Settings, 1 / 2 chat / Code, F the sidebar's search — and Esc
  // stops a chat reply when nothing else is open to take it. What they run is
  // the latest render's (shortcutsRef, set beside the palette's commands).
  // (DOM KeyboardEvent — the bare name is React's here, for the composer.)
  const shortcutsRef = useRef<{
    newItem: () => void;
    settings: () => void;
    mode: (m: "chat" | "code") => void;
    stop: (() => void) | null;
    side: () => void;
    find: () => boolean;
    keys: () => void;
    /** ⌥↑ / ⌥↓ between your messages; false where there are none. */
    own: (dir: 1 | -1) => boolean;
    /** ⌃Tab / ⌃⇧Tab: the next or previous conversation in the sidebar. */
    conv: (dir: 1 | -1) => boolean;
  }>({ newItem: () => {}, settings: () => {}, mode: () => {}, stop: null, side: () => {}, find: () => false, keys: () => {}, own: () => false, conv: () => false });
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && k === "k") {
        e.preventDefault();
        setShowCmdk((v) => !v);
        return;
      }
      const s = shortcutsRef.current;
      // ⌃Tab, ⌃⇧Tab: down or up the sidebar's conversations, from anywhere
      // (Ctrl on every system: ⌘Tab is the system's).
      if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === "Tab") {
        if (!document.querySelector(OVERLAYS) && s.conv(e.shiftKey ? -1 : 1)) e.preventDefault();
        return;
      }
      // ⌥↑, ⌥↓: from one of your messages to the next — not while there is
      // text to move through, where the keys are the field's own.
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        const f = e.target as HTMLElement | null;
        const field = f?.closest?.("input, textarea, select, [contenteditable]") as HTMLInputElement | HTMLTextAreaElement | null;
        if (field && (!("value" in field) || field.value !== "" || !field.closest(".input-row"))) return;
        if (document.querySelector(OVERLAYS)) return;
        if (s.own(e.key === "ArrowUp" ? -1 : 1)) e.preventDefault();
        return;
      }
      // ⌘⇧F: the sidebar's search, from an open chat too.
      if ((IS_MACOS ? e.metaKey : e.ctrlKey) && e.shiftKey && !e.altKey && k === "f") {
        const box = [...document.querySelectorAll<HTMLInputElement>(".conv-search input")].find((el) => el.offsetParent);
        if (box) {
          e.preventDefault();
          box.focus();
          box.select();
        }
        return;
      }
      if ((IS_MACOS ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey && !e.isComposing) {
        if (k === "n") {
          e.preventDefault();
          s.newItem();
        } else if (k === ",") {
          e.preventDefault();
          s.settings();
        } else if (k === "/") {
          e.preventDefault();
          s.keys();
        } else if (k === "\\") {
          e.preventDefault();
          s.side();
        } else if (k === "1" || k === "2") {
          e.preventDefault();
          s.mode(k === "1" ? "chat" : "code");
        } else if (k === "f") {
          // In an open chat, find in it; elsewhere, the sidebar's search.
          if (s.find()) {
            e.preventDefault();
            return;
          }
          const box = [...document.querySelectorAll<HTMLInputElement>(".conv-search input")].find((el) => el.offsetParent);
          if (box) {
            e.preventDefault();
            box.focus();
            box.select();
          }
        }
        return;
      }
      // Esc in the sidebar's search clears it, and then leaves it.
      const search = e.key === "Escape" && !e.defaultPrevented && !e.isComposing && (e.target as HTMLElement | null)?.closest?.(".conv-search");
      if (search) {
        e.preventDefault();
        const clear = search.querySelector<HTMLButtonElement>(".conv-search-clear");
        if (clear) clear.click();
        else {
          (e.target as HTMLElement).blur();
          toComposer();
        }
        return;
      }
      if (e.key === "Escape" && !e.defaultPrevented && s.stop) {
        // Not from a field with an Esc of its own, nor under a dialog.
        const t = e.target as HTMLElement | null;
        const field = t?.closest?.("input, textarea, select, [contenteditable]");
        if (field && !field.closest(".input-row")) return;
        if (escTaken() || document.querySelector(OVERLAYS)) return;
        e.preventDefault();
        s.stop();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Leaving the chat mode leaves conversation selection (Esc does too).
  useEffect(() => {
    if (appMode !== "chat" || imageMode) convSel.exit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appMode, imageMode]);

  // Handle chaty:// deep links (HuggingFace "Use this model" → open the
  // downloader pre-filled with the repo). Covers cold start + while running.
  useEffect(() => {
    const open = (raw: string) => {
      const parsed = parseHfDeepLink(raw);
      if (!parsed) return;
      setDeepLink(parsed);
      setShowDownload(true);
      void getCurrentWindow().setFocus().catch(() => {});
    };
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const cur = await getDeepLinks();
        if (cur && cur.length) open(cur[0]);
        unlisten = await onOpenUrl((urls) => {
          if (urls.length) open(urls[0]);
        });
      } catch (e) {
        console.error(e);
      }
    })();
    return () => unlisten?.();
  }, []);

  // Open external links (from model output, reports, anywhere) in the system
  // browser. Without this, clicking a link navigates the webview itself and the
  // app is gone. Capture phase so we beat the default navigation.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      const a = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a) return;
      const href = a.getAttribute("href") || "";
      if (/^(https?:|mailto:)/i.test(href)) {
        e.preventDefault();
        void openExternal(href).catch(console.error);
      }
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  // Close the model picker when clicking outside it.
  useEffect(() => {
    if (!showModelMenu) {
      setModelFilter("");
      return;
    }
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest(".model-wrap")) setShowModelMenu(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [showModelMenu]);

  useEsc(() => setShowModelMenu(false), showModelMenu);
  useEsc(() => setShowToolsMenu(false), showToolsMenu);
  useEsc(() => setShowExport(false), showExport);
  // Close the tools menu when clicking outside it.
  useEffect(() => {
    if (!showToolsMenu) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest(".tools-wrap")) setShowToolsMenu(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [showToolsMenu]);

  async function openLive() {
    if (!model) return;
    if (liveHeld) {
      showNotice("warn", liveHeld);
      return;
    }
    // Live mode owns the microphone for its whole listen/respond loop. Stop a
    // composer recording first and wait until the native slot is released.
    const rec = recorderRef.current;
    if (rec) {
      recorderRef.current = null;
      setRecorder(null);
      await rec.cancel().catch(console.error);
    }
    liveConvRef.current = conversationId; // continue current chat, or null → new
    setShowToolsMenu(false);
    setShowLive(true);
  }

  /** Persist a completed live-mode exchange into the conversation history. */
  async function recordLiveTurn(userText: string, assistantText: string) {
    const fresh = !liveConvRef.current;
    const convId = liveConvRef.current ?? uid();
    liveConvRef.current = convId;
    const uMsg: UiMessage = { id: uid(), role: "user", content: userText };
    const aMsg: UiMessage = { id: uid(), role: "assistant", content: assistantText };
    setMessages((cur) => [...cur, uMsg, aMsg]);
    try {
      if (fresh) {
        setConversationId(convId);
        await saveConversation(convId, convTitle(userText, t("newChat")), model?.path ?? null);
      }
      await saveMessage(uMsg.id, convId, "user", userText);
      await saveMessage(aMsg.id, convId, "assistant", assistantText);
      keepDocWith(convId);
      await refreshConversations();
      if (fresh) void makeTitle(convId, userText);
    } catch (e) {
      reportChatSaveFailure(convId, e);
    }
  }

  // Follow-the-stream is an *intent*, not a position: any upward wheel motion
  // releases it immediately (a distance check alone loses to the next stream
  // frame re-pinning the bottom before the user escapes the threshold), and
  // parking back at the bottom re-arms it.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const dist = () => el.scrollHeight - el.scrollTop - el.clientHeight;
    const input = watchScrollInput(el);
    scrollInput.current = input;
    const hold = followHold.current;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) {
        followRef.current = false;
        hold?.clear();
        releasedAt.current = performance.now();
        // A smooth pin still on its way down would carry the view back to
        // the bottom under the user's wheel: stop it where it is.
        if (performance.now() < pinAnimUntil.current) {
          pinAnimUntil.current = 0;
          el.scrollTo({ top: el.scrollTop, behavior: "instant" });
        }
      } else if (dist() < 40) followRef.current = true;
    };
    // The pill says the end is out of view. Content that shrinks under a view
    // left part-way up — a long code block folding as its fence closes —
    // takes the end to the view, and WebKit clamps the position there with no
    // scroll event: the pill stayed up at the very bottom. So it is read again
    // whenever the transcript's size changes, not only when it scrolls.
    const updateJump = () => {
      const jump = dist() > 320;
      if (jump !== showJumpRef.current) {
        showJumpRef.current = jump;
        setShowJump(jump);
      }
    };
    const onScroll = () => {
      // Covers scrollbar drags and keyboard scrolling; programmatic pins land
      // at the bottom, so they only ever re-arm — but not in the moment after
      // a wheel-up, when the bottom is where an animation left the view.
      const d = dist();
      // Moved up from where it was pinned, and not by content shrinking (that
      // leaves it at the bottom), or far from the end: the user's doing if
      // they did something that scrolls — WebKit moves it too, and with
      // nothing done it is held a moment for their wheel's event, then put
      // back (see followEnd).
      if (followRef.current && pinnedTop.current >= 0) {
        if (hold?.active) {
          if (hold.further(el)) {
            followRef.current = false;
            hold.clear();
            releasedAt.current = performance.now();
          }
        } else if ((!shrinking() && el.scrollTop < pinnedTop.current - 12 && d > 12) || d > 240) {
          if (input.recent()) {
            followRef.current = false;
            releasedAt.current = performance.now();
          } else hold?.start(el);
        }
      } else if (d > 240) followRef.current = false;
      if (d < 4) {
        hold?.clear();
        if (performance.now() - releasedAt.current > 800) followRef.current = true;
      }
      updateJump();
    };
    // Whatever grows or folds in the transcript between its messages'
    // changes — a page's card opening to its picture, a block folding as its
    // fence closes, a thought folding away — keeps the end in view in the
    // same frame: watched after layout, before paint. The end was followed
    // only as messages changed, a frame or more behind, and the bottom of a
    // reply jumped up and down as something in it opened after it ended.
    const follow = () => {
      if (!followRef.current || pinnedTop.current < 0 || performance.now() < pinAnimUntil.current) return;
      if (hold?.active) {
        if (hold.further(el)) {
          followRef.current = false;
          hold.clear();
          releasedAt.current = performance.now();
        }
        return;
      }
      if (!shrinking() && el.scrollTop < pinnedTop.current - 12 && dist() > 12) {
        if (input.recent()) {
          followRef.current = false;
          releasedAt.current = performance.now();
        } else hold?.start(el);
        return;
      }
      if (dist() > 0.5) el.scrollTop = el.scrollHeight;
      pinnedTop.current = el.scrollTop;
    };
    const sizes =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            follow();
            updateJump();
          });
    const watchAll = () => {
      if (!sizes) return;
      sizes.disconnect();
      for (const c of Array.from(el.children)) sizes.observe(c);
      // Its own height too: a message of some lines takes from it, and the
      // end of the reply went behind the box.
      sizes.observe(el);
    };
    watchAll();
    const added = new MutationObserver(watchAll);
    added.observe(el, { childList: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("scroll", onScroll);
      sizes?.disconnect();
      added.disconnect();
      input.dispose();
      scrollInput.current = null;
      hold?.clear();
    };
  }, []);

  // Before it is drawn: a view kept at the end that the change React just
  // made moved up (WebKit clamping it to the page without a block taken
  // out before what replaces it is put in — a code block folding as its
  // fence closes) goes back to the end, where after the paint it was read
  // as the user's scroll and the following ended (see followEnd).
  useLayoutEffect(() => {
    const before = commitTop.current;
    commitTop.current = null;
    const el = scrollRef.current;
    if (!el || !followRef.current || followHold.current?.active || !movedByCommit(el, before, pinnedTop.current)) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
    pinnedTop.current = el.scrollTop;
  });

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Structural change (a message sent, a fresh assistant bubble, or switching
    // conversations) → jump to the bottom and re-arm following. While a reply
    // streams (same message count, content just growing) only stick to the
    // bottom while the user hasn't scrolled away.
    const switched = conversationId !== prevConvId.current;
    const structural = messages.length !== prevMsgCount.current || switched;
    prevMsgCount.current = messages.length;
    prevConvId.current = conversationId;
    if (structural) {
      followRef.current = true;
      // A conversation switch fires no scroll event — without this the pill
      // from the previous chat lingers over an empty/short one.
      showJumpRef.current = false;
      setShowJump(false);
    }
    // The welcome page is read from its top: in a small window it is longer
    // than the view, and opened at its end, its greeting under the bar.
    if (messages.length === 0) {
      followRef.current = false;
      pinnedTop.current = -1;
      if (structural) el.scrollTo({ top: 0, behavior: "instant" });
      return;
    }
    // Another conversation opens at its end. The transcript scrolls smoothly
    // (CSS), which turned opening a long one into a ride from its first message
    // to its last every time (issue #18).
    // A new message glides into view; a reply growing under it is pinned
    // instantly, so there is never an animation for a wheel-up to fight.
    // A chat left part-way through reading opens where it was left; one left
    // at its end (or never opened) at its end, as before.
    const kept = switched && conversationId ? readAt.current.get(conversationId) : undefined;
    if (kept !== undefined) {
      followRef.current = false;
      el.scrollTo({ top: kept, behavior: "instant" });
      return;
    }
    // The view moved up since it was last pinned, and is not at the bottom:
    // the user scrolled. Let it be. The wheel's own event can come a frame
    // or several late — the wheel moves the page on WebKit's scrolling
    // thread, the event is handled on the page's, behind the reply being
    // drawn — and a pin before it arrived took back what had been scrolled:
    // a turn of the wheel during a reply moved the view a line, or nothing.
    // Not while something above folds away on its own: the page shrinking
    // moves a view kept at the end up too, and the reply's next words take
    // the end away from it in the same frame — read as a scroll, that ended
    // the following as a thought folded (the answer then streamed out of
    // sight). A few pixels are the page's own small reflows, not a wheel.
    // Not either with nothing done that scrolls: WebKit moves the view too.
    // Held a moment for the wheel's event, then put back (see followEnd).
    const hold = followHold.current;
    if (structural) hold?.clear();
    if (!structural && followRef.current && hold?.active) {
      if (hold.further(el)) {
        followRef.current = false;
        hold.clear();
        releasedAt.current = performance.now();
      }
      return;
    }
    if (
      !structural &&
      followRef.current &&
      pinnedTop.current >= 0 &&
      !shrinking() &&
      el.scrollTop < pinnedTop.current - 12 &&
      el.scrollHeight - el.scrollTop - el.clientHeight > 12
    ) {
      if (scrollInput.current?.recent()) {
        followRef.current = false;
        releasedAt.current = performance.now();
      } else {
        hold?.start(el);
        return;
      }
    }
    if (followRef.current) {
      const smooth = structural && !switched;
      if (smooth) pinAnimUntil.current = performance.now() + 600;
      el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "instant" });
      // Where an instant pin lands; a smooth one is on its way there.
      pinnedTop.current = smooth ? -1 : el.scrollTop;
    } else {
      pinnedTop.current = -1;
    }
  }, [messages, conversationId]);

  // Searching the sidebar finds a chat by what was said in it; opened, the
  // chat shows where — every match marked (the CSS highlight API: nothing in
  // the transcript's markup changes), and the first one in sight scrolled to,
  // where it used to open at its end with the match somewhere above. The find
  // bar (⌘F) marks its own query the same way, the current match stronger.
  const findJumpRef = useRef<string | null>(null);
  /** `of`: the words `n` was counted for. Counted two frames after they are
   *  typed, it was "No results" till then. */
  const [find, setFind] = useState<{ open: boolean; q: string; at: number; n: number; of: string }>({ open: false, q: "", at: -1, n: 0, of: "" });
  const findRanges = useRef<Range[]>([]);
  /** Bumped by ⌘F with the bar already open: it takes the focus again. */
  const [findKey, setFindKey] = useState(0);
  useEffect(() => {
    const el = scrollRef.current;
    const css = globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined;
    const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
    const reg = css?.highlights;
    if (!el || !reg || !HighlightCtor) return;
    const q = (find.open ? find.q : convQuery).trim().toLowerCase();
    if (q.length < (find.open ? 1 : 2) || !conversationId || appMode !== "chat") {
      reg.delete("chaty-find");
      reg.delete("chaty-find-now");
      findRanges.current = [];
      if (find.open && (find.n || find.of)) setFind((f) => ({ ...f, at: -1, n: 0, of: "" }));
      return;
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const ranges: Range[] = [];
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
          acceptNode: (n) => (n.parentElement?.closest(".msg") && !n.parentElement.closest("button") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
        });
        for (let n = walker.nextNode(); n && ranges.length < 1000; n = walker.nextNode()) {
          const text = (n.textContent ?? "").toLowerCase();
          for (let i = text.indexOf(q); i >= 0 && ranges.length < 1000; i = text.indexOf(q, i + q.length)) {
            const r = document.createRange();
            r.setStart(n, i);
            r.setEnd(n, i + q.length);
            ranges.push(r);
          }
        }
        // Only what can be seen counts: a match inside a folded thought or
        // block has no place on screen.
        const seen = ranges.filter((r) => r.getClientRects().length > 0);
        findRanges.current = seen;
        reg.set("chaty-find", new HighlightCtor(...ranges));
        if (find.open) {
          setFind((f) => (f.n === seen.length && f.at < seen.length && f.of === find.q ? f : { ...f, of: find.q, n: seen.length, at: seen.length ? Math.max(0, Math.min(f.at, seen.length - 1)) : -1 }));
          return;
        }
        reg.delete("chaty-find-now");
        if (findJumpRef.current !== conversationId) return;
        findJumpRef.current = null;
        const first = seen[0];
        if (!first) return;
        followRef.current = false;
        const top = first.getBoundingClientRect().top - el.getBoundingClientRect().top;
        el.scrollTo({ top: el.scrollTop + top - el.clientHeight / 3, behavior: "instant" });
      });
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convQuery, conversationId, messages, appMode, find.open, find.q]);
  // The current match: marked more strongly and brought into view.
  useEffect(() => {
    const el = scrollRef.current;
    const css = globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined;
    const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
    if (!el || !css?.highlights || !HighlightCtor || !find.open) return;
    const r = findRanges.current[find.at];
    if (!r) {
      css.highlights.delete("chaty-find-now");
      return;
    }
    css.highlights.set("chaty-find-now", new HighlightCtor(r));
    const box = el.getBoundingClientRect();
    const at = r.getBoundingClientRect();
    if (at.top < box.top + 60 || at.bottom > box.bottom - 120) {
      followRef.current = false;
      el.scrollTo({ top: el.scrollTop + at.top - box.top - el.clientHeight / 3, behavior: "instant" });
    }
    // Not under the find bar: down past it, with room made above the first
    // message, which has nothing over it to scroll to.
    const bar = document.querySelector(".find-bar")?.getBoundingClientRect();
    const now = r.getBoundingClientRect();
    if (!bar || now.right < bar.left - 8 || now.top > bar.bottom + 8 || now.bottom < bar.top) return;
    followRef.current = false;
    const down = Math.ceil(bar.bottom + 14 - now.top);
    const room = down - el.scrollTop;
    if (room > 0) el.style.paddingTop = `${parseFloat(getComputedStyle(el).paddingTop) + room}px`;
    el.scrollTo({ top: Math.max(0, el.scrollTop - down), behavior: "instant" });
  }, [find.open, find.at, find.n]);
  // The room goes with the bar, and what is on screen stays where it is.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !find.open) return;
    return () => {
      if (!el.style.paddingTop) return;
      const had = parseFloat(el.style.paddingTop);
      const at = el.scrollTop;
      el.style.paddingTop = "";
      el.scrollTop = Math.max(0, at - (had - parseFloat(getComputedStyle(el).paddingTop)));
    };
  }, [find.open, conversationId]);
  const stepFind = (dir: 1 | -1) => setFind((f) => (f.n ? { ...f, at: (f.at + dir + f.n) % f.n } : f));
  const closeFind = () => {
    setFind({ open: false, q: "", at: -1, n: 0, of: "" });
    (globalThis.CSS as unknown as { highlights?: Map<string, unknown> })?.highlights?.delete("chaty-find-now");
  };

  useEffect(() => {
    localSave(SETTINGS_KEY, JSON.stringify(settings));
  }, [settings]);

  // An editor's Code sessions run outside this window, on the same settings.
  useEffect(() => followSharedSettings(), []);

  // Mirror the HF endpoint setting into the ipc module, so every store
  // search / download / KB-model fetch follows it (incl. resolve URLs).
  useEffect(() => {
    setHfEndpoint(settings.hfEndpoint);
  }, [settings.hfEndpoint]);

  // Apply the colour theme to the document root (CSS keys off [data-theme],
  // plus per-appearance palettes on [data-dark] / [data-light]).
  useEffect(() => {
    const el = document.documentElement;
    el.dataset.theme = settings.theme;
    el.dataset.dark = settings.darkScheme;
    el.dataset.light = settings.lightScheme;
    // The native parts follow too — menus, file dialogs, the scrollbars the
    // system draws, the macOS window frame — or they kept the system's look
    // under an app set the other way.
    try {
      void getCurrentWindow()
        .setTheme(settings.theme === "system" ? null : settings.theme)
        .catch(() => {});
    } catch {
      /* no native window (preview) */
    }
  }, [settings.theme, settings.darkScheme, settings.lightScheme]);

  // The window's title is the conversation open in it — what the taskbar, the
  // window switcher and Mission Control show — and just "Chaty" otherwise.
  const openTitle =
    appMode === "chat" && !imageMode && !musicMode
      ? conversations.find((c) => c.id === conversationId)?.title?.trim()
      : undefined;
  useEffect(() => {
    try {
      void getCurrentWindow()
        .setTitle(openTitle ? `${openTitle} — Chaty` : "Chaty")
        .catch(() => {});
    } catch {
      /* no native window (preview) */
    }
  }, [openTitle]);

  // Keep each reply's canvas session current (cheap: refs into state), and
  // mirror it to disk — the in-memory map alone lost every iteration on app
  // restart (the chat message only carries v1). Fire-and-forget: persistence
  // failing must never break the canvas itself.
  useEffect(() => {
    if (canvasKey && canvasVersions.length) {
      canvasSessions.current.set(canvasKey, { versions: canvasVersions, index: canvasIndex });
      void canvasKeyHash(canvasKey).then((h) =>
        canvasSessionSave(h, JSON.stringify({ versions: canvasVersions, index: canvasIndex })),
      ).catch(() => {});
    }
  }, [canvasKey, canvasVersions, canvasIndex]);

  // Chat code-block highlight palette. Palettes with a light sibling follow
  // the app appearance (incl. live OS switches under the system theme).
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () =>
      applyCodeTheme(
        settings.codeTheme,
        settings.theme === "light" || (settings.theme === "system" && mq.matches),
      );
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [settings.codeTheme, settings.theme]);

  // Display preferences: UI zoom, motion kill-switch, answer reading size.
  // Zoom is the native webview page zoom — CSS `zoom` reflows the document
  // without the viewport, so fixed/vw elements overflow and the backdrop
  // shows through when shrinking.
  useEffect(() => {
    void setUiZoom(settings.uiScale).catch(console.error);
    document.documentElement.dataset.motion = settings.reduceMotion ? "reduce" : "";
    document.documentElement.dataset.answer = settings.answerSize;
  }, [settings.uiScale, settings.reduceMotion, settings.answerSize]);

  // Settings → Code: agent-browser visibility. Changing it closes any open
  // agent browser (Rust side) so the next tool call relaunches hidden/visible
  // as picked — the setting used to look ignored for the rest of the session.
  useEffect(() => {
    void browserSetHeadless(settings.codeBrowserHeadless).catch(console.error);
  }, [settings.codeBrowserHeadless]);

  // Settings → Code: the shell commands run in (issue #19). Applied on every
  // start too — the choice lives in settings, the backend starts on its
  // platform default and would otherwise keep it until the menu was touched.
  useEffect(() => {
    void agentSetShell(settings.codeShell || null).catch(console.error);
  }, [settings.codeShell]);

  // Tag the document root with the host OS once, so CSS can adapt the title bar
  // (e.g. macOS leaves room for the native traffic lights). CSS keys off [data-os].
  useEffect(() => {
    document.documentElement.dataset.os = OS_PLATFORM;
  }, []);

  // Debounced full-text search over message bodies (titles are matched locally).
  useEffect(() => {
    const q = convQuery.trim();
    if (q.length < 2) {
      setContentMatches(new Set());
      return;
    }
    let cancelled = false;
    const id = window.setTimeout(() => {
      searchConversations(q)
        .then((ids) => {
          if (!cancelled) setContentMatches(new Set(ids));
        })
        .catch(() => {});
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [convQuery]);

  useEffect(() => {
    try {
      localSave("chaty.think", thinkEnabled ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [thinkEnabled]);

  useEffect(() => {
    try {
      if (effort) localSave("chaty.effortPick", effort);
    } catch {
      /* ignore */
    }
  }, [effort]);

  useEffect(() => {
    try {
      localSave("chaty.webdesign", webDesign ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [webDesign]);

  // Native file drag-and-drop onto the window → load as an attachment. Tauri
  // intercepts OS file drops and emits these events (HTML5 DnD is disabled).
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        const p = event.payload;
        if (p.type === "enter" || p.type === "over") {
          setDragging(true);
        } else if (p.type === "leave") {
          setDragging(false);
        } else if (p.type === "drop") {
          setDragging(false);
          if (kbDropRef.current) {
            kbDropRef.current(p.paths ?? []);
            return;
          }
          // Every file dropped, where more than one can be attached (Code
          // mode): only the first was taken, and the rest went without a word.
          const paths = p.paths ?? [];
          for (const [i, path] of paths.entries()) {
            if (!attachDropped.current(path, paths.length - i - 1)) break;
          }
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function refreshConversations() {
    try {
      const list = await listConversations();
      setConversations((cur) => keepRows(cur, list));
    } catch (e) {
      console.error(e);
    }
  }

  /** Backend reasoning flag forcing no-think on switch-less models (Qwen3.5+),
   *  used by the title/query/summary helpers that should never spend time
   *  reasoning. `undefined` for everything else (no effect). */
  const noThinkFlag = (): boolean | undefined =>
    model?.supportsThinking && !model.thinkSwitch ? false : undefined;

  /** What a chat's system message begins with, the same for every new one:
   *  Chaty's own words, web design's while it is on, the user's own. A
   *  document attached, or a summary of older turns, comes after. */
  async function chatOpening(earlier: string[] = []): Promise<string> {
    const own = settings.chatyPrompt && model ? chatyPrompt(await chatyFacts(model, agentLang(lang), earlier)) : "";
    return [own, webDesign ? WEBDESIGN_PROMPT : "", settings.systemPrompt.trim()].filter(Boolean).join("\n\n");
  }

  // Read by the engine ahead of the next chat, once per model load and way of
  // asking, while nothing runs: its first word then waits for the question
  // alone. Code does the same for its sessions.
  const primedChat = useRef<{ model: ModelInfo; keys: Set<string> } | null>(null);
  useEffect(() => {
    if (!model || studioMode || engineBusy || appMode !== "chat") return;
    if (primedChat.current?.model !== model) primedChat.current = { model, keys: new Set() };
    const { keys } = primedChat.current;
    // After a pause: the user's own prompt is typed a letter at a time.
    const wait = setTimeout(async () => {
      const opening = await chatOpening();
      // A document attached to a new chat is read ahead as well, while the
      // question about it is typed.
      const doc = conversationId === null ? chatDoc : null;
      const text = [opening, doc ? docPart(doc, model.nCtx, t("attachInstruction", { name: doc.name }), lang === "zh") : ""].filter(Boolean).join("\n\n");
      const key = JSON.stringify([text, askThinking]);
      if (keys.has(key) || !text) return;
      keys.add(key);
      void primeOpening(text, askThinking);
    }, 400);
    return () => clearTimeout(wait);
  }, [model, studioMode, engineBusy, appMode, askThinking, webDesign, settings.chatyPrompt, settings.systemPrompt, lang, chatDoc, conversationId]);

  /** Ask the model for a concise title for a freshly created conversation. */
  async function makeTitle(convId: string, firstMsg: string, pictures = 0) {
    if (!settings.autoTitle) return;
    try {
      let acc = "";
      let cut = false;
      await generate(
        {
          messages: [
            {
              role: "system",
              content:
                lang === "zh"
                  ? "请用一个不超过12个汉字的简短短语，概括下面这条消息的主题，作为对话标题。只输出标题本身，不要引号、标点、解释或思考过程。"
                  : "Summarize the topic of the following message as a short chat title (max ~5 words). Output only the title — no quotes, punctuation, explanation, or reasoning.",
            },
            {
              role: "user",
              content: `${titleRequest(firstMsg.slice(0, SIDE_INPUT_CHARS), pictures, lang)}${model?.thinkSwitch ? "\n/no_think" : ""}`,
            },
          ],
          // Generous budget: thinking-specialised models (Qwen3.6) reason even
          // with an empty <think/> pre-fill — give them room to finish and
          // still emit the title after the block closes.
          params: { temperature: 0.2, topP: 0.9, maxTokens: 512, think: noThinkFlag(), scratch: true },
        },
        (ev) => {
          if (ev.type === "token") acc += ev.text;
          if (ev.type === "done") cut = ev.stats.stopReason === "length";
        },
      );
      // A title is a few words: one cut off at the token limit was never
      // given — the model was still working it out (Inkling 2, thinking off,
      // counted characters in its text until the limit) — and the
      // conversation keeps the title its first message gave it.
      const title = cut ? "" : cleanTitle(acc);
      if (title) {
        await renameConversation(convId, title);
        await refreshConversations();
      }
    } catch (e) {
      console.error(e);
    }
  }

  // ----- Canvas (design studio) -----

  /** Pull a single-file HTML document out of model output (fenced or raw). */
  function extractHtml(text: string): string {
    const fences = [...text.matchAll(/```(?:html|htm)?\s*\n?([\s\S]*?)```/gi)].map((m) => m[1]);
    const fromFence = fences.find((c) => /<!doctype|<html/i.test(c)) ?? fences[0];
    let html = (fromFence ?? text).trim();
    const start = html.search(/<!doctype html|<html/i);
    if (start >= 0) {
      const end = html.toLowerCase().lastIndexOf("</html>");
      html = end >= 0 ? html.slice(start, end + 7) : html.slice(start);
    }
    return html.trim();
  }

  /** Stable disk key for a canvas session: SHA-256 of the ORIGINAL html the
   *  canvas was opened with (same key the in-memory map uses). */
  async function canvasKeyHash(html: string): Promise<string> {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(html));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  /** Open an HTML snippet (e.g. from a chat message) in the Canvas studio. */
  function openInCanvas(raw: string) {
    const html = extractHtml(raw) || raw.trim();
    if (!html) return;
    // What is being written goes to the canvas it was asked for in.
    if (canvasBusy && html !== canvasKey) return showNotice("warn", t("canvasBusyOther"));
    const prior = canvasSessions.current.get(html);
    if (prior) {
      setCanvasVersions(prior.versions);
      setCanvasIndex(prior.index);
    } else {
      setCanvasVersions([{ html, note: t("canvasInitial") }]);
      setCanvasIndex(0);
      // Memory miss ⇒ maybe a restart wiped the map: hydrate from disk. Only
      // apply if the user hasn't already iterated past the fresh v1 (their
      // new work wins over history).
      void canvasKeyHash(html)
        .then((h) => canvasSessionLoad(h))
        .then((s) => {
          if (!s) return;
          const saved = JSON.parse(s) as { versions: CanvasVersion[]; index: number };
          if (!saved.versions?.length || saved.versions.length < 2) return;
          canvasSessions.current.set(html, saved);
          setCanvasVersions((cur) => (cur.length <= 1 ? saved.versions : cur));
          setCanvasIndex((cur) => (cur === 0 ? Math.min(saved.index, saved.versions.length - 1) : cur));
        })
        .catch(() => {});
    }
    setCanvasKey(html);
    setCanvasAt(appMode);
    setCanvasOpen(true);
  }
  // One function for good: every code block in the conversation reads it, and
  // a new one each render drew them all again on each frame of a reply.
  const openInCanvasRef = useLive(openInCanvas);
  const openCanvas = useCallback((raw: string) => openInCanvasRef.current(raw), [openInCanvasRef]);
  // DEV hook: drive the full canvas stack from the console/harness without a
  // model round-trip (the console-pipeline hunt needed exactly this).
  if (import.meta.env.DEV) {
    (window as unknown as { __openCanvas?: (raw: string) => void }).__openCanvas = openInCanvas;
  }

  /** Parse `<<<<<<< SEARCH / ======= / >>>>>>> REPLACE` edit blocks. */
  function parseEdits(text: string): { search: string; replace: string }[] {
    const re =
      /<{5,}\s*SEARCH[^\n]*\r?\n([\s\S]*?)\r?\n={3,}[^\n]*\r?\n([\s\S]*?)\r?\n>{5,}\s*REPLACE/g;
    const out: { search: string; replace: string }[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) out.push({ search: m[1], replace: m[2] });
    return out;
  }

  /** Apply search/replace edits to `base`. Returns null if any search misses. */
  function applyEdits(base: string, edits: { search: string; replace: string }[]): string | null {
    let html = base;
    const norm = (s: string) => s.replace(/\r/g, "").replace(/[ \t]+$/gm, "");
    for (const e of edits) {
      if (!e.search) continue;
      if (html.includes(e.search)) {
        html = html.replace(e.search, e.replace);
        continue;
      }
      // Lenient: ignore CRs and trailing whitespace.
      const nHtml = norm(html);
      const nSearch = norm(e.search);
      if (nSearch && nHtml.includes(nSearch)) {
        html = nHtml.replace(nSearch, norm(e.replace));
        continue;
      }
      return null;
    }
    return html;
  }

  /** Generate a new Canvas version from the current one (an edit or a fix). */
  async function generateCanvasVersion(kind: "edit" | "fix", payload: string) {
    if (busy || canvasBusy) return;
    if (codeRunRef.current) {
      showNotice("warn", t("busyCode", { title: codeRunRef.current.title || t("cmUntitled") }));
      return;
    }
    if (!model) {
      showNotice("error", t("canvasNeedsModel"));
      return;
    }
    const base = canvasVersions[canvasIndex]?.html ?? "";
    const newIndex = canvasVersions.length;
    // Prefer a minimal search/replace patch (small output = fast), but allow the
    // model to return the full file instead — small local models rarely echo an
    // exact SEARCH block, so the full-HTML path is the reliable fallback.
    // Rewrite mode: the model streams the whole corrected document and the
    // system computes the live diff (buildScanView's full mode). No verbatim
    // SEARCH echoes required — the reliable path for smaller models.
    const sys =
      settings.canvasEditMode === "rewrite"
        ? lang === "zh"
          ? "你是一个网页设计助手，正在修改一个单文件 HTML 文档。\n请在一个 ```html 代码块里返回**完整修正后**的单文件 HTML(从 <!doctype html> 到 </html>,包含所有未改动的部分)。\n所有资源必须内联（禁止外部 CDN、字体或图片链接）；不要输出任何解释或思考。"
          : "You are a web-design assistant editing a single-file HTML document.\nReturn the COMPLETE corrected single-file HTML in one ```html code block (from <!doctype html> to </html>, including every unchanged part).\nKeep everything inline (no external CDNs, fonts or image URLs); output no explanation or reasoning."
        : lang === "zh"
          ? "你是一个网页设计助手，正在修改一个单文件 HTML 文档。\n优先用「查找/替换」补丁做最小改动（更快）：\n<<<<<<< SEARCH\n（从当前 HTML 原样复制、要被替换的片段）\n=======\n（替换后的新片段）\n>>>>>>> REPLACE\n可以输出多个这样的块，每个 SEARCH 必须与当前 HTML 完全一致。\n如果不方便用补丁，就直接在一个 ```html 代码块里返回**完整修正后**的单文件 HTML。\n所有资源必须内联（禁止外部 CDN、字体或图片链接）；不要输出任何解释或思考。"
          : "You are a web-design assistant editing a single-file HTML document.\nPrefer minimal search/replace patches for speed:\n<<<<<<< SEARCH\n(exact snippet copied verbatim from the current HTML)\n=======\n(the new snippet)\n>>>>>>> REPLACE\nYou may output several blocks; each SEARCH must match the current HTML exactly.\nIf a patch is awkward, instead return the COMPLETE corrected single-file HTML in one ```html code block.\nKeep everything inline (no external CDNs, fonts or image URLs); output no explanation or reasoning.";
    const how =
      settings.canvasEditMode === "rewrite"
        ? lang === "zh" ? "（返回完整修正后的 HTML）" : "(return the complete corrected HTML)"
        : lang === "zh" ? "（用查找/替换补丁，或返回完整 HTML）" : "(as a search/replace patch, or return the full HTML)";
    const user =
      kind === "edit"
        ? lang === "zh"
          ? `当前页面的完整 HTML：\n\`\`\`html\n${base}\n\`\`\`\n请实现以下修改${how}：${payload}`
          : `Current full HTML:\n\`\`\`html\n${base}\n\`\`\`\nApply this change ${how}: ${payload}`
        : lang === "zh"
          ? `当前页面的完整 HTML：\n\`\`\`html\n${base}\n\`\`\`\n${fixInstruction(payload, "zh", how)}`
          : `Current full HTML:\n\`\`\`html\n${base}\n\`\`\`\n${fixInstruction(payload, "en", how)}`;
    const note =
      `${t(kind === "edit" ? "canvasEdit" : "canvasFix")}${lang === "zh" ? "：" : ": "}${payload}`.slice(
        0,
        48,
      );
    setCanvasBusy(true);
    setBusy(true);
    canvasCancelRef.current = false;
    canvasStreamRef.current = { acc: "", timer: null };
    setCanvasStream("");
    // Visual context: a vision model also SEES the current page (a real
    // headless-browser screenshot) and its live console errors, so an edit
    // request isn't judged from the HTML source alone. Best-effort — a browser
    // failure degrades to the text-only path.
    let shotImages: string[] | undefined;
    let visualNote = "";
    if (model.visionReady && base.trim()) {
      try {
        const cap = await browserRenderHtml(base);
        shotImages = [cap.image];
        const con = cap.console;
        if (con && !/console is empty|控制台无输出/.test(con)) {
          visualNote =
            lang === "zh"
              ? `\n\n当前页面的浏览器控制台输出/报错:\n${con.slice(0, 1500)}`
              : `\n\nCurrent browser console output/errors:\n${con.slice(0, 1500)}`;
        }
      } catch (e) {
        console.error("canvas visual capture failed", e);
      }
    }
    const userText =
      `${user}${visualNote}` +
      (shotImages
        ? lang === "zh"
          ? "\n\n(上方附有当前页面的实际渲染截图,请据此判断视觉效果后再修改。)"
          : "\n\n(A screenshot of how the page currently renders is attached — judge the visual result from it before editing.)"
        : "") +
      (model?.thinkSwitch ? "\n/no_think" : "");
    try {
      let acc = "";
      await generate(
        {
          messages: [
            { role: "system", content: sys },
            { role: "user", content: userText, images: shotImages },
          ],
          params: { temperature: 0.4, topP: 0.9, maxTokens: 8192, think: noThinkFlag() },
        },
        (ev) => {
          if (ev.type === "token") {
            acc += ev.text;
            // Live-scan feed, throttled: the panel re-diffs on every update.
            const st = canvasStreamRef.current;
            st.acc = acc;
            if (st.timer === null) {
              st.timer = window.setTimeout(() => {
                st.timer = null;
                // A stale timer from a finished generation must never
                // resurrect the stream (the ref object is replaced per run).
                if (canvasStreamRef.current === st) setCanvasStream(st.acc);
              }, 150);
            }
          }
        },
      );
      // A deliberate stop discards the partial output quietly — no error
      // notice, no version.
      if (canvasCancelRef.current) return;
      // Prefer applying the patch; fall back to a full document if the model
      // returned one instead (or the patch didn't apply cleanly).
      const edits = parseEdits(acc);
      let html = edits.length ? applyEdits(base, edits) : null;
      if (!html) {
        // The model returned a full document (or the patch didn't apply) —
        // accept any complete single-file HTML.
        const full = extractHtml(acc);
        if (full && /<!doctype|<html/i.test(full)) html = full;
      }
      if (!html) {
        showNotice("error", t("canvasNoHtml"));
        return;
      }
      setCanvasVersions((vs) => [...vs, { html, note }]);
      setCanvasIndex(newIndex);
    } catch (e) {
      if (canvasCancelRef.current) return;
      console.error(e);
      showLoadError(e);
    } finally {
      const st = canvasStreamRef.current;
      if (st.timer !== null) window.clearTimeout(st.timer);
      st.timer = null;
      setCanvasStream(null);
      setCanvasBusy(false);
      setBusy(false);
    }
  }

  /** Rewrite the latest question into a standalone search query using context. */
  async function rewriteQuery(prior: UiMessage[], latest: string): Promise<string> {
    try {
      const recent = prior
        .slice(-6)
        .map((m) => `${m.role === "user" ? "用户" : "助手"}: ${stripThink(m.content).slice(0, 240)}`)
        .join("\n");
      let acc = "";
      let cut = false;
      await generate(
        {
          messages: [
            {
              role: "system",
              content:
                lang === "zh"
                  ? "根据下面的对话历史，把用户最新的问题改写成一个用于网页搜索的查询词：补全省略的指代和主体，使其能独立用于搜索。只输出查询词本身，不要解释、引号或思考过程。"
                  : "Using the conversation history, rewrite the user's latest question into a standalone web search query (resolve pronouns / omitted subjects). Output only the query — no explanation, quotes, or reasoning.",
            },
            {
              role: "user",
              content: `${recent}\n\n最新问题：${latest.slice(0, SIDE_INPUT_CHARS)}${model?.thinkSwitch ? "\n/no_think" : ""}`,
            },
          ],
          params: { temperature: 0.2, topP: 0.9, maxTokens: 512, think: noThinkFlag(), scratch: true },
        },
        (ev) => {
          if (ev.type === "token") acc += ev.text;
          if (ev.type === "done") cut = ev.stats.stopReason === "length";
        },
      );
      // As a title: a query cut off at the token limit was never given.
      return (cut ? "" : cleanQuery(acc)) || latest;
    } catch {
      return latest;
    }
  }

  /** Something finished: a system notification, when Chaty is not in front
   *  and the setting is on (Settings → General). */
  function tellDone(target: NotifyTarget, title: string, body: string) {
    if (!settingsRef.current.notifyDone) return;
    void notifyDone(title, body, target);
  }

  /** The notice on screen goes in `ms`. */
  function leaveNotice(ms: number) {
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), ms);
  }

  function showNotice(kind: "info" | "warn" | "error", text: string) {
    setNotice({ kind, text });
    // Long enough to read: a load failure that explains itself runs to a few
    // lines, and nine seconds took it away mid-sentence.
    const base = kind === "error" ? 9000 : 6000;
    leaveNotice(Math.min(25000, base + Math.max(0, text.length - 120) * 45));
  }

  /** Open the models folder + a hint that drop-ins appear on picker reopen —
   *  first-time users read "open folder" as a file picker (issue #1). */
  function openModelsFolder() {
    openModelsDir()
      .then(() => showNotice("warn", t("modelsDirHintToast")))
      .catch(console.error);
  }

  /** Surface a non-fatal load warning (e.g. GPU offload reduced to fit memory). */
  function noticeForLoad(info: ModelInfo) {
    if (info.warning === "gpu-oom") {
      showNotice(
        "warn",
        info.gpuLayers > 0
          ? t("oomPartial", { a: info.gpuLayers, b: info.nLayer ?? "?" })
          : t("oomCpu"),
      );
    } else if (info.warning === "mmproj-failed") {
      showNotice("warn", t("mmprojFailed"));
    } else if (info.warning === "ctx-clamped" && info.nCtx) {
      showNotice("warn", t("ctxClamped", { n: info.nCtx }));
    } else if (info.warning === "gpu-crash-cpu") {
      showNotice("warn", t("gpuCrashCpu"));
    } else if (info.warning === "gpu-crash-capped") {
      showNotice("warn", t("gpuCrashCapped", { a: info.gpuLayers, b: info.nLayer ?? "?" }));
    } else if (info.warning === "conversion-suspect") {
      showNotice("warn", t("conversionSuspect"));
    } else if (info.warning === "vision-config-missing") {
      showNotice("warn", t("visionConfigMissing"));
    } else if (info.warning === "image-gpu-crash-cpu") {
      showNotice("warn", t("imgGpuCrashCpu"));
    } else if (info.warning === "music-gpu-crash-cpu") {
      showNotice("warn", t("musGpuCrashCpu"));
    }
  }

  /** Turn a model-load failure into a friendly toast (OOM gets a clear hint). */
  function showLoadError(e: unknown) {
    const msg = typeof e === "string" ? e : ((e as Error)?.message ?? String(e));
    // Stopped by the user: nothing went wrong.
    if (msg === LOAD_CANCELLED) return;
    if (/out of memory|内存不足|allocate|insufficient memory/i.test(msg)) {
      showNotice("error", t("oomFail"));
    } else {
      // 220 characters cut the reason off: a Windows path alone is half of
      // that, and the reason — what to do about it — comes after the path.
      showNotice("error", msg.slice(0, 600));
    }
  }

  async function applyUpdate() {
    if (!update?.url || updating) return;
    await startUpdateDownload(update.url); // downloads + launches installer, then app exits
  }

  async function refreshModels() {
    try {
      setAvailableModels(await listModels());
    } catch (e) {
      console.error(e);
    }
    // Which other models still hold the cache of the conversation (or Code
    // session) in view: the menu says so beside them.
    const tag = appMode === "code" ? codeSessionInViewNow() : conversationId ?? "";
    try {
      const kept = tag ? await keptCaches() : [];
      setKeptHere(new Map(kept.filter((k) => k.tag === tag).map((k) => [k.model, k.at])));
    } catch {
      setKeptHere(new Map());
    }
  }

  /** Hot-swap to another already-discovered model. An image model that is
   *  still missing a companion file (VAE, text encoder) opens the dialog that
   *  fetches it instead of failing to load. */
  /** Nothing is using the model, so it may be let go of or replaced; when
   *  something is — a reply, a Code turn — say so and leave it. */
  function modelFree(): boolean {
    if (loadingModel) return false;
    if (busy || codeRunRef.current) {
      showNotice("warn", t("busyModel"));
      return false;
    }
    return true;
  }

  async function switchModel(path: string) {
    setShowModelMenu(false);
    // A load already running is the one case the old guard missed: the menu
    // stayed open to a second pick, and the backend releases the engine lock
    // the moment it takes the old model, so both loads went resident at once.
    if (model?.path === path || !modelFree()) return;
    const kind = availableModels.find((m) => m.path === path)?.kind;
    if (kind === "image") {
      const probe = await imageModelProbe(path, settings.imgComponents[path]).catch(() => null);
      if (probe && probe.missing.length > 0) {
        setCompFor({ path: probe.path, loadAfter: true });
        return;
      }
    }
    if (kind === "music") {
      // A music model lacking a part (its VAE, a config) offers to fetch it
      // rather than failing to load.
      const probe = await musicModelProbe(path).catch(() => null);
      if (probe && (probe.missing.length > 0 || !probe.supported)) {
        setMusicCompFor({ path: probe.path, loadAfter: true });
        return;
      }
    }
    await loadPath(path);
  }

  /** Load `path` as the active model, whatever kind it is. */
  async function loadPath(path: string) {
    if (!modelFree()) return;
    setLoadTarget({ name: availableModels.find((m) => m.path === path)?.name ?? modelNameOf(path), kind: "load" });
    setLoadingModel(true);
    try {
      const info = await loadModel(path, settings.gpuLayers, settings.contextLength || undefined, settings.speculative, onLoadProgress, imageLoadOptions(settings, path), musicLoadOptions(settings));
      setLoadedWith({ sig: loadSig(settings, path), imagePath: path });
      // A different tokenizer charges differently — start the ratio over.
      resetCalibration();
      setModel(info);
      localSave(LAST_MODEL_KEY, info.path);
      noticeForLoad(info);
    } catch (e) {
      console.error(e);
      showLoadError(e);
      // The old model went as the load began: what is loaded now is the
      // backend's to say — none, after a cancel or most failures.
      void getModel().then(setModel).catch(() => {});
    } finally {
      setLoadingModel(false);
      setLoadProgress(null);
    }
  }

  /** Reload the current model so settings (context length, GPU layers) take effect. */
  async function reloadModel() {
    if (!model || !modelFree()) return;
    setLoadTarget({ name: model.name, kind: "reload" });
    setLoadingModel(true);
    try {
      const info = await loadModel(model.path, settings.gpuLayers, settings.contextLength || undefined, settings.speculative, onLoadProgress, imageLoadOptions(settings, model.path), musicLoadOptions(settings));
      setLoadedWith({ sig: loadSig(settings, model.path), imagePath: model.path });
      // A different tokenizer charges differently — start the ratio over.
      resetCalibration();
      setModel(info);
      noticeForLoad(info);
    } catch (e) {
      console.error(e);
      showLoadError(e);
      // The old model went as the load began: what is loaded now is the
      // backend's to say — none, after a cancel or most failures.
      void getModel().then(setModel).catch(() => {});
    } finally {
      setLoadingModel(false);
      setLoadProgress(null);
    }
  }

  /** Unload the active model and return Chaty to the empty state. */
  async function handleEject() {
    setShowModelMenu(false);
    if (!model || !modelFree()) return;
    setLoadTarget({ name: model.name, kind: "eject" });
    setLoadingModel(true);
    try {
      await ejectModel();
      setModel(null);
      localStorage.removeItem(LAST_MODEL_KEY);
    } catch (e) {
      console.error(e);
      showLoadError(e);
      // The old model went as the load began: what is loaded now is the
      // backend's to say — none, after a cancel or most failures.
      void getModel().then(setModel).catch(() => {});
    } finally {
      setLoadingModel(false);
      setLoadProgress(null);
    }
  }

  /** Permanently delete a model file from disk (after a confirm). */
  async function handleDeleteModel(m: ModelEntry) {
    if (busy || loadingModel) return;
    if (
      !(await confirm({
        message: t("confirmDeleteModel", { name: m.name }),
        title: t("deleteModelFile"),
        confirmLabel: t("confirmDelete"),
        danger: true,
      }))
    ) {
      return;
    }
    try {
      await deleteModelFile(m.path);
      await refreshModels();
    } catch (e) {
      console.error(e);
      showNotice("error", typeof e === "string" ? e : ((e as Error)?.message ?? String(e)));
    }
  }

  // One folder per model is the canonical layout for BOTH formats (GGUF
  // main+mmproj, MLX config+safetensors) — the backend resolves whichever
  // the folder contains.
  async function handleLoadFolder() {
    setShowModelMenu(false);
    if (!modelFree()) return;
    try {
      const path = await pickModelFolder();
      if (!path) return;
      // A folder holding an image model that still lacks a companion file:
      // offer to fetch it rather than failing the load.
      const found = await imageModelProbe(path).catch(() => null);
      const probe = found
        ? ((await imageModelProbe(found.path, settings.imgComponents[found.path]).catch(() => null)) ?? found)
        : null;
      if (probe && probe.missing.length > 0) {
        setCompFor({ path: probe.path, loadAfter: true });
        void refreshModels();
        return;
      }
      const musicProbe = probe ? null : await musicModelProbe(path).catch(() => null);
      if (musicProbe && (musicProbe.missing.length > 0 || !musicProbe.supported)) {
        setMusicCompFor({ path: musicProbe.path, loadAfter: true });
        void refreshModels();
        return;
      }
      setLoadTarget({ name: modelNameOf(path), kind: "load" });
      setLoadingModel(true);
      const info = await loadModel(path, settings.gpuLayers, settings.contextLength || undefined, settings.speculative, onLoadProgress, imageLoadOptions(settings, probe?.path ?? path), musicLoadOptions(settings));
      setLoadedWith({ sig: loadSig(settings, probe?.path ?? path), imagePath: probe?.path ?? path });
      // A different tokenizer charges differently — start the ratio over.
      resetCalibration();
      setModel(info);
      localSave(LAST_MODEL_KEY, info.path);
      noticeForLoad(info);
      void refreshModels();
    } catch (e) {
      console.error(e);
      showLoadError(e);
      // The old model went as the load began: what is loaded now is the
      // backend's to say — none, after a cancel or most failures.
      void getModel().then(setModel).catch(() => {});
    } finally {
      setLoadingModel(false);
      setLoadProgress(null);
    }
  }

  /** What was typed and not sent, per conversation ("" = a new chat). One
   *  box for all of them carried a half-written message into whichever chat
   *  was opened next, and lost it for the one it was meant for. */
  const draftsRef = useRef(new Map<string, { text: string; doc: Attachment | null; beside?: Attachment | null }>());
  /** What each conversation's document was when last kept with it. */
  const docKept = useRef(new Map<string, string>());
  /** `kept`: the document kept with the conversation gone to, for one not
   *  opened since the start. What is taken out of the map stays in the box
   *  alone: a message sent from it came back in the next new chat. */
  function swapDraft(to: string | null, kept: Attachment | null = null) {
    draftsRef.current.set(conversationId ?? "", { text: input, doc: attachment, beside: docBeside });
    const draft = draftsRef.current.get(to ?? "");
    draftsRef.current.delete(to ?? "");
    setInput(draft?.text ?? "");
    setAttachment(draft ? draft.doc : kept);
    setDocBeside(draft?.beside ?? null);
    setAttachError("");
  }

  /** Keep it with a conversation, unless it already is. */
  function keepDocWith(convId: string) {
    const json = keepDoc(chatDoc);
    if (!json || docKept.current.get(convId) === json) return;
    docKept.current.set(convId, json);
    conversationDocSet(convId, json).catch((e) => console.error(e));
  }

  /** Attach `a` in place of what is there — beside it, where it is a picture
   *  and what is there a document. */
  function attach(a: Attachment | null) {
    const picture = a !== null && !a.text.trim();
    setDocBeside(picture ? chatDoc : null);
    setAttachment(a);
  }

  /** Take an attachment away: a picture alone, a document for the whole
   *  conversation too. */
  function dropAttachment(a: Attachment) {
    if (a !== chatDoc) {
      setAttachment(docBeside);
      setDocBeside(null);
      return;
    }
    if (a === docBeside) setDocBeside(null);
    else setAttachment(null);
    if (conversationId && docKept.current.get(conversationId)) {
      docKept.current.delete(conversationId);
      conversationDocSet(conversationId, "").catch((e) => console.error(e));
    }
  }

  function handleNewChat() {
    if (busy && !chatRunRef.current) return;
    showChat();
    if (imageMode) {
      studio.startNew();
      return;
    }
    if (musicMode) {
      music.startNew();
      return;
    }
    if (conversationId !== null) swapDraft(null);
    else {
      attach(null);
      setAttachError("");
    }
    keepReadingPlace();
    setConversationId(null);
    setMessages([]);
    setStats(null);
    setLiveStats(null);
  }

  /** The open chat as a page of its own: what is on screen — the replies as
   *  they are drawn, code coloured, formulas, diagrams — with the app's
   *  styles and theme, and none of its buttons. Opens in any browser.
   *
   *  For a PDF the same page, to be printed in a hidden window of the app's
   *  own (pdfexport.rs): the app's fonts come along by address, code wraps
   *  where the screen would scroll it (paper does not scroll), blocks keep
   *  together across a page where they fit on one, and the page itself is
   *  left unpainted — the theme's background is laid under each whole page
   *  afterwards, margins and all. */
  async function conversationPage(pdf: boolean): Promise<{ html: string; title: string; safe: string; background: [number, number, number] } | null> {
    const src = scrollRef.current;
    if (!src || !messages.length) return null;
    const conv = conversations.find((c) => c.id === conversationId);
    const title = conv?.title ?? "Chaty";
    const body = src.cloneNode(true) as HTMLElement;
    // What is for using the app, not for reading the chat.
    body
      .querySelectorAll(
        "button, .msg-actions, .user-actions, .stats, .think, .code-actions, .mermaid-actions, .table-actions, .page-card, .jump-bottom, .searching-hint, .cursor, .flags, iframe",
      )
      .forEach((n) => n.remove());
    // Code folded in the app is whole on the page.
    body.querySelectorAll(".code-fold-body").forEach((n) => (n.className = "code-fold-body"));
    body.querySelectorAll(".code-fold-toggle").forEach((n) => n.remove());
    // The app's styles as written. Read back rule by rule they lose a
    // shorthand given with var() and then overridden in part — the user
    // bubble came out with square corners.
    let css = "";
    for (const sheet of Array.from(document.styleSheets)) {
      if (sheet.disabled) continue;
      let text: string | null = null;
      const node = sheet.ownerNode;
      if (node instanceof HTMLStyleElement) text = node.textContent ?? "";
      else if (sheet.href) {
        try {
          const r = await fetch(sheet.href);
          if (r.ok) text = await r.text();
        } catch {
          // read rule by rule below
        }
      }
      if (text === null) {
        try {
          text = Array.from(sheet.cssRules, (r) => r.cssText).join("\n");
        } catch {
          continue; // a sheet from elsewhere
        }
      }
      const base = sheet.href ?? document.baseURI;
      // A page saved to disk opens elsewhere, where the app's fonts are not:
      // its stacks fall back to the system's. The PDF is printed here, so
      // they come, by addresses that resolve from its page.
      text = pdf
        ? text.replace(/url\((['"]?)([^'")]+)\1\)/g, (m, _q, u: string) => (u.startsWith("data:") ? m : `url("${new URL(u, base).href}")`))
        : text.replace(/@font-face\s*\{[^}]*\}/g, "");
      const media = sheet.media.mediaText;
      css += media && media !== "all" ? `@media ${media} {\n${text}\n}\n` : `${text}\n`;
    }
    const root = document.documentElement;
    // The theme, the answer size, the code palette's background (set inline
    // by applyCodeTheme): all of the root's own, as the app has them.
    const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
    // A theme that follows the system is the one showing now: printed, the
    // system's appearance reads as light (a dark chat printed dark text on
    // its dark background), and a page opened on another computer would
    // follow that one's.
    const shown = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    const rootAttrs = Array.from(root.attributes)
      .filter((a) => a.name !== "lang")
      .map((a) => ` ${a.name}="${esc(a.name === "data-theme" && a.value === "system" ? shown : a.value)}"`)
      .join("");
    // The colour under the chat, as the page paints it.
    const probe = document.createElement("div");
    probe.style.background = "var(--bg)";
    document.body.appendChild(probe);
    const bg = getComputedStyle(probe).backgroundColor.match(/[\d.]+/g)?.slice(0, 3).map((n) => Math.round(Number(n))) ?? [255, 255, 255];
    probe.remove();
    const when = new Date().toLocaleString(lang === "zh" ? "zh-CN" : lang === "pt" ? "pt-BR" : "en-US", { dateStyle: "long", timeStyle: "short" });
    // Flex items are not split across pages (WebKit keeps one whole, a
    // reply longer than a page was cut off): the chat's flex rows are
    // blocks on paper, aligned as they are on screen.
    const pdfCss = `
*, *::before, *::after { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
html, body, .export-page, .export-page .chat { background: transparent !important; }
.export-page { max-width: none; padding: 0; }
.export-page pre, .export-page pre code { white-space: pre-wrap !important; overflow-wrap: anywhere; }
.export-page pre, .export-page table, .export-page .table-wrap, .export-page .katex-display { overflow: visible !important; }
.export-page table { display: table; }
.export-page td, .export-page th { overflow-wrap: anywhere; }
.export-page img, .export-page svg { max-width: 100%; }
.export-page .code-block, .export-page .mermaid-wrap, .export-page img, .export-page .katex-display, .export-page tr, .export-page blockquote, .export-page .msg.user { break-inside: avoid; }
.export-page h1, .export-page h2, .export-page h3, .export-page h4, .export-page .codeblock-head { break-after: avoid; }
.export-page p, .export-page li { orphans: 2; widows: 2; }
.export-page .msg { display: block; padding: 0; max-width: none; }
.export-page .msg.user > * { margin-left: auto; width: fit-content; }
.export-page .msg-foot { display: block; }
.export-page .msg-model { display: block; width: fit-content; margin-left: auto; }`;
    // The print window waits for this before printing: the fonts and every
    // picture loaded (or given up on), and a turn to lay them out. Every face
    // is asked for, not only those layout has reached: WebKit leaves text
    // undrawn while its font loads, and a print begun then had no words.
    const ready = `<script>
(async () => {
  void document.body.offsetHeight;
  const faces = Array.from(document.fonts, (f) => f.load().catch(() => null));
  const pics = Array.from(document.images).map((i) => (i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; })));
  await Promise.race([Promise.all([...faces, ...pics]).then(() => document.fonts.ready), new Promise((r) => setTimeout(r, 10000))]);
  await new Promise((r) => setTimeout(r, 60));
  document.title = "chaty-pdf-ready";
})();
<\/script>`;
    const html = `<!DOCTYPE html>
<html lang="${lang === "zh" ? "zh-CN" : lang}"${rootAttrs}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
${pdf ? "" : `<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@${KATEX_VERSION}/dist/katex.min.css">\n`}<style>${css}
html, body { position: static; inset: auto; height: auto; overflow: visible; background: var(--bg); }
body { margin: 0; }
.export-page *, .export-page *::before, .export-page *::after { animation: none !important; transition: none !important; }
.export-page .msg-model { opacity: 1; }
.export-page { max-width: 860px; margin: 0 auto; padding: 48px 28px 72px; }
.export-page > header { margin-bottom: 28px; padding-bottom: 16px; border-bottom: 1px solid var(--border); }
.export-page > header h1 { margin: 0 0 6px; font-family: var(--font-display); font-size: 28px; color: var(--text); }
.export-page > header p { margin: 0; font-family: var(--font-body); font-size: 13px; color: var(--faint); }
.export-page .chat { overflow: visible !important; height: auto !important; padding: 0 !important; }
.export-page .katex { cursor: auto; }
.export-page .katex:hover { background: none; }${pdf ? pdfCss : ""}
</style>
</head>
<body>
<div class="export-page">
<header><h1>${esc(title)}</h1><p>${esc(when)} · Chaty</p></header>
${body.outerHTML}
</div>
${pdf ? ready : ""}
</body>
</html>`;
    const safe = title.replace(/[\\/:*?"<>|\n]+/g, "_").slice(0, 60) || "chat";
    return { html, title, safe, background: [bg[0] ?? 255, bg[1] ?? 255, bg[2] ?? 255] };
  }

  async function exportConversationPage() {
    setShowExport(false);
    const page = await conversationPage(false);
    if (!page) return;
    try {
      await exportHtmlFile(`${page.safe}.html`, page.html);
    } catch (e) {
      console.error(e);
      showNotice("error", t("exportFailed"));
    }
  }

  async function exportConversationPdf() {
    setShowExport(false);
    const page = await conversationPage(true);
    if (!page) return;
    try {
      await exportPdfFile(`${page.safe}.pdf`, page.html, page.title, page.background);
    } catch (e) {
      console.error(e);
      showNotice("error", typeof e === "string" && e ? e : t("exportFailed"));
    }
  }

  function exportConversation(fmt: "md" | "json") {
    setShowExport(false);
    const list = messages.filter((m) => m.content.trim());
    if (list.length === 0) return;
    const conv = conversations.find((c) => c.id === conversationId);
    const title = conv?.title ?? "chat";
    const safe = title.replace(/[\\/:*?"<>|\n]+/g, "_").slice(0, 60) || "chat";
    const userL = lang === "zh" ? "用户" : lang === "pt" ? "Você" : "You";
    const asstL = lang === "zh" ? "助手" : lang === "pt" ? "Assistente" : "Assistant";
    let content: string;
    if (fmt === "json") {
      content = JSON.stringify(
        {
          title,
          exportedAt: new Date().toISOString(),
          // Each reply with the model that wrote it: a conversation can
          // pass through several, so there is no one model of the whole
          // (the one loaded at export time wrote none of it, perhaps).
          messages: list.map((m) => ({ role: m.role, content: m.content, ...(m.model ? { model: m.model } : {}) })),
        },
        null,
        2,
      );
    } else {
      const lines = [`# ${title}`, ""];
      for (const m of list) {
        lines.push(`## ${m.role === "user" ? userL : m.model ? `${asstL} · ${m.model}` : asstL}`, "", stripThink(m.content).trim(), "");
      }
      content = lines.join("\n");
    }
    void exportTextFile(`${safe}.${fmt}`, content, fmt).catch((e) => {
      console.error(e);
      showNotice("error", t("exportFailed"));
    });
  }

  async function loadAttachmentPath(path: string) {
    setAttachError("");
    // Vision-ready model + image file → attach the pixels themselves (the
    // model sees the image); otherwise images fall back to the OCR text path.
    if (model?.visionReady && isVisionImagePath(path)) {
      attachSeq.current++;
      setAttaching(null);
      attach({ name: attachmentName(path), kind: "vision", text: "", chars: 0, truncated: false, path });
      return;
    }
    const mine = ++attachSeq.current;
    const home = conversationId ?? "";
    let doc: Attachment | null = null;
    let failed = "";
    try {
      setAttaching({ name: attachmentName(path), home });
      const att = await readAttachment(path);
      // A scan is its pages, and there is nobody here to look at them.
      if (att.kind === "scan" && !model?.visionReady) failed = t("attachScanBlind");
      else doc = { ...att, name: attachmentName(att.name) };
    } catch (e) {
      failed = typeof e === "string" ? e : t("readAttachFailed");
    }
    // Taken away, or another file picked, before it was read.
    if (mine !== attachSeq.current) return;
    setAttaching(null);
    if (home !== (shownConvRef.current ?? "")) {
      // The user is in another conversation by now: it waits in its own.
      if (doc) draftsRef.current.set(home, { text: draftsRef.current.get(home)?.text ?? "", doc });
      return;
    }
    // What did not come leaves what was there.
    if (doc) attach(doc);
    setAttachError(failed);
  }

  /** The words sent while their document was being read. */
  const sendOnceRead = useRef<string | null>(null);
  useEffect(() => {
    if (attaching) return;
    const said = sendOnceRead.current;
    sendOnceRead.current = null;
    if (said !== null && said === input && !attachError) void handleSend();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attaching]);
  /** The file read now is for the conversation on screen. */
  const attachingHere = attaching !== null && attaching.home === (conversationId ?? "");
  /** How much of the document the model loaded can take. */
  const docShown = useMemo(() => {
    if (!chatDoc || !model) return null;
    const chars = fitDoc(chatDoc, model.nCtx).length;
    return chars < chatDoc.text.length || chatDoc.truncated ? chars : null;
  }, [chatDoc, model]);
  /** What a chip says of its file, beside the name. */
  const attachMeta = (a: Attachment) => {
    if (a.kind === "vision") return t("visionAttach");
    if (a.kind === "scan") {
      const n = fitPages(a, model?.nCtx).length;
      const m = a.pages ?? n;
      return n < m ? t("attachScanPart", { n, m }) : t("attachScan", { n });
    }
    return t("charsLabel", { n: a.chars.toLocaleString() }) + (docShown !== null ? t("attachCut", { n: docShown.toLocaleString() }) : "");
  };

  async function handleAttach() {
    const path = await pickAttachmentFile(t("docFilter"));
    if (!path) return;
    await loadAttachmentPath(path);
  }

  /** A file dropped on the window, or pasted into an input, goes to what is in
   *  front: the image or music studio, Code mode's input — dropped there it
   *  used to land on the chat's, out of sight — or the chat's. */
  const attachDropped = useRef<(path: string, more: number) => boolean>(() => false);
  /** Attach a dropped file; whether the next of several may follow (only
   *  Code mode holds more than one). */
  attachDropped.current = (path: string, more: number) => {
    if (imageDropRef.current) imageDropRef.current(path);
    else if (appMode === "code" && codeActions.current) {
      // To the message box, which is where it is seen.
      leavePage();
      codeActions.current.attachPath(path);
      return true;
    } else {
      if (panelRunRef.current) showNotice("info", t("attachBehind"));
      else showChat();
      void loadAttachmentPath(path);
      if (more > 0) showNotice("info", t("attachOnlyOne", { n: more }));
    }
    return false;
  };

  /** Which conversation the user last asked for — two reads can come back in
   *  either order, and the slower first pick used to land on top of the second. */
  const openSeq = useRef(0);
  async function openConversation(id: string) {
    // A reply being written does not hold the sidebar — the canvas's or a
    // panel's run still does.
    if (busy && !chatRunRef.current) return;
    if (id === conversationId) return showChat();
    // Opened from a search: shown at the first place it matched.
    if (convQuery.trim().length >= 2) findJumpRef.current = id;
    keepReadingPlace();
    const mine = ++openSeq.current;
    try {
      // The last reply's numbers come back with the conversation — its context
      // ring included, after a restart too, whichever model is loaded now —
      // until its next reply replaces them.
      const [stored, kept, versions, doc] = await Promise.all([
        getMessages(id),
        sessionStatsGet("chat", id).catch(() => ""),
        conversationBranchesGet(id).catch(() => ""),
        conversationDocGet(id).catch(() => ""),
      ]);
      if (mine !== openSeq.current) return;
      let rows: UiMessage[] = stored.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        images: m.images,
        sources: m.sources?.length ? m.sources : undefined,
        model: m.model || undefined,
        modelContent: m.modelContent || undefined,
      }));
      // Back to the conversation whose reply is still being written: it is
      // not saved yet (or the saved one is the reply it replaces) — the bubble
      // goes back as it stands, and the rest of the reply comes into it.
      const run = chatRunRef.current;
      if (run && run.convId === id) {
        const live: UiMessage = {
          id: run.asstId,
          role: "assistant",
          content: run.acc.text,
          sources: run.sources.length ? run.sources : undefined,
          model: run.model,
        };
        rows = rows.some((m) => m.id === run.asstId)
          ? rows.map((m) => (m.id === run.asstId ? { ...m, ...live } : m))
          : [...rows, live];
      }
      // Not before it is read: the one there was came up for a moment.
      showChat();
      setMessages(rows);
      setBranchState({ conv: id, b: parseBranches(versions) });
      if (doc) docKept.current.set(id, doc);
      swapDraft(id, keptDoc(doc));
      setConversationId(id);
      let last: (GenStats & { nCtx?: number }) | null = null;
      try {
        last = kept ? (JSON.parse(kept) as GenStats & { nCtx?: number }) : null;
      } catch {
        last = null;
      }
      setStats(last ? { ...last, restored: true } : null);
      setLiveStats(null);
    } catch (e) {
      console.error(e);
    }
  }

  async function handleDelete(id: string) {
    if (
      !(await confirm({
        message: t("confirmDeleteConv"),
        title: t("deleteConv"),
        confirmLabel: t("confirmDelete"),
        danger: true,
      }))
    ) {
      return;
    }
    try {
      await removeConversation(id);
      await refreshConversations();
    } catch (e) {
      console.error(e);
    }
  }

  /** Delete the conversations ticked in the sidebar, after one confirmation
   *  (issue #20: they went one × and one dialog at a time). */
  async function handleDeleteSelected() {
    const ids = convSel.picked();
    if (ids.length === 0) return;
    if (
      !(await confirm({
        message: t("confirmDeleteConvs", { n: ids.length }),
        title: t("deleteConvs"),
        confirmLabel: t("confirmDelete"),
        danger: true,
      }))
    ) {
      return;
    }
    for (const id of ids) {
      try {
        await removeConversation(id);
      } catch (e) {
        console.error(e);
      }
    }
    convSel.exit();
    await refreshConversations();
  }

  /** Delete one conversation, and reset the chat area when it is the one on
   *  screen. No confirmation: the callers ask. */
  async function removeConversation(id: string) {
    {
      // Deleting the conversation you're viewing must also clear the chat area —
      // even mid-generation. handleNewChat's busy-guard exists for the "+ New
      // chat" button (don't silently abandon a running reply via the button); a
      // destructive delete should always reset, so cancel any in-flight reply
      // and reset the view inline rather than going through that guard.
      const isCurrent = id === conversationId;
      // The reply may be being written for it while another is on screen.
      const isRun = chatRunRef.current?.convId === id;
      // Only a *chat* stream is ours to cancel here; busy from Deep Research /
      // Podcast (streamingId is null) must not be force-unlocked by a delete.
      const wasStreaming = (isCurrent && streamingId != null) || isRun;
      if (wasStreaming) goneConvs.current.add(id);
      if ((isCurrent || isRun) && turnStopRef.current) {
        // The turn may still be searching, with the generation yet to start:
        // cancelling the engine alone left the workflow running and a reply
        // being produced for a conversation that is gone.
        turnStopRef.current.stopped = true;
        turnStopRef.current.wake();
      }
      if (wasStreaming) {
        try {
          await cancelGeneration();
        } catch (err) {
          console.error(err);
        }
      }
      await deleteConversation(id);
      setChatUnseen((u) => (u === id ? null : u));
      compacted.current.delete(id);
      lastPromptTokens.current.delete(id);
      draftsRef.current.delete(id);
      docKept.current.delete(id);
      if (isCurrent) {
        setConversationId(null);
        setMessages([]);
        setStats(null);
        setLiveStats(null);
        attach(null);
        setAttachError("");
        if (wasStreaming) {
          setStreamingId(null);
          setBusy(false);
        }
      }
    }
  }

  /** Toggle a conversation's pinned state (pinned ones float to the top). */
  async function handleTogglePin(c: Conversation) {
    try {
      await setConversationPinned(c.id, !c.pinned);
      await refreshConversations();
    } catch (e) {
      console.error(e);
    }
  }

  function startRename(c: Conversation) {
    setRenamingId(c.id);
    setRenameDraft(c.title);
  }

  async function commitRename() {
    const id = renamingId;
    const title = renameDraft.trim();
    setRenamingId(null);
    if (!id || !title) return;
    try {
      await renameConversation(id, title);
      await refreshConversations();
    } catch (e) {
      console.error(e);
    }
  }

  /** Fork a new conversation from the messages up to (and including) `index`. */
  async function handleFork(index: number) {
    if (busy && !chatRunRef.current) return;
    const slice = messages.slice(0, index + 1).filter((m) => m.content.trim());
    if (slice.length === 0) return;
    const newId = uid();
    const parent = conversations.find((c) => c.id === conversationId);
    const firstUser = slice.find((m) => m.role === "user");
    const title = parent?.title ?? convTitle(firstUser?.content ?? "", t("newChat"));
    try {
      await saveConversation(newId, title, model?.path ?? null);
      const copied: UiMessage[] = [];
      for (const m of slice) {
        const id = uid();
        await saveMessage(id, newId, m.role, m.content, m.images, m.sources, m.model);
        if (m.modelContent) await messageModelContentSet(id, m.modelContent);
        copied.push({ id, role: m.role, content: m.content, images: m.images, sources: m.sources, model: m.model, modelContent: m.modelContent });
      }
      keepDocWith(newId);
      setConversationId(newId);
      setMessages(copied);
      setStats(null);
      setLiveStats(null);
      await refreshConversations();
    } catch (e) {
      reportChatSaveFailure(newId, e);
    }
  }

  /** When a conversation nears the model's context window, summarise the older
   *  turns into one note and keep only the recent tail verbatim. Returns `null`
   *  when there's still plenty of room (the common case). Non-destructive: the
   *  stored/displayed messages are never touched — only the prompt we send. */
  async function composeContext<T extends { role: Role; content: string }>(
    msgs: T[],
    convId: string,
    /** Tokens the document of the conversation takes, which is in every
     *  prompt besides these. */
    docTaken: number,
  ): Promise<{ summary: string; tail: T[] } | null> {
    const nCtx = model?.nCtx ?? 0;
    if (!nCtx || msgs.length < 6) return null;

    // Room for the answer + chat markup — the same rule code mode compacts by,
    // so a conversation does not compact at two different places depending on
    // which screen it is on.
    const limit = contextLimit(nCtx, settings.limitTokens ? settings.maxTokens : undefined);
    const budget = Math.max(1024, limit - docTaken);
    // Attached pictures are context too — see IMAGE_TOKENS. Counting only the
    // text let a conversation carrying screenshots call itself comfortable while
    // it was already past the window.
    const total = messageTokens(msgs);
    const cost = (m: { content: string; images?: string[] }) =>
      messageTokens([m]);

    // A summary already written for this conversation stands until the tail
    // outgrows the room it left. Re-deriving it every turn produced a DIFFERENT
    // wording every turn, and since the summary rides in the system message —
    // the very first tokens of the prompt — the engine could not match a single
    // token of what it had already computed. Measured on Gemma-4 26B: 99% of
    // the window reused before compaction started, 0% on every turn after,
    // plus a whole extra generation per turn to write the summary again. Code
    // mode learned this one already (compactMessages compacts in place, down
    // to a target well under the limit); this is chat mode's half of it.
    // Ground truth outranks the estimate. While the summary stands the tail
    // grows, and whether it still fits is judged by a token estimate — which
    // reads 1:1 until the first reply calibrates it, and can read a
    // reasoning-heavy conversation at a fraction of its real cost. When that
    // estimate is wrong in the optimistic direction the conversation walks off
    // the end of the window: measured on Qwen3.8 27B with the estimator
    // uncalibrated, the tail was judged to fit for six turns running while the
    // engine answered every one of them with "context" and generated nothing.
    // What the engine charged last turn is not a guess, so a prompt that was
    // already over the budget retires the summary and forces a fresh, smaller
    // one — whatever the estimate thinks.
    const charged = lastPromptTokens.current.get(convId) ?? 0;
    if (charged > Math.max(1024, limit)) compacted.current.delete(convId);
    const memo = compacted.current.get(convId);
    if (memo) {
      const summary = t("contextSummary") + memo.summary;
      const standing = standingTail(memo, msgs, budget, summary);
      if (standing) return { summary, tail: standing };
      if (memo.covered > msgs.length || historyPrint(msgs, memo.covered) !== memo.print) {
        // The stretch it summarised is no longer what it summarised — an edit
        // or a regenerate rewrote history behind it.
        compacted.current.delete(convId);
      }
    }
    if (total <= budget * 0.85) return null; // still comfortable

    // Keep the most recent turns within ~40% of the budget; summarise the rest.
    // What is NOT kept is the runway: the turns that land on the memo above
    // instead of writing a new summary — and every one of those is a prompt
    // the engine can still recognise. Half a budget of verbatim tail against a
    // trigger at 85% left barely one turn of runway on a small window, so a
    // conversation went right back to re-summarising (and re-prefilling) every
    // turn — compaction that leaves you hovering at the ceiling has not really
    // compacted. The turns this no longer keeps verbatim are not lost: they go
    // into the summary, which now carries forward instead of being re-derived.
    const tailCap = budget * 0.4;
    let acc = 0;
    let keep = 0;
    for (let i = msgs.length - 1; i >= 0; i--) {
      acc += cost(msgs[i]);
      if (acc > tailCap && keep >= 2) break;
      keep++;
    }
    const splitAt = Math.max(1, msgs.length - keep);
    const head = msgs.slice(0, splitAt);
    const tail = msgs.slice(splitAt);
    if (head.length === 0) return null;

    // Budget the summariser's own prompt against the real window rather than a
    // flat character cap, and keep the opening when it will not all fit. When a
    // previous summary covers part of this head, summarise FROM it rather than
    // from the raw turns again: the earliest turns have then been condensed
    // once, not re-condensed from an increasingly elided transcript each time.
    const carried = memo && memo.covered < splitAt ? memo.summary : "";
    const fresh = carried ? head.slice(memo!.covered) : head;
    const transcript = fitTranscript(
      [
        ...(carried ? [`${lang === "zh" ? "更早的摘要" : "earlier summary"}: ${carried}`] : []),
        ...fresh.map((m) => `${m.role === "user" ? "用户" : "助手"}: ${m.content}`),
      ],
      Math.max(1500, Math.floor(budget * 0.6)),
      lang === "zh" ? "zh" : "en",
    );

    setComposing(true);
    let out = "";
    try {
      await generate(
        {
          messages: [
            {
              role: "system",
              content:
                lang === "zh"
                  ? "请把下面这段较早的对话压缩成简洁的要点摘要，保留关键事实、结论、用户偏好和未决事项，省略寒暄。只输出摘要正文，不要解释或思考过程。"
                  : "Condense the earlier conversation below into a concise summary of key facts, conclusions, user preferences, and open threads. Output only the summary — no preamble or reasoning.",
            },
            {
              role: "user",
              content: `${transcript}${model?.thinkSwitch ? "\n/no_think" : ""}`,
            },
          ],
          params: { temperature: 0.3, topP: 0.9, maxTokens: 400, think: noThinkFlag() },
        },
        (ev) => {
          if (ev.type === "token") out += ev.text;
        },
      );
    } finally {
      setComposing(false);
    }

    const summary = stripThink(lastTextBlock(out)).trim();
    if (!summary) return null;
    compacted.current.set(convId, { summary, covered: splitAt, print: historyPrint(msgs, splitAt) });
    return { summary: t("contextSummary") + summary, tail };
  }

  /** Core generation turn: web search → build prompt → stream into `asstId`,
   *  then persist. Reused by send, regenerate and edit. */
  async function streamAssistant(
    history: UiMessage[],
    asstId: string,
    convId: string,
    opts: { freshConv: boolean },
  ) {
    const question = [...history].reverse().find((m) => m.role === "user");
    const text = question?.content ?? "";
    const prior = history.slice(0, -1);
    // Who writes it, kept with it: a conversation can pass through several
    // models, and which said what is shown under each reply (issue #25).
    const writer = model ? model.name.replace(/\.gguf$/i, "") : undefined;
    if (writer) setMessages((cur) => cur.map((m) => (m.id === asstId ? { ...m, model: writer } : m)));
    // The document this is about, kept with the conversation from here on.
    const doc = chatDoc;
    keepDocWith(convId);
    const acc = { text: "" };
    const run = { convId, asstId, acc, sources: [] as SearchResult[], model: writer };
    chatRunRef.current = run;
    setChatRun({ convId, asstId });
    setBusy(true);
    setStreamingId(asstId);
    // The last reply's numbers stay up — the ring until this reply is done,
    // the count and rate until its first tokens replace them — rather than
    // the line going blank for the whole of a reply.
    setLiveStats(null);
    setPrefill(null);

    let wake = () => {};
    const stopSignal = new Promise<void>((resolve) => (wake = resolve));
    const turnStop = { stopped: false, wake };
    turnStopRef.current = turnStop;
    // Each step of the search races the stop button, so a stop lands at once
    // instead of after the page or the search it was waiting on.
    const untilStop = <T,>(p: Promise<T>): Promise<T> =>
      Promise.race([
        p,
        stopSignal.then(() => {
          throw SEARCH_STOPPED;
        }),
      ]);

    let webContext = "";
    // This answer's sources, kept with it when it is saved.
    let turnSources: SearchResult[] = [];
    /** Links that did not open, for the model to say so. */
    let linkNote = "";
    const urls = linksIn(text);
    if (webEnabled || ragEnabled || urls.length > 0) {
      const webish = webEnabled || urls.length > 0;
      setSearching(ragEnabled && webish ? "mix" : ragEnabled ? "kb" : "web");
      try {
        const blocks: string[] = [];
        const usedSources: SearchResult[] = [];

        // D — fetch any URLs the user pasted (highest priority).
        for (const url of urls) {
          try {
            // The page as Code reads one — lists, tables, code, a PDF — and as
            // much of it as there is room for. It was its paragraphs alone.
            const page = await untilStop(fetchPageEx(url));
            if (page.kind === "binary" || !page.text.trim()) throw t("linkNoText");
            const room = Math.floor((docRoom(model?.nCtx) - docTokens(doc, model?.nCtx) * 0.5) / urls.length);
            const body = fitText(page.text, Math.max(1500, room));
            const title = page.title || page.url;
            blocks.push(`【${blocks.length + 1}】 ${title}\n${body}${body.length < page.text.length || page.truncated ? t("linkCut") : ""}`);
            usedSources.push({ title, url: page.url, snippet: page.text.slice(0, 360) });
          } catch (e) {
            if (e === SEARCH_STOPPED) throw e;
            console.error(e);
            const why = typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
            linkNote += t("linkFailed", { url, why: why.slice(0, 200) });
          }
        }

        // B2 — local knowledge base (hybrid retrieval over indexed documents).
        if (ragEnabled) {
          try {
            const query = prior.length > 0 ? await untilStop(rewriteQuery(prior, text)) : text;
            const hits = await untilStop(ragSearch(query, settings.ragTopK));
            // Group retrieved chunks by their source file so the user sees one
            // citation per document, not one per chunk. First-seen order keeps
            // the best-scoring file first; chunks within a file go in document
            // order. Block ↔ source stay paired so 【N】 numbering lines up.
            const byDoc = new Map<string, typeof hits>();
            for (const h of hits) {
              const g = byDoc.get(h.docName);
              if (g) g.push(h);
              else byDoc.set(h.docName, [h]);
            }
            for (const [docName, group] of byDoc) {
              const ordered = [...group].sort((a, b) => a.seq - b.seq);
              const body = ordered.map((h) => h.text.slice(0, 2200)).join("\n\n…\n\n");
              blocks.push(`【${blocks.length + 1}】 ${docName}\n${body}`);
              usedSources.push({
                title: docName,
                url: "",
                snippet: ordered.map((h) => h.text).join("\n\n").slice(0, 600),
              });
            }
          } catch (e) {
            if (e === SEARCH_STOPPED) throw e;
            const msg = e instanceof Error ? e.message : String(e);
            if (msg.includes("RAG_MODEL_MISSING")) showNotice("warn", t("kbNeedSetup"));
            else console.error(e);
          }
        }

        // C — web search using a context-aware, rewritten query.
        if (webEnabled) {
          const query = prior.length > 0 ? await untilStop(rewriteQuery(prior, text)) : text;
          const research = await untilStop(webResearch(query));
          // Every result on topic, as much as fits a quarter of the window —
          // not a fixed six (see webSources).
          const picked = webSources(
            research,
            webSourceBudget(model?.nCtx),
            blocks.length + 1,
            new Set(usedSources.map((s) => s.url)),
          );
          blocks.push(...picked.blocks);
          usedSources.push(...picked.sources);
          const added = picked.sources.length;
          // Nothing on topic — the backend drops results about something
          // else. Say so, rather than let the answer look researched.
          if (added === 0) showNotice("warn", t("webNoResults"));
        }

        if (usedSources.length) {
          turnSources = usedSources;
          run.sources = usedSources;
          setMessages((cur) =>
            cur.map((m) => (m.id === asstId ? { ...m, sources: usedSources } : m)),
          );
        }
        if (blocks.length) {
          // KB mode gets the strict-grounding instruction: answer only from the
          // retrieved passages, never invent, admit when they don't cover it.
          // The count is stated: a small model otherwise cites past it (issue
          // #14 cited 【4】【5】 under three sources).
          const n = { n: blocks.length };
          webContext =
            (ragEnabled ? t("ragInstruction", n) : t("webInstruction", n)) + blocks.join("\n\n---\n\n");
        }
      } catch (e) {
        if (e !== SEARCH_STOPPED) console.error(e);
      } finally {
        setSearching("");
      }
    }

    // Stopped during the search: nothing is generated, and the empty reply
    // bubble goes with it.
    if (turnStop.stopped) {
      setMessages((cur) => cur.filter((m) => m.id !== asstId));
      if (chatRunRef.current === run) chatRunRef.current = null;
      setChatRun((r) => (r?.asstId === asstId ? null : r));
      setBusy(false);
      setStreamingId(null);
      return;
    }

    // An assistant turn travels the way the model wrote it. Stripping the
    // reasoning here left the next prompt unable to reproduce what had just been
    // generated, so the KV prefix died at the first assistant turn and every
    // reply re-read the whole conversation — 0% cache reuse against 100% when
    // the turn is kept whole, measured on Qwen3.5 with thinking on. Nothing is
    // gained by stripping it either: the templates that should not see stale
    // reasoning already split it out themselves and re-emit it only for the
    // turn still being answered. Where a template reads thinking from its own
    // field instead, the split has to happen — leaving it inline reaches such a
    // template as an empty thought followed by the turn's own markup.
    // A past user turn goes back as the model was given it: with its date line
    // and search results, which were added only as it was sent. Sent without
    // them, the prompt stopped matching the cache at that turn — on Qwen3.5 a
    // re-read of the whole conversation on every turn after a search. The
    // current turn gets its parts afresh below.
    const lastUserAt = history.map((m) => m.role).lastIndexOf("user");
    const shed = pictureShed.current.has(convId);
    const asSent = history.map(({ role, content, images, modelContent }, i) => {
      const dropped = shed && i !== lastUserAt && role === "user" && !!images?.length;
      const pixels =
        role === "user" && images?.length && model?.visionReady && !dropped ? { images } : {};
      if (role !== "assistant") {
        const said = role === "user" && modelContent && i !== lastUserAt ? modelContent : content;
        const note = dropped && model?.visionReady
          ? lang === "zh" ? "\n[这条消息附带的图片已从上下文移除]" : "\n[the image sent with this message was left out to fit the context]"
          : "";
        return { role, content: said + note, ...pixels };
      }
      const reasoning = model?.reasoningField ? turnReasoning(content).trim() : "";
      return reasoning
        ? { role, content: turnAnswer(content).trim(), reasoning_content: reasoning }
        : { role, content };
    });
    // Without the pictures whose files are gone: the engine refuses them.
    const historyForModel = await withoutGonePictures(asSent, lang === "zh");

    // Near the context limit: summarise the older turns so the user can keep the
    // conversation going. This is non-destructive — the UI still shows every
    // message; only the model-facing prompt is compacted into a summary + tail.
    let summaryNote = "";
    let modelHistory = historyForModel;
    try {
      const comp = await composeContext(historyForModel, convId, docTokens(doc, model?.nCtx));
      if (comp) {
        summaryNote = comp.summary;
        modelHistory = comp.tail;
      }
    } catch (e) {
      console.error(e);
    }

    // Summarising is a generation of its own and takes a while; a stop pressed
    // during it used to be swallowed, because the backend clears the cancel
    // flag when the next generate starts. Asked again here, after the wait.
    if (turnStop.stopped) {
      setMessages((cur) => cur.filter((m) => m.id !== asstId));
      if (chatRunRef.current === run) chatRunRef.current = null;
      setChatRun((r) => (r?.asstId === asstId ? null : r));
      setBusy(false);
      setStreamingId(null);
      return;
    }

    // Thinking-mode control. Two mechanisms, picked by what the model supports:
    //  • Qwen3 (`thinkSwitch`): append the `/no_think` soft switch to the prompt.
    //  • Qwen3.5+ (reasoning, but no soft switch): tell the backend to pre-fill an
    //    empty <think></think> block via the `think` param below.
    // Web search no longer switches thinking off: the two used to exclude each
    // other, and issue #14 asked for a searched answer the model reasons over.
    const { think: thinkParam, effort: effortParam } = askThinking;
    const wantNoThink = !thinkOn;
    if (wantNoThink) askedNoThought.current.add(asstId);
    else askedNoThought.current.delete(asstId);
    if (modelHistory.length > 0 && model?.thinkSwitch && wantNoThink) {
      const last = modelHistory[modelHistory.length - 1];
      last.content = `${last.content}\n/no_think`;
    }
    // Only tell the model today's date when the question is actually time-related,
    // otherwise short prompts can trigger the model to recite the date.
    const needsDate =
      webEnabled ||
      /\b(today|date|now|current|recent|yesterday|tomorrow|this (?:week|month|year)|what day|weekday)\b|今天|日期|现在|最近|几号|星期|今年|去年|明年|昨天|明天|当前|目前/i.test(
        text,
      );

    // Chaty's own words to the model open the message, before the user's:
    // the same every turn of a load, so they never cost a re-read.
    // A conversation can pass through several models: the one answering now
    // is told which others wrote replies above its own.
    const earlier = earlierModels(prior, writer ?? "");
    const opening = await chatOpening(earlier);
    // ONE system message, always. Qwen3.5/3.6 chat templates assert the
    // system turn is single and first — stacking fragments as separate
    // system messages threw TemplateException("System message must be at
    // the beginning.") the moment two were active at once (owner repro:
    // attachment + web-design mode). Merge every fragment instead.
    // What goes in the system message must be the SAME system message next
    // turn. It is the opening of the prompt, so a line added or dropped there
    // moves every token behind it and the engine re-computes the whole window.
    // Two of these fragments were per-turn: today's date (a regex on THIS
    // question decides it) and the search results (new ones every turn). On
    // Gemma-4 26B, one question containing the word "recent" cost two full
    // re-prefills — the turn that added the date line and the turn that dropped
    // it again, 2% and 1% reused against 81% and 94% around them. They belong
    // to the turn that produced them, so they now ride on that turn's message,
    // where everything before them stays reusable. They also stay in the
    // transcript afterwards, which is the more honest arrangement: the answer
    // that cited them keeps its sources instead of standing alone.
    const sysParts = [
      ...(opening ? [opening] : []),
      ...(doc ? [docPart(doc, model?.nCtx, t("attachInstruction", { name: doc.name }), lang === "zh")] : []),
      ...(summaryNote ? [summaryNote] : []),
    ];
    const turnParts = [
      ...(needsDate ? [t("todayNote", { date: formatDate(lang) })] : []),
      ...(webContext ? [webContext] : []),
      ...(linkNote ? [linkNote.trim()] : []),
    ];
    const last = modelHistory[modelHistory.length - 1];
    if (turnParts.length > 0 && last?.role === "user") {
      modelHistory = modelHistory.map((m, i) =>
        i === modelHistory.length - 1
          ? { ...m, content: turnMessage(turnParts, m.content, webContext || linkNote ? t("questionLabel") : undefined) }
          : m,
      );
    }
    // Whatever was added to the question on its way out — its context parts,
    // Qwen3's `/no_think` — stays with it for the prompts after this one.
    const given = modelHistory[modelHistory.length - 1];
    const asked = history[lastUserAt];
    // Asked again without them (web search turned off, then regenerated), what
    // was kept from the time before goes: this is what the model has now.
    const added = given?.role === "user" && given.content !== asked?.content ? given.content : undefined;
    if (asked && given?.role === "user" && added !== (asked.modelContent || undefined)) {
      setMessages((cur) => cur.map((m) => (m.id === asked.id ? { ...m, modelContent: added } : m)));
      // On disk too: opened again — after a restart, or from another
      // conversation — it is sent as it was now, and the cache kept for it
      // goes on from there.
      messageModelContentSet(asked.id, added ?? "").catch((e) => console.error(e));
    }
    const sent: ChatMessage[] = [
      ...(sysParts.length ? [{ role: "system" as const, content: sysParts.join("\n\n") }] : []),
      ...modelHistory,
    ];
    // Predicted (uncalibrated) cost of exactly this prompt — the left-hand side
    // of the calibration the reply completes, so the next turn's summarise-or-not
    // decision rests on what the engine actually charges rather than a guess.
    const sentRaw = rawMessageTokens(sent as { content: string; images?: string[] }[]);

    // Streaming text-to-speech: synthesize & play sentence-by-sentence as the
    // answer arrives, so audio starts long before generation finishes.
    const useTTS = speakReplies;
    const final: { stats: GenStats | null } = { stats: null };
    let speech: SpeechQueue | null = null;
    let synthChain: Promise<void> = Promise.resolve();
    let spokenLen = 0;
    if (useTTS) {
      stopSpeaking();
      speech = new SpeechQueue();
      speechRef.current = speech;
      setSpeaking(true);
    }
    const enqueueChunk = (raw: string) => {
      const clean = forSpeech(raw);
      if (!clean || !speech) return;
      const q = speech;
      synthChain = synthChain.then(async () => {
        if (q.isStopped) return;
        try {
          const { audio, sampleRate } = await synthesize(
            clean,
            settings.voiceSpeed,
            settings.voiceSid,
            settings.chineseVoice,
            settings.voiceSidZh,
            hasHan(answerOnly(acc.text)),
          );
          if (!q.isStopped) q.enqueue(decodeAudio(audio), sampleRate);
        } catch (e) {
          console.error(e);
        }
      });
    };
    const pumpSpeech = (final: boolean) => {
      if (!useTTS || !speech) return;
      const ans = answerOnly(acc.text);
      let pending = ans.slice(spokenLen);
      if (final) {
        spokenLen = ans.length;
      } else {
        const [done] = cutSentences(pending);
        if (!done) return;
        pending = done;
        spokenLen += done.length;
      }
      enqueueChunk(pending);
    };

    // Coalesce token → state into one re-render per animation frame (was: one
    // setMessages per token = a full re-render of the list on every token).
    let rafId: number | null = null;
    /** A prefill ring is up for this reply (cleared by its first token). */
    let prefilling = false;
    /** The ring comes down with the first words, in the same render: taken
     *  down at the token, a frame before the text it carried, it left a
     *  bare cursor between the two. */
    let ringDone = false;
    /** Tokens of this reply so far, and its live rate. */
    let liveTokens = 0;
    const rate = liveRate();
    let liveTps = 0;
    const renderMsg = () => {
      if (ringDone) {
        ringDone = false;
        setPrefill(null);
      }
      setMessages((cur) => cur.map((m) => (m.id === asstId ? { ...m, content: acc.text } : m)));
      // Once a frame, with the text: the count and rate as they stand.
      if (liveTokens > 0 && shownConvRef.current === convId) setLiveStats({ tokens: liveTokens, tps: liveTps });
    };
    const scheduleRender = () => {
      if (rafId == null)
        rafId = requestAnimationFrame(() => {
          rafId = null;
          renderMsg();
        });
    };
    try {
      await generate(
        {
          messages: sent,
          params: {
            temperature: settings.temperature,
            topP: settings.topP,
            // 0 = no per-reply cap (backend treats it as unlimited within the context)
            maxTokens: settings.limitTokens ? settings.maxTokens : 0,
            topK: settings.topK,
            minP: settings.minP,
            repeatPenalty: settings.repeatPenalty,
            stop: parseStops(settings.stop),
            think: thinkParam,
            effort: effortParam,
            // What a new chat begins with too — not where this one names the
            // models before it.
            opening: opening && !earlier.length ? utf8Length(opening) : undefined,
            // The think limit and floor only mean something while the model
            // thinks, and only one of them is ever set (Settings keeps it so;
            // the floor wins should an old file say both).
            thinkBudget: wantNoThink || settings.chatThinkFloorOn ? 0 : settings.chatThinkBudget,
            thinkFloor:
              wantNoThink || !settings.chatThinkFloorOn
                ? 0
                : Math.min(settings.chatThinkFloor, Math.floor((model?.nCtx ?? 4096) / 2)),
          },
        },
        (ev: StreamEvent) => {
          if (ev.type === "token") {
            if (prefilling) {
              prefilling = false;
              ringDone = true;
            }
            acc.text += ev.text;
            liveTokens++;
            liveTps = rate(performance.now()) ?? liveTps;
            scheduleRender();
            pumpSpeech(false);
          } else if (ev.type === "prefill") {
            if (shownConvRef.current === convId) {
              prefilling = true;
              ringDone = false;
              // The opened thought came as a token before the read: it is
              // not one of the reply's yet to be counted on the line.
              liveTokens = 0;
              setLiveStats(null);
              setPrefill(ev.total > 0 ? ev.processed / ev.total : 0);
            }
          } else if (ev.type === "done") {
            if (rafId != null) {
              cancelAnimationFrame(rafId);
              rafId = null;
            }
            renderMsg();
            final.stats = ev.stats;
            // Only onto the screen if this conversation is still the one on
            // it: deleted mid-reply (or left), the cancelled reply's numbers
            // used to arrive after the reset and put the old ring back.
            const counted = { ...ev.stats, nCtx: model?.nCtx ?? undefined };
            if (shownConvRef.current === convId) {
              setStats(counted);
              setLiveStats(null);
            }
            void sessionStatsSet("chat", convId, JSON.stringify(counted)).catch(() => {});
            lastPromptTokens.current.set(convId, ev.stats.promptTokens);
            calibrate(sentRaw, ev.stats.promptTokens);
          } else if (ev.type === "error") {
            if (/超出上下文窗口|exceeds the \d+-token context window/i.test(ev.message) || failedOnPictures(ev.message))
              pictureShed.current.add(convId);
            acc.text = withErrorNote(acc.text, ev.message);
            if (rafId != null) {
              cancelAnimationFrame(rafId);
              rafId = null;
            }
            renderMsg();
          }
        },
        // The app owns this turn: it keeps generating if this page goes away,
        // and hands the rest to whichever page comes back.
        { conversationId: convId, messageId: asstId, model: writer, sources: turnSources.length ? turnSources : undefined },
      );
    } catch (e) {
      console.error(e);
    } finally {
      // Ensure the final text is rendered even if the stream ended without a
      // clean "done" (cancel / error), and stop any pending frame.
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      setPrefill(null);
      // Stopped with a thought opened and nothing in it: nothing was said.
      const stoppedHere = turnStop.stopped || final.stats?.stopReason === "cancelled";
      if (stoppedHere && !answerOnly(acc.text).trim() && !turnReasoning(acc.text).trim()) acc.text = "";
      renderMsg();
      // Over, however it ended: the line goes back to the reply's own numbers.
      if (shownConvRef.current === convId) setLiveStats(null);
      // A finished turn with no answer in it must say so. It happens two ways:
      // the prompt outgrew the window, so the engine generated nothing at all
      // and the message was never even saved (the turn vanished on reload); or
      // the model reasoned to EOS and stopped without writing the answer, which
      // saved a bubble holding only a thought. Both read as the app dropping
      // the reply. A cancel is not one of these — the user knows why that one
      // is short.
      if (final.stats && final.stats.stopReason !== "cancelled" && !answerOnly(acc.text).trim()) {
        const noRoom =
          final.stats.stopReason === "context" ||
          (!!model?.nCtx && final.stats.promptTokens >= model.nCtx);
        // Reasoning cut off by the length budget is not the same as reasoning
        // that finished and then said nothing — the first wants a bigger
        // budget, the second wants another go.
        const key = noRoom
          ? "emptyNoRoom"
          : final.stats.stopReason === "length"
            ? "emptyOutOfBudget"
            : "emptyThoughtOnly";
        acc.text += (acc.text ? "\n\n" : "") + t(key);
        renderMsg();
      }
      if (stoppedHere && !acc.text.trim()) {
        setMessages((cur) => cur.map((m) => (m.id === asstId ? { ...m, stoppedEmpty: true } : m)));
      }
      setBusy(false);
      setStreamingId(null);
      const gone = goneConvs.current.has(convId);
      try {
        if (acc.text.trim() && !gone) await saveMessage(asstId, convId, "assistant", acc.text, undefined, turnSources, writer);
        await refreshConversations();
      } catch (e) {
        reportChatSaveFailure(convId, e);
      }
      // Finished while Chaty was not in front: the system says so, and a
      // click on it comes back here. Not for a reply stopped on purpose.
      if (!gone && !turnStop.stopped && final.stats?.stopReason !== "cancelled" && acc.text.trim()) {
        const title = conversationsRef.current.find((c) => c.id === convId)?.title || firstLine(text) || "Chaty";
        tellDone({ kind: "chat", id: convId }, title, notePreview(acc.text) || t("notifyReplyDone"));
      }
      // Saved: coming back to it now reads it from the conversation.
      if (chatRunRef.current === run) chatRunRef.current = null;
      setChatRun((r) => (r?.asstId === asstId ? null : r));
      // Let the model name a fresh conversation from its first question.
      if (opts.freshConv && acc.text.trim() && !gone) void makeTitle(convId, text, question?.images?.length ?? 0);
      // Flush the trailing sentence and clear the speaking state once audio ends.
      if (useTTS && speech) {
        pumpSpeech(true);
        const q = speech;
        void synthChain
          .then(() => q.whenIdle())
          .finally(() => {
            if (speechRef.current === q) {
              speechRef.current = null;
              setSpeaking(false);
            }
          });
      }
    }
  }

  /** A turn is under way from the first line of the handler. `busy` is only
   *  set once streaming starts, several awaits later, and two sends in quick
   *  succession both used to get past it. */
  const sendingRef = useRef(false);
  /** The latest send, for the development autorun (debugProbe) — a handler
   *  captured at mount would see no model and open the model menu. */
  const autorunSend = useRef<(text: string) => void>(() => {});
  autorunSend.current = (text: string) => {
    if (model) void handleSend(text);
  };
  async function handleSend(override?: string) {
    const text = (override ?? input).trim();
    // A load holds the engine as a turn does: nothing is sent until the
    // model is in.
    if (!text || busy || loadingModel || sendingRef.current || codeRunRef.current) return;
    // Its document is still being read: sent as soon as that is done, if it
    // is still what is in the box.
    if (attachingHere) {
      if (!override) sendOnceRead.current = input;
      return;
    }
    // Slash command: `/webdesign` toggles web-design mode (no message sent).
    if (!override && /^\/webdesign\s*$/i.test(text)) {
      setWebDesign((v) => !v);
      setInput("");
      return;
    }
    // Nothing to answer yet: the models there are, to pick from. (It was the
    // system's folder picker, out of nowhere.)
    if (!model) {
      void refreshModels();
      setShowModelMenu(true);
      return;
    }

    sendingRef.current = true;
    try {
      await sendTurn(text);
    } finally {
      sendingRef.current = false;
    }
  }

  /** The body of a send, once it is settled that there is one. */
  async function sendTurn(text: string) {
    if (!model) return;
    const freshConv = conversationId === null;
    const convId = conversationId ?? uid();
    // A vision attachment rides on this very message (pixels, not OCR text)
    // and is consumed by the send; document attachments stay pinned.
    const visionImgs =
      attachment?.kind === "vision" && attachment.path
        ? [attachment.path]
        : attachment?.kind === "scan"
          ? fitPages(attachment, model.nCtx)
          : attachment?.images?.length
            ? attachment.images
            : undefined;
    const userMsg: UiMessage = { id: uid(), role: "user", content: text, images: visionImgs };
    const asstMsg: UiMessage = { id: uid(), role: "assistant", content: "" };
    const history = [...messages, userMsg];
    setMessages([...history, asstMsg]);
    setInput("");
    // What is in the message is the message's. A document with pictures in it
    // stays, without them: it went altogether, and the next question about it
    // was answered with none of its text.
    if (visionImgs) {
      setAttachment(chatDoc ? { ...chatDoc, images: undefined } : null);
      setDocBeside(null);
    }

    try {
      if (freshConv) {
        setConversationId(convId);
        await saveConversation(convId, convTitle(text, t("newChat")), model.path);
      }
      await saveMessage(userMsg.id, convId, "user", text, visionImgs);
      await refreshConversations();
    } catch (e) {
      reportChatSaveFailure(convId, e);
    }

    await streamAssistant(history, asstMsg.id, convId, { freshConv });
  }

  /** Re-run the assistant turn at `index` (drops anything after it). */
  async function regenerate(index: number) {
    if (busy || sendingRef.current || codeRunRef.current || !model || !conversationId) return;
    const target = messages[index];
    if (!target || target.role !== "assistant") return;
    const history = messages.slice(0, index);
    if (!history.some((m) => m.role === "user")) return;
    // The reply it replaces is kept as a version, and the new one gets an id
    // of its own: versions further down are found by the ids in theirs.
    keepVersions(conversationId, setAside(branches, messages, index));
    const newAsst: UiMessage = { id: uid(), role: "assistant", content: "" };
    setMessages([...history, newAsst]);
    try {
      await replaceMessages(
        conversationId,
        history.map((m) => ({ id: m.id, role: m.role, content: m.content, images: m.images, sources: m.sources, model: m.model, modelContent: m.modelContent })),
      );
      await refreshConversations();
    } catch (e) {
      console.error(e);
    }
    await streamAssistant(history, newAsst.id, conversationId, { freshConv: false });
  }

  /** Edit a user message in place (drops anything after it) and regenerate. */
  async function editUser(index: number, newText: string) {
    const txt = newText.trim();
    // What cannot be sent now stays in its box: Enter closed it, and what was
    // typed in it was gone.
    if (busy || sendingRef.current || codeRunRef.current || !conversationId || !txt) return;
    if (!model) {
      void refreshModels();
      setShowModelMenu(true);
      return;
    }
    setEditingId(null);
    const target = messages[index];
    if (!target || target.role !== "user") return;
    keepVersions(conversationId, setAside(branches, messages, index));
    const editedUser: UiMessage = { id: uid(), role: "user", content: txt, images: target.images };
    const asstMsg: UiMessage = { id: uid(), role: "assistant", content: "" };
    const history = [...messages.slice(0, index), editedUser];
    setMessages([...history, asstMsg]);
    try {
      await replaceMessages(
        conversationId,
        history.map((m) => ({ id: m.id, role: m.role, content: m.content, images: m.images, sources: m.sources, model: m.model, modelContent: m.modelContent })),
      );
      await refreshConversations();
    } catch (e) {
      console.error(e);
    }
    await streamAssistant(history, asstMsg.id, conversationId, { freshConv: false });
  }

  /** Keep a conversation's versions, on screen and on disk. */
  function keepVersions(convId: string, b: Branches) {
    setBranchState({ conv: convId, b });
    conversationBranchesSet(convId, serializeBranches(b)).catch((e) => console.error(e));
  }

  /** Turn the conversation to version `k` of the turn at `index`. */
  async function turnToVersion(index: number, k: number) {
    if (busy || sendingRef.current || codeRunRef.current || !conversationId) return;
    const out = switchVersion(branches, messages, index, k);
    if (!out) return;
    const convId = conversationId;
    setEditingId(null);
    setMessages(out.msgs);
    keepVersions(convId, out.branches);
    try {
      await replaceMessages(
        convId,
        out.msgs.map((m) => ({ id: m.id, role: m.role, content: m.content, images: m.images, sources: m.sources, model: m.model, modelContent: m.modelContent })),
      );
    } catch (e) {
      console.error(e);
    }
  }

  async function handleStop() {
    // A stop pressed while the turn is still searching ends the search too —
    // only the generation after it used to listen (issue #18).
    if (turnStopRef.current) {
      turnStopRef.current.stopped = true;
      turnStopRef.current.wake();
    }
    try {
      await cancelGeneration();
    } catch (e) {
      console.error(e);
    }
  }

  /** "37% (58 / 160 MB)", or just the megabytes when the size is unknown. */
  function voiceDlProgress(d: VoiceDownload): string {
    const mb = (n: number) => (n / 1048576).toFixed(n < 10 * 1048576 ? 1 : 0);
    return d.total > 0
      ? `${Math.min(100, Math.floor((d.downloaded / d.total) * 100))}% (${mb(d.downloaded)} / ${mb(d.total)} MB)`
      : `${mb(d.downloaded)} MB`;
  }

  /** Stop the recorder, transcribe, then either fill the input or auto-send. */
  async function finishRecording(rec: Recorder | null, autoSend: boolean) {
    if (!rec || recorderRef.current !== rec) return; // already finished
    recorderRef.current = null;
    setRecorder(null);
    setTranscribing(true);
    try {
      const { samples, sampleRate } = await rec.stop();
      if (samples.length > sampleRate * 0.25) {
        const text = await transcribe(
          encodeAudio(samples),
          sampleRate,
          settings.chineseVoice,
        );
        if (text) {
          if (autoSend) {
            setInput("");
            await handleSend(text);
          } else {
            setInput((prev) => (prev.trim() ? prev.trim() + " " : "") + text);
          }
        }
      }
    } catch (e) {
      console.error(e);
      if (!isVoiceDownloadCancelled(e))
        setAttachError(
          typeof e === "string"
            ? e
            : ((e as Error)?.message ?? "语音识别失败 / Speech recognition failed"),
        );
    } finally {
      setTranscribing(false);
    }
  }

  /** Tap to start; the recording auto-ends on silence (VAD) and sends, or tap
   *  again to stop and drop the text into the input for review. */
  async function handleMic() {
    if (transcribing) return;
    if (recorder) {
      await finishRecording(recorder, false);
      return;
    }
    try {
      const rec = await startRecording({
        onAutoStop: () => void finishRecording(recorderRef.current, true),
      });
      recorderRef.current = rec;
      setRecorder(rec);
    } catch (e) {
      console.error(e);
      setAttachError("无法访问麦克风 / Microphone unavailable");
    }
  }

  /** Replay a full reply from scratch (the "reread" button). */
  async function speakText(text: string) {
    const clean = forSpeech(text);
    if (!clean) return;
    stopSpeaking();
    try {
      setSpeaking(true);
      const { audio, sampleRate } = await synthesize(
        clean,
        settings.voiceSpeed,
        settings.voiceSid,
        settings.chineseVoice,
        settings.voiceSidZh,
        hasHan(clean),
      );
      const pb = playAudio(decodeAudio(audio), sampleRate);
      playbackRef.current = pb;
      await pb.done;
    } catch (e) {
      console.error(e);
      // Read-aloud failed silently before — a voice model that could not
      // download looked like a button that does nothing.
      if (!isVoiceDownloadCancelled(e)) showNotice("error", e instanceof Error ? e.message : String(e));
    } finally {
      if (playbackRef.current) playbackRef.current = null;
      setSpeaking(false);
    }
  }

  function stopSpeaking() {
    playbackRef.current?.stop();
    playbackRef.current = null;
    speechRef.current?.stop();
    speechRef.current = null;
    setSpeaking(false);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // ↑ in an empty composer edits the last thing you sent, as in most chat
    // apps: a typo noticed after sending is one key away.
    if (
      e.key === "ArrowUp" &&
      !input &&
      !busy &&
      !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey &&
      !e.nativeEvent.isComposing
    ) {
      const last = [...messages].reverse().find((m) => m.role === "user");
      if (last) {
        e.preventDefault();
        setEditingId(last.id);
      }
      return;
    }
    // The Enter that commits an input method's composition (pinyin typed as
    // letters, a candidate picked) is the IME's, not a send: as the image
    // and music studios already had it. 229 is WebKit's code for that key.
    if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (settings.sendKey === "modEnter") {
      // Combo sends; plain Enter falls through and inserts a newline.
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault();
        handleSend();
      }
    } else if (!e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  }

  // Sidebar filter: instant title match, unioned with backend content matches.
  const q = convQuery.trim().toLowerCase();
  const visibleConvs = q
    ? conversations.filter(
        (c) => c.title.toLowerCase().includes(q) || contentMatches.has(c.id),
      )
    : conversations;
  // The sidebar's conversations top to bottom, as drawn.
  const convGroups = q ? [{ key: "results" as const, items: visibleConvs }] : recencyGroups(visibleConvs);
  const sideOrder = convGroups.flatMap((g) => g.items.map((c) => c.id));
  const convActions = useLive<RowActions<Conversation>>({
    click: (c, e) => {
      if (!selectClick(convSel, c.id, e)) void openConversation(c.id);
    },
    rename: startRename,
    setDraft: (_, draft) => setRenameDraft(draft),
    commitRename: () => void commitRename(),
    cancelRename: () => setRenamingId(null),
    remove: (c) => void handleDelete(c.id),
    togglePin: (c) => void handleTogglePin(c),
  });
  convSel.order(sideOrder);
  // Back to a new conversation from one: four other ideas.
  useEffect(() => {
    if (ideasFor.current && !conversationId) redrawIdeas();
    ideasFor.current = conversationId;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);
  // Your messages in the open conversation, a line each: the title's outline.
  const outlineItems: OutlineItem[] = messages
    .filter((m) => m.role === "user")
    .map((m) => ({
      id: m.id,
      text: firstLine(m.content),
      images: m.images?.length ?? 0,
    }));

  /** Answer from the knowledge base, or not. With nothing in it yet it is
   *  opened: from the palette it was turned on all the same, and had no word
   *  to say to any question. */
  function toggleKb() {
    if (ragEnabled) return setRagEnabled(false);
    const open = () => {
      setShowToolsMenu(false);
      setShowKb(true);
    };
    ragStatus().then((st) => (st.modelReady && st.docs > 0 ? setRagEnabled(true) : open()), open);
  }

  function openResearch() {
    setShowToolsMenu(false);
    setAppMode("chat");
    if (canvasAt === "chat") setCanvasOpen(false);
    setResearched(true);
    // Over a report being written there is only that one.
    if (!panelRunRef.current) setChatPage("research");
  }

  /** The mode's own tab, pressed while a page of it is up, goes back to what
   *  the page stood in place of. */
  const goMode = (m: "chat" | "code") => {
    if (m === appMode) leavePage();
    else setAppMode(m);
  };

  // Command-palette actions: static commands + load-model + jump-to-conversation.
  // The image studio keeps only what applies to it (no chat/code mode, no
  // knowledge base, web search or voice), and jumps to generations instead.
  const chatOnly = new Set(["mode", "live", "kb", "kb-open", "web", "research"]);
  const commands: Command[] = [
    // Code mode's "New" is a new Code session: a new chat behind it changed
    // nothing that could be seen.
    appMode === "code" && !studioMode
      ? { id: "new", icon: "plus", group: "action" as const, label: t("cmNewSession"), hint: `${MOD}N`, keywords: "new session 新会话 新建", run: () => codeActions.current?.newSession() }
      : { id: "new", icon: "plus", group: "action" as const, label: imageMode ? t("imgNew") : musicMode ? t("musNew") : t("newChat"), hint: `${MOD}N`, keywords: "new chat 新对话 新建", run: handleNewChat },
    {
      id: "mode", icon: appMode === "code" ? "chat" : "code", group: "action" as const,
      label: appMode === "code" ? t("cmdkGoChat") : t("cmdkGoCode"),
      hint: `${MOD}${appMode === "code" ? "1" : "2"}`,
      keywords: "code chat mode agent 切换 模式 编码",
      run: () => setAppMode((m) => (m === "code" ? "chat" : "code")),
    },
    {
      id: "settings", icon: "gear", group: "action" as const,
      label: t("settingsTitle"),
      hint: `${MOD},`,
      keywords: "settings 设置 偏好",
      run: () => setShowSettings(true),
    },
    {
      id: "keys", icon: "keyboard", group: "action" as const,
      label: t("skTitle"),
      hint: `${MOD}/`,
      keywords: "shortcuts keyboard keys 快捷键 键盘",
      run: () => setShowKeys(true),
    },
    {
      id: "side", icon: "sidebar", group: "action" as const,
      label: sideHidden ? t("sideShow") : t("sideHide"),
      hint: `${MOD}\\`,
      keywords: "sidebar 侧栏 隐藏 显示 focus",
      run: toggleSide,
    },
    {
      id: "download", icon: "download", group: "action" as const,
      label: t("dlTitle"),
      keywords: "download model 下载 模型",
      run: () => setShowDownload(true),
    },
    {
      id: "setup", icon: "sparkle", group: "action" as const,
      label: t("setupBtn"),
      keywords: "setup recommend model 配置 推荐 模型",
      run: () => setShowSetup(true),
    },
    { id: "live", icon: "mic", group: "action" as const, label: t("cmdkLive"), keywords: "voice live 语音", run: () => void openLive() },
    {
      id: "kb", icon: "book", group: "action" as const,
      label: ragEnabled ? t("cmdkKbOff") : t("cmdkKbOn"),
      keywords: "knowledge base rag 知识库",
      run: toggleKb,
    },
    { id: "kb-open", icon: "book", group: "action" as const, label: t("kbTitle"), keywords: "knowledge base documents 知识库 文档 管理", run: () => setShowKb(true) },
    {
      id: "web", icon: "globe", group: "action" as const,
      label: webEnabled ? t("cmdkWebOff") : t("cmdkWebOn"),
      keywords: "web search 联网 搜索",
      run: () => setWebEnabled(!webEnabled),
    },
    {
      id: "research", icon: "search", group: "action" as const,
      label: t("drTitle"),
      keywords: "deep research report 深度研究 报告 调研",
      run: openResearch,
    },
    {
      id: "models-dir", icon: "folder", group: "action" as const,
      label: t("openModelsDir"),
      keywords: "models folder 模型 文件夹",
      run: () => openModelsFolder(),
    },
    {
      id: "data-dir", icon: "folder", group: "action" as const,
      label: t("openDataDir"),
      keywords: "data folder backup 数据 备份",
      run: () => void openDataDir().catch(console.error),
    },
    ...(model
      ? [
          {
            id: "eject", icon: "eject", group: "action" as const,
            label: t("ejectModel"),
            keywords: "eject unload 卸载 弹出 模型",
            run: () => void handleEject(),
          },
        ]
      : []),
    ...availableModels
      .filter((m) => m.path !== model?.path && !isCutShort(m))
      .map((m) => ({
        id: `model:${m.path}`,
        icon: "cube",
        group: "model" as const,
        label: t("cmdkLoadModel", { name: m.name.replace(/\.gguf$/i, "") }),
        hint: m.sizeMb ? fmtGbFromMb(m.sizeMb) : undefined,
        keywords: `model 模型 ${m.name}`,
        run: () => void switchModel(m.path),
      })),
    ...(imageMode
      ? [
          {
            id: "image-settings", icon: "gear", group: "action" as const,
            label: t("setCatImageGen"),
            keywords: "image settings 生图 参数",
            run: () => {
              setSettingsFocus("imageGen");
              setShowSettings(true);
            },
          },
          ...studio.sessions.map((s) => ({
            id: `img:${s.id}`,
            icon: "image",
            group: "chat" as const,
            label: s.title,
            hint: t("imgCmdkHint"),
            keywords: `image session 生图 会话 ${s.title}`,
            run: () => void studio.openSession(s.id),
          })),
        ]
      : musicMode
      ? [
          {
            id: "music-settings", icon: "gear", group: "action" as const,
            label: t("setCatMusicGen"),
            keywords: "music settings 音乐 参数",
            run: () => {
              setSettingsFocus("musicGen");
              setShowSettings(true);
            },
          },
          ...music.sessions.map((s) => ({
            id: `mus:${s.id}`,
            icon: "music",
            group: "chat" as const,
            label: s.title,
            hint: t("musCmdkHint"),
            keywords: `music session 音乐 会话 ${s.title}`,
            run: () => void music.openSession(s.id),
          })),
        ]
      : conversations.map((c) => ({
          id: `conv:${c.id}`,
          icon: "chat",
          group: "chat" as const,
          label: c.title,
          hint: t("cmdkChatHint"),
          keywords: `chat conversation 对话 ${c.title}`,
          // From Code mode the conversation is opened where it can be seen.
          run: () => {
            setAppMode("chat");
            void openConversation(c.id);
          },
        }))),
  ].filter((c) => !(studioMode && chatOnly.has(c.id)));
  // ⌘K finds settings too, and goes to them.
  const settingsMode = imageMode ? "image" : musicMode ? "music" : "chat";
  const paletteSettings = useCallback(
    (q: string): Command[] =>
      searchSettings(q, lang, settingsCatGroups(settingsMode).flat(), (c) => t(CAT_LABEL_KEY[c])).map((h, i) => ({
        id: `set:${h.cat}:${h.label}:${i}`,
        icon: "gear",
        group: "setting" as const,
        label: h.label ? `${t(CAT_LABEL_KEY[h.cat])} › ${h.label}` : t(CAT_LABEL_KEY[h.cat]),
        run: () => {
          setSettingsFocus(h.cat as CatId);
          setSettingsRow(h.label || null);
          setShowSettings(true);
        },
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lang, settingsMode],
  );
  /** The conversation is what is on the page. */
  const talking = appMode === "chat" && !studioMode && !page;
  shortcutsRef.current = {
    side: toggleSide,
    keys: () => setShowKeys((v) => !v),
    find: () => {
      if (!talking || !conversationId) return false;
      setFind((f) => ({ ...f, open: true }));
      setFindKey((k) => k + 1);
      return true;
    },
    newItem: commands.find((c) => c.id === "new")?.run ?? (() => {}),
    settings: () => setShowSettings(true),
    mode: goMode,
    stop: streamingId && talking && chatHere ? () => void handleStop() : null,
    own: (dir) => talking && !!conversationId && stepOwn(dir),
    conv: (dir) => {
      if (appMode !== "chat" || studioMode || !sideOrder.length) return false;
      const i = conversationId ? sideOrder.indexOf(conversationId) : -1;
      const next = sideOrder[i < 0 ? (dir > 0 ? 0 : sideOrder.length - 1) : (i + dir + sideOrder.length) % sideOrder.length];
      if (next && next !== conversationId) void openConversation(next);
      return true;
    },
  };

  const picks = !offering ? null : (
      <ModelPicks
        {...begin}
        disabled={engineBusy}
        sizeOf={fmtGbFromMb}
        onPick={switchModel}
        onAll={
          chatModels.length > begin.recent.length + begin.others.length
            ? () => {
                void refreshModels();
                setShowModelMenu(true);
              }
            : undefined
        }
        onSetup={() => setShowSetup(true)}
      />
    );

  // Kept once opened, as it was left; drawn where it was opened from.
  const canvas = canvasKey && (
    <CanvasPage
      versions={canvasVersions}
      index={canvasIndex}
      busy={canvasBusy}
      held={canvasHeld}
      streamText={canvasStream}
      onSelectVersion={setCanvasIndex}
      onIterate={(instr) => void generateCanvasVersion("edit", instr)}
      onReset={() => {
        setCanvasVersions((vs) => (vs.length ? [vs[0]] : vs));
        setCanvasIndex(0);
      }}
      onManualEdit={(html) => {
        const at = canvasVersions.length;
        setCanvasVersions((vs) => [...vs, { html, note: t("canvasManualNote") }]);
        setCanvasIndex(at);
      }}
      onFix={(err) => void generateCanvasVersion("fix", err)}
      onStop={() => {
        canvasCancelRef.current = true;
        void cancelGeneration().catch(console.error);
      }}
      onExport={(html) => void exportHtmlFile("design.html", html).catch(console.error)}
      onOpenExternal={(html) => void openHtmlReport(html, "canvas").catch(console.error)}
      onBack={() => setCanvasOpen(false)}
      open={canvasOpen}
      sendKey={settings.sendKey}
      shown={page === "canvas"}
    />
  );

  return (
    <CanvasOpenContext.Provider value={openCanvas}>
    <CodeCollapseContext.Provider value={settings.chatCollapseCode}>
    <div className="app">
      <CommandPalette open={showCmdk} onClose={() => setShowCmdk(false)} commands={commands} searchSettings={paletteSettings} />
      <Exit>{showKeys && <ShortcutsSheet mac={IS_MACOS} onClose={() => setShowKeys(false)} />}</Exit>
      {dragging && (
        <div className="drop-overlay">
          <div className="drop-card">
            <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <path d="M12 16V4M12 4l-4 4M12 4l4 4" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" strokeLinecap="round" />
            </svg>
            <span>{showKb ? t("kbDropHere") : imageMode ? t("imgDropRef") : musicMode ? t("musDropScore") : t("dropToAttach")}</span>
          </div>
        </div>
      )}
      <CodeMode
        model={model}
        picks={picks}
        active={appMode === "code" && !studioMode}
        mac={IS_MACOS}
        onExportable={onCodeExportable}
        actionsRef={codeActions}
        headSlot={headSlot}
        page={canvasAt === "code" ? canvas : null}
        paged={canvasOpen && canvasAt === "code"}
        onLeavePage={() => {
          if (canvasAt === "code") setCanvasOpen(false);
        }}
        railW={shownSidebarW}
        railHidden={sideHidden}
        onRailResize={startSidebarResize}
        onRailReset={resetSidebarW}
        maxSteps={settings.codeMaxSteps}
        bashTimeout={settings.codeBashTimeout}
        ragTopK={settings.ragTopK}
        temperature={settings.codeTemperature}
        sampling={codeSampling}
        thinkBudget={settings.codeThinkBudget}
        // The sampling page's max length caps each step as it caps a reply.
        maxGenTokens={settings.limitTokens ? settings.maxTokens : 0}
        toolFormat={settings.codeToolFormat}
        toolFallback={settings.codeToolFallback}
        autoRunReadOnly={settings.codeAutoRunReadOnly}
        skills={settings.codeSkills}
        disabledSkills={settings.codeDisabledSkills}
        memoryEnabled={settings.codeMemory}
        groupByWorkspace={settings.codeGroupByWorkspace}
        liveCardsOpen={settings.codeLiveCardsOpen}
        collapseTools={settings.codeCollapseTools}
        allowedCommands={settings.codeAllowedCommands}
        sendKey={settings.sendKey}
        autoTitle={settings.autoTitle}
        onNotify={(sid, title, body) => tellDone({ kind: "code", id: sid }, title, body)}
        engineHeld={busy ? "chat" : loadingModel ? "load" : null}
        onActivity={setCodeAct}
        onGoChat={() => {
          setAppMode("chat");
          const run = chatRunRef.current;
          if (run && run.convId !== conversationId) void openConversation(run.convId);
        }}
      />

      <div className="body" style={appMode === "code" && !studioMode ? { display: "none" } : undefined}>
        <aside
          className={`sidebar ${sideHidden ? "folded" : ""}`}
          ref={asideRef}
          style={{ width: shownSidebarW, marginLeft: sideHidden ? -shownSidebarW : 0 }}
          inert={sideHidden || undefined}
        >
          {imageMode ? (
            <ImageSidebar studio={studio} busy={busy} notify={showNotice} />
          ) : musicMode ? (
            <MusicSidebar studio={music} busy={busy} notify={showNotice} />
          ) : (
          <>
          <button className="new-chat" onClick={handleNewChat} disabled={busy} title={`${t("newChat")} (${MOD}N)`}>
            <Icon name="plus" size={13} strokeWidth={2} /> {t("newChat")}
          </button>
          {conversations.length > 0 && (
            <div className="conv-search">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="M21 21l-4.3-4.3" strokeLinecap="round" />
              </svg>
              <input
                type="text"
                placeholder={t("searchConv")}
                value={convQuery}
                onChange={(e) => setConvQuery(e.target.value)}
              />
              {convQuery && (
                <button className="conv-search-clear" onClick={() => setConvQuery("")} title={t("cancel")}>
                  <Icon name="x" size={11} strokeWidth={2.2} />
                </button>
              )}
              <SelectToggle ms={convSel} />
            </div>
          )}
          <div className="conv-list">
            {visibleConvs.length === 0 ? (
              <div className="conv-empty">
                {conversations.length === 0 ? t("noConversations") : t("noMatches")}
              </div>
            ) : (
              convGroups.map((g) => (
              <div key={g.key} className="conv-group">
                {g.key !== "results" && <div className="conv-group-label">{t(RECENCY_LABEL[g.key])}</div>}
              {g.items.map((c) => (
                <ConvRow
                  key={c.id}
                  row={c}
                  active={c.id === conversationId && !convSel.selecting && (!page || page === "canvas")}
                  selecting={convSel.selecting}
                  picked={convSel.selected.has(c.id)}
                  state={c.id === chatGen ? "busy" : c.id === chatUnseen ? "done" : null}
                  draft={renamingId === c.id ? renameDraft : null}
                  actions={convActions}
                />
              ))}
              </div>
              ))
            )}
          </div>
          </>
          )}
          {!imageMode && <SelectBar ms={convSel} onDelete={() => void handleDeleteSelected()} busy={busy} />}
          <div className="side-status">
            <span className="ss-meta">v{__APP_VERSION__}</span>
          </div>
          <div
            className="sidebar-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label={t("resizeSidebar")}
            onPointerDown={startSidebarResize}
            onDoubleClick={resetSidebarW}
          />
        </aside>

        <div className="main" style={page && appMode === "chat" ? { display: "none" } : undefined}>
          {imageMode && model ? (
            <ImageStudio
              model={model}
              studio={studio}
              settings={settings}
              onSettings={(patch) => setSettings((cur) => ({ ...cur, ...patch }))}
              onOpenSettings={() => {
                setSettingsFocus("imageGen");
                setShowSettings(true);
              }}
              onPreview={setPreviewImg}
              notify={showNotice}
              sendKey={settings.sendKey}
            />
          ) : musicMode && model?.music ? (
            <MusicStudio
              model={model}
              studio={music}
              settings={settings}
              onSettings={(patch) => setSettings((cur) => ({ ...cur, ...patch }))}
              onOpenSettings={() => {
                setSettingsFocus("musicGen");
                setShowSettings(true);
              }}
              notify={showNotice}
              sendKey={settings.sendKey}
            />
          ) : (
          <>
          <div className="chat-wrap">
          <Exit>{find.open && appMode === "chat" && conversationId && (
            <FindBar
              key={findKey}
              query={find.q}
              onQuery={(q) => setFind((f) => ({ ...f, q, at: 0 }))}
              index={find.at}
              count={find.n}
              counted={find.of !== ""}
              onStep={stepFind}
              onClose={closeFind}
            />
          )}</Exit>
          <main className="chat" ref={scrollRef}>
            <BeforeCommit onBefore={noteCommit}>
            {messages.length === 0 ? (
              <div className="empty">
                <div className="empty-hero">
                  <div className="empty-greeting">{t(greetingKey())}</div>
                  <div className="empty-sub">
                    {loadingModel ? chipLoadingLabel : model ? t("readyMsg") : t("loadToStart")}
                  </div>
                </div>
              </div>
            ) : (
              messages.map((m, i) => {
                const regen = m.role === "assistant" && (
                  <button
                    className="user-edit"
                    title={t("regenTitle")}
                    aria-label={t("regenerate")}
                    onClick={() => regenerate(i)}
                    disabled={busy || !!codeAct.run}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9M19.5 4v5h-5" />
                    </svg>
                  </button>
                );
                return m.role === "assistant" ? (
                  <div key={m.id} className="msg assistant" data-mid={m.id}>
                    <AssistantMessage
                      content={m.content}
                      streaming={streamingId === m.id}
                      searching={streamingId === m.id ? searching : ""}
                      composing={streamingId === m.id && composing}
                      prefill={streamingId === m.id ? prefill : null}
                      hideThinking={askedNoThought.current.has(m.id)}
                      sources={m.sources}
                      onSkipThink={streamingId === m.id ? skipThought : undefined}
                    />
                    {/* It says so, with the way to ask again beside it, where
                        there was only an empty line. */}
                    {m.stoppedEmpty && (
                      <div className="reply-stopped">
                        {t("replyStopped")}
                        {regen}
                      </div>
                    )}
                    {m.sources && m.sources.length > 0 && <Sources sources={m.sources} />}
                    <div className="msg-foot">
                    {(() => {
                      const v = versionAt(branches, messages, i);
                      return v ? (
                        <VersionNav at={v.at} n={v.n} disabled={busy || !!codeAct.run} onTurn={(k) => void turnToVersion(i, k)} />
                      ) : null;
                    })()}
                    {streamingId !== m.id && m.content.trim() && (
                      <div className="msg-actions">
                        {/* Drawn as the question's are, the copy turning to a tick. */}
                        <UserCopy content={() => stripThink(m.content)} title={t("copyTitle")} />
                        {regen}
                        <button
                          className="user-edit"
                          title={t("forkTitle")}
                          aria-label={t("fork")}
                          onClick={() => handleFork(i)}
                        >
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <circle cx="6.5" cy="5.5" r="2.2" />
                            <circle cx="6.5" cy="18.5" r="2.2" />
                            <circle cx="17.5" cy="5.5" r="2.2" />
                            <path d="M6.5 7.7v8.6M17.5 7.7c0 4.8-3.6 6.3-9.4 8.9" />
                          </svg>
                        </button>
                        <button
                          className="user-edit"
                          title={speaking ? t("rereadStop") : t("rereadTitle")}
                          aria-label={speaking ? t("rereadStop") : t("reread")}
                          onClick={() => (speaking ? stopSpeaking() : speakText(m.content))}
                        >
                          {speaking ? (
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                              <rect x="6.5" y="6.5" width="11" height="11" rx="2" />
                            </svg>
                          ) : (
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z" />
                              <path d="M15.5 9.2a4 4 0 0 1 0 5.6M18.2 6.6a7.6 7.6 0 0 1 0 10.8" />
                            </svg>
                          )}
                        </button>
                      </div>
                    )}
                    {/* Once it is written, like the actions beside it. */}
                    {m.model && streamingId !== m.id && !m.stoppedEmpty && (
                      <span className="msg-model" title={m.model}>
                        {m.model}
                      </span>
                    )}
                    </div>
                  </div>
                ) : (
                  <div key={m.id} className="msg user" data-mid={m.id}>
                    {editingId === m.id ? (
                      <EditBox
                        text={m.content}
                        modEnter={settings.sendKey === "modEnter"}
                        busy={busy || !!codeAct.run}
                        onSend={(text) => void editUser(i, text)}
                        onCancel={() => setEditingId(null)}
                      />
                    ) : (
                      <>
                        {/* Pictures stand over the words, not in a frame with them. */}
                        {m.images && m.images.length > 0 && (
                          <span className={`msg-images over${m.images.length > 1 ? " many" : ""}`}>
                            {m.images.map((p) => (
                              <ImageThumb key={p} path={p} size={m.images!.length > 1 ? 168 : 280} onOpen={() => setPreviewImg(p)} />
                            ))}
                          </span>
                        )}
                        <div className="bubble" data-copy={m.content}>
                          <UserText content={m.content} expandLabel={t("expandAll")} collapseLabel={t("collapseText")} />
                        </div>
                        {(() => {
                          const v = versionAt(branches, messages, i);
                          return (
                        <div className={`user-actions${v ? " has-versions" : ""}`}>
                          {v && (
                            <VersionNav at={v.at} n={v.n} disabled={busy || !!codeAct.run} onTurn={(k) => void turnToVersion(i, k)} />
                          )}
                          <UserCopy content={m.content} title={t("copyMsg")} />
                          {!busy && (
                            <button
                              className="user-edit"
                              title={t("editMsg")}
                              onClick={() => setEditingId(m.id)}
                            >
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                                <path d="M14.5 5.5l4 4M4 20l1-4L16 5a2 2 0 0 1 3 3L8 19l-4 1z" strokeLinecap="round" strokeLinejoin="round" />
                              </svg>
                            </button>
                          )}
                        </div>
                          );
                        })()}
                      </>
                    )}
                  </div>
                );
              })
            )}
            </BeforeCommit>
          </main>
          <JumpBottom
            shown={showJump && messages.length > 0}
            title={t("jumpLatest")}
            onClick={() => {
              followRef.current = true;
              scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
            }}
          />
          </div>

          <footer className="composer" ref={footRef}>
            {/* A Code turn or a load has the engine: the box takes typing,
                sending waits — and the tab on the box's top edge says where
                the turn is, or that a model is loading. */}
            <div className={`cm-above${fresh ? " float" : ""}`}>
            <div className="cm-above-in">
            <Exit ms={260} collapse>
              {codeAct.run ? (
                <BusyNote
                  dock
                  text={codeHeldText}
                  go={t("busyGo")}
                  onGo={() => {
                    const id = codeRunRef.current?.sid;
                    setAppMode("code");
                    if (id) codeActions.current?.openSession(id);
                  }}
                />
              ) : loadingModel ? (
                <BusyNote dock text={t("busyLoad")} />
              ) : chatRun && !chatHere ? (
                <BusyNote
                  dock
                  text={t("busyChatConv", {
                    title: conversations.find((c) => c.id === chatRun.convId)?.title || t("newChat"),
                  })}
                  go={t("busyGo")}
                  onGo={() => void openConversation(chatRun.convId)}
                />
              ) : null}
            </Exit>
            </div>
            </div>
            {/* One box, as Code's and the studios' are: the message, and under
                it what goes with it — the + menu, how deep a model that can
                think does, the switches that are on for the next message (each
                turned off from here), how the last one ran, the mic and Send. A click on the box's own ground is a click on the text. */}
            <div className="input-row cbox" onMouseDown={focusBoxText}>
              <Exit ms={200} collapse>{(attachment || attachError || attachingHere) && (
                <div className="attach-bar">
                  {attachingHere ? (
                    <div className="attach-chip" role="status">
                      <span className="attach-name attach-reading">{t("attachReading", { name: attaching!.name })}</span>
                      <button
                        className="attach-remove"
                        title={t("removeAttach")}
                        onClick={() => {
                          attachSeq.current++;
                          setAttaching(null);
                        }}
                      >
                        <Icon name="x" size={11} strokeWidth={2.2} />
                      </button>
                    </div>
                  ) : null}
                  {[docBeside, attachment].map((a) => a && (a.kind === "vision" && a.path ? (
                    // The picture itself, large enough to tell which it is.
                    <span className="attach-pic" key={a.path} title={a.name}>
                      <ImageThumb path={a.path} size={56} onOpen={() => setPreviewImg(a.path!)} />
                      <button className="attach-pic-x" title={t("removeAttach")} aria-label={t("removeAttach")} onClick={() => dropAttachment(a)}>
                        <Icon name="x" size={10} strokeWidth={2.4} />
                      </button>
                    </span>
                  ) : (
                    <div className="attach-chip" key={a.path ?? a.name}>
                      <span className="attach-name">
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                          style={{ verticalAlign: "-2px", marginRight: "5px" }}
                        >
                          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
                          <path d="M14 3v5h5" />
                        </svg>
                        {a.name}
                      </span>
                      <span className="attach-meta" title={a === chatDoc && docShown !== null ? t("attachCutTip") : undefined}>
                        {attachMeta(a)}
                      </span>
                      <button className="attach-remove" title={t("removeAttach")} onClick={() => dropAttachment(a)}>
                        <Icon name="x" size={11} strokeWidth={2.2} />
                      </button>
                    </div>
                  )))}
                  {attachError && <span className="attach-error">{attachError}</span>}
                </div>
              )}</Exit>
              <textarea
                ref={inputRef}
                data-composer
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={onKeyDown}
                onPaste={(e) => {
                  void pastedFile(e)
                    .then((path) => {
                      if (path) attachDropped.current(path, 0);
                    })
                    .catch((err) => setAttachError(String(err)));
                }}
                placeholder={
                  !model
                    ? t("inputPhNoModel")
                    : webDesign
                      ? t("inputPhDesign")
                      : webEnabled
                        ? t("inputPhWeb")
                        : narrow
                          ? t("inputPhShort")
                          : settings.sendKey === "modEnter"
                            ? t("inputPhMod", { mod: MOD })
                            : t("inputPh")
                }
                rows={1}
              />
              <div className="cbar">
                <div className="tools-wrap">
                  <button
                    className={`tool-toggle ${showToolsMenu ? "active" : ""}`}
                    title={t("toolsMenu")}
                    onClick={() => setShowToolsMenu((v) => !v)}
                  >
                    <svg
                      width="20"
                      height="20"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      aria-hidden="true"
                    >
                      <path d="M12 5v14M5 12h14" strokeLinecap="round" />
                    </svg>
                  </button>
                  <Exit>{showToolsMenu && (
                    <div className="tools-menu" ref={keepInWindow}>
                      <button
                        className="tool-item"
                        onClick={() => {
                          setShowToolsMenu(false);
                          handleAttach();
                        }}
                        disabled={!!attaching}
                      >
                        <svg className="ti-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                          <path d="M21.5 11.5l-9 9a5.5 5.5 0 0 1-7.8-7.8l9-9a3.6 3.6 0 1 1 5.1 5.1l-9 9a1.8 1.8 0 0 1-2.5-2.5l8.3-8.3" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                        <span className="ti-label">{t("toolAttach")}</span>
                      </button>
                      {/* Knowledge base group — hover reveals retrieve / manage */}
                      <div className="tool-group">
                        <div className={`tool-item tool-parent ${ragEnabled ? "on" : ""}`}>
                          <svg className="ti-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                            <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" strokeLinecap="round" />
                            <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" strokeLinejoin="round" />
                          </svg>
                          <span className="ti-label">{t("toolKbGroup")}</span>
                          <span className="ti-check">{ragEnabled ? <Icon name="check" size={12} strokeWidth={2.4} /> : ""}</span>
                          <span className="ti-caret">›</span>
                        </div>
                        <div className="tool-submenu">
                          <button
                            className={`tool-item ${ragEnabled ? "on" : ""}`}
                            onClick={toggleKb}
                          >
                            <span className="ti-label">{t("toolKb")}</span>
                            <span className="ti-check">{ragEnabled ? <Icon name="check" size={12} strokeWidth={2.4} /> : ""}</span>
                          </button>
                          <button
                            className="tool-item"
                            onClick={() => {
                              setShowToolsMenu(false);
                              setShowKb(true);
                            }}
                          >
                            <span className="ti-label">{t("toolKbManage")}</span>
                          </button>
                        </div>
                      </div>
                      {/* Web group — hover reveals Deep Research / web search */}
                      <div className="tool-group">
                        <div className={`tool-item tool-parent ${webEnabled ? "on" : ""}`}>
                          <svg className="ti-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                            <circle cx="12" cy="12" r="9" />
                            <path d="M3 12h18" />
                            <path d="M12 3c2.6 2.7 2.6 15.3 0 18M12 3c-2.6 2.7-2.6 15.3 0 18" />
                          </svg>
                          <span className="ti-label">{t("toolWebGroup")}</span>
                          <span className="ti-check">{webEnabled ? <Icon name="check" size={12} strokeWidth={2.4} /> : ""}</span>
                          <span className="ti-caret">›</span>
                        </div>
                        <div className="tool-submenu">
                          <button
                            className="tool-item"
                            onClick={openResearch}
                          >
                            <svg className="ti-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                              <circle cx="11" cy="11" r="7" />
                              <path d="M21 21l-4.3-4.3" strokeLinecap="round" />
                            </svg>
                            <span className="ti-label">{t("toolDeepResearch")}</span>
                          </button>
                          <button
                            className={`tool-item ${webEnabled ? "on" : ""}`}
                            onClick={() => {
                              setWebEnabled(!webEnabled);
                            }}
                          >
                            <span className="ti-label">{t("toolWeb")}</span>
                            <span className="ti-check">{webEnabled ? <Icon name="check" size={12} strokeWidth={2.4} /> : ""}</span>
                          </button>
                        </div>
                      </div>
                      <button
                        className={`tool-item ${webDesign ? "on" : ""}`}
                        onClick={() => setWebDesign((v) => !v)}
                      >
                        <svg className="ti-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                          <rect x="3" y="4.5" width="18" height="15" rx="2" />
                          <path d="M3 9h18" strokeLinecap="round" />
                          <path d="M6 6.7h.01M8.4 6.7h.01" strokeLinecap="round" />
                        </svg>
                        <span className="ti-label">{t("toolDesign")}</span>
                        <span className="ti-check">{webDesign ? <Icon name="check" size={12} strokeWidth={2.4} /> : ""}</span>
                      </button>
                      <>
                        <div className="tools-sep" />
                        {/* Voice group — the two ways a reply reaches your ears
                            are one idea with two settings, not two tools. */}
                        <div className="tool-group">
                          <div className={`tool-item tool-parent ${speakReplies ? "on" : ""}`}>
                            <svg className="ti-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                              <path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4z" strokeLinejoin="round" />
                              <path d="M15.5 8.5a4.2 4.2 0 0 1 0 7" strokeLinecap="round" />
                            </svg>
                            <span className="ti-label">{t("toolVoiceGroup")}</span>
                            <span className="ti-check">{speakReplies ? <Icon name="check" size={12} strokeWidth={2.4} /> : ""}</span>
                            <span className="ti-caret">›</span>
                          </div>
                          <div className="tool-submenu">
                            <button
                              className={`tool-item ${speakReplies ? "on" : ""}`}
                              onClick={() => {
                                if (speaking) stopSpeaking();
                                else if (speakReplies) stopSpeaking();
                                setSpeakReplies((v) => !v);
                              }}
                            >
                              <svg className="ti-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                                <path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4z" strokeLinejoin="round" />
                                <path d="M15.5 8.5a4.2 4.2 0 0 1 0 7" strokeLinecap="round" />
                              </svg>
                              <span className="ti-label">{t("speakAloud")}</span>
                              <span className="ti-check">{speakReplies ? <Icon name="check" size={12} strokeWidth={2.4} /> : ""}</span>
                            </button>
                            <button className="tool-item" onClick={openLive} disabled={!model || !!liveHeld} title={liveHeld ?? undefined}>
                              <svg className="ti-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                                <circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" />
                                <path d="M7.5 7.5a6 6 0 0 0 0 9M16.5 7.5a6 6 0 0 1 0 9" strokeLinecap="round" />
                              </svg>
                              <span className="ti-label">{t("liveStart")}</span>
                            </button>
                          </div>
                        </div>
                      </>
                    </div>
                  )}</Exit>
                </div>
                <ThinkPicker
                  chat
                  model={model}
                  thinkMode={thinkOn ? "on" : "off"}
                  rung={effortRung}
                  disabled={false}
                  mac={IS_MACOS}
                  onPick={(to) => {
                    // Of a model that only thinks, the switch says nothing:
                    // it stays as it was left for the others.
                    if (!model?.thinkOnly) setThinkEnabled(to !== "off");
                    if (to !== "off" && to !== "on") setEffort(to);
                  }}
                />
                {(() => {
                  const flags: { key: string; icon: React.ReactNode; label: string; off: () => void }[] = [];
                  const ico = (d: React.ReactNode) => (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
                  );
                  if (webEnabled)
                    flags.push({
                      key: "web",
                      icon: ico(<><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3c2.6 2.7 2.6 15.3 0 18M12 3c-2.6 2.7-2.6 15.3 0 18" /></>),
                      label: t("toolWeb"),
                      off: () => setWebEnabled(false),
                    });
                  if (ragEnabled)
                    flags.push({
                      key: "kb",
                      icon: ico(<><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" /><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" /></>),
                      label: t("flagKb"),
                      off: () => setRagEnabled(false),
                    });
                  if (webDesign)
                    flags.push({
                      key: "design",
                      icon: ico(<><rect x="3" y="4.5" width="18" height="15" rx="2" /><path d="M3 9h18" /></>),
                      label: t("flagDesign"),
                      off: () => setWebDesign(false),
                    });
                  if (speakReplies)
                    flags.push({
                      key: "speak",
                      icon: ico(<><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4z" /><path d="M15.5 8.5a4.2 4.2 0 0 1 0 7" /></>),
                      label: t("flagSpeak"),
                      off: () => {
                        stopSpeaking();
                        setSpeakReplies(false);
                      },
                    });
                  if (flags.length === 0) return null;
                  return (
                    <div className="flags">
                      {flags.map((f) => (
                        <button
                          key={f.key}
                          type="button"
                          className="flag"
                          onClick={f.off}
                          title={`${t("chipOff")} · ${f.label}`}
                          aria-label={`${t("chipOff")} ${f.label}`}
                        >
                          <span className="flag-ico">{f.icon}</span>
                          <span className="flag-x"><Icon name="x" size={10} strokeWidth={2.4} /></span>
                          <span className="flag-label">{f.label}</span>
                        </button>
                      ))}
                    </div>
                  );
                })()}
                <span className="cbar-gap" />
                {(liveStats || (stats && (!stats.restored || (stats.nCtx ?? model?.nCtx)))) && (
                  <div className="stats">
                    {liveStats ? (
                      // The reply being written: its count and rate as they grow.
                      <span className="stats-text stats-live">
                        <span>{liveStats.tokens} tokens</span>
                        {liveStats.tps > 0 && <span>{` · ${liveStats.tps.toFixed(1)} tok/s`}</span>}
                      </span>
                    ) : stats && !stats.restored && (
                      <span className="stats-text">
                        <span>{stats.completionTokens} tokens</span>
                        <span>{` · ${stats.tokensPerSecond.toFixed(1)} tok/s`}</span>
                        {/* Why it ended, once it has. */}
                        {stats.stopReason && !streamingId ? (
                          <span
                            className={`stop-reason ${
                              stats.stopReason === "context" || stats.stopReason === "length"
                                ? "warn"
                                : ""
                            }`}
                          >
                            {" · "}
                            {stats.stopReason === "eos"
                              ? t("stopEos")
                              : stats.stopReason === "length"
                                ? t("stopLength")
                                : stats.stopReason === "context"
                                  ? t("stopContext")
                                  : stats.stopReason === "stop"
                                    ? t("stopStop")
                                    : stats.stopReason === "cancelled"
                                      ? t("stopCancelled")
                                      : stats.stopReason}
                          </span>
                        ) : null}
                      </span>
                    )}
                    {stats && (stats.nCtx ?? model?.nCtx) ? (
                      <ContextRing
                        used={stats.promptTokens + stats.completionTokens}
                        total={(stats.nCtx ?? model?.nCtx)!}
                      />
                    ) : null}
                  </div>
                )}
                <button
                  className={`mic-btn ${recorder ? "recording" : ""}`}
                  title={recorder ? t("micStop") : t("micStart")}
                  onClick={handleMic}
                  disabled={transcribing}
                >
                    {transcribing ? (
                      <span className="mini-spinner" />
                    ) : recorder ? (
                      <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
                        <rect x="5" y="5" width="14" height="14" rx="3" fill="currentColor" />
                      </svg>
                    ) : (
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        aria-hidden="true"
                      >
                        <rect x="9" y="3" width="6" height="11" rx="3" />
                        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" strokeLinecap="round" />
                      </svg>
                    )}
                </button>
                {busy && chatHere ? (
                  <button className="send-btn stop" onClick={handleStop} title={t("stopTitle")}>
                    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
                      <rect x="6" y="6" width="12" height="12" rx="3" fill="currentColor" />
                    </svg>
                  </button>
                ) : (
                  <button
                    className="send-btn"
                    onClick={() => handleSend()}
                    disabled={!input.trim() || !!codeAct.run || busy || loadingModel || attachingHere}
                    title={t("sendTitle")}
                  >
                    <IconSendUp size={20} />
                  </button>
                )}
              </div>
            </div>
          </footer>
          {fresh && (
            <div className="fresh-below">
              {picks}
              {model && (
                <>
                  <div className="suggestions">
                    {ideas.map((s, i) => (
                      <button
                        key={`${s.en}|${i}`}
                        className="suggestion"
                        onClick={() => {
                          // Into the box to be sent or changed, with the caret at its end.
                          const text = s[lang];
                          setInput(text);
                          requestAnimationFrame(() => {
                            const box = inputRef.current;
                            if (!box) return;
                            box.focus();
                            box.setSelectionRange(text.length, text.length);
                          });
                        }}
                      >
                        <span className="suggestion-kind">{t(SUGGEST_KIND_KEY[s.kind])}</span>
                        <span className="suggestion-text">{s[lang]}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}
              <div className="fresh-foot">
                {model && (
                  <button type="button" className="suggestions-more" onClick={redrawIdeas}>
                    <Icon name="refresh" size={12} strokeWidth={1.9} />
                    {t("sgMore")}
                  </button>
                )}
                {!model && !loadingModel && modelsListed && chatModels.length > 0 && (
                  <button type="button" className="suggestions-more" onClick={() => setShowSetup(true)}>
                    <Icon name="sparkle" size={12} strokeWidth={1.9} />
                    {t("setupBtn")}
                  </button>
                )}
                <button className="cmdk-hint-chip" onClick={() => setShowCmdk(true)}>
                  <kbd>{IS_MACOS ? "⌘" : "Ctrl"}</kbd>
                  <kbd>K</kbd>
                  <span>{t("cmdkHint")}</span>
                </button>
              </div>
            </div>
          )}
          </>
          )}
        </div>
        {researched && (
          <ResearchPage
            shown={page === "research"}
            sendKey={settings.sendKey}
            model={model}
            onBack={leavePage}
            onLockChange={lockForPanel}
            held={codeHeldPanel}
          />
        )}
        {kbAsk && (
          <ResearchPage
            mode="kb"
            shown={page === "kbreport"}
            ask={kbAsk}
            model={model}
            onBack={leavePage}
            onLockChange={lockForPanel}
            held={codeHeldPanel}
          />
        )}
        {canvasAt === "chat" && canvas}
      </div>
      {/* The top row belongs to the columns under it: over the sidebar, the
          window's own controls and the mode switch, sized with the sidebar;
          over the working area, its title and the app's buttons, floating on
          the panel with the transcript passing under them — no bar across
          the window. After the panels in the page so it paints over them
          without a stacking context of its own (the window buttons must
          stay above Live mode and every dialog). */}
      <header className="titlebar">
        <div
          ref={tbSideRef}
          className={`tb-side ${sideHidden ? "folded" : ""}`}
          data-tauri-drag-region
          style={{ width: sideHidden ? tbFoldedW || undefined : shownSidebarW }}
        >
          <div className="brand" data-tauri-drag-region>Chaty</div>
          <button
            className="mode-tab side-toggle"
            onClick={toggleSide}
            title={`${sideHidden ? t("sideShow") : t("sideHide")} (${MOD}\\)`}
            aria-label={sideHidden ? t("sideShow") : t("sideHide")}
            aria-pressed={!sideHidden}
          >
            <Icon name="sidebar" size={15} strokeWidth={1.7} />
          </button>
          {imageMode ? (
            // Loading an image model IS the mode switch: chat and Code need a
            // language model, so the studio is the one mode there is.
            <div className="mode-switch" role="tablist" aria-label={t("modeSwitch")}>
              <button className="mode-tab active" role="tab" aria-selected title={t("imgModeTip")} aria-label={t("modeImage")}>
                <Icon name="image" size={15} strokeWidth={1.7} />
              </button>
            </div>
          ) : musicMode ? (
            // So is loading a music model: the music studio is the mode.
            <div className="mode-switch" role="tablist" aria-label={t("modeSwitch")}>
              <button className="mode-tab active" role="tab" aria-selected title={t("musModeTip")} aria-label={t("modeMusic")}>
                <Icon name="music" size={15} strokeWidth={1.7} />
              </button>
            </div>
          ) : (
            <div className="mode-switch" role="tablist" aria-label={t("modeSwitch")}>
              <button
                // Away from chat: a reply being written there, or finished
                // while you were away — the same hairline as the Code tab's.
                className={`mode-tab ${appMode === "chat" ? "active" : ""} ${(appMode !== "chat" || page) && chatMark ? `tab-${chatMark}` : ""}`}
                role="tab"
                aria-selected={appMode === "chat"}
                onClick={() => goMode("chat")}
                title={t("modeChat")}
                aria-label={t("modeChat")}
              >
                <Icon name="chat" size={15} strokeWidth={1.7} />
              </button>
              <button
                // Away from Code: a turn running there, waiting on you, or
                // finished while you were here — a hairline under the tab.
                className={`mode-tab ${appMode === "code" ? "active" : ""} ${(appMode !== "code" || page) && codeAct.mark ? `tab-${codeAct.mark}` : ""}`}
                role="tab"
                aria-selected={appMode === "code"}
                onClick={() => goMode("code")}
                title={t("modeCode")}
                aria-label={t("modeCode")}
              >
                <Icon name="code" size={15} strokeWidth={1.7} />
              </button>
            </div>
          )}
        </div>

        <div className={`tb-main ${tbFit}`} ref={tbMainRef} data-tauri-drag-region>
        {/* What's open, as the panel's title: the conversation, the image or
            music session. Code puts its workspace here instead (headSlot). */}
        {page ? (
          // A page of its own says what it is, and is the way back.
          <button
            type="button"
            className="tb-title tb-title-btn tb-back"
            onClick={leavePage}
            disabled={panelRun && page !== "canvas"}
            title={t("pageBack")}
          >
            <Icon name="chevron-left" size={14} strokeWidth={2} />
            <span className="tb-title-text">{t(page === "canvas" ? "canvasTitle" : page === "research" ? "drTitle" : "kbReportTitle")}</span>
          </button>
        ) : !(appMode === "code" && !studioMode) && (
          (() => {
            const title = imageMode
              ? studio.session?.title ?? ""
              : musicMode
                ? music.session?.title ?? ""
                : conversations.find((c) => c.id === conversationId)?.title ?? "";
            // A conversation's title opens what you said in it (ConvOutline).
            return studioMode ? (
              // The whole of a long title on hover: the row cuts it short.
              <div className="tb-title" data-tauri-drag-region title={title || undefined}>
                {title}
              </div>
            ) : (
              <ConvOutline
                key={conversationId ?? ""}
                title={title}
                items={outlineItems}
                whereAmI={ownAt}
                onPick={jumpToMessage}
                keysHint={IS_MACOS ? "⌥↑ ⌥↓" : "Alt+↑ Alt+↓"}
              />
            );
          })()
        )}
        <div className="tb-slot" ref={setHeadSlot} data-tauri-drag-region />

        <div className="model-wrap">
          <button
            ref={chipRef}
            className={`model-chip ${model ? "loaded" : ""}${loadingModel ? " loading" : ""}`}
            onClick={() => {
              if (!showModelMenu) void refreshModels();
              setShowModelMenu((v) => !v);
            }}
            title={t("changeModel")}
          >
            {/* Keyed by what it shows: a new state comes in (see .chip-swap)
                rather than its words changing in place. */}
            <span key={chipKey} className="chip-swap">
            {loadingModel ? (
              <>
                <span className="chip-name chip-loading">{chipLoadingLabel}</span>
                {loadProgress?.phase === "weights" || loadProgress?.phase === "rewrite" ? (
                  <span className="chip-meta chip-pct">{Math.round(loadProgress.frac * 100)}%</span>
                ) : null}
              </>
            ) : model ? (
              <>
                <span className="chip-name">{model.name.replace(/\.gguf$/i, "")}</span>
                {model.kind === "image" ? <span className="chip-meta chip-img">{t("imageBadge")}</span> : null}
                {model.kind === "music" ? <span className="chip-meta chip-img chip-music">{t("musicBadge")}</span> : null}
                {model.paramsB ? (
                  <span className="chip-meta">{model.paramsB.toFixed(1)}B</span>
                ) : null}
                {model.sizeMb ? (
                  <span className="chip-meta">{fmtGbFromMb(model.sizeMb)}</span>
                ) : null}
              </>
            ) : (
              <span className="chip-name">{t("noModel")}</span>
            )}
            </span>
            <span className={`chip-caret ${showModelMenu ? "open" : ""}`}><Icon name="chevron-down" size={11} strokeWidth={2} /></span>
            {/* A download going on, store open or not: a hairline under the
                chip, filling as it comes in. */}
            <span className={`chip-dl ${dlFrac !== null ? "on" : ""}`} aria-hidden="true">
              <span style={{ transform: `scaleX(${dlFrac ?? 0})` }} />
            </span>
          </button>
          <Exit>{showModelMenu && (
            <div className="model-menu">
              <div className="model-menu-head">
                {/* Many models: typed to find one, Enter loads the first that
                    matches. A few: the folder's name, as before. */}
                {availableModels.length > 6 ? (
                  <input
                    className="model-menu-filter"
                    autoFocus
                    value={modelFilter}
                    placeholder={t("modelFilterPh")}
                    onChange={(e) => setModelFilter(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !imeEnter(e)) {
                        const hit = menuGroups.flatMap(([, l]) => l).find((m) => m.path !== model?.path);
                        if (hit && modelFilter.trim() && !engineBusy) switchModel(hit.path);
                      } else if (e.key === "Escape") {
                        e.stopPropagation();
                        if (modelFilter) setModelFilter("");
                        else setShowModelMenu(false);
                      }
                    }}
                  />
                ) : (
                  <span>{t("modelsHeader")}</span>
                )}
                <button
                  className="model-menu-refresh"
                  onClick={() => void refreshModels()}
                  title={t("refreshModels")}
                  aria-label={t("refreshModels")}
                >
                  <Icon name="refresh" size={13} strokeWidth={1.9} />
                </button>
              </div>
              <Exit ms={220} collapse>
                {(busy || codeAct.run) && !loadingModel ? (
                  <div className="model-menu-busy" title={t("busyModel")}>
                    <span>{t("busyModelMenu")}</span>
                  </div>
                ) : null}
              </Exit>
              <div className="model-menu-list">
                {availableModels.length === 0 ? (
                  <div className="model-menu-empty">{t("noModelsFound")}</div>
                ) : menuGroups.length === 0 ? (
                  <div className="model-menu-empty">{t("modelFilterNone")}</div>
                ) : (
                  menuGroups.map(([kind, list]) => (
                    <div key={kind} className="mm-group" role="group" aria-label={menuGroups.length > 1 ? t(MM_GROUP_KEY[kind]) : undefined}>
                      {/* What a model is for is said once, over its kind, when the
                          folder holds more than one kind; not on every row. */}
                      {menuGroups.length > 1 ? <div className="mm-group-head">{t(MM_GROUP_KEY[kind])}</div> : null}
                      {list.map((m) => {
                        const active = model?.path === m.path;
                        return (
                          <div
                            key={m.path}
                            className={`model-menu-item ${active ? "active" : ""}`}
                          >
                            <button
                              className="mm-pick"
                              onClick={() => switchModel(m.path)}
                              disabled={engineBusy}
                              title={m.path}
                            >
                              {/* As the chip names it: the file's extension says nothing the list doesn't. */}
                              <span className="mm-name">{m.name.replace(/\.gguf$/i, "")}</span>
                              {m.format === "mlx" ? (
                                <span className="mm-fmt" title={t("mlxBadgeTip")}>
                                  MLX
                                </span>
                              ) : null}
                              {m.mmproj || m.vision ? (
                                <span className="mm-vision" title={t("visionBadgeTip")}>
                                  {t("visionBadge")}
                                </span>
                              ) : null}
                              {isCutShort(m) ? (
                                <span className="mm-warn" title={t("cutShortBadgeTip", { files: (m.missing ?? []).join(", ") })}>{t("cutShortBadge")}</span>
                              ) : null}
                              {m.kind === "image" && menuGroups.length < 2 ? (
                                <span className="mm-img" title={m.family ? `${t("imageBadgeTip")} · ${m.family}` : t("imageBadgeTip")}>
                                  {t("imageBadge")}
                                </span>
                              ) : null}
                              {m.kind === "image" && (m.missing ?? []).some((role) => !settings.imgComponents[m.path]?.[role]) ? (
                                <span className="mm-warn" title={t("imgMissingBadgeTip")}>{t("missingBadge")}</span>
                              ) : null}
                              {m.kind === "music" && menuGroups.length < 2 ? (
                                <span className="mm-img mm-music" title={m.family ? `${t("musicBadgeTip")} · ${m.family}` : t("musicBadgeTip")}>
                                  {t("musicBadge")}
                                </span>
                              ) : null}
                              {m.kind === "music" && (m.missing ?? []).length > 0 ? (
                                <span className="mm-warn" title={t("musMissingBadgeTip")}>{t("missingBadge")}</span>
                              ) : null}
                              {!active && keptHere.has(m.path) ? (
                                <span className="mm-kept" title={t(appMode === "code" ? "keptCacheTipCode" : "keptCacheTipChat")}>
                                  {t("keptCacheBadge")}
                                </span>
                              ) : null}
                              {m.sizeMb ? (
                                <span className="mm-size">{fmtGbFromMb(m.sizeMb)}</span>
                              ) : null}
                            </button>
                            <span className="mm-trail">
                              {active ? (
                                <Icon name="check" size={13} strokeWidth={2.1} className="mm-check" />
                              ) : (
                                <button
                                  className="mm-del"
                                  onClick={() => void handleDeleteModel(m)}
                                  disabled={busy}
                                  title={t("deleteModelFile")}
                                  aria-label={t("deleteModelFile")}
                                >
                                  <Icon name="x" size={11} strokeWidth={2.2} />
                                </button>
                              )}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ))
                )}
              </div>
              <div className="model-menu-actions">
                <button className="model-menu-file" onClick={handleLoadFolder} disabled={engineBusy}>
                  <Icon name="plus" size={14} />
                  {t("loadFromFolder")}
                </button>
                <button
                  className="model-menu-file"
                  onClick={() => {
                    setShowModelMenu(false);
                    setShowDownload(true);
                  }}
                >
                  <Icon name="download" size={14} />
                  {t("dlTitle")}
                  {dlFrac !== null && <span className="mm-dl-pct">{t("dlMenuProgress", { pct: String(Math.floor(dlFrac * 100)) })}</span>}
                </button>
                <button
                  className="model-menu-file"
                  onClick={() => {
                    setShowModelMenu(false);
                    openModelsFolder();
                  }}
                >
                  <Icon name="folder" size={14} />
                  {t("openModelsDir")}
                </button>
                {model && (
                  <button
                    className="model-menu-file model-menu-eject"
                    onClick={handleEject}
                    disabled={engineBusy}
                    title={t("ejectModel")}
                  >
                    <Icon name="eject" size={14} />
                    {t("ejectModel")}
                  </button>
                )}
              </div>
            </div>
          )}</Exit>
        </div>
        {/* Stop a load at any stage. It comes in beside the chip as a load
            starts, its width opening, and closes again as it ends — the
            chip moves over smoothly rather than jumping. */}
        <button
          type="button"
          className={`load-cancel ${loadingModel && loadTarget?.kind !== "eject" ? "on" : ""}`}
          onClick={() => void cancelModelLoad().catch(console.error)}
          title={t("loadCancel")}
          aria-label={t("loadCancel")}
          tabIndex={loadingModel ? 0 : -1}
          aria-hidden={loadingModel ? undefined : true}
        >
          <Icon name="x" size={11} strokeWidth={2.3} />
        </button>

        <div className="settings-wrap">
          <button
            className={`icon-btn ${showModelInfo ? "active" : ""}`}
            onClick={() => setShowModelInfo((v) => !v)}
            title={t("miTitleBtn")}
            disabled={!model}
          >
            <svg
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="9" />
              <path d="M12 11v5" strokeLinecap="round" />
              <circle cx="12" cy="7.6" r="0.7" fill="currentColor" stroke="none" />
            </svg>
          </button>
          <Exit>{showModelInfo && (
            <ModelInfoPanel model={model} onClose={() => setShowModelInfo(false)} />
          )}</Exit>
        </div>

        {!studioMode && !page && (appMode === "code" ? codeExport !== null : messages.length > 0) && (
          <div className="settings-wrap">
            <button
              className={`icon-btn ${showExport ? "active" : ""}`}
              onClick={() => setShowExport((v) => !v)}
              title={appMode === "code" ? t("exportSessionTitle") : t("exportTitle")}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                <path d="M12 3v12M12 15l-4-4M12 15l4-4" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" strokeLinecap="round" />
              </svg>
            </button>
            {showExport && (
              <>
                <div className="popover-backdrop" onClick={() => setShowExport(false)} />
                <div className="export-menu">
                  {appMode === "code" ? (
                    <button
                      onClick={() => {
                        setShowExport(false);
                        void codeExport?.().catch((e) => {
                          console.error(e);
                          showNotice("error", t("exportFailed"));
                        });
                      }}
                    >
                      {t("exportTrace")}
                    </button>
                  ) : (
                    <>
                      <button onClick={() => exportConversation("md")}>{t("exportMd")}</button>
                      <button onClick={() => exportConversation("json")}>{t("exportJson")}</button>
                      <button onClick={() => void exportConversationPage()}>{t("exportPage")}</button>
                      <button onClick={() => void exportConversationPdf()}>{t("exportPdf")}</button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        <div className="settings-wrap">
          <button
            className={`icon-btn ${showHardware ? "active" : ""}`}
            onClick={() => setShowHardware((v) => !v)}
            title={t("hwTitleBtn")}
          >
            <svg
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              aria-hidden="true"
            >
              <rect x="7" y="7" width="10" height="10" rx="1.5" />
              <path
                d="M10 4v2M14 4v2M10 18v2M14 18v2M4 10h2M4 14h2M18 10h2M18 14h2"
                strokeLinecap="round"
              />
            </svg>
          </button>
          <Exit>{showHardware && (
            <HardwarePanel model={model} onClose={() => setShowHardware(false)} />
          )}</Exit>
        </div>

        <div className="settings-wrap">
          <button
            className={`icon-btn ${showSettings ? "active" : ""}`}
            onClick={() => setShowSettings((v) => !v)}
            aria-label={t("settingsTitle")}
            title={`${t("settingsTitle")} (${MOD},)`}
          >
            <svg
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </button>
          <SettingsPanel
            open={showSettings}
            value={settings}
            onChange={setSettings}
            onClose={() => {
              setShowSettings(false);
              setSettingsFocus(null);
              setSettingsRow(null);
            }}
            mode={imageMode ? "image" : musicMode ? "music" : "chat"}
            imageModel={imageMode ? model : null}
            musicModel={musicMode ? model : null}
            chatModel={imageMode || musicMode ? null : model}
            onManageMusicComponents={
              musicMode && model
                ? () => {
                    setShowSettings(false);
                    setMusicCompFor({ path: model.path, loadAfter: false });
                  }
                : undefined
            }
            onMusicHistoryCleared={music.cleared}
            focusCat={settingsFocus}
            focusRow={settingsRow}
            onManageComponents={
              // An MLX image model's folder holds all of its parts.
              imageMode && model && model.image?.engine !== "mlx"
                ? () => {
                    setShowSettings(false);
                    setCompFor({ path: model.path, loadAfter: false });
                  }
                : undefined
            }
            onImageHistoryCleared={studio.cleared}
            maxTokensLimit={Math.max(1024, model?.nCtx ?? 4096)}
            ctxTrainLimit={model?.nCtxTrain}
            layersLimit={model?.nLayer}
            specSupported={model?.speculative}
            onReloadModel={
              model && (!loadedWith || loadSig(settings, loadedWith.imagePath) !== loadedWith.sig)
                ? () => void reloadModel()
                : undefined
            }
            onModelsChanged={() => void refreshModels()}
            reloading={loadingModel}
            reloadHeld={busy || !!codeAct.run}
            onDataCleared={() => {
              handleNewChat();
              setChatUnseen(null);
              setChatTabNews(false);
              void refreshConversations();
            }}
          />
        </div>

        {/* macOS uses native traffic lights (titleBarStyle: Overlay); our
            custom controls are only for Windows/Linux. */}
        {!IS_MACOS && <WindowControls />}
        </div>
      </header>
      <Exit ms={500}>
      {loadingModel && (
        <div className="load-bar">
          <div
            // A new fill when the bar starts counting: the sliding one is
            // not shrunk to the count's start, it is replaced by it — and a
            // count of its own for a file converted first, so the load's
            // count starts afresh rather than running back from the end.
            key={loadProgress?.phase === "weights" ? "count" : loadProgress?.phase === "rewrite" ? "rewrite" : "slide"}
            className={`load-bar-fill ${loadProgress?.phase === "weights" || loadProgress?.phase === "rewrite" ? "" : "indeterminate"}`}
            style={
              loadProgress?.phase === "weights" || loadProgress?.phase === "rewrite"
                ? { width: `${Math.max(2, Math.round(loadProgress.frac * 100))}%` }
                : undefined
            }
          />
        </div>
      )}
      </Exit>
      <ContextMenu />
      <div className="notices" style={{ left: sideHidden ? 0 : shownSidebarW }}>
        {update?.available && (
          <div className="update-banner">
            <span className="update-text">{t(update.rebuilt ? "updateRebuilt" : "updateAvailable", { v: update.latest })}</span>
            <button className="update-btn primary" onClick={applyUpdate} disabled={updating}>
              {updating
                ? updateProgress
                  ? t("updateDownloadingAt", { x: updateProgressText(updateProgress) })
                  : t("updateDownloading")
                : t("updateNow")}
            </button>
            <button
              className="update-btn"
              onClick={() => setUpdate(null)}
              disabled={updating}
            >
              {t("updateLater")}
            </button>
          </div>
        )}
        <Exit ms={200}>
          {notice && (
            <div
              className={`toast toast-${notice.kind}`}
              role={notice.kind === "error" ? "alert" : "status"}
              // Being read, or copied from, it stays.
              onMouseEnter={() => noticeTimer.current && window.clearTimeout(noticeTimer.current)}
              onMouseLeave={() => leaveNotice(4000)}
            >
              {notice.kind !== "info" && <Icon name="alert" size={15} className="toast-ico" />}
              <span className="toast-text">{notice.text}</span>
              <button className="toast-x" title={t("close")} aria-label={t("close")} onClick={() => setNotice(null)}>
                <Icon name="x" size={11} strokeWidth={2.2} />
              </button>
            </div>
          )}
        </Exit>
      </div>
      <Exit>{previewImg && (
        <ImagePreview
          path={previewImg}
          among={imageMode ? studio.rounds.flatMap((r) => r.images.map((i) => i.path)) : messages.flatMap((m) => m.images ?? [])}
          onPick={setPreviewImg}
          onClose={() => setPreviewImg(null)}
        />
      )}</Exit>
      {voiceDl && (
        <div className="toast voice-dl" role="status">
          <span>
            {t(
              voiceDl.model === "stt"
                ? "voiceDlStt"
                : voiceDl.voice.startsWith("kokoro")
                  ? "voiceDlTtsEn"
                  : voiceDl.voice.includes("zh")
                    ? "voiceDlTtsZh"
                    : "voiceDlTts",
              { progress: voiceDlProgress(voiceDl) },
            )}
          </span>
          {/* A download on a slow line could only be waited out or quit
              (issue #20). */}
          <button
            className="voice-dl-cancel"
            title={t("voiceDlCancel")}
            aria-label={t("voiceDlCancel")}
            onClick={() => {
              setVoiceDl(null);
              void cancelVoiceDownload().catch(() => {});
            }}
          >
            <Icon name="x" size={12} strokeWidth={2.2} />
          </button>
        </div>
      )}
      {showLive && (
        <LiveMode
          onClose={() => setShowLive(false)}
          preamble={[
            t("todayNote", { date: formatDate(lang) }),
            settings.systemPrompt.trim(),
            chatDoc ? docPart(chatDoc, model?.nCtx, t("attachInstruction", { name: chatDoc.name }), lang === "zh") : "",
            "You are a voice assistant in a live, spoken conversation. Talk the way people actually speak out loud: relaxed, warm, and flowing, using contractions. Keep replies short — usually one to three sentences. Absolutely NO bullet points, numbered lists, headings, markdown, code, or emoji. If you would normally list things, weave them into a natural sentence instead (say \"you could try A, B, or C\" rather than listing them). Just talk naturally, like a friend on the phone. Never end with offers to help more such as \"let me know if you want more\", \"feel free to ask\", or \"hope this helps\" — just answer and stop.",
          ]
            .filter(Boolean)
            .join("\n\n")}
          initialHistory={messages
            .filter((m) => m.content.trim())
            .map((m) => ({
              role: m.role,
              content: m.role === "assistant" ? stripThink(m.content) : m.content,
            }))}
          onTurn={recordLiveTurn}
          nCtx={model?.nCtx ?? 0}
          appendNoThink={model?.thinkSwitch ?? false}
          forceNoThink={(model?.supportsThinking && !model.thinkSwitch) ?? false}
          voiceSid={settings.voiceSid}
          voiceSpeed={settings.voiceSpeed}
          chineseVoice={settings.chineseVoice}
          voiceSidZh={settings.voiceSidZh}
        />
      )}
      {showDownload && (
        <DownloadModal
          onClose={() => {
            setShowDownload(false);
            setDeepLink(null);
          }}
          onLoad={(path) => {
            setShowDownload(false);
            setDeepLink(null);
            void refreshModels().then(() => switchModel(path));
          }}
          initialRepo={deepLink?.repo}
          initialFile={deepLink?.file}
        />
      )}
      {showKb && (
        <KnowledgePanel
          captionImages={settings.kbCaptionImages}
          dropRef={kbDropRef}
          held={codeHeldPanel}
          loading={!!loadingModel}
          onClose={() => setShowKb(false)}
          onPodcast={() => {
            setShowKb(false);
            setPodcasted(true);
            setShowPodcast(true);
          }}
          onReport={(docs) => {
            setShowKb(false);
            setKbAsk((was) => ({ n: (was?.n ?? 0) + 1, docs }));
            setAppMode("chat");
            if (canvasAt === "chat") setCanvasOpen(false);
            setChatPage("kbreport");
          }}
        />
      )}
      {podcasted && (
        <PodcastPanel
          shown={showPodcast}
          model={model}
          voiceSpeed={settings.voiceSpeed}
          onClose={() => setShowPodcast(false)}
          onLockChange={lockForPanel}
          held={codeHeldPanel}
        />
      )}
      {compFor && (
        <ImageComponentsModal
          path={compFor.path}
          overrides={settings.imgComponents[compFor.path] ?? NO_OVERRIDES}
          onOverrides={(next) =>
            setSettings((cur) => ({ ...cur, imgComponents: { ...cur.imgComponents, [compFor.path]: next } }))
          }
          onLoad={() => {
            const target = compFor;
            setCompFor(null);
            if (model?.path === target.path) void reloadModel();
            else void loadPath(target.path);
          }}
          onClose={() => {
            setCompFor(null);
            void refreshModels();
          }}
        />
      )}
      {musicCompFor && (
        <MusicComponentsModal
          path={musicCompFor.path}
          onLoad={
            musicCompFor.loadAfter || model?.path === musicCompFor.path
              ? () => {
                  const target = musicCompFor;
                  setMusicCompFor(null);
                  if (model?.path === target.path) void reloadModel();
                  else void loadPath(target.path);
                }
              : undefined
          }
          onClose={() => {
            setMusicCompFor(null);
            void refreshModels();
          }}
        />
      )}
      {showSetup && (
        <SetupModal
          onClose={() => setShowSetup(false)}
          onOpenStore={() => {
            setShowSetup(false);
            setShowDownload(true);
          }}
          onLoad={(path) => {
            setShowSetup(false);
            void refreshModels();
            void switchModel(path);
          }}
        />
      )}
    </div>
    </CodeCollapseContext.Provider>
    </CanvasOpenContext.Provider>
  );
}
