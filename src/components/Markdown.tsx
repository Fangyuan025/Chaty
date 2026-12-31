import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactElement,
  type ReactNode,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import katex from "katex";
import "katex/dist/katex.min.css";
import { remarkBareLinks, runsOn } from "../lib/bareLinks";
import { hasInlineHtml, remarkInlineHtml } from "../lib/inlineHtml";
import { mdBlocks, type BlockCache } from "../lib/mdBlocks";
import { detectLang, lookup, useI18n } from "../lib/i18n";
import { Icon } from "./Icon";
import { DiagramViewer } from "./DiagramViewer";
import { Exit } from "./Exit";
import { animateHeight, noteShrink, prefersStill, smoothly } from "../lib/smoothHeight";
import { exportCodeFile, exportDiagramFile, exportTextFile } from "../lib/ipc";
import { copyToClipboard } from "../lib/clipboard";
import { fitPop } from "../lib/popFit";
import { siteOf } from "../lib/researchText";
import { fadeTiming, rehypeStreamFade } from "../lib/streamFade";
import { stabilizeTail } from "../lib/streamMarkdown";
import { GrowingHighlight, highlightTyping, splitTyping } from "../lib/highlightLines";
import { diagramCandidates, finishedDiagram, longestDrawableStart, repairDiagram, salvageDiagram, type Salvaged } from "../lib/mermaidStream";

const remarkPlugins = [remarkGfm, remarkMath];
const remarkRunOnPlugins = [remarkGfm, remarkMath, remarkBareLinks];
const remarkHtmlPlugins = [remarkGfm, remarkMath, remarkInlineHtml];
const remarkBothPlugins = [remarkGfm, remarkMath, remarkBareLinks, remarkInlineHtml];
const remarkFor = (src: string) =>
  hasInlineHtml(src) ? (runsOn(src) ? remarkBothPlugins : remarkHtmlPlugins) : runsOn(src) ? remarkRunOnPlugins : remarkPlugins;
// `throwOnError: false` keeps partial LaTeX from crashing mid-stream;
// `ignoreMissing` tolerates unknown code-fence languages.
const rehypePlugins = [
  [rehypeKatex, { throwOnError: false }],
  [rehypeHighlight, { ignoreMissing: true }],
] as const;
/** For a fenced block still being written: its lines are highlighted one by
 *  one as they complete (StreamLinesCode), not the whole block every frame. */
const rehypeStreamingPlugins = [[rehypeKatex, { throwOnError: false }]] as const;

// ---------------------------------------------------------------------------
// Inline citations: 【N】 tokens → hoverable superscript anchors
// ---------------------------------------------------------------------------

export interface CiteSource {
  title: string;
  url: string;
  snippet: string;
}

const CitesContext = createContext<CiteSource[]>([]);

/** When set by App, HTML code blocks gain an "open in Canvas" action that hands
 *  the snippet to the design studio. Null = feature unavailable (no handler). */
export const CanvasOpenContext = createContext<((html: string) => void) | null>(null);

/** Settings → Chat: long code blocks collapse to a header (think-panel style). */
export const CodeCollapseContext = createContext(false);
/** True while the surrounding assistant message is still streaming in. */
export const StreamingContext = createContext(false);

const COLLAPSE_MIN_LINES = 14;

const CITE_RE = /【(\d{1,2})】|\[(\d{1,2})\]/g;

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Rehype plugin: split text nodes on 【N】 / [N] into `<sup data-cite="N">`.
 *  Skips code/pre. A 【N】 past the sources cites nothing — a small model
 *  counting past what it was given (issue #14: 【4】【5】 under three sources)
 *  — so it is dropped rather than printed as a marker no chip answers to; an
 *  out-of-range [N] may be ordinary text and stays as it is. */
function rehypeCites({ count }: { count: number }) {
  const walk = (node: any) => {
    if (!node || node.type === "comment") return;
    if (node.type === "element" && ["code", "pre", "sup", "a"].includes(node.tagName)) return;
    const kids: any[] = node.children;
    if (!kids) return;
    for (let i = 0; i < kids.length; i++) {
      const child = kids[i];
      if (child.type !== "text") {
        walk(child);
        continue;
      }
      const value: string = child.value;
      CITE_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      let last = 0;
      let replaced = false;
      const out: any[] = [];
      while ((m = CITE_RE.exec(value))) {
        const n = parseInt(m[1] ?? m[2], 10);
        const known = n >= 1 && n <= count;
        if (!known && m[1] === undefined) continue;
        // The space a model writes before a number would let the line break there.
        const before = value.slice(last, m.index);
        const text = known ? before.replace(/[ \t]+$/, "") : before;
        if (text) out.push({ type: "text", value: text });
        if (known)
          out.push({
            type: "element",
            tagName: "sup",
            properties: { dataCite: String(n) },
            children: [{ type: "text", value: String(n) }],
          });
        last = m.index + m[0].length;
        replaced = true;
      }
      if (!replaced) continue;
      if (last < value.length) out.push({ type: "text", value: value.slice(last) });
      kids.splice(i, 1, ...out);
      i += out.length - 1;
    }
  };
  return (tree: any) => walk(tree);
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** The number of a source: pointed at, it shows which one and what of it was
 *  read; clicked, one from the web opens. */
function CiteMark({ n }: { n: number }) {
  const cites = useContext(CitesContext);
  const s = cites[n - 1];
  if (!s) return <sup>{n}</sup>;
  return (
    <sup className="cite" onMouseEnter={(e) => fitPop(e.currentTarget)}>
      {s.url ? (
        <a className="cite-n" href={s.url} aria-label={`${n}: ${s.title}`} tabIndex={-1} draggable={false}>
          {n}
        </a>
      ) : (
        <span className="cite-n">{n}</span>
      )}
      <span className="cite-pop">
        <span className="cite-pop-title">{s.title}</span>
        {s.url && <span className="cite-pop-site">{siteOf(s)}</span>}
        {s.snippet && <span className="cite-pop-text">{s.snippet}</span>}
      </span>
    </sup>
  );
}

function SupRenderer(
  props: ComponentPropsWithoutRef<"sup"> & { node?: unknown; "data-cite"?: string; dataCite?: string },
) {
  const { node: _node, ...rest } = props;
  const dc = rest["data-cite"] ?? rest.dataCite;
  if (dc) return <CiteMark n={Number(dc)} />;
  return <sup {...rest} />;
}

/** Fenced language from the inner <code className="language-xxx">. */
function codeLang(children: ReactNode): string {
  const el = children as ReactElement<{ className?: string }>;
  const cls = el?.props?.className ?? "";
  const m = /language-(\w+)/.exec(cls);
  return m ? m[1].toLowerCase() : "";
}

/** Plain text of a fenced block's inner <code>. */
function codeText(children: ReactNode): string {
  const el = children as ReactElement<{ children?: ReactNode }>;
  const inner = el?.props?.children;
  if (typeof inner === "string") return inner;
  if (Array.isArray(inner)) return inner.filter((c) => typeof c === "string").join("");
  return "";
}

/** All the text under a node — through the spans a highlighted block is
 *  made of, which codeText does not look inside. */
function nodeText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  const el = node as ReactElement<{ children?: ReactNode }>;
  return nodeText(el?.props?.children);
}

let mermaidReady: Promise<typeof import("mermaid").default> | null = null;
let mermaidSeq = 0;
let mermaidTheme = "";

/** Mermaid, loaded once and set to the theme the page is in. */
async function mermaidIn(dark: boolean) {
  mermaidReady ??= import("mermaid").then((m) => m.default);
  const mermaid = await mermaidReady;
  const theme = dark ? "dark" : "default";
  if (mermaidTheme !== theme) {
    // "loose" — strict rejects common model-generated labels (e.g. with
    // HTML entities) and silently blanked the diagram. We render into our
    // own sandboxed context, and the SVG is inert markup.
    mermaid.initialize({ startOnLoad: false, theme, securityLevel: "loose" });
    mermaidTheme = theme;
  }
  return mermaid;
}

/** One drawing at a time: Mermaid measures its text in the page and is not
 *  safe to run twice at once, and a drawing gone out of date while it waited
 *  (a newer line of its diagram, a diagram scrolled away and unmounted) is
 *  dropped when its turn comes. */
let mermaidQueue: Promise<unknown> = Promise.resolve();
function mermaidTurn(job: () => Promise<void>): Promise<void> {
  const turn = mermaidQueue.then(job, job);
  mermaidQueue = turn.catch(() => {});
  return turn;
}

/** A diagram being written is drawn again at most this often: six times what
 *  its last drawing cost (parsing, drawing, putting it on the page), and a
 *  quarter second at least — a small diagram still grows a line at a time, a
 *  large one, whose drawing takes a frame or three, every few lines, and the
 *  frames between are the reply's. */
let buildingCost = 0;
let buildingDone = 0;
const nextFrame = () => new Promise<void>((r) => setTimeout(r, 0));

/** Diagrams already drawn, by theme and source: a conversation opened again,
 *  or a reply's diagram once the reply is stored, shows at once instead of
 *  being drawn again. */
const mermaidDrawn = new Map<string, string>();
function drawnSvg(key: string): string | undefined {
  const svg = mermaidDrawn.get(key);
  if (svg !== undefined) {
    mermaidDrawn.delete(key);
    mermaidDrawn.set(key, svg);
  }
  return svg;
}
function keepSvg(key: string, svg: string) {
  mermaidDrawn.set(key, svg);
  if (mermaidDrawn.size > 64) mermaidDrawn.delete(mermaidDrawn.keys().next().value as string);
}

/** Mermaid's parse, one a task, within a budget. A diagram wrong in places is
 *  tried many ways (resolveDiagram, salvageDiagram), and each parse, though
 *  awaited, is done at once: hundreds of them ran back to back without a
 *  frame between — a large diagram with a mistake early held the app for
 *  seconds. Each now waits its turn behind a frame, and past the budget the
 *  tries stop where they are. */
function paced(parse: (t: string) => Promise<unknown>, budgetMs: number): (t: string) => Promise<unknown> {
  let spent = 0;
  return async (t: string) => {
    await new Promise((r) => setTimeout(r, 0));
    if (spent > budgetMs) throw new Error("diagram: out of tries");
    const t0 = performance.now();
    try {
      return await parse(t);
    } finally {
      spent += performance.now() - t0;
    }
  };
}

/** What a finished diagram's source is drawn as — itself, its spelling put
 *  right, or what of it draws — by source: worked out once, not again each
 *  time the reply is shown. */
const mermaidResolved = new Map<string, Salvaged>();

/** A diagram drawn again for saving: its labels as SVG text, not the HTML
 *  Mermaid puts in by default — which other programs do not read, and which
 *  stops WebKit from turning the drawing into a picture. The page's own
 *  settings are put back at once. */
async function diagramForSaving(text: string, dark: boolean): Promise<string> {
  let out = "";
  await mermaidTurn(async () => {
    const mermaid = await mermaidIn(dark);
    const theme = dark ? "dark" : "default";
    mermaid.initialize({ startOnLoad: false, theme, securityLevel: "loose", htmlLabels: false, flowchart: { htmlLabels: false } } as Parameters<typeof mermaid.initialize>[0]);
    try {
      out = (await mermaid.render(`mmd-save-${mermaidSeq++}`, text)).svg;
    } finally {
      mermaid.initialize({ startOnLoad: false, theme, securityLevel: "loose" });
    }
  });
  // Its own size, not its container's.
  const doc = new DOMParser().parseFromString(out, "image/svg+xml");
  const el = doc.documentElement;
  const vb = (el.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
  if (vb[2] > 0 && vb[3] > 0) {
    el.setAttribute("width", String(vb[2]));
    el.setAttribute("height", String(vb[3]));
  }
  el.removeAttribute("style");
  el.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  return new XMLSerializer().serializeToString(el);
}

/** The diagram as a PNG (base64), at twice its size, on the page's ground. */
async function diagramPng(svg: string): Promise<string> {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const w = Number(doc.documentElement.getAttribute("width")) || 800;
  const h = Number(doc.documentElement.getAttribute("height")) || 600;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const k = 2;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * k);
  canvas.height = Math.round(h * k);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() || "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(k, k);
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL("image/png").split(",")[1] ?? "";
}

/**
 * The diagram a finished fence is drawn as. As written; else with its
 * labels' spelling put right; else without the lines that stop it
 * (salvageDiagram) — or, when that leaves out more, the longest start of it
 * that draws, which is what was seen being built: a diagram drawn while it
 * streamed never turns into its source and an error once it is finished.
 * Throws the diagram's own error only when nothing of it draws at all.
 */
async function resolveDiagram(parse: (text: string) => Promise<unknown>, source: string): Promise<Salvaged> {
  const memo = mermaidResolved.get(source);
  if (memo) return memo;
  const remember = (r: Salvaged) => {
    mermaidResolved.set(source, r);
    if (mermaidResolved.size > 64) mermaidResolved.delete(mermaidResolved.keys().next().value as string);
    return r;
  };
  let first: unknown;
  try {
    await parse(source);
    return remember({ text: source, skipped: [] });
  } catch (e) {
    first = e;
  }
  const fixed = repairDiagram(source);
  if (fixed !== source) {
    try {
      await parse(fixed);
      return remember({ text: fixed, skipped: [] });
    } catch {
      // wrong in more than its spelling
    }
  }
  // What of it draws: as written first — a subgraph left open is closed and
  // nothing else touched — and with its spelling put right only when that
  // leaves out fewer lines (the spelling put right can read what was right
  // otherwise).
  let pick = await salvageDiagram(source, parse);
  if (fixed !== source && (!pick || pick.skipped.length)) {
    const other = await salvageDiagram(fixed, parse);
    if (other && (!pick || other.skipped.length < pick.skipped.length)) pick = other;
  }
  if (!pick || pick.skipped.length > 3) {
    const start = await longestDrawableStart(source, parse);
    if (start) {
      const rest = source
        .split("\n")
        .slice(start.lines)
        .filter((l) => l.trim() !== "" && !/^\s*%%/.test(l) && !/^\s*end\s*;?\s*$/.test(l));
      if (!pick || rest.length < pick.skipped.length) pick = { text: start.text, skipped: rest };
    }
  }
  if (!pick) throw first;
  return remember(pick);
}

/** Whether the page is dark: the theme set, or under "system" the system's.
 *  (Read as "anything but light", a light system got dark diagrams.) */
function pageIsDark(): boolean {
  const theme = document.documentElement.dataset.theme ?? "";
  if (theme.includes("light")) return false;
  if (theme.includes("dark")) return true;
  return !window.matchMedia?.("(prefers-color-scheme: light)").matches;
}

function usePageDark(): boolean {
  const [dark, setDark] = useState(pageIsDark);
  useEffect(() => {
    const update = () => setDark(pageIsDark());
    const mo = new MutationObserver(update);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const mq = window.matchMedia?.("(prefers-color-scheme: light)");
    mq?.addEventListener?.("change", update);
    return () => {
      mo.disconnect();
      mq?.removeEventListener?.("change", update);
    };
  }, []);
  return dark;
}

/** A Mermaid diagram, lazily loaded.
 *
 *  While its fence is still being written (`building`) it is drawn as far as
 *  it goes, once a line (see mermaidStream): the longest start of its
 *  finished lines that parses, open subgraphs closed — so the flowchart is
 *  seen being put together node by node — and a line half-written is never an
 *  error, never a fall back to the code: the last drawing stays until the
 *  next one is ready. Once the fence closes it is drawn whole, and only a
 *  diagram that is wrong as written falls back to its source, with the
 *  reason. It follows the page's theme. */
function Mermaid({ code, building = false }: { code: string; building?: boolean }) {
  const { t } = useI18n();
  const dark = usePageDark();
  const source = building ? finishedDiagram(code) : code.trim();
  const tag = dark ? "d" : "l";
  // What is on screen, by key: a drawing the same as it is not drawn again.
  const shown = useRef("");
  const [svg, setSvg] = useState(() => {
    // A finished diagram already worked out is drawn as it was, at once —
    // not "drawing…" again each time its reply is shown.
    const text = !building && source ? mermaidResolved.get(source)?.text ?? source : "";
    const hit = text ? drawnSvg(`${tag}\n${text}`) : undefined;
    if (hit !== undefined) shown.current = `${tag}\n${text}`;
    return hit ?? "";
  });
  const [error, setError] = useState("");
  const [showSrc, setShowSrc] = useState(false);
  const [viewing, setViewing] = useState(false);
  /** The text the drawing on screen was drawn from (the diagram as it drew). */
  const drawnText = useRef("");
  const [copied, setCopied] = useState(false);
  /** Lines of a finished diagram left out because they stopped it. */
  const [skipped, setSkipped] = useState<string[]>(() => (!building && source ? mermaidResolved.get(source)?.skipped ?? [] : []));

  useEffect(() => {
    if (!source) return;
    let alive = true;
    if (!building) {
      const key = `${tag}\n${source}`;
      const hit = drawnSvg(key);
      if (hit !== undefined) {
        if (shown.current !== key) {
          shown.current = key;
          setSvg(hit);
        }
        drawnText.current = source;
        setError("");
        setSkipped([]);
        return;
      }
    }
    void mermaidTurn(async () => {
      if (!alive) return;
      if (building) {
        const wait = buildingDone + Math.max(250, buildingCost * 6) - performance.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        // Lines that came in meanwhile: the newest of them is drawn instead.
        if (!alive) return;
      }
      const began = performance.now();
      try {
        const mermaid = await mermaidIn(dark);
        let text = source;
        if (building) {
          let found: string | null = null;
          // One frame's worth of tries for each line drawn, at most.
          const parse = paced((t: string) => mermaid.parse(t), 200);
          for (const candidate of diagramCandidates(source)) {
            // As written, or with its labels' spelling put right (see
            // repairDiagram); failing both, one line fewer.
            const fixed = repairDiagram(candidate);
            for (const attempt of fixed === candidate ? [candidate] : [candidate, fixed]) {
              try {
                await parse(attempt);
                found = attempt;
                break;
              } catch {
                // not this spelling
              }
            }
            if (found) break;
            if (!alive) return;
          }
          // A line wrong further up: drawn without it, so the diagram goes
          // on growing past it instead of standing still there.
          if (!found) {
            const asIs = await salvageDiagram(source, parse, 8);
            const fixed = repairDiagram(source);
            const other = fixed !== source && (!asIs || asIs.skipped.length) ? await salvageDiagram(fixed, parse, 8) : null;
            found = (other && (!asIs || other.skipped.length < asIs.skipped.length) ? other : asIs)?.text ?? null;
          }
          if (!found || !alive) return;
          text = found;
        } else {
          // As written, its spelling put right, or what of it draws — see
          // resolveDiagram. Only a diagram of which nothing draws is an error.
          const r = await resolveDiagram(paced((t) => mermaid.parse(t), 1500), text);
          text = r.text;
          if (alive) setSkipped(r.skipped);
        }
        const key = `${tag}\n${text}`;
        if (!alive) return;
        if (shown.current === key) {
          drawnText.current = text;
          setError("");
          return;
        }
        let out = drawnSvg(key);
        if (out === undefined) {
          // Parsing and drawing in tasks of their own: a frame between them.
          await nextFrame();
          if (!alive) return;
          out = (await mermaid.render(`mmd-${mermaidSeq++}`, text)).svg;
          if (!building) keepSvg(key, out);
        }
        if (alive) {
          shown.current = key;
          drawnText.current = text;
          setSvg(out);
          setError("");
        }
        if (building) {
          // What putting it on the page costs is about half the drawing again.
          buildingCost = (performance.now() - began) * 1.5;
          buildingDone = performance.now();
        }
      } catch (e) {
        // Building, a failed drawing keeps the last one; and so does a
        // finished diagram that was drawn while it was written — never the
        // drawing taken away for its source. Only a diagram of which nothing
        // could be drawn is shown as its source, with Mermaid's reason.
        if (alive && !building && !shown.current) setError((e as Error)?.message ?? String(e));
        else console.warn("mermaid:", e);
      }
    });
    return () => {
      alive = false;
    };
  }, [source, building, dark, tag]);

  // Nothing drawn yet: being written, or drawing for the first time — the
  // source shows only for a diagram that failed as written.
  if (!svg && (building || !error)) {
    return (
      <div className="mermaid-diagram mermaid-pending">
        <span className="mermaid-pending-label">{t("mermaidDrawing")}</span>
      </div>
    );
  }
  if (svg && (building || !error)) {
    if (building) return <div className="mermaid-diagram" dangerouslySetInnerHTML={{ __html: svg }} />;
    // A finished diagram keeps its source to hand: copied, or shown in place
    // of the drawing — once drawn, the code it was written in was gone.
    return (
      <div className="mermaid-wrap">
        <div className="mermaid-actions">
          {!showSrc && (
            <button
              className="code-btn icon"
              type="button"
              title={t("diagramOpen")}
              aria-label={t("diagramOpen")}
              onClick={() => setViewing(true)}
            >
              <Icon name="expand" size={13} strokeWidth={1.8} />
            </button>
          )}
          <button
            className="code-btn"
            type="button"
            onClick={(e) => smoothly(e.currentTarget.closest<HTMLElement>(".mermaid-wrap"), () => setShowSrc((v) => !v))}
          >
            {showSrc ? t("mermaidShowDiagram") : t("mermaidShowSource")}
          </button>
          <button
            className={`code-btn icon ${copied ? "done" : ""}`}
            type="button"
            title={t("copyCode")}
            aria-label={t("copyCode")}
            onClick={() =>
              void copyToClipboard(code.trim()).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1400);
              })
            }
          >
            <Icon name={copied ? "check" : "copy"} size={14} strokeWidth={1.8} />
          </button>
        </div>
        {showSrc ? (
          <pre className="mermaid-src">
            <code>{code.trim()}</code>
          </pre>
        ) : (
          <div
            className="mermaid-diagram openable"
            title={t("diagramOpen")}
            onClick={() => setViewing(true)}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        )}
        <Exit>{viewing && (
          <DiagramViewer
            svg={svg}
            onClose={() => setViewing(false)}
            onExport={async (kind) => {
              const pure = await diagramForSaving(drawnText.current || code.trim(), dark);
              return exportDiagramFile(`diagram.${kind}`, kind, kind === "svg" ? pure : await diagramPng(pure));
            }}
          />
        )}</Exit>
        {/* What was left out, said quietly under the drawing — the lines on hover. */}
        {!showSrc && skipped.length > 0 && (
          <div className="mermaid-skipped" title={skipped.join("\n")}>
            {t("mermaidSkipped", { n: skipped.length })}
          </div>
        )}
      </div>
    );
  }
  return (
    <pre className="mermaid-src">
      <code>{code}</code>
      {error ? <div className="mermaid-err">{`${t("mermaidFailed")}: ${error.slice(0, 300)}`}</div> : null}
    </pre>
  );
}

/**
 * In-memory localStorage/sessionStorage shim, injected ahead of the snippet.
 * Sandboxed (non-same-origin) iframes throw SecurityError on storage access,
 * which crashes e.g. single-file games that save a highscore on boot.
 */
export const STORAGE_SHIM = `<script>(function(){
  try { localStorage.getItem(""); } catch (_) {
    var m = new Map();
    var shim = {
      getItem: function(k){ k=String(k); return m.has(k) ? m.get(k) : null; },
      setItem: function(k,v){ m.set(String(k), String(v)); },
      removeItem: function(k){ m.delete(String(k)); },
      clear: function(){ m.clear(); },
      key: function(i){ return Array.from(m.keys())[i] ?? null; },
    };
    Object.defineProperty(shim, "length", { get: function(){ return m.size; } });
    try { Object.defineProperty(window, "localStorage", { value: shim }); } catch (_) {}
    try { Object.defineProperty(window, "sessionStorage", { value: shim }); } catch (_) {}
  }
})()</script>`;

/** Inject the storage shim so it runs before any of the snippet's scripts. */
export function withStorageShim(html: string): string {
  const head = html.match(/<head[^>]*>/i);
  if (head && head.index !== undefined) {
    const at = head.index + head[0].length;
    return html.slice(0, at) + STORAGE_SHIM + html.slice(at);
  }
  const tag = html.match(/<html[^>]*>/i);
  if (tag && tag.index !== undefined) {
    const at = tag.index + tag[0].length;
    return html.slice(0, at) + STORAGE_SHIM + html.slice(at);
  }
  return STORAGE_SHIM + html;
}


/** Pages already frozen into a still (see PageThumb), by their source. */
const pageStills = new Map<string, string>();

/** The page's own name: its <title>, else its first heading. */
function pageTitleOf(html: string): string {
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const title = doc.title.trim() || doc.querySelector("h1")?.textContent?.replace(/\s+/g, " ").trim() || "";
    return title.slice(0, 120);
  } catch {
    return "";
  }
}

/** Run once in the page being pictured: when it has loaded and its scripts
 *  have had a moment to build it (a loader gone, a list filled in), its
 *  canvases become pictures, its scripts go, what lies below its first
 *  screen goes — every place read first, then what is below taken out at
 *  once (read one, remove one, and each read laid the page out again: a
 *  page of thousands of elements, a diagram in it, held the app for seconds,
 *  the page running on the app's own thread) — and what it then is goes to
 *  the app: a still of the page, shown from then on instead of the page
 *  running. Its frame loop is slowed to a few a second first: the still
 *  needs one frame, and a page's particles at full rate cost the app's.
 *
 *  Its clock runs five times fast — a page that shows itself 2s after load
 *  does so in 400ms — and it is pictured once it has been quiet for a
 *  moment after load (700ms, or 300ms after the last change to it: a page
 *  that faded itself in, or took its loader away, a little after load was
 *  pictured before it had, and kept so), 1.5s after its HTML is in when something it loads never
 *  answers (load waits for every font and image), and at 3s whatever
 *  happens: a page asking Google Fonts for its fonts, somewhere that cannot
 *  reach them, never loaded, and its picture was never made. A layer over
 *  the whole page with next to nothing in it — a loader, the page beneath
 *  it — is waited out, and one still there at the end is left out of the
 *  still: a page whose loader went 2.5s after load was pictured as its
 *  grey loading screen, and kept so. Asked something (prompt, confirm),
 *  the page is answered as if by someone who said yes: without that,
 *  prompt() answered null here and a page reading it drew nothing. A
 *  stylesheet still not in by then is left out of the still — one that
 *  never answers kept the still from being painted at all. A page with
 *  nothing in its body by then (a script it waits for never came) says so,
 *  and is pictured from its source instead; one with nothing to see in it
 *  says that too, and its still is not kept for next time. */
const STILL_SCRIPT = (token: string) => `<script>(function(){
var sT=window.setTimeout.bind(window);
window.setTimeout=function(f,d){var a=Array.prototype.slice.call(arguments,2);d=+d||0;return sT.apply(null,[f,d>100?Math.max(100,d/5):d].concat(a));};
window.requestAnimationFrame=function(cb){return sT(function(){cb(performance.now());},120);};
window.cancelAnimationFrame=function(id){clearTimeout(id);};
window.alert=function(){};window.confirm=function(){return true;};window.prompt=function(m,d){return d==null?"":String(d);};
var T=${JSON.stringify(token)},fired=false,began=Date.now(),quiet=null;
function cover(){var W=innerWidth,H=innerHeight,top=null,pts=[[.5,.5],[.15,.15],[.85,.15],[.15,.85],[.85,.85]];
for(var i=0;i<pts.length;i++){var c=document.elementFromPoint(W*pts[i][0],H*pts[i][1]);
while(c&&c!==document.body&&c!==document.documentElement){if(getComputedStyle(c).position==="fixed"){var r=c.getBoundingClientRect();if(r.left<=2&&r.top<=2&&r.right>=W-2&&r.bottom>=H-2)break;}c=c.parentElement;}
if(!c||c===document.body||c===document.documentElement||(top&&top!==c))return null;top=c;}
var z=getComputedStyle(top).zIndex;if(z!=="auto"&&+z<0)return null;
var own=(top.innerText||"").trim().length,all=(document.body.innerText||"").trim().length;
return own<=60&&all-own>=8?top:null;}
function snap(force){if(fired)return;
if(!force&&document.body&&Date.now()-began<2850&&cover()){sT(function(){snap(false);},150);return;}
fired=true;try{
if(!document.body||!document.body.children.length){parent.postMessage({chatyStill:T,fail:true},"*");return;}
var c=cover();if(c)c.remove();
document.querySelectorAll("canvas").forEach(function(c){try{var r=c.getBoundingClientRect();var i=document.createElement("img");i.src=c.toDataURL();i.className=c.className;i.id=c.id;i.setAttribute("style",c.getAttribute("style")||"");i.style.width=r.width+"px";i.style.height=r.height+"px";c.replaceWith(i);}catch(e){}});
document.querySelectorAll("script,noscript").forEach(function(s){s.remove();});
document.querySelectorAll('link[rel~="stylesheet"]').forEach(function(l){if(!l.sheet)l.remove();else if(l.hasAttribute("data-chaty-aside")){l.removeAttribute("onload");l.removeAttribute("data-chaty-aside");l.media="all";}});
var empty=!(document.body.innerText||"").trim()&&!document.body.querySelector("img,svg,video,picture,iframe,object,embed,input,button,textarea,select");
var H=innerHeight+80,all=document.body?Array.prototype.slice.call(document.body.querySelectorAll("*")):[];
if(all.length<30000){var tops=new Map();all.forEach(function(el){tops.set(el,el.getBoundingClientRect().top);});
all.filter(function(el){var p=el.parentElement;return tops.get(el)>H&&p&&(p===document.body||tops.get(p)<=H);}).forEach(function(el){el.remove();});}
parent.postMessage({chatyStill:T,html:"<!DOCTYPE html>"+document.documentElement.outerHTML,weak:empty},"*");}catch(e){parent.postMessage({chatyStill:T,fail:true},"*");}}
function settle(ms){clearTimeout(quiet);quiet=sT(function(){snap(false);},ms);}
addEventListener("load",function(){settle(700);try{new MutationObserver(function(){if(!fired)settle(300);}).observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true});}catch(e){}});
document.addEventListener("DOMContentLoaded",function(){sT(function(){snap(false);},1500);});
sT(function(){snap(true);},3000);})()</script>`;

/** A page's stylesheets from elsewhere, made not to hold it up: a stylesheet
 *  link waits no script, an @import in a style becomes such a link. Either,
 *  from a host that never answers, kept the page's scripts from ever running
 *  — and so its picture from ever being made. */
const IMPORT_RULE = /@import\s+(?:url\(\s*(["']?)([^"')]+)\1\s*\)|(["'])(.*?)\3)[^;]*;/gi;

export function sheetsAside(html: string): string {
  const external = /^(https?:)?\/\//i;
  let out = html.replace(/<style([^>]*)>([\s\S]*?)<\/style>/gi, (all, attrs: string, css: string) => {
    const links: string[] = [];
    // A URL may hold semicolons (Google Fonts: wght@400;600): one quoted
    // ends at its quote, one in url() at its parenthesis.
    const rest = css.replace(IMPORT_RULE, (rule, _q, inUrl?: string, _q2?: string, quoted?: string) => {
      const url = (inUrl ?? quoted ?? "").trim();
      if (!external.test(url)) return rule;
      links.push(`<link rel="stylesheet" href="${url.replace(/"/g, "&quot;")}" media="print" onload="this.media='all'" data-chaty-aside>`);
      return "";
    });
    return links.length ? links.join("") + `<style${attrs}>${rest}</style>` : all;
  });
  out = out.replace(/<link\b[^>]*>/gi, (tag) => {
    if (!/\brel\s*=\s*["']?[^"'>]*stylesheet/i.test(tag) || /\bmedia\s*=/i.test(tag) || /\bonload\s*=/i.test(tag)) return tag;
    const href = tag.match(/\bhref\s*=\s*["']?([^"'\s>]+)/i)?.[1] ?? "";
    if (!external.test(href)) return tag;
    return tag.replace(/\s*\/?>$/, ` media="print" onload="this.media='all'" data-chaty-aside>`);
  });
  return out;
}

/** A page pictured from its source, without running it: what a page whose
 *  picture could not be made is shown as — never the card's grey ground for
 *  good. Its stylesheets from elsewhere are left out (it is here because
 *  something it loads did not come). */
function plainStill(html: string): string | null {
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelectorAll("script,noscript").forEach((el) => el.remove());
    doc.querySelectorAll('link[rel~="stylesheet"]').forEach((el) => {
      if (/^(https?:)?\/\//i.test(el.getAttribute("href") ?? "")) el.remove();
    });
    doc.querySelectorAll("style").forEach((el) => {
      el.textContent = (el.textContent ?? "").replace(IMPORT_RULE, (rule, _q, inUrl?: string, _q2?: string, quoted?: string) =>
        /^(https?:)?\/\//i.test((inUrl ?? quoted ?? "").trim()) ? "" : rule,
      );
    });
    if (!doc.body?.children.length && !doc.body?.textContent?.trim()) return null;
    return intoHead("<!DOCTYPE html>" + doc.documentElement.outerHTML, STILL_STYLE);
  } catch {
    return null;
  }
}

/** A still is a page without scripts, its animations stopped where they end
 *  (a fade-in shows faded in) and nothing moving. */
const STILL_STYLE =
  "<style>*,*::before,*::after{animation-delay:-60s!important;animation-play-state:paused!important;transition:none!important;caret-color:transparent!important}html,body{overflow:hidden!important}</style>";

function intoHead(html: string, insert: string): string {
  const head = html.match(/<head[^>]*>/i);
  if (head?.index !== undefined) return html.slice(0, head.index + head[0].length) + insert + html.slice(head.index + head[0].length);
  return insert + html;
}

/*
 * Pictures of pages are made one at a time, out of sight, and only while
 * nothing on screen moves. A page laid out and run in the app's own web view
 * (WebKit runs a frame on the app's thread) costs the app frames — a reply
 * streaming beside it, a scroll, stuttered as one appeared. So: no reply being
 * written and no input for a moment before one starts; any input while it
 * builds, and it is dropped to be made again later; and what is shown is only
 * ever the still, never the page running.
 */
let lastActivity = 0;
/** The last time the user did something: scrolled, pressed, dragged, typed.
 *  Pictures are made and put up around this, not around everything that
 *  changes on the page: a reply still being written under a finished page
 *  held its picture back until the reply ended — half a minute of grey for
 *  a page with its explanation after it — and anything on screen that ticks
 *  (a timer, a counter) kept it grey for good. A mouse moving over the
 *  window is not scrolling; one dragging, a scrollbar say, is. */
let lastInput = 0;
let watchingActivity = false;
let stillHost: HTMLDivElement | null = null;
/** A page to watch and work in: not a test's stand-in `window` (a bare
 *  globalThis, no events, no document) — the warm-up below fired into one
 *  four seconds in, on a slow runner, and failed the run. */
const livePage = () =>
  typeof window !== "undefined" && typeof window.addEventListener === "function" && typeof document !== "undefined";
function watchActivity() {
  if (watchingActivity || !livePage()) return;
  watchingActivity = true;
  const mark = () => {
    lastActivity = performance.now();
  };
  const input = (e: Event) => {
    if (e.type === "pointermove" && !(e as PointerEvent).buttons) return;
    lastInput = lastActivity = performance.now();
  };
  // Watched from now: what happened before is not known to have been quiet.
  mark();
  lastInput = lastActivity;
  for (const ev of ["wheel", "keydown", "pointerdown", "pointermove", "touchmove"]) {
    window.addEventListener(ev, input, { capture: true, passive: true });
  }
  window.addEventListener("scroll", mark, { capture: true, passive: true });
  // A reply being written changes the page all the time.
  new MutationObserver((records) => {
    if (records.some((r) => !stillHost?.contains(r.target) && !(r.target as Element).closest?.(".page-thumb"))) mark();
  }).observe(document.body, { subtree: true, childList: true, characterData: true });
}
const quietFor = (ms: number) => performance.now() - lastActivity >= ms;
const waitQuiet = async (ms: number) => {
  while (!quietFor(ms)) await new Promise((r) => setTimeout(r, 200));
};
const waitStill = async (ms: number) => {
  while (performance.now() - lastInput < ms) await new Promise((r) => setTimeout(r, 50));
};

/** A still made, and whether it shows nothing at all (a library the page
 *  builds itself with never came): such a one is not kept for next time. */
type Made = { still: string; weak: boolean };

/** Make a still of one page: null when it could not be made, "again" when it
 *  was dropped for input and is to be made later. */
function makeStill(html: string): Promise<Made | null | "again"> {
  return new Promise((resolve) => {
    if (!stillHost) {
      stillHost = document.createElement("div");
      // Laid out at the size it is pictured at, never painted.
      stillHost.style.cssText = "position:fixed;left:0;top:0;width:1024px;height:640px;visibility:hidden;pointer-events:none;contain:strict;z-index:-1;";
      stillHost.setAttribute("aria-hidden", "true");
      document.body.appendChild(stillHost);
    }
    const token = Math.random().toString(36).slice(2);
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("tabindex", "-1");
    frame.style.cssText = "width:1024px;height:640px;border:0;";
    const began = performance.now();
    let done = false;
    const finish = (v: Made | null | "again") => {
      if (done) return;
      done = true;
      window.removeEventListener("message", onMessage);
      clearInterval(watch);
      frame.remove();
      resolve(v);
    };
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { chatyStill?: string; html?: string; fail?: boolean; weak?: boolean } | null;
      if (e.source !== frame.contentWindow || !d || d.chatyStill !== token) return;
      if (d.fail) finish(null);
      else if (typeof d.html === "string") finish({ still: intoHead(d.html, STILL_STYLE), weak: !!d.weak });
    };
    window.addEventListener("message", onMessage);
    const watch = setInterval(() => {
      if (lastInput > began) finish("again");
      else if (performance.now() - began > 5000) finish(null);
    }, 50);
    frame.srcdoc = intoHead(withStorageShim(sheetsAside(html)), STILL_SCRIPT(token));
    stillHost.appendChild(frame);
  });
}

/** Stills kept across restarts (IndexedDB): a conversation opened again, or
 *  the app started again, shows its pages' pictures without running them. */
const STILL_DB = "chaty-page-stills-3";
let stillDb: Promise<IDBDatabase | null> | null = null;
function openStillDb(): Promise<IDBDatabase | null> {
  stillDb ??= new Promise((resolve) => {
    try {
      // The stills before pictures waited out a loader: a page kept as its
      // grey loading screen is made again.
      indexedDB.deleteDatabase("chaty-page-stills-2");
      const req = indexedDB.open(STILL_DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore("stills");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return stillDb;
}
/** A short key for a page's source (FNV-1a, with its length). */
function stillKey(html: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < html.length; i++) {
    h ^= html.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${html.length}:${h.toString(36)}`;
}
async function storedStill(html: string): Promise<string | null> {
  const db = await openStillDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = db.transaction("stills").objectStore("stills").get(stillKey(html));
      req.onsuccess = () => resolve(typeof req.result === "string" ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}
async function storeStill(html: string, still: string) {
  const db = await openStillDb();
  if (!db) return;
  try {
    const store = db.transaction("stills", "readwrite").objectStore("stills");
    store.put(still, stillKey(html));
    // Keep the last couple of hundred.
    const count = store.count();
    count.onsuccess = () => {
      if (count.result <= 240) return;
      const cur = store.openCursor();
      let drop = count.result - 200;
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c || drop-- <= 0) return;
        c.delete();
        c.continue();
      };
    };
  } catch {
    /* not kept, made again next time */
  }
}

const stillQueue: string[] = [];
const stillWaiters = new Map<string, ((s: string | null) => void)[]>();
let stillRunning = false;
async function pumpStills() {
  if (stillRunning) return;
  stillRunning = true;
  try {
    for (let html = stillQueue.shift(); html !== undefined; html = stillQueue.shift()) {
      let made: Made | null | "again" = "again";
      for (let tries = 0; made === "again" && tries < 20; tries++) {
        await waitStill(300);
        made = await makeStill(html);
      }
      const real = made === "again" ? null : made;
      // Not made: pictured from its source, for this session (kept on disk
      // only a real picture with something in it, so the next start tries
      // again).
      const still = real?.still ?? plainStill(html);
      if (still) {
        pageStills.set(html, still);
        if (pageStills.size > 48) pageStills.delete(pageStills.keys().next().value as string);
        if (real && !real.weak) void storeStill(html, real.still);
      }
      for (const w of stillWaiters.get(html) ?? []) w(still);
      stillWaiters.delete(html);
    }
  } finally {
    stillRunning = false;
  }
}
async function requestStill(html: string): Promise<string | null> {
  const have = pageStills.get(html);
  if (have) return have;
  const kept = await storedStill(html);
  if (kept) {
    pageStills.set(html, kept);
    return kept;
  }
  watchActivity();
  return new Promise((resolve) => {
    const waiting = stillWaiters.get(html);
    if (waiting) waiting.push(resolve);
    else {
      stillWaiters.set(html, [resolve]);
      stillQueue.push(html);
      void pumpStills();
    }
  });
}

/** Mermaid and KaTeX made ready while nothing moves: Mermaid loaded and a
 *  flowchart and a sequence diagram drawn once out of sight, a formula set
 *  out of sight so KaTeX's fonts are in. The first diagram or formula in a
 *  session used to pay for all of it — a library, each diagram kind's own
 *  code and layout, the math fonts — in long frames while its reply
 *  streamed. */
if (livePage()) {
  setTimeout(async () => {
    if (!livePage()) return;
    watchActivity();
    await waitQuiet(1500);
    try {
      const host = document.createElement("div");
      host.style.cssText = "position:fixed;left:-9999px;top:0;visibility:hidden;pointer-events:none;";
      host.setAttribute("aria-hidden", "true");
      host.innerHTML = katex.renderToString("A=\\pi r^2+\\sum_{i=1}^{n}\\frac{\\alpha_i}{\\sqrt{x}}\\int_0^1 \\mathbb{R}\\,\\mathrm{d}t", {
        displayMode: true,
        throwOnError: false,
      });
      document.body.appendChild(host);
      await document.fonts?.ready;
      host.remove();
    } catch {
      // ready enough
    }
    // With labels in Chinese and in English, a decision and a labelled link:
    // a label's text is measured on the page, and the first in a script
    // finds its font then.
    for (const warm of [
      "graph TD\n  A[读取 config] -->|是 yes| B{检查 check?}\n  B --> C((完成))",
      "sequenceDiagram\n  用户->>Chaty: 你好 hi\n  Chaty-->>用户: 好的",
    ]) {
      await waitQuiet(1500);
      await mermaidTurn(async () => {
        try {
          const mermaid = await mermaidIn(pageIsDark());
          await mermaid.render(`mmd-warm-${mermaidSeq++}`, warm);
        } catch {
          // ready enough
        }
      });
    }
  }, 4000);
}

/** Stills go on screen one at a time, each when nothing has moved for a
 *  moment, with a frame between them. */
let swapChain: Promise<void> = Promise.resolve();
function swapTurn(): Promise<void> {
  const turn = swapChain.then(async () => {
    watchActivity();
    await waitStill(200);
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
  });
  swapChain = turn.catch(() => {});
  return turn;
}

/** A page pictured small — its still, made out of sight (see above) once the
 *  card comes near the screen; until then the card's ground. */
function PageThumb({ html }: { html: string }) {
  const [still, setStill] = useState(() => pageStills.get(html) ?? null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || still) return;
    let alive = true;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting) return;
        io.disconnect();
        // Put on screen when nothing moves there, too — and one at a time:
        // a conversation scrolled back to with several pages in it put all
        // their pictures up in the same frame.
        void requestStill(html).then(async (s) => {
          await swapTurn();
          if (alive && s) setStill(s);
        });
      },
      { rootMargin: "300px" },
    );
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [html, still]);
  return (
    <div ref={box} className="page-thumb" aria-hidden="true">
      {still && <iframe sandbox="" srcDoc={still} tabIndex={-1} title="" />}
    </div>
  );
}

/** A finished page, folded: what it looks like and what it is called, in
 *  place of its first lines of code. */
function PageCard({ html, lines }: { html: string; lines: number }) {
  const { t } = useI18n();
  const title = useMemo(() => pageTitleOf(html), [html]);
  // A title too long to sit beside the picture goes under it, and then the
  // two are centred together: left alone, they hung off the card's left
  // edge. Read from the layout (flex has no selector for a wrapped line);
  // centring does not move where the line wraps, so this cannot flip back.
  const card = useRef<HTMLDivElement>(null);
  const meta = useRef<HTMLDivElement>(null);
  const [stacked, setStacked] = useState(false);
  useLayoutEffect(() => {
    const el = card.current;
    const m = meta.current;
    const thumb = el?.querySelector<HTMLElement>(".page-thumb");
    if (!el || !m || !thumb) return;
    const check = () => setStacked(m.offsetTop >= thumb.offsetTop + thumb.offsetHeight);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [title]);
  return (
    <div ref={card} className={stacked ? "page-card stacked" : "page-card"}>
      <PageThumb html={html} />
      <div ref={meta} className="page-meta">
        <span className="page-title">{title || t("pageUntitled")}</span>
        <span className="page-sub">{t("pageCardSub", { n: lines })}</span>
      </div>
    </div>
  );
}

/** The extension a block of this language is saved with. */
const LANG_EXT: Record<string, string> = {
  python: "py", py: "py", javascript: "js", js: "js", typescript: "ts", ts: "ts", tsx: "tsx", jsx: "jsx",
  html: "html", htm: "html", css: "css", scss: "scss", json: "json", rust: "rs", rs: "rs", go: "go",
  java: "java", c: "c", cpp: "cpp", "c++": "cpp", csharp: "cs", cs: "cs", swift: "swift", kotlin: "kt",
  ruby: "rb", php: "php", bash: "sh", sh: "sh", shell: "sh", zsh: "sh", powershell: "ps1", ps1: "ps1",
  sql: "sql", yaml: "yaml", yml: "yaml", toml: "toml", markdown: "md", md: "md", xml: "xml", svg: "svg",
  vue: "vue", svelte: "svelte", lua: "lua", r: "r", dart: "dart", scala: "scala", dockerfile: "Dockerfile",
  makefile: "Makefile", ini: "ini", csv: "csv", tex: "tex", latex: "tex",
};

/** A name to save a block as: a page by its title, anything else by its kind. */
function codeFileName(lang: string, text: string, html: boolean): { name: string; ext: string } {
  const ext = html ? "html" : LANG_EXT[lang] ?? "txt";
  if (ext === "Dockerfile" || ext === "Makefile") return { name: ext, ext: "" };
  const title = html ? pageTitleOf(text).replace(/[\\/:*?"<>|\n]+/g, " ").trim().slice(0, 60) : "";
  return { name: `${title || (html ? "page" : "snippet")}.${ext}`, ext };
}

/** A fenced code block with copy + (for HTML) live-preview buttons, a
 *  language label, and (optional, Settings → Chat) think-panel-style collapse
 *  for long blocks: while the block streams in it shows a small focus window
 *  pinned to the newest lines; finished blocks fold to a one-line header;
 *  clicking toggles the full code at any time. */
function CodeBlock({ children, node: _node, ...props }: ComponentPropsWithoutRef<"pre"> & { node?: unknown }) {
  const ref = useRef<HTMLPreElement>(null);
  const focusRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const [savedFile, setSavedFile] = useState(false);
  const [isHtml, setIsHtml] = useState(false);
  const [lines, setLines] = useState(0);
  // null = automatic (focus while streaming, folded when done); user clicks pin it.
  const [override, setOverride] = useState<boolean | null>(null);
  const { t } = useI18n();
  const openCanvas = useContext(CanvasOpenContext);
  const collapseEnabled = useContext(CodeCollapseContext);
  const streaming = useContext(StreamingContext);
  const fenceOpen = useContext(FenceOpen);

  const lang = codeLang(children);

  useEffect(() => {
    const raw = ref.current?.textContent ?? "";
    const text = raw.trimStart().toLowerCase();
    const sniff = text.startsWith("<!doctype") || text.startsWith("<html") || text.startsWith("<svg");
    setIsHtml(lang === "html" || lang === "htm" || (lang === "" && sniff));
    // Live line count (grows while the block streams in).
    setLines(raw ? raw.split("\n").length - (raw.endsWith("\n") ? 1 : 0) : 0);
  });

  const foldable = collapseEnabled && lines >= COLLAPSE_MIN_LINES;
  const expanded = override ?? false;
  // A page whose fence has closed folds to what it looks like — a picture of
  // it and its title — instead of its first lines of code.
  const pageMode = foldable && !expanded && isHtml && !(fenceOpen && streaming);
  // Folded blocks are never fully hidden: while the message streams they show
  // a window pinned to the NEWEST lines (focus-follow); once finished they
  // show the FIRST few lines as a preview. Clicking either expands.
  // While THIS block is being written — its fence still open — not while
  // the reply is: a block finished folds to its first lines (or its page's
  // picture) the moment its fence closes, as the reply goes on below it.
  const focusMode = foldable && !expanded && streaming && fenceOpen && override === null && !pageMode;
  // A block that grows past the fold while it streams settles into its
  // window instead of dropping into it: from the height it had to the
  // window's, the newest lines held at the bottom, the fade over the top
  // coming in with it. It went from a full screen of code to a sliver in one
  // frame, and the page under it jumped up by the difference.
  const fold = useRef<{ wasFocus: boolean; height: number; raf: number; timer: number; mode: string }>({ wasFocus: false, height: 0, raf: 0, timer: 0, mode: "" });
  const foldMode = !foldable || expanded ? "open" : pageMode ? "page" : focusMode ? "focus" : "preview";
  useLayoutEffect(() => {
    const el = focusRef.current;
    const f = fold.current;
    if (!el) return;
    if (focusMode && !f.wasFocus && f.height > 150 && !(typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches)) {
      el.style.maxHeight = `${f.height}px`;
      el.style.setProperty("--fold-in", "0");
      el.scrollTop = el.scrollHeight;
      void el.offsetHeight;
      el.classList.add("folding");
      noteShrink(520);
      el.style.maxHeight = "";
      el.style.removeProperty("--fold-in");
      cancelAnimationFrame(f.raf);
      clearTimeout(f.timer);
      const pin = () => {
        el.scrollTop = el.scrollHeight;
        f.raf = requestAnimationFrame(pin);
      };
      f.raf = requestAnimationFrame(pin);
      f.timer = window.setTimeout(() => {
        cancelAnimationFrame(f.raf);
        el.classList.remove("folding");
      }, 420);
    }
    // The reply ends and the window changes on its own: to the page's picture
    // (taller — it grows to it, the picture fading in) or to the block's
    // first lines (the same height — the head fades in where the tail was).
    // Both changed in a frame: the window jumped to a new size, or its code
    // jumped from the end to the start.
    if (f.mode === "focus" && (foldMode === "page" || foldMode === "preview") && !prefersStill()) {
      if (foldMode === "page") animateHeight(el, 140, 300);
      el.firstElementChild?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
    }
    f.mode = foldMode;
    f.wasFocus = focusMode;
    // The height to settle from, read only near the fold (a read lays the
    // page out, and every streaming block re-renders on every token).
    if (!foldable && collapseEnabled && streaming && lines >= COLLAPSE_MIN_LINES - 2) f.height = el.offsetHeight;
  });
  useEffect(() => {
    if (!focusRef.current) return;
    if (focusMode) {
      // streaming: pin the window to the newest lines
      focusRef.current.scrollTop = focusRef.current.scrollHeight;
    } else if (foldable && !expanded) {
      // finished preview: always show the HEAD of the block (the focus
      // window leaves its scroll position at the tail otherwise)
      focusRef.current.scrollTop = 0;
    }
  });

  // Mermaid diagrams render in place of the code block — drawn as far as they
  // go while the fence is still open and the reply still coming (see Mermaid).
  // A reply that ended inside the fence ended the diagram there: that is what
  // the model wrote, and it is judged as written.
  if (lang === "mermaid") {
    return <Mermaid code={codeText(children)} building={fenceOpen && streaming} />;
  }

  const copy = (e?: { stopPropagation: () => void }) => {
    e?.stopPropagation();
    const text = ref.current?.textContent ?? "";
    void copyToClipboard(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    });
  };

  const actions = (
    <div className="code-actions">
        {isHtml && openCanvas && (
          <button
            className="code-btn"
            onClick={(e) => {
              e.stopPropagation();
              openCanvas(ref.current?.textContent ?? "");
            }}
            title={t("openInCanvas")}
            type="button"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
              <rect
                x="3"
                y="4"
                width="18"
                height="16"
                rx="2"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
              />
              <path d="M3 9h18M8 4v5" fill="none" stroke="currentColor" strokeWidth="1.7" />
            </svg>
            {t("canvas")}
          </button>
        )}
        <button
          className={`code-btn icon ${savedFile ? "done" : ""}`}
          onClick={(e) => {
            e.stopPropagation();
            const text = ref.current?.textContent ?? "";
            const { name, ext } = codeFileName(lang, text, isHtml);
            void exportCodeFile(name, ext, text)
              .then((ok) => {
                if (!ok) return;
                setSavedFile(true);
                setTimeout(() => setSavedFile(false), 1400);
              })
              .catch(console.error);
          }}
          title={t("saveCodeFile")}
          aria-label={t("saveCodeFile")}
          type="button"
        >
          <Icon name={savedFile ? "check" : "download"} size={14} strokeWidth={1.8} />
        </button>
        <button
          className={`code-btn icon ${copied ? "done" : ""}`}
          onClick={copy}
          title={t("copyCode")}
          aria-label={t("copyCode")}
          type="button"
        >
          {copied ? (
            <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M5 13l4 4L19 7"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
              <rect
                x="9"
                y="9"
                width="11"
                height="11"
                rx="2"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
              />
              <path
                d="M5 15V5a2 2 0 0 1 2-2h8"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
              />
            </svg>
          )}
        </button>
    </div>
  );

  // One header for every block: the fold switch (or the language) on the
  // left, the actions on the right — where they never cover the code.
  return (
    <div className={`code-block ${foldable ? "foldable" : ""}`}>
      <div className="codeblock-head">
        {foldable ? (
          <button className="code-fold-toggle" type="button" onClick={() => smoothly(focusRef.current, () => setOverride(!expanded))}>
            <span className={`think-caret ${expanded ? "open" : ""}`}>▶</span>
            <span className="code-fold-lang">{lang || "code"}</span>
            <span className="code-fold-count">
              {lines} {t("codeLines")}
            </span>
          </button>
        ) : (
          <span className="code-lang">{lang || "text"}</span>
        )}
        {actions}
      </div>
      <div
        ref={focusRef}
        className={`code-fold-body ${foldable && !expanded ? (pageMode ? "page" : focusMode ? "focus" : "preview") : ""}`}
        onClick={foldable && !expanded ? () => smoothly(focusRef.current, () => setOverride(true)) : undefined}
      >
        {pageMode && <PageCard html={nodeText(children)} lines={lines} />}
        <pre ref={ref} {...props}>
          {children}
        </pre>
      </div>
    </div>
  );
}

/** A formula in a reply copies its LaTeX when clicked (KaTeX keeps the
 *  source beside what it draws) — what a formula is wanted for elsewhere.
 *  One listener for the page, installed once. */
if (typeof document !== "undefined" && !(globalThis as { __chatyTex?: boolean }).__chatyTex) {
  (globalThis as { __chatyTex?: boolean }).__chatyTex = true;
  document.addEventListener("click", (e) => {
    const target = e.target as Element | null;
    const k = target?.closest?.(".katex");
    if (!k || target?.closest("a, button") || window.getSelection()?.toString()) return;
    const tex = k.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
    if (!tex) return;
    void copyToClipboard(tex).then(() => {
      k.setAttribute("data-copied", lookup("formulaCopied", detectLang()));
      setTimeout(() => k.removeAttribute("data-copied"), 1300);
    });
  });
  document.addEventListener("mouseover", (e) => {
    const k = (e.target as Element | null)?.closest?.(".katex");
    if (k && !k.hasAttribute("title")) k.setAttribute("title", lookup("formulaCopyTip", detectLang()));
  });
}

/** A table in a reply, with what people do with tables to hand: copied as
 *  cells (tab-separated — it pastes into a spreadsheet as a table), or saved
 *  as CSV (with a BOM, so Excel reads its Chinese). */
function TableBlock({ node: _node, ...props }: ComponentPropsWithoutRef<"table"> & { node?: unknown }) {
  const { t } = useI18n();
  const ref = useRef<HTMLTableElement>(null);
  const [done, setDone] = useState<"" | "copy" | "csv">("");
  const flash = (what: "copy" | "csv") => {
    setDone(what);
    setTimeout(() => setDone(""), 1400);
  };
  const rows = () =>
    [...(ref.current?.rows ?? [])].map((r) => [...r.cells].map((c) => (c.innerText || c.textContent || "").replace(/\s+/g, " ").trim()));
  const copy = () => void copyToClipboard(rows().map((r) => r.join("\t")).join("\n")).then(() => flash("copy"));
  const csv = async () => {
    const cell = (c: string) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
    const text = `\ufeff${rows().map((r) => r.map(cell).join(",")).join("\r\n")}`;
    if (await exportTextFile("table.csv", text, "csv").catch(() => false)) flash("csv");
  };
  return (
    <div className="table-wrap">
      <div className="table-actions">
        <button className="code-btn" type="button" title={t("tableCopyTip")} onClick={copy}>
          {done === "copy" ? <Icon name="check" size={12} strokeWidth={2.2} /> : <Icon name="copy" size={12} strokeWidth={1.8} />}
          {t("tableCopy")}
        </button>
        <button className="code-btn" type="button" title={t("tableCsvTip")} onClick={() => void csv()}>
          {done === "csv" ? <Icon name="check" size={12} strokeWidth={2.2} /> : <Icon name="download" size={12} strokeWidth={1.8} />}
          CSV
        </button>
      </div>
      <table ref={ref} {...props} />
    </div>
  );
}

const components = { pre: CodeBlock, sup: SupRenderer, table: TableBlock } as const;

/** How far into the block being written its text has been shown (see
 *  streamFade): a word starting before this is not new. One per block. */
const FadeShown = createContext<{ upTo: number } | null>(null);

/** A span of the block being written. A word (`.sw`) fades in when it starts
 *  past what the block has shown, and then never again; its node is keyed by
 *  where it starts, so a component React hands another word gets a fresh node
 *  for it. Any other span (KaTeX's) renders as it is. */
const FadeSpan = memo(FadeSpanInner, (a, b) => {
  // react-markdown hands every element a fresh `node`; the word itself is
  // what matters. Unchanged, a word does not render again as the text grows.
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  return a.className === b.className && ra["data-o"] === rb["data-o"] && a.children === b.children && a.style === b.style;
});
function FadeSpanInner({
  node: _node,
  className,
  style,
  children,
  ...rest
}: ComponentPropsWithoutRef<"span"> & { node?: unknown }) {
  const shown = useContext(FadeShown);
  const raw = (rest as Record<string, unknown>)["data-o"];
  const at = raw == null ? -1 : Number(raw);
  const word = className === "sw" && at >= 0 && shown != null;
  const fresh = useMemo(() => word && at >= shown!.upTo, [word, at, shown]);
  const timing = useMemo(() => (fresh ? fadeTiming() : null), [fresh, at]);
  const delay = timing?.delay ?? 0;
  const length = typeof children === "string" ? children.length : 0;
  useLayoutEffect(() => {
    if (word) shown!.upTo = Math.max(shown!.upTo, at + length);
  }, [word, at, length, shown]);
  if (!word) {
    return (
      <span className={className} style={style} {...rest}>
        {children}
      </span>
    );
  }
  delete (rest as Record<string, unknown>)["data-o"];
  return (
    <span
      key={at}
      className={fresh ? (timing?.quick ? "sw quick" : "sw") : undefined}
      style={fresh && delay > 0 ? { ...style, animationDelay: `${delay}ms` } : style}
      {...rest}
    >
      {children}
    </span>
  );
}
const fadeComponents = { ...components, span: FadeSpan } as const;

/** One line of a code block still being written, as markup: re-rendered only
 *  when its markup changes — the lines above the one being written do not,
 *  so the block's DOM grows at its end instead of being rebuilt, which is
 *  what WebKit could not repaint fast enough. */
const CodeLine = memo(function CodeLine({ html, nl }: { html: string; nl: boolean }) {
  return (
    <>
      <span dangerouslySetInnerHTML={{ __html: html }} />
      {nl ? "\n" : null}
    </>
  );
});

/** The `code` of a fenced block still being written: its finished lines
 *  highlighted together — once a line while that is cheap, less often for a
 *  long page (GrowingHighlight) — and the line being typed as they leave it,
 *  so an HTML page's script and style, or a comment over several lines, are
 *  coloured as they are while they stream (see highlightLines). */
function StreamLinesCode({ className, children }: ComponentPropsWithoutRef<"code">) {
  const text = typeof children === "string" ? children : Array.isArray(children) ? children.join("") : "";
  const lang = /language-([\w+#.-]+)/.exec(className ?? "")?.[1]?.toLowerCase() ?? "";
  const { finished, typing, trailing } = splitTyping(text);
  const growing = useRef<GrowingHighlight | null>(null);
  if (growing.current?.lang !== lang) growing.current = new GrowingHighlight(lang);
  const g = growing.current;
  const done = useMemo(() => g.update(finished), [g, finished]);
  const typingHtml = useMemo(() => highlightTyping(typing, done), [typing, done]);
  return (
    <code className={`${className ?? ""} hljs`.trim()}>
      {done.lines.map((html, i) => (
        <CodeLine key={i} html={html} nl />
      ))}
      <CodeLine key={done.lines.length} html={typingHtml} nl={trailing} />
    </code>
  );
}


/** A fenced block's code in a reply that streamed here, once its fence has
 *  closed: still line by line, as it was drawn while it came in. Highlighted
 *  whole again (rehype-highlight) the moment it closed, a long page's
 *  thousands of spans were built anew in one frame — the hitch at the end of
 *  every long code reply; this way only its last line changes. Inline code
 *  (no newline at its end — a fence's code always has one) stays plain. */
function ClosedLinesCode({ node: _node, ...props }: ComponentPropsWithoutRef<"code"> & { node?: unknown }) {
  const open = useContext(FenceOpen);
  const text = typeof props.children === "string" ? props.children : "";
  // react-markdown's `node` is not an attribute: passed on, it was written
  // into the page as node="[object Object]".
  if (!open && !props.className && !text.endsWith("\n")) return <code {...props} />;
  return <StreamLinesCode {...props} />;
}
const closedLineComponents = { pre: CodeBlock, sup: SupRenderer, table: TableBlock, code: ClosedLinesCode } as const;
const fadeClosedLineComponents = { ...closedLineComponents, span: FadeSpan } as const;
// The same components while the fence is open: the same component for the
// code on both sides of its closing, so React keeps the lines it drew — a
// different one there and the whole block was taken down and built again.
const streamingComponents = closedLineComponents;
const fadeStreamingComponents = fadeClosedLineComponents;

/** The block being written, as it is shown while it comes in: a fence whose
 *  opening line is not finished waits for it (`\`\`\`mer` was a code block of
 *  the language "mer" until "mermaid" came, and a diagram's place showed an
 *  empty code box first); any other block is held back where its markdown has
 *  not yet decided what it is (streamMarkdown). */
function liveSrc(b: { src: string; openFence?: unknown }): string {
  return b.openFence ? (b.src.includes("\n") ? b.src : "") : stabilizeTail(b.src);
}

/** The fenced block being rendered is still being written (no closing fence
 *  yet): a diagram's source is not parsed until it is whole. */
const FenceOpen = createContext(false);

/** One top-level block, rendered on its own and re-rendered only when its own
 *  source changes. */
const Block = memo(function Block({
  src,
  plugins,
  openFence,
  fade,
  lineCode,
}: {
  src: string;
  plugins: unknown;
  openFence: boolean;
  /** The block being written while the reply streams: its words fade in. */
  fade?: boolean;
  /** A reply that streamed here: its code stays drawn line by line once its
   *  fence closes (see ClosedLinesCode). */
  lineCode?: boolean;
}) {
  const base = (
    openFence
      ? rehypeStreamingPlugins
      : lineCode
        ? (plugins as unknown[]).filter((p) => !(Array.isArray(p) && p[0] === rehypeHighlight))
        : plugins
  ) as unknown[];
  const shown = useRef({ upTo: 0 }).current;
  return (
    <FenceOpen.Provider value={openFence}>
    <FadeShown.Provider value={fade ? shown : null}>
    <ReactMarkdown
      remarkPlugins={remarkFor(src)}
      rehypePlugins={(fade ? [...base, rehypeStreamFade] : base) as never}
      components={
        openFence
          ? fade
            ? fadeStreamingComponents
            : streamingComponents
          : lineCode
            ? fade
              ? fadeClosedLineComponents
              : closedLineComponents
            : fade
              ? fadeComponents
              : components
      }
    >
      {src}
    </ReactMarkdown>
    </FadeShown.Provider>
    </FenceOpen.Provider>
  );
});

/** A text rendered whole, again only when it changes. Parsing is most of what
 *  a reply costs, and ReactMarkdown parses on every render: a Code session's
 *  whole history was parsed again for each key typed and each word streamed. */
const Whole = memo(function Whole({ src, plugins }: { src: string; plugins: unknown }) {
  return (
    <ReactMarkdown remarkPlugins={remarkFor(src)} rehypePlugins={plugins as never} components={components}>
      {src}
    </ReactMarkdown>
  );
});

const NO_CITES: CiteSource[] = [];

/** Markdown renderer with GFM tables, KaTeX math, and code highlighting.
 *  When `cites` is given, inline 【N】 markers become hoverable anchors.
 *
 *  `blocks`: render block by block (see mdBlocks) — for replies that stream
 *  in, where re-rendering the whole text on every frame is what stalled the
 *  page. Finished text renders identically either way. */
export function Markdown({
  children,
  cites,
  blocks,
  streaming,
}: {
  children: string;
  cites?: CiteSource[];
  blocks?: boolean;
  /** The text is still coming in: the block being written fades its words in
   *  (see streamFade). Defaults to the surrounding StreamingContext. */
  streaming?: boolean;
}) {
  const inStream = useContext(StreamingContext);
  const isStreaming = streaming ?? inStream;
  const live = isStreaming && !!blocks;
  const count = cites?.length ?? 0;
  const plugins = useMemo(
    () => (count > 0 ? [...rehypePlugins, [rehypeCites, { count }]] : rehypePlugins),
    [count],
  );
  const cache = useRef<BlockCache | undefined>(undefined);
  const parts = useMemo(() => {
    if (!blocks) return null;
    try {
      const b = mdBlocks(children, cache.current);
      cache.current = { text: children, blocks: b };
      return b;
    } catch {
      cache.current = undefined;
      return null;
    }
  }, [blocks, children]);
  return (
    <StreamingContext.Provider value={isStreaming}>
    <CitesContext.Provider value={cites ?? NO_CITES}>
      {parts ? (
        parts.map((b, i) => (
          <Block
            key={b.start}
            // The block being written, held back where its markdown has not
            // yet decided what it is (see streamMarkdown).
            src={live && i === parts.length - 1 ? liveSrc(b) : b.src}
            plugins={plugins}
            openFence={!!b.openFence}
            fade={live && i === parts.length - 1}
            lineCode
          />
        ))
      ) : (
        <Whole src={children} plugins={plugins} />
      )}
    </CitesContext.Provider>
    </StreamingContext.Provider>
  );
}
