import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { useDialogFocus, useEsc } from "../lib/focus";
import { BusyNote } from "./BusyNote";
import { createPortal } from "react-dom";
import { open } from "../lib/dialog";
import { useI18n } from "../lib/i18n";
import { fmtTime } from "../lib/eta";
import { kbFetchModel, kbSeen, kbState, kbStop, kbTakeIn, useKbState } from "../lib/kbRun";
import { IconKb, IconDoc, IconMic, IconResearch } from "./icons";
import { useConfirm } from "./ConfirmModal";
import {
  ragCancelDownload,
  ragClearAll,
  ragListDocuments,
  ragListSupportedFiles,
  ragRemoveDocument,
  ragSetDocEnabled,
  ragStatus,
  type RagDoc,
  type RagStatus,
} from "../lib/ipc";
import { Icon } from "./Icon";
import { DOC_EXTS } from "../lib/docTypes";

// Mirrors SUPPORTED_EXTS in src-tauri/src/rag.rs — documents, images, and a
// broad set of text/code/markup/config files.

/** Local knowledge-base manager: embedding model, documents, indexing. */
export function KnowledgePanel({
  onClose,
  onPodcast,
  onReport,
  captionImages = true,
  held = null,
  loading = false,
  dropRef,
}: {
  onClose: () => void;
  /** The model is at work elsewhere (a Code turn): a report or a podcast is
   *  made by it and waits. Documents can be added; their pictures are looked
   *  at when it is free. */
  held?: string | null;
  /** A model is being loaded: whether pictures can be seen is not known. */
  loading?: boolean;
  onPodcast?: () => void;
  /** `docs`: which documents the report would be on. */
  onReport?: (docs: string) => void;
  /** Settings → Chat → describe images inside documents. */
  captionImages?: boolean;
  /** Where the window sends files dropped on it while the panel is open. */
  dropRef?: MutableRefObject<((paths: string[]) => void) | null>;
}) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box);
  useEsc(onClose);
  const confirm = useConfirm();
  const [status, setStatus] = useState<RagStatus | null>(null);
  const [docs, setDocs] = useState<RagDoc[]>([]);
  const kb = useKbState();
  const { taking, took, model: dl } = kb;
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const [error, setError] = useState("");

  const refresh = () => {
    ragStatus().then(setStatus).catch(() => {});
    ragListDocuments().then(setDocs).catch(() => {});
  };
  useEffect(refresh, [kb.changed]);
  useEffect(() => kbSeen, []);

  /** Take in what was picked. */
  function takeIn(paths: string[], root?: string) {
    // A file dialog stays open as long as it likes.
    if (!loadingRef.current) void kbTakeIn(paths, captionImages, root);
  }

  /** Files and folders dropped on the window while the panel is open. They
   *  went to the chat's input behind it, as an attachment, out of sight. */
  async function dropIn(paths: string[]) {
    setError("");
    if (!kbState().taking) kbSeen();
    if (!ready) return setError(t("kbDropWait"));
    if (loadingRef.current) return;
    const files: string[] = [];
    const folders: { dir: string; files: string[] }[] = [];
    const refused: string[] = [];
    for (const path of paths) {
      const base = path.split(/[/\\]/).pop() ?? path;
      const ext = base.includes(".") ? base.split(".").pop()!.toLowerCase() : "";
      if (ext && DOC_EXTS.includes(ext)) {
        files.push(path);
        continue;
      }
      // A folder, read as the folder import reads one; anything else is
      // named back.
      const inside = await ragListSupportedFiles(path).catch(() => null);
      if (inside) folders.push({ dir: path, files: inside });
      else refused.push(base);
    }
    const many = folders.reduce((n, f) => n + f.files.length, 0);
    if (
      many > 20 &&
      !(await confirm({
        title: t("kbAddFolder"),
        message: t("kbFolderConfirm", { n: many }),
        confirmLabel: t("kbFolderConfirmGo"),
      }))
    ) {
      folders.length = 0;
    }
    takeIn(files);
    for (const f of folders) takeIn(f.files, f.dir);
    if (refused.length) setError(t("kbDropUnsupported", { names: refused.join(t("listSep")) }));
    else if (!files.length && folders.length && !many) setError(t("kbFolderEmpty"));
  }
  const dropInRef = useRef(dropIn);
  dropInRef.current = dropIn;
  useEffect(() => {
    if (!dropRef) return;
    dropRef.current = (paths) => void dropInRef.current(paths);
    return () => {
      dropRef.current = null;
    };
  }, [dropRef]);

  async function addDocuments() {
    setError("");
    const picked = await open({
      multiple: true,
      filters: [{ name: t("docFilter"), extensions: DOC_EXTS }],
    });
    const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
    takeIn(paths);
  }

  /** Pick a folder and ingest every supported file inside it (and its
   *  subdirectories). Confirms first when a lot of files are found. */
  async function addFolder() {
    setError("");
    const dir = await open({ directory: true });
    if (!dir || Array.isArray(dir)) return;
    let files: string[];
    try {
      files = await ragListSupportedFiles(dir);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    if (files.length === 0) {
      setError(t("kbFolderEmpty"));
      return;
    }
    if (
      files.length > 20 &&
      !(await confirm({
        title: t("kbAddFolder"),
        message: t("kbFolderConfirm", { n: files.length }),
        confirmLabel: t("kbFolderConfirmGo"),
      }))
    ) {
      return;
    }
    takeIn(files, dir);
  }

  async function clearAll() {
    if (
      !(await confirm({
        title: t("kbClear"),
        message: t("kbClearConfirm"),
        confirmLabel: t("kbClear"),
        danger: true,
      }))
    ) {
      return;
    }
    try {
      await ragClearAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    refresh();
  }

  const ready = status?.modelReady ?? false;

  return createPortal(
    <div className="preview-overlay" onMouseDown={onClose}>
      <div className="setup-modal" ref={box} tabIndex={-1} onMouseDown={(e) => e.stopPropagation()}>
        <div className="setup-head">
          <div>
            <div className="setup-title"><IconKb size={18} /> {t("kbTitle")}</div>
            <div className="setup-hw">
              {status
                ? `${status.docs} ${t("kbDocs")} · ${status.chunks} ${t("kbChunks")}`
                : "…"}
            </div>
          </div>
          <button className="preview-close" onClick={onClose} title={t("close")} aria-label={t("close")}>
            <Icon name="x" size={12} strokeWidth={2.2} />
          </button>
        </div>

        {!ready ? (
          <div className="kb-setup">
            <p className="kb-note">{t("kbModelNote")}</p>
            {dl ? (
              <div className="setup-progress-row">
                <div className="setup-progress">
                  <div className="setup-progress-fill" style={{ width: `${dl.pct}%` }} />
                  <span>
                    {dl.pct}%{dl.waiting ? ` · ${t("dlWaiting")}` : ""}{dl.eta !== null ? ` · ${t("etaLeft")} ~${fmtTime(dl.eta)}` : ""}
                  </span>
                </div>
                <button
                  className="dl-cancel"
                  title={t("cancel")}
                  onClick={() => void ragCancelDownload().catch(() => {})}
                >
                  <Icon name="x" size={12} strokeWidth={2.2} />
                </button>
              </div>
            ) : (
              <button className="setup-dl ready" onClick={() => {
                setError("");
                void kbFetchModel();
              }}>
                {t("kbDownloadModel")}
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="kb-list">
              {docs.length === 0 ? (
                <div className="model-menu-empty">{t("kbEmpty")}</div>
              ) : (
                docs.map((d) => (
                  <div key={d.id} className={`kb-doc ${d.enabled ? "" : "off"}`}>
                    <label className="kb-doc-scope" title={t("kbScopeTip")}>
                      <input
                        type="checkbox"
                        checked={d.enabled}
                        onChange={(e) => {
                          const enabled = e.target.checked;
                          setDocs((cur) =>
                            cur.map((x) => (x.id === d.id ? { ...x, enabled } : x)),
                          );
                          void ragSetDocEnabled(d.id, enabled).catch(() => refresh());
                        }}
                      />
                      <span className="kb-doc-name">
                        <IconDoc size={13} style={{ marginRight: 5 }} />
                        {d.name}
                      </span>
                    </label>
                    <span className="kb-doc-meta">
                      {d.chunks} {t("kbChunks")}
                    </span>
                    <button
                      className="kb-doc-del"
                      title={t("kbRemove")}
                      onClick={() => {
                        void ragRemoveDocument(d.id).then(refresh);
                      }}
                    >
                      <Icon name="x" size={12} strokeWidth={2.2} />
                    </button>
                  </div>
                ))
              )}
            </div>
            {docs.length > 0 && (
              <div className="kb-scope-row">
                <span className="kb-scope-hint">{t("kbScopeHint")}</span>
                {!taking && (
                  <button className="kb-clear" onClick={() => void clearAll()}>
                    {t("kbClear")}
                  </button>
                )}
              </div>
            )}
            <div className="kb-foot-actions">
              {held && (docs.length > 0 || loading) && <BusyNote text={held} />}
              {taking ? (
                <div className="setup-progress-row">
                  <div className="setup-progress">
                    <div className="setup-progress-fill" style={{ width: `${taking.pct}%` }} />
                    <span className="kb-taking">
                      {taking.stopping ? `${t("kbStopping")} ` : taking.waiting ? "" : `${t("kbIndexing")} `}
                      {taking.of > 1 ? `${taking.at}/${taking.of} · ` : ""}
                      {taking.name}
                      {taking.waiting && !taking.stopping ? ` · ${t("kbWaiting")}` : ""}
                    </span>
                  </div>
                  <button className="dl-cancel" title={t("kbStop")} aria-label={t("kbStop")} disabled={taking.stopping} onClick={kbStop}>
                    <Icon name="x" size={12} strokeWidth={2.2} />
                  </button>
                </div>
              ) : (
                <>
                  {/* What goes in on the left, what is made of it on the right. */}
                  <div className="kb-acts">
                    <button className="setup-dl" onClick={() => void addDocuments()} disabled={loading}>
                      <Icon name="plus" size={14} strokeWidth={1.8} /> {t("kbAdd")}
                    </button>
                    <button className="setup-dl" onClick={() => void addFolder()} disabled={loading}>
                      <Icon name="folder" size={14} strokeWidth={1.7} /> {t("kbAddFolder")}
                    </button>
                  </div>
                  {docs.length > 0 && (onReport || onPodcast) && (
                    <div className="kb-acts">
                      {onReport && (
                        <button className="setup-dl kb-report" onClick={() => onReport(docs.filter((d) => d.enabled).map((d) => d.id).join())} disabled={!!held}>
                          <IconResearch size={14} /> {t("kbReport")}
                        </button>
                      )}
                      {onPodcast && (
                        <button className="setup-dl kb-podcast" onClick={onPodcast} disabled={!!held}>
                          <IconMic size={14} /> {t("kbPodcast")}
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}

        {took && !taking && (took.folder || took.left.length > 1) && (
          <div className="kb-took">
            {[
              took.added && t("kbTookIn", { n: took.added }),
              took.same && t("kbTookSame", { n: took.same }),
              took.left.length && t("kbTookLeft", { n: took.left.length }),
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
        )}
        {took && took.left.length > 0 && !taking && (
          <div className="setup-err kb-left">
            {took.left.length === 1 && !took.folder
              ? took.left[0].why.slice(0, 600)
              : took.left.slice(0, 40).map((f, i) => (
                  <div key={i}>
                    <b>{f.name}</b> {f.why.slice(0, 240)}
                  </div>
                ))}
          </div>
        )}
        {(error || kb.modelError) && <div className="setup-err">{(error || kb.modelError).slice(0, 600)}</div>}
      </div>
    </div>,
    document.body,
  );
}
