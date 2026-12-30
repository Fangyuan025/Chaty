// What a run waits on you for — a change, a command, a folder outside the
// workspace, sudo, a question of its own — on a card that stands on the
// message box. It was a window over the page, the page blurred behind it:
// what you were asked about could not be read, nor scrolled back to.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { argContent, argEdits, argNew, argOld, argPath, type ToolCall } from "../lib/agentLoop";
import { allowKeyFor, toolSummary } from "../lib/codeTurn";
import { changeCounts } from "../lib/diff";
import { composer, givesBack } from "../lib/focus";
import { useI18n } from "../lib/i18n";
import { agentReadFileRaw } from "../lib/ipc";
import { DiffStat } from "./DiffStat";
import { DiffView } from "./DiffView";

export type Approval = {
  call: ToolCall;
  resolve: (ok: boolean | "plan") => void;
  /** Asked while the call is still being written: only its file is known. */
  early?: boolean;
};

/** A key an answer has, after its words. */
const Key = ({ children }: { children: ReactNode }) => (
  <kbd className="ask-key" aria-hidden="true">
    {children}
  </kbd>
);

function Card({
  title,
  of,
  counts,
  danger,
  children,
  foot,
}: {
  title: string;
  /** What it is about, beside the title: a file. */
  of?: string;
  counts?: { added: number; removed: number } | null;
  danger?: boolean;
  children?: ReactNode;
  foot?: ReactNode;
}) {
  return (
    <div className={`ask-card${danger ? " danger" : ""}`} role="group" aria-label={title}>
      <div className="ask-head">
        <span className="ask-title">{title}</span>
        {of && (
          <span className="ask-of" title={of}>
            {/* Its end says which file it is: cut at the start, if at all. */}
            <bdi>{of}</bdi>
          </span>
        )}
        {counts && (counts.added > 0 || counts.removed > 0) && (
          <span className="cm-step-diffstat">
            <DiffStat added={counts.added} removed={counts.removed} />
          </span>
        )}
      </div>
      {children && <div className="ask-body">{children}</div>}
      {foot && <div className="ask-foot">{foot}</div>}
    </div>
  );
}

type Part = { before: string; after: string };

/** The parts of a file a call changes. For a file written whole, `old` is
 *  what is there now — null until that is known. */
function partsOf(call: ToolCall, old: string | null): Part[] {
  if (call.name === "write_file") return [{ before: old ?? "", after: argContent(call.args) }];
  if (call.name !== "edit_file" && call.name !== "multi_edit") return [];
  const edits = argEdits(call.args);
  return edits.length > 0
    ? edits.map((e) => ({ before: e.old_string, after: e.new_string }))
    : [{ before: argOld(call.args), after: argNew(call.args) }];
}

export function ApprovalCard({
  ask,
  onAnswer,
}: {
  ask: Approval;
  /** `always`: nor ask about its like again in this session. */
  onAnswer: (ok: boolean, always?: boolean) => void;
}) {
  const { t } = useI18n();
  const { call, early } = ask;
  const command = call.name === "bash" || call.name === "bash_bg" || call.name === "bg_input";
  const path = command ? "" : argPath(call.args);
  // A file written over one that is there is a change to it, and showed as
  // all new: what goes was not to be seen before saying yes to it.
  const whole = call.name === "write_file" && !early;
  const [old, setOld] = useState<string | null>(null);
  const [read, setRead] = useState(false);
  useEffect(() => {
    if (!whole) return;
    let gone = false;
    agentReadFileRaw(path)
      .then((text) => !gone && setOld(text))
      .catch(() => {})
      .finally(() => !gone && setRead(true));
    return () => {
      gone = true;
    };
  }, [whole, path]);
  const parts = useMemo(() => (early || (whole && !read) ? [] : partsOf(call, old)), [call, early, whole, read, old]);
  const each = useMemo(() => parts.map((p) => changeCounts(p.before, p.after)), [parts]);
  const counts = each.length ? each.reduce((a, b) => ({ added: a.added + b.added, removed: a.removed + b.removed })) : null;
  return (
    <Card
      title={t(command ? "cmApproveBash" : "cmApproveWrite")}
      of={path || undefined}
      counts={counts}
      foot={
        <>
          <button className="ask-always" onClick={() => onAnswer(true, true)}>
            {call.name === "bash" || call.name === "bash_bg"
              ? t("cmAllowAlwaysCmd", { cmd: allowKeyFor(call).slice(4) })
              : t("cmAllowAlwaysEdits")}
          </button>
          <button className="ask-no" onClick={() => onAnswer(false)}>
            {t("cmDeny")}
            <Key>esc</Key>
          </button>
          <button className="ask-yes" onClick={() => onAnswer(true)}>
            {t("cmAllow")}
            <Key>↵</Key>
          </button>
        </>
      }
    >
      {early ? (
        <div className="ask-note">{t("cmApproveWriting")}</div>
      ) : parts.length > 0 ? (
        parts.map((p, i) => (
          <div key={i} className="ask-part">
            {parts.length > 1 && <div className="ask-part-n">{t("cmEditN").replace("{n}", String(i + 1))}</div>}
            <DiffView before={p.before} after={p.after} total={each[i].added + each[i].removed} className="ask-diff" />
          </div>
        ))
      ) : whole ? null : (
        // For a command this is the whole command ("$ …").
        <pre className="ask-cmd">{command || !path ? toolSummary(call) : String(call.args.url ?? toolSummary(call))}</pre>
      )}
    </Card>
  );
}

export function DirCard({ dir, onAnswer }: { dir: string; onAnswer: (ok: boolean) => void }) {
  const { t } = useI18n();
  return (
    <Card
      title={t("cmDirAskTitle")}
      foot={
        <>
          <button className="ask-no" onClick={() => onAnswer(false)}>
            {t("cmDeny")}
            <Key>esc</Key>
          </button>
          <button className="ask-yes" onClick={() => onAnswer(true)}>
            {t("cmDirAllow")}
            <Key>↵</Key>
          </button>
        </>
      }
    >
      <pre className="ask-cmd">{dir}</pre>
      <div className="ask-note">{t("cmDirAskHint")}</div>
    </Card>
  );
}

/** sudo: said yes to by a click alone, and Deny is the button that stands
 *  out. The password is masked, and gone with the card. */
export function SudoCard({ cmd, onAnswer }: { cmd: string; onAnswer: (ok: boolean, password?: string) => void }) {
  const { t } = useI18n();
  const [pw, setPw] = useState("");
  // Not from a message half written: the rest of it went in here, and its
  // Enter said yes.
  const [mine] = useState(() => !composer()?.value);
  return (
    <Card
      danger
      title={t("cmSudoTitle")}
      foot={
        <>
          <button className="ask-no" onClick={() => onAnswer(true, pw || undefined)}>
            {t("cmSudoAllow")}
          </button>
          <button className="ask-yes" onClick={() => onAnswer(false)}>
            {t("cmDeny")}
            <Key>esc</Key>
          </button>
        </>
      }
    >
      <pre className="ask-cmd">{cmd}</pre>
      <div className="ask-note">{t("cmSudoHint")}</div>
      <input
        type="password"
        ref={givesBack}
        className="ask-pw"
        autoFocus={mine}
        autoComplete="off"
        placeholder={t("cmSudoPwPlaceholder")}
        value={pw}
        onChange={(e) => setPw(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          onAnswer(true, pw || undefined);
        }}
      />
      <div className="ask-note faint">{t("cmSudoPwNote")}</div>
    </Card>
  );
}

/** A question the model puts: its own answers to pick from, by a click or a
 *  digit — and any other is typed in the message box under it. */
export function QuestionCard({ question, options, onAnswer }: { question: string; options: string[]; onAnswer: (choice: string) => void }) {
  return (
    <Card title={question}>
      {options.length > 0 && (
        <div className="ask-options">
          {options.map((opt, i) => (
            <button key={i} className="ask-option" onClick={() => onAnswer(opt)}>
              <span className="ask-option-n">{i + 1}</span>
              <span className="ask-option-text">{opt}</span>
            </button>
          ))}
        </div>
      )}
    </Card>
  );
}
