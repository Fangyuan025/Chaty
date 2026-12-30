/** The models loaded last, newest first, for the empty page to offer (see
 *  ModelPicks). By path: which of them are still there, and what they are, is
 *  the models list's to say. */

import { localSave } from "./localSave";

const KEY = "chaty.recentModels";
/** More than are shown: some will be gone, or draw pictures. */
const KEEP = 20;

export function recentModels(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(kept) ? kept.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}

const distinct = (paths: string[]) => [...new Set(paths)].slice(0, KEEP);

/** `path` was loaded: it goes first. */
export function noteModelUsed(path: string): string[] {
  const next = distinct([path, ...recentModels()]);
  localSave(KEY, JSON.stringify(next));
  return next;
}

/** With nothing noted yet — the first start of a version that notes it — what
 *  there is to go by: the model loaded last, and those the conversations were
 *  held with. */
export function firstRecentModels(last: string | null, conversations: { modelPath?: string | null; updatedAt: number }[]): string[] {
  const held = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt).map((c) => c.modelPath);
  const next = distinct([last, ...held].filter((p): p is string => !!p));
  if (next.length) localSave(KEY, JSON.stringify(next));
  return next;
}

const fileOf = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop();

/** The few models to begin from: those used last, newest first, and others up
 *  to `room` in all. A model whose folder was moved is known by its name. */
export function modelsToBeginWith<M extends { path: string }>(models: M[], recent: string[], room = 5): { recent: M[]; others: M[] } {
  const used: M[] = [];
  for (const path of recent) {
    const m = models.find((x) => x.path === path) ?? models.find((x) => fileOf(x.path) === fileOf(path));
    if (m && !used.includes(m)) used.push(m);
    if (used.length === room) break;
  }
  return { recent: used, others: models.filter((m) => !used.includes(m)).slice(0, room - used.length) };
}
