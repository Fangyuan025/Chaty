// Where the keyboard goes.
//
// A dialog takes it as it opens and gives it back as it closes: left in the
// message box behind, what was typed over the settings went into it unseen,
// and Enter sent it. And a conversation opened, or the app, is ready to be
// typed in: nothing had the keyboard until the box was clicked.
import { createContext, type RefObject, useContext, useEffect, useLayoutEffect, useRef } from "react";

/** Whether what is drawn here is on its way out (see Exit). */
export const Leaving = createContext(false);

/** Dialogs with the keyboard, now: the last is the one on top. */
const dialogs: HTMLElement[] = [];

/** Whether a dialog has the keyboard. */
export const dialogOpen = (): boolean => dialogs.length > 0;

// Tab goes round in the dialog on top. It went on into the page behind, where
// Enter pressed whatever it had come to.
let tabbed: { at: number; back: boolean } | null = null;
const onTab = (e: KeyboardEvent): void => {
  tabbed = e.key === "Tab" ? { at: performance.now(), back: e.shiftKey } : null;
};
const onLeft = (e: FocusEvent): void => {
  const top = dialogs[dialogs.length - 1];
  if (!top || !tabbed || performance.now() - tabbed.at > 300 || top.contains(e.target as Node | null)) return;
  const stops = [...top.querySelectorAll<HTMLElement>("a[href], button, input, textarea, select, [tabindex]")].filter(
    (el) => el.tabIndex >= 0 && el.offsetParent !== null && !(el as HTMLButtonElement).disabled,
  );
  (stops[tabbed.back ? stops.length - 1 : 0] ?? top).focus();
};
function dialogOpens(el: HTMLElement): void {
  if (!dialogs.length) {
    window.addEventListener("keydown", onTab, true);
    document.addEventListener("focusin", onLeft);
  }
  dialogs.push(el);
}
function dialogCloses(el: HTMLElement): void {
  const i = dialogs.lastIndexOf(el);
  if (i >= 0) dialogs.splice(i, 1);
  if (dialogs.length) return;
  window.removeEventListener("keydown", onTab, true);
  document.removeEventListener("focusin", onLeft);
}

/** The message box of what is on screen: the chat's, Code's or a studio's. */
export function composer(): HTMLTextAreaElement | null {
  return [...document.querySelectorAll<HTMLTextAreaElement>("textarea[data-composer]")].find((el) => el.offsetParent !== null && !el.disabled && !el.closest("[inert]")) ?? null;
}

/** The keyboard to the message box, unless a field or a dialog has it. */
export function toComposer(): void {
  if (dialogs.length) return;
  const at = document.activeElement as HTMLElement | null;
  // One gone from the screen with the mode it was in has it only by name.
  if (at?.offsetParent && !at.closest("[inert]") && at.matches("input, textarea, select, iframe, [contenteditable]")) return;
  composer()?.focus({ preventScroll: true });
}

/** For a field that comes and goes in the page — a name being changed, a
 *  message being edited: as `ref`, the keyboard goes to the message box when
 *  the field goes with it. It went nowhere. */
export function givesBack(el: HTMLElement | null): void | (() => void) {
  if (!el) return;
  return () => {
    if (document.activeElement !== el) return;
    // Once it is out of the page.
    queueMicrotask(() => {
      if (!document.activeElement || document.activeElement === document.body) toComposer();
    });
  };
}

/** The same for a name being changed, all of it selected: typing replaces it. */
export function namesOver(el: HTMLInputElement | null): void | (() => void) {
  el?.select();
  return givesBack(el);
}

/** A button beside the message box — thinking, the tools, the effort — leaves
 *  the keyboard in it: in the Mac's web view a click on one took it away, and
 *  what was typed next went nowhere. For `mousedown`, before the default. */
export function keepComposer(e: MouseEvent): void {
  const box = document.activeElement;
  const at = e.target as Element | null;
  if (!box?.matches("[data-composer]") || !at?.closest?.("button")) return;
  if (box.closest(".composer, .code-composer")?.contains(at)) e.preventDefault();
}

/** The keyboard to `ref`'s dialog while it is `open`, unless a field in it
 *  took it already, and then back to what had it: the message box, where
 *  that was nothing (a button clicked has none in the Mac's web view). The
 *  element needs `tabIndex={-1}`. */
export function useDialogFocus(ref: RefObject<HTMLElement | null>, open = true): void {
  const here = open && !useContext(Leaving);
  const held = useRef<{ before: Element | null; el: HTMLElement } | null>(null);
  // Before its own field takes the keyboard, as it is put in the page.
  const before = useRef<Element | null>(null);
  if (here && !held.current) before.current = document.activeElement;
  const giveBack = () => {
    const was = held.current;
    if (!was) return;
    held.current = null;
    dialogCloses(was.el);
    const at = document.activeElement;
    if (at && at !== document.body && !ref.current?.contains(at)) return;
    const back = was.before as HTMLElement | null;
    const give = () => {
      // Gone from the screen with the page it was on, it cannot have it.
      if (back && back !== document.body && back.getClientRects().length) back.focus({ preventScroll: true });
      else if (!dialogs.length) composer()?.focus({ preventScroll: true });
    };
    give();
    // Closed by a press beside it, the press itself then takes the keyboard to
    // where it landed, which is nowhere.
    setTimeout(() => {
      if (!dialogs.length && (!document.activeElement || document.activeElement === document.body)) give();
    });
  };
  useLayoutEffect(() => {
    if (!here) {
      giveBack();
      return;
    }
    const el = ref.current;
    if (!el || held.current) return;
    held.current = { before: before.current, el };
    dialogOpens(el);
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
  });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => giveBack, []);
}

/** What Esc closes, the last one first. */
const escs: { close: () => void }[] = [];
const onEsc = (e: KeyboardEvent): void => {
  if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  escs[escs.length - 1]?.close();
};

/** Whether something on screen is closed by Esc, before it stops a reply. */
export const escTaken = (): boolean => escs.length > 0;

/** Esc closes this while it is `open`, and only this: a window, a menu or a
 *  panel over the page. Half of them had an Esc each and half had none, and
 *  one over another closed with it. */
export function useEsc(close: () => void, open = true): void {
  const latest = useRef(close);
  latest.current = close;
  const here = open && !useContext(Leaving);
  useEffect(() => {
    if (!here) return;
    const me = { close: () => latest.current() };
    if (!escs.length) window.addEventListener("keydown", onEsc);
    escs.push(me);
    return () => {
      escs.splice(escs.indexOf(me), 1);
      if (!escs.length) window.removeEventListener("keydown", onEsc);
    };
  }, [here]);
}

/** How long a question is on screen, and the keys at rest, before a key
 *  answers it. */
const SETTLE_MS = 600;

/** When the last key was typed, and the one before it. */
let typed = -Infinity;
let typedBefore = -Infinity;

/** For the window's `keydown`, before anything else has it. */
export function noteTyping(e: KeyboardEvent): void {
  if (e.metaKey || e.ctrlKey || (e.key.length !== 1 && e.key !== "Enter" && e.key !== "Backspace" && e.keyCode !== 229)) return;
  typedBefore = typed;
  typed = e.timeStamp;
}

/** Whether a key answers a question on screen since `since`, or is the end of
 *  what was being typed as it came up: an Enter that sent a message, or put
 *  in the word an input method had, also allowed the command that had just
 *  been asked about. `before` is when the last key before it was typed. */
export function answers(e: Pick<KeyboardEvent, "repeat" | "isComposing" | "keyCode" | "timeStamp">, since: number, before = typedBefore): boolean {
  if (e.repeat || e.isComposing || e.keyCode === 229) return false;
  return e.timeStamp - since > SETTLE_MS && e.timeStamp - before > SETTLE_MS;
}
