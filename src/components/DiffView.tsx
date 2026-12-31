import { useMemo, useState } from "react";
import { diffLines, foldUnchanged, type DiffRow } from "../lib/diff";
import { useHeightOnChange } from "../lib/smoothHeight";
import { useI18n } from "../lib/i18n";

type Contents = { before: string; after: string };

/** Rows a long diff shows before it is asked for the rest. */
const FIRST_ROWS = 400;

const Row = ({ row }: { row: DiffRow }) => (
  <div className={`cm-dl ${row.kind}`}>
    <span className="cm-dl-mark">{row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}</span>
    {row.text}
  </div>
);

/** Lines that did not change, between two changes: how many there are, and
 *  the lines themselves once asked for. */
function Gap({ rows }: { rows: DiffRow[] }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  if (open) return rows.map((r, i) => <Row key={i} row={r} />);
  return (
    <button type="button" className="cm-dl gap" onClick={() => setOpen(true)}>
      <span className="cm-dl-mark">⋯</span>
      {t("cmDiffSame", { n: rows.length })}
    </button>
  );
}

/**
 * A file's change as diff rows — a step card's, or a turn's changed file.
 *
 * Long diffs render their first few hundred rows and say how much is left;
 * that line opens the rest. Between two changes far apart, the lines that did
 * not change are folded away. When the contents on hand were themselves cut
 * short (a step card keeps a capped copy of a big file), `loadFull` fetches
 * the whole of both sides first.
 */
export function DiffView({
  before,
  after,
  total,
  className,
  loadFull,
}: {
  before: string;
  after: string;
  /** Changed lines in all, for the line that offers the rest. */
  total: number;
  className?: string;
  /** The uncut contents, when the ones given were capped. */
  loadFull?: () => Promise<Contents | null>;
}) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  const preRef = useHeightOnChange<HTMLPreElement>(all);
  const [full, setFull] = useState<Contents | null>(null);
  const [loading, setLoading] = useState(false);
  const src = full ?? { before, after };
  const every = useMemo(() => foldUnchanged(diffLines(src.before, src.after, Infinity).rows), [src.before, src.after]);
  const rows = all || every.length <= FIRST_ROWS ? every : every.slice(0, FIRST_ROWS);
  const more = !all && (rows.length < every.length || (!!loadFull && !full));
  const expand = async () => {
    if (loading) return;
    if (loadFull && !full) {
      setLoading(true);
      const got = await loadFull().catch(() => null);
      setLoading(false);
      if (got) setFull(got);
    }
    setAll(true);
  };
  return (
    <pre ref={preRef} className={`cm-diff${className ? ` ${className}` : ""}`}>
      <div className="cm-rows">
        {rows.map((r, i) => (r.kind === "gap" ? <Gap key={i} rows={r.rows} /> : <Row key={i} row={r} />))}
        {more && (
          <button type="button" className="cm-dl ctx cm-dl-more" onClick={() => void expand()} disabled={loading}>
            {loading ? "…" : t("cmDiffMore").replace("{n}", String(total))}
          </button>
        )}
      </div>
    </pre>
  );
}
