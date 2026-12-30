import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { MOD } from "../lib/modKey";
import { open as openDialog } from "../lib/dialog";
import { pastedFile } from "../lib/paste";

import { useI18n, type TKey } from "../lib/i18n";
import { watchContentHeight } from "../lib/autoGrow";
import { focusBoxText, useGlide } from "../lib/composerBox";
import { BeforeCommit } from "../lib/followEnd";
import { useHeightOnChange } from "../lib/smoothHeight";
import {
  imageCopy,
  openExternal,
  saveImageAs,
  type ImageItem,
  type ImageRecord,
  type ModelInfo,
} from "../lib/ipc";
import {
  ASPECTS,
  BASE_SIZES,
  engineLists,
  buildRequest,
  effective,
  etaSeconds,
  fmtDuration,
  referenceOf,
  settingsFromRequest,
  type ImageSettings,
} from "../lib/imageGen";
import type { ImageRun, ImageStudioState } from "../lib/useImageStudio";
import { Icon } from "./Icon";
import { Pop } from "./Pop";
import { Select } from "./Select";
import { ImageThumb } from "./ImageThumb";
import { UserCopy, UserText } from "./UserText";
import { useConfirm } from "./ConfirmModal";
import { JumpBottom } from "./JumpBottom";

/** Ideas for an empty canvas — written to show off what these models are
 *  good at (text in the picture, light, texture). */
/** Something to start from, and what kind of picture it is. */
type Idea = { kind: TKey; text: string };
const IDEAS_ZH: Idea[] = [
  { kind: "imgKindPhoto", text: "雨夜街角的霓虹灯招牌，写着「深夜食堂」，湿漉漉的路面倒映着灯光，电影感" },
  { kind: "imgKindPaint", text: "水彩风格的橘猫趴在洒满阳光的窗台上，旁边一盆薄荷" },
  { kind: "imgKindPoster", text: "极简主义海报：一座白色灯塔，蓝色渐变天空，大号无衬线标题 “CHATY”" },
  { kind: "imgKind3d", text: "等距视角的微缩书房，暖色台灯，木质书架，细节丰富的 3D 渲染" },
];
const IDEAS_EN: Idea[] = [
  { kind: "imgKindPhoto", text: "A neon sign that reads \"LATE NIGHT DINER\" on a rainy street corner, reflections on wet pavement, cinematic" },
  { kind: "imgKindPaint", text: "Watercolor of a ginger cat asleep on a sunny windowsill beside a pot of mint" },
  { kind: "imgKindPoster", text: "Minimalist poster: a white lighthouse under a blue gradient sky, large sans-serif title \"CHATY\"" },
  { kind: "imgKind3d", text: "Isometric miniature study room, warm desk lamp, wooden bookshelves, detailed 3D render" },
];

const STAGE_KEY: Record<string, TKey> = {
  encode: "imgStageEncode",
  weights: "imgStageWeights",
  sample: "imgStageSample",
  decode: "imgStageDecode",
};

/** How full a slider is, for the track's fill (the app's slider style). */
function fill(v: number, min: number, max: number): React.CSSProperties {
  const pct = max > min ? ((v - min) / (max - min)) * 100 : 0;
  return { ["--fill" as string]: `${Math.max(0, Math.min(100, pct))}%` };
}

function basename(p: string): string {
  return p.split(/[/\\]/).pop() || p;
}
function dirname(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : p;
}

/** One finished picture with its hover actions. */
function Picture({
  item,
  onPreview,
  onUseAsRef,
  edits,
  onReuseSeed,
  notify,
  big,
}: {
  item: ImageItem;
  onPreview: (p: string) => void;
  /** Start the next round from this picture. */
  onUseAsRef?: (p: string) => void;
  /** The model edits pictures: "edit this further" rather than "start from". */
  edits: boolean;
  onReuseSeed: (seed: number) => void;
  notify: (kind: "warn" | "error", text: string) => void;
  big: boolean;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  return (
    <div
      className={`is-pic ${big ? "big" : ""}`}
      style={{ aspectRatio: `${item.width} / ${item.height}`, ["--ar" as string]: item.width / Math.max(1, item.height) }}
    >
      <ImageThumb path={item.path} size={4096} onOpen={() => onPreview(item.path)} className="is-pic-img" />
      <div className="is-pic-bar">
        <span className="is-pic-meta">
          {item.width}×{item.height} · {t("imgSeed")} {item.seed}
        </span>
        <span className="is-pic-actions">
          <button title={t("imgActZoom")} onClick={() => onPreview(item.path)}>
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
            </svg>
          </button>
          <button
            title={t("imgActSave")}
            onClick={() => void saveImageAs(item.path, basename(item.path)).catch((e) => notify("error", String(e)))}
          >
            <Icon name="download" size={14} />
          </button>
          <button
            title={copied ? t("imgCopied") : t("imgActCopy")}
            onClick={() =>
              void imageCopy(item.path)
                .then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1400);
                })
                .catch((e) => notify("error", String(e)))
            }
          >
            {copied ? (
              <Icon name="check" size={14} strokeWidth={2.2} />
            ) : (
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <rect x="9" y="9" width="11" height="11" rx="2" />
                <path d="M5 15V5a2 2 0 0 1 2-2h8" strokeLinecap="round" />
              </svg>
            )}
          </button>
          <button title={t("imgActReveal")} onClick={() => void openExternal(dirname(item.path)).catch(console.error)}>
            <Icon name="folder" size={14} />
          </button>
          {onUseAsRef && (
            <button title={edits ? t("imgActEdit") : t("imgActUseRef")} onClick={() => onUseAsRef(item.path)}>
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <path d="M21 15l-5-5L5 21" />
              </svg>
            </button>
          )}
          <button title={t("imgActReuseSeed")} onClick={() => onReuseSeed(item.seed)}>
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="4" y="4" width="16" height="16" rx="3" />
              <circle cx="9" cy="9" r="1" fill="currentColor" />
              <circle cx="15" cy="15" r="1" fill="currentColor" />
            </svg>
          </button>
        </span>
      </div>
    </div>
  );
}

function PictureGrid({ items, ...rest }: { items: ImageItem[] } & Omit<Parameters<typeof Picture>[0], "item" | "big">) {
  return (
    <div className={`is-grid n${Math.min(items.length, 4)}`}>
      {items.map((it) => (
        <Picture key={it.path} item={it} big={items.length === 1} {...rest} />
      ))}
    </div>
  );
}

/** The chips under a generation: what it ran with. */
function ParamChips({ rec }: { rec: ImageRecord }) {
  const { t } = useI18n();
  const p = rec.params;
  const seeds = rec.images.map((i) => i.seed);
  const chips = [
    p.width && p.height ? `${p.width}×${p.height}` : null,
    p.steps ? (p.steps === 1 ? t("imgStepOne") : t("imgStepsN", { n: p.steps })) : null,
    p.cfgScale != null ? `CFG ${p.cfgScale}` : null,
    p.sampler || null,
    seeds.length ? `${t("imgSeed")} ${seeds.length > 1 ? `${seeds[0]}…${seeds[seeds.length - 1]}` : seeds[0]}` : null,
    p.accel === "balanced" || p.accel === "fast" ? t("imgAccelChip", { level: t(p.accel === "fast" ? "imgAccelFast" : "imgAccelBalanced") }) : null,
    rec.elapsedMs ? fmtDuration(rec.elapsedMs) : null,
    rec.model || null,
  ].filter(Boolean) as string[];
  return (
    <div className="is-chips">
      {chips.map((c) => (
        <span key={c} className="is-chip">
          {c}
        </span>
      ))}
    </div>
  );
}

/** The generation being drawn: percentage, phase, live preview. */
function RunView({ run, onStopAfter }: { run: ImageRun; onStopAfter: () => void }) {
  const { t } = useI18n();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);
  const g = run.gen;
  const pct = Math.round(run.pct);
  const eta = etaSeconds(g);
  const req = run.request;
  const stage = t(STAGE_KEY[g.stage] ?? "imgStageEncode");
  const detail: string[] = [];
  if (g.count > 1) detail.push(t("imgPicN", { i: Math.min(g.index + 1, g.count), n: g.count }));
  if ((g.stage === "sample" || g.stage === "decode" || g.stage === "weights") && g.steps > 0)
    detail.push(g.stage === "weights" ? `${Math.round((g.step / g.steps) * 100)}%` : `${g.step}/${g.steps}`);
  if (g.stage === "sample" && g.secsPerStep > 0)
    detail.push(g.secsPerStep >= 1 ? `${g.secsPerStep.toFixed(1)} ${t("imgSecPerStep")}` : `${(1 / g.secsPerStep).toFixed(1)} ${t("imgStepPerSec")}`);
  detail.push(t("imgElapsed", { t: fmtDuration(now - run.startedAt) }));
  if (eta != null) detail.push(t("imgEta", { t: fmtDuration(eta * 1000) }));
  // What the caches saved: the prompt read once for all the rounds that
  // repeat it, and denoising steps reused.
  if (run.cache.encode) detail.push(t("imgCacheEncode"));
  if (run.cache.skipped > 0) detail.push(t("imgCacheSteps", { n: run.cache.skipped, total: run.cache.total }));

  return (
    <div className="is-run">
      <div
        className="is-run-stage"
        style={{ aspectRatio: `${req.width} / ${req.height}`, ["--ar" as string]: req.width / Math.max(1, req.height) }}
      >
        {run.preview ? <img className="is-run-preview" src={run.preview} alt="" /> : <div className="is-run-ph" />}
        <div className="is-run-pct">
          <span className="is-run-num">{pct}</span>
          <span className="is-run-sign">%</span>
        </div>
      </div>
      <div className="is-run-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="is-run-fill" style={{ width: `${Math.max(1.5, run.pct)}%` }} />
      </div>
      <div className="is-run-info">
        <span className="is-run-label">
          {run.stopping ? t("imgStopping") : stage}
        </span>
        <span className="is-run-detail">{detail.join(" · ")}</span>
      </div>
      {/* All of it is stopped where it was sent from, the box; here, only
          what the box has no button for. */}
      {g.count > 1 && g.index + 1 < g.count && (
        <div className="is-run-actions">
          <button className="is-btn" disabled={!!run.stopping} onClick={onStopAfter}>
            {t("imgStopAfter")}
          </button>
        </div>
      )}
    </div>
  );
}

/** A round's prompt, as the user's side of the thread: the picture it
 *  started from, the words, and where the picture came from. */
function PromptBubble({
  prompt,
  negative,
  reference,
  fromRound,
  onPreview,
  onJump,
  onEdit,
}: {
  prompt: string;
  negative: string;
  reference: string | null;
  /** The earlier round the reference picture came from (1-based). */
  fromRound: number | null;
  onPreview: (p: string) => void;
  onJump?: () => void;
  /** Back into the composer, to change and send again. */
  onEdit?: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="msg user">
      <div className="bubble" data-copy={prompt}>
        {reference && (
          <span className="msg-images">
            <ImageThumb path={reference} onOpen={() => onPreview(reference)} />
          </span>
        )}
        {fromRound != null && (
          <button className="is-from" onClick={onJump} title={t("imgJumpToRound")}>
            <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 14l-4-4 4-4M5 10h9a5 5 0 0 1 5 5v4" />
            </svg>
            {t("imgRefFrom", { n: fromRound })}
          </button>
        )}
        <UserText content={prompt} expandLabel={t("expandAll")} collapseLabel={t("collapseText")} />
        {negative && (
          <span className="is-neg-line">
            <span>{t("imgNegative")}</span> {negative}
          </span>
        )}
      </div>
      <div className="user-actions">
        <UserCopy content={prompt} title={t("copyMsg")} />
        {onEdit && (
          <button className="user-edit" title={t("imgReuse")} onClick={onEdit}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M14.5 5.5l4 4M4 20l1-4L16 5a2 2 0 0 1 3 3L8 19l-4 1z" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}

export function ImageStudio({
  model,
  studio,
  settings,
  onSettings,
  onOpenSettings,
  onPreview,
  notify,
  sendKey,
}: {
  model: ModelInfo;
  studio: ImageStudioState;
  settings: ImageSettings;
  onSettings: (patch: Partial<ImageSettings>) => void;
  /** "More settings" — the image tab of the settings panel. */
  onOpenSettings: () => void;
  onPreview: (path: string) => void;
  notify: (kind: "warn" | "error", text: string) => void;
  sendKey: "enter" | "modEnter";
}) {
  const { t, lang } = useI18n();
  const confirm = useConfirm();
  const info = model.image!;
  const d = info.defaults;
  const eff = useMemo(() => effective(settings, d), [settings, d]);
  const [pop, setPop] = useState<"" | "size" | "params">("");
  const [showNeg, setShowNeg] = useState(false);
  const extrasRef = useHeightOnChange<HTMLDivElement>(`${!!studio.reference}|${showNeg}`);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  /** Keep the newest round in view while it is (like the chat's follow). */
  const followRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const run = studio.run;
  const busy = !!run;
  const shownRun = studio.runHere ? run : null;
  const negative = studio.negative ?? settings.imgNegative;
  const edits = info.edits;
  const rounds = studio.rounds;
  const roundIndex = useMemo(() => new Map(rounds.map((r, i) => [r.id, i])), [rounds]);

  /** Nothing made yet: the box stands under the greeting (see composerBox). */
  const footRef = useRef<HTMLElement>(null);
  const fresh = rounds.length === 0 && !shownRun;
  const noteFoot = useGlide(footRef, fresh);
  // The prompt box grows with its content, like the chat composer.
  useLayoutEffect(() => {
    const el = inputRef.current;
    const row = el?.parentElement;
    if (!el || !row) return;
    return watchContentHeight(el, row, 200);
  }, [studio.prompt]);

  // An empty studio rests at its top, as the music one does.
  const emptyRef = useRef(false);
  emptyRef.current = fresh;
  const toBottom = useCallback((smooth: boolean) => {
    const el = scrollRef.current;
    if (!el) return;
    const top = emptyRef.current ? 0 : el.scrollHeight;
    el.scrollTo({ top, behavior: smooth ? "smooth" : ("instant" as ScrollBehavior) });
  }, []);

  // A session opens at its end, as a conversation does.
  useLayoutEffect(() => {
    followRef.current = true;
    setShowJump(false);
    toBottom(false);
  }, [studio.sessionId, toBottom]);

  // A new round, or the one being drawn growing (previews, finished pictures
  // of a batch, thumbnails decoding late), stays in view while followed.
  useEffect(() => {
    followRef.current = true;
    toBottom(true);
  }, [shownRun?.id, rounds.length, toBottom]);
  useEffect(() => {
    const inner = innerRef.current;
    if (!inner || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (followRef.current) toBottom(false);
    });
    ro.observe(inner);
    // The box growing by a line takes it from here.
    if (scrollRef.current) ro.observe(scrollRef.current);
    return () => ro.disconnect();
  }, [toBottom]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    followRef.current = atEnd;
    setShowJump(!atEnd);
  };

  const jumpTo = (id: string) => {
    followRef.current = false;
    document.getElementById(`is-round-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const go = () => {
    const prompt = studio.prompt.trim();
    if (!prompt || busy) return;
    const ref = studio.reference;
    void studio.generate(
      buildRequest(prompt, negative, settings, d, ref ? { path: ref.path, edit: edits } : null),
      ref?.parentId ?? null,
    );
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // ↑ in an empty box brings back the last round — prompt, settings and
    // all — as ↑ does in a chat: the next picture is usually the last one,
    // said a little differently.
    if (
      e.key === "ArrowUp" &&
      !studio.prompt &&
      !busy &&
      !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey &&
      !e.nativeEvent.isComposing
    ) {
      const last = rounds[rounds.length - 1];
      if (last) {
        e.preventDefault();
        reuse(last);
      }
      return;
    }
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    if (sendKey === "modEnter") {
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault();
        go();
      }
    } else if (!e.shiftKey) {
      e.preventDefault();
      go();
    }
  };

  const pickReference = async () => {
    const picked = await openDialog({
      multiple: false,
      filters: [{ name: t("imgImages"), extensions: ["png", "jpg", "jpeg", "webp", "bmp"] }],
    });
    if (typeof picked === "string") studio.setReference({ path: picked, parentId: null });
  };

  /** A round's prompt and settings, back in the composer. */
  const reuse = (rec: ImageRecord) => {
    const p = rec.params;
    studio.setPrompt(rec.prompt);
    studio.setNegative(rec.negativePrompt || null);
    onSettings(settingsFromRequest(p, settings));
    const ref = referenceOf(p);
    studio.setReference(ref ? { path: ref, parentId: rec.parentId ?? null } : null);
    inputRef.current?.focus();
  };

  /** The same round again, with fresh randomness, as a new round. */
  const again = (rec: ImageRecord) => {
    if (busy) return;
    void studio.generate(
      {
        ...buildRequest(rec.prompt, rec.negativePrompt, settings, d, null),
        ...rec.params,
        prompt: rec.prompt,
        negativePrompt: rec.negativePrompt,
        seed: -1,
        outDir: settings.imgOutputDir.trim() || null,
      },
      rec.parentId ?? null,
    );
  };

  const del = async (rec: ImageRecord) => {
    const ok = await confirm({
      title: t("imgDeleteTitle"),
      message: t("imgDeleteConfirm"),
      confirmLabel: t("confirmDelete"),
      danger: true,
    });
    if (ok) await studio.removeRound(rec.id).catch((e) => notify("error", String(e)));
  };

  const pictureProps = (roundId: string) => ({
    onPreview,
    edits,
    onUseAsRef: (p: string) => {
      studio.setReference({ path: p, parentId: roundId });
      inputRef.current?.focus();
    },
    onReuseSeed: (seed: number) => {
      onSettings({ imgSeedLock: true, imgSeed: seed });
    },
    notify,
  });

  const fromRound = (parentId: string | null | undefined): number | null => {
    const i = parentId ? roundIndex.get(parentId) : undefined;
    return i === undefined ? null : i + 1;
  };

  const sizeLabel = `${eff.width}×${eff.height}`;
  const ideas = lang === "zh" ? IDEAS_ZH : IDEAS_EN;
  const refFrom = fromRound(studio.reference?.parentId);

  return (
    <>
      <div className="chat-wrap">
        <main className="chat is-thread" ref={scrollRef} onScroll={onScroll}>
          <div ref={innerRef}>
            <BeforeCommit onBefore={noteFoot}>
            {fresh ? (
              <div className="empty is-empty">
                <div className="empty-hero">
                  <div className="empty-greeting">{t("imgHero")}</div>
                  <div className="empty-sub">
                    {t("imgHeroSub", { model: info.engineVersion || info.familyName, size: sizeLabel })}
                  </div>
                </div>
              </div>
            ) : (
              <>
                {rounds.map((rec) => {
                  const from = fromRound(rec.parentId);
                  return (
                    <div key={rec.id} className="is-round" id={`is-round-${rec.id}`}>
                      <PromptBubble
                        prompt={rec.prompt}
                        negative={rec.negativePrompt}
                        reference={referenceOf(rec.params)}
                        fromRound={from}
                        onPreview={onPreview}
                        onJump={rec.parentId ? () => jumpTo(rec.parentId!) : undefined}
                        onEdit={busy ? undefined : () => reuse(rec)}
                      />
                      <div className="msg assistant is-reply">
                        <PictureGrid items={rec.images} {...pictureProps(rec.id)} />
                        <ParamChips rec={rec} />
                        <div className="msg-actions">
                          <button className="msg-action" title={t("imgAgainTitle")} onClick={() => again(rec)} disabled={busy}>
                            {t("imgAgain")}
                          </button>
                          <button className="msg-action" onClick={() => reuse(rec)}>
                            {t("imgReuse")}
                          </button>
                          <button className="msg-action" onClick={() => void del(rec)} disabled={busy}>
                            {t("imgDelete")}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
                {shownRun && (
                  <div className="is-round">
                    <PromptBubble
                      prompt={shownRun.request.prompt}
                      negative={shownRun.request.negativePrompt}
                      reference={referenceOf(shownRun.request)}
                      fromRound={fromRound(shownRun.request.parentId)}
                      onPreview={onPreview}
                      onJump={shownRun.request.parentId ? () => jumpTo(shownRun.request.parentId!) : undefined}
                    />
                    <div className="msg assistant is-reply">
                      <RunView run={shownRun} onStopAfter={() => void studio.cancel("after")} />
                      {shownRun.images.length > 0 && <PictureGrid items={shownRun.images} {...pictureProps(shownRun.id)} />}
                    </div>
                  </div>
                )}
              </>
            )}
            </BeforeCommit>
          </div>
        </main>
        <JumpBottom
          shown={showJump && (rounds.length > 0 || !!shownRun)}
          title={t("jumpLatest")}
          onClick={() => {
            followRef.current = true;
            toBottom(true);
          }}
        />
      </div>

      <footer className="composer is-composer" ref={footRef}>
        <div className="input-row is-input cbox" onMouseDown={focusBoxText}>
          {/* Always there, so what comes and goes in it opens and closes. */}
          <div className="is-extras-wrap" ref={extrasRef}>
          {(studio.reference || (showNeg && d.negativePrompt)) && (
            <div className="is-extras">
              {studio.reference && (
                <div className="is-ref">
                  <ImageThumb path={studio.reference.path} size={40} onOpen={() => onPreview(studio.reference!.path)} />
                  <div className="is-ref-text">
                    <span className="is-ref-title">
                      {edits ? t("imgRefEdit") : t("imgRefInit")}
                      {refFrom != null && <em className="is-ref-from">{t("imgRefFrom", { n: refFrom })}</em>}
                    </span>
                    {!edits && (
                      <label className="is-ref-strength" title={t("imgStrengthHint")}>
                        {t("imgStrength")} <b>{settings.imgStrength.toFixed(2)}</b>
                        <input
                          type="range"
                          min={0.05}
                          max={1}
                          step={0.05}
                          value={settings.imgStrength}
                          style={fill(settings.imgStrength, 0.05, 1)}
                          onChange={(e) => onSettings({ imgStrength: Number(e.target.value) })}
                        />
                      </label>
                    )}
                  </div>
                  <button className="attach-remove" title={t("imgRefRemove")} onClick={() => studio.setReference(null)}>
                    <Icon name="x" size={11} strokeWidth={2.2} />
                  </button>
                </div>
              )}
              {showNeg && d.negativePrompt && (
                <label className="is-neg">
                  <span>{t("imgNegative")}</span>
                  <input
                    type="text"
                    value={negative}
                    placeholder={t("imgNegativePh")}
                    onChange={(e) => studio.setNegative(e.target.value)}
                  />
                </label>
              )}
            </div>
          )}
          </div>
          <textarea
            ref={inputRef}
            data-composer
            value={studio.prompt}
            onChange={(e) => studio.setPrompt(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={(e) => {
              // A picture pasted in is the one to start from, as one dropped is.
              void pastedFile(e)
                .then((path) => {
                  if (!path) return;
                  if (/\.(png|jpe?g|webp|bmp)$/i.test(path)) studio.setReference({ path, parentId: null });
                  else notify("warn", t("imgDropNotImage"));
                })
                .catch((err) => notify("error", String(err)));
            }}
            placeholder={sendKey === "modEnter" ? t("imgPromptPhMod", { mod: MOD }) : t("imgPromptPh")}
            rows={1}
          />
          <div className="cbar">
            <button className="tool-toggle" title={t("imgRefAdd")} onClick={() => void pickReference()}>
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2.5" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <path d="M21 15l-5-5L5 21" />
              </svg>
            </button>
            <div className="is-bar">
              <div className="is-bar-item">
                <button className={`is-bar-btn ${pop === "size" ? "on" : ""}`} aria-label={`${t("imgAspect")} ${settings.imgAspect === "custom" ? t("imgAspectCustom") : settings.imgAspect} · ${sizeLabel}`} onClick={() => setPop(pop === "size" ? "" : "size")}>
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <rect x="4" y="6" width="16" height="12" rx="2" />
                  </svg>
                  {settings.imgAspect === "custom" ? t("imgAspectCustom") : settings.imgAspect}
                  <span className="is-more"> · {sizeLabel}</span>
                </button>
                <Pop open={pop === "size"} onClose={() => setPop("")} className="is-pop-size">
                  <div className="is-pop-title">{t("imgAspect")}</div>
                  <div className="is-aspects">
                    {ASPECTS.map((a) => {
                      const [w, h] = a.split(":").map(Number);
                      const k = 16 / Math.max(w, h);
                      return (
                        <button key={a} className={settings.imgAspect === a ? "on" : ""} onClick={() => onSettings({ imgAspect: a })}>
                          {/* Each shape in the same 16 px of height, so the labels under
                              a wide one and a tall one sit on one line (issue #25). */}
                          <span className="is-aspect-box" style={{ width: w * k, height: h * k, marginBlock: (16 - h * k) / 2 }} />
                          {a}
                        </button>
                      );
                    })}
                    <button className={settings.imgAspect === "custom" ? "on" : ""} onClick={() => onSettings({ imgAspect: "custom", imgCustomW: eff.width, imgCustomH: eff.height })}>
                      <span className="is-aspect-box dashed" style={{ width: 14, height: 14, marginBlock: 1 }} />
                      {t("imgAspectCustom")}
                    </button>
                  </div>
                  {settings.imgAspect === "custom" ? (
                    <div className="is-custom-size">
                      <input type="number" min={d.align} max={4096} step={d.align} value={settings.imgCustomW} onChange={(e) => onSettings({ imgCustomW: Number(e.target.value) })} />
                      <span>×</span>
                      <input type="number" min={d.align} max={4096} step={d.align} value={settings.imgCustomH} onChange={(e) => onSettings({ imgCustomH: Number(e.target.value) })} />
                      <small>{t("imgAlignHint", { n: d.align })}</small>
                    </div>
                  ) : (
                    <>
                      <div className="is-pop-title">{t("imgResolution")}</div>
                      <div className="is-bases">
                        <button type="button" className={settings.imgBase <= 0 ? "on" : ""} onClick={() => onSettings({ imgBase: 0 })}>
                          {t("imgAuto")} · {d.baseSize}
                        </button>
                        {BASE_SIZES.filter((b) => b !== d.baseSize).map((b) => (
                          <button key={b} type="button" className={settings.imgBase === b ? "on" : ""} onClick={() => onSettings({ imgBase: b })}>
                            {b}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </Pop>
              </div>

              <div className="is-bar-item is-stepper" title={t("imgBatch")}>
                <button disabled={eff.batch <= 1} onClick={() => onSettings({ imgBatch: eff.batch - 1 })}>−</button>
                <span>{eff.batch === 1 ? t("imgCountOne") : t("imgCountN", { n: eff.batch })}</span>
                <button disabled={eff.batch >= 8} onClick={() => onSettings({ imgBatch: eff.batch + 1 })}>+</button>
              </div>

              <div className="is-bar-item">
                <button
                  className={`is-bar-btn ${settings.imgSeedLock ? "on" : ""}`}
                  title={settings.imgSeedLock ? t("imgSeedLocked") : t("imgSeedRandom")}
                  aria-label={settings.imgSeedLock ? `${t("imgSeed")} ${settings.imgSeed}` : t("imgSeedRandom")}
                  onClick={() => onSettings({ imgSeedLock: !settings.imgSeedLock })}
                >
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <rect x="4" y="4" width="16" height="16" rx="3" />
                    <circle cx="9" cy="9" r="1" fill="currentColor" />
                    <circle cx="15" cy="15" r="1" fill="currentColor" />
                    {!settings.imgSeedLock && <circle cx="15" cy="9" r="1" fill="currentColor" />}
                    {!settings.imgSeedLock && <circle cx="9" cy="15" r="1" fill="currentColor" />}
                  </svg>
                  <span className="is-more">{settings.imgSeedLock ? `${t("imgSeed")} ${settings.imgSeed}` : t("imgSeedRandom")}</span>
                </button>
              </div>

              {d.negativePrompt && (
                <div className="is-bar-item">
                  <button className={`is-bar-btn ${showNeg ? "on" : ""}`} onClick={() => setShowNeg((v) => !v)}>
                    {t("imgNegative")}
                  </button>
                </div>
              )}

              <div className="is-bar-item">
                <button className={`is-bar-btn ${pop === "params" ? "on" : ""}`} aria-label={`${eff.steps === 1 ? t("imgStepOne") : t("imgStepsN", { n: eff.steps })} · CFG ${eff.cfgScale}`} onClick={() => setPop(pop === "params" ? "" : "params")}>
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                    <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
                    <circle cx="16" cy="7" r="2" />
                    <circle cx="10" cy="17" r="2" />
                  </svg>
                  <span className="is-more">{eff.steps === 1 ? t("imgStepOne") : t("imgStepsN", { n: eff.steps })} · CFG {eff.cfgScale}</span>
                </button>
                <Pop open={pop === "params"} onClose={() => setPop("")} className="is-pop-params">
                  <label className="is-field">
                    <span>
                      {t("imgSteps")} <b>{eff.steps}</b>
                      {settings.imgSteps <= 0 && <em>{t("imgRecommended")}</em>}
                    </span>
                    <input type="range" min={1} max={100} step={1} value={eff.steps} style={fill(eff.steps, 1, 100)} onChange={(e) => onSettings({ imgSteps: Number(e.target.value) })} />
                  </label>
                  <label className="is-field">
                    <span>
                      CFG <b>{eff.cfgScale}</b>
                      {settings.imgCfg <= 0 && <em>{t("imgRecommended")}</em>}
                    </span>
                    <input type="range" min={1} max={20} step={0.5} value={eff.cfgScale} style={fill(eff.cfgScale, 1, 20)} onChange={(e) => onSettings({ imgCfg: Number(e.target.value) })} />
                  </label>
                  {eff.guidance != null && (
                    <label className="is-field">
                      <span>
                        {t("imgGuidance")} <b>{eff.guidance}</b>
                      </span>
                      <input type="range" min={0} max={10} step={0.1} value={eff.guidance} style={fill(eff.guidance ?? 0, 0, 10)} onChange={(e) => onSettings({ imgGuidance: Number(e.target.value) })} />
                    </label>
                  )}
                  {/* The app's own menus, not the OS popup: a div, since a label
                      would forward every click on its text to the trigger. */}
                  <div className="is-field">
                    <span>{t("imgSampler")}</span>
                    <Select
                      value={settings.imgSampler}
                      ariaLabel={t("imgSampler")}
                      onChange={(v) => onSettings({ imgSampler: v })}
                      options={[
                        { value: "", label: `${t("imgAuto")} (${d.sampler || info.defaultSampler || "—"})` },
                        ...engineLists(info).samplers.map((s) => ({ value: s, label: s })),
                      ]}
                    />
                  </div>
                  <div className="is-field">
                    <span>{t("imgScheduler")}</span>
                    <Select
                      value={settings.imgScheduler}
                      ariaLabel={t("imgScheduler")}
                      onChange={(v) => onSettings({ imgScheduler: v })}
                      options={[
                        { value: "", label: `${t("imgAuto")} (${d.scheduler || info.defaultScheduler || "—"})` },
                        ...engineLists(info).schedulers.map((s) => ({ value: s, label: s })),
                      ]}
                    />
                  </div>
                  <div className="is-field" title={t("imgAccelHint")}>
                    <span>{t("imgAccel")}</span>
                    <Select
                      value={settings.imgAccel}
                      ariaLabel={t("imgAccel")}
                      onChange={(v) => onSettings({ imgAccel: v })}
                      options={[
                        { value: "off" as ImageSettings["imgAccel"], label: t("off") },
                        { value: "balanced" as ImageSettings["imgAccel"], label: t("imgAccelBalanced") },
                        { value: "fast" as ImageSettings["imgAccel"], label: t("imgAccelFast") },
                      ]}
                    />
                  </div>
                  {settings.imgSeedLock && (
                    <label className="is-field">
                      <span>{t("imgSeed")}</span>
                      <span className="is-seed-row">
                        <input type="number" min={0} value={settings.imgSeed} onChange={(e) => onSettings({ imgSeed: Math.max(0, Number(e.target.value) || 0) })} />
                        <button
                          className="is-btn"
                          title={t("imgSeedDice")}
                          onClick={() => onSettings({ imgSeed: Math.floor(Math.random() * 4294967295) })}
                        >
                          <Icon name="refresh" size={13} strokeWidth={1.9} />
                        </button>
                      </span>
                    </label>
                  )}
                  <div className="is-pop-foot">
                    <button
                      className="is-btn"
                      onClick={() => onSettings({ imgSteps: 0, imgCfg: 0, imgGuidance: 0, imgSampler: "", imgScheduler: "" })}
                    >
                      {t("imgResetRecommended")}
                    </button>
                    <button
                      className="is-btn"
                      onClick={() => {
                        setPop("");
                        onOpenSettings();
                      }}
                    >
                      {t("imgMoreSettings")}
                    </button>
                  </div>
                </Pop>
              </div>
            </div>
            {busy ? (
              <button className="send-btn stop" onClick={() => void studio.cancel("all")} title={t("imgStop")}>
                <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="6" y="6" width="12" height="12" rx="3" fill="currentColor" />
                </svg>
              </button>
            ) : (
              <button className="send-btn is-go" onClick={go} disabled={!studio.prompt.trim()} title={t("imgGenerate")}>
                <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M12 2.5l2.2 6.3L20.5 11l-6.3 2.2L12 19.5l-2.2-6.3L3.5 11l6.3-2.2z" />
                </svg>
              </button>
            )}
          </div>
        </div>

      </footer>
      {fresh && (
        <div className="fresh-below">
          <div className="suggestions">
            {ideas.map((s) => (
              <button
                key={s.text}
                className="suggestion"
                onClick={() => {
                  studio.setPrompt(s.text);
                  inputRef.current?.focus();
                }}
              >
                <span className="suggestion-kind">{t(s.kind)}</span>
                <span className="suggestion-text">{s.text}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
