/**
 * The app's own hover tips, in place of the system's.
 *
 * Every icon button says what it does in its `title`, and the web view showed
 * that as the system draws it: a second and more after the pointer stopped,
 * in the system's font and colours whatever the theme, and not again until
 * the pointer had left and come back. Now a `title` is shown by the app — the
 * look of the settings' tips, near half a second the first time, at once while
 * moving along a row of buttons — and the system's is kept from showing
 * beside it by holding the attribute aside (data-tip-title) while the pointer
 * is on its element. It goes back as the pointer leaves, so what reads it
 * (a screen reader, a test) finds it there.
 *
 * Not for touch, not for an element with a tip of its own (`data-native-tip`
 * keeps the system's), and gone on a click, a key, a scroll or the wheel.
 */

const FIRST_MS = 450;
/** Within this long of one closing, the next shows at once. */
const WARM_MS = 500;
const GAP = 6;
const EDGE = 8;

let tip: HTMLDivElement | null = null;
let anchor: HTMLElement | null = null;
let timer = 0;
let shown = false;
let closedAt = 0;
/** Clicked or keyed: no tip again on this element until the pointer leaves. */
let quiet = false;
let watch: MutationObserver | null = null;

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

function textOf(a: HTMLElement): string {
  return (a.getAttribute("data-tip-title") ?? "").trim();
}

function hide() {
  window.clearTimeout(timer);
  if (shown) closedAt = performance.now();
  shown = false;
  tip?.classList.remove("on");
}

/** The pointer left: the title goes back where it was. */
function release() {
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
  const text = a ? textOf(a) : "";
  if (!a || !a.isConnected || !text || quiet) {
    hide();
    return;
  }
  t.textContent = text;
  t.classList.remove("on");
  t.style.left = "0px";
  t.style.top = "0px";
  const r = a.getBoundingClientRect();
  const w = t.offsetWidth;
  const h = t.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // Below what sits near the top of the window (the title bar's buttons),
  // above the rest, and wherever it fits when it doesn't.
  let below = r.top < 90 || r.top - h - GAP < EDGE;
  if (below && r.bottom + GAP + h > vh - EDGE && r.top - h - GAP >= EDGE) below = false;
  const top = below ? r.bottom + GAP : r.top - GAP - h;
  const left = Math.min(Math.max(EDGE, r.left + r.width / 2 - w / 2), vw - EDGE - w);
  t.style.left = `${Math.round(left)}px`;
  t.style.top = `${Math.round(Math.max(EDGE, top))}px`;
  t.dataset.side = below ? "below" : "above";
  shown = true;
  // Placed first, then faded in, so the fade has a frame to run from.
  requestAnimationFrame(() => {
    if (shown && anchor === a) t.classList.add("on");
  });
}

function take(a: HTMLElement) {
  if (anchor === a) return;
  release();
  anchor = a;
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
  if (!textOf(a)) return;
  const warm = performance.now() - closedAt < WARM_MS;
  timer = window.setTimeout(place, warm ? 0 : FIRST_MS);
}

let installed = false;

export function installTooltips() {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener(
    "pointerover",
    (e) => {
      if (e.pointerType !== "mouse") return;
      const target = e.target as Element | null;
      const a = target?.closest?.<HTMLElement>("[title], [data-tip-title]") ?? null;
      if (!a || a.closest("[data-native-tip]") || a instanceof SVGElement) {
        if (anchor && !(target && anchor.contains(target))) release();
        return;
      }
      take(a);
    },
    true,
  );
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
  document.addEventListener("pointerdown", silence, true);
  document.addEventListener("keydown", silence, true);
  document.addEventListener("wheel", hide, { capture: true, passive: true });
  document.addEventListener("scroll", hide, true);
  window.addEventListener("blur", release);
  // An element taken away under the pointer leaves no pointerout.
  window.setInterval(() => {
    if (anchor && !anchor.isConnected) release();
  }, 800);
}
