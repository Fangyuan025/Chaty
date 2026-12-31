// A thread that is written into while it is read: its end stays in view until
// the reader goes up, and again once they are back at it. For the pages with
// a thread of their own beside the chat's and Code's, which have more to
// follow (see followEnd).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { watchScrollInput } from "./followEnd";

/** Near enough to the end to be at it, and far enough from it to say so. */
const AT_END = 4;
const JUMP_FROM = 320;

export interface ThreadFollow {
  scrollRef: RefObject<HTMLElement | null>;
  innerRef: RefObject<HTMLDivElement | null>;
  /** The end is out of sight: offer the way back to it. */
  showJump: boolean;
  toEnd: () => void;
  /** The view is moved to somewhere in it: what comes is not followed. */
  letGo: () => void;
}

/** `round`: what the newest round is; another one takes the view to it — to
 *  the thread's end, or to where `place` says it is to be read from. */
export function useThreadFollow(round: unknown, place?: (el: HTMLElement) => number | null): ThreadFollow {
  const scrollRef = useRef<HTMLElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const placeRef = useRef(place);
  placeRef.current = place;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const at = placeRef.current?.(el) ?? null;
    follow.current = at === null;
    el.scrollTop = at ?? el.scrollHeight;
  }, [round]);

  useEffect(() => {
    const el = scrollRef.current;
    const inner = innerRef.current;
    if (!el || !inner) return;
    const left = () => el.scrollHeight - el.scrollTop - el.clientHeight;
    const input = watchScrollInput(el);
    let last = el.scrollTop;
    const jump = () => setShowJump(left() > JUMP_FROM);
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) follow.current = false;
    };
    const onScroll = () => {
      const up = el.scrollTop < last - 2;
      last = el.scrollTop;
      if (left() <= AT_END) follow.current = true;
      else if (up && input.recent()) follow.current = false;
      jump();
    };
    const grown = new ResizeObserver(() => {
      if (follow.current) el.scrollTop = el.scrollHeight;
      last = el.scrollTop;
      jump();
    });
    grown.observe(inner);
    // The box growing by a line takes it from the thread.
    grown.observe(el);
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      grown.disconnect();
      input.dispose();
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("scroll", onScroll);
    };
  }, []);

  const toEnd = useCallback(() => {
    follow.current = true;
    const el = scrollRef.current;
    el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, []);
  const letGo = useCallback(() => {
    follow.current = false;
  }, []);
  return { scrollRef, innerRef, showJump, toEnd, letGo };
}
