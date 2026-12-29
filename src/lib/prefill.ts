/** Prompt processing as a whole percent, the one number every place shows it
 *  — the ring in chat and under Code's composer, the folded run's line: what
 *  the engine has reported, never ahead of it, and 100 only once the whole
 *  prompt is read. The ring used to run its own number — crept ahead of the
 *  report between events and held under 100 — so it read a few percent off
 *  the line beside it, and at the end flickered 99, 100, 99, 100 as the creep
 *  cap and the report took turns. */
export function prefillPct(frac: number): number {
  if (!Number.isFinite(frac)) return 0;
  return Math.floor(Math.min(1, Math.max(0, frac)) * 100 + 1e-9);
}

/** Reports of a read so far: when each came (ms), and how far it was. */
export type ReadMark = { at: number; frac: number };

/** Seconds left of a read, by how fast its last stretch went — a long prompt
 *  is read slower the further in it is — or null while that cannot be told,
 *  or is too little to say. */
export function readLeft(marks: ReadMark[]): number | null {
  const last = marks[marks.length - 1];
  if (!last || last.at - marks[0].at < 2500) return null;
  const from = [...marks].reverse().find((m) => last.at - m.at >= 8000) ?? marks[0];
  const speed = (last.frac - from.frac) / (last.at - from.at);
  if (!(speed > 0)) return null;
  const left = (1 - last.frac) / speed / 1000;
  return left >= 8 ? left : null;
}

/** The time left as it is shown: tens of seconds, then minutes. One that was
 *  shown gives way to a shorter, and to a longer only when it is clearly off:
 *  a number that goes up and down says less than none. */
export function readLeftShown(shown: number | null, left: number | null): number | null {
  if (left === null) return null;
  const round = left > 90 ? Math.ceil(left / 60) * 60 : Math.ceil(left / 10) * 10;
  return shown !== null && round > shown && left < shown * 1.5 ? shown : round;
}
