/**
 * The app's own hover tips, in place of the system's.
 *
 * Every icon button says what it does in its `title`, and the web view showed
 * that as the system draws it: in the system's font and colours whatever the
 * theme. Now a `title` is shown by the app, and the system's is kept from
 * showing beside it by holding the attribute aside (data-tip-title) while the
 * pointer is on its element. It goes back as the pointer leaves, so what reads
 * it (a screen reader, a test) finds it there. A label that explains a setting
 * (`data-tip`, the dotted underline) is shown the same way, a little larger
 * and lined up with the label, wherever it is — the settings, the music
 * studio.
 *
 * A tip waits for the pointer to stay put on its element, as the system's
 * did: the wait starts again whenever the pointer moves, so passing over
 * buttons on the way somewhere shows nothing. How long depends on what the
 * tip is to its element. A dotted label is there to be hovered — it says so
 * with its underline and the help cursor, and the pointer comes to it to read
 * what it explains — so a short stop is enough: under a third of a second,
 * still long enough that sweeping past a column of them shows none. A button
 * with no words of its own is named only by its tip: a second. Where the
 * element already says what it is — a model in the model menu, a
 * conversation in the sidebar, a button with a label — the tip only adds to
 * it (a file's path, the rest of a long title): a second and a half. Straight
 * after one wordless button's tip closes, the next wordless button asks for a
 * shorter stop, so reading along a row of icons does not wait each time; a
 * list's rows never chain like that, or reading down the model menu opens one
 * path after another. After a scroll or the wheel nothing shows until the
 * pointer moves again — what scrolled under it was not pointed at.
 *
 * A tip says only what its element does not: a title that repeats words shown
 * in full beside the pointer is left out, so a name given a title for when the
 * row cuts it short shows nothing while it fits. A tip sits above or below
 * its element, or by the pointer where the element is the size of a panel —
 * at a far edge of one it would be nowhere near what was pointed at.
 *
 * Not for touch, not for a frame (its title names it to a screen reader, and
 * the pointer inside it is not seen here), not for an element with a tip of
 * its own (`data-native-tip` keeps the system's), not for a button whose menu
 * is open, and gone on a click, a key, a scroll or the wheel.
 */

/** What a tip is to its element: the only name a wordless button has, the
 *  explanation a dotted label (`data-tip`) is for, or something added to
 *  what the element already says. */
type Kind = "icon" | "help" | "extra";
/** How long the pointer stays put on an element before its tip shows. */
const REST_MS: Record<Kind, number> = { icon: 1000, help: 300, extra: 1500 };
/** Within this long of a wordless button's tip closing, the next wordless
 *  button needs only a short stop. */
const WARM_MS = 400;
const WARM_REST_MS = 400;
/** A hand on a mouse or trackpad is never quite still: this much is staying put. */
const STILL_PX = 4;
const GAP = 6;
const EDGE = 8;

let tip: HTMLDivElement | null = null;
let anchor: HTMLElement | null = null;
let timer = 0;
let shown = false;
let closedAt = 0;
let kind: Kind = "icon";
let closedKind: Kind = "extra";
/** How long the current anchor waits: REST_MS[kind], or WARM_REST_MS. */
let rest = REST_MS.icon;
/** Where the pointer was when the wait last started. */
let restX = 0;
let restY = 0;
/** Clicked or keyed: no tip again on this element until the pointer leaves. */
let quiet = false;
/** Scrolled: no tip until the pointer moves from (heldX, heldY). */
let held = false;
let heldX = 0;
let heldY = 0;
let lastX = 0;
let lastY = 0;
let watch: MutationObserver | null = null;

const SELECTOR = "[data-tip], [title], [data-tip-title]";

function el(): HTMLDivElement {
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "app-tip";
    tip.setAttribute("role", "tooltip");
    tip.setAttribute("aria-hidden", "true");
    document.body.appendChild(tip);
  }
  return tip;
}

/** A setting's explanation (`data-tip`), rather than a button's title. */
function isHelp(a: HTMLElement): boolean {
  return a.hasAttribute("data-tip");
}

function kindOf(a: HTMLElement): Kind {
  if (isHelp(a)) return "help";
  return a.innerText.trim() ? "extra" : "icon";
}

function textOf(a: HTMLElement): string {
  return (isHelp(a) ? a.getAttribute("data-tip") : a.getAttribute("data-tip-title"))?.trim() ?? "";
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Whether some of the element's words are cut off — an ellipsis, a clamp,
 *  a box too narrow for them. */
function clipped(a: HTMLElement): boolean {
  const all = [a, ...Array.from(a.querySelectorAll<HTMLElement>("*")).slice(0, 300)];
  return all.some((e) => {
    if (!e.clientWidth && !e.clientHeight) return false;
    if (e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1) return false;
    const cs = getComputedStyle(e);
    return cs.overflowX !== "visible" || cs.overflowY !== "visible";
  });
}

/** What the tip says, less what the element already shows in full: a title
 *  there for when the row cuts a name short (a conversation's, a model's)
 *  says nothing while the whole name is in view, and of a title and a hint
 *  only the hint is left. */
function tipText(a: HTMLElement): string {
  const raw = textOf(a);
  if (!raw || isHelp(a)) return raw;
  const seen = squash(a.innerText);
  if (!seen || clipped(a)) return raw;
  return raw
    .split("\n")
    .filter((l) => !seen.includes(squash(l)))
    .join("\n")
    .trim();
}

/** An element the pointer goes into and is no longer seen in — a frame: what
 *  it is called is for a screen reader, and whether the pointer has stopped
 *  inside it is not known here. */
function opaque(a: Element): boolean {
  return a instanceof HTMLIFrameElement || a instanceof HTMLObjectElement || a instanceof HTMLEmbedElement;
}

/** A button whose menu is open. The menu stands where the tip would, and says
 *  more; and the pointer comes back to such a button to close it. */
function unfolded(a: Element): boolean {
  return a.matches('[aria-haspopup][aria-expanded="true"]');
}

function hide() {
  window.clearTimeout(timer);
  shown = false;
  tip?.classList.remove("on");
}

/** The pointer left: the title goes back where it was. */
function release() {
  if (shown) {
    closedAt = performance.now();
    closedKind = kind;
  }
  hide();
  quiet = false;
  watch?.disconnect();
  watch = null;
  const a = anchor;
  anchor = null;
  if (a && !a.hasAttribute("title") && a.hasAttribute("data-tip-title")) {
    a.setAttribute("title", a.getAttribute("data-tip-title") ?? "");
  }
  a?.removeAttribute("data-tip-title");
}

function place() {
  const a = anchor;
  const t = el();
  const text = a ? tipText(a) : "";
  if (!a || !a.isConnected || !text || quiet || held || unfolded(a)) {
    hide();
    return;
  }
  const help = isHelp(a);
  t.textContent = text;
  t.classList.remove("on");
  t.classList.toggle("help", help);
  t.style.left = "0px";
  t.style.top = "0px";
  const box = a.getBoundingClientRect();
  // A tall or wide element (a panel, a bar the height of the window): by the
  // pointer, where it stopped — its edges are far from where the eye is.
  const big = box.height > 80 || box.width > 480;
  const r = big ? new DOMRect(restX, restY - 12, 0, 34) : box;
  const w = t.offsetWidth;
  const h = t.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // Below what sits near the top of the window (the title bar's buttons),
  // above the rest, and wherever it fits when it doesn't.
  let below = r.top < 90 || r.top - h - GAP < EDGE;
  if (below && r.bottom + GAP + h > vh - EDGE && r.top - h - GAP >= EDGE) below = false;
  const top = below ? r.bottom + GAP : r.top - GAP - h;
  // A setting's explanation starts where its label does; a button's tip
  // is centred on the button.
  const want = help && !big ? r.left : r.left + r.width / 2 - w / 2;
  const left = Math.min(Math.max(EDGE, want), vw - EDGE - w);
  t.style.left = `${Math.round(left)}px`;
  t.style.top = `${Math.round(Math.min(Math.max(EDGE, top), vh - EDGE - h))}px`;
  t.dataset.side = below ? "below" : "above";
  shown = true;
  // Placed first, then faded in, so the fade has a frame to run from.
  requestAnimationFrame(() => {
    if (shown && anchor === a) t.classList.add("on");
  });
}

/** Start (again) waiting for the pointer to stay put at (x, y). */
function arm(x: number, y: number) {
  restX = x;
  restY = y;
  window.clearTimeout(timer);
  if (!anchor || quiet || held || shown || !textOf(anchor)) return;
  timer = window.setTimeout(place, rest);
}

function take(a: HTMLElement, x: number, y: number) {
  release();
  anchor = a;
  if (!isHelp(a)) {
    if (a.hasAttribute("title")) {
      a.setAttribute("data-tip-title", a.getAttribute("title") ?? "");
      a.removeAttribute("title");
    }
    // A title the page changes while the pointer is on it: taken too, and the
    // tip says the new one.
    watch = new MutationObserver(() => {
      if (anchor !== a || !a.hasAttribute("title")) return;
      a.setAttribute("data-tip-title", a.getAttribute("title") ?? "");
      a.removeAttribute("title");
      if (shown) place();
    });
    watch.observe(a, { attributes: true, attributeFilter: ["title"] });
  }
  kind = kindOf(a);
  const warm = kind === "icon" && closedKind === "icon" && performance.now() - closedAt < WARM_MS;
  rest = warm ? WARM_REST_MS : REST_MS[kind];
  arm(x, y);
}

function moved(x: number, y: number, fromX: number, fromY: number): boolean {
  return Math.abs(x - fromX) > STILL_PX || Math.abs(y - fromY) > STILL_PX;
}

/** pointerover and pointermove: which element the pointer is on, and whether
 *  it has stopped there. */
function track(e: PointerEvent) {
  if (e.pointerType !== "mouse") return;
  lastX = e.clientX;
  lastY = e.clientY;
  if (held && moved(e.clientX, e.clientY, heldX, heldY)) held = false;
  const target = e.target as Element | null;
  const a = target?.closest?.<HTMLElement>(SELECTOR) ?? null;
  if (!a || a.closest("[data-native-tip]") || a instanceof SVGElement || opaque(a)) {
    if (anchor && !(target && anchor.contains(target))) release();
    return;
  }
  if (a !== anchor) {
    take(a, e.clientX, e.clientY);
    return;
  }
  if (!shown && moved(e.clientX, e.clientY, restX, restY)) arm(e.clientX, e.clientY);
}

let installed = false;

export function installTooltips() {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener("pointerover", track, true);
  document.addEventListener("pointermove", track, { capture: true, passive: true });
  document.addEventListener(
    "pointerout",
    (e) => {
      if (!anchor) return;
      const to = e.relatedTarget as Node | null;
      if (to && anchor.contains(to)) return;
      // Into an element with a tip of its own: pointerover takes it from here.
      release();
    },
    true,
  );
  const silence = () => {
    if (!anchor) return;
    quiet = true;
    hide();
  };
  const hold = () => {
    held = true;
    heldX = lastX;
    heldY = lastY;
    hide();
  };
  const scrolled = (e: Event) => {
    // Something elsewhere scrolling (a reply streaming in beside the
    // sidebar) moved nothing under the pointer.
    const box = e.target;
    const under = anchor ?? document.elementFromPoint(lastX, lastY);
    if (box instanceof Element && under && !box.contains(under)) return;
    hold();
  };
  document.addEventListener("pointerdown", silence, true);
  document.addEventListener("keydown", silence, true);
  // The wheel is always turned over what is under the pointer.
  document.addEventListener("wheel", hold, { capture: true, passive: true });
  document.addEventListener("scroll", scrolled, true);
  window.addEventListener("blur", release);
  // An element taken away under the pointer leaves no pointerout.
  window.setInterval(() => {
    if (anchor && !anchor.isConnected) release();
  }, 800);
}
