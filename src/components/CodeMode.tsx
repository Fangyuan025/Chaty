import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MOD } from "../lib/modKey";
import { imeEnter } from "../lib/ime";
import { answers, dialogOpen, givesBack, toComposer, escTaken } from "../lib/focus";
import { createPortal, flushSync } from "react-dom";
import { RECENCY_LABEL, recencyGroups } from "../lib/recency";
import { keepInView, keepListInWindow } from "../lib/keepInWindow";
import { ImagePreview } from "./ImagePreview";
import { ImageThumb } from "./ImageThumb";
import { resolveToolFormat, type CallFormat } from "../lib/callFormat";
import { open } from "../lib/dialog";
import { attachmentName, pastedFile } from "../lib/paste";
import { docRoom, fitPages, fitText } from "../lib/attachedDoc";
import { askAttention, holdAwake } from "../lib/busy";
import { agentLang, pick, useI18n, type TKey } from "../lib/i18n";
import { watchContentHeight } from "../lib/autoGrow";
import { focusBoxText, useGlide } from "../lib/composerBox";
/** Matches `.cm-input` max-height. */
const CM_COMPOSER_MAX_H = 200;
import { effortLabel, intensityOf, thinkTabActive } from "../lib/effort";
import { changeCounts, diffLines } from "../lib/diff";
import {
  activityOf,
  deniedCount,
  failedCount,
  segmentsOf,
  workSummary,
  type NetCounter,
  type WorkKind,
} from "../lib/toolGroups";
import { liveScanOf, type LiveScan } from "../lib/liveCall";
import { useChoice, useConfirm } from "./ConfirmModal";
import { BgTasksPanel } from "./BgTasksPanel";
import { dirAbove, groupSessionsByWorkspace, recentWorkspaces, workspaceName } from "../lib/sessionGroups";
import { keptRestore, toTurnChange } from "../lib/turnChanges";
import { TurnChangesCard } from "./TurnChangesCard";
import { BUILTIN_SKILLS } from "../lib/skills";
import { copyToClipboard } from "../lib/clipboard";
import { cleanTitle, titleRequest } from "../lib/voiceText";
import { notePreview } from "../lib/notifyText";
import { DiffView } from "./DiffView";
import { Icon } from "./Icon";
import { PermModePicker } from "./PermModePicker";
import { SelectBar, SelectToggle, selectClick, useMultiSelect } from "./MultiSelect";
import { keepRows } from "../lib/keepRows";
import { SessionRow, useLive, type RowActions } from "./SideRow";
import { Markdown } from "./Markdown";
import {
  agentBgAll,
  agentSetSession,
  agentDlList,
  type AgentDlInfo,
  agentCheckpointBegin,
  agentCheckpointRevertTo,
  agentCheckpointChanges,
  agentCheckpointRevertFile,
  agentRestoreFile,
  type CpChange,
  agentGetWorkspace,
  agentGlob,
  agentListFiles,
  agentReadFile,
  agentSetWorkspace,
  agentGrantDir,
  agentRevokeDir,
  agentListGrants,
  agentClearGrants,
  pickAttachmentFile,
  readAttachment,
  isVisionImagePath,
  type Attachment,
  type AgentBgInfo,
  codeSessionDelete,
  codeSessionRename,
  codeSessionFind,
  codeStepTextGet,
  codeStepTextPut,
  codeSessionList,
  codeSessionSearch,
  codeSessionLoad,
  codeSessionSave,
  sessionStatsGet,
  sessionStatsSet,
  type ChatMessage,
  type CodeSessionMeta,
  type ModelInfo,
  generate,
  exportTextFile,
  setCodeSessionInView,
} from "../lib/ipc";
import { buildCodeTrace } from "../lib/codeTrace";
import {
  primeCode,
  AgentSignal,
  argContent,
  argEdits,
  argNew,
  argOld,
  argPath,
  runAgentTurn,
  IS_WINDOWS,
  type PlanItem,
  type StuckState,
  type ThinkMode,
  type ToolCall,
  type ToolStep,
  markOf,
  replayableTail,
  rewound,
} from "../lib/agentLoop";
import { allowKeyFor, historyOf, loadProjectDoc, rungOf, toolSummary, type CodeMsg } from "../lib/codeTurn";
import { PERM_MODES, isFileEdit, isPermMode, permVerdict, type PermMode } from "../lib/permMode";
import { syncMcpServers } from "../lib/mcp";
import { localSave } from "../lib/localSave";
import { loadSkills, type SkillFile } from "../lib/skillFiles";
import { loadMemoryIndex, sessionMemoryIndex } from "../lib/memoryFiles";
import { homeDir } from "@tauri-apps/api/path";
import { convTitle, fmtBytes } from "../lib/fmt";
import { JumpBottom } from "./JumpBottom";
import { PrefillLeft, PrefillRing, usePrefill } from "./PrefillRing";
import { DiffStat } from "./DiffStat";
import { prefillPct } from "../lib/prefill";
import { ContextRing } from "./ContextRing";
import { Exit } from "./Exit";
import { BusyNote } from "./BusyNote";
import { UserCopy } from "./UserText";
import { prefersStill, shrinking, useHeightOnChange } from "../lib/smoothHeight";
import { BeforeCommit, Hold, movedByCommit, watchScrollInput } from "../lib/followEnd";

const THINK_MODES: ThinkMode[] = ["off", "normal", "deep"];
const uid = () => Math.random().toString(36).slice(2);


const TOOL_ICON: Record<string, string> = {
  read_file: "M9 2h6l4 4v14a0 0 0 0 1 0 0H5V2z",
  multi_read: "M7 3h5l3 3v10H7zM4 7v12h9M15 6h-3V3",
  write_file: "M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8zM14 2v6h6M12 12v6M9 15h6",
  edit_file: "M17 3a2.85 2.83 0 114 4L7.5 20.5 2 22l1.5-5.5z",
  multi_edit: "M17 3a2.85 2.83 0 114 4L7.5 20.5 2 22l1.5-5.5zM14 8l2 2",
  outline: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  list_dir: "M3 6h18M3 12h18M3 18h18",
  glob: "M3 6h18M3 12h18M3 18h18",
  grep: "M11 4a7 7 0 100 14 7 7 0 000-14zM21 21l-4-4",
  search_files: "M11 4a7 7 0 100 14 7 7 0 000-14zM21 21l-4-4M8 8h6M8 11h4",
  search_code: "M11 4a7 7 0 100 14 7 7 0 000-14zM21 21l-4-4M8.5 9.5L7 11l1.5 1.5M13.5 9.5L15 11l-1.5 1.5",
  search_docs: "M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8zM14 2v6h6M11 11a3 3 0 102.2 5.1L16 19",
  search_history: "M3 12a9 9 0 109-9 9 9 0 00-6.4 2.7L3 8M3 4v4h4M12 7v5l3.5 2",
  read_history: "M3 12a9 9 0 109-9 9 9 0 00-6.4 2.7L3 8M3 4v4h4M9 12h7M9 15h5",
  bash: "M4 5l6 7-6 7M13 19h7",
  bash_bg: "M4 5l6 7-6 7M13 5h7M13 12h7M13 19h7",
  bg_output: "M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3 3",
  bg_kill: "M12 3a9 9 0 100 18 9 9 0 000-18zM9 9l6 6M15 9l-6 6",
  bg_input: "M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10",
  web_search: "M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c2.5 2.5 3.8 5.6 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.6-3.8-9S9.5 5.5 12 3z",
  web_fetch: "M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c2.5 2.5 3.8 5.6 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.6-3.8-9S9.5 5.5 12 3z",
  web_download: "M12 3v12M6 9l6 6 6-6M4 21h16",
  ask_user: "M12 3a9 9 0 100 18 9 9 0 000-18zM12 8v5M12 16h.01",
  view_image: "M3 3h18v18H3zM3 15l5-5 4 4 3-3 6 6",
  browser_navigate: "M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c2.5 2.5 3.8 5.6 3.8 9s-1.3 6.5-3.8 9",
  browser_screenshot: "M3 7h4l2-2h6l2 2h4v12H3zM12 17a3.5 3.5 0 100-7 3.5 3.5 0 000 7z",
  browser_snapshot: "M4 5h16v11H4zM8 20h8M12 16v4",
  browser_scroll: "M12 4v16M6 14l6 6 6-6M6 10l6-6 6 6",
  browser_close: "M18 6L6 18M6 6l12 12",
  browser_console: "M4 4h16v16H4zM7 9l3 3-3 3M13 15h4",
  browser_read: "M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7zM12 9a3 3 0 100 6 3 3 0 000-6z",
  browser_click: "M7 3v6l2-1 2 4 2-1-2-4h3z",
  browser_type: "M4 7h16M4 12h16M4 17h10",
  browser_eval: "M8 3H5a2 2 0 00-2 2v14a2 2 0 002 2h3M16 3h3a2 2 0 012 2v14a2 2 0 01-2 2h-3M10 8l-2 4 2 4M14 8l2 4-2 4",
  browser_tabs: "M3 8h18v12H3zM3 8V5h7l2 3",
};

/** File tools name what is happening to the file: writing → wrote,
 *  editing → edited. */
const FILE_VERBS: Record<string, [string, string]> = {
  write_file: ["writing", "wrote"],
  edit_file: ["editing", "edited"],
  multi_edit: ["editing", "edited"],
};

/** A step card's (and the run bar's) summary: `toolSummary`, with a file
 *  tool's verb for where the step is. */
function stepSummary(step: ToolStep): string {
  const verbs = FILE_VERBS[step.call.name];
  const word = verbs && (step.status === "running" ? verbs[0] : step.status === "done" ? verbs[1] : null);
  if (!word) return toolSummary(step.call);
  // The path is the first argument most formats write, but not all (Gemma
  // orders them by name): until it arrives there is nothing to name.
  if (!argPath(step.call.args)) return `${word} …`;
  return toolSummary(step.call).replace(/^\S+/, word);
}

/** A saved session keeps no card for a call that had not been accepted to
 *  run, and no half-written arguments on the rest. */
function forDisk(msgs: CodeMsg[]): CodeMsg[] {
  if (!msgs.some((m) => m.steps?.some((st) => st.live))) return msgs;
  return msgs.map((m) =>
    m.steps?.some((st) => st.live)
      ? { ...m, steps: m.steps.filter((st) => !st.live?.pending).map((st) => (st.live ? { ...st, live: undefined } : st)) }
      : m,
  );
}

/** A live card's rows are one fixed height, so only those around the line
 *  the model is at are drawn — a file can be thousands of lines long. */
const LIVE_ROW_H = 19;
const LIVE_OVERSCAN = 60;

/** A write or edit as it is being written, drawn the way Canvas draws a patch
 *  being applied: the whole file, the changes made so far in place, and a
 *  head on the line the model is at — the block it is copying out to
 *  replace, then the replacement as it arrives, then the next block. The
 *  view follows the head until the user scrolls. */
function LiveScanView({ scan }: { scan: LiveScan }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement | null>(null);
  const [follow, setFollow] = useState(true);
  const [win, setWin] = useState(0);
  const head = scan.head ?? scan.rows.length - 1;
  useEffect(() => {
    if (follow) setWin(Math.max(0, head - LIVE_OVERSCAN));
  }, [head, follow]);
  useEffect(() => {
    const el = ref.current;
    if (!follow || !el || scan.head === null) return;
    const target = Math.max(0, scan.head * LIVE_ROW_H + 8 - el.clientHeight / 2);
    if (Math.abs(el.scrollTop - target) > 2) el.scrollTo({ top: target, behavior: "smooth" });
  }, [scan, follow, win]);
  const onScroll = () => {
    // Off-follow, the drawn window tracks what the user is looking at.
    if (follow || !ref.current) return;
    const first = Math.floor(ref.current.scrollTop / LIVE_ROW_H);
    setWin((w) => {
      const next = Math.max(0, first - LIVE_OVERSCAN);
      return Math.abs(next - w) > LIVE_OVERSCAN / 2 ? next : w;
    });
  };
  const end = Math.min(scan.rows.length, win + LIVE_OVERSCAN * 2);
  return (
    <div
      className="cm-step-body cm-live-scan"
      ref={ref}
      onWheel={() => setFollow(false)}
      onTouchMove={() => setFollow(false)}
      onScroll={onScroll}
    >
      <div className="cm-diff">
        {win > 0 && <div style={{ height: win * LIVE_ROW_H }} aria-hidden="true" />}
        {scan.rows.slice(win, end).map((r, k) => {
          const i = win + k;
          return (
            <div
              key={i}
              className={`cm-dl ${r.kind === "pending" ? "ctx cvp-pending" : r.kind}${r.found ? " cm-dl-found" : ""}${i === scan.head ? " cvp-scanhead" : ""}`}
            >
              <span className="cm-dl-mark">{r.kind === "add" ? "+" : r.kind === "del" ? "-" : " "}</span>
              {r.text}
            </div>
          );
        })}
        {scan.rows.length > end && <div style={{ height: (scan.rows.length - end) * LIVE_ROW_H }} aria-hidden="true" />}
      </div>
      {!follow && (
        <button className="cvp-follow" onClick={() => setFollow(true)}>
          {t("canvasFollow")}
        </button>
      )}
    </div>
  );
}

/** A short result badge for a finished step (exit code, line count).
 *  Edits render a red/green diffstat instead — see StepCard. */
function stepMeta(step: ToolStep, linesLabel: string): { text: string; tone: "add" | "warn" | "muted" } | null {
  if (step.status !== "done") return null;
  if (step.diff) return null;
  const r = step.result ?? "";
  const m = r.match(/\[exit (\d+)/);
  if (m) return { text: `exit ${m[1]}`, tone: m[1] === "0" ? "muted" : "warn" };
  const lines = r ? r.split("\n").length : 0;
  if (lines > 1) return { text: `${lines} ${linesLabel}`, tone: "muted" };
  return null;
}

/** One tool step: a compact header (icon + summary + status) that expands to the
 *  result or a diff. Image steps (screenshot / view_image) preview on click. */
function StepCard({
  step,
  sessionId,
  onPreview,
  liveOpen = true,
}: {
  step: ToolStep;
  sessionId?: string | null;
  onPreview?: (path: string) => void;
  /** A live card opens while its call is written (Settings → Code). */
  liveOpen?: boolean;
}) {
  const { t } = useI18n();
  const live = step.live;
  const [open, setOpen] = useState(step.status === "error" || (!!live && liveOpen));
  // A live card opens while its call is written — when the setting says so —
  // and folds away once the call has run, unless the user has opened or
  // closed it by hand.
  const touched = useRef(false);
  const wasLive = useRef(!!live);
  useEffect(() => {
    if (touched.current) return;
    if (live) {
      wasLive.current = true;
      if (liveOpen) setOpen(true);
    } else if (wasLive.current && step.status !== "running") {
      wasLive.current = false;
      setOpen(step.status === "error");
    }
  }, [live, liveOpen, step.status]);
  // Opened, the card shows exactly what the model was given for this step.
  // The session keeps only a trimmed copy (`step.result`); the model's is
  // fetched while the card is open and let go when it closes, so a session
  // never holds every large read at once.
  const [modelText, setModelText] = useState<string | null>(null);
  useEffect(() => {
    if (!open) {
      setModelText(null);
      return;
    }
    if (!step.fullText || !sessionId) return;
    let live = true;
    codeStepTextGet(sessionId, step.id)
      .then((text) => {
        if (live && text != null) setModelText(text);
      })
      .catch((e) => console.error("step text load failed", e));
    return () => {
      live = false;
    };
  }, [open, step.fullText, step.id, sessionId]);
  const diff = step.diff;
  const liveS = live ? liveScanOf(live) : null;
  const hasImage = !!step.image && step.status === "done";
  const hasBody = !!(step.result || diff || (liveS && liveS.rows.length > 0));
  const meta = stepMeta(step, t("cmLines"));
  // A command that ran but exited non-zero: "done" (the result went back to
  // the model) but visually a failure — a green check here read as "ls
  // worked" when cmd.exe had actually rejected the command.
  const cmdFailed = step.status === "done" && meta?.tone === "warn";
  // The +N/−M badge: the step's count as every place counts a change
  // (countStepDiff → changeCounts), exact even when the contents were capped.
  const counts = useMemo(() => countStepDiff(step), [step]);
  const added = counts?.added ?? 0;
  const removed = counts?.removed ?? 0;
  // Clicking an image step opens the preview directly; otherwise toggle the body.
  const onHead = () => {
    if (hasImage && step.image) onPreview?.(step.image);
    else if (hasBody) {
      touched.current = true;
      setOpen((o) => !o);
    }
  };
  // Opened or closed — by a click, or by itself as a live card's call is
  // written and run — it goes from one height to the other: its body coming
  // (a live card opens before the call has any lines), and the live view
  // giving way to the step's result, too.
  const boxRef = useHeightOnChange<HTMLDivElement>(`${open && hasBody}|${!!liveS}`);
  return (
    <div ref={boxRef} className={`cm-step ${step.status}${cmdFailed ? " cmd-failed" : ""}`}>
      <button className="cm-step-head" onClick={onHead}>
        <svg className="cm-step-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d={TOOL_ICON[step.call.name] ?? "M4 6h16M4 12h16M4 18h16"} />
        </svg>
        <span className="cm-step-sum">{stepSummary(step)}</span>
        {liveS ? (
          <span className="cm-step-diffstat">
            <DiffStat added={liveS.added} removed={liveS.removed} />
          </span>
        ) : (
          counts &&
          step.status === "done" &&
          (added > 0 || removed > 0) && (
            <span className="cm-step-diffstat">
              <DiffStat added={added} removed={removed} />
            </span>
          )
        )}
        {hasImage && <span className="cm-step-meta muted">{t("cmClickPreview")}</span>}
        {meta && <span className={`cm-step-meta ${meta.tone}`}>{meta.text}</span>}
        <span className="cm-step-status">
          {step.status === "running" ? <span className="cm-spin" /> : null}
          {step.status === "done" ? (
            <Icon name={cmdFailed ? "x" : "check"} size={12} strokeWidth={2.2} />
          ) : null}
          {step.status === "error" ? <Icon name="x" size={12} strokeWidth={2.2} /> : null}
          {step.status === "denied" ? <Icon name="ban" size={12} strokeWidth={2} /> : null}
        </span>
      </button>
      {open && hasBody && liveS && <LiveScanView scan={liveS} />}
      {open && hasBody && !liveS && (
        <div className="cm-step-body">
          {diff ? (
            <DiffView
              before={diff.before}
              after={diff.after}
              total={added + removed}
              // A big file's card holds a capped copy; the whole of it was
              // kept aside when the step ran.
              loadFull={
                step.fullDiff && sessionId
                  ? () =>
                      codeStepTextGet(sessionId, `${step.id}:diff`).then((text) =>
                        text ? (JSON.parse(text) as { before: string; after: string }) : null,
                      )
                  : undefined
              }
            />
          ) : (
            <pre className="cm-out">{modelText ?? step.result ?? ""}</pre>
          )}
        </div>
      )}
    </div>
  );
}

/** Each Code session's permission mode, by session id. */
const PERM_MODES_KEY = "chaty.code.permModes";

function loadPermModes(): Record<string, PermMode> {
  try {
    const raw = JSON.parse(localStorage.getItem(PERM_MODES_KEY) ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(Object.entries(raw).filter((e): e is [string, PermMode] => isPermMode(e[1])));
  } catch {
    return {};
  }
}

function savePermModes(m: Record<string, PermMode>): void {
  try {
    localStorage.setItem(PERM_MODES_KEY, JSON.stringify(m));
  } catch {
    /* storage off: the mode lasts as long as the app is open */
  }
}

/** Marks a code run as in flight so an interrupted one can be reported. */
const RUN_INFLIGHT_KEY = "chaty.code.runInflight";

/** Collapsible reasoning panel. Streams open while `live`; collapsed once done. */
function ThinkPanel({ text, live, label }: { text: string; live?: boolean; label: string }) {
  const [open, setOpen] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  // Focus-follows-generation, as chat mode has had: while reasoning streams,
  // hold a short window pinned to the newest line and fade what is above it.
  // Code mode let the whole trace grow instead, so a long think pushed the
  // steps below it off the screen and the newest words were wherever the page
  // happened to be scrolled. Opening it by hand releases the window.
  const focus = !!live && !open;
  useEffect(() => {
    if (focus && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [text, focus]);
  // Opened or closed, by a click or as it ends, it goes from one height to
  // the other (see useHeightOnChange).
  const boxRef = useHeightOnChange<HTMLDivElement>(open || !!live);
  if (!text) return null;
  return (
    <div className={`cm-think ${live ? "live" : ""}`} ref={boxRef}>
      <button className="cm-think-head" onClick={() => setOpen((o) => !o)}>
        {live ? (
          <span className="cm-spin" />
        ) : (
          <span className={`cm-think-caret ${open ? "open" : ""}`}>
            <Icon name="chevron-right" size={11} strokeWidth={2} />
          </span>
        )}
        <span className="cm-think-label">{label}</span>
      </button>
      {(open || live) && (
        <div ref={bodyRef} className={`cm-think-body ${focus ? "focus" : ""}`}>
          {/* Rendered as chat renders a thought: its words fade in as they
              come (see TurnMarkdown), where they used to appear as text. */}
          <TurnMarkdown text={text} live={!!live} />
        </div>
      )}
    </div>
  );
}

/** What the model is saying in the turn being written: rendered block by
 *  block, its words fading in (see Markdown), and kept block by block once
 *  the turn is over — rendered whole at the end, the text was rebuilt from
 *  scratch, a diagram in it drawn again. */
function TurnMarkdown({ text, live }: { text: string; live: boolean }) {
  const streamed = useRef(false);
  if (live) streamed.current = true;
  return (
    <Markdown blocks={streamed.current} streaming={live}>
      {text}
    </Markdown>
  );
}

/** Lines a step's diff adds and removes — the card's own count when the
 *  contents were capped, else counted once per diff and kept. */
const diffCountCache = new WeakMap<object, { added: number; removed: number }>();
function countStepDiff(s: ToolStep): { added: number; removed: number } | null {
  if (s.diffCounts) return s.diffCounts;
  if (!s.diff) return null;
  const kept = diffCountCache.get(s.diff);
  if (kept) return kept;
  const c = changeCounts(s.diff.before, s.diff.after);
  diffCountCache.set(s.diff, c);
  return c;
}

/** A file's net change over a folded run: before its first step to after its
 *  last, counted once per pair and kept. Not where either step's contents
 *  were capped — the net of cut text is not the file's. */
const netCountCache = new WeakMap<object, WeakMap<object, { added: number; removed: number }>>();
const countRunNet: NetCounter = (first, last) => {
  if (!first.diff || !last.diff || first.diffCounts || last.diffCounts) return null;
  if (first === last) return countStepDiff(first);
  let byLast = netCountCache.get(first.diff);
  if (!byLast) {
    byLast = new WeakMap();
    netCountCache.set(first.diff, byLast);
  }
  const kept = byLast.get(last.diff);
  if (kept) return kept;
  const c = changeCounts(first.diff.before, last.diff.after);
  byLast.set(last.diff, c);
  return c;
};

const SUM_KEY: Record<WorkKind, TKey> = {
  read: "sumRead",
  create: "sumCreate",
  edit: "sumEdit",
  command: "sumCommand",
  search: "sumSearch",
  websearch: "sumWebSearch",
  fetch: "sumFetch",
  browser: "sumBrowser",
  validate: "sumValidate",
  image: "sumImage",
  other: "sumOther",
};

/** One kind of work as its words: the count, singular or plural (en carries
 *  both, "one|many"). */
function sumPhrase(t: (k: TKey, v?: Record<string, string | number>) => string, kind: WorkKind, n: number): string {
  const forms = t(SUM_KEY[kind], { n }).split("|");
  return forms.length > 1 && n !== 1 ? forms[1] : forms[0];
}

/** A run of tool calls folded to one line (Settings → Code → collapse tool
 *  calls). While it is the run going on, the line says what its latest call
 *  is doing; once the model has spoken again, or the turn is over, what the
 *  run did — "Read 3 files, ran 2 commands, edited 1 file +12 −3". Opened,
 *  the steps as they always show. */
function ToolRun({
  steps,
  activity: given,
  doneLabel,
  thinking,
  hidden = false,
  children,
}: {
  steps: ToolStep[];
  /** What the run going on is doing now; absent for a run that is over. */
  activity?: Activity | null;
  /** The line of a run that is over and called no tool — only thought. */
  doneLabel?: string;
  /** What the model is thinking, while that is what the run is doing. */
  thinking?: string;
  /** The line for the run not yet begun, while the model speaks instead:
   *  gone, and back as the call it was speaking before begins — the same
   *  line, so one opened by hand stays open. It went in a frame. */
  hidden?: boolean;
  children?: React.ReactNode;
}) {
  const { t, lang } = useI18n();
  const [open, setOpen] = useState(false);
  const runRef = useHeightOnChange<HTMLDivElement>(open);
  // Going, it says what it was doing as it fades — not nothing, its line
  // shorter for the moment it takes.
  const lastActivity = useRef(given);
  if (!hidden) lastActivity.current = given;
  const activity = hidden ? lastActivity.current : given;
  // A thought that goes on a while is shown under the line as it is written
  // — the newest of it, in a short window, as chat's is — and folds away
  // when the model moves on. A short one only says it is thinking: a window
  // opening and shutting at every step was more motion than news. Opened,
  // the run shows its steps (and the thought among them) as it always has.
  const thinkingNow = !!thinking;
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (!thinkingNow) {
      setLong(false);
      return;
    }
    const timer = setTimeout(() => setLong(true), PEEK_AFTER_MS);
    return () => clearTimeout(timer);
  }, [thinkingNow]);
  const peek = !open && long && thinking ? thinking : null;
  const active = !!activity;
  const openable = steps.length > 0 || !!children;
  let label: React.ReactNode;
  if (activity) {
    label = (
      <>
        <ActivityLabel activity={activity} />
        <ActivityDiff activity={activity} className="cm-run-diff" />
      </>
    );
  } else if (doneLabel) {
    label = <span className="cm-run-label">{doneLabel}</span>;
  } else {
    const items = workSummary(steps, countStepDiff, countRunNet);
    const failed = failedCount(steps);
    const denied = deniedCount(steps);
    const sep = lang === "zh" ? "，" : ", ";
    // The tail after what was done: "1 failed", "2 not run" — leading the
    // line when nothing ran at all.
    const tails = [
      ...(failed > 0 ? [{ cls: "cm-run-failed", text: t("sumFailed", { n: failed }) }] : []),
      ...(denied > 0 ? [{ cls: "cm-run-denied", text: t("sumDenied", { n: denied }) }] : []),
    ];
    label = (
      <span className="cm-run-label">
        {items.map((it, i) => {
          let words = sumPhrase(t, it.kind, it.n);
          if (i > 0 && lang !== "zh") words = words.charAt(0).toLowerCase() + words.slice(1);
          return (
            <span key={it.kind}>
              {i > 0 && sep}
              {words}
              {(it.added || it.removed) ? (
                <span className="cm-step-diffstat cm-run-diff">
                  <DiffStat added={it.added ?? 0} removed={it.removed ?? 0} />
                </span>
              ) : null}
            </span>
          );
        })}
        {tails.map((x, i) => (
          <span key={x.cls} className={x.cls}>
            {items.length > 0 || i > 0 ? sep : ""}
            {x.text}
          </span>
        ))}
      </span>
    );
  }
  return (
    // Going while the model speaks, and back as its call begins, as a note
    // comes in: at once, a quick fade (see .cm-run), not drawn open.
    <Exit ms={120} away={hidden}>
    <div ref={runRef} className={`cm-run${active ? " active" : ""}${open ? " open" : ""}`}>
      <button
        type="button"
        className="cm-run-head"
        onClick={() => openable && setOpen((o) => !o)}
        aria-expanded={openable ? open : undefined}
        disabled={!openable}
      >
        {/* A new state and the same one updating — a path arriving, the
            prompt's percent — both change in place, the caret gliding. */}
        <RunState k={activity ? `a:${activity.key}` : doneLabel ? "done:thought" : "done"} measure={active}>
          {label}
        </RunState>
        {openable && (
          <span className={`cm-run-caret${open ? " open" : ""}`}>
            <Icon name="chevron-right" size={11} strokeWidth={2} />
          </span>
        )}
      </button>
      <Exit ms={260} collapse>{peek ? <ThinkPeek text={peek} /> : null}</Exit>
      {open && openable && <div className="cm-run-body">{children}</div>}
    </div>
    </Exit>
  );
}

/** The same words, give or take spacing, or one the start of the other: words
 *  streamed, then kept as said before a step (trimmed, or cut at the call). */
function sameWords(a: string, b: string): boolean {
  const x = a.replace(/\s+/g, "");
  const y = b.replace(/\s+/g, "");
  return x === y || (Math.min(x.length, y.length) >= 8 && (x.startsWith(y) || y.startsWith(x)));
}

/** How long a run's thought goes on before it is shown under the run's line. */
const PEEK_AFTER_MS = 2000;

/** The thought being written, under a folded run's line: a short window kept
 *  at its newest words, faded above, each word fading in (see ThinkPanel). */
function ThinkPeek({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [text]);
  return (
    <div className="cm-run-peek">
      <div ref={ref} className="cm-think-body focus">
        <TurnMarkdown text={text} live />
      </div>
    </div>
  );
}

/** A run's line from one state to the next: the words change at once, whole,
 *  and the caret after them goes quickly from where it was to where they now
 *  end. Its width was drawn out instead, the words cut short in it and shown
 *  a letter at a time. Measured while the run goes on (`measure`) and as its
 *  state changes; a run that is over does not change. */
function RunState({ k, measure, children }: { k: string; measure: boolean; children: React.ReactNode }) {
  const box = useRef<HTMLSpanElement>(null);
  const shownK = useRef(k);
  const width = useRef(0);
  // The caret's offset from its place, going to none — followed, not tweened
  // (as heights are, see animateHeight): the words can change every frame
  // (the prompt's percent), each change only moving where it starts from.
  const glide = useRef<{ x: number; raf: number; last: number; t0: number; caret: HTMLElement } | null>(null);
  useLayoutEffect(() => {
    const changed = shownK.current !== k;
    shownK.current = k;
    const el = box.current;
    if (!el || !(measure || changed)) return;
    const caret = el.nextElementSibling as HTMLElement | null;
    const to = el.getBoundingClientRect().width;
    const from = width.current;
    width.current = to;
    const g = glide.current;
    // No words (a line going while the model speaks), or nothing to glide:
    // where it is.
    if (!to || !caret || prefersStill()) {
      if (g) cancelAnimationFrame(g.raf);
      glide.current = null;
      if (caret) caret.style.translate = "";
      return;
    }
    if (!from || Math.abs(to - from) < 1) return;
    const x = (g ? g.x : 0) + (from - to);
    if (g) {
      g.x = x;
      return;
    }
    const now0 = performance.now();
    const run = { x, raf: 0, last: now0, t0: now0, caret };
    glide.current = run;
    caret.style.translate = `${x}px 0`;
    const step = (now: number) => {
      const dt = Math.min(20, Math.max(0, now - run.last));
      run.last = now;
      run.x -= run.x * (1 - Math.exp(-dt / 45));
      if (Math.abs(run.x) < 0.5 || now - run.t0 > 1200) {
        caret.style.translate = "";
        glide.current = null;
        return;
      }
      caret.style.translate = `${run.x}px 0`;
      run.raf = requestAnimationFrame(step);
    };
    run.raf = requestAnimationFrame(step);
  });
  useEffect(
    () => () => {
      const g = glide.current;
      glide.current = null;
      if (!g) return;
      cancelAnimationFrame(g.raf);
      g.caret.style.translate = "";
    },
    [],
  );
  return (
    <span ref={box} className="cm-run-state">
      <span className="cm-run-state-in">{children}</span>
    </span>
  );
}

/** `diff`: the lines the file being written or edited has gained and lost so
 *  far — its card's count (see liveScanOf). */
type Activity = { key: string; x?: string; diff?: { added: number; removed: number } };

/** What is happening now, in words: "Running npm test", "Thinking". */
function ActivityLabel({ activity }: { activity: Activity }) {
  const { t } = useI18n();
  const x = activity.x ? (activity.x.length > 80 ? activity.x.slice(0, 80) + "…" : activity.x) : "…";
  return <span className="cm-run-label">{t(activity.key as TKey, { x })}</span>;
}

/** The change being written, counted as it comes, after the words that name
 *  its file. Beside the label, not in it: a long path is cut short, the
 *  count is not, and the light passes over the words alone. */
function ActivityDiff({ activity, className = "" }: { activity: Activity; className?: string }) {
  const d = activity.diff;
  if (!d || (!d.added && !d.removed)) return null;
  return (
    <span className={`cm-step-diffstat ${className}`}>
      <DiffStat added={d.added} removed={d.removed} />
    </span>
  );
}

/** The agent's task plan as a live checklist with a progress count. */
function PlanPanel({ plan, label }: { plan: PlanItem[]; label: string }) {
  if (!plan.length) return null;
  const done = plan.filter((p) => p.status === "done").length;
  return (
    <div className="cm-plan">
      <div className="cm-plan-head">
        <Icon name="lines" size={13} />
        <span className="cm-plan-label">{label}</span>
        <span className="cm-plan-count">{done}/{plan.length}</span>
      </div>
      <ul className="cm-plan-list">
        {plan.map((p, i) => (
          <li key={i} className={`cm-plan-item ${p.status}`}>
            <span className="cm-plan-box">
              {p.status === "done" ? (
                <Icon name="check" size={11} strokeWidth={2.6} />
              ) : p.status === "in_progress" ? (
                <span className="cm-spin" />
              ) : (
                ""
              )}
            </span>
            <span className="cm-plan-text">{p.content}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Where a Code session stands: running, waiting on you (a question, a
 *  change to approve, a paused run), or finished while you were away. Shown
 *  in the row's own type and light — a light passing over a running title, a
 *  thin bar in the accent by one that waits, an unread weight on one that
 *  finished — never a mark of its own. */
export type SessionState = "busy" | "pending" | "done" | null;

/** What the rest of the app may ask of Code mode. */
export interface CodeActions {
  newSession: () => void;
  attachPath: (path: string) => void;
  openSession: (id: string) => void;
}

/** Where Code stands, as the app needs to know it: the session a turn runs
 *  in (the engine is its until the turn ends), whether that turn waits on
 *  you, and the mark for the Code tab — the run's, or what finished while
 *  you were away. */
export interface CodeActivity {
  run: { sid: string; title: string; waiting: boolean } | null;
  mark: SessionState;
}

/** A running turn's transcript, held by the turn rather than by the screen:
 *  open another session while it runs and the turn goes on writing here;
 *  come back and this is what shows. Every box of one session holds the same
 *  messages (a stopped turn still winding down and the turn sent after it). */
interface RunBox {
  sid: string;
  ws: string | null;
  msgs: CodeMsg[];
}


export function CodeMode({
  model,
  picks,
  active,
  headSlot,
  railW,
  railHidden,
  onRailResize,
  onRailReset,
  maxSteps,
  bashTimeout,
  ragTopK,
  temperature,
  sampling,
  thinkBudget = 0,
  maxGenTokens = 0,
  toolFormat = "auto",
  toolFallback = "xml",
  autoRunReadOnly = true,
  skills = [],
  disabledSkills = [],
  memoryEnabled = true,
  groupByWorkspace = false,
  liveCardsOpen = true,
  collapseTools = false,
  allowedCommands = [],
  sendKey = "enter",
  autoTitle = true,
  onExportable,
  actionsRef,
  engineHeld = null,
  onActivity,
  onGoChat,
  onNotify,
}: {
  model: ModelInfo | null;
  /** With no model up, the ones to pick from (none while one is coming). */
  picks: React.ReactNode;
  active: boolean;
  /** The window's top row, over this panel: the header renders there. */
  headSlot: HTMLElement | null;
  /** The sidebar's width, shared with chat and the image studio so the
   *  top row's mode switch stays put when the mode changes. */
  railW: number;
  /** The sidebar folded away (the window's ⌘\\): the rail goes with it. */
  railHidden?: boolean;
  onRailResize: (e: React.PointerEvent) => void;
  onRailReset: () => void;
  /** Generate a session title with the model after the first turn (Settings → General). */
  autoTitle?: boolean;
  /** Max agent steps per turn (Settings → Code). */
  maxSteps?: number;
  /** Knowledge-base excerpts `search_docs` may return. */
  ragTopK?: number;
  /** Default bash timeout in seconds (Settings → Code). */
  bashTimeout?: number;
  /** Sampling temperature for agent steps (Settings → Code). */
  temperature?: number;
  /** Top-p / top-k / min-p / repeat penalty from Settings → Sampling. */
  sampling?: { topP: number; topK: number; minP: number; repeatPenalty: number; stop?: string[] };
  /** Hard per-round think-token ceiling, 0 = auto (Settings → Code). */
  thinkBudget?: number;
  /** Per-round generation budget in tokens, 0 = none of its own (Settings → Sampling → Max length). */
  maxGenTokens?: number;
  /** How the model writes tool calls: "auto" = its template's own format
   *  (Settings → Code). */
  toolFormat?: "auto" | CallFormat;
  /** The format for a model whose template names none (Settings → Code). */
  toolFallback?: "xml" | "json";
  /** Auto-run obviously read-only bash commands without asking (Settings → Code). */
  autoRunReadOnly?: boolean;
  /** User-defined skills: /name inserts the prompt template (Settings → Code). */
  skills?: { name: string; prompt: string }[];
  /** Names of built-in skills the user turned off (Settings → Code). */
  disabledSkills?: string[];
  /** Project memory on (default): load the index + offer `remember`
   *  (Settings → Code). Off ⇒ neither, byte-identical prompt. */
  memoryEnabled?: boolean;
  /** Group the session rail by workspace (Settings → Code). */
  groupByWorkspace?: boolean;
  /** Settings → Code: a write/edit card is open while its call is written. */
  liveCardsOpen?: boolean;
  /** Settings → Code: the tool calls between two things the model says fold
   *  into one line (see ToolRun). */
  collapseTools?: boolean;
  /** Persistent command prefixes that never need approval (Settings → Code). */
  allowedCommands?: string[];
  /** Composer send shortcut (Settings → General). */
  sendKey?: "enter" | "modEnter";
  /** The top row's export button: handed the open session's trace export
   *  while this mode is showing a session with turns, null otherwise. */
  onExportable?: (exportTrace: (() => Promise<boolean>) | null) => void;
  /** What the command palette does here: "New" is a new Code session; and
   *  where chat's "view" takes you — the session at work. */
  actionsRef?: React.MutableRefObject<CodeActions | null>;
  /** The model is at work elsewhere — a chat reply ("chat"), a model being
   *  loaded ("load"): a session can be read, not sent to. */
  engineHeld?: "chat" | "load" | null;
  /** Where Code stands, for the app: the session at work (the rest of the
   *  app waits on it), and the mark the Code tab shows while you are away. */
  onActivity?: (a: CodeActivity) => void;
  /** To the chat whose reply holds the engine. */
  onGoChat?: () => void;
  /** A turn ended, or waits on you: for a notification when Chaty is not in
   *  front — the session, its title and what to say. */
  onNotify?: (sid: string, title: string, body: string) => void;
}) {
  const { t, lang } = useI18n();
  const confirm = useConfirm();
  const choose = useChoice();
  const [sessions, setSessions] = useState<CodeSessionMeta[]>([]);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const notifyRef = useRef(onNotify);
  notifyRef.current = onNotify;
  const [sid, setSid] = useState<string>(() => uid());
  // The model menu says which model still holds this session's cache.
  useEffect(() => setCodeSessionInView(sid), [sid]);
  /** The session on screen, for callbacks that outlive a render: a run's
   *  numbers belong to the session it started in, not whichever is open. */
  const sidRef = useRef(sid);
  sidRef.current = sid;
  const [workspace, setWorkspace] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<CodeMsg[]>([]);
  const [input, setInput] = useState("");
  /** The composer follows its content — see `watchContentHeight`. Without it a
   *  one-row textarea keeps a single line's height and scrolls the rest, which
   *  at a larger UI scale is the placeholder itself. */
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = inputRef.current;
    const row = el?.parentElement;
    if (!el || !row) return;
    return watchContentHeight(el, row, CM_COMPOSER_MAX_H);
  }, [input]);
  // Files the user attached to the next Code turn — same as chat: documents
  // (PDF/Word/Excel/text/code, extracted to text), and images (vision models
  // see the pixels; text-only models get OCR text).
  const [codeAttachments, setCodeAttachments] = useState<Attachment[]>([]);
  /** Files being read into attachments. */
  const [filesRead, setFilesRead] = useState<{ id: string; name: string }[]>([]);
  const filesReadRef = useRef(filesRead);
  filesReadRef.current = filesRead;
  /** Other sessions the user referenced with @ for the next turn. */
  const [refSessions, setRefSessions] = useState<{ id: string; title: string }[]>([]);
  const [attachErr, setAttachErr] = useState("");
  // Full-size image preview (screenshot / view_image steps).
  const [previewImg, setPreviewImg] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  /** The session the running turn works in — on screen or not: another can
   *  be read while it runs. Null when nothing runs (runSidRef keeps the last). */
  const [runSid, setRunSid] = useState<string | null>(null);
  /** The transcripts of the turns in flight (see RunBox). */
  const boxesRef = useRef(new Set<RunBox>());
  /** Sessions deleted while a turn of theirs was in flight: nothing the turn
   *  writes afterwards may bring them back. */
  const goneRef = useRef(new Set<string>());
  /** What happened in a session you were not looking at: it finished, or it
   *  stopped to wait on you. Cleared once you look. */
  const [marks, setMarks] = useState<Record<string, "done" | "pending">>({});
  /** The session queued messages belong to, and one whose queue is held
   *  because its turn ended while another session was on screen. */
  const [queueSid, setQueueSid] = useState<string | null>(null);
  const queueSidRef = useRef(queueSid);
  queueSidRef.current = queueSid;
  const queueHeldRef = useRef<string | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const engineHeldRef = useRef(engineHeld);
  engineHeldRef.current = engineHeld;
  // Each session's permission mode, its own and kept across restarts; a
  // session never set is in auto.
  const [permModes, setPermModes] = useState<Record<string, PermMode>>(loadPermModes);
  const modesRef = useRef(permModes);
  modesRef.current = permModes;
  const mode: PermMode = permModes[sid] ?? "auto";
  /** The session a running turn belongs to — whose mode its calls answer to. */
  const runSidRef = useRef<string | null>(null);
  /** The model exposes a native reasoning-effort ladder (Qwen3.8) — the think
   *  switch then shows the model's own rungs instead of Chaty's intensities. */
  const effortLevels = useMemo(() => model?.effortLevels ?? [], [model?.effortLevels]);
  const nativeEffort = effortLevels.length > 0;
  /** Set when a turn pauses on a loop the model could not get out of; consumed
   *  by the next turn so "Continue" picks the escape up where it stopped. */
  const stuckRef = useRef(new Map<string, StuckState>());
  const [thinkMode, setThinkMode] = useState<ThinkMode>(() => {
    const v = localStorage.getItem("chaty.code.think");
    return v === "off" || v === "low" || v === "normal" || v === "deep" ? v : "normal";
  });
  /** Thinking as a turn runs it: a model that cannot be asked not to think
   *  runs at the normal level when the switch was left off for the others,
   *  which keep their setting. */
  const thinkOnly = !!model?.thinkOnly;
  const runThink: ThinkMode = thinkOnly && thinkMode === "off" ? "normal" : thinkMode;
  /** The rung chosen on the model's own ladder. Kept apart from `thinkMode`
   *  because that is Chaty's intensity, which also survives models with no
   *  ladder at all. */
  const [codeEffort, setCodeEffort] = useState<string>(() => {
    try {
      return localStorage.getItem("chaty.code.effort") || "";
    } catch {
      return "";
    }
  });
  /** The rung to show as chosen: the stored one while this model still offers
   *  it, otherwise whatever Chaty's current intensity maps onto, otherwise the
   *  ladder's second rung — which is where the old three-rung default sat. */
  const rung = useMemo(() => rungOf(effortLevels, codeEffort, runThink), [effortLevels, codeEffort, runThink]);
  const [approval, setApproval] = useState<{
    call: ToolCall;
    resolve: (ok: boolean | "plan") => void;
    /** Asked while the call is still being written: only its file is known. */
    early?: boolean;
  } | null>(null);
  /** The question put early for the file change being written, and its
   *  answer — handed back when the whole call comes to be approved. */
  const earlyAskRef = useRef<{ key: string; answer: Promise<boolean | "plan"> } | null>(null);
  /** The model is writing a tool call: the tool's name once it shows, "" until
   *  then, null when it is not (see onCalling). */
  const [callingTool, setCallingTool] = useState<string | null>(null);
  /** Out-of-workspace access request from the agent (grant persists this session). */
  const [dirAsk, setDirAsk] = useState<{ dir: string; resolve: (ok: boolean) => void } | null>(null);
  /** High-risk sudo command awaiting explicit user permission (always asks). */
  const [sudoAsk, setSudoAsk] = useState<{ cmd: string; resolve: (r: { ok: boolean; password?: string }) => void } | null>(null);
  /** Password typed into the sudo dialog (masked; cleared the moment it resolves). */
  const [sudoPw, setSudoPw] = useState("");
  /** Directories granted beyond the workspace this session (header chips). */
  const [dirGrants, setDirGrants] = useState<string[]>([]);
  const [ask, setAsk] = useState<{ question: string; options: string[]; resolve: (choice: string) => void } | null>(null);
  // A run keeps the machine awake; one that stops to ask, or a long one that
  // ends, nudges a window in the background (Dock bounce / taskbar flash).
  const runStarted = useRef(0);
  useEffect(() => {
    holdAwake("code-agent", running);
    if (running) runStarted.current = Date.now();
    else if (runStarted.current && Date.now() - runStarted.current > 15_000) askAttention();
    if (!running) runStarted.current = 0;
  }, [running]);
  useEffect(() => {
    if (approval || ask || dirAsk || sudoAsk) askAttention();
  }, [approval, ask, dirAsk, sudoAsk]);
  const [askText, setAskText] = useState("");
  const [slashSel, setSlashSel] = useState(0);
  const [atFiles, setAtFiles] = useState<string[]>([]);
  const [atSel, setAtSel] = useState(0);
  const [atHidden, setAtHidden] = useState(false);
  const [stats, setStats] = useState<{ tokens: number; tps: number } | null>(null);
  const [ctxUsed, setCtxUsed] = useState(0);
  /** The context window `ctxUsed` was counted against: the ring is the last
   *  turn's, and stays as it was through a model or context-size change until
   *  the next turn counts again. */
  const [ctxTotal, setCtxTotal] = useState(0);
  /** Messages typed while the agent was running — auto-sent one by one after. */
  const [queue, setQueue] = useState<string[]>([]);
  /** The plan the user chose to keep working on — its choices put away. */
  const [keptPlanning, setKeptPlanning] = useState<string | null>(null);
  /** The turn in flight, settled once it has wound down (see sendWhileRunning). */
  const turnDone = useRef<Promise<void> | null>(null);
  // Whether a turn runs, as of now rather than as of the last render: a
  // message sent right after a stop must not be turned away by a `running`
  // that rendering has not caught up with.
  const runningRef = useRef(false);
  const setRunningNow = (v: boolean) => {
    runningRef.current = v;
    setRunning(v);
  };
  /** Change session `id`'s transcript: the screen's when it is the one
   *  open, and the boxes of the turns writing to it, all alike. */
  const editSession = (id: string, fn: (m: CodeMsg[]) => CodeMsg[]) => {
    if (sidRef.current === id) {
      setMsgs((cur) => {
        const next = fn(cur);
        for (const b of boxesRef.current) if (b.sid === id) b.msgs = next;
        return next;
      });
      return;
    }
    let next: CodeMsg[] | null = null;
    for (const b of boxesRef.current) if (b.sid === id) b.msgs = next ??= fn(b.msgs);
  };
  const boxOf = (id: string) => [...boxesRef.current].find((b) => b.sid === id);
  /** Leaving the session on screen: a turn writing to it keeps what it shows
   *  now, to go on from off screen. */
  const keepForRun = () => {
    const id = sidRef.current;
    if (!boxOf(id)) return;
    flushSync(() =>
      setMsgs((cur) => {
        for (const b of boxesRef.current) if (b.sid === id) b.msgs = cur;
        return cur;
      }),
    );
  };
  const markSession = (id: string, kind: "done" | "pending") => setMarks((m) => (m[id] === kind ? m : { ...m, [id]: kind }));
  const sendRef = useRef(send);
  sendRef.current = send;
  const queueRef = useRef(queue);
  queueRef.current = queue;
  /** Background jobs (dev servers …), running and finished — header pill and
   *  the tasks panel it opens. */
  const [bgJobs, setBgJobs] = useState<AgentBgInfo[]>([]);
  const [showBg, setShowBg] = useState(false);
  const bgPillRef = useRef<HTMLButtonElement | null>(null);
  /** Workspace groups folded shut in the session rail (by path; "" = none). */
  const [collapsedWs, setCollapsedWs] = useState<Set<string>>(() => new Set());
  /** Selecting several sessions to delete them together. */
  const sessSel = useMultiSelect();
  /** The sidebar's search: titles as typed, the sessions' words from the
   *  database (debounced), as the chat's sidebar does. */
  const [sessQuery, setSessQuery] = useState("");
  /** The session whose title is being typed over (double-click a title). */
  const [renaming, setRenaming] = useState<{ id: string; draft: string } | null>(null);
  const [sessMatches, setSessMatches] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    const q = sessQuery.trim();
    if (q.length < 2) {
      setSessMatches(new Set());
      return;
    }
    let cancelled = false;
    const id = window.setTimeout(() => {
      codeSessionFind(q)
        .then((ids) => {
          if (!cancelled) setSessMatches(new Set(ids));
        })
        .catch(() => {});
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [sessQuery]);
  /** Active background downloads (header progress badge). */
  const [downloads, setDownloads] = useState<AgentDlInfo[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  /** Words a turn streamed last, by message, and the places before a step
   *  they then took: drawn there as they were, not brought in again (see
   *  .cm-asst-text.settled) — they came in once already, word by word. */
  const lastWords = useRef(new Map<string, string>());
  const settled = useRef(new Set<string>());
  const signalRef = useRef<AgentSignal | null>(null);
  // Connect enabled MCP servers — their tools join the registry before the
  // first agent turn builds its prompt. This lived in the attachment
  // thumbnail's mount effect, where a session without a picture in it never
  // reached the call at all and every picture in one reconnected the lot.
  useEffect(() => {
    void syncMcpServers().catch(() => {});
  }, []);
  // Left behind when a run does not reach its own cleanup — i.e. the page went
  // away underneath it. Reported once on the next mount, then cleared.
  useEffect(() => {
    if (!localStorage.getItem(RUN_INFLIGHT_KEY)) return;
    localStorage.removeItem(RUN_INFLIGHT_KEY);
    setMsgs((cur) =>
      cur.length
        ? [...cur, { id: uid(), role: "assistant" as const, text: t("cmRunInterrupted"), steps: [] }]
        : cur,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const prevSidRef = useRef<string | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const showJumpRef = useRef(false);
  const [showJump, setShowJump] = useState(false);
  const bodyRef = useRef({ msgs, workspace, sid });
  bodyRef.current = { msgs, workspace, sid };
  // The memory index each session started with — see sessionMemoryIndex.
  const memoryPinsRef = useRef(new Map<string, string>());
  // The approve callback closes over send()-time state — read the mode
  // through a ref so a change MID-RUN takes effect immediately.
  const modeRef = useRef(mode);
  modeRef.current = mode;

  // Session-scoped "always allow" grants (from the approval dialog's third
  // button). Keyed "cmd:<two-token prefix>" or "tool:<name>"; reset per session.
  const sessionAllowsRef = useRef<Set<string>>(new Set());
  const allowedCommandsRef = useRef(allowedCommands);
  allowedCommandsRef.current = allowedCommands;
  const autoRunReadOnlyRef = useRef(autoRunReadOnly);
  autoRunReadOnlyRef.current = autoRunReadOnly;
  /** Prompt-processing progress (0..1) for the current step, null = not prefilling. */
  const [reading, setPrefill] = useState<number | null>(null);
  const prefill = usePrefill(reading);

  /** What the mode makes of a call, with this session's allowances. */
  const verdictFor = useCallback(
    (m: PermMode, call: ToolCall) =>
      permVerdict(m, call, {
        readOnlyAuto: autoRunReadOnlyRef.current,
        allowlist: allowedCommandsRef.current,
        sessionAllowed: sessionAllowsRef.current.has(allowKeyFor(call)),
        windows: IS_WINDOWS,
      }),
    [],
  );

  /** Switch the open session's permission mode, and keep it. A call of
   *  this session's turn waiting on the user is judged again under the new
   *  mode: switching to accept edits lets the edit on screen through, as
   *  turning bypass on always did. */
  const pickMode = useCallback(
    (m: PermMode) => {
      const at = sidRef.current;
      const next = { ...modesRef.current, [at]: m };
      modesRef.current = next;
      modeRef.current = m;
      setPermModes(next);
      savePermModes(next);
      setApproval((cur) => {
        if (!cur || runSidRef.current !== at) return cur;
        const v = verdictFor(m, cur.call);
        if (v === "ask") return cur;
        cur.resolve(v === "plan" ? "plan" : true);
        return null;
      });
    },
    [verdictFor],
  );
  const cycleMode = useCallback(() => {
    pickMode(PERM_MODES[(PERM_MODES.indexOf(modeRef.current) + 1) % PERM_MODES.length]);
  }, [pickMode]);
  /** `/bypass`: into bypass, or back to the mode it was entered from. */
  const preBypass = useRef<PermMode>("manual");
  const toggleBypass = useCallback(() => {
    if (modeRef.current === "bypass") pickMode(preBypass.current);
    else {
      preBypass.current = modeRef.current;
      pickMode("bypass");
    }
  }, [pickMode]);

  const refreshSessions = useCallback(() => {
    codeSessionList()
      .then((list) => setSessions((cur) => keepRows(cur, list)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (active) {
      refreshSessions();
      agentGetWorkspace().then((w) => setWorkspace((cur) => cur ?? w)).catch(() => {});
    }
  }, [active, refreshSessions]);

  // Keep the background-jobs indicator fresh (a dev server the agent started
  // keeps running after the turn — the user needs to see and stop it).
  useEffect(() => {
    if (!active || !workspace) return;
    const tick = () => {
      // Reading another session while a turn runs: the agent is the turn's,
      // and so are the jobs it would list.
      if (runningRef.current && runSidRef.current !== sidRef.current) return;
      agentBgAll().then(setBgJobs).catch(() => {});
      agentDlList()
        .then((all) => setDownloads(all.filter((d) => !d.done)))
        .catch(() => {});
    };
    tick();
    const timer = setInterval(tick, running || showBg ? 1000 : 5000);
    return () => clearInterval(timer);
  }, [active, workspace, running, showBg]);

  // Background jobs belong to the session that started them: tell the agent
  // which session it is working for, and show that session's jobs.
  useEffect(() => {
    setBgJobs([]);
    // A turn running in another session keeps the agent until it ends.
    if (runningRef.current && runSidRef.current !== sid) return;
    agentSetSession(sid)
      .then(() => agentBgAll())
      .then(setBgJobs)
      .catch(() => {});
  }, [sid]);

  // Looked at: what its row said happened while you were away is seen.
  useEffect(() => {
    if (!active || !(sid in marks)) return;
    setMarks(({ [sid]: _seen, ...rest }) => rest);
  }, [active, sid, marks]);
  // The tab's hairline is a notice of its own: being back in Code mode is
  // seeing it, whichever session is open — the rows keep theirs until
  // opened. It stayed up, from chat, for a session you had not opened yet.
  const [doneSeen, setDoneSeen] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!active) return;
    const done = Object.keys(marks).filter((k) => marks[k] === "done");
    setDoneSeen((cur) => (cur.size === done.length && done.every((k) => cur.has(k)) ? cur : new Set(done)));
  }, [active, marks]);

  // Messages queued in a session whose turn ended while another was on
  // screen: sent once you are back in it.
  useEffect(() => {
    if (!active || running || queueHeldRef.current !== sid) return;
    queueHeldRef.current = null;
    const next = queueRef.current[0];
    if (next === undefined) return;
    setQueue((q) => q.slice(1));
    void sendRef.current(next);
  }, [active, running, sid]);
  useEffect(() => {
    if (queue.length === 0 && queueSid !== null) setQueueSid(null);
  }, [queue.length, queueSid]);


  // Follow-the-stream is an *intent*, not a position: any upward wheel motion
  // releases it immediately (a distance check alone loses to the next stream
  // frame re-pinning the bottom before the user escapes the threshold), and
  // parking back at the bottom re-arms it.
  const followRef = useRef(true);
  /** Where the last pin left the view (see pinEnd). */
  const pinnedTop = useRef(-1);
  /** The user's input that can scroll the transcript (see followEnd). */
  const scrollInput = useRef<ReturnType<typeof watchScrollInput> | null>(null);
  const pinNow = useCallback((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
    pinnedTop.current = el.scrollTop;
  }, []);
  const hold = useRef<Hold | null>(null);
  if (!hold.current) {
    hold.current = new Hold(() => {
      const el = scrollRef.current;
      if (el && followRef.current) pinNow(el);
    });
  }
  const letGo = useCallback(() => {
    followRef.current = false;
    pinnedTop.current = -1;
    hold.current?.clear();
  }, []);
  /** The view found higher than the last pin left it, not at the end, and
   *  not by the page folding something away on its own (which moves a view
   *  kept at the end up with it). */
  const movedUp = (el: HTMLElement) =>
    pinnedTop.current >= 0 &&
    !shrinking() &&
    el.scrollTop < pinnedTop.current - 12 &&
    el.scrollHeight - el.scrollTop - el.clientHeight > 12;
  /** Moved up with no change of React's to blame: the user's, if they did
   *  something that scrolls — and if nothing yet, held for their wheel's
   *  event to arrive (see followEnd). */
  const judgeMove = useCallback(
    (el: HTMLElement) => {
      if (scrollInput.current?.recent()) letGo();
      else hold.current?.start(el);
    },
    [letGo],
  );
  /** Keep the view at the end while following — unless it was moved up since
   *  the last pin and is not at the end: the user scrolled, and their wheel's
   *  event, handled behind the turn being drawn, has not arrived yet. Pinned
   *  anyway, a turn of the wheel during a run moved the view a line, or not
   *  at all. (Content that shrinks leaves the view at the end: not this.) */
  const pinEnd = useCallback(
    (el: HTMLElement) => {
      if (!followRef.current) {
        pinnedTop.current = -1;
        return;
      }
      const h = hold.current;
      if (h?.active) {
        if (h.further(el)) letGo();
        return;
      }
      if (movedUp(el)) {
        judgeMove(el);
        return;
      }
      pinNow(el);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [letGo, judgeMove, pinNow],
  );
  /** Where the view was as React began changing the page (see BeforeCommit). */
  const commitTop = useRef<number | null>(null);
  /** Nothing said yet: the box stands under the greeting (see composerBox). */
  const footRef = useRef<HTMLDivElement>(null);
  const fresh = msgs.length === 0;
  const noteFoot = useGlide(footRef, fresh);
  const noteCommit = useCallback(() => {
    commitTop.current = scrollRef.current ? scrollRef.current.scrollTop : null;
    noteFoot();
  }, [noteFoot]);
  // First of the layout effects: a view the change itself moved up (see
  // movedByCommit) goes back to the end before anything reads it as the
  // user's scroll, and before it is drawn.
  useLayoutEffect(() => {
    const before = commitTop.current;
    commitTop.current = null;
    const el = scrollRef.current;
    if (el && followRef.current && !hold.current?.active && movedByCommit(el, before, pinnedTop.current)) pinNow(el);
  });
  /** How far the end is from view, and whether that is far enough to offer the
   *  way back. Recomputed from the CONTENT as well as from scrolling: a
   *  transcript shrinks — a thinking panel folds itself away, a live card is
   *  withdrawn — without any scroll event, and the button was left over a
   *  conversation whose end was already on screen. */
  const syncJump = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const jump = el.scrollHeight - el.scrollTop - el.clientHeight > 320;
    if (jump !== showJumpRef.current) {
      showJumpRef.current = jump;
      setShowJump(jump);
    }
  }, []);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const input = watchScrollInput(el);
    scrollInput.current = input;
    const dist = () => el.scrollHeight - el.scrollTop - el.clientHeight;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) letGo();
      else if (dist() < 40) followRef.current = true;
    };
    const onScroll = () => {
      // Covers scrollbar drags and keyboard scrolling; programmatic pins land
      // at the bottom, so they only ever re-arm. Far from the end, or moved
      // up since the last pin, it is the user's only if they did something
      // (see judgeMove) — WebKit moves it too.
      const d = dist();
      const h = hold.current;
      if (followRef.current) {
        if (h?.active) {
          if (h.further(el)) letGo();
        } else if (movedUp(el) || (d > 240 && pinnedTop.current >= 0)) judgeMove(el);
      }
      if (d < 4) {
        followRef.current = true;
        h?.clear();
      }
      syncJump();
    };
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("scroll", onScroll);
      input.dispose();
      scrollInput.current = null;
      hold.current?.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncJump, letGo, judgeMove]);

  // BEFORE the browser paints: a session that opens at its end must never be
  // drawn anywhere else first. Done after the paint (useEffect), switching
  // sessions showed one frame at the top and then jumped — which is what it
  // looked like.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Switching re-arms the follow and drops the pill, which no scroll event
    // would do on its own.
    const switched = sid !== prevSidRef.current;
    prevSidRef.current = sid;
    if (switched) {
      followRef.current = true;
      pinnedTop.current = -1;
      hold.current?.clear();
      showJumpRef.current = false;
      setShowJump(false);
    }
    pinEnd(el);
    syncJump();
  }, [msgs, sid, syncJump, pinEnd]);

  // Whatever arrives late — a picture, a diff card, a code block that only
  // knows its height once it is laid out — keeps the view at the end while
  // the follow is armed. Without it, opening a session pinned the bottom of
  // the content as it was at that instant and everything that grew afterwards
  // pushed the end back out of sight.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const content = threadRef.current;
    if (!el || !content) return;
    const obs = new ResizeObserver(() => {
      pinEnd(el);
      syncJump();
    });
    obs.observe(content);
    return () => obs.disconnect();
  }, [msgs.length > 0, syncJump, pinEnd]);

  // Keyboard shortcuts: approval Enter/Esc, ask-user number keys, Esc to stop.
  // Only on the running session's own screen: reading another, Enter in its
  // box must not answer a question you cannot see, nor Esc stop a turn there.
  // Before the message box has the key: its Enter queues what is typed there,
  // and both were done. And an answer is one to a question seen (`answers`).
  const asked = !!(sudoAsk || dirAsk || approval || ask);
  const askedAt = useRef(0);
  useLayoutEffect(() => {
    if (asked) askedAt.current = performance.now();
  }, [asked]);
  useEffect(() => {
    if (!active || !asked || (running && runSid !== null && runSid !== sid)) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || dialogOpen() || (e.key === "Escape" && escTaken())) return;
      const digit = /^[1-9]$/.test(e.key);
      if (e.key !== "Enter" && e.key !== "Escape" && !digit) return;
      const at = e.target as HTMLElement | null;
      const inCard = !!at?.closest?.(".cm-approve-backdrop");
      const field = at?.closest?.<HTMLInputElement>("input, textarea, select, [contenteditable]");
      const box = !!field?.matches("[data-composer]");
      // Another field's key is that field's: a session renamed, a search.
      if (field && !box && !(inCard && e.key === "Escape")) return;
      if (e.key !== "Escape") {
        if (inCard && !digit) return; // the button it is on
        const draft = box && !!field?.value.trim();
        if (digit && draft) return;
        // Longer over a message half written, whose Enter would send it.
        if (!answers(e, askedAt.current + (draft ? 900 : 0))) return;
      }
      answerKey(e);
      if (e.defaultPrevented) e.stopPropagation();
    };
    const answerKey = (e: KeyboardEvent) => {
      if (sudoAsk) {
        // High-risk: require an explicit click to allow; Esc denies.
        if (e.key === "Escape") { e.preventDefault(); sudoAsk.resolve({ ok: false }); setSudoAsk(null); setSudoPw(""); }
        return;
      }
      if (dirAsk) {
        if (e.key === "Enter") { e.preventDefault(); dirAsk.resolve(true); setDirAsk(null); }
        else if (e.key === "Escape") { e.preventDefault(); dirAsk.resolve(false); setDirAsk(null); }
        return;
      }
      if (approval) {
        if (e.key === "Enter") { e.preventDefault(); approval.resolve(true); setApproval(null); }
        else if (e.key === "Escape") { e.preventDefault(); approval.resolve(false); setApproval(null); }
        return;
      }
      if (ask) {
        if (e.key === "Escape") { e.preventDefault(); stop(); return; } // never trap the user
        const n = Number(e.key);
        if (Number.isInteger(n) && n >= 1 && n <= ask.options.length) {
          e.preventDefault();
          ask.resolve(ask.options[n - 1]);
          setAsk(null);
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, asked, approval, ask, dirAsk, sudoAsk, running, runSid, sid]);
  useEffect(() => {
    if (!active || asked || !running || (runSid !== null && runSid !== sid)) return;
    const onKey = (e: KeyboardEvent) => {
      // Esc closes what is open over the session, and a search has its own:
      // the settings closed with it, and the turn behind them was stopped too.
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229 || escTaken() || dialogOpen()) return;
      const field = (e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable]");
      if (field && !field.matches("[data-composer]")) return;
      stop();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, asked, running, runSid, sid]);

  // A session opened is ready to be typed in.
  const canType = !!model && !!workspace;
  useEffect(() => {
    if (active && canType) toComposer();
  }, [active, canType, sid]);

  /** Model-generated session titles by session id — once one exists it wins
   *  over the first-message fallback on every later persist. */
  const titlesRef = useRef(new Map<string, string>());

  // Where Code stands, for the rest of the app: the session at work (the
  // engine is its until the turn ends) and the mark the Code tab shows.
  const waiting = !!(approval || ask || dirAsk || sudoAsk);
  const titleOf = (id: string) =>
    titlesRef.current.get(id) ??
    sessions.find((x) => x.id === id)?.title ??
    ((sidRef.current === id ? msgs : boxOf(id)?.msgs ?? []).find((m) => m.role === "user")?.text ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 48);
  const runTitle = running && runSid ? titleOf(runSid) : "";
  const markKinds = Object.values(marks);
  const tabMark: SessionState = running
    ? waiting
      ? "pending"
      : "busy"
    : markKinds.includes("pending")
      ? "pending"
      : Object.keys(marks).some((k) => marks[k] === "done" && !doneSeen.has(k))
        ? "done"
        : null;
  useEffect(() => {
    onActivity?.({ run: running && runSid ? { sid: runSid, title: runTitle, waiting } : null, mark: tabMark });
  }, [onActivity, running, runSid, runTitle, waiting, tabMark]);

  /** Sessions already warned about a failing save — one alert, not a storm. */
  const saveFailWarnedRef = useRef(new Set<string>());

  const persist = useCallback((next: CodeMsg[], ws: string | null, id: string) => {
    const firstUser = next.find((m) => m.role === "user");
    const fallback = convTitle(firstUser?.text ?? "", t("cmUntitled"), 48);
    const title = titlesRef.current.get(id) ?? fallback;
    codeSessionSave(id, title, ws, JSON.stringify(forDisk(next)))
      .then(refreshSessions)
      .catch((e) => {
        // A silently-swallowed save failure is invisible data loss — the
        // calculator-session audit ended with a transcript the owner thought
        // was kept and no row in the database. Log loudly; once per session,
        // tell the user their transcript is not persisting.
        console.error("code session save FAILED", id, e);
        if (!saveFailWarnedRef.current.has(id)) {
          saveFailWarnedRef.current.add(id);
          void confirm({ message: t("codeSaveFailed"), confirmLabel: t("confirm"), hideCancel: true });
        }
      });
  }, [confirm, refreshSessions, t]);

  /** Debounced mid-run persist: trailing 2s, drops when the session moved. */
  const persistTimerRef = useRef<number | null>(null);
  // The session the pending save is for: the latest to ask. A stopped turn's
  // step scheduled a save for its own session, and the new session's steps
  // inside those two seconds found the timer taken and were never saved.
  const persistIdRef = useRef("");
  const persistedAt = useRef(0);
  const persistSoon = useCallback(
    (id: string) => {
      persistIdRef.current = id;
      if (persistTimerRef.current !== null) return;
      persistTimerRef.current = window.setTimeout(() => {
        persistTimerRef.current = null;
        persistedAt.current = performance.now();
        const id = persistIdRef.current;
        if (goneRef.current.has(id)) return;
        if (bodyRef.current.sid === id) {
          setMsgs((cur) => {
            persist(cur, bodyRef.current.workspace, id);
            return cur;
          });
          return;
        }
        // Off screen, a running turn's steps are saved from its own record.
        const b = [...boxesRef.current].find((x) => x.sid === id);
        if (b) persist(b.msgs, b.ws, id);
      }, 2000);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );


  /** Skills: official + ~/.chaty/skills + <workspace>/.chaty/skills. Re-read
   *  each turn so a skill the user just wrote is live immediately. A missing
   *  home dir (or a glob that can't reach it) just means no global skills. */
  async function skillsNow(): Promise<SkillFile[]> {
    const home = await homeDir().catch(() => undefined);
    return loadSkills(agentGlob, (fp) => agentReadFile(fp), home ? home.replace(/[/\\]$/, "") : undefined).catch(() => []);
  }

  // The words every session begins with, read by the engine ahead of the
  // next one: once per model load and way of asking, when nothing runs.
  const primedCode = useRef<{ model: ModelInfo; keys: Set<string> } | null>(null);
  useEffect(() => {
    if (!active || !workspace || !model || model.kind === "image" || model.kind === "music" || running || engineHeld) return;
    const ask = {
      thinkMode: runThink,
      supportsThinking: model.supportsThinking,
      thinkSwitch: model.thinkSwitch,
      effort: nativeEffort && runThink !== "off" ? rung : undefined,
      visionReady: model.visionReady,
      browserTextMode: !model.visionReady,
      toolFormat: resolveToolFormat(toolFormat, model.toolFormat, toolFallback),
    };
    if (primedCode.current?.model !== model) primedCode.current = { model, keys: new Set() };
    const { keys } = primedCode.current;
    let gone = false;
    const wait = setTimeout(async () => {
      const skills = await skillsNow();
      const key = JSON.stringify([lang, ask, memoryEnabled, skills.map((s) => s.name)]);
      if (gone || keys.has(key)) return;
      keys.add(key);
      void primeCode(agentLang(lang) === "zh", {
        ...ask,
        skills,
        memoryIndex: memoryEnabled ? "" : undefined,
        sessionId: "next",
      });
    }, 400);
    return () => {
      gone = true;
      clearTimeout(wait);
    };
  }, [active, workspace, model, running, engineHeld, runThink, nativeEffort, rung, toolFormat, toolFallback, lang, memoryEnabled]);

  /** Ask the model for a concise session title after the first turn —
   *  mirrors the chat side's makeTitle (no-think, low temperature). */
  async function makeSessionTitle(id: string, firstMsg: string, pictures = 0) {
    if (!autoTitle || !model) return;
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
            // Enough to name the topic, within the title's small context.
            {
              role: "user",
              content: `${titleRequest(firstMsg.slice(0, 1200), pictures, lang)}${model.thinkSwitch ? "\n/no_think" : ""}`,
            },
          ],
          params: {
            temperature: 0.2,
            topP: 0.9,
            maxTokens: 512,
            think: model.supportsThinking && !model.thinkSwitch ? false : undefined,
            // The title's own cache: the session's stays as its turn left it.
            scratch: true,
          },
        },
        (ev) => {
          if (ev.type === "token") acc += ev.text;
          if (ev.type === "done") cut = ev.stats.stopReason === "length";
        },
      );
      // Cut off at the token limit, the title was never given (see App's
      // makeTitle).
      const title = cut ? "" : cleanTitle(acc);
      // The session may have been deleted while the title generated —
      // saving then would resurrect it. Switched away from, it is saved from
      // its turn's own record.
      if (!title || goneRef.current.has(id)) return;
      titlesRef.current.set(id, title);
      if (bodyRef.current.sid === id) {
        setMsgs((cur) => {
          persist(cur, bodyRef.current.workspace, id);
          return cur;
        });
      } else {
        const b = boxOf(id);
        if (b) persist(b.msgs, b.ws, id);
      }
    } catch (e) {
      console.error(e);
    }
  }


  async function pickWorkspace() {
    if (running) return;
    const dir = await open({ directory: true });
    if (!dir || Array.isArray(dir)) return;
    await openWorkspace(dir);
  }

  /** Take `dir` for the session on screen, or for a new one (see below). */
  async function openWorkspace(dir: string) {
    if (running) return;
    try {
      const abs = await agentSetWorkspace(dir);
      // A session belongs to one workspace. One that already holds a
      // conversation keeps its own, and the new folder gets a session of its
      // own; an empty one — or one whose folder is gone — just takes it.
      if (msgs.length > 0 && workspace && abs !== workspace) newSession();
      setWorkspace(abs);
      agentListGrants().then(setDirGrants).catch(() => {});
    } catch (e) {
      void confirm({ message: e instanceof Error ? e.message : String(e), confirmLabel: t("confirm"), hideCancel: true });
    }
  }

  /** Manually grant one more directory for this session (folder picker). */
  async function addGrantDir() {
    const dir = await open({ directory: true });
    if (!dir || Array.isArray(dir)) return;
    try {
      await agentGrantDir(dir);
      setDirGrants(await agentListGrants());
    } catch (e) {
      void confirm({ message: e instanceof Error ? e.message : String(e), confirmLabel: t("confirm"), hideCancel: true });
    }
  }

  /** One-click revoke of a granted directory. */
  async function revokeDir(d: string) {
    await agentRevokeDir(d).catch(() => {});
    setDirGrants(await agentListGrants().catch(() => [] as string[]));
  }

  /** The agent works for the session on screen: its workspace, its grants,
   *  its background jobs. Put off while a turn runs in another session —
   *  moving the workspace under a running turn moved its commands too — and
   *  done once that turn is over. */
  function settleBackend() {
    sessionAllowsRef.current = new Set();
    void agentClearGrants().catch(() => {});
    setDirGrants([]);
    const id = sidRef.current;
    void agentSetSession(id)
      .then(() => agentBgAll())
      .then((jobs) => sidRef.current === id && setBgJobs(jobs))
      .catch(() => {});
    const ws = bodyRef.current.workspace;
    if (ws) void agentSetWorkspace(ws).then(setWorkspace).catch(() => setWorkspace(null));
  }

  function newSession() {
    // A pause belongs to the session it happened in (stuckRef is by session):
    // carried over, the next session's first turn opened with "the previous
    // attempt was paused after N identical calls…" and hotter sampling — the
    // model then reasoned about another session's steps.
    keepForRun();
    const fresh = uid();
    sidRef.current = fresh;
    setSid(fresh);
    setMsgs([]);
    setInput("");
    setRefSessions([]);
    setCtxUsed(0);
    setStats(null);
    if (runningRef.current) return;
    sessionAllowsRef.current = new Set();
    void agentClearGrants().catch(() => {});
    setDirGrants([]);
  }

  if (actionsRef)
    actionsRef.current = {
      newSession,
      attachPath: (path) => void attachCodePath(path),
      openSession: (id) => void openSession(id),
    };

  async function openSession(id: string) {
    if (id === sid) return;
    // A session a turn is writing to opens as the turn has it, newer than
    // what was last saved.
    let parsed = boxOf(id)?.msgs;
    if (!parsed) {
      const raw = await codeSessionLoad(id).catch(() => null);
      if (raw == null) return;
      try {
        parsed = forDisk(JSON.parse(raw) as CodeMsg[]);
      } catch {
        return; /* ignore corrupt */
      }
    }
    try {
      // Its title as kept — the model's, or one given by hand. Held only in
      // memory, it was gone after a restart, and the session's next save put
      // the first message's opening words back in its place.
      const kept = sessions.find((x) => x.id === id)?.title;
      if (kept) titlesRef.current.set(id, kept);
      keepForRun();
      parsed = boxOf(id)?.msgs ?? parsed;
      sidRef.current = id;
      setSid(id);
      // The draft survives a switch, but a reference to the session now open
      // would only quote it back to itself.
      setRefSessions((cur) => cur.filter((r) => r.id !== id));
      setMsgs(parsed);
      setCtxUsed(0);
      setStats(null);
      // The context ring this session last showed, kept with it — after a
      // restart too, and whichever model is loaded now, until its next turn.
      void sessionStatsGet("code", id)
        .then((raw) => {
          const kept = JSON.parse(raw || "{}") as { ctxUsed?: number; nCtx?: number };
          if (sidRef.current !== id || typeof kept.ctxUsed !== "number") return;
          setCtxUsed(kept.ctxUsed);
          setCtxTotal(kept.nCtx ?? 0);
        })
        .catch(() => {});
      const meta = sessions.find((s) => s.id === id);
      // Read while a turn runs elsewhere: its folder shows, and the agent
      // stays with the turn until it ends (settleBackend).
      if (runningRef.current) {
        if (meta?.workspace) setWorkspace(meta.workspace);
        return;
      }
      sessionAllowsRef.current = new Set();
      void agentClearGrants().catch(() => {});
      setDirGrants([]);
      // A session opens in its own workspace. Setting it used to fail in
      // silence — a folder since moved or deleted left the header showing
      // one workspace while the agent kept working in another.
      if (meta?.workspace) {
        try {
          setWorkspace(await agentSetWorkspace(meta.workspace));
        } catch {
          setWorkspace(null);
          void confirm({
            message: t("cmSessionWsMissing", { path: meta.workspace }),
            confirmLabel: t("confirm"),
          });
        }
      }
    } catch {
      /* ignore corrupt */
    }
  }

  async function deleteSession(id: string) {
    const ok = await confirm({
      message: t("confirmDeleteSession"),
      confirmLabel: t("confirmDelete"),
      danger: true,
    });
    if (!ok) return;
    try {
      await removeSession(id);
    } catch (e) {
      // The row is still on disk, so the view must not act as though it had
      // gone: it used to clear itself either way, and the session came back
      // on the next refresh with nothing said.
      await confirm({
        message: `${t("cmDeleteSessionFailed")}\n${e instanceof Error ? e.message : String(e)}`,
        confirmLabel: t("close"),
        hideCancel: true,
      });
    }
    refreshSessions();
  }

  /** Delete the ticked sessions after one confirmation. */
  async function deleteSelectedSessions() {
    const ids = sessSel.picked();
    if (ids.length === 0) return;
    const ok = await confirm({
      message: t("confirmDeleteSessions", { n: ids.length }),
      confirmLabel: t("confirmDelete"),
      danger: true,
    });
    if (!ok) return;
    const failed: string[] = [];
    for (const id of ids) {
      try {
        await removeSession(id);
      } catch (e) {
        failed.push(e instanceof Error ? e.message : String(e));
      }
    }
    sessSel.exit();
    refreshSessions();
    if (failed.length) {
      await confirm({
        message: `${t("cmDeleteSessionFailed")}\n${failed[0]}`,
        confirmLabel: t("close"),
        hideCancel: true,
      });
    }
  }

  /** Delete one session, and reset the view when it is the one open. Throws
   *  when the row could not be removed; the callers confirm and refresh. */
  async function removeSession(id: string) {
    await codeSessionDelete(id);
    // Whatever a turn of it still writes goes nowhere; a turn running in it,
    // on screen or not, is stopped.
    goneRef.current.add(id);
    for (const b of [...boxesRef.current]) if (b.sid === id) boxesRef.current.delete(b);
    stuckRef.current.delete(id);
    setMarks((m) => {
      if (!(id in m)) return m;
      const { [id]: _gone, ...rest } = m;
      return rest;
    });
    if (id !== sid && runningRef.current && runSidRef.current === id) stop();
    if (id in modesRef.current) {
      const { [id]: _gone, ...rest } = modesRef.current;
      modesRef.current = rest;
      setPermModes(rest);
      savePermModes(rest);
    }
    if (id === sid) {
      // Deleting the session you're viewing must reset the view even
      // mid-run: newSession()'s running-guard is for the "+" button (don't
      // silently abandon a run), not for a destructive delete. Stop the
      // agent first, then wake any dialog it is parked on — the loop only
      // notices the cancel once the pending promise resolves.
      if (running) {
        stop();
        approval?.resolve(false);
        setApproval(null);
        dirAsk?.resolve(false);
        setDirAsk(null);
        sudoAsk?.resolve({ ok: false });
        setSudoAsk(null);
        ask?.resolve("");
        setAsk(null);
      }
      setQueue([]);
      titlesRef.current.delete(id);
      const fresh = uid();
      sidRef.current = fresh;
      setSid(fresh);
      setMsgs([]);
      setInput("");
      setRefSessions([]);
      setCtxUsed(0);
      setStats(null);
      setPrefill(null);
      sessionAllowsRef.current = new Set();
      void agentClearGrants().catch(() => {});
      setDirGrants([]);
    }
  }

  /** Rewind to before `m`: restore journaled files and drop later messages.
   *  The message text lands back in the composer for editing & re-sending. */
  /** Put files a turn changed back the way they were before it: through the
   *  turn's checkpoint while the app holds it (byte for byte), otherwise from
   *  the copy the card kept. */
  async function undoChanges(m: CodeMsg, paths: string[]) {
    if (running || !m.changes) return;
    const targets = m.changes.filter((x) => paths.includes(x.path) && !x.undone);
    if (!targets.length) return;
    // Irreversible: once a file is put back, what the turn wrote to it is gone.
    const ok = await confirm({
      message:
        targets.length === 1
          ? t("cmUndoConfirmOne", { file: targets[0].rel })
          : t("cmUndoConfirmMany", { n: String(targets.length) }),
      confirmLabel: t("cmChangeUndo"),
      danger: true,
    });
    if (!ok) return;
    const done = new Set<string>();
    const failed: string[] = [];
    for (const c of targets) {
      try {
        if (m.changesCp == null) throw new Error("no checkpoint");
        await agentCheckpointRevertFile(m.changesCp, c.path);
        done.add(c.path);
      } catch {
        const kept = keptRestore(c);
        if (kept === undefined) {
          failed.push(c.rel);
          continue;
        }
        try {
          await agentRestoreFile(c.rel, kept);
          done.add(c.path);
        } catch {
          failed.push(c.rel);
        }
      }
    }
    if (done.size) {
      setMsgs((cur) => {
        const next = cur.map((x) =>
          x.id === m.id
            ? { ...x, changes: x.changes?.map((c) => (done.has(c.path) ? { ...c, undone: true } : c)) }
            : x,
        );
        persist(next, bodyRef.current.workspace, bodyRef.current.sid);
        return next;
      });
    }
    if (failed.length) {
      void confirm({ message: t("cmUndoFailed", { files: failed.join(", ") }), confirmLabel: t("confirm"), hideCancel: true });
    }
  }

  async function rewindTo(m: CodeMsg) {
    if (running || m.checkpointId == null) return;
    const ok = await confirm({
      message: t("cmRewindConfirm"),
      confirmLabel: t("cmRewind"),
      danger: true,
    });
    if (!ok) return;
    try {
      await agentCheckpointRevertTo(m.checkpointId);
    } catch (e) {
      void confirm({ message: e instanceof Error ? e.message : String(e), confirmLabel: t("confirm"), hideCancel: true });
      return;
    }
    setMsgs((cur) => {
      const i = cur.findIndex((x) => x.id === m.id);
      // The turn before goes on from what it sent, as an edited question in
      // a chat does — only the new turn is read again.
      const next = i === -1 ? cur : rewound(cur, i);
      persist(next, bodyRef.current.workspace, bodyRef.current.sid);
      return next;
    });
    setInput(m.text);
  }

  function stop() {
    signalRef.current?.cancel();
    // Whatever it was thinking when the user stopped it: kept, but no longer
    // "thinking". Left live, the panel kept its spinner turning over a turn
    // that had already been told to stop.
    editSession(runSidRef.current ?? sidRef.current, (cur) =>
      cur.map((m) =>
        m.liveThinking
          ? { ...m, thinking: m.thinking ? `${m.thinking}\n\n${m.liveThinking}` : m.liveThinking, liveThinking: "" }
          : m,
      ),
    );
    approval?.resolve(false);
    setApproval(null);
    sudoAsk?.resolve({ ok: false });
    setSudoAsk(null);
    setSudoPw("");
    dirAsk?.resolve(false);
    setDirAsk(null);
    ask?.resolve("");
    setAsk(null);
    setQueue([]);
    setQueueSid(null);
    queueHeldRef.current = null;
    setRunningNow(false);
    setRunSid(null);
  }

  // ── @-mention: reference a workspace file from the composer ──
  // Active while the input ends with an "@token" (start of a whitespace-split word).
  const atMatch = /(?:^|\s)@([^\s@]*)$/.exec(input);
  const atQuery = !running && workspace && atMatch ? atMatch[1] : null;

  useEffect(() => {
    if (atQuery == null) {
      setAtFiles([]);
      return;
    }
    // In a huge workspace the listing for an earlier letter can come back
    // after the one for a later letter.
    let live = true;
    const timer = setTimeout(() => {
      agentListFiles(atQuery || undefined, 12)
        .then((fs) => {
          if (!live) return;
          setAtFiles(fs);
          setAtSel(0);
        })
        .catch(() => live && setAtFiles([]));
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [atQuery]);

  /** @ offers the other sessions as well as the workspace's files: a session
   *  the user points at is context for this turn, and the agent can search
   *  the rest of it with search_history. */
  type AtEntry = { kind: "file"; path: string } | { kind: "session"; id: string; title: string };
  const atMenu: AtEntry[] = (() => {
    if (atQuery == null || atHidden) return [];
    const q = atQuery.toLowerCase();
    const mine = sessions
      .filter((s) => s.id !== sid && !refSessions.some((r) => r.id === s.id))
      .filter((s) => (q ? s.title.toLowerCase().includes(q) : true))
      .slice(0, q ? 4 : 2)
      .map((s): AtEntry => ({ kind: "session", id: s.id, title: s.title }));
    return [...mine, ...atFiles.map((path): AtEntry => ({ kind: "file", path }))];
  })();

  function pickAt(entry: AtEntry) {
    if (entry.kind === "file") {
      setInput((cur) => cur.replace(/(^|\s)@[^\s@]*$/, `$1${entry.path} `));
    } else {
      // The reference is a chip, not text: the message keeps the words the
      // user typed, and the session rides with it.
      setInput((cur) => cur.replace(/(^|\s)@[^\s@]*$/, "$1"));
      setRefSessions((cur) =>
        cur.some((r) => r.id === entry.id) ? cur : [...cur, { id: entry.id, title: entry.title }],
      );
    }
    setAtFiles([]);
  }

  // ── Slash commands (local, never sent to the model) ──
  // Built-in skills the user hasn't disabled; a custom skill shadows a builtin
  // of the same name.
  const activeBuiltins = BUILTIN_SKILLS.filter(
    (b) => !disabledSkills.includes(b.name) && !skills.some((s) => s.name === b.name),
  );
  const slashMenu = (() => {
    const q = input.trimStart().toLowerCase();
    if (!q.startsWith("/") || q.includes("\n") || running) return [];
    const all = [
      { cmd: "/clear", desc: t("cmSlashClear") },
      { cmd: "/think off", desc: `${t("cmSlashThink")} · ${t("cmThinkOff")}` },
      { cmd: "/think normal", desc: `${t("cmSlashThink")} · ${t("cmThinkNormal")}` },
      { cmd: "/think deep", desc: `${t("cmSlashThink")} · ${t("cmThinkDeep")}` },
      { cmd: "/bypass", desc: t("cmSlashBypass") },
      { cmd: "/help", desc: t("cmSlashHelp") },
      ...activeBuiltins.map((b) => ({
        cmd: `/${b.name}`,
        desc: pick(b.desc, lang),
      })),
      ...skills.map((s) => ({
        cmd: `/${s.name}`,
        desc: s.prompt.replace(/\s+/g, " ").slice(0, 60),
      })),
    ];
    return all.filter((e) => e.cmd.toLowerCase().startsWith(q));
  })();

  function runSlash(cmd: string) {
    // Skill (custom shadows builtin) → insert its prompt for editing.
    const skill = skills.find((s) => `/${s.name}` === cmd);
    if (skill) {
      setInput(skill.prompt);
      return;
    }
    const builtin = activeBuiltins.find((b) => `/${b.name}` === cmd);
    if (builtin) {
      setInput(lang === "zh" ? builtin.prompt.zh : builtin.prompt.en);
      return;
    }
    setInput("");
    if (cmd === "/clear") {
      newSession();
    } else if (cmd.startsWith("/think ")) {
      const arg = cmd.slice(7).trim();
      if (arg === "off" || arg === "low" || arg === "normal" || arg === "deep") {
        setThinkMode(arg);
        localSave("chaty.code.think", arg);
      }
    } else if (cmd === "/bypass") {
      toggleBypass();
    } else if (cmd === "/help") {
      const allSkills = [
        ...activeBuiltins.map((b) => ({ name: b.name, d: pick(b.desc, lang) })),
        ...skills.map((s) => ({ name: s.name, d: s.prompt.replace(/\s+/g, " ").slice(0, 48) })),
      ];
      const skillLines = allSkills.length
        ? (lang === "zh" ? "\n\n**技能**(设置 → Code 可管理):\n" : "\n\n**Skills** (manage in Settings → Code):\n") +
          allSkills.map((s) => `- \`/${s.name}\` — ${s.d}`).join("\n")
        : "";
      const text =
        (lang === "zh"
          ? "**可用命令**\n\n- `/clear` — 新建会话(清空上下文)\n- `/think off|normal|deep` — 思考强度\n- `/bypass` — 切换绕过权限\n- `/help` — 显示本帮助\n\n**快捷键**:运行中按 `Esc` 中断;`Shift+Tab` 切换权限模式(自动、手动、接受编辑、计划、绕过权限);审批弹窗 `Enter` 允许、`Esc` 拒绝;选择题可按数字键;输入 `@` 可引用工作区文件。"
          : "**Commands**\n\n- `/clear` — new session (clears context)\n- `/think off|normal|deep` — reasoning depth\n- `/bypass` — toggle bypass permissions\n- `/help` — this help\n\n**Shortcuts**: `Esc` interrupts a run; `Shift+Tab` cycles the permission modes (auto, manual, accept edits, plan, bypass); approval dialog `Enter` allows / `Esc` denies; number keys answer choice questions; type `@` to reference a workspace file.") +
        skillLines;
      setMsgs((cur) => {
        const next = [...cur, { id: uid(), role: "assistant" as const, text, steps: [] }];
        persist(next, bodyRef.current.workspace, bodyRef.current.sid);
        return next;
      });
    }
  }

  /** Attach a document or image to the next Code turn (mirrors chat). */
  async function attachCodeFile() {
    const path = await pickAttachmentFile(t("docFilter"));
    if (path) await attachCodePath(path);
  }

  /** The words sent while their files were being read. */
  const sendOnceRead = useRef<string | null>(null);
  useEffect(() => {
    if (filesRead.length) return;
    const said = sendOnceRead.current;
    sendOnceRead.current = null;
    if (said !== null && said === input && !attachErr) void send();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filesRead.length === 0]);

  /** A file picked, dropped on the window or pasted into the input. */
  async function attachCodePath(path: string) {
    setAttachErr("");
    try {
      if (model?.visionReady && isVisionImagePath(path)) {
        setCodeAttachments((cur) => [
          ...cur,
          { name: attachmentName(path), kind: "vision", text: "", chars: 0, truncated: false, path },
        ]);
      } else {
        // Documents (extracted) and non-vision images (OCR) both go here.
        // While one is read the message waits: sent, it went without it.
        const id = uid();
        setFilesRead((cur) => [...cur, { id, name: attachmentName(path) }]);
        try {
          const att = await readAttachment(path);
          if (!filesReadRef.current.some((r) => r.id === id)) return;
          if (att.kind === "scan" && !model?.visionReady) setAttachErr(t("attachScanBlind"));
          else setCodeAttachments((cur) => [...cur, { ...att, name: attachmentName(att.name), path }]);
        } finally {
          setFilesRead((cur) => cur.filter((r) => r.id !== id));
        }
      }
    } catch (e) {
      setAttachErr(typeof e === "string" ? e : t("readAttachFailed"));
    }
  }

  /** Sent while a turn runs: ask whether it waits for the turn (queued, sent
   *  once the turn ends) or cuts in — the turn stopped, and the message sent
   *  once it has wound down, so what the stopped turn did is in the record
   *  the new one starts from. Escape leaves it in the input. */
  async function sendWhileRunning() {
    const q = input.trim();
    if (!q) return;
    // After the key that sent it is done with: opened within it, the dialog's
    // default button took focus in time for the same Enter to press it.
    await new Promise((r) => setTimeout(r, 0));
    const pick = await choose({
      title: t("cmBusyTitle"),
      message: t("cmBusyMsg"),
      confirmLabel: t("cmBusyQueue"),
      altLabel: t("cmBusyInterrupt"),
    });
    if (!pick) return;
    setInput("");
    if (pick === "ok" || !runningRef.current) {
      // Queued — or the turn ended while the dialog was up: the queue sends
      // it next either way.
      if (runningRef.current) {
        setQueue((cur) => [...cur, q]);
        setQueueSid(runSidRef.current);
      } else void sendRef.current(q);
      return;
    }
    const winding = turnDone.current;
    stop();
    // Shown as waiting while the stopped turn winds down; taking it off the
    // queue meanwhile takes the message back.
    setQueue([q]);
    setQueueSid(sidRef.current);
    await winding?.catch(() => {});
    if (!queueRef.current.includes(q)) return;
    setQueue((cur) => cur.filter((x) => x !== q));
    void sendRef.current(q);
  }

  async function send(textArg?: string) {
    const text = (textArg ?? input).trim();
    if (!textArg && text.startsWith("/") && slashMenu.some((e) => e.cmd === text)) {
      runSlash(text);
      return;
    }
    if (!text || runningRef.current || !model || !workspace) return;
    // Its files are still being read: sent as soon as they are.
    if (!textArg && filesReadRef.current.length) {
      sendOnceRead.current = input;
      return;
    }
    // The model is at work elsewhere — a chat reply, a model loading.
    if (engineHeldRef.current) return;
    if (!textArg) setInput("");
    let finish = () => {};
    turnDone.current = new Promise<void>((r) => (finish = r));
    try {
      await runTurn(text, textArg);
    } finally {
      finish();
    }
  }

  async function runTurn(text: string, textArg?: string) {
    if (!model || !workspace) return;
    // The session this turn belongs to, fixed BEFORE the first await below.
    // Preparing a turn reads the project doc, the memory index and the skill
    // files, and none of that blocks the session list: switching sessions in
    // that window left the turn writing the OLD session's messages under the
    // NEW session's id and workspace.
    const turnSid = bodyRef.current.sid;
    /** Tell the user, if Chaty is not in front, about this turn. */
    const ping = (body: string) =>
      notifyRef.current?.(
        turnSid,
        sessionsRef.current.find((x) => x.id === turnSid)?.title || t("cmNewSession"),
        body,
      );
    // Sending expresses interest in the newest output — re-arm the follow.
    followRef.current = true;
    // Snapshot point: everything the agent writes/edits this turn is journaled
    // so the user can rewind to "before this message".
    const checkpointId = await agentCheckpointBegin().catch(() => undefined);
    const projectDoc = await loadProjectDoc();
    const memoryIndex = memoryEnabled
      ? await sessionMemoryIndex(memoryPinsRef.current, bodyRef.current.sid, () =>
          loadMemoryIndex({ readFile: (fp) => agentReadFile(fp) }).catch(() => ""),
        )
      : undefined;
    const skills = await skillsNow();
    const visionImgs = codeAttachments.flatMap((a) =>
      a.kind === "vision" && a.path ? [a.path] : a.kind === "scan" ? fitPages(a, model.nCtx) : (a.images ?? []),
    );
    const docAtts = codeAttachments.filter((a) => a.kind !== "vision" && a.text.trim());
    // Document / OCR text becomes context prepended to the model's prompt, but
    // the visible bubble keeps just the typed text (+ attachment chips).
    // As much of each as the window has room for beside the work itself, and
    // where the rest is to be read.
    const room = Math.floor((docRoom(model.nCtx) * 0.6) / Math.max(1, docAtts.length));
    const attachCtx = docAtts
      .map((a) => {
        const body = fitText(a.text, room);
        const rest =
          body.length < a.text.length || a.truncated
            ? `\n${t("cmAttachRest", { m: body.length, n: Math.max(a.chars, a.text.length), line: body.split("\n").length, path: a.path ?? a.name })}`
            : "";
        return `【${t("attachContextLabel")} ${a.name}】\n${body}${rest}`;
      })
      .join("\n\n");
    // Sessions the user pointed at with @: how each opened and where it got
    // to rides with the message, and its id lets the agent read the rest with
    // search_history rather than carrying a whole transcript it may not need.
    const refCtx = (
      await Promise.all(
        refSessions.map(async (r) => {
          const hits = await codeSessionSearch("", r.id, 4).catch(() => []);
          const body = hits.map((h) => `${h.role}: ${h.text}`).join("\n");
          return `【${t("cmRefSession")}「${r.title}」 id=${r.id}】\n${body}\n(${t("cmRefHint")})`;
        }),
      )
    ).join("\n\n");
    const userMsg: CodeMsg = {
      id: uid(),
      role: "user",
      text,
      steps: [],
      checkpointId,
      images: visionImgs.length ? visionImgs : undefined,
      attachments:
        codeAttachments.length || refSessions.length
          ? [
              ...refSessions.map((r) => ({ name: r.title, kind: "session" })),
              ...codeAttachments.map((a) => ({ name: a.name, kind: a.kind, path: a.path })),
            ]
          : undefined,
    };
    // A planning turn ends on a plan the user can carry out from under it.
    const asst: CodeMsg = {
      id: uid(),
      role: "assistant",
      text: "",
      steps: [],
      ...((modesRef.current[turnSid] ?? "auto") === "plan" ? { planned: true } : {}),
    };
    // The previous turn hands back exactly what it sent, so this one continues
    // from it instead of from a summary. Replaying that tail is what keeps the
    // model's own work in front of it — a follow-up used to arrive with the
    // tool results gone and only "(tools run: read_file, bash)" in their place,
    // so the model re-read files it had just read, and the prompt could not
    // extend the previous one either. The tail is only the truth while it is
    // still the end of the conversation: a rewind gives the turn before its
    // own back (rewound), and anything else that changed falls back to the
    // text record.
    // The newest turn that recorded a tail. Locally-injected assistant text
    // (/help) can sit after it without invalidating anything; a USER message
    // after it cannot, because a turn that answered one would have recorded a
    // tail of its own — so seeing one means this record is not the truth.
    const replay = replayableTail(msgs);
    const history: ChatMessage[] = replay ?? historyOf(msgs, agentLang(lang));
    // Moved on while the turn was being prepared: everything below belongs to
    // a session that is no longer on screen, so the turn is dropped and the
    // text handed back if the composer is still empty.
    if (bodyRef.current.sid !== turnSid) {
      if (!textArg) setInput((cur) => cur || text);
      return;
    }
    const base = [...msgs, userMsg, asst];
    const isFirstTurn = msgs.length === 0;
    setMsgs(base);
    // The turn holds its transcript from here, on screen or off (RunBox); a
    // stopped turn still winding down in this session shares it.
    const box: RunBox = { sid: turnSid, ws: workspace, msgs: base };
    for (const b of boxesRef.current) if (b.sid === turnSid) b.msgs = base;
    boxesRef.current.add(box);
    let endedPaused = false;
    /** The turn's answer, for its notification. */
    let finalSaid = "";
    setRunSid(turnSid);
    setRunningNow(true);
    // A run in flight, recorded outside React state. The webview reloads on its
    // own sometimes and takes the turn with it; without this the session simply
    // reappeared idle and there was nothing to say what had happened.
    localSave(RUN_INFLIGHT_KEY, String(Date.now()));
    const resumeFrom = stuckRef.current.get(turnSid) ?? null;
    stuckRef.current.delete(turnSid);
    setStats(null);
    // First message = the session EXISTS: on disk, in the sidebar, named
    // (fallback title from the message text; the model-polished title still
    // lands after the turn). Persisting only at turn end meant a paused or
    // crashed first turn left ZERO rows — the calculator and minesweeper
    // audits both lost their transcripts to exactly that.
    persist(base, bodyRef.current.workspace, turnSid);

    const signal = new AgentSignal();
    signalRef.current = signal;
    // A stopped turn still winds down after the controls are handed back, and
    // by then the user may be running another turn — in this session or a new
    // one. Whatever this turn reports past that point is about itself, not
    // the run on screen.
    const runSid = sid;
    runSidRef.current = runSid;
    const runCtx = model?.nCtx ?? 0;
    const owns = () => signalRef.current === signal;
    // A run's numbers are its session's: once that session is deleted (or
    // another is open) they no longer reach the screen — a stopped run's last
    // report used to land after the reset and put the old ring back.
    const shown = () => owns() && sidRef.current === runSid;
    const update = (fn: (a: CodeMsg) => CodeMsg) =>
      editSession(turnSid, (cur) => cur.map((m) => (m.id === asst.id ? fn(m) : m)));

    const turnImages = visionImgs;
    setCodeAttachments([]);
    setRefSessions([]);
    const modelInput = [refCtx, attachCtx, text].filter(Boolean).join("\n\n");
    await runAgentTurn(modelInput, history, workspace, agentLang(lang), {
      thinkMode: runThink,
      // Consumed once: this turn resumes the escape, the one after it starts clean.
      resume: resumeFrom ?? undefined,
      supportsThinking: model.supportsThinking,
      thinkSwitch: model.thinkSwitch,
      effort: nativeEffort && runThink !== "off" ? rung : undefined,
      nCtx: model.nCtx ?? undefined,
      maxSteps,
      temperature,
      sampling,
      thinkBudget,
      maxGenTokens,
      bashTimeout,
      projectDoc,
      skills,
      memoryIndex,
      // The session's transcript outlives its context window: search_history
      // reads back what compaction dropped, and the sessions the user @-ed.
      sessionId: turnSid,
      visionReady: model.visionReady,
      // Both engines keep an already-encoded image whose identity still
      // prefixes the new prompt, so dropping a stale screenshot only costs.
      // They differ in HOW pixels are fed: llama.cpp takes one chunk per tile,
      // MLX takes each picture's span in a single pass, and that is what
      // decides how many tiles a tall page may send.
      mediaPrefixReuse: true,
      mediaChunked: model.backend === "llama.cpp",
      multiImage: model.multiImage !== false,
      ragTopK,
      toolRole: model.toolRole ?? false,
      reasoningField: model.reasoningField ?? false,
      // The format this model was trained to write calls in (its template
      // says which); a family whose template names none gets the fallback.
      toolFormat: resolveToolFormat(toolFormat, model.toolFormat, toolFallback),
      // No vision encoder → still expose the browser suite, minus the two
      // screenshot tools: browser_read's digest is the model's eyes.
      // (ChatyWeb-Bench: 22/23 web tasks on a text-only 35B-A3B in this mode.)
      browserTextMode: !model.visionReady,
      images: turnImages.length ? turnImages : undefined,
      signal,
      // Out-of-workspace access always asks — even in bypass mode: bypass
      // covers per-step approvals, not widening the sandbox boundary itself.
      approveDir: (dir: string) => {
        ping(t("notifyCodeAskDir", { dir }));
        return new Promise<boolean>((resolve) => setDirAsk({ dir, resolve }));
      },
      // `sudo` is privileged/dangerous — ALWAYS ask with a dedicated dialog
      // (with optional secure password entry), even under bypass/allowlist.
      approveSudo: (cmd: string) => {
        ping(t("notifyCodeAsk", { what: cmd }));
        return new Promise<{ ok: boolean; password?: string }>((resolve) => setSudoAsk({ cmd, resolve }));
      },
      // The permission mode decides, as it stands when the call comes —
      // with the allowlist, read-only commands and "always allow" in it.
      approve: (call: ToolCall) => {
        // Already asked, while it was being written: the same answer — and
        // if there is none yet, the question now shows the whole change.
        const early = earlyAskRef.current;
        earlyAskRef.current = null;
        if (early && early.key === `${call.name}:${argPath(call.args)}`) {
          setApproval((cur) => (cur?.early ? { ...cur, call, early: false } : cur));
          return early.answer;
        }
        if (early) setApproval((cur) => (cur?.early ? null : cur));
        const v = verdictFor(modesRef.current[runSid] ?? "auto", call);
        if (v === "allow") return Promise.resolve(true);
        if (v === "plan") return Promise.resolve("plan" as const);
        ping(t("notifyCodeAsk", { what: toolSummary(call) }));
        return new Promise<boolean | "plan">((resolve) => setApproval({ call, resolve }));
      },
      // A file change is asked about as soon as its file is known, where the
      // mode asks: no waiting for the whole file to be written before
      // saying no to it.
      approveEarly: (call: ToolCall) => {
        if (verdictFor(modesRef.current[runSid] ?? "auto", call) !== "ask") return null;
        ping(t("notifyCodeAsk", { what: toolSummary(call) }));
        const answer = new Promise<boolean | "plan">((resolve) => setApproval({ call, resolve, early: true }));
        earlyAskRef.current = { key: `${call.name}:${argPath(call.args)}`, answer };
        return answer;
      },
      approveEarlyGone: () => {
        if (!earlyAskRef.current) return;
        earlyAskRef.current = null;
        setApproval((cur) => (cur?.early ? null : cur));
      },
      planMode: (modesRef.current[runSid] ?? "auto") === "plan",
      // While planning, a change is known not to run from its name — as the
      // mode stands then, so switching out of planning lets the next through.
      // And a question would stand in for the plan, which belongs in the
      // answer, where the choice to carry it out goes under it.
      blocked: (name: string) => {
        if ((modesRef.current[runSid] ?? "auto") !== "plan") return null;
        if (isFileEdit(name) || name === "web_download") return "plan";
        return name === "ask_user" ? "planAsk" : name === "update_plan" ? "planTodo" : null;
      },
      askFirstNote: true,
    }, {
      // DEV forensics: keep the last 200 raw rounds + injected corrections on
      // window.__agentTrace — `copy(window.__agentTrace)` in devtools dumps
      // the evidence the bench transcripts get via the same instrument.
      ...(import.meta.env.DEV
        ? {
            onTrace: (ev: { kind: string; text: string }) => {
              const w = window as unknown as { __agentTrace?: { kind: string; text: string }[] };
              (w.__agentTrace ??= []).push({ kind: ev.kind, text: ev.text.slice(0, 4000) });
              if (w.__agentTrace.length > 200) w.__agentTrace.shift();
            },
          }
        : {}),
      onThinking: (t) => update((m) => ({ ...m, liveThinking: t })),
      onStats: (tokens, tps) => shown() && setStats({ tokens, tps }),
      onContext: (used) => {
        // Kept with the session either way: opened again mid-run, its ring
        // is where the turn has got to.
        if (owns()) void sessionStatsSet("code", runSid, JSON.stringify({ ctxUsed: used, nCtx: runCtx })).catch(() => {});
        if (!shown()) return;
        setCtxUsed(used);
        setCtxTotal(runCtx);
      },
      // Followed off screen too (they show only on the run's own screen), so
      // coming back to the session shows what it is doing now.
      onPrefill: (frac) => owns() && setPrefill(frac),
      onCalling: (name) => owns() && setCallingTool(name),
      onDirGrants: (grants) => owns() && setDirGrants(grants),
      onPlan: (todos) => update((m) => ({ ...m, plan: todos })),
      onSaid: (text) =>
        update((m) => ({
          ...m,
          said: [...(m.said ?? []), { after: m.steps.length, text }],
          text: m.text.trim() === text.trim() ? "" : m.text,
        })),
      onCompacted: () => update((m) => ({ ...m, compacted: true })),
      onAskUser: (question, options) => {
        ping(t("notifyCodeQuestion", { q: question }));
        return new Promise<string>((resolve) => {
          setAskText("");
          setAsk({ question, options, resolve });
        });
      },
      onAssistantText: (full) => {
        update((m) => ({ ...m, text: full }));
        // An answer of some minutes has no step to be saved with.
        if (performance.now() - persistedAt.current > 10_000) persistSoon(turnSid);
      },
      onLiveStep: (step) =>
        update((m) => {
          const steps = [...m.steps];
          const i = steps.findIndex((s) => s.id === step.id);
          if (i >= 0) steps[i] = step;
          else steps.push(step);
          // The reasoning behind the call now rides on its card, and so do
          // the words before it — not twice.
          const said = step.said?.trim();
          const text = said && m.text.trim() === said ? "" : m.text;
          return { ...m, steps, liveThinking: "", text };
        }),
      onLiveStepGone: (id) => update((m) => ({ ...m, steps: m.steps.filter((s) => s.id !== id) })),
      onStep: (step) => {
        update((m) => {
          const steps = [...m.steps];
          const i = steps.findIndex((s) => s.id === step.id);
          if (i >= 0) steps[i] = step;
          else steps.push(step);
          // the reasoning is now captured on the step → clear the live buffer;
          // and the words it said, which streamed into the answer box, now
          // sit on the step — not twice.
          const said = step.said?.trim();
          const text = said && m.text.trim() === said ? "" : m.text;
          return { ...m, steps, liveThinking: "", text };
        });
        // Mid-run durability: every step lands on disk (debounced), so a
        // pause + quit — or a crash — loses at most the last two seconds,
        // not the whole transcript.
        persistSoon(turnSid);
      },
      onStepDiff: (stepId, diff) => {
        codeStepTextPut(turnSid, `${stepId}:diff`, JSON.stringify(diff)).catch((e) =>
          console.error("step diff save failed", e),
        );
      },
      onStepText: (stepId, text) => {
        codeStepTextPut(turnSid, stepId, text).catch((e) => console.error("step text save failed", e));
        update((m) => ({
          ...m,
          steps: m.steps.map((s) => (s.id === stepId ? { ...s, fullText: true } : s)),
        }));
        persistSoon(turnSid);
      },
      onFinal: (final, thinking, reason, stuck) => {
        // What the turn was stuck on, so "Continue" resumes the escape instead
        // of restarting it — see AgentOptions.resume.
        if (owns()) {
          if (reason === "steps" && stuck) stuckRef.current.set(turnSid, stuck);
          else stuckRef.current.delete(turnSid);
        }
        endedPaused = reason === "steps";
        finalSaid = final;
        update((m) => ({
          ...m,
          text: final,
          thinking: thinking || m.thinking,
          liveThinking: "",
          paused: reason === "steps",
        }));
      },
      onError: (msg) => update((m) => ({ ...m, text: (m.text ? m.text + "\n\n" : "") + `**${msg}**` })),
      // Keep the tail on the newest assistant turn only — it is the only one
      // ever replayed, and every earlier copy would be dead weight in the
      // session file, which stores the whole transcript verbatim.
      // Only in this turn's own transcript: after a switch, clearing "every
      // other" tail wiped the one the open session needed to resume from.
      onTranscript: (tail) =>
        editSession(turnSid, (cur) =>
          !cur.some((m) => m.id === asst.id)
            ? cur
            : cur.map((m) =>
                m.id === asst.id
                  ? { ...m, prompt: tail, mark: markOf(tail) }
                  : m.prompt
                    ? { ...m, prompt: undefined }
                    : m,
              ),
        ),
    });

    // What the turn left changed in the workspace, file by file, for the card
    // under its answer — read before the next turn can touch anything.
    let changedN = 0;
    if (checkpointId != null) {
      const changes = await agentCheckpointChanges(checkpointId).catch(() => [] as CpChange[]);
      changedN = changes.length;
      if (changes.length) {
        update((m) => ({ ...m, changes: changes.map(toTurnChange), changesCp: checkpointId }));
      }
    }

    // Stop hands the controls back at once, but a stopped turn can take a while
    // to wind down (a command it was running still has to end). By then the
    // user may have sent the next turn — or opened a new session — and this
    // cleanup used to reset THAT run: marked it not running, cleared its
    // approval dialog (leaving the run waiting on an answer that could never
    // come) and its in-flight marker. Only the run that still owns the
    // controls resets them.
    boxesRef.current.delete(box);
    const gone = goneRef.current.has(turnSid);
    const onScreen = sidRef.current === turnSid;
    // Messages queued while the agent was working → run them in order — on
    // its own screen; off it, they wait there for you to come back.
    const next = queueRef.current[0];
    const queued = next !== undefined && !signal.cancelled && !gone && queueSidRef.current === turnSid;
    // Ended out of sight: what it came to (the next queued message runs on at
    // once on its own screen, so that one says nothing yet).
    if (!gone && !signal.cancelled && !(queued && onScreen)) {
      const said = notePreview(finalSaid);
      const changed = changedN ? t("notifyCodeChanged", { n: changedN }) : "";
      ping(
        endedPaused
          ? t("notifyCodePaused")
          : [changed, said].filter(Boolean).join(" · ") || t("notifyCodeDone"),
      );
    }
    if (owns()) {
      setRunningNow(false);
      setRunSid(null);
      localStorage.removeItem(RUN_INFLIGHT_KEY);
      setApproval(null);
      setPrefill(null);
      setCallingTool(null);
      // Ended where you were not looking: its row says so until you look —
      // waiting on you (paused, or with messages queued) or done.
      if (!gone && !signal.cancelled && !(activeRef.current && onScreen))
        markSession(turnSid, endedPaused || (queued && !onScreen) ? "pending" : "done");
      // The agent goes back to the session on screen (settleBackend).
      if (!onScreen) settleBackend();
    }
    // Persisted unless the session was deleted meanwhile — writing then would
    // resurrect the file the user just removed. On screen, from the screen;
    // off it, from the turn's own transcript.
    if (!gone) {
      if (onScreen) {
        setMsgs((cur) => {
          persist(cur, bodyRef.current.workspace, turnSid);
          return cur;
        });
      } else persist(box.msgs, box.ws, turnSid);
    }

    // A fresh session is named once its first turn is over, on a cache of the
    // engine's own (`scratch`), as a chat is. Named before it, as it was while
    // the engine had one cache for everything, the first word waited for the
    // title to be thought up.
    if (isFirstTurn && !gone) void makeSessionTitle(turnSid, text, visionImgs.length);

    if (queued) {
      if (onScreen) {
        setQueue((q) => q.slice(1));
        void send(next);
      } else queueHeldRef.current = turnSid;
    }
  }

  /** On the running turn's own screen — or nothing runs. Reading another
   *  session while a turn runs shows that session as it is, idle. */
  const here = !running || runSid === null || runSid === sid;
  const runningHere = running && here;
  const stateOf = (id: string): SessionState =>
    running && runSid === id ? (waiting ? "pending" : "busy") : (marks[id] ?? null);
  /** Why sending waits on this screen, and where to go instead. */
  const held: { text: string; go: () => void } | null =
    running && !here && runSid
      ? { text: t(waiting ? "busyCodeWaiting" : "busyCode", { title: runTitle || t("cmUntitled") }), go: () => void openSession(runSid) }
      : engineHeld === "chat"
        ? { text: t("busyChat"), go: () => onGoChat?.() }
        : engineHeld === "load"
          ? { text: t("busyLoad"), go: () => {} }
          : null;

  /** A reply's copy button, once the run is over. */
  const copyButton = (m: CodeMsg) =>
    !runningHere && (
      <button
        className="cm-copy"
        title={t("copy")}
        onClick={() => {
          void copyToClipboard(m.text);
          setCopiedId(m.id);
          setTimeout(() => setCopiedId((c) => (c === m.id ? null : c)), 1200);
        }}
      >
        {copiedId === m.id ? (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6L9 17l-5-5" /></svg>
        ) : (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 012-2h10" /></svg>
        )}
      </button>
    );

  /** The folded view of an assistant turn (Settings → Code → collapse tool
   *  calls): its words and runs, which run is going on, what is happening,
   *  and whether that needs a line of its own under what was said last. */
  const foldOf = (m: CodeMsg, isLast: boolean) => {
    // A run is keyed by its place among the turn's runs, not by its first
    // step: the line for a run not yet begun — the thinking before it, its
    // call still being written — then carries the key of the run it turns
    // into, and stays the same element. Keyed by step, the line was dropped
    // for a new one as the step arrived, and a run opened by hand shut.
    let runs = 0;
    const segs = segmentsOf(m.steps, m.said).map((x) => (x.kind === "tools" ? { ...x, key: `run-${runs++}` } : x));
    const tail = segs[segs.length - 1];
    const turnLive = runningHere && isLast;
    // Words in the answer box: the model is speaking — a step's words before
    // its call, or the answer. Thinking is not what is happening then.
    const speaking = !!m.text.trim();
    const lastStep = m.steps[m.steps.length - 1];
    // What is happening, most specific first: a call waiting on the user, a
    // step running, the prompt being read, a call being written (named once
    // its tool is), thinking.
    const activity: Activity | null = !turnLive
      ? null
      : approval
        ? { key: "actAwaiting" }
        : lastStep?.status === "running"
          ? activityOf(lastStep)
          : prefill != null
            ? { key: "actPrefill", x: `${prefillPct(prefill)}%` }
            : callingTool !== null
              ? callingTool
                ? activityOf({ id: "", call: { name: callingTool as never, args: {} }, status: "running" })
                : { key: "actUsingTools" }
              : speaking
                ? { key: "actReplying" }
                : { key: "actThinking" };
    // A file being written or edited, or waiting for its approval: its lines
    // so far, as its card counts them.
    const written = activity && lastStep?.status === "running" && lastStep.live ? liveScanOf(lastStep.live) : null;
    if (activity && written) activity.diff = { added: written.added, removed: written.removed };
    // Thinking or replying after a run is that run going on: its line says
    // so, over the words. A call written after words is the next run's, under
    // them.
    const activeKey = turnLive && tail?.kind === "tools" && (!speaking || activity?.key === "actReplying") ? tail.key : null;
    // The thinking that is not a step's — before the answer, or before a call
    // still being written — goes in the last run, out of sight like the rest.
    // A turn with no run shows it as any reply does.
    const lastRun = [...segs].reverse().find((s) => s.kind === "tools")?.key ?? null;
    return { segs, activeKey, activity, bottom: activity && !activeKey ? activity : null, lastRun, nextRun: `run-${runs}`, turnLive };
  };

  // Either separator: split on "/" alone, a Windows workspace showed its whole
  // path where its folder name belongs.
  const wsName = workspace ? workspaceName(workspace) : null;
  /** Folders worked in before, the latest first: one press from a session
   *  with no folder yet, where the way in was the file dialog alone. */
  const recentDirs = useMemo(() => recentWorkspaces(sessions, 5), [sessions]);

  // The whole session as a JSONL trace (the top row's export button). It
  // reads the session as it is when pressed, not as it was when handed over.
  const traceOf = useRef({ sid, msgs, workspace, title: "", model: model?.name ?? null });
  traceOf.current = {
    sid,
    msgs,
    workspace,
    title: sessions.find((s) => s.id === sid)?.title ?? msgs.find((m) => m.role === "user")?.text.slice(0, 60) ?? "session",
    model: model?.name ?? null,
  };
  const exportTrace = useCallback(async () => {
    const cur = traceOf.current;
    if (cur.msgs.length === 0) return false;
    const content = await buildCodeTrace(
      { id: cur.sid, title: cur.title, workspace: cur.workspace, model: cur.model, app: `Chaty ${__APP_VERSION__}` },
      cur.msgs,
      (key) => codeStepTextGet(cur.sid, key),
    );
    const safe = cur.title.replace(/[\\/:*?"<>|\n]+/g, "_").slice(0, 60) || "session";
    return exportTextFile(`${safe}.jsonl`, content, "jsonl");
  }, []);
  const hasTurns = msgs.length > 0;
  useEffect(() => {
    onExportable?.(active && hasTurns ? exportTrace : null);
  }, [active, hasTurns, exportTrace, onExportable]);

  const commitRename = () => {
    const r = renaming;
    setRenaming(null);
    const title = r?.draft.replace(/\s+/g, " ").trim();
    if (!r || !title) return;
    // Every later save of the session keeps it.
    titlesRef.current.set(r.id, title);
    void codeSessionRename(r.id, title).then(refreshSessions).catch(console.error);
  };
  type SessionMeta = (typeof sessions)[number];
  const sessionActions = useLive<RowActions<SessionMeta>>({
    click: (s, e) => {
      if (!selectClick(sessSel, s.id, e)) void openSession(s.id);
    },
    rename: (s) => setRenaming({ id: s.id, draft: s.title }),
    setDraft: (s, draft) => setRenaming({ id: s.id, draft }),
    commitRename,
    cancelRename: () => setRenaming(null),
    remove: (s) => void deleteSession(s.id),
  });
  const sessionRow = (s: SessionMeta) => (
    <SessionRow
      key={s.id}
      row={s}
      active={s.id === sid && !sessSel.selecting}
      selecting={sessSel.selecting}
      picked={sessSel.selected.has(s.id)}
      state={stateOf(s.id)}
      draft={renaming?.id === s.id ? renaming.draft : null}
      actions={sessionActions}
    />
  );
  const sq = sessQuery.trim().toLowerCase();
  const shownSessions = sq
    ? sessions.filter((x) => x.title.toLowerCase().includes(sq) || sessMatches.has(x.id))
    : sessions;
  // The order the rows are shown in, for Shift-ranges and "all".
  sessSel.order(
    (sq
      ? shownSessions
      : groupByWorkspace
        ? groupSessionsByWorkspace(sessions).flatMap((g) =>
            collapsedWs.has(g.path ?? "") ? [] : recencyGroups(g.sessions).flatMap((r) => r.items),
          )
        : recencyGroups(sessions).flatMap((g) => g.items)
    ).map((x) => x.id),
  );

  const toggleWsGroup = (key: string) =>
    setCollapsedWs((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="code-mode" style={active ? undefined : { display: "none" }}>
      <aside
        className={`code-rail ${railHidden ? "folded" : ""}`}
        style={{ width: railW, marginLeft: railHidden ? -railW : 0 }}
        inert={railHidden || undefined}
      >
        <button className="cm-new" onClick={newSession}>
          <Icon name="plus" size={13} strokeWidth={2} /> {t("cmNewSession")}
        </button>
        {sessions.length > 0 && (
          <div className="conv-search">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="M21 21l-4.3-4.3" strokeLinecap="round" />
            </svg>
            <input
              type="text"
              placeholder={t("cmSearchSessions")}
              value={sessQuery}
              onChange={(e) => setSessQuery(e.target.value)}
            />
            {sessQuery && (
              <button className="conv-search-clear" onClick={() => setSessQuery("")} title={t("cancel")}>
                <Icon name="x" size={11} strokeWidth={2.2} />
              </button>
            )}
            <SelectToggle ms={sessSel} />
          </div>
        )}
        <div className="cm-sessions">
          {sessions.length === 0 ? (
            <div className="cm-empty-list">{t("cmNoSessions")}</div>
          ) : sq ? (
            shownSessions.length === 0 ? (
              <div className="cm-empty-list">{t("noMatches")}</div>
            ) : (
              shownSessions.map(sessionRow)
            )
          ) : groupByWorkspace ? (
            groupSessionsByWorkspace(sessions).map((g) => {
              const key = g.path ?? "";
              const folded = collapsedWs.has(key);
              return (
                <div key={key || "(none)"} className="cm-ws-block">
                  <button
                    className={`cm-ws-group ${g.path && g.path === workspace ? "current" : ""}`}
                    title={g.path ?? ""}
                    aria-expanded={!folded}
                    onClick={() => toggleWsGroup(key)}
                  >
                    <Icon name={folded ? "chevron-right" : "chevron-down"} size={13} />
                    <Icon name="folder" size={15} />
                    <span className="cm-ws-group-name">{g.path ? g.name : t("cmNoWorkspace")}</span>
                    <span className="cm-ws-group-count">{g.sessions.length}</span>
                  </button>
                  {/* Inside a workspace, by when they were last touched — as
                      the rail is ungrouped. */}
                  {!folded &&
                    recencyGroups(g.sessions).map((r) => (
                      <div key={r.key} className="conv-group cm-ws-recency">
                        <div className="conv-group-label">{t(RECENCY_LABEL[r.key])}</div>
                        {r.items.map(sessionRow)}
                      </div>
                    ))}
                </div>
              );
            })
          ) : (
            // Grouped by when they were last touched, as the chat sidebar is.
            recencyGroups(sessions).map((g) => (
              <div key={g.key} className="conv-group">
                <div className="conv-group-label">{t(RECENCY_LABEL[g.key])}</div>
                {g.items.map(sessionRow)}
              </div>
            ))
          )}
        </div>
        <SelectBar ms={sessSel} onDelete={() => void deleteSelectedSessions()} />
        <div className="side-status">
          <span className="ss-meta">v{__APP_VERSION__}</span>
        </div>
        <div
          className="sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label={t("resizeSidebar")}
          onPointerDown={onRailResize}
          onDoubleClick={onRailReset}
        />
      </aside>

      <main className="code-main">
        {active &&
          headSlot &&
          createPortal(
            <div className="code-head" data-tauri-drag-region>
              {/* No folder and nothing said: the page itself asks for one. */}
              {(workspace || !fresh || !model) && <button
                className="cm-ws"
                onClick={() => void pickWorkspace()}
                disabled={running}
                title={workspace ?? t("cmOpenFolder")}
                aria-label={workspace ? undefined : t("cmOpenFolder")}
              >
                <Icon name="folder" size={14} />
                {wsName ? <span className="cm-ws-name">{wsName}</span> : <span className="cm-ws-pick">{t("cmOpenFolder")}</span>}
                <Icon name="chevron-down" size={11} strokeWidth={2} className="cm-ws-caret" />
              </button>}
              {((here && dirGrants.length > 0) || workspace) && (
                <div className="cm-grants">
                  {(here ? dirGrants : []).map((d) => (
                    <span key={d} className="cm-grant-chip" title={d}>
                      <Icon name="folder" size={11} />
                      <span className="cm-grant-name">{workspaceName(d)}</span>
                      <button className="cm-grant-del" title={t("cmGrantRevoke")} onClick={() => void revokeDir(d)}>
                        <Icon name="x" size={10} strokeWidth={2.2} />
                      </button>
                    </span>
                  ))}
                  {workspace && (
                    <button className="cm-grant-add" title={t("cmGrantAddTip")} aria-label={t("cmGrantAddTip")} onClick={() => void addGrantDir()}>
                      <Icon name="plus" size={13} strokeWidth={2} />
                    </button>
                  )}
                </div>
              )}
              <span className="cm-head-spacer" data-tauri-drag-region />
              {downloads.length > 0 && (
                <span
                  className="cm-bgjobs cm-dl-badge"
                  title={downloads.map((d) => `#${d.id} ${d.url} → ${d.path}`).join("\n")}
                >
                  <span className="cm-spin" /> <Icon name="download" size={12} /> {downloads.length}
                  {downloads[0].total
                    ? ` · ${Math.min(100, Math.round((downloads[0].downloaded / downloads[0].total) * 100))}%`
                    : ` · ${fmtBytes(downloads[0].downloaded)}`}
                </span>
              )}
              {bgJobs.length > 0 &&
                (() => {
                  const live = bgJobs.filter((j) => j.running).length;
                  return (
                    <button
                      ref={bgPillRef}
                      className={`cm-bgjobs ${showBg ? "active" : ""}`}
                      title={t("bgOpenHint")}
                      onClick={() => setShowBg((v) => !v)}
                    >
                      {live > 0 ? <span className="cm-spin" /> : <Icon name="check" size={12} strokeWidth={2.4} />}
                      {live > 0 ? (
                        <>
                          <span className="cm-bg-n">{live}</span>
                          <span className="cm-head-label">{t("cmBgCount", { n: String(live) })}</span>
                        </>
                      ) : (
                        <span className="cm-head-label">{t("bgTitle")}</span>
                      )}
                    </button>
                  );
                })()}
              {showBg && (
                <BgTasksPanel
                  anchorRef={bgPillRef}
                  jobs={bgJobs}
                  onClose={() => setShowBg(false)}
                  onChanged={() => agentBgAll().then(setBgJobs).catch(() => {})}
                />
              )}
            </div>,
            headSlot,
          )}

        <div className="code-wrap">
        <div className="code-scroll" ref={scrollRef}>
          <BeforeCommit onBefore={noteCommit}>
          {msgs.length === 0 ? (
            <div className="cm-welcome">
              <div className="cm-welcome-title">{t("cmWelcome")}</div>
              <div className="cm-welcome-sub">
                {!model ? t("cmWelcomeNoModel") : workspace ? t("cmWelcomeReady") : t("cmWelcomePick")}
              </div>
            </div>
          ) : (
            <div className="cm-thread" ref={threadRef}>
            {msgs.map((m, mi) => {
              const f = collapseTools && m.role !== "user" ? foldOf(m, mi === msgs.length - 1) : null;
              // The turn being written: its words fade in as they come (see
              // lib/streamFade), rendered block by block like a chat reply.
              const live = runningHere && mi === msgs.length - 1;
              const pending = m.text.trim();
              if (pending) lastWords.current.set(m.id, pending);
              const streamedLast = lastWords.current.get(m.id);
              const isSettled = (key: string, text: string) => {
                const id = `${m.id}:${key}`;
                if (settled.current.has(id)) return true;
                if (pending || !streamedLast || !sameWords(text, streamedLast)) return false;
                settled.current.add(id);
                return true;
              };
              return m.role === "user" ? (
                <div key={m.id} className="cm-user-row">
                  {/* Pictures over the words, as in chat. */}
                  {m.images && m.images.length > 0 && (
                    <span className={`msg-images over${m.images.length > 1 ? " many" : ""}`}>
                      {m.images.map((p) => (
                        <ImageThumb key={p} path={p} size={m.images!.length > 1 ? 168 : 280} onOpen={() => setPreviewImg(p)} />
                      ))}
                    </span>
                  )}
                  <div className="cm-user" data-copy={m.text}>
                    {m.attachments && m.attachments.some((a) => a.kind !== "vision") && (
                      <span className="cm-user-docs">
                        {m.attachments.filter((a) => a.kind !== "vision").map((a, i) => (
                          <span key={a.name + i} className="cm-attach-doc" title={a.kind === "session" ? t("cmRefSession") : a.name}>
                            {a.kind === "session" ? (
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 109-9 9 9 0 00-6.4 2.7L3 8M3 4v4h4M12 7v5l3.5 2" /></svg>
                            ) : (
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8zM14 2v6h6" /></svg>
                            )}
                            <span className="cm-attach-doc-name">{a.name}</span>
                          </span>
                        ))}
                      </span>
                    )}
                    {m.text}
                  </div>
                  {/* Under the message at its right, on hover, as in chat. */}
                  <div className="user-actions">
                    <UserCopy content={m.text} title={t("copyMsg")} />
                    {m.checkpointId != null && !running && (
                      <button className="user-edit" title={t("cmRewindHint")} onClick={() => void rewindTo(m)}>
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8" /><path d="M3 3v5h5" /></svg>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div key={m.id} className="cm-asst">
                  {m.compacted && (
                    <div className="cm-compacted">
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M13 2L4 14h6l-1 8 9-12h-6z" /></svg>
                      {t("cmCompacted")}
                    </div>
                  )}
                  {m.plan && m.plan.length > 0 && <PlanPanel plan={m.plan} label={t("cmPlan")} />}
                  {f ? (
                    // Folded: the model's words in the open, the runs of steps
                    // between them one line each — the run going on says what
                    // is happening, and every thought sits in a run. One list,
                    // so a line becomes its run without being replaced.
                    [
                    ...f.segs.map((seg) =>
                      seg.kind === "say" ? (
                        <div key={seg.key} className={`cm-asst-text answer cm-said${isSettled(seg.key, seg.text) ? " settled" : ""}`}>
                          <Markdown>{seg.text}</Markdown>
                        </div>
                      ) : (
                        <ToolRun
                          key={seg.key}
                          steps={seg.steps}
                          activity={seg.key === f.activeKey ? f.activity : null}
                          thinking={seg.key === f.activeKey && f.activity?.key === "actThinking" ? m.liveThinking : undefined}
                        >
                          {seg.steps.map((s) => (
                            <div key={s.id} className="cm-block">
                              {s.thinking && <ThinkPanel text={s.thinking} label={t("cmThought")} />}
                              <StepCard step={s} sessionId={sid} onPreview={setPreviewImg} liveOpen={liveCardsOpen} />
                            </div>
                          ))}
                          {seg.key === f.lastRun && m.thinking && <ThinkPanel text={m.thinking} label={t("cmThought")} />}
                          {/* The live thought, unless the run not yet begun holds it. */}
                          {seg.key === f.lastRun && (
                            <Exit ms={260} collapse>{m.liveThinking && !f.bottom ? <ThinkPanel text={m.liveThinking} live label={t("cmThinking")} /> : null}</Exit>
                          )}
                        </ToolRun>
                      ),
                    ),
                    ...(() => {
                      // The words being written — or the answer, once written
                      // — in one place for the whole turn: above the line of
                      // the run a call they come before begins, which says
                      // what is happening under them. They moved between
                      // here and under the runs as the line came and went.
                      // Once the turn is over they are where they stay: not
                      // brought in again should the thought's line take its
                      // place over them.
                      const words = pending ? (
                        <div key="said-pending" className={`cm-asst-text answer cm-said${live ? "" : " settled"}`} data-copy={m.text}>
                          <TurnMarkdown text={m.text} live={live} />
                          {copyButton(m)}
                        </div>
                      ) : null;
                      if (f.turnLive) {
                        const line = f.bottom ? (
                          <ToolRun
                            key={f.nextRun}
                            steps={[]}
                            activity={f.bottom}
                            thinking={f.bottom.key === "actThinking" ? m.liveThinking : undefined}
                          >
                            <Exit ms={260} collapse>{m.liveThinking ? <ThinkPanel text={m.liveThinking} live label={t("cmThinking")} /> : null}</Exit>
                          </ToolRun>
                        ) : (
                          // Thinking or replying in the run going on: no line
                          // of its own.
                          <ToolRun key={f.nextRun} steps={[]} hidden />
                        );
                        // Replying with no run before it: the line over the
                        // words, as a run's line is when it replies after one —
                        // and, the turn over with no call, the thought's line
                        // there. A call the words come before is under them.
                        return f.bottom?.key === "actReplying"
                          ? [line, ...(words ? [words] : [])]
                          : [...(words ? [words] : []), line];
                      }
                      // A turn that called no tool keeps its thought in a run
                      // of its own, over its answer: one line, opened by hand.
                      if (!f.lastRun && (m.thinking || m.liveThinking)) {
                        return [
                          <ToolRun key={f.nextRun} steps={[]} doneLabel={t("cmThought")}>
                            <div className="cm-think-body">
                              <Markdown>{[m.thinking, m.liveThinking].filter(Boolean).join("\n\n")}</Markdown>
                            </div>
                          </ToolRun>,
                          ...(words ? [words] : []),
                        ];
                      }
                      // Over: the line under the words goes as a note comes.
                      return [...(words ? [words] : []), <ToolRun key={f.nextRun} steps={[]} hidden />];
                    })(),
                    ]
                  ) : (
                    <>
                    {/* What the model said between its steps stays where it said it:
                        with a step's call, or with a plan update (which has no card). */}
                    {m.steps.map((s, i) => (
                      <Fragment key={s.id}>
                        {(m.said ?? [])
                          .filter((w) => w.after === i)
                          .map((w, j) => (
                            <div key={`said-${j}`} className="cm-asst-text answer cm-said">
                              <Markdown>{w.text}</Markdown>
                            </div>
                          ))}
                        <div className="cm-block">
                          {s.thinking && <ThinkPanel text={s.thinking} label={t("cmThought")} />}
                          {s.said && (
                            <div className="cm-asst-text answer cm-said">
                              <Markdown>{s.said}</Markdown>
                            </div>
                          )}
                          <StepCard step={s} sessionId={sid} onPreview={setPreviewImg} liveOpen={liveCardsOpen} />
                        </div>
                      </Fragment>
                    ))}
                    {(m.said ?? [])
                      .filter((w) => w.after >= m.steps.length)
                      .map((w, j) => (
                        <div key={`said-end-${j}`} className="cm-asst-text answer cm-said">
                          <Markdown>{w.text}</Markdown>
                        </div>
                      ))}
                    <Exit ms={260} collapse>{m.liveThinking && <ThinkPanel text={m.liveThinking} live label={t("cmThinking")} />}</Exit>
                    </>
                  )}
                  {!f && m.thinking && <ThinkPanel text={m.thinking} label={t("cmThought")} />}
                  {m.text && !f && (
                    <div className="cm-asst-text answer" data-copy={m.text}>
                      <TurnMarkdown text={m.text} live={live} />
                      {copyButton(m)}
                    </div>
                  )}
                  {/* A turn stopped before it said or did anything says so. */}
                  {!(runningHere && m === msgs[msgs.length - 1]) &&
                    !m.text && !m.thinking && !m.liveThinking && !m.steps.length && !m.plan?.length && !m.said?.length && (
                      <div className="reply-stopped">{t("replyStopped")}</div>
                    )}
                  {m.changes && m.changes.length > 0 && (
                    <TurnChangesCard
                      changes={m.changes}
                      disabled={running}
                      onUndo={(paths) => void undoChanges(m, paths)}
                    />
                  )}
                  {m.planned && !m.paused && !running && mode === "plan" && m === msgs[msgs.length - 1] && m.text.trim() && keptPlanning !== m.id && (
                    // The plan is written: carry it out — edits accepted, or
                    // each one asked — or say what to change and keep planning.
                    <div className="cm-plan-go">
                      <span className="cm-plan-go-q">{t("planReady")}</span>
                      <button
                        className="cm-plan-go-btn primary"
                        onClick={() => {
                          pickMode("acceptEdits");
                          void send(t("planGoMsg"));
                        }}
                      >
                        {t("planGoAccept")}
                      </button>
                      <button
                        className="cm-plan-go-btn"
                        onClick={() => {
                          pickMode("manual");
                          void send(t("planGoMsg"));
                        }}
                      >
                        {t("planGoManual")}
                      </button>
                      <button
                        className="cm-plan-go-btn"
                        onClick={() => {
                          // Still planning: the choice goes, and the input
                          // asks for what to change.
                          setKeptPlanning(m.id);
                          inputRef.current?.focus();
                        }}
                      >
                        {t("planKeep")}
                      </button>
                    </div>
                  )}
                  {m.paused && !running && m === msgs[msgs.length - 1] && (
                    <button
                      className="cm-continue"
                      onClick={() => void send(lang === "zh" ? "继续" : "continue")}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
                      {t("cmContinue")}
                    </button>
                  )}
                  {/* Folding away as what replaces it opens: gone in a frame
                      while the thought opened from nothing, the turn's end
                      went up and came down again. */}
                  <Exit ms={260} collapse>
                    {!collapseTools && runningHere && m === msgs[msgs.length - 1] && !m.text && !m.liveThinking && m.steps.length === 0
                      ? prefill != null
                        ? <PrefillRing frac={prefill} size={18} />
                        : <span className="cm-spin cm-working" />
                      : null}
                  </Exit>
                </div>
              );
            })}
            </div>
          )}
          </BeforeCommit>
        </div>
        <JumpBottom
          shown={showJump && msgs.length > 0}
          title={t("jumpLatest")}
          onClick={() => {
            followRef.current = true;
            scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
          }}
        />
        </div>

        <div className="code-composer" ref={footRef}>
          {/* What stands over the box. In an empty session it floats there,
              taking no room: the welcome is centred in the space above, and
              a load's tab coming and going moved it up and back down. */}
          <div className={`cm-above${msgs.length === 0 ? " float" : ""}`}>
          <div className="cm-above-in">
          {/* What the agent is doing sits inside the composer, as chat's
              status line does: above it, the transcript's fade covered it. */}
          <Exit ms={200}>
          {runningHere && (() => {
            // The same words the folded run uses — what is going on now, the
            // tool it is by name — whichever way the steps are shown.
            const cur = msgs[msgs.length - 1];
            const act = cur && cur.role !== "user" ? foldOf(cur, true).activity : null;
            const label =
              prefill != null ? t("cmPrefill") : act ? <ActivityLabel activity={act} /> : t(cur?.role === "user" ? "cmRunning" : "actReplying");
            return (
              <div className="cm-runbar">
                {prefill != null ? <PrefillRing frac={prefill} /> : <span className="cm-spin" />}
                <span className="cm-runbar-label">{label}</span>
                {prefill != null && <PrefillLeft frac={prefill} />}
                {prefill == null && act && <ActivityDiff activity={act} />}
                {stats && (
                  <span className="cm-runbar-stats">
                    {stats.tokens} tok{stats.tps > 0 ? ` · ${stats.tps.toFixed(1)} tok/s` : ""}
                  </span>
                )}
              </div>
            );
          })()}
          </Exit>
          {queue.length > 0 && queueSid === sid && (
            <div className="cm-queue">
              {queue.map((q, i) => (
                <span key={i} className="cm-queue-chip" title={q}>
                  <span className="cm-queue-text">{q}</span>
                  <button
                    className="cm-queue-del"
                    onClick={() => setQueue((cur) => cur.filter((_, j) => j !== i))}
                  >
                    <Icon name="x" size={10} strokeWidth={2.2} />
                  </button>
                </span>
              ))}
            </div>
          )}
          {/* Sending waits on a run elsewhere: a tab on the box's top edge
              says where. */}
          <Exit ms={260} collapse>
            {held && !runningHere ? (
              <BusyNote dock text={held.text} go={engineHeld === "load" && !running ? undefined : t("busyGo")} onGo={held.go} />
            ) : null}
          </Exit>
          </div>
          </div>
          {/* One box, as chat's and the studios' are: what goes with the
              message over it, and under it how it runs — thinking, what is
              asked before it is done, the context in use — and Send. */}
          <div className="cm-input-row cbox" onMouseDown={focusBoxText}>
            {(codeAttachments.length > 0 || refSessions.length > 0 || filesRead.length > 0 || attachErr) && (
              <div className="cm-attach-row">
                {refSessions.map((r) => (
                  <span key={r.id} className="cm-attach-doc" title={`${t("cmRefSession")}: ${r.title}`}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 109-9 9 9 0 00-6.4 2.7L3 8M3 4v4h4M12 7v5l3.5 2" /></svg>
                    <span className="cm-attach-doc-name">{r.title}</span>
                    <button
                      className="cm-attach-del"
                      title={t("cmRefRemove")}
                      onClick={() => setRefSessions((cur) => cur.filter((x) => x.id !== r.id))}
                    >
                      <Icon name="x" size={10} strokeWidth={2.2} />
                    </button>
                  </span>
                ))}
                {codeAttachments.map((a, i) =>
                  a.kind === "vision" && a.path ? (
                    <span key={a.path} className="attach-pic" title={a.name}>
                      <ImageThumb path={a.path} size={56} onOpen={() => setPreviewImg(a.path!)} />
                      <button
                        className="attach-pic-x"
                        title={t("removeAttach")}
                        aria-label={t("removeAttach")}
                        onClick={() => setCodeAttachments((cur) => cur.filter((_, j) => j !== i))}
                      >
                        <Icon name="x" size={10} strokeWidth={2.2} />
                      </button>
                    </span>
                  ) : (
                    <span key={a.name + i} className="cm-attach-doc" title={a.name}>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8zM14 2v6h6" /></svg>
                      <span className="cm-attach-doc-name">{a.name}</span>
                      <button
                        className="cm-attach-del"
                        title={t("removeAttach")}
                        onClick={() => setCodeAttachments((cur) => cur.filter((_, j) => j !== i))}
                      >
                        <Icon name="x" size={10} strokeWidth={2.2} />
                      </button>
                    </span>
                  ),
                )}
                {filesRead.map((r) => (
                  <span key={r.id} className="cm-attach-doc" role="status">
                    <span className="cm-attach-doc-name attach-reading">{t("attachReading", { name: r.name })}</span>
                    <button
                      className="cm-attach-del"
                      title={t("removeAttach")}
                      onClick={() => setFilesRead((cur) => cur.filter((x) => x.id !== r.id))}
                    >
                      <Icon name="x" size={10} strokeWidth={2.2} />
                    </button>
                  </span>
                ))}
                {attachErr && <span className="cm-attach-err">{attachErr}</span>}
              </div>
            )}
            {slashMenu.length > 0 && (
              <div className="cm-slash" ref={keepListInWindow}>
                {slashMenu.map((entry, i) => (
                  <button
                    key={entry.cmd}
                    ref={i === slashSel ? keepInView : undefined}
                    className={`cm-slash-item ${i === slashSel ? "sel" : ""}`}
                    onMouseEnter={() => setSlashSel(i)}
                    onClick={() => runSlash(entry.cmd)}
                  >
                    <span className="cm-slash-cmd">{entry.cmd}</span>
                    <span className="cm-slash-desc">{entry.desc}</span>
                  </button>
                ))}
              </div>
            )}
            {slashMenu.length === 0 && atMenu.length > 0 && (
              <div className="cm-slash" ref={keepListInWindow}>
                {atMenu.map((e, i) => (
                  <button
                    key={e.kind === "file" ? e.path : e.id}
                    ref={i === atSel ? keepInView : undefined}
                    className={`cm-slash-item ${i === atSel ? "sel" : ""}`}
                    onMouseEnter={() => setAtSel(i)}
                    onClick={() => pickAt(e)}
                  >
                    {e.kind === "file" ? (
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8zM14 2v6h6" /></svg>
                    ) : (
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 109-9 9 9 0 00-6.4 2.7L3 8M3 4v4h4M12 7v5l3.5 2" /></svg>
                    )}
                    <span className="cm-slash-desc">{e.kind === "file" ? e.path : e.title}</span>
                    {e.kind === "session" && <span className="cm-slash-cmd">{t("cmRefSession")}</span>}
                  </button>
                ))}
              </div>
            )}
            <textarea
              ref={inputRef}
              data-composer
              className="cm-input"
              onPaste={(e) => {
                void pastedFile(e)
                  .then((path) => {
                    if (path) void attachCodePath(path);
                  })
                  .catch((err) => setAttachErr(String(err)));
              }}
              placeholder={
                !model
                  ? t("cmPlaceholderNoModel")
                  : !workspace
                    ? t("cmPlaceholderNoWs")
                    : runningHere
                      ? t("cmQueuePlaceholder")
                      : keptPlanning && keptPlanning === msgs[msgs.length - 1]?.id && mode === "plan"
                        ? t("planKeepHint")
                        : sendKey === "modEnter"
                        ? t("cmPlaceholderMod", { mod: MOD })
                        : t("cmPlaceholder")
              }
              value={input}
              disabled={!model || !workspace}
              onChange={(e) => { setInput(e.target.value); setSlashSel(0); setAtHidden(false); }}
              onKeyDown={(e) => {
                // Shift+Tab cycles the permission modes, as in Claude Code.
                if (e.key === "Tab" && e.shiftKey) {
                  e.preventDefault();
                  cycleMode();
                  return;
                }
                if (atMenu.length > 0) {
                  if (e.key === "ArrowDown") { e.preventDefault(); setAtSel((s) => (s + 1) % atMenu.length); return; }
                  if (e.key === "ArrowUp") { e.preventDefault(); setAtSel((s) => (s - 1 + atMenu.length) % atMenu.length); return; }
                  if (e.key === "Enter" || e.key === "Tab") {
                    e.preventDefault();
                    pickAt(atMenu[Math.min(atSel, atMenu.length - 1)]);
                    return;
                  }
                  if (e.key === "Escape") { setAtHidden(true); return; }
                }
                if (slashMenu.length > 0) {
                  if (e.key === "ArrowDown") { e.preventDefault(); setSlashSel((s) => (s + 1) % slashMenu.length); return; }
                  if (e.key === "ArrowUp") { e.preventDefault(); setSlashSel((s) => (s - 1 + slashMenu.length) % slashMenu.length); return; }
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    runSlash(slashMenu[Math.min(slashSel, slashMenu.length - 1)].cmd);
                    return;
                  }
                  if (e.key === "Escape") { setInput(""); return; }
                }
                // ↑ in an empty box brings back the last task you gave (not
                // a "continue"), to change a word and send it again — after
                // stopping a turn that went the wrong way, say.
                if (
                  e.key === "ArrowUp" &&
                  !input &&
                  !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey &&
                  !e.nativeEvent.isComposing
                ) {
                  const last = [...msgs]
                    .reverse()
                    .find((m) => m.role === "user" && !/^(继续|continue)$/i.test(m.text.trim()));
                  if (last) {
                    e.preventDefault();
                    setInput(last.text);
                    const box = e.currentTarget;
                    requestAnimationFrame(() => box.setSelectionRange(box.value.length, box.value.length));
                  }
                  return;
                }
                // Send combo per Settings → General; with ⌘/Ctrl+Enter chosen,
                // plain Enter falls through and inserts a newline.
                const sends =
                  e.key === "Enter" &&
                  !e.nativeEvent.isComposing &&
                  e.keyCode !== 229 &&
                  (sendKey === "modEnter" ? e.metaKey || e.ctrlKey : !e.shiftKey);
                if (sends) {
                  e.preventDefault();
                  if (running) {
                    if (here) void sendWhileRunning();
                    return;
                  }
                  if (held) return;
                  void send();
                }
              }}
              rows={1}
            />
            <div className="cbar">
              <button
                className="cm-attach-btn"
                title={t("cmAttachFile")}
                disabled={!workspace || running}
                onClick={() => void attachCodeFile()}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M21.4 11.05l-8.5 8.5a5 5 0 01-7.07-7.07l8.49-8.49a3 3 0 014.24 4.24l-8.49 8.49a1 1 0 01-1.42-1.42l7.8-7.79" /></svg>
              </button>
              <div className="cm-think-switch" title={t(nativeEffort ? "effortHint" : "cmThinkHint")}>
                {/* A model with its own ladder shows that ladder, whatever its
                    length; `off` is Chaty's, because a ladder has no rung for
                    not thinking at all. */}
                {(nativeEffort ? ["off", ...effortLevels] : THINK_MODES).map((tab) => {
                  const active = thinkTabActive(tab, { nativeEffort, thinkMode: runThink, rung });
                  const fixed = tab === "off" && thinkOnly;
                  return (
                    <button
                      key={tab}
                      className={`cm-think-tab ${active ? "active" : ""} ${fixed ? "fixed" : ""}`}
                      aria-disabled={fixed || undefined}
                      title={fixed ? t("thinkAlways") : undefined}
                      onClick={() => {
                        if (fixed) return;
                        if (tab === "off") {
                          setThinkMode("off");
                          localSave("chaty.code.think", "off");
                          return;
                        }
                        if (!nativeEffort) {
                          setThinkMode(tab as ThinkMode);
                          localSave("chaty.code.think", tab);
                          return;
                        }
                        const mode = intensityOf(effortLevels, tab);
                        setCodeEffort(tab);
                        setThinkMode(mode);
                        localSave("chaty.code.effort", tab);
                        localSave("chaty.code.think", mode);
                      }}
                      disabled={running}
                    >
                      {tab === "off"
                        ? t("cmThinkOff")
                        : nativeEffort
                          ? effortLabel(tab, t)
                          : t(tab === "normal" ? "cmThinkNormal" : "cmThinkDeep")}
                    </button>
                  );
                })}
              </div>
              <PermModePicker mode={mode} onPick={pickMode} />
              <span className="cbar-gap" />
              {ctxUsed > 0 && ctxTotal > 0 && <ContextRing used={ctxUsed} total={ctxTotal} />}
              {runningHere ? (
                <button className="cm-send stop" onClick={stop} title={t("drStop")}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2.5" /></svg>
                </button>
              ) : (
                <button className="cm-send" onClick={() => void send()} disabled={!input.trim() || !model || !workspace || !!held || running || filesRead.length > 0} title={t("sendTitle")}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
                </button>
              )}
            </div>
          </div>
        </div>
        {fresh && (
          <div className="fresh-below">
            {/* A model first; then where to work, then what to ask. */}
            {!model && picks}
            {model && !workspace && (
              <button className="cm-welcome-pick" onClick={() => void pickWorkspace()}>
                <Icon name="folder" size={15} />
                {t("cmOpenFolder")}
              </button>
            )}
            {model && !workspace && recentDirs.length > 0 && (
              <div className="pick-list">
                <div className="pick-head">{t("cmRecentDirs")}</div>
                {recentDirs.map((d) => (
                  <button key={d} className="pick-row" title={d} onClick={() => void openWorkspace(d)}>
                    <Icon name="folder" size={14} />
                    <span className="pick-name">{workspaceName(d)}</span>
                    <span className="pick-side">{dirAbove(d)}</span>
                  </button>
                ))}
              </div>
            )}
            {workspace && model && (
              <div className="suggestions one">
                {(["cmEg1", "cmEg2", "cmEg3"] as const).map((k) => (
                  <button
                    key={k}
                    className="suggestion"
                    onClick={() => {
                      setInput(t(k));
                      inputRef.current?.focus();
                    }}
                  >
                    <span className="suggestion-text">{t(k)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      <Exit>{previewImg && <ImagePreview path={previewImg} among={msgs.flatMap((m) => m.images ?? [])} onPick={setPreviewImg} onClose={() => setPreviewImg(null)} />}</Exit>
      {here && sudoAsk && (() => {
        const deny = () => { sudoAsk.resolve({ ok: false }); setSudoAsk(null); setSudoPw(""); };
        const allow = () => { sudoAsk.resolve({ ok: true, password: sudoPw || undefined }); setSudoAsk(null); setSudoPw(""); };
        return (
          <div className="cm-approve-backdrop">
            <div className="cm-approve cm-approve-danger" onMouseDown={(e) => e.stopPropagation()}>
              <div className="cm-approve-title">{t("cmSudoTitle")}</div>
              <pre className="cm-approve-cmd cm-approve-cmd-danger">{sudoAsk.cmd}</pre>
              <div className="cm-approve-detail">{t("cmSudoHint")}</div>
              <input
                type="password"
                ref={givesBack}
                className="cm-sudo-pw"
                autoFocus
                autoComplete="off"
                placeholder={t("cmSudoPwPlaceholder")}
                value={sudoPw}
                onChange={(e) => setSudoPw(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); allow(); } }}
              />
              <div className="cm-approve-detail cm-sudo-pw-note">{t("cmSudoPwNote")}</div>
              <div className="cm-approve-actions">
                <button className="cm-allow" onClick={deny}>{t("cmDeny")}</button>
                <button className="cm-deny" onClick={allow}>{t("cmSudoAllow")}</button>
              </div>
            </div>
          </div>
        );
      })()}
      {here && dirAsk && (
        <div className="cm-approve-backdrop">
          <div className="cm-approve" onMouseDown={(e) => e.stopPropagation()}>
            <div className="cm-approve-title">{t("cmDirAskTitle")}</div>
            <pre className="cm-approve-cmd">{dirAsk.dir}</pre>
            <div className="cm-approve-detail">{t("cmDirAskHint")}</div>
            <div className="cm-approve-actions">
              <button className="cm-deny" onClick={() => { dirAsk.resolve(false); setDirAsk(null); }}>{t("cmDeny")}</button>
              <button className="cm-allow" onClick={() => { dirAsk.resolve(true); setDirAsk(null); }}>{t("cmDirAllow")}</button>
            </div>
          </div>
        </div>
      )}
      {here && approval && (
        <div className={`cm-approve-backdrop${approval.early ? " early" : ""}`}>
          <div className="cm-approve" onMouseDown={(e) => e.stopPropagation()}>
            <div className="cm-approve-title">
              {approval.call.name === "bash" || approval.call.name === "bash_bg" || approval.call.name === "bg_input"
                ? t("cmApproveBash")
                : t("cmApproveWrite")}
            </div>
            {/* For a command this is the whole command ("$ …"). It used to be
                followed by the command again, which read as an explanation
                that said nothing (issue #18). */}
            <pre className="cm-approve-cmd">{toolSummary(approval.call)}</pre>
            {approval.early && <div className="cm-approve-detail">{t("cmApproveWriting")}</div>}
            {approval.call.name === "web_download" && (
              <div className="cm-approve-detail">{String(approval.call.args.url ?? "")}</div>
            )}
            {!approval.early && (approval.call.name === "edit_file" || approval.call.name === "multi_edit") && (() => {
              const edits = argEdits(approval.call.args);
              // Multi-spot edit → group each change; single edit → one diff.
              const groups =
                edits.length > 0
                  ? edits.map((e) => ({ old: e.old_string, new: e.new_string }))
                  : [{ old: argOld(approval.call.args), new: argNew(approval.call.args) }];
              return (
                <pre className="cm-diff cm-approve-diff">
                  {groups.flatMap((g, ei) => [
                    ...(groups.length > 1
                      ? [
                          <div key={`h${ei}`} className="cm-dl ctx">
                            <span className="cm-dl-mark"> </span>
                            {`— ${t("cmEditN").replace("{n}", String(ei + 1))} —`}
                          </div>,
                        ]
                      : []),
                    ...diffLines(g.old, g.new).rows.map((l, i) => (
                      <div key={`${ei}-${i}`} className={`cm-dl ${l.kind}`}>
                        <span className="cm-dl-mark">{l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}</span>
                        {l.text}
                      </div>
                    )),
                  ])}
                </pre>
              );
            })()}
            {!approval.early && approval.call.name === "write_file" && (
              <pre className="cm-diff cm-approve-diff">
                {argContent(approval.call.args).split("\n").slice(0, 40).map((text, i) => (
                  <div key={i} className="cm-dl add">
                    <span className="cm-dl-mark">+</span>
                    {text}
                  </div>
                ))}
              </pre>
            )}
            <div className="cm-approve-actions">
              <button
                className="cm-allow-session"
                onClick={() => {
                  sessionAllowsRef.current.add(allowKeyFor(approval.call));
                  approval.resolve(true);
                  setApproval(null);
                }}
              >
                {approval.call.name === "bash" || approval.call.name === "bash_bg"
                  ? t("cmAllowAlwaysCmd", { cmd: allowKeyFor(approval.call).slice(4) })
                  : t("cmAllowAlwaysEdits")}
              </button>
              <button className="cm-deny" onClick={() => { approval.resolve(false); setApproval(null); }}>{t("cmDeny")}</button>
              <button className="cm-allow" onClick={() => { approval.resolve(true); setApproval(null); }}>{t("cmAllow")}</button>
            </div>
          </div>
        </div>
      )}

      {here && ask && (
        <div className="cm-approve-backdrop">
          <div className="cm-ask" onMouseDown={(e) => e.stopPropagation()}>
            <div className="cm-ask-label">{t("cmAskUser")}</div>
            <div className="cm-ask-question">{ask.question}</div>
            <div className="cm-ask-options">
              {ask.options.map((opt, i) => (
                <button
                  key={i}
                  className="cm-ask-opt"
                  onClick={() => { ask.resolve(opt); setAsk(null); }}
                >
                  <span className="cm-ask-opt-key">{i + 1}</span>
                  <span className="cm-ask-opt-text">{opt}</span>
                </button>
              ))}
            </div>
            <div className="cm-ask-custom">
              <input
                className="cm-ask-input"
                placeholder={t("cmAskCustom")}
                value={askText}
                onChange={(e) => setAskText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !imeEnter(e) && askText.trim()) { ask.resolve(askText.trim()); setAsk(null); }
                }}
              />
              <button
                className="cm-ask-go"
                disabled={!askText.trim()}
                onClick={() => { ask.resolve(askText.trim()); setAsk(null); }}
              >→</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
