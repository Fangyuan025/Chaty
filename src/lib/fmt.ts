// The app's ONE set of number formatters. Before this module, byte sizes had
// two competing implementations — Settings divided by 1e9, the model store by
// 1<<30 — so the same 35 GB model read ~2.4 GB smaller in one screen than the
// other. Every size in the UI now goes through fmtBytes.

/** Bytes → human string, DECIMAL units (1 GB = 1e9 B) — matching Finder,
 *  Hugging Face, and every download page a model size gets compared against. */
export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} KB`;
  return `${Math.round(n)} B`;
}

/** Large counts → compact string (download counters, token tallies). */
export function fmtCount(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "";
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
}

/** Backend-reported megabyte figures (model sizeMb, ramMb, vramMb) → "X.X GB".
 *  One rounding convention: the info panel used 2 decimals while every other
 *  surface used 1, so the same model read "21.29 GB" and "21.3 GB" at once. */
export function fmtGbFromMb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return "";
  return `${(mb / 1024).toFixed(1)} GB`;
}

/** A conversation's title from its first message: one line of at most `most`
 *  characters, ending with a word and an ellipsis where there was more —
 *  "a city folk song on a summer night, acou" stood in the header. Sessions of
 *  every kind are named so. `empty`: what one without words is called. */
export function convTitle(text: string, empty: string, most = 40): string {
  const line = text.replace(/\s+/g, " ").trim();
  const chars = [...line]; // whole characters: an emoji is two units of a string
  if (chars.length <= most) return line || empty;
  let cut = chars.slice(0, most - 1).join("");
  // Back to the end of a word, unless that takes most of it away.
  if (/[\p{L}\p{N}]$/u.test(cut) && /^[a-z\u00c0-\u024f\u0400-\u04ff\d'’-]/i.test(chars[most - 1])) {
    const at = cut.lastIndexOf(" ");
    if (at >= most / 2) cut = cut.slice(0, at);
  }
  return `${cut.replace(/[\s,,、;;::.。(([“"'—-]+$/u, "")}…`;
}
