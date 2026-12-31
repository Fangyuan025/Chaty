// Find in a thread: the matches are marked through the CSS highlight API, which
// changes nothing of the page's markup. The chat's own find, and its search
// from the sidebar, are in App; a report's is `useFindIn`.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

type Highlights = Map<string, unknown>;
const MOST = 1000;

/** The page's highlights, and the way to make one; null where the web view
 *  has none. */
export function highlights(): { reg: Highlights; of: (...r: Range[]) => unknown } | null {
  const reg = (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights;
  const Ctor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  return reg && Ctor ? { reg, of: (...r) => new Ctor(...r) } : null;
}

/** Every place `q` (in small letters) is said in a thread's messages. */
export function matchesIn(el: HTMLElement, q: string): Range[] {
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(".msg") && !n.parentElement.closest("button") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  });
  for (let n = walker.nextNode(); n && ranges.length < MOST; n = walker.nextNode()) {
    const text = (n.textContent ?? "").toLowerCase();
    for (let i = text.indexOf(q); i >= 0 && ranges.length < MOST; i = text.indexOf(q, i + q.length)) {
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + q.length);
      ranges.push(r);
    }
  }
  return ranges;
}

/** Bring a match into view, and out from under the find bar: down past it,
 *  with room made above the first message, which has nothing over it to
 *  scroll to. `moving` is told before the view is moved. */
export function showMatch(el: HTMLElement, r: Range, moving: () => void): void {
  const box = el.getBoundingClientRect();
  const at = r.getBoundingClientRect();
  if (at.top < box.top + 60 || at.bottom > box.bottom - 120) {
    moving();
    el.scrollTo({ top: el.scrollTop + at.top - box.top - el.clientHeight / 3, behavior: "instant" });
  }
  const bar = el.parentElement?.querySelector(".find-bar")?.getBoundingClientRect();
  const now = r.getBoundingClientRect();
  if (!bar || now.right < bar.left - 8 || now.top > bar.bottom + 8 || now.bottom < bar.top) return;
  moving();
  const down = Math.ceil(bar.bottom + 14 - now.top);
  const room = down - el.scrollTop;
  if (room > 0) el.style.paddingTop = `${parseFloat(getComputedStyle(el).paddingTop) + room}px`;
  el.scrollTo({ top: Math.max(0, el.scrollTop - down), behavior: "instant" });
}

/** That room goes with the bar, and what is on screen stays where it is. */
export function giveRoomBack(el: HTMLElement): void {
  if (!el.style.paddingTop) return;
  const had = parseFloat(el.style.paddingTop);
  const at = el.scrollTop;
  el.style.paddingTop = "";
  el.scrollTop = Math.max(0, at - (had - parseFloat(getComputedStyle(el).paddingTop)));
}

export interface FindIn {
  open: boolean;
  /** Bumped by ⌘F with the bar already open: it takes the focus again. */
  key: number;
  q: string;
  at: number;
  n: number;
  counted: boolean;
  show: () => void;
  close: () => void;
  ask: (q: string) => void;
  step: (dir: 1 | -1) => void;
}

/** Find in the thread `ref` scrolls. `on`: it is on the screen; `what`: what
 *  it holds, looked through again when it changes. */
export function useFindIn(ref: RefObject<HTMLElement | null>, on: boolean, what: unknown, moving: () => void): FindIn {
  const [s, setS] = useState({ open: false, key: 0, q: "", at: -1, n: 0, of: "" });
  const ranges = useRef<Range[]>([]);
  const moved = useRef(moving);
  moved.current = moving;
  const open = s.open && on;

  useEffect(() => {
    const el = ref.current;
    const css = highlights();
    if (!open || !el || !css) return;
    const q = s.q.trim().toLowerCase();
    if (!q) {
      css.reg.delete("chaty-find");
      ranges.current = [];
      setS((f) => (f.n || f.of ? { ...f, at: -1, n: 0, of: "" } : f));
      return;
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const all = matchesIn(el, q);
        // Only what can be seen counts.
        const seen = all.filter((r) => r.getClientRects().length > 0);
        ranges.current = seen;
        css.reg.set("chaty-find", css.of(...all));
        setS((f) => (f.n === seen.length && f.at < seen.length && f.of === s.q ? f : { ...f, of: s.q, n: seen.length, at: seen.length ? Math.max(0, Math.min(f.at, seen.length - 1)) : -1 }));
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [ref, open, s.q, what]);

  useEffect(() => {
    const el = ref.current;
    const css = highlights();
    if (!open || !el || !css) return;
    const r = ranges.current[s.at];
    if (!r) {
      css.reg.delete("chaty-find-now");
      return;
    }
    css.reg.set("chaty-find-now", css.of(r));
    showMatch(el, r, () => moved.current());
  }, [ref, open, s.at, s.n, s.of]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    return () => {
      const css = highlights();
      css?.reg.delete("chaty-find");
      css?.reg.delete("chaty-find-now");
      ranges.current = [];
      giveRoomBack(el);
    };
  }, [ref, open]);

  return {
    open,
    key: s.key,
    q: s.q,
    at: s.at,
    n: s.n,
    counted: s.of !== "",
    show: useCallback(() => setS((f) => ({ ...f, open: true, key: f.key + 1 })), []),
    close: useCallback(() => setS((f) => ({ open: false, key: f.key, q: "", at: -1, n: 0, of: "" })), []),
    ask: useCallback((q: string) => setS((f) => ({ ...f, q, at: 0 })), []),
    step: useCallback((dir: 1 | -1) => setS((f) => (f.n ? { ...f, at: (f.at + dir + f.n) % f.n } : f)), []),
  };
}
