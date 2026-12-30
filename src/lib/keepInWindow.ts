// A menu that opens from the box stands where its button is, and the button
// may be anywhere: in the middle of an empty page or at its foot, in a window
// as small as 720 × 480. What would reach past the window's edge is moved in,
// or made to scroll within what room there is.

const EDGE = 8;
/** The window's top row. */
const TOP = 44;

/** As a menu's `ref`: placed once, as it opens. `list` — it may grow while
 *  open (the / and @ menus filter as you type), so its height is capped even
 *  when it fits now. */
function place(el: HTMLElement | null, list: boolean) {
  const from = el?.offsetParent;
  if (!el || !from) return;
  // By where it is laid out, not by its own rectangle: it comes in scaled.
  const box = from.getBoundingClientRect();
  const left = box.left + el.offsetLeft;
  let top = box.top + el.offsetTop;
  const past = left + el.offsetWidth - (window.innerWidth - EDGE);
  if (past > 0) el.style.marginLeft = `${-Math.max(0, Math.min(past, left - EDGE))}px`;
  let down = top + el.offsetHeight / 2 > box.top + box.height / 2;
  const gap = Math.max(0, down ? top - box.bottom : box.top - (top + el.offsetHeight));
  const under = window.innerHeight - EDGE - gap - box.bottom;
  const over = box.top - gap - TOP;
  // On the side it opens to, unless it does not fit there and the other has
  // more room.
  if (el.offsetHeight > (down ? under : over) && (down ? over > under : under > over)) {
    down = !down;
    el.style.top = down ? `calc(100% + ${gap}px)` : "auto";
    el.style.bottom = down ? "auto" : `calc(100% + ${gap}px)`;
    top = box.top + el.offsetTop;
  }
  const room = Math.floor(down ? under : over);
  const subs = el.querySelectorAll<HTMLElement>(".tool-submenu");
  if (subs.length > 0) {
    // One whose rows open menus of their own cannot scroll (it would cut
    // them off): it is moved, over its button if it must be.
    const out = el.offsetHeight - room;
    if (out > 0) {
      el.style[down ? "marginTop" : "marginBottom"] = `${-out}px`;
      top = box.top + el.offsetTop;
    }
  } else if (list || el.offsetHeight > room) {
    el.style.maxHeight = `${Math.max(120, room)}px`;
    el.style.overflowY = "auto";
  }
  // What opens beside one of its rows starts higher where it would run past
  // the foot of the window. Not laid out until hovered: shown to be measured.
  for (const sub of subs) {
    sub.style.visibility = "hidden";
    sub.style.display = "block";
    const low = top + (sub.parentElement?.offsetTop ?? 0) + sub.offsetTop + sub.offsetHeight - (window.innerHeight - EDGE);
    if (low > 0) sub.style.top = `${sub.offsetTop - low}px`;
    sub.style.visibility = "";
    sub.style.display = "";
  }
}

export const keepInWindow = (el: HTMLElement | null) => place(el, false);
export const keepListInWindow = (el: HTMLElement | null) => place(el, true);
/** The row the arrow keys are on, in a list that may scroll. */
export const keepInView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });
