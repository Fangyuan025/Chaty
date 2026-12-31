// Deep Research's sessions, held by the app and not by its page: a report
// takes minutes, and is written on while its reader is in a conversation, in
// Code, or at another report. What is on screen is read from here, slice by
// slice, so that a report coming in draws its own page and nothing else.

import { useRef, useSyncExternalStore } from "react";
import { startJob } from "./busy";
import {
  answer,
  knowledgeReport,
  research,
  Run,
  Study,
  type Cited,
  type Depth,
  type Kept,
  type Outcome,
  type Stage,
  type Trace,
  type Watch,
} from "./deepResearch";
import {
  researchHistoryClear,
  researchMaterial,
  researchRoundDelete,
  researchRoundSave,
  researchSessionDelete,
  researchSessionDraft,
  researchSessionGet,
  researchSessionList,
  researchSessionRename,
  researchSessionSave,
  researchSessionSetPinned,
  type ModelInfo,
  type ResearchSession,
} from "./ipc";
import { localSave } from "./localSave";
import { headingOf } from "./researchText";

export interface Round {
  id: string;
  sessionId: string;
  createdAt: number;
  /** A report on a topic, a question asked of one, or the knowledge base's. */
  kind: "report" | "ask" | "kb";
  topic: string;
  depth: Depth;
  state: "running" | "done" | "stopped" | "failed";
  /** What it is at, while it runs. */
  stage: Stage | null;
  trace: Trace;
  report: string;
  sources: Cited[];
  /** Pages read. */
  read: number;
  /** It ended for want of room. */
  cut: boolean;
  /** Nothing was found; or what went wrong. */
  nothing: boolean;
  error: string;
  /** There is something kept to write from. */
  kept: boolean;
  ms: number;
  /** The model that wrote it. */
  by: string;
}

/** The one being written now, wherever the reader is. */
export interface Live {
  sessionId: string;
  roundId: string;
  title: string;
  stage: Stage;
  /** Enough was read to write from. */
  ready: boolean;
}

export interface ResearchState {
  sessions: ResearchSession[];
  sessionId: string | null;
  /** Of the open session; with none, of the one a new round begins. */
  kind: "web" | "kb";
  /** The open session's. */
  rounds: Round[];
  /** What its box holds. */
  words: string;
  live: Live | null;
  /** Finished while it was not looked at. */
  news: string[];
  /** The open session is being read from the disk. */
  opening: boolean;
  /** The knowledge base's report is asked for and not begun, the model being
   *  at work or not there yet: the documents it is to be on. */
  due: string | null;
  /** How much of what it writes from the model has read, before it writes. */
  reading: number | null;
}

const NO_TRACE: Trace = { questions: [], steps: [] };
let state: ResearchState = {
  sessions: [],
  sessionId: null,
  kind: "web",
  rounds: [],
  words: "",
  live: null,
  news: [],
  opening: false,
  due: null,
  reading: null,
};
const watchers = new Set<() => void>();
function set(next: Partial<ResearchState>) {
  state = { ...state, ...next };
  for (const w of watchers) w();
}
const subscribe = (w: () => void) => {
  watchers.add(w);
  return () => void watchers.delete(w);
};
export const researchState = () => state;

/** A part of it: what changed elsewhere draws nothing. */
export function useResearch<T>(pick: (s: ResearchState) => T): T {
  const by = useRef(pick);
  by.current = pick;
  return useSyncExternalStore(subscribe, () => by.current(state));
}

/** What the app is told, and asked. */
interface Host {
  /** A round ended while it was not on screen, or the window not in front. */
  done: (sessionId: string, title: string, round: Round) => void;
  /** This session is what is on the screen. */
  watching: (sessionId: string) => boolean;
  failed: (what: string, e: unknown) => void;
}
let host: Host = { done: () => {}, watching: () => true, failed: () => {} };
export function setResearchHost(h: Host): void {
  host = h;
}

const uid = () => Math.random().toString(36).slice(2, 12) + Date.now().toString(36).slice(-4);
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

let run: Run | null = null;
/** Rounds of the session that is being written into, when another is open. */
let liveRounds: Round[] | null = null;

// ------------------------------------------------------------ on the disk

function rowOf(r: Round) {
  const { id, sessionId, createdAt, topic, report, stage: _s, ...data } = r;
  return { id, sessionId, createdAt, topic, report, data: JSON.stringify(data) };
}

function roundOf(row: { id: string; sessionId: string; topic: string; report: string; data: string; createdAt: number }): Round {
  let data: Partial<Round> = {};
  try {
    data = JSON.parse(row.data) as Partial<Round>;
  } catch {
    /* what was written is still there */
  }
  return {
    kind: "report",
    depth: "standard",
    trace: NO_TRACE,
    sources: [],
    read: 0,
    cut: false,
    nothing: false,
    error: "",
    kept: false,
    ms: 0,
    by: "",
    ...data,
    // The app was closed over it.
    state: !data.state || data.state === "running" ? "stopped" : data.state,
    stage: null,
    id: row.id,
    sessionId: row.sessionId,
    topic: row.topic,
    report: row.report,
    createdAt: row.createdAt,
  };
}

function save(r: Round, kept?: Kept) {
  researchRoundSave(rowOf(r), kept ? JSON.stringify(kept) : undefined).catch((e) => host.failed("research_round_save", e));
}

async function keptOf(sessionId: string): Promise<{ id: string; kept: Kept }[]> {
  const out: { id: string; kept: Kept }[] = [];
  for (const m of await researchMaterial(sessionId)) {
    try {
      const kept = JSON.parse(m.material) as Kept;
      if (kept && !Array.isArray(kept)) out.push({ id: m.id, kept });
    } catch {
      /* that round has nothing to go on from */
    }
  }
  return out;
}

// --------------------------------------------------------------- sessions

export async function refreshResearch(): Promise<void> {
  set({ sessions: await researchSessionList() });
}

/** What was typed and not sent, by session; "" is a new one's. */
const typed = new Map<string, string>();
let typing: { id: string; timer: ReturnType<typeof setTimeout> } | null = null;
function keepWords() {
  if (!typing) return;
  clearTimeout(typing.timer);
  const { id } = typing;
  typing = null;
  void researchSessionDraft(id, typed.get(id) ?? "").catch(() => {});
}
/** Typed into the box: kept with its session, over a restart too. */
export function setResearchWords(words: string): void {
  if (words === state.words) return;
  const id = state.sessionId ?? "";
  typed.set(id, words);
  set({ words });
  if (typing && typing.id !== id) keepWords();
  if (typing) clearTimeout(typing.timer);
  typing = id ? { id, timer: setTimeout(keepWords, 500) } : null;
}

let openSeq = 0;
/** Another session (or, with none, a new one). What is being written goes on. */
export async function openResearch(id: string | null, kind: "web" | "kb" = "web"): Promise<void> {
  if (id) set({ news: state.news.filter((n) => n !== id) });
  if (id && id === state.sessionId) return;
  const seq = ++openSeq;
  keepWords();
  if (state.live && state.sessionId === state.live.sessionId && id !== state.sessionId) liveRounds = state.rounds;
  if (!id) {
    set({ sessionId: null, kind, rounds: [], words: kind === "web" ? (typed.get("") ?? "") : "", opening: false, due: null });
    return;
  }
  const known = state.sessions.find((s) => s.id === id);
  const at = { sessionId: id, kind: known?.kind ?? kind, words: typed.get(id) ?? "", due: null };
  if (liveRounds && state.live?.sessionId === id) {
    set({ ...at, rounds: liveRounds, opening: false });
    liveRounds = null;
    return;
  }
  set({ ...at, rounds: [], opening: true });
  const data = await researchSessionGet(id).catch((e) => {
    host.failed("research_session_get", e);
    return null;
  });
  // Another was opened while this one was being read.
  if (seq !== openSeq) return;
  if (!data) {
    set({ sessionId: null, kind: "web", rounds: [], words: typed.get("") ?? "", opening: false });
    void refreshResearch().catch(() => {});
    return;
  }
  if (!typed.has(id)) typed.set(id, data.draft);
  set({ kind: data.session.kind, rounds: data.rounds.map(roundOf), words: typed.get(id) ?? "", opening: false });
}

const KB_LAST = "chaty.kbReport";
/** A report on the knowledge base: the one there is of the same documents,
 *  or a new one, begun by the page as soon as the model is free. */
export async function askKnowledge(docs: string): Promise<void> {
  let last: { docs?: string; id?: string } = {};
  try {
    last = JSON.parse(localStorage.getItem(KB_LAST) ?? "{}") ?? {};
  } catch {
    /* none */
  }
  if (last.id && last.docs === docs) {
    if (!state.sessions.length) await refreshResearch().catch(() => {});
    if (state.sessions.some((s) => s.id === last.id)) return openResearch(last.id);
  }
  await openResearch(null, "kb");
  set({ due: docs });
}

export async function renameResearch(id: string, title: string): Promise<void> {
  await researchSessionRename(id, title);
  set({
    sessions: state.sessions.map((s) => (s.id === id ? { ...s, title } : s)),
    live: state.live?.sessionId === id ? { ...state.live, title } : state.live,
  });
}

export async function pinResearch(s: ResearchSession): Promise<void> {
  await researchSessionSetPinned(s.id, !s.pinned);
  await refreshResearch();
}

export async function deleteResearch(id: string): Promise<void> {
  // The one being written goes with it.
  if (state.live?.sessionId === id) stopResearch();
  await researchSessionDelete(id);
  if (typing?.id === id) {
    clearTimeout(typing.timer);
    typing = null;
  }
  typed.delete(id);
  set({
    sessions: state.sessions.filter((s) => s.id !== id),
    news: state.news.filter((n) => n !== id),
    ...(state.sessionId === id ? { sessionId: null, kind: "web", rounds: [], words: typed.get("") ?? "", opening: false } : {}),
  });
}

/** All of them, from Settings. */
export async function clearResearch(): Promise<void> {
  stopResearch();
  await researchHistoryClear();
  if (typing) clearTimeout(typing.timer);
  typing = null;
  typed.clear();
  set({ sessions: [], sessionId: null, kind: "web", rounds: [], words: "", news: [], opening: false });
}

// ------------------------------------------------------------------- runs

/** Change a round wherever it is: on screen, or written on behind another. */
function put(id: string, change: (r: Round) => Partial<Round>): Round | null {
  let now: Round | null = null;
  const apply = (all: Round[]) =>
    all.map((r) => {
      if (r.id !== id) return r;
      now = { ...r, ...change(r) };
      return now;
    });
  if (state.rounds.some((r) => r.id === id)) set({ rounds: apply(state.rounds) });
  else if (liveRounds) liveRounds = apply(liveRounds);
  return now;
}

/** Stop it; what is written of it so far stays. */
export function stopResearch(): void {
  run?.stop();
}
/** Look no further: write from what there is. */
export function writeResearchNow(): void {
  run?.hurry();
}

export type Asked =
  | { kind: "report"; topic: string; depth: Depth; /** Write what `from` found, looking for nothing. */ from?: Round }
  | { kind: "ask"; topic: string }
  | { kind: "kb"; topic: ""; zh: boolean };

/** Begin, in the open session or a new one. False: the model is taken. */
export async function startResearch(asked: Asked, model: ModelInfo, titleOf: string): Promise<boolean> {
  if (run) return false;
  const mine = new Run();
  run = mine;
  // Minutes of work: the machine stays awake over it.
  const job = startJob({ show: false });
  const began = Date.now();
  let sessionId = state.sessionId;
  const round: Round = {
    id: uid(),
    sessionId: "",
    createdAt: began,
    kind: asked.kind,
    topic: asked.topic,
    depth: asked.kind === "report" ? asked.depth : "standard",
    state: "running",
    stage: asked.kind === "kb" ? "read" : asked.kind === "report" && asked.from ? "write" : "plan",
    trace: asked.kind === "report" && asked.from ? asked.from.trace : NO_TRACE,
    report: "",
    sources: [],
    read: asked.kind === "report" && asked.from ? asked.from.read : 0,
    cut: false,
    nothing: false,
    error: "",
    kept: !!(asked.kind === "report" && asked.from),
    ms: 0,
    by: model.name.replace(/\.gguf$/i, ""),
  };
  const again = asked.kind === "report" ? asked.from : undefined;
  let title = titleOf;
  let named = "";
  if (!sessionId) {
    sessionId = uid();
    named = title;
    if (asked.kind === "kb" && state.due !== null) localSave(KB_LAST, JSON.stringify({ docs: state.due, id: sessionId }));
    set({ sessionId, kind: asked.kind === "kb" ? "kb" : "web", rounds: [], opening: false, due: null });
  } else title = state.sessions.find((s) => s.id === sessionId)?.title || titleOf;
  const { kind } = state;
  round.sessionId = sessionId;
  // One that came to nothing gives its place to the same asked again; one
  // written after all from what it had found goes on where it stood.
  const replaced = again
    ? [again]
    : state.rounds.filter((r) => !r.report && r.state !== "running" && r.topic === asked.topic && r.kind === asked.kind);
  if (again) {
    round.id = again.id;
    round.createdAt = again.createdAt;
  }
  set({
    rounds: again ? state.rounds.map((r) => (r.id === again.id ? round : r)) : [...state.rounds.filter((r) => !replaced.includes(r)), round],
    live: { sessionId, roundId: round.id, title, stage: round.stage!, ready: false },
    reading: null,
  });

  let outcome: Outcome;
  let kept: Kept | undefined;
  /** It has ended: a page still loading then has nothing more to say. */
  let over = false;
  try {
    // One after the other: a round belongs to a session that is there.
    await researchSessionSave(sessionId, title, asked.kind === "kb" ? "kb" : "web");
    await researchRoundSave(rowOf(round));
    if (!again) for (const r of replaced) await researchRoundDelete(r.id).catch(() => {});
    void refreshResearch().catch(() => {});

    const before = await keptOf(sessionId);
    const own = again ? before.find((k) => k.id === again.id)?.kept : undefined;
    const study = Study.from(before.map((k) => k.kept));
    const kb = kind === "kb";

    const live = (change: Partial<Live>) => {
      if (state.live?.roundId === round.id) set({ live: { ...state.live, ...change } });
    };
    const watch: Watch = {
      onStage: (stage) => {
        if (over) return;
        live({ stage });
        put(round.id, () => ({ stage }));
      },
      onReading: (part) => {
        if (part < 1 || state.reading !== null) set({ reading: part });
      },
      onTrace: (trace) => {
        if (over) return;
        const read = trace.steps.reduce((n, s) => n + s.looks.reduce((m, l) => m + l.sites.length, 0), 0);
        put(round.id, () => ({ trace, read }));
        if (read >= 3 && !state.live?.ready && asked.kind === "report") live({ ready: true });
      },
      onText: (report, sources) => {
        if (state.reading !== null && report) set({ reading: null });
        if (!mine.stopped) put(round.id, () => ({ report, sources }));
      },
      onKept: (k) => {
        kept = k;
        const now = put(round.id, () => ({ kept: k.read.length > 0 || !!k.said }));
        if (now) save(now, k);
      },
    };
    outcome =
      asked.kind === "report"
        ? await research({ topic: asked.topic, depth: asked.depth, model, study, run: mine, ...(own ? { asFound: { asks: own.asks, trace: again!.trace } } : {}) }, watch)
        : asked.kind === "ask"
          ? await answer({ question: asked.topic, model, study, run: mine, kb }, watch)
          : await knowledgeReport({ zh: asked.zh, model, study, run: mine }, watch);
  } catch (e) {
    outcome = { state: mine.stopped ? "stopped" : "failed", text: "", sources: [], cut: false, error: said(e) };
  }

  over = true;
  const ended = put(round.id, (r) => ({
    state: outcome.state,
    stage: null,
    // Stopped, it keeps what was on the page; done, it is what came of it.
    report: outcome.text || r.report,
    sources: outcome.text ? outcome.sources : r.sources,
    cut: outcome.cut,
    nothing: !!outcome.nothing,
    error: outcome.error ?? "",
    ms: (again?.ms ?? 0) + Date.now() - began,
    // A search still under way when it ended is not under way any more, and
    // one that was still to come was never made.
    trace: {
      ...r.trace,
      steps: r.trace.steps
        .map((s) => ({ ...s, looks: s.looks.filter((l) => l.state !== "wait").map((l) => (l.state === "done" ? l : { ...l, state: "done" as const })) }))
        .filter((s) => s.looks.length),
    },
  }));
  if (ended) save(ended, kept);
  // A long question is a poor name: the report has given itself one.
  if (ended?.state === "done" && named && asked.kind !== "ask") {
    const own = headingOf(ended.report);
    const still = state.sessions.find((s) => s.id === sessionId)?.title === named;
    if (own && still && (asked.kind === "kb" || [...named].length > 28)) await renameResearch(sessionId, [...own].slice(0, 60).join("")).catch(() => {});
  }
  const name = state.sessions.find((s) => s.id === sessionId)?.title ?? title;
  const seen = state.sessionId === sessionId && host.watching(sessionId);
  liveRounds = null;
  run = null;
  job.end();
  set({
    live: null,
    reading: null,
    news: seen || outcome.state === "stopped" ? state.news : [...state.news.filter((n) => n !== sessionId), sessionId],
  });
  void refreshResearch().catch(() => {});
  if (ended && outcome.state !== "stopped") host.done(sessionId, name, ended);
  return true;
}
