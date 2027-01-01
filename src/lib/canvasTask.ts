// A page's versions in the canvas and the change that is being made to it:
// what the talk beside the page is drawn from.
import type { Lang, PageAsk, Talk } from "./canvasEdit";
import { changeCounts } from "./diff";

export interface CanvasVersion {
  html: string;
  /** A short name for it, for what has room for no more. */
  note: string;
  /** How it came to be. Not there on versions from before this was kept. */
  kind?: "first" | "edit" | "fix" | "hand";
  /** What was asked for, in the user's words; for a fix, the errors. */
  ask?: string;
  /** What was said of the plan before it was agreed to. */
  said?: string[];
  /** What the elements picked for it are called. */
  picked?: string[];
  /** The plan that was agreed to. */
  plan?: string;
  /** The version it was made from; the one before it where nothing is said. */
  from?: number;
  /** Places the model meant to change and that were not found. */
  missed?: number;
}

/** An element picked on the page: what it is called, and its source. */
export interface Picked {
  name: string;
  html: string;
}

export interface CanvasTask {
  kind: "edit" | "fix";
  /** The version it is about. */
  from: number;
  ask: string;
  picked: Picked[];
  /** The plan, and what was said about it since. */
  talk: Talk[];
  /** `ready`: the plan waits for a yes. */
  stage: "planning" | "ready" | "writing" | "failed";
  /** The plan as it is being written. */
  draft: string;
  /** Another go at what was not found; a script looked over. */
  step?: "again" | "check";
  /** Where it failed, and what is to be said of it. */
  failed?: { at: "plan" | "write"; why: string };
  /** The page as it looks, and what it prints: looked at once. */
  look?: { images?: string[]; log?: string };
}

export const baseOf = (versions: CanvasVersion[], i: number): number => {
  const from = versions[i]?.from;
  return from !== undefined && from >= 0 && from < i ? from : i - 1;
};

/** What was asked of a page up to one of its versions, the latest last: the
 *  model is told, so that it does not take back what was wanted before. */
export function asksUpTo(versions: CanvasVersion[], i: number, most = 6): string[] {
  const out: string[] = [];
  for (let at = i; at > 0 && out.length < most; at = baseOf(versions, at)) {
    const v = versions[at];
    if (v.ask && v.kind === "edit") out.unshift([v.ask, ...(v.said ?? [])].join(" / ").replace(/\s+/g, " ").slice(0, 300));
  }
  return out;
}

const counted = new WeakMap<CanvasVersion, { of: string; n: { added: number; removed: number } }>();
/** Lines a version changed in the one it was made from. */
export function countsOf(versions: CanvasVersion[], i: number): { added: number; removed: number } | null {
  const v = versions[i];
  const was = versions[baseOf(versions, i)];
  if (!v || !was || i === 0) return null;
  const kept = counted.get(v);
  if (kept && kept.of === was.html) return kept.n;
  const n = changeCounts(was.html, v.html);
  counted.set(v, { of: was.html, n });
  return n;
}

/** The language the model is spoken to in: the user's own, for what it says
 *  back is for them. */
export function spokenIn(text: string, ui: Lang): Lang {
  if (/[\u3040-\u30ff\uac00-\ud7af]/.test(text)) return "en";
  if (/[\u3400-\u9fff]/.test(text)) return "zh";
  // A word, and not a size, a colour or the name of a tag.
  return /(?<![\w#.-])[a-zà-ÿ]{3,}(?![\w-])/i.test(text) ? "en" : ui;
}

export function pageAsk(task: CanvasTask, versions: CanvasVersion[], ui: Lang, suffix?: string): PageAsk {
  return {
    lang: task.kind === "fix" ? ui : spokenIn(task.ask, ui),
    page: versions[task.from]?.html ?? "",
    kind: task.kind,
    ask: task.ask,
    picked: task.picked.map((p) => p.html),
    before: asksUpTo(versions, task.from),
    log: task.look?.log,
    images: task.look?.images,
    talk: task.talk,
    suffix,
  };
}
