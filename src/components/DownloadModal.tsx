import { useCallback, useEffect, useRef, useState } from "react";
import { useDialogFocus, useEsc } from "../lib/focus";
import { dlCancel, dlDismiss, useDownloads, type DlTask } from "../lib/downloads";
import { runStoreDownload, storeInstalled, storeNeedBytes, storeTaskId } from "../lib/storeDownload";
import { Exit } from "./Exit";
import { imeEnter } from "../lib/ime";
import { platform } from "@tauri-apps/plugin-os";
import { fmtTime } from "../lib/eta";
import { useI18n } from "../lib/i18n";
import { Icon } from "./Icon";
import { Select } from "./Select";
import { fmtBytes, fmtCount } from "../lib/fmt";
import { OrgAvatar } from "./VendorIcon";
import {
  hfSearch,
  hfModelDetail,
  openExternal,
  type HfModelHit,
  type HfModelDetail,
  getHardwareInfo,
  isCutShort,
  listModels,
  type ModelEntry,
  type HardwareInfo,
} from "../lib/ipc";
import { classifyCatalogueFit, estimateStoreMemory } from "../lib/storeMemory";
import { hfErrorText } from "../lib/hfError";
import { ReadmeView } from "./ReadmeView";

// MLX repos are only usable on macOS (Apple-Silicon sidecar).
const IS_MACOS = (() => {
  try {
    return platform() === "macos";
  } catch {
    return false;
  }
})();

// Sizes were formatted binary here (1<<30) while Settings divided by 1e9 —
// the same model read ~7% smaller in this screen. One shared decimal
// formatter now (lib/fmt.ts); the k/M count style rides along with it.
const fmtSize = fmtBytes;

/** How long ago `ms` (epoch) was, roughly: just now, minutes, hours, days. */
function agoFrom(ms: number, t: ReturnType<typeof useI18n>["t"]): string {
  const min = Math.max(0, Math.floor((Date.now() - ms) / 60_000));
  if (min < 1) return t("storeAgoNow");
  if (min < 60) return t("storeAgoMin", { n: String(min) });
  const h = Math.floor(min / 60);
  if (h < 24) return t("storeAgoHour", { n: String(h) });
  return t("storeAgoDay", { n: String(Math.floor(h / 24)) });
}

function daysAgo(iso: string, t: ReturnType<typeof useI18n>["t"]): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const d = Math.max(0, Math.floor((Date.now() - ms) / 86_400_000));
  if (d === 0) return t("storeToday");
  return t("storeDaysAgo", { n: String(d) });
}


/** owner/name or a pasted HF URL → repo id; null when it's just a keyword. */
function asRepoId(input: string): string | null {
  const s = input
    .trim()
    .replace(/^https?:\/\//, "")
    .replace(/^huggingface\.co\//, "")
    .replace(/\/(tree|blob)\/.*$/, "")
    .replace(/^\/+|\/+$/g, "");
  return /^[\w.-]+\/[\w.-]+$/.test(s) ? s : null;
}

/** Every download, at the top of the store: started here or from "Set up for
 *  me", going or just finished — how far, how long left, stop it; open it,
 *  load it, put it away. */
function DownloadsStrip({
  tasks,
  onOpen,
  onLoad,
}: {
  tasks: DlTask[];
  onOpen: (repo: string) => void;
  onLoad?: (path: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="dl-strip">
      <div className="dl-strip-head">{t("dlStripTitle")}</div>
      {tasks.map((x) => {
        const pct = x.total > 0 ? Math.min(100, (x.done / x.total) * 100) : 0;
        return (
          <div key={x.id} className={`dl-row is-${x.state}`}>
            <button type="button" className="dl-row-main" onClick={() => onOpen(x.repo)} title={x.repo}>
              <span className="dl-row-name">
                <span className="dl-row-title">{x.name}</span>
                <span className="dl-row-variant">{x.variant}</span>
              </span>
              <span className="dl-row-bar" aria-hidden="true">
                <span className="dl-row-fill" style={{ transform: `scaleX(${x.state === "running" ? pct / 100 : x.state === "done" ? 1 : pct / 100})` }} />
              </span>
              <span className="dl-row-sub">
                {x.state === "running" && x.waiting
                  ? `${Math.floor(pct)}% · ${t("dlWaiting")}`
                  : x.state === "running"
                  ? `${Math.floor(pct)}% · ${fmtSize(x.done)}${x.total ? ` / ${fmtSize(x.total)}` : ""}${x.eta !== null ? ` · ${t("etaLeft")} ~${fmtTime(x.eta)}` : ""}`
                  : x.state === "done"
                    ? t("dlRowDone")
                    : hfErrorText(x.error || "", t) || t("dlFailed")}
              </span>
            </button>
            {x.state === "running" ? (
              <button type="button" className="dl-row-act" title={t("cancel")} aria-label={t("cancel")} onClick={() => void dlCancel(x.id)}>
                <Icon name="x" size={11} strokeWidth={2.2} />
              </button>
            ) : (
              <>
                {x.state === "done" && x.path && onLoad && (
                  <button type="button" className="dl-row-load" onClick={() => onLoad(x.path!)}>
                    {t("dlLoad")}
                  </button>
                )}
                {x.state === "error" && x.again && (
                  <button type="button" className="dl-row-load" onClick={x.again}>
                    {t("podcastRetry")}
                  </button>
                )}
                <button type="button" className="dl-row-act" title={t("close")} aria-label={t("close")} onClick={() => dlDismiss(x.id)}>
                  <Icon name="x" size={11} strokeWidth={2.2} />
                </button>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function DownloadModal({
  onClose,
  onLoad,
  initialRepo,
  initialFile,
}: {
  onClose: () => void;
  /** Load a model a download brought in. */
  onLoad?: (path: string) => void;
  /** Pre-open this repo's detail (e.g. from a chaty:// deep link). */
  initialRepo?: string;
  /** Auto-start the quant containing this file once the detail loads. */
  initialFile?: string;
}) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box);
  useEsc(onClose);
  // -- browse state --
  const [query, setQuery] = useState("");
  const [format, setFormat] = useState<"gguf" | "mlx">("gguf");
  const [sort, setSort] = useState<"trending" | "downloads" | "likes" | "updated">("trending");
  /** Text output includes chat/coding and vision-language models. */
  const [task, setTask] = useState<"all" | "text" | "image" | "music">("all");
  const [hits, setHits] = useState<HfModelHit[]>([]);
  const [listLoading, setListLoading] = useState(false);
  /** Why the list could not be fetched, when nothing could be shown instead. */
  const [listError, setListError] = useState("");
  /** Hugging Face could not list models, and the list is a stand-in: the
   *  storefront as last fetched, or only the official music packages. */
  const [shelfNote, setShelfNote] = useState<{ error: string; cachedAt: number | null } | null>(null);
  // -- detail state --
  const [detail, setDetail] = useState<HfModelDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [quantIdx, setQuantIdx] = useState(0);
  // The Vulkan GPU selected by the backend, NOT the machine's installed RAM.
  // If the IPC fails, don't invent a GPU-fit verdict.
  const [hardware, setHardware] = useState<HardwareInfo | null>(null);
  const [hardwareChecked, setHardwareChecked] = useState(false);
  useEffect(() => {
    let live = true;
    void getHardwareInfo()
      .then((info) => { if (live) setHardware(info); })
      .catch(() => { /* unknown budget is safer than a green fit indicator */ })
      .finally(() => { if (live) setHardwareChecked(true); });
    return () => { live = false; };
  }, []);
  // -- downloads: the app's, not this window's (lib/downloads.ts) --
  const tasks = useDownloads();
  const [error, setError] = useState("");
  const seq = useRef(0);
  // What is on this computer, asked again as a download ends: a model that is
  // here is loaded, not downloaded a second time.
  const [installed, setInstalled] = useState<ModelEntry[]>([]);
  const ended = tasks.filter((x) => x.state !== "running").length;
  useEffect(() => {
    let live = true;
    void listModels().then((m) => { if (live) setInstalled(m.filter((x) => !isCutShort(x))); }).catch(() => {});
    return () => { live = false; };
  }, [ended]);

  const runSearch = useCallback(
    async (q: string, f: "gguf" | "mlx", s: typeof sort, k: "all" | "text" | "image" | "music") => {
      const my = ++seq.current;
      setListLoading(true);
      setError("");
      try {
        const found = await hfSearch(q, f, s, k);
        if (my === seq.current) {
          setHits(found.hits);
          setListError("");
          setShelfNote(found.error ? { error: found.error, cachedAt: found.cachedAt ?? null } : null);
        }
      } catch (e) {
        // Said in the list, where it happened: "no models found" there
        // read as an answer when it was a failure.
        if (my === seq.current) {
          setHits([]);
          setShelfNote(null);
          setListError(typeof e === "string" ? e : t("dlSearchFailed"));
        }
      } finally {
        if (my === seq.current) setListLoading(false);
      }
    },
    [t],
  );

  // storefront on open + debounced live search
  useEffect(() => {
    const id = setTimeout(() => void runSearch(query, format, sort, task), query ? 350 : 0);
    return () => clearTimeout(id);
  }, [query, format, sort, task, runSearch]);

  // Same sequencing as the search above: two clicks in a row can come back in
  // either order, and a late first answer used to replace the second — the
  // panel then showed one model's quants while "Get" pointed at another.
  const detailSeq = useRef(0);
  const openDetail = useCallback(
    async (repo: string, f: "gguf" | "mlx" = format) => {
      const my = ++detailSeq.current;
      setDetailLoading(true);
      setDetail(null);
      setError("");
      try {
        const d = await hfModelDetail(repo, f);
        if (my !== detailSeq.current) return null;
        setDetail(d);
        // default to a mid-size quant — the classic "Q4-ish" pick
        setQuantIdx(Math.min(Math.floor(d.quants.length / 2), d.quants.length - 1));
        return d;
      } catch (e) {
        if (my === detailSeq.current) setError(typeof e === "string" ? e : t("dlSearchFailed"));
        return null;
      } finally {
        if (my === detailSeq.current) setDetailLoading(false);
      }
    },
    [format, t],
  );

  // Something is open from the start — the model a download is running for, or
  // the first of the list — where the larger half of the window was a line
  // saying to pick one. Only the first list opens one: a search does not
  // change what is being read.
  const opened = useRef(!!initialRepo);
  useEffect(() => {
    if (opened.current || listLoading || hits.length === 0) return;
    opened.current = true;
    if (detailSeq.current > 0) return;
    void openDetail(tasks.find((x) => x.state === "running")?.repo ?? hits[0].id);
  }, [hits, listLoading, openDetail, tasks]);

  const startDownload = (d: HfModelDetail, qi: number) => void runStoreDownload(d, qi);

  // Deep link: open the repo directly; a named file selects + starts its quant.
  useEffect(() => {
    if (!initialRepo) return;
    void (async () => {
      const d = await openDetail(initialRepo, "gguf"); // backend auto-detects MLX
      if (!d) return;
      // A repo Chaty could not run once downloaded opens without starting:
      // the detail says why.
      if (d.unsupported) return;
      if (d.format === "mlx" && IS_MACOS) {
        startDownload(d, 0);
      } else if (initialFile) {
        const qi = d.quants.findIndex((q) => q.files.some((f) => f.endsWith(initialFile)));
        if (qi >= 0) {
          setQuantIdx(qi);
          startDownload(d, qi);
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialRepo, initialFile]);

  const onSearchEnter = () => {
    const repo = asRepoId(query);
    if (repo) void openDetail(repo);
  };

  const quant = detail?.quants[quantIdx];
  const needBytes = detail && quant ? storeNeedBytes(detail, quantIdx) : 0;
  // This model's download, if one runs (whichever build), and this build's,
  // if it is in.
  const running = detail ? tasks.find((x) => x.repo === detail.id && x.state === "running") : undefined;
  const thisTask = detail ? tasks.find((x) => x.id === storeTaskId(detail, quantIdx)) : undefined;
  const here = detail
    ? (storeInstalled(detail, quantIdx, installed) ?? (thisTask?.state === "done" ? (thisTask.path ?? null) : null))
    : null;
  const shownTasks = tasks.filter((x) => x.state !== "cancelled");
  // A missing hardware snapshot is genuinely unknown; do not infer
  // "CPU-only" from installed RAM when the GPU query failed.
  const memory = quant && hardware
    ? estimateStoreMemory(
        quant.size,
        needBytes,
        hardware.gpu?.vramMb,
        hardware.ramMb,
        hardware.gpuBackend,
        hardware.gpu?.kind,
        hardware.gpu?.dedicatedVramMb,
      )
    : null;
  // One plain-language hardware hint, not a diagnostics panel.
  const fitStatus = hardwareChecked
    ? classifyCatalogueFit(memory, {
        image: !!detail?.image,
        music: !!detail?.music,
        mlx: detail?.format === "mlx",
      })
    : "unknown";
  const pct = running && running.total > 0 ? Math.min(100, (running.done / running.total) * 100) : 0;

  return (
    <>
      <div className="dl-backdrop" onClick={onClose} style={{ zIndex: 90 }} />
      <div className="dl-modal store-modal" ref={box} tabIndex={-1}>
        <div className="dl-head">
          <span className="dl-title">{t("dlTitle")}</span>
          {/* Closing leaves downloads going: they are the app's, and show
              here again — and under the model chip — while they run. */}
          <button className="dl-close" onClick={onClose} title={t("close")}>
            <Icon name="x" size={12} strokeWidth={2.2} />
          </button>
        </div>

        <div className="store-body">
          {/* ---- left: search + browse ---- */}
          <div className="store-list-pane">
            <Exit ms={260} collapse>
              {shownTasks.length > 0 ? (
                <DownloadsStrip tasks={shownTasks} onOpen={(repo) => void openDetail(repo)} onLoad={onLoad} />
              ) : null}
            </Exit>
            <div className="dl-search">
              <input
                type="text"
                placeholder={t("storeSearchPh")}
                value={query}
                autoFocus
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !imeEnter(e)) onSearchEnter();
                }}
              />
            </div>
            <div className="store-filters">
              {/* The app's own menus: the OS popup looked like another program's,
                  most of all on Windows. */}
              <Select
                value={format}
                ariaLabel={t("storeFormat")}
                onChange={(v) => setFormat(v)}
                options={[
                  { value: "gguf" as const, label: "GGUF" },
                  ...(IS_MACOS && task !== "music" ? [{ value: "mlx" as const, label: "MLX" }] : []),
                ]}
              />
              <Select
                value={task}
                ariaLabel={t("storeTask")}
                onChange={(v) => { setTask(v); if (v === "music") setFormat("gguf"); }}
                options={[
                  { value: "all" as const, label: t("storeTaskAll") },
                  { value: "text" as const, label: t("storeTaskText") },
                  { value: "image" as const, label: t("storeTaskImage") },
                  { value: "music" as const, label: t("storeTaskMusic") },
                ]}
              />
              <Select
                value={sort}
                ariaLabel={t("storeSort")}
                onChange={(v) => setSort(v)}
                options={[
                  { value: "trending" as typeof sort, label: t("storeTrending") },
                  { value: "downloads" as typeof sort, label: t("storeDownloads") },
                  { value: "likes" as typeof sort, label: t("storeLikes") },
                  { value: "updated" as typeof sort, label: t("storeUpdated") },
                ]}
              />
            </div>
            <div className="store-hits">
              {listLoading ? (
                Array.from({ length: 6 }, (_, i) => (
                  <div key={i} className="store-hit store-skel" style={{ animationDelay: `${i * 60}ms` }}>
                    <span className="store-avatar skel-block" />
                    <span className="store-hit-main">
                      <span className="skel-block skel-line" style={{ width: `${70 - i * 6}%` }} />
                      <span className="skel-block skel-line thin" style={{ width: `${45 + (i % 3) * 8}%` }} />
                    </span>
                  </div>
                ))
              ) : listError ? (
                <div className="store-empty store-list-failed">
                  <div>{hfErrorText(listError, t)}</div>
                  <div className="store-list-failed-hint">{t("storePasteRepo")}</div>
                  <button type="button" className="dl-row-load" onClick={() => void runSearch(query, format, sort, task)}>
                    {t("podcastRetry")}
                  </button>
                </div>
              ) : hits.length === 0 ? (
                <div className="store-empty">{t("storeNoResults")}</div>
              ) : (
                <>
                  {shelfNote && (
                    <div className="store-stale" title={hfErrorText(shelfNote.error, t)}>
                      {shelfNote.cachedAt != null
                        ? t("storeStale", { when: agoFrom(shelfNote.cachedAt, t) })
                        : t("storeStaleOfficial")}
                    </div>
                  )}
                  {hits.map((h) => (
                    <button
                      key={h.id}
                      className={`store-hit ${detail?.id === h.id ? "active" : ""}`}
                            onClick={() => void openDetail(h.id)}
                      title={h.id}
                    >
                      <span className="store-avatar">
                        <OrgAvatar author={h.author} size={22} />
                      </span>
                      <span className="store-hit-main">
                        <span className="store-hit-name">
                          {h.name}
                          {h.vision && <span className="mm-vision">{t("visionBadge")}</span>}
                          {h.image && <span className="mm-img">{t("imageBadge")}</span>}
                          {h.music && <span className="mm-img mm-music">{t("musicBadge")}</span>}
                        </span>
                        <span className="store-hit-sub">
                          {h.author}
                          {h.paramsB ? ` · ${h.paramsB}B` : ""}
                          {/* A folder of a multi-model repo (audio.cpp's music
                              packages) has no stats of its own: name its repo. */}
                          {h.id.split("/").length > 2 ? (
                            ` · ${h.id.split("/")[1]}`
                          ) : (
                            <>
                              {" "}· ↓{fmtCount(h.downloads)}
                              {h.updatedAt ? ` · ${daysAgo(h.updatedAt, t)}` : ""}
                            </>
                          )}
                        </span>
                      </span>
                    </button>
                  ))}
                </>
              )}
            </div>
            <div className="dl-hint">{t("dlHint")}</div>
          </div>

          {/* ---- right: detail ---- */}
          <div className="store-detail-pane">
            {detailLoading ? (
              <div className="store-detail-skel">
                <span className="skel-block skel-line" style={{ width: "55%", height: 22 }} />
                <span className="skel-block skel-line" style={{ width: "35%" }} />
                <span className="skel-block" style={{ width: "100%", height: 92, borderRadius: 12 }} />
                <span className="skel-block skel-line" style={{ width: "90%" }} />
                <span className="skel-block skel-line" style={{ width: "80%" }} />
                <span className="skel-block skel-line" style={{ width: "85%" }} />
              </div>
            ) : !detail ? (
              <div className="store-empty">{t("storePickModel")}</div>
            ) : (
              <>
                <div className="store-detail-heading">
                  <div className="store-detail-title">{detail.id.split("/").pop()}</div>
                  <button
                    type="button"
                    className="store-hf-link"
                    title={t("storeOpenHf")}
                    aria-label={t("storeOpenHf")}
                    onClick={() => {
                      void openExternal(`https://huggingface.co/${detail.repo || detail.id}`).catch((e) =>
                        setError(String(e)),
                      );
                    }}
                  >
                    <Icon name="external-link" size={16} />
                  </button>
                </div>
                <div className="store-detail-author">
                  <OrgAvatar author={detail.id.split("/")[0]} size={15} /> {detail.id.split("/")[0]}
                </div>
                <div className="store-badges">
                  {detail.paramsB ? <span className="store-badge">{detail.paramsB}B</span> : null}
                  {detail.arch ? <span className="store-badge">{detail.arch}</span> : null}
                  <span className="store-badge store-badge-fmt">{detail.format.toUpperCase()}</span>
                  {detail.vision && (
                    <span className="store-badge store-badge-vision">{t("visionBadge")}</span>
                  )}
                  {detail.image && <span className="store-badge store-badge-image">{t("imageBadge")}</span>}
                  {detail.music && (
                    <span className="store-badge store-badge-image store-badge-music">
                      {t("musicBadge")}
                      {detail.musicFamily ? ` · ${detail.musicFamily}` : ""}
                    </span>
                  )}
                </div>

                <div className="store-dl-box">
                  <div className="store-quant-row">
                    <Select
                      value={quantIdx}
                      disabled={!!running || detail.quants.length <= 1}
                      ariaLabel={t("storeQuant")}
                      onChange={(v) => setQuantIdx(v)}
                      options={detail.quants.map((q, i) => ({
                        value: i,
                        label: `${q.label} · ${fmtSize(q.size)}${storeInstalled(detail, i, installed) ? ` · ${t("dlRowDone")}` : ""}`,
                      }))}
                    />
                    {running ? (
                      <button className="dl-cancel" title={t("cancel")} onClick={() => void dlCancel(running.id)}>
                        <Icon name="x" size={12} strokeWidth={2.2} />
                      </button>
                    ) : here && onLoad ? (
                      <>
                        <button className="dl-get store-get" onClick={() => onLoad(here)}>
                          {t("setupLoad")}
                        </button>
                        {!detail.unsupported && (
                          <button className="dl-cancel store-anew" title={t("dlAnew")} aria-label={t("dlAnew")} onClick={() => startDownload(detail, quantIdx)}>
                            <Icon name="refresh" size={13} />
                          </button>
                        )}
                      </>
                    ) : (
                      <button
                        className="dl-get store-get"
                        onClick={() => startDownload(detail, quantIdx)}
                        disabled={(detail.format === "mlx" && !IS_MACOS) || !!detail.unsupported}
                      >
                        {t("dlGet")} {quant ? fmtSize(needBytes) : ""}
                      </button>
                    )}
                  </div>
                  {running && (
                    <div className="dl-progress store-progress">
                      <div className="dl-bar">
                        <div className="dl-bar-fill" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="dl-pct">
                        {fmtSize(running.done)}
                        {running.total ? ` / ${fmtSize(running.total)}` : ""}
                        {running.waiting ? ` · ${t("dlWaiting")}` : ""}
                        {running.eta !== null ? ` · ${t("etaLeft")} ~${fmtTime(running.eta)}` : ""}
                      </span>
                    </div>
                  )}
                  {!running && thisTask?.state === "error" && (
                    <div className="dl-error">{hfErrorText(thisTask.error || "", t) || t("dlFailed")}</div>
                  )}
                  <div
                    className={`store-fit ${!detail.unsupported &&
                      (fitStatus === "gpu" || fitStatus === "ram" || fitStatus === "cpuOnly") ? "ok" : "warn"}`}
                    title={t("storeFitCaveat")}
                  >
                    {detail.format === "mlx" && !IS_MACOS
                      ? t("storeMlxMacOnly")
                      : detail.unsupported
                        ? detail.unsupported
                        : !hardwareChecked
                          ? t("storeFitChecking")
                          : (fitStatus === "gpu"
                              ? t("storeFitGpu")
                              : fitStatus === "mixed"
                                ? t("storeFitMixed")
                                : fitStatus === "cpuMode"
                                  ? t("storeFitCpuMode")
                                  : fitStatus === "cpuOnly"
                                    ? t("storeFitCpuOnly")
                                    : fitStatus === "ram"
                                      ? t("storeFitRam")
                                      : fitStatus === "large"
                                        ? t("storeFitLarge")
                                        : t("storeFitUnknown")) +
                            // What comes with it — and, for an image model with
                            // no known companions, that they are to be added.
                            (detail.format === "gguf" && detail.mmproj ? ` · ${t("storeVisionIncluded")}` : "") +
                            (detail.image
                              ? ` · ${detail.format === "mlx" || ((detail.companions?.length ?? 0) > 0 && !detail.imageIncomplete) ? t("storeImageIncluded") : t("storeImageManual")}`
                              : "") +
                            (detail.music && (quant?.extra ?? 0) > 0 ? ` · ${t("storeMusicIncluded")}` : "")}
                  </div>
                </div>

                <div
                  className="store-readme"
                  onErrorCapture={(e) => {
                    // README images resolve against the HF CDN, which some
                    // networks block — hide broken images instead of showing
                    // the browser's broken-image glyph.
                    const el = e.target as HTMLElement;
                    if (el.tagName === "IMG") el.style.display = "none";
                  }}
                >
                  {detail.readme ? (
                    <ReadmeView text={detail.readme} repo={detail.repo || detail.id} />
                  ) : (
                    <div className="store-empty">{t("storeReadmeEmpty")}</div>
                  )}
                </div>
              </>
            )}
            {error && <div className="dl-error">{hfErrorText(error, t)}</div>}
          </div>
        </div>
      </div>
    </>
  );
}
