import { useEffect, useRef, useState } from "react";
import { useI18n } from "../lib/i18n";
import { prefillPct, readLeft, readLeftShown, type ReadMark } from "../lib/prefill";

/** How far the read is, once it has gone on long enough to be worth showing:
 *  a short one was over as its ring appeared, a flicker before each reply. */
export function usePrefill(frac: number | null | undefined): number | null {
  const reading = frac != null;
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    if (!reading) return;
    const wait = setTimeout(() => setLasting(true), 350);
    return () => {
      clearTimeout(wait);
      setLasting(false);
    };
  }, [reading]);
  return lasting && reading ? frac : null;
}

/** About how long the read still takes, beside its ring: a long document is
 *  minutes of it, and a percentage alone did not say which. */
export function PrefillLeft({ frac }: { frac: number }) {
  const { t } = useI18n();
  const marks = useRef<ReadMark[]>([]);
  const [shown, setShown] = useState<number | null>(null);
  useEffect(() => {
    const m = marks.current;
    // Another read: it starts over.
    if (m.length && frac < m[m.length - 1].frac) m.length = 0;
    if (m.length && frac === m[m.length - 1].frac) return;
    m.push({ at: performance.now(), frac });
    setShown((was) => readLeftShown(was, readLeft(m)));
  }, [frac]);
  if (shown === null) return null;
  return <span className="cm-prefill-left">{shown > 90 ? t("readLeftMin", { n: Math.round(shown / 60) }) : t("readLeftSec", { n: shown })}</span>;
}

/** Circular prompt-processing progress: a small ring that fills 0→100% while a
 *  long prompt is prefilling (the silent gap before tokens stream), plus the
 *  percentage. Replaces the generic spinner whenever progress is known.
 *
 *  The number is the engine's report as `prefillPct` gives it — the same one
 *  the folded run's line shows. Reports come per decode batch, seconds apart
 *  on a big prompt; the arc eases between them (`.cm-prefill-arc`), the
 *  number never runs ahead of what was read. */
export function PrefillRing({ frac, size = 16 }: { frac: number; size?: number }) {
  const r = (size - 3) / 2; // stroke 2.5 + hairline padding
  const c = 2 * Math.PI * r;
  const pct = prefillPct(frac);
  return (
    <span className="cm-prefill" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border-strong)" strokeWidth="2.5" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - pct / 100)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          className="cm-prefill-arc"
        />
      </svg>
      <span className="cm-prefill-pct">{pct}%</span>
    </span>
  );
}
