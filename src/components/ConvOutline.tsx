import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../lib/i18n";
import { Exit } from "./Exit";
import { Icon } from "./Icon";

export interface OutlineItem {
  id: string;
  /** The message's first line, as said. */
  text: string;
  /** Pictures sent with it: one with no words is named by them. */
  images: number;
  /** A part of the one above it: a report's heading. */
  part?: boolean;
}

/**
 * The conversation's title in the title bar — and, clicked, what you said in
 * it, a line each, to go back to one. A long conversation was only ever
 * scrolled through; now the question asked twenty turns up is one click away.
 * With fewer than two of your messages there is nothing to go back to: the
 * title is just the title.
 */
export function ConvOutline({
  title,
  items,
  whereAmI,
  onPick,
  keysHint,
  tip,
  head,
}: {
  title: string;
  items: OutlineItem[];
  /** The one of yours the view is at, read when the list opens. */
  whereAmI: () => string | null;
  onPick: (id: string) => void;
  /** The keys that step between them, as this computer writes them. */
  keysHint: string;
  /** What it says it opens, and over the list, where that is not what you
   *  asked. */
  tip?: string;
  head?: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const [here, setHere] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const many = items.length >= 2;

  // Closed by a click anywhere else, and when there is no longer a list.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, [open]);
  useEffect(() => {
    if (!many) setOpen(false);
  }, [many]);

  // The marked row stays in sight as the arrows move it.
  useLayoutEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-i="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, at]);

  if (!many) {
    return (
      // The whole of a long title on hover: the row cuts it short.
      <div className="tb-title" data-tauri-drag-region title={title || undefined}>
        {title}
      </div>
    );
  }

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const now = whereAmI();
    const i = Math.max(0, items.findIndex((m) => m.id === now));
    setHere(now);
    setAt(now ? i : items.length - 1);
    setOpen(true);
  };
  const pick = (i: number) => {
    const m = items[i];
    if (!m) return;
    setOpen(false);
    onPick(m.id);
  };

  return (
    <div className="tb-title-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`tb-title tb-title-btn${open ? " open" : ""}`}
        onClick={toggle}
        title={title ? `${title}\n${tip ?? t("outlineTip")}` : (tip ?? t("outlineTip"))}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="tb-title-text">{title}</span>
        <Icon name="chevron-down" size={11} strokeWidth={2} className="tb-title-caret" />
      </button>
      <Exit>
        {open && (
          <div
            className="outline-menu"
            role="listbox"
            aria-label={head ?? t("outlineHead", { n: items.length })}
            tabIndex={-1}
            ref={(el) => el?.focus({ preventScroll: true })}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const d = e.key === "ArrowDown" ? 1 : -1;
                setAt((a) => Math.min(items.length - 1, Math.max(0, a + d)));
              } else if (e.key === "Home" || e.key === "End") {
                e.preventDefault();
                setAt(e.key === "Home" ? 0 : items.length - 1);
              } else if (e.key === "Enter") {
                e.preventDefault();
                pick(at);
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
              }
            }}
          >
            <div className="outline-head">
              <span>{head ?? t("outlineHead", { n: items.length })}</span>
              <span className="outline-keys">{keysHint}</span>
            </div>
            <div className="outline-list" ref={listRef}>
              {items.map((m, i) => (
                <button
                  key={m.id}
                  type="button"
                  data-i={i}
                  role="option"
                  aria-selected={i === at}
                  className={`outline-item${i === at ? " sel" : ""}${m.id === here ? " here" : ""}${m.part ? " part" : ""}`}
                  onMouseMove={() => i !== at && setAt(i)}
                  onClick={() => pick(i)}
                >
                  <span className="outline-n">{m.part ? "" : items.slice(0, i + 1).filter((o) => !o.part).length}</span>
                  <span className="outline-text">
                    {m.text || (m.images ? t("outlineImages", { n: m.images }) : "…")}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </Exit>
    </div>
  );
}
