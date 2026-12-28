// Waiting for a page.
//
// A model that wants to see a minute run out has no way to wait: it read the
// page every few seconds until it was out of steps, or pressed start and pause
// by turns. Reading a page again on which nothing but a clock has moved is
// taken for what it is, and waits.

/** The lines two readings of a page differ on, where all that changed is the
 *  numbers in a few of them: a clock running. Null for anything else. */
export function ticking(before: string, now: string): Set<number> | null {
  const a = before.split("\n");
  const b = now.split("\n");
  if (a.length !== b.length) return null;
  const still = (l: string) => l.replace(/\d+/g, "0");
  const moved = new Set<number>();
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (still(a[i]) !== still(b[i]) || moved.size === 4) return null;
    moved.add(i);
  }
  return moved.size ? moved : null;
}

/** The seconds left on the clock that has run down between two readings, its
 *  parts on one line or on three. Null where none has: one that counts up, or
 *  a bare number. */
export function countdown(before: string, now: string): number | null {
  const clocks = (page: string) =>
    [...page.matchAll(/(?<!\d)(\d{1,3})\s*:\s*([0-5]\d)(?:\s*:\s*([0-5]\d))?(?!\d)/g)].map((m) =>
      m[3] === undefined ? Number(m[1]) * 60 + Number(m[2]) : Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]),
    );
  const was = clocks(before);
  const is = clocks(now);
  if (was.length !== is.length) return null;
  const i = is.findIndex((v, k) => v < was[k]);
  return i < 0 ? null : is[i];
}

/** How many looks in a row wait, and how long one of them may. */
const MAX_WAITS = 5;
const LONGEST = 45;

/** How long the `nth` look in a row waits, in milliseconds: until the
 *  countdown is over, where there is one and that is soon, and otherwise a
 *  little longer each time. 0 where waiting will not do it. */
export function waitFor(left: number | null, nth: number): number {
  if (nth > MAX_WAITS) return 0;
  if (left === null) return Math.min(30, 8 * 2 ** (nth - 1)) * 1000;
  return left > LONGEST * 3 ? 0 : Math.min(LONGEST, left + 2) * 1000;
}

/** A page whose clock is all that moves, watched until something else on it
 *  does, or the clock stops, or the time is up. */
export async function watchPage(page: string, clock: Set<number>, ms: number, read: () => Promise<string>, over: () => boolean): Promise<string> {
  const until = Date.now() + ms;
  let last = page;
  let stood = 0;
  while (Date.now() < until && !over()) {
    await new Promise((r) => setTimeout(r, 1000));
    const now = await read().catch(() => "");
    if (!now) break;
    const moved = now === last ? null : ticking(last, now);
    stood = now === last ? stood + 1 : 0;
    last = now;
    // Two looks alike: it is not running any more.
    if (stood >= 2 || (!stood && ![...(moved ?? [-1])].every((i) => clock.has(i)))) break;
  }
  return last;
}

export function waitedNote(seconds: number, lang: "zh" | "en"): string {
  return lang === "zh"
    ? `(读之前替你等了 ${seconds} 秒。还没等到就再读一次。)`
    : `(Waited ${seconds} s for you before this reading. If it is not there yet, read again.)`;
}

/** For a countdown with longer to go than a turn can wait. The page may be
 *  read for something else that is looked for on it: told only of the
 *  countdown, Qwen3.5 9B left off looking for a button and set about that. */
export function tooLongNote(left: number | null, lang: "zh" | "en"): string {
  const at = left === null ? "" : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  return lang === "zh"
    ? `页面上只有时间在走${at ? `(还剩 ${at})` : ""},别的都和上次读到的一样,再读也一样。如果在找某个按钮或内容:页面上能点能填的都已经列出来了,要看源码就用 read_file 读它的文件。如果在等时间走完:这一轮等不到,不用再等。该试的都试过了,就直接用文字答复用户,并说明走完之后的表现没有实测。`
    : `Only the time on the page has moved${at ? ` (${at} to go)` : ""}; all else is as it was last read, and will be again. If you are looking for a button or some words: all that can be clicked or filled in is listed already, and the source is in its file, for read_file. If you are waiting for the time to run out: it will not in this turn, so do not wait. If what needed trying has been tried, answer the user in words, and say that the end of it was not.`;
}
