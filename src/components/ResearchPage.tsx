import { memo, type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AssistantMessage } from "./AssistantMessage";
import { BarPicker } from "./BarPicker";
import { BusyNote } from "./BusyNote";
import { Exit } from "./Exit";
import { Icon } from "./Icon";
import { IconSearch, IconSendUp, IconStop } from "./icons";
import { JumpBottom } from "./JumpBottom";
import { UserText } from "./UserText";
import { watchContentHeight } from "../lib/autoGrow";
import { focusBoxText, useGlide } from "../lib/composerBox";
import {
  deepResearch,
  knowledgeReport,
  DRSignal,
  type DRPhase,
  type DROptions,
  type DRSource,
  type KBReportOptions,
} from "../lib/deepResearch";
import { toComposer, useEsc } from "../lib/focus";
import { BeforeCommit } from "../lib/followEnd";
import { agentLang, useI18n, type TKey } from "../lib/i18n";
import { exportTextFile, openHtmlReport, type ModelInfo } from "../lib/ipc";
import { MOD } from "../lib/modKey";
import { useThreadFollow } from "../lib/threadFollow";

const PHASE_KEY = {
  planning: "drPhasePlanning",
  searching: "drPhaseSearching",
  reasoning: "drPhaseReasoning",
  writing: "drPhaseWriting",
  done: "drPhaseDone",
} as const satisfies Record<DRPhase, string>;

// KB report reads local documents — never the web — so it gets its own phase
// wording (no "searching the web", no search-round counters).
const KB_PHASE_KEY = {
  planning: "kbReportPhasePlan",
  searching: "kbReportPhaseRead",
  reasoning: "drPhaseReasoning",
  writing: "drPhaseWriting",
  done: "drPhaseDone",
} as const satisfies Record<DRPhase, string>;

const DEPTHS = [
  [2, "drDepthQuick"],
  [3, "drDepthStd"],
  [4, "drDepthDeep"],
] as const;

const IDEAS: { kind: TKey; text: TKey }[] = [
  { kind: "drIdeaTech", text: "drIdeaTechText" },
  { kind: "drIdeaCompare", text: "drIdeaCompareText" },
  { kind: "drIdeaTopic", text: "drIdeaTopicText" },
  { kind: "drIdeaPractice", text: "drIdeaPracticeText" },
];

/** One report: what it is on, and all there is of it so far. */
interface Round {
  id: number;
  topic: string;
  depth: number;
  state: "running" | "done" | "stopped" | "failed";
  phase: { phase: DRPhase; round: number; rounds: number } | null;
  queries: string[];
  sources: DRSource[];
  reasoning: string;
  report: string;
  error: string;
}

/** A page shows a source over its number: some words of it, not all of it (a
 *  knowledge-base source is a whole document). */
const SNIPPET = 320;

const RoundView = memo(function RoundView({ r, kb, busy, onAgain }: {
  r: Round;
  kb: boolean;
  busy: boolean;
  onAgain: (r: Round) => void;
}) {
  const { t, lang } = useI18n();
  const body = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState("");
  const running = r.state === "running";
  const cites = useMemo(
    () => r.sources.map((s) => ({ title: s.title, url: s.url, snippet: s.snippet.slice(0, SNIPPET) })),
    [r.sources],
  );
  const title = r.topic || t("kbReportTitle");
  /** The report has a heading of its own at its top: no second one over it. */
  const headed = /^\s*#{1,2}\s/.test(r.report);

  async function exportMd() {
    const safe = title.slice(0, 40).replace(/[/\\:*?"<>|]/g, "_");
    setFailed("");
    try {
      await exportTextFile(`${safe}.md`, headed ? r.report : `# ${title}\n\n${r.report}`, "md");
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    }
  }

  async function exportPdf() {
    // WKWebView can't print itself, so render the report to a styled HTML file
    // and open it in the system browser, which auto-fires the print dialog
    // ("Save as PDF"). System fonts handle CJK, so Chinese reports render fine.
    const page = body.current?.querySelector(".answer")?.cloneNode(true) as HTMLElement | undefined;
    if (!page) return;
    page.querySelectorAll("button, .cite-pop").forEach((n) => n.remove());
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const css = `
      @page { margin: 18mm 16mm; }
      body { font: 15px/1.75 -apple-system, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; color: #111; max-width: 760px; margin: 0 auto; padding: 24px; }
      h1 { font-size: 24px; } h2 { font-size: 19px; margin-top: 1.5em; } h3 { font-size: 16px; }
      a { color: #1155cc; word-break: break-all; }
      pre, code { font-family: ui-monospace, Menlo, monospace; background: #f4f4f5; }
      pre { padding: 10px; border-radius: 6px; white-space: pre-wrap; overflow-wrap: anywhere; }
      sup { font-size: 0.7em; }
      sup.cite::before { content: "["; } sup.cite::after { content: "]"; }
      img { max-width: 100%; }
      @media print { .dr-print-hint { display: none; } }`;
    const hint = `<div class="dr-print-hint" style="background:#fffae6;border:1px solid #f0e0a0;padding:8px 12px;border-radius:8px;margin-bottom:16px;font-size:13px;">${t("drPrintHint", { key: `${MOD}P` })}</div>`;
    const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${css}</style></head><body>${hint}${headed ? "" : `<h1>${esc(title)}</h1>`}${page.innerHTML}<script>window.addEventListener("load",function(){setTimeout(function(){window.print();},400);});<\/script></body></html>`;
    setFailed("");
    try {
      await openHtmlReport(html, "deep-research");
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    }
  }

  const found = kb
    ? t("kbReportFilesN", { n: r.sources.length })
    : t("drFoundN", { q: r.queries.length, n: r.sources.length });
  const p = r.phase;
  return (
    <div className="is-round">
      {r.topic && (
        <div className="msg user">
          <div className="bubble" data-copy={r.topic}>
            <UserText content={r.topic} expandLabel={t("expandAll")} collapseLabel={t("collapseText")} />
          </div>
        </div>
      )}
      <div className="msg assistant is-reply dr-reply" ref={body}>
        {/* One line over the report from the first query on: taken away as it
            ended, it let everything under it up by its height. */}
        <div className="dr-line">
          {running ? (
            p && (
              <span className="going">
                {t((kb ? KB_PHASE_KEY : PHASE_KEY)[p.phase])}
                {!kb && (p.phase === "searching" || p.phase === "reasoning") ? ` · ${t("drRoundN", { n: p.round, of: p.rounds })}` : ""}
              </span>
            )
          ) : r.state === "stopped" ? (
            <span className="dr-found">{t("replyStopped")}</span>
          ) : null}
          {r.sources.length + r.queries.length > 0 && <span className="dr-found">{found}</span>}
        </div>
        {running && !r.report && r.queries.length > 0 && (
          <ul className="dr-queries">
            {r.queries.map((q, i) => (
              <li key={i}>
                <IconSearch size={12} />
                <span>{q}</span>
              </li>
            ))}
          </ul>
        )}
        {running && r.reasoning && p?.phase === "reasoning" && <div className="think-body dr-reasoning">{r.reasoning}</div>}
        {r.report && <AssistantMessage content={r.report} streaming={running} sources={cites} hideThinking />}
        {(r.error || failed) && <div className="setup-err">{r.error || failed}</div>}
        {!running && (r.state === "done" || !kb) && (
          <div className="dr-actions">
            {r.state === "done" && (
              <>
                <button className="is-btn" onClick={() => void exportPdf()}>
                  <Icon name="download" size={13} /> {t("drExportPdf")}
                </button>
                <button className="is-btn" onClick={() => void exportMd()}>
                  <Icon name="download" size={13} /> {t("drExportMd")}
                </button>
              </>
            )}
            {!kb && (
              <button className="is-btn" onClick={() => onAgain(r)} disabled={busy}>
                <Icon name="refresh" size={13} /> {t("drAgain")}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

/** Deep Research — rounds of searching the web and thinking over what was
 *  found, then a long report that cites it — and, with `kb`, the report on the
 *  knowledge base, which searches nothing and is asked for whole. A page of
 *  the app's own, laid out as the studios are: the greeting with the box under
 *  it, then the thread with the box at its foot. */
export function ResearchPage({
  model,
  onBack,
  onLockChange,
  mode = "web",
  held = null,
  shown,
  ask,
  sendKey = "enter",
}: {
  model: ModelInfo | null;
  onBack: () => void;
  onLockChange: (locked: boolean) => void;
  mode?: "web" | "kb";
  /** The model is at work elsewhere (a Code turn): a report waits. */
  held?: string | null;
  /** Off the screen it keeps its reports, which took minutes to write and are
   *  kept nowhere else. */
  shown: boolean;
  /** `kb`: a report asked for, and the documents it is on. Asked for again
   *  with the same ones, the report there is is shown. */
  ask?: { n: number; docs: string };
  sendKey?: "enter" | "modEnter";
}) {
  const { t, lang } = useI18n();
  const kb = mode === "kb";
  const [topic, setTopic] = useState("");
  const [depth, setDepth] = useState(3);
  const [rounds, setRounds] = useState<Round[]>([]);
  const last = rounds[rounds.length - 1];
  const running = last?.state === "running";

  const signalRef = useRef<DRSignal | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const footRef = useRef<HTMLElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    onLockChange(running);
    return () => onLockChange(false);
  }, [running, onLockChange]);
  useEffect(() => () => signalRef.current?.cancel(), []);

  // A knowledge-base report is written as it is asked for, with nothing to
  // type: once the model is free, where it is at work elsewhere, or loaded.
  const [asked, setAsked] = useState({ n: 0, docs: "" });
  const due = kb && !!ask && shown && !held && !!model && asked.n !== ask.n;
  useLayoutEffect(() => {
    if (!due || !ask) return;
    setAsked(ask);
    if (last?.state === "done" && asked.docs === ask.docs) return;
    start("", 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [due]);

  /** Nothing asked yet: the box stands under the greeting (see composerBox). */
  const fresh = rounds.length === 0 && !due;
  const noteFoot = useGlide(footRef, fresh);
  const { scrollRef, innerRef, showJump, toEnd } = useThreadFollow(last?.id);

  useLayoutEffect(() => {
    const el = inputRef.current;
    const row = el?.parentElement;
    if (!el || !row) return;
    return watchContentHeight(el, row, 200);
  }, [topic]);
  // The page's own box has the keyboard, as each of the others' has.
  useEffect(() => {
    if (shown) toComposer();
  }, [shown]);
  useEsc(running ? () => {} : onBack, shown);

  function start(about: string, deep: number) {
    if (!model || running || held) return;
    const id = ++seq.current;
    const round: Round = { id, topic: about, depth: deep, state: "running", phase: null, queries: [], sources: [], reasoning: "", report: "", error: "" };
    // One that came to nothing gives its place to the one asked for instead.
    setRounds((all) => (kb ? [round] : [...all.filter((r) => r.topic !== about || r.state === "done" || r.report), round]));
    const signal = new DRSignal();
    signalRef.current = signal;

    // One stopped is a while in ending — a page still loading — and must leave
    // the next one be.
    const put = (change: Partial<Round> | ((r: Round) => Partial<Round>)) => {
      if (signalRef.current !== signal || signal.cancelled) return;
      setRounds((all) => all.map((r) => (r.id === id ? { ...r, ...(typeof change === "function" ? change(r) : change) } : r)));
    };
    const think = model.supportsThinking && !model.thinkSwitch ? false : undefined;
    const common = { lang: agentLang(lang), think, thinkSwitch: model.thinkSwitch, nCtx: model.nCtx ?? undefined, signal, nothing: t(kb ? "kbReportNothing" : "drNothing") };
    const callbacks = {
      onPhase: (phase: DRPhase, round: number, of: number) => put({ phase: { phase, round, rounds: of } }),
      onQuery: (q: string) => put((r) => ({ queries: [...r.queries, q] })),
      onSources: (sources: DRSource[]) => put({ sources }),
      onReasoning: (reasoning: string) => put({ reasoning }),
      onReportToken: (report: string) => put({ report }),
      onDone: (report: string, sources: DRSource[]) => put({ report, sources, state: "done", phase: null }),
      onError: (error: string) => put({ error, state: "failed", phase: null }),
    };
    const run = kb
      ? knowledgeReport(common satisfies KBReportOptions, callbacks)
      : deepResearch({ ...common, topic: about, rounds: deep } satisfies DROptions, callbacks);
    // Ended with nothing said of it.
    void run.finally(() => put((r) => (r.state === "running" ? { state: "stopped", phase: null } : {})));
  }

  function stop() {
    signalRef.current?.cancel();
    setRounds((all) => all.map((r) => (r.state === "running" ? { ...r, state: "stopped", phase: null } : r)));
  }

  function send() {
    const about = topic.trim();
    if (!about || !model || running || held) return;
    setTopic("");
    start(about, depth);
  }
  const startRef = useRef(start);
  startRef.current = start;
  const again = useRef((r: Round) => startRef.current(r.topic, r.depth)).current;

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // ↑ in an empty box brings the last topic back, as it does in a chat.
    if (e.key === "ArrowUp" && !topic && last && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      setTopic(last.topic);
      return;
    }
    // Enter starts it, by the same key that sends a message.
    if (e.key !== "Enter") return;
    if (sendKey === "modEnter" ? !(e.metaKey || e.ctrlKey) : e.shiftKey) return;
    e.preventDefault();
    send();
  };

  /** Why it cannot start now. */
  const waits = held ?? (model ? null : t(kb ? "kbReportNeedModel" : "drNeedModel"));

  return (
    <div className="main" style={shown ? undefined : { display: "none" }}>
      <div className="chat-wrap">
        <main className="chat is-thread" ref={scrollRef}>
          <div ref={innerRef}>
            <BeforeCommit onBefore={noteFoot}>
              {fresh ? (
                <div className="empty is-empty">
                  <div className="empty-hero">
                    <div className="empty-greeting">{t(kb ? "kbReportTitle" : "drHero")}</div>
                    <div className="empty-sub">{t(kb ? "kbReportEmpty" : "drHeroSub")}</div>
                  </div>
                </div>
              ) : (
                rounds.map((r) => <RoundView key={r.id} r={r} kb={kb} busy={running || !!waits} onAgain={again} />)
              )}
            </BeforeCommit>
          </div>
        </main>
        <JumpBottom shown={showJump && !fresh} title={t("jumpLatest")} onClick={toEnd} />
      </div>

      <footer className="composer" ref={footRef}>
        <div className={`cm-above${fresh ? " float" : ""}`}>
          <div className="cm-above-in">
            <Exit ms={260} collapse>{waits && !running ? <BusyNote dock text={waits} /> : null}</Exit>
          </div>
        </div>
        <div className={`input-row cbox${kb ? " dr-kb" : ""}`} onMouseDown={kb ? undefined : focusBoxText}>
          {!kb && (
            <textarea
              ref={inputRef}
              data-composer
              placeholder={t(sendKey === "modEnter" ? "drTopicPhMod" : "drTopicPh", { mod: MOD })}
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              onKeyDown={onKeyDown}
              rows={1}
            />
          )}
          <div className="cbar">
            {kb ? (
              <span className="dr-about">{t("kbReportAbout")}</span>
            ) : (
              <BarPicker
                title={t("drDepth")}
                hint={t("drDepthHint")}
                icon={<IconSearch size={14} />}
                options={DEPTHS.map(([n, key]) => ({ key: String(n), label: t(key), desc: t("drDepthDesc", { n }) }))}
                value={String(depth)}
                onPick={(k) => setDepth(Number(k))}
                disabled={running}
              />
            )}
            <span className="cbar-gap" />
            {running ? (
              <button className="send-btn stop" onClick={stop} title={t("drStop")} aria-label={t("drStop")}>
                <IconStop size={20} />
              </button>
            ) : kb ? (
              <button className="is-btn dr-write" onClick={() => start("", 0)} disabled={!!waits}>
                <Icon name="refresh" size={13} /> {t(rounds.length ? "kbReportRegen" : "kbReport")}
              </button>
            ) : (
              <button className="send-btn" onClick={send} disabled={!topic.trim() || !!waits} title={t("drRun")} aria-label={t("drRun")}>
                <IconSendUp size={20} />
              </button>
            )}
          </div>
        </div>
      </footer>
      {fresh && (
        <div className="fresh-below">
          {!kb && (
            <div className="suggestions">
              {IDEAS.map((i) => (
                <button
                  key={i.text}
                  className="suggestion"
                  onClick={() => {
                    setTopic(t(i.text));
                    inputRef.current?.focus();
                  }}
                >
                  <span className="suggestion-kind">{t(i.kind)}</span>
                  <span className="suggestion-text">{t(i.text)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
