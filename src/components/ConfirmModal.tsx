import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../lib/i18n";
import { useExitTransition } from "../lib/useExit";
import { useDialogFocus, useEsc } from "../lib/focus";

export interface ConfirmOptions {
  message: string;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Style the confirm button as destructive (red). */
  danger?: boolean;
  /** A notice rather than a question: one button, nothing to decline. */
  hideCancel?: boolean;
  /** A second way to go ahead, beside the confirm button (see useChoice). */
  altLabel?: string;
}

type ConfirmFn = (opts: ConfirmOptions) => Promise<boolean>;
/** Which button: confirm, the other one, or neither (cancelled). */
export type Choice = "ok" | "alt" | null;
type ChoiceFn = (opts: ConfirmOptions & { altLabel: string }) => Promise<Choice>;

const ConfirmContext = createContext<ChoiceFn | null>(null);

/** Imperative `confirm(opts) => Promise<boolean>` backed by an in-app modal. */
export function useConfirm(): ConfirmFn {
  const fn = useContext(ConfirmContext);
  if (!fn) throw new Error("useConfirm must be used within <ConfirmProvider>");
  return useCallback((opts: ConfirmOptions) => fn(opts as ConfirmOptions & { altLabel: string }).then((v) => v === "ok"), [fn]);
}

/** The same dialog with two ways forward — `altLabel` beside the confirm
 *  button — and Escape or the backdrop for neither. */
export function useChoice(): ChoiceFn {
  const fn = useContext(ConfirmContext);
  if (!fn) throw new Error("useChoice must be used within <ConfirmProvider>");
  return fn;
}

/**
 * Provides an in-app (Chaty-styled) confirmation dialog instead of the native
 * OS dialog — `window.confirm` doesn't even render inside WKWebView, and the
 * native dialog looks out of place.
 */
export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  // One at a time, the rest in their order: a second question asked over the
  // first (a failed save, say) took its place, and whoever asked the first
  // waited for good.
  const [queue, setQueue] = useState<{ opts: ConfirmOptions; resolve: (v: Choice) => void }[]>([]);
  const front = queue[0];
  const opts = front?.opts ?? null;

  const choose = useCallback<ChoiceFn>(
    (next) => new Promise<Choice>((resolve) => setQueue((q) => [...q, { opts: next, resolve }])),
    [],
  );

  const close = useCallback(
    (value: Choice) => {
      if (!front) return;
      // Resolve immediately — only the unmount is delayed for the exit animation.
      front.resolve(value);
      setQueue((q) => (q[0] === front ? q.slice(1) : q));
    },
    [front],
  );

  const { mounted, closing } = useExitTransition(opts != null);
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box, opts != null && mounted);
  useEsc(() => close(null), opts != null);
  const lastOpts = useRef<ConfirmOptions | null>(null);
  if (opts) lastOpts.current = opts;
  const shown = opts ?? lastOpts.current;

  useEffect(() => {
    if (!opts) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        // Held down, it is the Enter that asked, on the button too.
        if (e.repeat) return;
        // On a button it is that button's: with Cancel reached by Tab, Enter
        // went through with what was being cancelled.
        if (e.target instanceof HTMLButtonElement && box.current?.contains(e.target)) e.target.click();
        else close("ok");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [opts, close]);

  return (
    <ConfirmContext.Provider value={choose}>
      {children}
      {mounted &&
        shown &&
        createPortal(
          <div
            className={`confirm-overlay ${closing ? "closing" : ""}`}
            onMouseDown={() => close(null)}
          >
            <div className="confirm-modal" ref={box} tabIndex={-1} onMouseDown={(e) => e.stopPropagation()}>
              {shown.title && <div className="confirm-title">{shown.title}</div>}
              <div className="confirm-msg">{shown.message}</div>
              <div className="confirm-actions">
                {!shown.hideCancel && (
                  <button className="confirm-cancel" onClick={() => close(null)}>
                    {shown.cancelLabel ?? t("cancel")}
                  </button>
                )}
                {shown.altLabel && (
                  <button className="confirm-cancel confirm-alt" onClick={() => close("alt")}>
                    {shown.altLabel}
                  </button>
                )}
                <button
                  className={`confirm-ok ${shown.danger ? "danger" : ""}`}
                  onClick={() => close("ok")}
                  autoFocus
                >
                  {shown.confirmLabel ?? t("confirm")}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </ConfirmContext.Provider>
  );
}
