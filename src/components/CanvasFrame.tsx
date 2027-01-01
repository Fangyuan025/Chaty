// The page itself, in its sandbox. A new version takes the place of the one
// before it once it is drawn, scrolled to where that one was: it used to go
// white and begin at the top, and what had been changed had to be looked for.
import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import { useI18n } from "../lib/i18n";

interface Doc {
  key: string;
  src: string;
}

/** A page that takes long to be done loading is shown before it is. */
const PATIENCE = 900;

export function CanvasFrame({
  doc,
  dark,
  frameRef,
  scroll,
  onShown,
}: {
  doc: Doc;
  dark: boolean;
  /** The frame that is seen, for what is sent to it. */
  frameRef: MutableRefObject<HTMLIFrameElement | null>;
  /** Where the page is scrolled to. */
  scroll: MutableRefObject<{ x: number; y: number }>;
  onShown: () => void;
}) {
  const { t } = useI18n();
  const [docs, setDocs] = useState<Doc[]>([doc]);
  const els = useRef(new Map<string, HTMLIFrameElement>());
  const shown = useRef("");
  const top = docs[docs.length - 1];
  const shownRef = useRef(onShown);
  shownRef.current = onShown;

  useLayoutEffect(() => {
    setDocs((cur) => {
      if (cur[cur.length - 1].key === doc.key) return cur;
      const seen = cur.find((d) => d.key === shown.current) ?? cur[0];
      return seen.key === doc.key ? [seen] : [seen, doc];
    });
  }, [doc]);

  const show = (key: string) => {
    if (shown.current === key) return;
    const el = els.current.get(key);
    if (!el) return;
    shown.current = key;
    frameRef.current = el;
    const at = scroll.current;
    if (at.x || at.y) el.contentWindow?.postMessage({ __chatyCvScrollTo: at }, "*");
    setDocs((cur) => cur.slice(Math.max(0, cur.findIndex((d) => d.key === key))));
    shownRef.current();
  };
  useEffect(() => {
    const wait = window.setTimeout(() => show(top.key), PATIENCE);
    return () => window.clearTimeout(wait);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [top.key]);

  return (
    <div className="canvas-view" style={dark ? { background: "#161616" } : undefined}>
      {docs.map((d, i) => (
        <iframe
          key={d.key}
          ref={(el) => {
            if (el) {
              els.current.set(d.key, el);
              if (!frameRef.current) frameRef.current = el;
            } else els.current.delete(d.key);
          }}
          className={`canvas-frame${docs.length > 1 && i === docs.length - 1 ? " coming" : ""}`}
          aria-label={t("canvasTitle")}
          srcDoc={d.src}
          sandbox="allow-scripts allow-modals allow-forms allow-popups allow-pointer-lock"
          onLoad={() => show(d.key)}
        />
      ))}
    </div>
  );
}
