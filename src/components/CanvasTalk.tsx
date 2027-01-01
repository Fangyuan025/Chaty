// The talk beside the page: what was asked of it, what the model means to do
// about that and waits to be told to go ahead with, and each version that came
// of it — to be shown again by a press. In place of a list of numbers with the
// requests cut short.
import { useEffect, useLayoutEffect, useRef } from "react";
import type { ScanView } from "../lib/canvasStream";
import { baseOf, countsOf, type CanvasTask, type CanvasVersion } from "../lib/canvasTask";
import { BeforeCommit, movedByCommit, watchScrollInput } from "../lib/followEnd";
import { useI18n, type TKey } from "../lib/i18n";
import { LivePeek } from "./CanvasCode";
import { Exit } from "./Exit";
import { Markdown } from "./Markdown";

const IDEAS: TKey[] = ["canvasIdeaColour", "canvasIdeaTitle", "canvasIdeaPhone", "canvasIdeaMotion"];

/** What the user said, with what they had picked on the page for it. */
function Ask({ text, picked, fix }: { text: string; picked?: string[]; fix?: boolean }) {
  const { t } = useI18n();
  return (
    <div className={`cvt-ask${fix ? " fix" : ""}`}>
      {fix ? <span className="cvt-fix">{t("canvasFixAsk")}</span> : null}
      {picked?.length ? <span className="cvt-picked">{picked.join(" · ")}</span> : null}
      <span className="cvt-words" title={fix ? text : undefined}>
        {text}
      </span>
    </div>
  );
}

function Count({ n }: { n: { added: number; removed: number } }) {
  return (
    <span className="cvp-diffstat">
      <span className="plus">+{n.added}</span> <span className="minus">−{n.removed}</span>
    </span>
  );
}

export function CanvasTalk({
  versions,
  index,
  task,
  scan,
  base,
  busy,
  held,
  onSelect,
  onChanges,
  onLive,
  onGo,
  onDrop,
  onRetry,
  onReset,
  onIdea,
}: {
  versions: CanvasVersion[];
  index: number;
  task: CanvasTask | null;
  /** The change as it is being written. */
  scan: ScanView | null;
  /** The lines of the page it is made in, coloured. */
  base: string[];
  busy: boolean;
  held: boolean;
  onSelect: (i: number) => void;
  onChanges: (i: number) => void;
  onLive: () => void;
  onGo: () => void;
  onDrop: () => void;
  onRetry: () => void;
  onReset: () => void;
  onIdea: (text: string) => void;
}) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);

  // At its end as it grows, until the user scrolls up (see followEnd).
  const stick = useRef(true);
  const pinned = useRef(-1);
  const before = useRef<number | null>(null);
  const input = useRef<ReturnType<typeof watchScrollInput> | null>(null);
  const pin = () => {
    const el = box.current;
    if (!el || !stick.current) return;
    el.scrollTop = el.scrollHeight;
    pinned.current = el.scrollTop;
  };
  useEffect(() => {
    const el = box.current!;
    input.current = watchScrollInput(el);
    const grown = new ResizeObserver(pin);
    grown.observe(el);
    grown.observe(el.firstElementChild!);
    return () => {
      input.current?.dispose();
      grown.disconnect();
    };
  }, []);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && movedByCommit(el, before.current, pinned.current)) stick.current = true;
    pin();
  });
  // What was just asked is seen, wherever the talk was scrolled to.
  const asked = task ? `${task.from}:${task.ask}:${task.talk.length}` : "";
  useLayoutEffect(() => {
    if (!asked) return;
    stick.current = true;
    pin();
  }, [asked]);
  // And the version the page is turned to, from the arrows over it.
  useEffect(() => {
    const el = box.current;
    if (!el || (index === versions.length - 1 && stick.current)) return;
    stick.current = false;
    el.querySelector(`[data-v="${index}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [index, versions.length]);

  const added = scan?.rows.reduce((n, r) => n + (r.kind === "add" ? 1 : 0), 0) ?? 0;
  const removed = scan?.rows.reduce((n, r) => n + (r.kind === "del" ? 1 : 0), 0) ?? 0;
  const talk = task?.talk ?? [];

  return (
    <div
      className="cvt"
      ref={box}
      onScroll={() => {
        const el = box.current!;
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) stick.current = true;
        else if (input.current?.recent()) stick.current = false;
      }}
    >
      <BeforeCommit onBefore={() => (before.current = box.current?.scrollTop ?? null)}>
        <div className="cvt-in">
          {versions.map((v, i) => {
            const n = countsOf(versions, i);
            const from = baseOf(versions, i);
            return (
              <div className="cvt-turn" key={i} data-v={i}>
                {v.ask && <Ask text={v.ask} picked={v.picked} fix={v.kind === "fix"} />}
                {v.said?.map((text, k) => <Ask key={k} text={text} />)}
                {v.plan && (
                  <div className="cvt-plan">
                    <Markdown>{v.plan}</Markdown>
                  </div>
                )}
                <div className={`cvt-ver${i === index ? " active" : ""}`}>
                  <button type="button" className="cvt-ver-go" disabled={busy && i !== index} aria-pressed={i === index} onClick={() => onSelect(i)}>
                    <span className="cvt-n">v{i + 1}</span>
                    <span className="cvt-note">
                      {i === 0 ? t("canvasInitial") : v.kind === "hand" ? t("canvasManualNote") : v.ask ? t(v.kind === "fix" ? "canvasFixed" : "canvasChanged") : v.note}
                      {from !== i - 1 && i > 0 && <span className="cvt-from">{t("canvasFrom", { n: from + 1 })}</span>}
                    </span>
                  </button>
                  {n && (
                    <button type="button" className="cvt-ver-diff" disabled={busy && i !== index} onClick={() => onChanges(i)} aria-label={t("canvasDiff")}>
                      <Count n={n} />
                    </button>
                  )}
                  {i === 0 && versions.length > 1 && (
                    <button type="button" className="cvt-reset" title={t("canvasResetHint")} disabled={busy} onClick={onReset}>
                      {t("canvasReset")}
                    </button>
                  )}
                </div>
                {v.missed ? <div className="cvt-missed">{t("canvasMissed", { n: v.missed })}</div> : null}
              </div>
            );
          })}

          {task ? (
            <div className="cvt-turn">
              <Ask text={task.ask} picked={task.picked.map((p) => p.name)} fix={task.kind === "fix"} />
              {talk.map((m, i) =>
                m.role === "user" ? (
                  <Ask key={i} text={m.text} />
                ) : (
                  // One that was talked over is said again whole, further down.
                  <div key={i} className={`cvt-plan${i < talk.length - 1 || task.stage === "planning" ? " past" : ""}`}>
                    <Markdown>{m.text}</Markdown>
                  </div>
                ),
              )}
              {task.stage === "planning" &&
                (task.draft ? (
                  <div className="cvt-plan">
                    <Markdown streaming>{task.draft}</Markdown>
                  </div>
                ) : (
                  <div className="cvt-state">
                    <span className="going">{t("canvasPlanning")}</span>
                  </div>
                ))}
              <Exit ms={200} collapse>
                {task.stage === "ready" && (
                  <div className="cvt-acts">
                    <button type="button" className="ask-yes" disabled={held} onClick={onGo}>
                      {t("canvasGo")}
                    </button>
                    <button type="button" className="ask-no" onClick={onDrop}>
                      {t("canvasDrop")}
                    </button>
                  </div>
                )}
              </Exit>
              {task.stage === "writing" && (
                <button type="button" className="cvt-live" onClick={onLive}>
                  <span className="cvt-live-head">
                    <span className="going">
                      {t(task.step === "again" ? "canvasAgain" : task.step === "check" ? "canvasChecking" : scan && scan.mode !== "waiting" ? "canvasScanning" : "canvasStarting")}
                    </span>
                    {added + removed > 0 && <Count n={{ added, removed }} />}
                  </span>
                  {scan && scan.mode !== "waiting" && <LivePeek scan={scan} base={base} />}
                </button>
              )}
              {task.stage === "failed" && (
                <div className="cvt-failed">
                  <span className="cvt-why">{task.failed?.why}</span>
                  <div className="cvt-acts">
                    <button type="button" className="ask-yes" disabled={held} onClick={onRetry}>
                      {t("canvasRetry")}
                    </button>
                    <button type="button" className="ask-no" onClick={onDrop}>
                      {t("canvasDrop")}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : versions.length < 2 ? (
            <div className="cvt-ideas">
              <span>{t("canvasIdeas")}</span>
              {IDEAS.map((k) => (
                <button type="button" key={k} onClick={() => onIdea(t(k))}>
                  {t(k)}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </BeforeCommit>
    </div>
  );
}
