// The live view of a change being written in the canvas: what has come of the
// model's blocks (or of a whole page), as a diff against the page it changes.
// Changes that are in show as added and removed lines, the place being
// written carries the scan head, and in a page written whole the part of the
// old one that is not reached yet is drawn dim instead of as removed.
//
// It reads and places the blocks with the same code that makes the change
// (canvasEdit): what is seen going in is what goes in.
import { applyOne, readEdits, type Edit } from "./canvasEdit";
import { diffLines, type DiffRow } from "./diff";

export type ScanRowKind = "ctx" | "add" | "del" | "pending";
export interface ScanRow {
  kind: ScanRowKind;
  text: string;
  /** Its line in the old page and in the new one, from 0. */
  a?: number;
  b?: number;
}
export interface ScanView {
  rows: ScanRow[];
  /** Row index the scan head sits on (animated), or null while waiting. */
  scanIndex: number | null;
  mode: "patch" | "full" | "waiting";
  /** The page as far as it has come: what the rows' `b` counts in. */
  text: string;
}

/** Partial full-document extraction: the content of an (unclosed) ```html
 *  fence, from its doctype/html start. */
function partialFullHtml(text: string): string | null {
  const fence = /```(?:html|htm)?\s*\n/i.exec(text);
  if (!fence || fence.index === undefined) return null;
  let body = text.slice(fence.index + fence[0].length);
  const closing = body.indexOf("```");
  if (closing >= 0) body = body.slice(0, closing);
  const start = body.search(/<!doctype html|<html/i);
  if (start < 0) return null;
  return body.slice(start);
}

/** Rows with the line each stands on in either page. */
export function numbered(rows: Pick<DiffRow, "kind" | "text">[], a = 0, b = 0): ScanRow[] {
  return rows.map((r) => {
    if (r.kind === "add") return { kind: r.kind, text: r.text, b: b++ };
    if (r.kind === "del") return { kind: r.kind, text: r.text, a: a++ };
    return { kind: r.kind, text: r.text, a: a++, b: b++ };
  });
}

/** Full-document diff rows: the whole file as ctx with the changed hunk
 *  inline (diffLines itself trims to hunk±3 — a scan wants the full scroll). */
export function fullDiffRows(base: string, next: string): ScanRow[] {
  const a = base.length ? base.split("\n") : [];
  const b = next.length ? next.split("\n") : [];
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length;
  let eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) {
    ea--;
    eb--;
  }
  const rows: Pick<DiffRow, "kind" | "text">[] = a.slice(0, s).map((text) => ({ kind: "ctx" as const, text }));
  if (ea > s || eb > s) {
    rows.push(...diffLines(a.slice(s, ea).join("\n"), b.slice(s, eb).join("\n"), Number.MAX_SAFE_INTEGER).rows);
  }
  rows.push(...a.slice(ea).map((text) => ({ kind: "ctx" as const, text })));
  return numbered(rows);
}

// Applying the done patches re-walks the whole document on every stream tick,
// but the done set only grows when a block completes — cache the applied
// result and re-derive only the active block per tick.
//
// Keyed by WHAT the patches are, not how many: a retry on the same document
// arrives with a different patch of its own, and a key of base+count showed
// the previous attempt's changes for the new one's.
let applyCache: { base: string; key: string; virtual: string } | null = null;

/** Cheap identity for a set of completed patches. */
const patchKey = (done: Edit[]): string =>
  done
    .map((e) => `${e.search.length}:${e.replace.length}:${e.search.slice(0, 24)}→${e.replace.slice(0, 24)}`)
    .join("|");

export function buildScanView(base: string, acc: string): ScanView {
  // Full-document mode wins when a fenced document has started streaming.
  const full = partialFullHtml(acc);
  if (full !== null) {
    const raw = fullDiffRows(base, full);
    // Old lines past the last line the stream has matched are simply not
    // reached yet: every del AFTER the final ctx row is pending, not removed.
    // They render below the streamed content, dimmed — the shrinking tail.
    let lastCtx = -1;
    raw.forEach((r, k) => {
      if (r.kind === "ctx") lastCtx = k;
    });
    const resolved: ScanRow[] = [];
    const pending: ScanRow[] = [];
    raw.forEach((r, k) => {
      if (r.kind === "del" && k > lastCtx) pending.push({ ...r, kind: "pending" });
      else resolved.push(r);
    });
    const rows = [...resolved, ...pending];
    let scan = -1;
    for (let k = 0; k < resolved.length; k++) if (rows[k].kind !== "ctx") scan = k;
    if (scan < 0 && resolved.length) scan = resolved.length - 1;
    return { rows, scanIndex: scan >= 0 ? scan : null, mode: "full", text: full };
  }

  const { done, active } = readEdits(acc);
  if (!done.length && !active) {
    // Nothing parseable yet (reasoning/prose still streaming) — show the
    // current code untouched, scan head parked at the top.
    return { rows: numbered(base.split("\n").map((text) => ({ kind: "ctx", text }))), scanIndex: null, mode: "waiting", text: base };
  }

  let virtual: string;
  const key = patchKey(done);
  if (applyCache && applyCache.base === base && applyCache.key === key) {
    virtual = applyCache.virtual;
  } else {
    virtual = base;
    for (const e of done) virtual = applyOne(virtual, e) ?? virtual;
    applyCache = { base, key, virtual };
  }
  let working = virtual;
  let searchAnchor: string | null = null;
  if (active) {
    if (active.replace !== null) {
      const next = applyOne(working, { search: active.search, replace: active.replace }, true);
      if (next !== null) working = next;
      else searchAnchor = active.search.split("\n")[0] || null;
    } else {
      // Still copying the SEARCH block: highlight where it points so far.
      searchAnchor = active.search.split("\n")[0] || null;
    }
  }

  const rows = fullDiffRows(base, working);
  let lastChanged = -1;
  for (let k = 0; k < rows.length; k++) {
    if (rows[k].kind === "add" || rows[k].kind === "del") lastChanged = k;
  }
  // While the model is COPYING a SEARCH block it is "reading" that source
  // region — the scan head belongs there, ahead of already-resolved patches.
  let anchorIdx = -1;
  if (searchAnchor) {
    // The SEARCH text streams in character by character — match by prefix.
    const target = searchAnchor.trim();
    if (target.length >= 3) {
      anchorIdx = rows.findIndex((r) => r.kind === "ctx" && r.text.trim().startsWith(target));
    }
  }
  const scan = anchorIdx >= 0 ? anchorIdx : lastChanged;
  return { rows, scanIndex: scan >= 0 ? scan : null, mode: "patch", text: working };
}
