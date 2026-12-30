/** Model downloads, held by the app rather than by the window that started
 *  them. The store and "Set up for me" used to keep a download's progress in
 *  their own state: the store could not be closed while one ran, and one
 *  started from the setup cards never showed in the store. Now either can be
 *  closed — the download goes on in the background, the rest of Chaty in use
 *  — and opening the store again shows every download as it stands, wherever
 *  it was started. */
import { useSyncExternalStore } from "react";
import { etaSeconds, type EtaSample } from "./eta";
import { cancelDownload, discardDownload } from "./ipc";

export type DlState = "running" | "done" | "error" | "cancelled";

export interface DlTask {
  /** One per thing being fetched: the store's repo and quant, a setup card. */
  id: string;
  /** What it is, as the store or the setup card names it. */
  name: string;
  /** Which build of it — a quant, the MLX folder. */
  variant: string;
  /** The repo, for the store to open it on a click. */
  repo: string;
  done: number;
  total: number;
  /** Seconds left, once there is enough to say. */
  eta: number | null;
  state: DlState;
  /** The connection is gone, and is being tried again. */
  waiting?: boolean;
  error?: string;
  /** What a cancel names the file in flight to the backend by. */
  key: string | null;
  /** The model's file or folder, once it is in. */
  path?: string;
  startedAt: number;
  /** Begin it once more: it goes on from what it had. */
  again?: () => void;
  /** The model's folder, the files it has begun, and the parts of a split
   *  model it has brought: what goes when it is stopped, or put away
   *  unfinished. */
  folder?: string;
  files?: string[];
  parts?: string[];
}

let tasks: DlTask[] = [];
const listeners = new Set<() => void>();
const doneListeners = new Set<(t: DlTask) => void>();
const samples = new Map<string, EtaSample[]>();
/** Asked to stop: a download of several files stops between them too. */
const stopping = new Set<string>();

function emit() {
  for (const l of listeners) l();
}

function patch(id: string, p: Partial<DlTask>) {
  tasks = tasks.map((x) => (x.id === id ? { ...x, ...p } : x));
  emit();
}

export function dlGet(id: string): DlTask | undefined {
  return tasks.find((x) => x.id === id);
}

/** Begin one; false when the same thing is already being fetched. */
export function dlBegin(t: Pick<DlTask, "id" | "name" | "variant" | "repo" | "total" | "again" | "folder">): boolean {
  const cur = dlGet(t.id);
  if (cur?.state === "running") return false;
  stopping.delete(t.id);
  samples.set(t.id, []);
  // What the go before this one brought is still this one's.
  const { files, parts } = cur?.state === "error" ? cur : {};
  const task: DlTask = { ...t, files, parts, done: 0, eta: null, state: "running", key: null, startedAt: Date.now() };
  tasks = [task, ...tasks.filter((x) => x.id !== t.id)];
  emit();
  return true;
}

/** The file now in flight, and the key a cancel stops it by, which is its own:
 *  two models can each have an `mmproj-F16.gguf` on the way. */
export function dlFile(id: string, file: string): string {
  const key = `${id}/${file}`;
  patch(id, { key, files: [...new Set([...(dlGet(id)?.files ?? []), file])] });
  return key;
}

export function dlProgress(id: string, done: number, total?: number) {
  const cur = dlGet(id);
  if (!cur || cur.state !== "running") return;
  const tot = total ?? cur.total;
  patch(id, { done, total: tot, waiting: false, eta: etaSeconds(samples.get(id) ?? [], done, tot) });
}

/** The connection broke, and is being tried again. How fast it was before
 *  says nothing of how fast it will be. */
export function dlWaiting(id: string) {
  if (dlGet(id)?.state !== "running") return;
  samples.set(id, []);
  patch(id, { waiting: true, eta: null });
}

/** A part of a split model is in. */
export function dlPart(id: string, file: string) {
  patch(id, { parts: [...(dlGet(id)?.parts ?? []), file] });
}

function discard(t: DlTask) {
  if (t.folder) void discardDownload(t.folder, t.files ?? [], t.parts ?? []).catch(() => {});
}

export function dlDone(id: string, path?: string) {
  const cur = dlGet(id);
  if (!cur) return;
  patch(id, { state: "done", path, done: cur.total || cur.done, eta: null, key: null, waiting: false });
  const done = dlGet(id);
  if (done) for (const l of doneListeners) l(done);
}

export function dlFailed(id: string, message: string) {
  patch(id, { state: "error", error: message, eta: null, key: null, waiting: false });
}

/** Stopped by the user: nothing to show for it, so it goes. */
export function dlCancelled(id: string) {
  const cur = dlGet(id);
  if (cur) discard(cur);
  stopping.delete(id);
  samples.delete(id);
  tasks = tasks.filter((x) => x.id !== id);
  emit();
}

/** Whether a stop was asked for: checked between the files of one download. */
export function dlStopping(id: string): boolean {
  return stopping.has(id);
}

/** Stop one: the file in flight is cancelled (its partial removed), and the
 *  files after it are not started. */
export async function dlCancel(id: string) {
  const cur = dlGet(id);
  if (!cur || cur.state !== "running") return;
  stopping.add(id);
  if (cur.key) await cancelDownload(cur.key).catch(() => {});
}

/** Put away a finished or failed one — with what the failed one had brought. */
export function dlDismiss(id: string) {
  const cur = dlGet(id);
  if (!cur || cur.state === "running") return;
  if (cur.state === "error") discard(cur);
  tasks = tasks.filter((x) => x.id !== id);
  samples.delete(id);
  emit();
}

/** Every download finished, as it finishes. */
export function onDownloadDone(fn: (t: DlTask) => void): () => void {
  doneListeners.add(fn);
  return () => doneListeners.delete(fn);
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useDownloads(): DlTask[] {
  return useSyncExternalStore(subscribe, () => tasks);
}

/** Of the running ones, how far along together (0–1), or null when none run. */
export function dlOverall(list: DlTask[]): number | null {
  const run = list.filter((x) => x.state === "running");
  if (!run.length) return null;
  const total = run.reduce((a, x) => a + x.total, 0);
  const done = run.reduce((a, x) => a + Math.min(x.done, x.total || x.done), 0);
  return total > 0 ? done / total : 0;
}
