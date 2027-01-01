// The canvas's work, apart from how it is drawn: the versions of the page that
// is open, kept for when it is opened again, and the change being made to it —
// said as a plan first, agreed to or talked over, and then written.
import { useCallback, useEffect, useRef, useState } from "react";
import { changePage, extractHtml, pageTokens, planIn, planMessages, WRITE_ROOM, type GenOut, type Lang } from "../lib/canvasEdit";
import { pageAsk, type CanvasTask, type CanvasVersion, type Picked } from "../lib/canvasTask";
import type { TKey } from "../lib/i18n";
import {
  browserRenderHtml,
  cancelGeneration,
  canvasSessionLoad,
  canvasSessionSave,
  generate,
  type ChatMessage,
  type GenParams,
  type ModelInfo,
} from "../lib/ipc";
import { answerOnly } from "../lib/voiceText";
import { useLive } from "./SideRow";

export interface CanvasDeps {
  model: ModelInfo | null;
  /** What the model is told is in one of these. */
  lang: Lang;
  t: (key: TKey, vars?: Record<string, string | number>) => string;
  mode: "patch" | "rewrite";
  /** A change is said before it is made. */
  planFirst: boolean;
  /** Thinking turned off for this model, where it can be. */
  think: false | undefined;
  /** The engine is at work for somebody: nothing is asked of it. */
  busy: boolean;
  hold: (on: boolean) => void;
  /** Why nothing can be asked now, where that is to be said. */
  held: () => string | null;
  say: (kind: "warn" | "error", text: string) => void;
  /** An engine's error, in words for the user. */
  wrong: (e: unknown) => string;
}

interface Kept {
  versions: CanvasVersion[];
  index: number;
  /** A plan that waits for an answer. Not for after a restart. */
  task?: CanvasTask | null;
}

/** Stable disk key for a canvas session: SHA-256 of the html it was opened
 *  with. */
async function keyHash(html: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(html));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A plan longer than this is no plan any more. */
const PLAN_CHARS = 1200;

export function useCanvas(deps: CanvasDeps) {
  const d = useLive(deps);
  const [key, setKey] = useState("");
  /** Counts the pages opened: what is typed and chosen belongs to one. */
  const [session, setSession] = useState(0);
  const [versions, setVersions] = useState<CanvasVersion[]>([]);
  const [index, setIndex] = useState(0);
  const [task, setTask] = useState<CanvasTask | null>(null);
  /** What the model has written of the change so far; null when it is not at it. */
  const [stream, setStream] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const live = useLive({ key, versions, index, task, busy });
  // Sessions by the page they were opened with: opening the same reply again
  // takes up where it was left, another starts afresh.
  const sessions = useRef(new Map<string, Kept>());
  /** The run that may still change anything here. */
  const run = useRef(0);

  useEffect(() => {
    if (key && versions.length) sessions.current.set(key, { versions, index, task });
  }, [key, versions, index, task]);
  // And on disk, for after a restart.
  useEffect(() => {
    if (!key || !versions.length) return;
    void keyHash(key)
      .then((h) => canvasSessionSave(h, JSON.stringify({ versions, index })))
      .catch(() => {});
  }, [key, versions, index]);

  /** Open a page from a reply. False where another is being changed. */
  const open = useCallback(
    (raw: string): boolean => {
      const html = extractHtml(raw) || raw.trim();
      if (!html) return false;
      const now = live.current;
      // What is being written goes to the canvas it was asked for in.
      if (now.busy && html !== now.key) {
        d.current.say("warn", d.current.t("canvasBusyOther"));
        return false;
      }
      if (html === now.key) return true;
      const prior = sessions.current.get(html);
      setVersions(prior?.versions ?? [{ html, note: d.current.t("canvasInitial"), kind: "first" }]);
      setIndex(prior?.index ?? 0);
      setTask(prior?.task ?? null);
      setKey(html);
      setSession((n) => n + 1);
      if (!prior) {
        // Kept from before a restart, maybe — unless there is something newer
        // here by the time it is read.
        void keyHash(html)
          .then((h) => canvasSessionLoad(h))
          .then((s) => {
            if (!s) return;
            const saved = JSON.parse(s) as Kept;
            if (!saved.versions?.length || saved.versions.length < 2) return;
            const at = Math.min(Math.max(saved.index, 0), saved.versions.length - 1);
            if (live.current.key !== html) {
              if ((sessions.current.get(html)?.versions.length ?? 1) < 2) sessions.current.set(html, { versions: saved.versions, index: at });
            } else if (live.current.versions.length < 2 && !live.current.task) {
              setVersions(saved.versions);
              setIndex(at);
            }
          })
          .catch(() => {});
      }
      return true;
    },
    [d, live],
  );

  /** Ask the model, with what it writes as it comes. `enough` ends it early. */
  async function gen(
    id: number,
    messages: ChatMessage[],
    params: Partial<GenParams>,
    onText: (acc: string) => void,
    enough?: (acc: string) => boolean,
  ): Promise<GenOut> {
    let acc = "";
    let stop = "";
    let ended = false;
    await generate({ messages, params: { topP: 0.9, maxTokens: 0, think: d.current.think, ...params } }, (ev) => {
      if (ev.type === "token") {
        acc += ev.text;
        if (run.current === id) onText(acc);
        if (!ended && enough?.(acc)) {
          ended = true;
          void cancelGeneration().catch(console.error);
        }
      } else if (ev.type === "done") stop = ev.stats?.stopReason ?? "";
    });
    return { text: acc, stop: ended ? "stop" : stop };
  }

  /** At most so often: each update reads all of it again. */
  function paced(id: number, show: (s: string) => void, ms: number) {
    let last = "";
    let timer: number | null = null;
    return {
      on: (s: string) => {
        last = s;
        timer ??= window.setTimeout(() => {
          timer = null;
          if (run.current === id) show(last);
        }, ms);
      },
      end: () => {
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
      },
    };
  }

  function begin(): number {
    setBusy(true);
    d.current.hold(true);
    return ++run.current;
  }
  function end() {
    setStream(null);
    setBusy(false);
    d.current.hold(false);
  }

  /** What the page looks like and prints, for a model that can see: judged by
   *  that and not by its source alone. Looked at once for a change. */
  async function looked(t: CanvasTask): Promise<CanvasTask> {
    const html = live.current.versions[t.from]?.html ?? "";
    if (t.look || !d.current.model?.visionReady || !html.trim()) return t;
    try {
      const cap = await browserRenderHtml(html);
      const log = cap.console && !/console is empty|控制台无输出/.test(cap.console) ? cap.console.slice(0, 1500) : undefined;
      return { ...t, look: { images: [cap.image], log } };
    } catch (e) {
      console.error("canvas: the page could not be looked at", e);
      return { ...t, look: {} };
    }
  }

  /** Whether the model can be asked now; where not, why is said. */
  function free(): boolean {
    const now = d.current;
    if (live.current.busy || now.busy) return false;
    const why = now.held();
    if (why) now.say("warn", why);
    else if (!now.model) now.say("error", now.t("canvasNeedsModel"));
    return !why && !!now.model;
  }
  const suffix = () => (d.current.model?.thinkSwitch ? "\n/no_think" : undefined);
  /** No room in the window for the page and a change to it. */
  function tight(t: CanvasTask): string | null {
    const ctx = d.current.model?.nCtx ?? 0;
    const need = pageTokens(live.current.versions[t.from]?.html ?? "") + WRITE_ROOM;
    return ctx && need > ctx ? d.current.t("canvasNoRoom", { n: need, ctx }) : null;
  }

  async function plan(t0: CanvasTask) {
    const full = tight(t0);
    if (full) return setTask({ ...t0, stage: "failed", failed: { at: "plan", why: full } });
    const id = begin();
    setTask({ ...t0, stage: "planning", draft: "", failed: undefined });
    const pace = paced(id, (s) => setTask((cur) => (cur ? { ...cur, draft: planIn(s).text } : cur)), 60);
    try {
      const t = await looked(t0);
      if (run.current !== id) return;
      const ask = pageAsk(t, live.current.versions, d.current.lang, suffix());
      const out = await gen(id, planMessages(ask), { temperature: 0.5 }, pace.on, (acc) => {
        const p = planIn(acc);
        return p.code || p.text.length > PLAN_CHARS;
      });
      if (run.current !== id) return;
      const said = planIn(out.text);
      if (!said.text) return setTask({ ...t, stage: "failed", failed: { at: "plan", why: d.current.t("canvasNoPlan") } });
      // Given back as it was written, so that what was read stays read.
      const raw = said.code ? undefined : answerOnly(out.text);
      setTask({ ...t, stage: "ready", draft: "", talk: [...t.talk, { role: "assistant", text: said.text, raw }] });
    } catch (e) {
      console.error(e);
      if (run.current === id) setTask({ ...t0, stage: "failed", failed: { at: "plan", why: d.current.wrong(e) } });
    } finally {
      pace.end();
      end();
    }
  }

  async function write(t0: CanvasTask) {
    const full = tight(t0);
    if (full) return setTask({ ...t0, stage: "failed", failed: { at: "write", why: full } });
    const id = begin();
    setTask({ ...t0, stage: "writing", draft: "", step: undefined, failed: undefined });
    setStream("");
    const pace = paced(id, setStream, 150);
    try {
      const t = await looked(t0);
      if (run.current !== id) return;
      const ask = pageAsk(t, live.current.versions, d.current.lang, suffix());
      // What it copies must be copied to the letter: no penalty for saying
      // again what the page says.
      const params = { temperature: 0.2, repeatPenalty: 1 };
      const got = await changePage(ask, d.current.mode, d.current.model?.nCtx ?? 8192, {
        gen: (m, on, enough) => gen(id, m, params, on, enough),
        onText: pace.on,
        onStep: (step) => run.current === id && setTask((cur) => (cur ? { ...cur, step } : cur)),
        stopped: () => run.current !== id,
      });
      if (run.current !== id) return;
      if (!got.ok) {
        const why = d.current.t(got.why === "cut" ? "canvasCut" : got.why === "same" ? "canvasSame" : "canvasNothing");
        return setTask({ ...t, stage: "failed", step: undefined, failed: { at: "write", why } });
      }
      const plan = [...t.talk].reverse().find((m) => m.role === "assistant")?.text;
      const said = t.talk.filter((m) => m.role === "user").map((m) => m.text);
      const label = d.current.t(t.kind === "edit" ? "canvasEdit" : "canvasFix");
      add({
        html: got.html,
        note: `${label}${d.current.lang === "zh" ? "：" : ": "}${t.ask}`.slice(0, 48),
        kind: t.kind,
        ask: t.ask,
        ...(t.picked.length ? { picked: t.picked.map((p) => p.name) } : {}),
        ...(said.length ? { said } : {}),
        ...(plan ? { plan } : {}),
        from: t.from,
        ...(got.missed ? { missed: got.missed } : {}),
      });
      setTask(null);
    } catch (e) {
      console.error(e);
      if (run.current === id) setTask({ ...t0, stage: "failed", failed: { at: "write", why: d.current.wrong(e) } });
    } finally {
      pace.end();
      end();
    }
  }

  function add(v: CanvasVersion) {
    const at = live.current.versions.length;
    setVersions((vs) => [...vs, v]);
    setIndex(at);
  }

  return {
    key,
    session,
    versions,
    index,
    task,
    stream,
    busy,
    open,
    select: setIndex,

    /** What is in the box goes: a change asked for, a word about the plan, or
     *  — nothing typed — a yes to it. False where it cannot go now. */
    send(text: string, picked: Picked[]): boolean {
      if (!free()) return false;
      const cur = live.current.task;
      if (cur?.stage === "ready") {
        if (!text) void write(cur);
        else {
          const raw = picked.length
            ? `${text}\n\n\`\`\`html\n${picked.map((p) => p.html).join("\n\n")}\n\`\`\``
            : undefined;
          void plan({ ...cur, talk: [...cur.talk, { role: "user", text, raw }] });
        }
        return true;
      }
      if (!text) return false;
      const next: CanvasTask = { kind: "edit", from: live.current.index, ask: text, picked, talk: [], stage: "planning", draft: "" };
      void (d.current.planFirst ? plan(next) : write(next));
      return true;
    },

    /** Yes to the plan. */
    go() {
      const cur = live.current.task;
      if (cur?.stage === "ready" && free()) void write(cur);
    },

    /** Not after all. */
    drop() {
      if (!live.current.busy) setTask(null);
    },

    retry() {
      const cur = live.current.task;
      if (cur?.stage === "failed" && free()) void (cur.failed?.at === "plan" ? plan(cur) : write(cur));
    },

    fix(errors: string) {
      if (!free()) return;
      void write({ kind: "fix", from: live.current.index, ask: errors, picked: [], talk: [], stage: "writing", draft: "" });
    },

    /** Stop. What was asked comes back to be put in the box again, where
     *  nothing of it is left standing. */
    stop(): { text: string; picked: Picked[] } | null {
      const cur = live.current.task;
      run.current++;
      void cancelGeneration().catch(console.error);
      if (!cur) return null;
      if (cur.stage === "writing" && cur.talk.length) {
        setTask({ ...cur, stage: "ready", step: undefined });
        return null;
      }
      if (cur.stage === "planning" && cur.talk.length > 1) {
        // A word about the plan: the plan as it was stands again.
        setTask({ ...cur, stage: "ready", draft: "", talk: cur.talk.slice(0, -1) });
        return { text: cur.talk[cur.talk.length - 1].text, picked: [] };
      }
      setTask(null);
      return cur.kind === "edit" ? { text: cur.ask, picked: cur.picked } : null;
    },

    hand(html: string) {
      add({ html, note: d.current.t("canvasManualNote"), kind: "hand", from: live.current.index });
    },

    reset() {
      setVersions((vs) => vs.slice(0, 1));
      setIndex(0);
      setTask(null);
    },
  };
}
export type Canvas = ReturnType<typeof useCanvas>;
