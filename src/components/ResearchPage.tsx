import { type KeyboardEvent, type MutableRefObject, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BarPicker, type BarOption } from "./BarPicker";
import { BusyNote } from "./BusyNote";
import { ConvOutline, type OutlineItem } from "./ConvOutline";
import { Exit } from "./Exit";
import { FindBar } from "./FindBar";
import { Icon } from "./Icon";
import { IconSendUp, IconStop } from "./icons";
import { JumpBottom } from "./JumpBottom";
import { ResearchRound } from "./ResearchRound";
import { watchContentHeight } from "../lib/autoGrow";
import { focusBoxText, useGlide } from "../lib/composerBox";
import { DEPTHS, type Depth } from "../lib/deepResearch";
import { useFindIn } from "../lib/findInPage";
import { toComposer, useEsc } from "../lib/focus";
import { BeforeCommit } from "../lib/followEnd";
import { agentLang, useI18n, type TKey } from "../lib/i18n";
import { imeEnter } from "../lib/ime";
import type { ModelInfo } from "../lib/ipc";
import { localSave } from "../lib/localSave";
import { IS_MAC, MOD } from "../lib/modKey";
import { openResearch, setResearchWords, startResearch, stopResearch, useResearch, type Asked, type Round } from "../lib/researchStore";
import { partsOf } from "../lib/researchText";
import { useThreadFollow } from "../lib/threadFollow";

const DEPTH_KEY = "chaty.researchDepth";
const DEPTH_NAME: Record<Depth, { name: TKey; desc: TKey; more: TKey }> = {
  quick: { name: "drDepthQuick", desc: "drDepthQuickDesc", more: "drReportQuick" },
  standard: { name: "drDepthStd", desc: "drDepthStdDesc", more: "drReportStd" },
  deep: { name: "drDepthDeep", desc: "drDepthDeepDesc", more: "drReportDeep" },
};

const IDEAS: { kind: TKey; text: TKey }[] = [
  { kind: "drIdeaTech", text: "drIdeaTechText" },
  { kind: "drIdeaCompare", text: "drIdeaCompareText" },
  { kind: "drIdeaTopic", text: "drIdeaTopicText" },
  { kind: "drIdeaPractice", text: "drIdeaPracticeText" },
];

/** What a message in a session with a report in it asks for. */
type Next = "ask" | Depth;

/** Where a heading jumped to is put, below the view's top edge. */
const JUMP_MARGIN = 64;

/** Why nothing can be asked now, and where that is to be seen. */
export interface Held {
  text: string;
  go?: () => void;
}

/** What the app's own keys do on this page. */
export interface ResearchActions {
  find: () => void;
  /** To the part before or after. */
  step: (dir: 1 | -1) => void;
}

/** Deep Research: sessions of their own, each a report — the topic taken
 *  apart, searched, looked over and searched again, then written with its
 *  sources — and what was asked of it afterwards. The report on the knowledge
 *  base is one too, with nothing searched on the web. */
export function ResearchPage({ model, shown, held, picks, sendKey, headSlot, actions, notify, onBack }: {
  model: ModelInfo | null;
  /** Off the screen it stays as it is, and so does what it is writing. */
  shown: boolean;
  /** The model is at work elsewhere, or not there yet. */
  held: Held | null;
  /** Models to begin with, where none is loaded. */
  picks: ReactNode;
  sendKey: "enter" | "modEnter";
  /** The top row's place for what the page is on. */
  headSlot: HTMLElement | null;
  actions: MutableRefObject<ResearchActions | null>;
  notify: (kind: "warn" | "error", text: string) => void;
  onBack: () => void;
}) {
  const { t, lang } = useI18n();
  const sessionId = useResearch((s) => s.sessionId);
  const kb = useResearch((s) => s.kind === "kb");
  const rounds = useResearch((s) => s.rounds);
  const live = useResearch((s) => s.live);
  const reading = useResearch((s) => s.reading);
  const due = useResearch((s) => s.due);
  const opening = useResearch((s) => s.opening);
  const title = useResearch((s) => s.sessions.find((x) => x.id === s.sessionId)?.title ?? (s.live?.sessionId === s.sessionId ? s.live?.title : undefined) ?? "");

  /** It is this session's that is under way. */
  const running = !!live && live.sessionId === sessionId;
  const free = !!model && !held && !live;
  /** There is a report to ask about. */
  const canAsk = rounds.some((r) => r.kind !== "ask" && r.report && r.state !== "running");

  const [depth, setDepth] = useState<Depth>(() => {
    try {
      const was = localStorage.getItem(DEPTH_KEY) as Depth;
      return DEPTHS.includes(was) ? was : "standard";
    } catch {
      return "standard";
    }
  });
  const [next, setNext] = useState<Next>("ask");
  useEffect(() => setNext("ask"), [sessionId]);

  const begin = useCallback(
    (asked: Asked) => {
      if (!model || !free) return;
      const line = asked.topic.split("\n").find((l) => l.trim())?.trim() ?? "";
      const name = [...line].length > 60 ? [...line].slice(0, 59).join("") + "…" : line;
      void startResearch(asked, model, name || t("kbReportTitle"));
    },
    [model, free, t],
  );
  const beginRef = useRef(begin);
  beginRef.current = begin;
  const zh = agentLang(lang) === "zh";
  const again = useCallback(
    (r: Round) => beginRef.current(r.kind === "kb" ? { kind: "kb", topic: "", zh } : r.kind === "ask" ? { kind: "ask", topic: r.topic } : { kind: "report", topic: r.topic, depth: r.depth }),
    [zh],
  );
  const fromFound = useCallback((r: Round) => beginRef.current({ kind: "report", topic: r.topic, depth: r.depth, from: r }), []);

  // A report on the knowledge base has nothing to type: it is begun as soon
  // as the model is free.
  const goes = shown && due !== null && free;
  useLayoutEffect(() => {
    if (goes) beginRef.current({ kind: "kb", topic: "", zh });
  }, [goes, zh]);

  /** Nothing asked yet: the box stands under the greeting (see composerBox). */
  const fresh = !sessionId && !goes;
  const footRef = useRef<HTMLElement>(null);
  const noteFoot = useGlide(footRef, fresh);

  const last = rounds[rounds.length - 1];
  /** Where each session was being read. One opened for the first time is read
   *  from the start of the last thing asked in it; one being written, and
   *  what is asked now, from the end. */
  const readAt = useRef(new Map<string, number>());
  const drawn = useRef<string | null>(null);
  const { scrollRef, innerRef, showJump, toEnd, letGo } = useThreadFollow(`${sessionId}/${last?.id ?? ""}`, (el) => {
    if (drawn.current === sessionId || !last) return null;
    drawn.current = sessionId;
    if (last.state === "running") return null;
    const was = readAt.current.get(sessionId ?? "");
    if (was !== undefined) return was;
    const node = el.querySelector<HTMLElement>(`[data-rid="${CSS.escape(last.id)}"]`);
    return node && rounds.length > 1 ? Math.max(0, el.scrollTop + node.getBoundingClientRect().top - el.getBoundingClientRect().top - JUMP_MARGIN) : 0;
  });
  const noteCommit = useCallback(() => {
    noteFoot();
    const el = scrollRef.current;
    if (el?.clientHeight && drawn.current) readAt.current.set(drawn.current, el.scrollTop);
  }, [noteFoot, scrollRef]);
  useEffect(() => {
    if (!sessionId) drawn.current = null;
  }, [sessionId]);

  const find = useFindIn(scrollRef, shown, rounds, letGo);
  const { close: closeFind } = find;
  useEffect(() => closeFind(), [sessionId, closeFind]);

  // ---- the title, and the parts under it ----
  const items = useMemo<OutlineItem[]>(
    () =>
      rounds.flatMap((r) => [
        { id: r.id, text: r.topic.split("\n").find((l) => l.trim())?.trim() || t("kbReportTitle"), images: 0 },
        ...partsOf(r.report).parts.map((text, i) => ({ id: `${r.id}/${i}`, text, images: 0, part: true })),
      ]),
    [rounds, t],
  );
  const marks = (): { id: string; node: HTMLElement }[] => {
    const el = scrollRef.current;
    if (!el) return [];
    return rounds.flatMap((r) => {
      const box = el.querySelector<HTMLElement>(`[data-rid="${CSS.escape(r.id)}"]`);
      if (!box) return [];
      const { level, parts } = partsOf(r.report);
      const heads = parts.length ? [...box.querySelectorAll<HTMLElement>(`.answer h${level}`)] : [];
      return [{ id: r.id, node: box.querySelector<HTMLElement>(".msg.user") ?? box }, ...heads.slice(0, parts.length).map((node, i) => ({ id: `${r.id}/${i}`, node }))];
    });
  };
  const jump = (id: string) => {
    const el = scrollRef.current;
    const node = marks().find((m) => m.id === id)?.node;
    if (!el || !node) return;
    letGo();
    const top = el.scrollTop + node.getBoundingClientRect().top - el.getBoundingClientRect().top - JUMP_MARGIN;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ top: Math.max(0, top), behavior: still ? "instant" : "smooth" });
    if (!node.matches(".msg.user")) return;
    node.classList.remove("msg-landed");
    void node.offsetWidth;
    node.classList.add("msg-landed");
    window.setTimeout(() => node.classList.remove("msg-landed"), 1700);
  };
  const whereAmI = (): string | null => {
    const el = scrollRef.current;
    const all = marks();
    if (!el || !all.length) return null;
    const box = el.getBoundingClientRect();
    const line = el.scrollHeight - el.scrollTop - el.clientHeight < 8 ? box.bottom - 40 : box.top + el.clientHeight / 3;
    let at = all[0];
    for (const m of all) if (m.node.getBoundingClientRect().top <= line) at = m;
    return at.id;
  };
  actions.current = {
    find: find.show,
    step: (dir) => {
      const el = scrollRef.current;
      if (!el) return;
      const rel = (n: HTMLElement) => n.getBoundingClientRect().top - el.getBoundingClientRect().top;
      const all = marks();
      const hit = dir < 0 ? all.filter((m) => rel(m.node) < JUMP_MARGIN - 6).pop() : all.find((m) => rel(m.node) > JUMP_MARGIN + 6);
      if (hit) jump(hit.id);
    },
  };

  // The page's own box has the keyboard, as each of the others' has.
  useEffect(() => {
    if (shown) toComposer();
  }, [shown, sessionId]);
  useEsc(onBack, shown);

  function send(words: string) {
    const topic = words.trim();
    if (!topic || !free || (kb && !canAsk)) return;
    setResearchWords("");
    const how: Next = kb ? "ask" : canAsk ? next : depth;
    setNext("ask");
    begin(how === "ask" ? { kind: "ask", topic } : { kind: "report", topic, depth: how });
  }

  /** Why it cannot start now, and where to see to it. */
  const waits: Held | null = running
    ? null
    : live
      ? { text: t("busyResearch", { title: live.title }), go: () => void openResearch(live.sessionId) }
      : (held ?? (model ? null : { text: t(kb && !canAsk ? "kbReportNeedModel" : "drNeedModel") }));

  const pickDepth = (d: Depth) => {
    setDepth(d);
    localSave(DEPTH_KEY, d);
  };
  const picker = kb ? (
    <span className="dr-about">{t("kbOffline")}</span>
  ) : canAsk ? (
    <BarPicker<Next>
      title={t("drNext")}
      hint={t("drNextHint")}
      icon={next === "ask" ? <Icon name="chat" size={14} /> : <Icon name="research" size={14} />}
      options={[{ key: "ask", label: t("drAsk"), desc: t("drAskDesc") }, ...DEPTHS.map((d): BarOption<Next> => ({ key: d, label: t(DEPTH_NAME[d].more), desc: t(DEPTH_NAME[d].desc) }))]}
      value={next}
      onPick={setNext}
      wide
      disabled={running}
    />
  ) : (
    <BarPicker<Depth>
      title={t("drDepth")}
      hint={t("drDepthHint")}
      icon={<Icon name="research" size={14} />}
      options={DEPTHS.map((d) => ({ key: d, label: t(DEPTH_NAME[d].name), desc: t(DEPTH_NAME[d].desc) }))}
      value={running && last?.kind === "report" ? last.depth : depth}
      onPick={pickDepth}
      wide
      disabled={running}
    />
  );
  const holder =
    kb ? t("kbAskPh")
    : canAsk || running ? t(next === "ask" ? "drAskPh" : "drMorePh")
    : t(sendKey === "modEnter" ? "drTopicPhMod" : "drTopicPh", { mod: MOD });

  return (
    <div className="main" style={shown ? undefined : { display: "none" }}>
      {shown &&
        headSlot &&
        sessionId &&
        createPortal(
          <ConvOutline
            key={sessionId}
            title={title}
            items={items}
            whereAmI={whereAmI}
            onPick={jump}
            keysHint={IS_MAC ? "⌥↑ ⌥↓" : "Alt+↑ Alt+↓"}
            tip={t("drOutlineTip")}
            head={t("drOutlineHead")}
          />,
          headSlot,
        )}
      <div className="chat-wrap">
        <Exit>
          {find.open && <FindBar key={find.key} query={find.q} onQuery={find.ask} index={find.at} count={find.n} counted={find.counted} onStep={find.step} onClose={find.close} />}
        </Exit>
        <main className="chat is-thread" ref={scrollRef}>
          <div ref={innerRef}>
            <BeforeCommit onBefore={noteCommit}>
              {fresh ? (
                <div className="empty is-empty">
                  <div className="empty-hero">
                    <div className="empty-greeting">{t(kb ? "kbReportTitle" : "drHero")}</div>
                    <div className="empty-sub">{t(kb ? "kbReportEmpty" : "drHeroSub")}</div>
                  </div>
                </div>
              ) : (
                rounds.map((r) => (
                  <ResearchRound
                    key={r.id}
                    r={r}
                    live={live?.roundId === r.id ? live : null}
                    reading={live?.roundId === r.id ? reading : null}
                    free={free}
                    onAgain={again}
                    onFound={fromFound}
                    notify={notify}
                  />
                ))
              )}
            </BeforeCommit>
          </div>
        </main>
        <JumpBottom shown={showJump && !fresh && !opening} title={t("jumpLatest")} onClick={toEnd} />
      </div>

      <footer className="composer" ref={footRef}>
        <div className={`cm-above${fresh ? " float" : ""}`}>
          <div className="cm-above-in">
            <Exit ms={260} collapse>
              {waits ? <BusyNote dock text={waits.text} go={waits.go ? t("busyGo") : undefined} onGo={waits.go} /> : null}
            </Exit>
          </div>
        </div>
        <Box holder={holder} sendKey={sendKey} before={last?.topic ?? ""} picker={picker} running={running} ready={free && (!kb || canAsk)} onSend={send} />
      </footer>
      {fresh && (
        <div className="fresh-below">
          {kb
            ? null
            : (picks ?? (
                <div className="suggestions">
                  {IDEAS.map((i) => (
                    <button
                      key={i.text}
                      className="suggestion"
                      onClick={() => {
                        setResearchWords(t(i.text));
                        toComposer();
                      }}
                    >
                      <span className="suggestion-kind">{t(i.kind)}</span>
                      <span className="suggestion-text">{t(i.text)}</span>
                    </button>
                  ))}
                </div>
              ))}
        </div>
      )}
    </div>
  );
}

/** The message box: by itself, so that typing draws nothing but it. */
function Box({ holder, sendKey, before, picker, running, ready, onSend }: {
  holder: string;
  sendKey: "enter" | "modEnter";
  /** What was asked last: ↑ in an empty box brings it back. */
  before: string;
  picker: ReactNode;
  running: boolean;
  /** It can be sent now. */
  ready: boolean;
  onSend: (words: string) => void;
}) {
  const { t } = useI18n();
  const words = useResearch((s) => s.words);
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const row = el?.parentElement;
    if (!el || !row) return;
    return watchContentHeight(el, row, 200);
  }, [words]);
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (imeEnter(e)) return;
    if (e.key === "ArrowUp" && !words && before && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      setResearchWords(before);
      return;
    }
    // By the same key that sends a message.
    if (e.key !== "Enter") return;
    if (sendKey === "modEnter" ? !(e.metaKey || e.ctrlKey) : e.shiftKey) return;
    e.preventDefault();
    if (ready) onSend(words);
  };
  return (
    <div className="input-row cbox" onMouseDown={focusBoxText}>
      <textarea ref={ref} data-composer placeholder={holder} value={words} onChange={(e) => setResearchWords(e.target.value)} onKeyDown={onKeyDown} rows={1} />
      <div className="cbar">
        {picker}
        <span className="cbar-gap" />
        {running ? (
          <button className="send-btn stop" onClick={stopResearch} title={t("drStop")} aria-label={t("drStop")}>
            <IconStop size={20} />
          </button>
        ) : (
          <button className="send-btn" onClick={() => onSend(words)} disabled={!words.trim() || !ready} title={t("drRun")} aria-label={t("drRun")}>
            <IconSendUp size={20} />
          </button>
        )}
      </div>
    </div>
  );
}
