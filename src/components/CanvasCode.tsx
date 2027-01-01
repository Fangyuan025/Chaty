// The code of a page in the canvas, in the four ways it is seen: read, as a
// change, while the model writes it, and under the user's own hand. One row
// draws all of them — its number, the mark of a change, the line in its
// colours — on one ground and in one size, so that going from one to another
// moves and recolours nothing but what differs. (A change used to come in
// another size on another ground, with no numbers and no colours, and the
// editor without numbers.)
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref, type RefObject } from "react";
import { highlightLines } from "../lib/canvasSource";
import { fullDiffRows, type ScanRow, type ScanView } from "../lib/canvasStream";
import { foldUnchanged } from "../lib/diff";
import { useI18n } from "../lib/i18n";

/** .cvp-row's height: the live view's spacers are counted in it. */
const ROW_H = 19;
const MARK: Record<string, string> = { add: "+", del: "−" };

function Row({
  kind = "ctx",
  n,
  html,
  hot,
  onClick,
  ln,
}: {
  kind?: string;
  n?: number;
  html: string;
  hot?: boolean;
  onClick?: () => void;
  ln?: number;
}) {
  return (
    <div className={`cvp-row ${kind}${hot ? " hot" : ""}${onClick ? " cvp-line" : ""}`} data-ln={ln} onClick={onClick}>
      <span className="cvp-ln">{n === undefined ? "" : n + 1}</span>
      <span className="cvp-mark">{MARK[kind] ?? ""}</span>
      <span className="cvp-src" dangerouslySetInnerHTML={{ __html: html || " " }} />
    </div>
  );
}

/** The page's code, to read; a line pressed shows its element on the page. */
export function CodeView({
  lines,
  hot,
  onLine,
  boxRef,
}: {
  lines: string[];
  hot: number | null;
  onLine: (ln: number) => void;
  boxRef: Ref<HTMLDivElement>;
}) {
  return (
    <div className="cvp-code hljs" ref={boxRef}>
      <div className="cvp-rows">
        {lines.map((h, ln) => (
          <Row key={ln} ln={ln} n={ln} html={h} hot={ln === hot} onClick={() => onLine(ln)} />
        ))}
      </div>
    </div>
  );
}

function Gap({ rows, draw }: { rows: ScanRow[]; draw: (r: ScanRow, i: number) => React.ReactNode }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  if (open) return rows.map(draw);
  return (
    <button type="button" className="cvp-row cvp-gap" onClick={() => setOpen(true)}>
      <span className="cvp-ln">⋯</span>
      <span className="cvp-mark" />
      <span className="cvp-src">{t("cmDiffSame", { n: rows.length })}</span>
    </button>
  );
}

/** What a version changed in the one it was made from. */
export function ChangeView({ before, after }: { before: string; after: string }) {
  const rows = useMemo(() => foldUnchanged(fullDiffRows(before, after)), [before, after]);
  const old = useMemo(() => highlightLines(before), [before]);
  const now = useMemo(() => highlightLines(after), [after]);
  const draw = (r: ScanRow, i: number) => (
    <Row key={i} kind={r.kind} n={r.kind === "del" ? r.a : r.b} html={(r.kind === "del" ? old[r.a!] : now[r.b!]) ?? ""} />
  );
  return (
    <div className="cvp-code hljs">
      <div className="cvp-rows">{rows.map((r, i) => (r.kind === "gap" ? <Gap key={i} rows={r.rows} draw={draw} /> : draw(r, i)))}</div>
    </div>
  );
}

/** Lines `from` to `to` of a page that is still being written, coloured: with
 *  the tag they are inside of put before them, where the page's own beginning
 *  need not be read again for each word that comes. */
function paint(text: string, from: number, to: number): string[] {
  const all = text.split("\n");
  let inside = "";
  for (let i = 0; i < Math.min(from, all.length); i++) {
    for (const m of all[i].matchAll(/<(\/?)(style|script)\b/gi)) inside = m[1] ? "" : m[2].toLowerCase();
  }
  const part = all.slice(from, to);
  return inside ? highlightLines(`<${inside}>\n${part.join("\n")}`).slice(1) : highlightLines(part.join("\n"));
}

/** A change being written: the page with what came so far, following the line
 *  that is written until it is scrolled away. */
export function LiveView({ scan, base }: { scan: ScanView; base: string[] }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement | null>(null);
  const [follow, setFollow] = useState(true);
  // Rows out of sight are two blocks as high as they are.
  const [first, setFirst] = useState(0);
  const OVER = 140;
  useEffect(() => {
    if (follow) setFirst(Math.max(0, (scan.scanIndex ?? 0) - OVER));
  }, [scan, follow]);
  useEffect(() => {
    if (!follow || scan.scanIndex === null || !box.current) return;
    // By the height of rows: an element's own place shifts with the blocks
    // above it in the same moment, and the scroll to it landed short.
    const el = box.current;
    el.scrollTo({ top: Math.max(0, scan.scanIndex * ROW_H + 8 - el.clientHeight / 2), behavior: "smooth" });
  }, [scan, follow, first]);
  const shown = scan.rows.slice(first, first + OVER * 2);
  const bs = shown.filter((r) => r.kind === "add").map((r) => r.b!);
  const from = bs.length ? bs[0] : 0;
  const painted = useMemo(
    () => (bs.length ? paint(scan.text, from, bs[bs.length - 1] + 1) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scan, first],
  );
  const after = scan.rows.length - first - shown.length;
  return (
    <div
      className="cvp-code hljs"
      ref={box}
      onWheel={() => setFollow(false)}
      onTouchMove={() => setFollow(false)}
      onScroll={() => {
        if (follow || !box.current) return;
        const at = Math.max(0, Math.floor(box.current.scrollTop / ROW_H) - OVER);
        setFirst((w) => (Math.abs(at - w) > OVER / 2 ? at : w));
      }}
    >
      <div className="cvp-rows">
        {first > 0 && <div style={{ height: first * ROW_H }} aria-hidden="true" />}
        {shown.map((r, k) => (
          <Row
            key={first + k}
            kind={r.kind}
            n={r.kind === "add" ? r.b : r.a}
            html={(r.kind === "add" ? painted[r.b! - from] : base[r.a!]) ?? ""}
            hot={first + k === scan.scanIndex}
          />
        ))}
        {after > 0 && <div style={{ height: after * ROW_H }} aria-hidden="true" />}
        {!follow && (
          <button className="cvp-follow" onClick={() => setFollow(true)}>
            {t("canvasFollow")}
          </button>
        )}
      </div>
    </div>
  );
}

/** The few lines about the one being written, in the talk. */
export function LivePeek({ scan, base }: { scan: ScanView; base: string[] }) {
  const N = 7;
  const head = scan.scanIndex ?? 0;
  const from = Math.max(0, Math.min(head - (N - 2), scan.rows.length - N));
  const rows = scan.rows.slice(from, from + N);
  const bs = rows.filter((r) => r.kind === "add").map((r) => r.b!);
  const painted = bs.length ? paint(scan.text, bs[0], bs[bs.length - 1] + 1) : [];
  return (
    <div className="cvp-code hljs cvt-peek" style={{ height: N * ROW_H }}>
      <div className="cvp-rows">
        {rows.map((r, k) => (
          <Row key={from + k} kind={r.kind} n={r.kind === "add" ? r.b : r.a} html={(r.kind === "add" ? painted[r.b! - bs[0]] : base[r.a!]) ?? ""} hot={from + k === scan.scanIndex} />
        ))}
      </div>
    </div>
  );
}

/** Above this a page is not coloured again at each key. */
const COLOURED = 60_000;

/** The code under the user's hand: the same rows, with the text box over them,
 *  its own words invisible and its caret in the place of theirs. */
export function CodeEditor({
  value,
  onChange,
  onSave,
  boxRef,
  at: start,
}: {
  value: string;
  onChange: (v: string) => void;
  onSave: () => void;
  boxRef: RefObject<HTMLTextAreaElement | null>;
  /** The line that was pointed at as it was opened. */
  at: number | null;
}) {
  const [at, setAt] = useState(start ?? 0);
  // Opened where it was being read.
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const line = start ?? 0;
    const to = value.split("\n").slice(0, line).join("\n").length + (line ? 1 : 0);
    el.focus({ preventScroll: true });
    el.setSelectionRange(to, to);
    el.scrollTop = Math.max(0, line * ROW_H + 8 - el.clientHeight / 2);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const back = useRef<HTMLDivElement>(null);
  const caret = (el: HTMLTextAreaElement) => setAt(el.value.slice(0, el.selectionStart ?? 0).split("\n").length - 1);
  const lines = useMemo(
    () =>
      value.length <= COLOURED
        ? highlightLines(value)
        : value.split("\n").map((l) => l.replace(/&/g, "&amp;").replace(/</g, "&lt;")),
    [value],
  );
  return (
    <div className="cvp-editstack">
      <div className="cvp-code hljs cvp-edit-back" ref={back} aria-hidden="true">
        <div className="cvp-rows">
          {lines.map((h, i) => (
            <Row key={i} n={i} html={h} hot={i === at} />
          ))}
        </div>
      </div>
      {/* wrap="off": WebKit wraps a textarea's lines whatever its white-space
          says, and one long line moved all below it off their colours. */}
      <textarea
        ref={boxRef}
        className="cvp-editor"
        value={value}
        wrap="off"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(e) => {
          onChange(e.target.value);
          caret(e.currentTarget);
        }}
        onSelect={(e) => caret(e.currentTarget)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            onSave();
          } else if (e.key === "Tab" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
            // Typed, so that it can be undone.
            e.preventDefault();
            document.execCommand("insertText", false, "  ");
          }
        }}
        onScroll={(e) => {
          if (!back.current) return;
          back.current.scrollTop = e.currentTarget.scrollTop;
          back.current.scrollLeft = e.currentTarget.scrollLeft;
        }}
      />
    </div>
  );
}
