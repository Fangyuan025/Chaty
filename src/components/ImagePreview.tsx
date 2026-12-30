import { useEffect, useRef, useState } from "react";
import { useDialogFocus, useEsc } from "../lib/focus";
import { createPortal } from "react-dom";
import { useI18n } from "../lib/i18n";
import { imageDataUrl, saveImageAs } from "../lib/ipc";
import { Icon } from "./Icon";

/** A picture on its own, over the window: whole at first, a click between
 *  that and its own size, the ones beside it in the conversation a key or a
 *  press away, and saved from the corner. Shared by the code agent's
 *  screenshots, the pictures attached to messages and the image studio's. */
export function ImagePreview({
  path,
  among = [],
  onPick,
  onClose,
}: {
  path: string;
  /** The pictures of the conversation it is in, in order. */
  among?: string[];
  onPick?: (path: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  // The picture, decoded, with its size — or "failed". It is shown once it
  // is ready: drawn as it decoded, it came in a strip at a time.
  const [img, setImg] = useState<{ path: string; src: string; w: number; h: number } | "failed" | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box);
  const [saved, setSaved] = useState("");
  /** At its own size, as the user last clicked it. */
  const [zoom, setZoom] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    setZoom(null);
    // Full-resolution (crisp) — not a downscaled thumbnail.
    imageDataUrl(path)
      .then(async (src) => {
        const el = new Image();
        el.src = src;
        try {
          await el.decode();
        } catch {
          /* drawn as it comes, then */
        }
        if (live) setImg(el.naturalWidth ? { path, src, w: el.naturalWidth, h: el.naturalHeight } : "failed");
      })
      .catch(() => live && setImg("failed"));
    return () => {
      live = false;
    };
  }, [path]);
  useEsc(onClose);

  const list = [...new Set(among)];
  const at = list.indexOf(path);
  const go = (by: number) => {
    const to = list[at + by];
    if (at >= 0 && to && onPick) onPick(to);
  };
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      goRef.current(e.key === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const save = async () => {
    try {
      const name = path.split(/[/\\]/).pop() || "screenshot.png";
      const dest = await saveImageAs(path, name);
      if (dest) setSaved(path);
    } catch (e) {
      console.error(e);
    }
  };

  // Shown whole; a click shows it at its own size, to scroll. One as long as
  // a page's screenshot starts across the window: whole, nothing in it reads.
  const shown = img && img !== "failed" ? img : null;
  const tall = !!shown && shown.h > 2.4 * shown.w;
  const fit = shown ? Math.min(1, (window.innerWidth - 152) / shown.w, (window.innerHeight - 100) / shown.h) : 1;
  const canZoom = fit < 0.95;
  const zoomed = canZoom && (zoom ?? tall);

  return createPortal(
    <div className="preview-overlay iv">
      <div className="iv-box" ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t("imagePreview")}>
        <div
          className="iv-stage"
          // Anywhere but on the picture closes it — its scrollbar aside.
          onMouseDown={(e) => {
            const el = e.currentTarget;
            const { left, top } = el.getBoundingClientRect();
            if (e.target === el && e.clientX - left < el.clientWidth && e.clientY - top < el.clientHeight) onClose();
          }}
        >
          {img === "failed" ? (
            <span className="iv-failed">{t("imagePreviewFailed")}</span>
          ) : shown ? (
            <img
              key={shown.path}
              src={shown.src}
              width={shown.w}
              height={shown.h}
              alt=""
              draggable={false}
              className={`${canZoom ? "can-zoom" : ""}${zoomed ? " zoomed" : ""}${tall ? " tall" : ""}`}
              onClick={canZoom ? () => setZoom(!zoomed) : undefined}
            />
          ) : null}
        </div>
        <div className="iv-bar">
          {list.length > 1 && at >= 0 && (
            <span className="iv-count">
              {at + 1} / {list.length}
            </span>
          )}
          <button className="iv-btn" onClick={() => void save()}>
            <Icon name="download" size={14} strokeWidth={1.9} />
            {saved === path ? t("cmSaved") : t("cmSaveImage")}
          </button>
          <button className="iv-btn icon" onClick={onClose} title={t("closePreview")} aria-label={t("closePreview")}>
            <Icon name="x" size={14} strokeWidth={2.1} />
          </button>
        </div>
        {at > 0 && onPick && (
          <button className="iv-nav prev" onClick={() => go(-1)} title={t("ivPrev")} aria-label={t("ivPrev")}>
            <Icon name="chevron-left" size={17} strokeWidth={2} />
          </button>
        )}
        {at >= 0 && at < list.length - 1 && onPick && (
          <button className="iv-nav next" onClick={() => go(1)} title={t("ivNext")} aria-label={t("ivNext")}>
            <Icon name="chevron-right" size={17} strokeWidth={2} />
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}
