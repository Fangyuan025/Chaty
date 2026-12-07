/**
 * What a system notification says of a finished reply (src-tauri notify.rs):
 * the start of the answer as plain words — no thought before it, no Markdown
 * marks, no code unless there is nothing else.
 */
import { answerOnly } from "./voiceText";

/** The answer's opening, as one plain line of at most `max` characters. */
export function notePreview(text: string, max = 160): string {
  const answer = answerOnly(text);
  const fences = /```[^\n]*\n?([\s\S]*?)(?:```|$)/g;
  let prose = answer.replace(fences, " ");
  if (!plain(prose)) {
    // All code: its first line, then.
    const m = /```[^\n]*\n?([\s\S]*?)(?:```|$)/.exec(answer);
    prose = m ? (m[1].split("\n").find((l) => l.trim()) ?? "") : "";
  }
  const line = plain(prose);
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

function plain(md: string): string {
  return md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/【\d+】/g, "")
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/^\s*\|?\s*:?-{3,}.*$/gm, " ")
    .replace(/\|/g, " ")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|\s)[*_](\S)/g, "$1$2")
    .replace(/(\S)[*_](?=\s|$|[.,;:!?，。；：！？])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}
