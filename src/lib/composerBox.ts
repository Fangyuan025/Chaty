// The box a message is written in — one shape in chat, Code and the studios:
// the text, and a bar under it with what goes with it. In a conversation with
// nothing in it yet the box stands in the middle of the page, under the
// greeting; the first message sends it to the foot of the window, where it
// stays while there is something above it.
import { useCallback, useLayoutEffect, useRef, type MouseEvent, type RefObject } from "react";
import { prefersStill } from "./smoothHeight";

/** What in the box takes a press for itself. */
const OWN_PRESS = "button, a, input, textarea, select, label, [role='menu'], [role='listbox'], .tools-menu, .cm-slash, .is-pop, .csel-menu";

/** A press on the box's own ground — beside the text, between the buttons —
 *  is a press on the text: the caret goes there, and one already there is
 *  not taken away. */
export function focusBoxText(e: MouseEvent<HTMLElement>): void {
  if (e.button !== 0) return;
  const at = e.target as HTMLElement;
  if (at.closest(OWN_PRESS)) return;
  const text = e.currentTarget.querySelector<HTMLTextAreaElement | HTMLInputElement>("textarea[data-composer], input[data-boxtext]");
  if (!text || text.disabled) return;
  e.preventDefault();
  text.focus();
}

/** How long the box takes from the middle of the page to its foot, and back. */
const GLIDE_MS = 340;

/** The box goes from where it was to where it is, when `fresh` changes: from
 *  the middle of the page to its foot as the first message is sent. Call the
 *  returned function before the page changes (BeforeCommit): it is what knows
 *  where the box was. */
export function useGlide(box: RefObject<HTMLElement | null>, fresh: boolean): () => void {
  const top = useRef<number | null>(null);
  const was = useRef(fresh);
  const note = useCallback(() => {
    // Away (the other mode's page is up) it has no place to go from.
    top.current = box.current?.offsetParent ? box.current.getBoundingClientRect().top : null;
  }, [box]);
  useLayoutEffect(() => {
    if (was.current === fresh) return;
    was.current = fresh;
    const el = box.current;
    const from = top.current;
    // Nothing moves in a window that is covered or hidden: it would be found
    // standing where it set out from.
    if (!el || from === null || !el.offsetParent || document.hidden || prefersStill()) return;
    const by = from - el.getBoundingClientRect().top;
    if (Math.abs(by) < 8) return;
    el.animate([{ transform: `translateY(${by}px)` }, { transform: "none" }], {
      duration: GLIDE_MS,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    });
  }, [box, fresh]);
  return note;
}
