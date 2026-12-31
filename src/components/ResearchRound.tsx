import { memo, useRef, useState } from "react";
import { AssistantMessage } from "./AssistantMessage";
import { Exit } from "./Exit";
import { Icon } from "./Icon";
import { IconSearch } from "./icons";
import { PrefillLeft, PrefillRing, usePrefill } from "./PrefillRing";
import { Sources } from "./Sources";
import { SwapText } from "./SwapText";
import { UserCopy, UserText } from "./UserText";
import type { Look, Stage } from "../lib/deepResearch";
import { exportPage } from "../lib/exportPage";
import { useI18n, type TKey } from "../lib/i18n";
import { fmtDuration } from "../lib/imageGen";
import { exportPdfFile, exportTextFile } from "../lib/ipc";
import { writeResearchNow, type Live, type Round } from "../lib/researchStore";
import { headingOf, withReferences } from "../lib/researchText";
import { useHeightOnChange } from "../lib/smoothHeight";

const STAGE: Record<Stage, TKey> = {
  plan: "drStagePlan",
  search: "drStageSearch",
  review: "drStageReview",
  read: "drStageRead",
  write: "drStageWrite",
};
/** The same in a question asked of a report. */
const ASK_STAGE: Partial<Record<Stage, TKey>> = { plan: "drStageCheck", write: "drStageAnswer" };

/** As many of the sites as one line shows whole: at most so many, of so many
 *  letters together. */
const SITES = 4;
const SITES_LONG = 52;
function fitting(sites: string[]): number {
  let n = 0;
  for (let long = 0; n < Math.min(SITES, sites.length); n++) {
    long += sites[n].length + 3;
    if (n && long > SITES_LONG) break;
  }
  return n;
}

/** One search: what was looked for, and whose pages were read for it. */
function LookRow({ look }: { look: Look }) {
  const { t } = useI18n();
  const sites = [...new Set(look.sites.map((s) => s.replace(/^www\./, "")))];
  const shown = fitting(sites);
  const under = look.state === "search" || look.state === "read";
  const came = sites.length
    ? sites.slice(0, shown).join(" · ") + (sites.length > shown ? ` +${sites.length - shown}` : "")
    : look.found
      ? t("drResultsN", { n: look.found })
      : look.state === "done"
        ? t("drLookNone")
        : "";
  return (
    <li className={`dr-look is-${look.state}`}>
      <IconSearch size={12} />
      <span className={`dr-q${under ? " going" : ""}`} title={look.q}>
        {look.q}
      </span>
      <span className="dr-sites" title={sites.length > shown ? sites.join("\n") : undefined}>
        {came}
      </span>
    </li>
  );
}

/** How a round came to what it says: what it is at while it is under way, and
 *  what was asked and searched for, open while it looks and folded to a line
 *  once it writes. */
function Trail({ r, live, reading }: { r: Round; live: Live | null; reading: number | null }) {
  const { t } = useI18n();
  const running = r.state === "running";
  const { questions, steps } = r.trace;
  const looks = steps.flatMap((s) => s.looks);
  const searched = looks.filter((l) => l.state !== "wait").length;
  const has = questions.length + looks.length > 0;
  /** Opened or folded by hand. */
  const [byHand, setByHand] = useState<boolean | null>(null);
  const open = has && (byHand ?? (running && r.stage !== "write"));
  const ref = useHeightOnChange<HTMLDivElement>(open);
  const ring = usePrefill(running ? reading : null);

  const looking = r.stage === "search" || r.stage === "review";
  const said = [
    ...(running
      ? [
          ...(looking && r.kind === "report" && r.depth !== "quick" && steps.length ? [t("drRoundN", { n: steps.length })] : []),
          ...(r.read ? [t("drReadN", { n: r.read })] : []),
        ]
      : [
          ...(searched ? [t("drSearchedN", { n: searched })] : []),
          ...(r.read ? [t("drReadN", { n: r.read })] : []),
          ...(searched && r.ms ? [fmtDuration(r.ms)] : []),
        ]),
  ].join(" · ");
  const stage = running && r.stage ? t((r.kind === "ask" && ASK_STAGE[r.stage]) || STAGE[r.stage]) : r.state === "stopped" ? t("replyStopped") : "";
  return (
    <div className="dr-trail" ref={ref}>
      <div className="dr-line">
        <button type="button" className="dr-head" disabled={!has} aria-expanded={has ? open : undefined} title={has ? t("drTrailTip") : undefined} onClick={() => setByHand(!open)}>
          {stage && <SwapText className={running ? "going" : "dr-was"} text={stage} />}
          {said && <span className="dr-found">{said}</span>}
          {has && <Icon name="chevron-down" size={12} strokeWidth={2} className={`dr-caret${open ? " open" : ""}`} />}
        </button>
        {ring != null && (
          <span className="dr-reading">
            <PrefillRing frac={ring} />
            <PrefillLeft frac={ring} />
          </span>
        )}
        {live?.ready && looking && (
          <button type="button" className="dr-now" title={t("drWriteNowTip")} onClick={writeResearchNow}>
            {t("drWriteNow")}
          </button>
        )}
      </div>
      {open && (
        <div className="dr-steps">
          {questions.length > 0 && (
            <div className="dr-step">
              <div className="dr-h">{t("drToFind")}</div>
              <ol className="dr-asks">
                {questions.map((q, i) => (
                  <li key={i}>{q}</li>
                ))}
              </ol>
            </div>
          )}
          {steps.map((s, i) => (
            <div className="dr-step" key={i}>
              {s.gaps.length > 0 && (
                <>
                  <div className="dr-h">{t("drMissing")}</div>
                  <ul className="dr-asks">
                    {s.gaps.map((g, k) => (
                      <li key={k}>{g}</li>
                    ))}
                  </ul>
                </>
              )}
              <ul className="dr-looks">
                {s.looks.map((l, k) => (
                  <LookRow key={k} look={l} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** One thing asked of Deep Research and what came of it: a report, or an
 *  answer to a question about one. */
export const ResearchRound = memo(function ResearchRound({ r, live, reading, free, onAgain, onFound, notify }: {
  r: Round;
  /** While it is this one that runs. */
  live: Live | null;
  reading: number | null;
  /** The model can be asked for something now. */
  free: boolean;
  onAgain: (r: Round) => void;
  /** Write it from what it had found when it ended. */
  onFound: (r: Round) => void;
  notify: (kind: "warn" | "error", text: string) => void;
}) {
  const { t, lang } = useI18n();
  const body = useRef<HTMLDivElement>(null);
  const running = r.state === "running";
  const ask = r.kind === "ask";
  const title = headingOf(r.report) || r.topic || t("kbReportTitle");
  const whole = () => withReferences(r.report, r.sources, t("drSourcesHead"));
  const trail = (running && !(r.report && (ask || r.kind === "kb"))) || r.state === "stopped" || r.trace.steps.length > 0;

  async function saveMd() {
    const name = title.replace(/[\\/:*?"<>|\n]+/g, "_").slice(0, 60);
    try {
      await exportTextFile(`${name}.md`, headingOf(r.report) ? whole() : `# ${title}\n\n${whole()}`, "md");
    } catch (e) {
      notify("error", e instanceof Error ? e.message : String(e));
    }
  }

  /** The report as it is on the page, with its sources written out. */
  async function savePdf() {
    const drawn = body.current?.querySelector(".answer");
    if (!drawn) return;
    const answer = drawn.cloneNode(true) as HTMLElement;
    // Its tables and headings take their look from what it stands in.
    const bubble = drawn.parentElement!.cloneNode(false) as HTMLElement;
    bubble.append(answer);
    // Its title is the page's own.
    const own = headingOf(r.report) ? answer.querySelector("h1, h2") : null;
    own?.remove();
    answer.querySelectorAll(".cite-pop").forEach((n) => n.remove());
    if (r.sources.length) {
      const h = document.createElement("h2");
      h.textContent = t("drSourcesHead");
      const list = document.createElement("ol");
      for (const s of r.sources) {
        const li = document.createElement("li");
        li.append(s.title);
        if (s.url) {
          const a = document.createElement("a");
          a.href = s.url;
          a.textContent = s.url;
          li.append(document.createElement("br"), a);
        }
        list.append(li);
      }
      answer.append(h, list);
    }
    const page = document.createElement("div");
    page.className = "chat is-thread";
    const msg = document.createElement("div");
    msg.className = "msg assistant is-reply";
    msg.append(bubble);
    page.append(msg);
    try {
      const out = await exportPage(page, title, lang, true);
      await exportPdfFile(`${out.safe}.pdf`, out.html, out.title, out.background);
    } catch (e) {
      console.error(e);
      notify("error", typeof e === "string" && e ? e : t("exportFailed"));
    }
  }

  return (
    <div className="is-round" data-rid={r.id}>
      {r.topic && (
        <div className="msg user">
          <div className="bubble" data-copy={r.topic}>
            <UserText content={r.topic} expandLabel={t("expandAll")} collapseLabel={t("collapseText")} />
          </div>
          <div className="user-actions">
            <UserCopy content={r.topic} title={t("copyMsg")} />
          </div>
        </div>
      )}
      <div className="msg assistant is-reply dr-reply" ref={body}>
        <Exit ms={260} collapse>{trail && <Trail r={r} live={live} reading={reading} />}</Exit>
        {r.report && <AssistantMessage content={r.report} streaming={running} sources={r.sources} hideThinking />}
        {r.cut && <div className="dr-note">{t("drCut")}</div>}
        {(r.nothing || r.error) && <div className="dr-note err">{r.error || t(r.kind === "kb" ? "kbReportNothing" : "drNothing")}</div>}
        {!running && r.report && r.sources.length > 0 && <Sources sources={r.sources} />}
        {!running &&
          (ask && r.report ? (
            <div className="msg-foot">
              <div className="msg-actions">
                <UserCopy content={whole} title={t("copyTitle")} />
              </div>
              {r.by && <span className="msg-model">{r.by}</span>}
            </div>
          ) : (
            <div className="dr-actions">
              {r.report && (
                <>
                  <UserCopy content={whole} title={t("copyTitle")} label={t("copy")} />
                  <button className="is-btn" onClick={() => void savePdf()}>
                    <Icon name="download" size={13} /> {t("drExportPdf")}
                  </button>
                  <button className="is-btn" onClick={() => void saveMd()}>
                    <Icon name="download" size={13} /> {t("drExportMd")}
                  </button>
                </>
              )}
              {r.kind === "report" && r.state !== "done" && r.kept && (
                <button className="is-btn" onClick={() => onFound(r)} disabled={!free}>
                  <Icon name="page" size={13} /> {t("drWriteFound")}
                </button>
              )}
              <button className="is-btn" onClick={() => onAgain(r)} disabled={!free}>
                <Icon name="refresh" size={13} /> {t(ask ? "podcastRetry" : r.kind === "kb" ? "kbReportRegen" : "drAgain")}
              </button>
              {r.report && r.by && <span className="msg-model">{r.by}</span>}
            </div>
          ))}
      </div>
    </div>
  );
});
