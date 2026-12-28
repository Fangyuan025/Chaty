import { useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../lib/i18n";
import { imeEnter } from "../lib/ime";
import { givesBack } from "../lib/focus";
import { watchContentHeight } from "../lib/autoGrow";

/** A sent message, to be changed and sent again. As tall as its text, with
 *  the caret after it: it was two lines and a half for any paragraph, open at
 *  its first word, where what one typed went. */
export function EditBox({ text, modEnter, busy, onSend, onCancel }: {
  text: string;
  /** Sent with ⌘/Ctrl Enter, as the message box is set to. */
  modEnter: boolean;
  /** Nothing can be sent now; what is typed stays. */
  busy: boolean;
  onSend: (text: string) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(text);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (!field.current || !box.current) return;
    return watchContentHeight(field.current, box.current, Math.max(120, Math.min(440, window.innerHeight * 0.45)));
  }, [draft]);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
    el.scrollTop = el.scrollHeight;
    box.current?.scrollIntoView({ block: "nearest" });
    return givesBack(el) ?? undefined;
  }, []);
  return (
    <div className="edit-box" ref={box}>
      <textarea
        ref={field}
        value={draft}
        rows={1}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          // Sent the way the composer sends: with "⌘ Enter" chosen, a plain
          // Enter here is a new line too.
          if (e.key === "Enter" && !imeEnter(e) && (modEnter ? e.metaKey || e.ctrlKey : !e.shiftKey)) {
            e.preventDefault();
            onSend(draft);
          } else if (e.key === "Escape") {
            onCancel();
          }
        }}
      />
      {/* A press on one leaves the keyboard in the field till it goes. */}
      <div className="edit-actions" onMouseDown={(e) => e.preventDefault()}>
        <button className="msg-action" onClick={onCancel}>
          {t("cancel")}
        </button>
        <button className="msg-action primary" onClick={() => onSend(draft)} disabled={busy || !draft.trim()}>
          {t("saveEdit")}
        </button>
      </div>
    </div>
  );
}
