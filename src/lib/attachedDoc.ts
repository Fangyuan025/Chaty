/**
 * What a chat is given of a document attached to it, and of a page whose link
 * is in a question: as much as the model's window can take, and where that is
 * not all of it, both the model and the user are told how far it goes.
 *
 * A document was cut at 9,000 characters whatever the window — three pages of
 * a contract of forty, the whole count beside its name — and what was asked of
 * the rest was answered from the three.
 */
import { contextLimit, textTokens } from "./ctxBudget";
import type { Attachment } from "./ipc";

/** A window to go by where the model does not say. */
const SOME_WINDOW = 8192;

/** What a document may take of the window, in tokens: the larger part of what
 *  a conversation has; the rest is what is said about it. */
export function docRoom(nCtx: number | null | undefined): number {
  return Math.floor(contextLimit(nCtx || SOME_WINDOW) * 0.6);
}

/** The tokens of one character, on the careful side. Not calibrated by the
 *  replies so far, as other estimates are: a document stands at the head of
 *  the prompt, and one cut elsewhere on the next turn would have the whole
 *  conversation read again. */
function cost(code: number): number {
  if (code > 0xffff) return 2;
  return code >= 0x2e80 ? 0.9 : 1 / 3.3;
}

/** `text`, or as much of its start as `tokens` holds, ended at a line's or a
 *  sentence's end where one is near. */
export function fitText(text: string, tokens: number): string {
  let left = tokens;
  let end = 0;
  for (const ch of text) {
    left -= cost(ch.codePointAt(0) ?? 0);
    if (left < 0) break;
    end += ch.length;
  }
  if (end >= text.length) return text;
  const cut = text.slice(0, end);
  const near = cut.slice(Math.floor(cut.length * 0.95));
  const stop = Math.max(near.lastIndexOf("\n"), ...["。", "！", "？", ". "].map((s) => near.lastIndexOf(s)));
  return stop < 0 ? cut : cut.slice(0, cut.length - near.length + stop + 1).trimEnd();
}

/** The part of a document a model with this window is given. */
export function fitDoc(doc: Attachment, nCtx: number | null | undefined): string {
  return fitText(doc.text, docRoom(nCtx));
}

/** How many of a scan's pages go to a model with this window, each about what
 *  a picture costs. */
export function fitPages(doc: Attachment, nCtx: number | null | undefined): string[] {
  return (doc.images ?? []).slice(0, Math.max(2, Math.floor(docRoom(nCtx) / 1200)));
}

/** A document as the system message carries it: `intro`, its text, and where
 *  not all of it is there, that. */
export function docPart(doc: Attachment, nCtx: number | null | undefined, intro: string, zh: boolean): string {
  const text = fitDoc(doc, nCtx);
  if (text.length >= doc.text.length && !doc.truncated) return intro + text;
  const total = Math.max(doc.chars, doc.text.length);
  return (
    intro +
    text +
    (zh
      ? `\n\n[文件共 ${total} 字,以上只是前 ${text.length} 字,后面的放不下。问到后面的内容时,直说你没有看到那部分。]`
      : `\n\n[The file has ${total} characters; the above is the first ${text.length}, the rest did not fit. Asked about what comes after, say that you have not seen it.]`)
  );
}

/** What a document takes of the conversation's room, in tokens. */
export function docTokens(doc: Attachment | null, nCtx: number | null | undefined): number {
  return doc ? textTokens(fitDoc(doc, nCtx)) : 0;
}

/** The document a conversation is about, as it is kept with it. A picture is
 *  part of the message it went with, and is not kept here. */
export function keepDoc(doc: Attachment | null): string {
  if (!doc?.text.trim() || doc.kind === "vision") return "";
  const { name, kind, text, chars, truncated } = doc;
  return JSON.stringify({ name, kind, text, chars, truncated });
}

export function keptDoc(json: string): Attachment | null {
  try {
    const d = JSON.parse(json || "null") as Attachment | null;
    return d && typeof d.name === "string" && typeof d.text === "string" && d.text ? d : null;
  } catch {
    return null;
  }
}

/** The links in a question, as they were meant: the full stop or comma that
 *  ends the sentence is no part of the address, nor is a bracket opened
 *  before it. */
export function linksIn(text: string, most = 3): string[] {
  const found = text.match(/https?:\/\/[^\s）】"'<>，。、；！？「」《》]+/g) ?? [];
  const clean = found.map((u) => {
    let url = u;
    for (;;) {
      const last = url.slice(-1);
      if (/[.,;:!?*`]/.test(last) || (last === ")" && url.split(")").length > url.split("(").length) || (last === "]" && !url.includes("["))) url = url.slice(0, -1);
      else return url;
    }
  });
  return [...new Set(clean)].filter((u) => u.length > 10).slice(0, most);
}
