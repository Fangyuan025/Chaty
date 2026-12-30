import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { dialogOpen, toComposer, useEsc } from "../lib/focus";
import { keepInWindow } from "../lib/keepInWindow";
import { Icon } from "./Icon";

export interface BarOption<K extends string> {
  key: K;
  label: string;
  desc?: string;
  badge?: string;
  /** Shown, and not to be had: its `desc` says why. */
  fixed?: boolean;
}

/** One setting of the next message in the message box's bar, folded to the
 *  value in force; pressed, a menu of all of them, picked with the pointer, by number,
 *  or with the arrows and Enter. */
export function BarPicker<K extends string>({ title, hint, icon, options, value, onPick, warn, disabled, wide, openKey }: {
  title: string;
  hint: string;
  icon: ReactNode;
  options: BarOption<K>[];
  value: K;
  onPick: (k: K) => void;
  /** The value in force is one to be careful with. */
  warn?: boolean;
  disabled?: boolean;
  /** Options with a sentence to each. */
  wide?: boolean;
  /** Opens it from the keyboard. */
  openKey?: (e: KeyboardEvent) => boolean;
}) {
  const [open, setOpen] = useState(false);
  /** Where the arrows are; -1 until one is pressed. */
  const [at, setAt] = useState(-1);
  const root = useRef<HTMLDivElement | null>(null);
  const close = useCallback(() => setOpen(false), []);
  useEsc(close, open);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  useEffect(() => {
    if (!open) setAt(-1);
  }, [open]);

  const pick = (o: BarOption<K> | undefined) => {
    if (!o || o.fixed) return;
    onPick(o.key);
    setOpen(false);
    toComposer();
  };
  const now = options.findIndex((o) => o.key === value);
  const latest = useRef({ options, at, now, pick, openKey, disabled });
  latest.current = { options, at, now, pick, openKey, disabled };

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.keyCode === 229) return;
      const l = latest.current;
      const n = Number(e.key);
      const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      if (step) {
        let i = l.at < 0 ? l.now : l.at;
        do i = (i + step + l.options.length) % l.options.length;
        while (l.options[i].fixed);
        setAt(i);
      } else if (e.key === "Enter" || e.key === " ") {
        if (l.at >= 0) l.pick(l.options[l.at]);
        else setOpen(false);
      } else if (n >= 1 && n <= l.options.length) l.pick(l.options[n - 1]);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener("mousedown", onDoc);
    // Capture: these keys belong to the menu while it is open, not to the
    // input under it.
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const hasKey = !!openKey;
  useEffect(() => {
    if (!hasKey) return;
    const onKey = (e: KeyboardEvent) => {
      const l = latest.current;
      if (e.isComposing || e.repeat || !l.openKey?.(e) || l.disabled || dialogOpen() || !root.current?.offsetParent) return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasKey]);

  const label = options[now]?.label ?? "";
  return (
    <div className="cm-pick" ref={root}>
      <button
        type="button"
        className={`cm-pick-trigger${warn ? " warn" : ""}${open ? " open" : ""}`}
        title={hint}
        aria-label={`${title}: ${label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        {icon}
        <span className="cm-pick-label">{label}</span>
        <Icon name="chevron-down" size={11} strokeWidth={2} className="cm-pick-caret" />
      </button>
      {open && (
        <div className={`cm-pick-menu${wide ? " wide" : ""}`} role="menu" aria-label={title} ref={keepInWindow}>
          <div className="cm-pick-title">{title}</div>
          {options.map((o, i) => (
            <button
              type="button"
              key={o.key}
              role="menuitemradio"
              aria-checked={i === now}
              aria-disabled={o.fixed || undefined}
              className={`cm-pick-opt${i === now ? " active" : ""}${i === at ? " at" : ""}${o.fixed ? " fixed" : ""}`}
              onClick={() => pick(o)}
            >
              <span className="cm-pick-text">
                <span className="cm-pick-name">
                  {o.label}
                  {o.badge && <span className="cm-pick-badge">{o.badge}</span>}
                </span>
                {o.desc && <span className="cm-pick-desc">{o.desc}</span>}
              </span>
              <span className="cm-pick-side">
                {i === now && <Icon name="check" size={13} strokeWidth={2.2} />}
                <span className="cm-pick-num">{i + 1}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
