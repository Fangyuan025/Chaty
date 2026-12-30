import { useCallback, useEffect, useRef } from "react";
import { useEsc } from "../lib/focus";
import { keepInWindow } from "../lib/keepInWindow";

/** What a studio's setting opens, over its button; a press anywhere but on
 *  the two closes it, and so does Escape. */
export function Pop({ open, onClose, children, className }: { open: boolean; onClose: () => void; children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const placed = useCallback((el: HTMLDivElement | null) => {
    ref.current = el;
    keepInWindow(el);
  }, []);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.parentElement?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open, onClose]);
  useEsc(onClose, open);
  if (!open) return null;
  return (
    <div ref={placed} className={`is-pop ${className ?? ""}`}>
      {children}
    </div>
  );
}
