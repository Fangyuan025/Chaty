/**
 * The versions of a conversation's turns.
 *
 * A regenerate or an edit used to throw away the turn it replaced: what the
 * model said before, and everything said after it, was gone. Now the turn it
 * replaces is set aside, and the conversation can be turned back to it.
 *
 * A version is a *tail*: everything after one message (its parent), the
 * message before the regenerated reply or the edited question — or the start
 * of the conversation, keyed "". The tail on screen is the live one; the
 * copy kept for it here is brought up to date whenever it is set aside, so it
 * may be behind while it is the one shown. Versions further down a tail are
 * keyed by ids inside it, and come back with it. Every version gets fresh ids
 * for what it adds, so no two tails share a parent.
 */

export interface TailMsg {
  id: string;
  role: string;
  content: string;
  images?: string[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sources?: any[];
  model?: string;
  /** What the model was given for a user turn, kept with it. */
  modelContent?: string;
}

export interface Branch {
  tails: TailMsg[][];
  active: number;
}

export type Branches = Record<string, Branch>;

/** The most versions one turn keeps; the oldest one not shown goes first. */
export const MAX_VERSIONS = 24;

/** Whose tail starts at `i`: the message before it, or "" at the start. */
export function branchKey(msgs: readonly { id: string }[], i: number): string {
  return i > 0 ? (msgs[i - 1]?.id ?? "") : "";
}

/** "2 of 3" for the message at `i`, when its turn has more than one. */
export function versionAt(
  branches: Branches,
  msgs: readonly { id: string }[],
  i: number,
): { at: number; n: number } | null {
  const b = branches[branchKey(msgs, i)];
  if (!b || b.tails.length < 2) return null;
  return { at: b.active, n: b.tails.length };
}

const said = (tail: readonly TailMsg[]) => tail.some((m) => m.content.trim() || (m.images?.length ?? 0) > 0);

/**
 * Set the turn at `i` aside before a new version of it is made: the tail as it
 * stands is kept, and the new one — written next — becomes the active slot.
 * A turn that said nothing (a reply stopped before its first word) is not
 * kept as a version.
 */
export function setAside(branches: Branches, msgs: readonly TailMsg[], i: number): Branches {
  const key = branchKey(msgs, i);
  const now = msgs.slice(i);
  const was = branches[key];
  let tails = was ? [...was.tails] : [];
  if (was) {
    if (said(now)) tails[was.active] = now;
    else tails.splice(was.active, 1);
  } else if (said(now)) {
    tails = [now];
  }
  tails.push([]);
  while (tails.length > MAX_VERSIONS) tails.shift();
  return { ...branches, [key]: { tails, active: tails.length - 1 } };
}

/**
 * Turn the conversation to version `k` of the turn at `i`. The version on
 * screen is kept as it stands — or dropped, if it said nothing — and the
 * messages before `i` stay as they are.
 */
export function switchVersion<M extends TailMsg>(
  branches: Branches,
  msgs: readonly M[],
  i: number,
  k: number,
): { branches: Branches; msgs: M[] } | null {
  const key = branchKey(msgs, i);
  const b = branches[key];
  if (!b || k === b.active || k < 0 || k >= b.tails.length) return null;
  const now = msgs.slice(i);
  const tails = [...b.tails];
  const target = tails[k];
  let active = k;
  if (said(now)) tails[b.active] = now;
  else {
    tails.splice(b.active, 1);
    if (b.active < k) active--;
  }
  const next = { ...branches, [key]: { tails, active } };
  if (tails.length < 2) delete next[key];
  return { branches: next, msgs: [...msgs.slice(0, i), ...(target as M[])] };
}

function strip(m: TailMsg): TailMsg {
  const { id, role, content, images, sources, model, modelContent } = m;
  const out: TailMsg = { id, role, content };
  if (images?.length) out.images = images;
  if (sources?.length) out.sources = sources;
  if (model) out.model = model;
  if (modelContent) out.modelContent = modelContent;
  return out;
}

/** As kept on disk: without what lives in memory only. */
export function serializeBranches(b: Branches): string {
  if (!Object.keys(b).length) return "";
  const out: Branches = {};
  for (const [k, br] of Object.entries(b)) out[k] = { tails: br.tails.map((t) => t.map(strip)), active: br.active };
  return JSON.stringify(out);
}

/** As kept on disk; anything unreadable reads as none. */
export function parseBranches(s: string): Branches {
  if (!s) return {};
  try {
    const v = JSON.parse(s) as unknown;
    if (!v || typeof v !== "object") return {};
    const out: Branches = {};
    for (const [k, b] of Object.entries(v as Record<string, unknown>)) {
      const br = b as Partial<Branch>;
      if (!Array.isArray(br?.tails) || typeof br.active !== "number") continue;
      if (br.active < 0 || br.active >= br.tails.length) continue;
      out[k] = { tails: br.tails as TailMsg[][], active: br.active };
    }
    return out;
  } catch {
    return {};
  }
}
