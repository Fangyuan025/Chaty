/** What the knowledge base is busy with, held by the app and not by its panel:
 *  documents being taken in, and the download of the model that reads them.
 *  Both went on when the panel was closed, and opening it again showed neither:
 *  an "Add" that set about the same folder a second time beside the first, and
 *  no word of the files that could not be read. */
import { useSyncExternalStore } from "react";
import { startJob } from "./busy";
import { DOWNLOAD_CANCELLED, ragAddDocument, ragDownloadModel, ragStopIndexing } from "./ipc";
import { etaSeconds, type EtaSample } from "./eta";

export interface KbTaking {
  /** The file in hand, which one it is, and of how many. */
  name: string;
  at: number;
  of: number;
  /** Of all of them, 0–100. */
  pct: number;
  /** The model that looks at its pictures is answering somebody. */
  waiting: boolean;
  /** The chat model is looking at pictures in this lot, or is about to go on
   *  with them: it stays loaded until no file with any is left. Switched or
   *  ejected meanwhile, a scan that was half read was lost. */
  looking: boolean;
  stopping: boolean;
}
export interface KbTook {
  added: number;
  /** In a folder taken in before, and the same since. */
  same: number;
  left: { name: string; why: string }[];
  /** Some of it came from a folder: what it brought is worth a line. */
  folder: boolean;
}
export interface KbState {
  taking: KbTaking | null;
  took: KbTook | null;
  model: { pct: number; eta: number | null; waiting: boolean } | null;
  modelError: string;
  /** Goes up as documents come in, for the list to be read again. */
  changed: number;
}

let state: KbState = { taking: null, took: null, model: null, modelError: "", changed: 0 };
const watchers = new Set<() => void>();
function set(next: Partial<KbState>) {
  state = { ...state, ...next };
  for (const w of watchers) w();
}
const subscribe = (w: () => void) => {
  watchers.add(w);
  return () => void watchers.delete(w);
};
export const kbState = () => state;
export function useKbState(): KbState {
  return useSyncExternalStore(subscribe, kbState);
}

/** Files that can have pictures in them, or are one. */
const PICTURED = /\.(?:pdf|docx|xlsx|pptx|png|jpe?g|webp|bmp|gif)$/i;
const base = (path: string) => path.split(/[/\\]/).pop() || path;
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Job = { path: string; root?: string; captionImages: boolean };
let queue: Job[] = [];
let stop = false;

/** Take files in, one after the other. More of them join the ones under way.
 *  `root`: the folder they came with, whose layout their names keep. */
export async function kbTakeIn(paths: string[], captionImages: boolean, root?: string): Promise<void> {
  if (!paths.length) return;
  const jobs = paths.map((path) => ({ path, root, captionImages }));
  if (state.taking) {
    queue.push(...jobs);
    if (root && state.took) set({ took: { ...state.took, folder: true } });
    return;
  }
  queue = jobs;
  stop = false;
  set({ took: { added: 0, same: 0, left: [], folder: !!root } });
  let shown = Date.now();
  // Long enough, a folder of them, to be left alone with: how far it is on the
  // Dock icon, and the machine kept from sleeping over it.
  const work = startJob();
  let looked = false;
  for (let i = 0; i < queue.length && !stop; i++) {
    const job = queue[i];
    const name = base(job.path);
    const at = (frac: number, phase = "") => {
      const all = (i + frac) / queue.length;
      work.update(all);
      if (phase === "wait" || phase === "vision") looked = true;
      // Kept between two files of a folder, where it would come and go.
      const looking = looked && queue.slice(i).some((j) => PICTURED.test(j.path));
      set({ taking: { name, at: i + 1, of: queue.length, pct: Math.floor(all * 100), waiting: phase === "wait", looking, stopping: stop } });
    };
    at(0);
    const took = () => state.took!;
    try {
      const fresh = await ragAddDocument(job.path, (p) => at(Math.min(Math.max(p.frac, 0), 1), p.phase), job.root, job.captionImages);
      set({ took: fresh ? { ...took(), added: took().added + 1 } : { ...took(), same: took().same + 1 } });
      // A folder of small files goes by many to the second.
      if (fresh && Date.now() - shown > 1000) {
        shown = Date.now();
        set({ changed: state.changed + 1 });
      }
    } catch (e) {
      if (!stop) set({ took: { ...took(), left: [...took().left, { name, why: said(e) }] } });
    }
  }
  queue = [];
  work.end(!stop);
  set({ taking: null, changed: state.changed + 1 });
}

/** Stop: what is in stays, the file in hand is dropped, the rest is left. */
export function kbStop() {
  if (!state.taking) return;
  stop = true;
  set({ taking: { ...state.taking, stopping: true } });
  void ragStopIndexing().catch(() => {});
}

/** What came of the last lot has been read. */
export function kbSeen() {
  if (!state.taking && (state.took || state.modelError)) set({ took: null, modelError: "" });
}

/** Fetch the model that reads documents. */
export async function kbFetchModel(): Promise<void> {
  if (state.model) return;
  set({ model: { pct: 0, eta: null, waiting: false }, modelError: "" });
  let samples: EtaSample[] = [];
  let wrong = "";
  try {
    await ragDownloadModel((p) => {
      if (p.type === "progress" && p.total > 0) {
        set({ model: { pct: Math.round((p.downloaded / p.total) * 100), eta: etaSeconds(samples, p.downloaded, p.total), waiting: false } });
      } else if (p.type === "waiting") {
        samples = [];
        set({ model: { pct: state.model?.pct ?? 0, eta: null, waiting: true } });
      } else if (p.type === "error") wrong = p.message;
    });
  } catch (e) {
    wrong = said(e);
  }
  set({ model: null, modelError: wrong === DOWNLOAD_CANCELLED ? "" : wrong, changed: state.changed + 1 });
}
