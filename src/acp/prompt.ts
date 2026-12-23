/** What the user sent, from the protocol's blocks to a turn's text and
 *  pictures. */

import { readAttachment } from "../lib/ipc";

export interface Said {
  /** What the user wrote, for the transcript. */
  text: string;
  /** What came with it, as text, for the model: files, the editor's notes. */
  context: string;
  images: string[];
  attachments: { name: string; kind: string; path?: string }[];
}

type Block = Record<string, unknown>;

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/bmp": "bmp" };
/** The most of one attached file that goes with a message; the agent reads
 *  the rest itself. */
const FILE_CHARS = 9000;

/** The path a file:// address names; anything else as it is. */
export function pathOf(uri: string): string {
  if (!/^file:\/\//i.test(uri)) return uri;
  let p = uri.replace(/^file:\/\/(localhost(?=\/))?/i, "").replace(/[?#].*$/, "");
  try {
    p = decodeURIComponent(p);
  } catch {
    /* a stray % in a name */
  }
  return /^\/[A-Za-z]:/.test(p) ? p.slice(1).replace(/\//g, "\\") : p;
}

/** What the editor put around the user's words. ACP has no place for an
 *  editor's own instructions, so T3 Code sends them in the user's first
 *  message, `<t3_code_instructions>…` before `<user_request>…`, and a
 *  `<runtime_info>…` after; what a mention of another thread stands for is
 *  a `<t3_context>…` below their words. The model reads them all; the user
 *  said only their own. */
export function apart(text: string): { said: string; notes: string } {
  const asked = /^([\s\S]*?)<user_request>\r?\n?([\s\S]*?)\r?\n?<\/user_request>([\s\S]*)$/.exec(text);
  const named = asked && /^([\s\S]*?)\s*(<([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?:\s[^<>]*)?>[\s\S]*<\/\3>)\s*$/.exec(asked[2]);
  let said = named?.[1].trim() ? named[1] : asked ? asked[2] : text;
  const notes = asked ? [asked[1], asked[3], ...(named?.[1].trim() ? [named[2]] : [])] : [];
  // A tag with an underscore is no HTML anyone would ask about. One that is
  // all there is was meant to be read.
  const lead = /^\s*<([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?:\s[^<>]*)?>[\s\S]*?<\/\1>/;
  for (let m = asked ? null : lead.exec(said); m && said.slice(m[0].length).trim(); m = lead.exec(said)) {
    notes.push(m[0]);
    said = said.slice(m[0].length);
  }
  return { said: said.trim(), notes: notes.map((n) => n.trim()).filter(Boolean).join("\n\n") };
}

const nameOf = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

export async function readPrompt(
  blocks: Block[],
  opts: { vision: boolean; zh: boolean; save: (data: string, ext: string) => Promise<string> },
): Promise<Said> {
  const words: string[] = [];
  const context: string[] = [];
  const images: string[] = [];
  const attachments: Said["attachments"] = [];
  const label = opts.zh ? "附件" : "Attachment";
  const picture = async (data: string, mime: string, uri?: string) => {
    const path = await opts.save(data, EXT[mime] ?? "png");
    const name = uri ? nameOf(pathOf(uri)) : nameOf(path);
    if (opts.vision) images.push(path);
    else {
      // The model sees no pictures: what is written in it, then.
      const read = await readAttachment(path).catch(() => null);
      context.push(
        read?.text.trim()
          ? `【${label} ${name}】\n${read.text.slice(0, FILE_CHARS)}`
          : opts.zh
            ? `【${label} ${name}】(一张图片;当前模型看不了图,也没有从里面读到文字)`
            : `【${label} ${name}】 (a picture; this model cannot see pictures and no text was found in it)`,
      );
    }
    attachments.push({ name, kind: opts.vision ? "vision" : "image", path });
  };
  for (const b of blocks) {
    if (b.type === "text") words.push(String(b.text ?? ""));
    else if (b.type === "image" && typeof b.data === "string") await picture(b.data, String(b.mimeType ?? ""), b.uri as string | undefined);
    else if (b.type === "resource_link") {
      const path = pathOf(String(b.uri ?? ""));
      words.push(path.includes(" ") ? `\`${path}\`` : path);
      attachments.push({ name: String(b.name ?? nameOf(path)), kind: "doc", path });
    } else if (b.type === "resource") {
      const r = (b.resource ?? {}) as Block;
      const path = pathOf(String(r.uri ?? ""));
      if (typeof r.text === "string") {
        const cut = r.text.length > FILE_CHARS;
        const more = opts.zh ? "…(后面还有,需要时用 read_file 读)" : "… (there is more: read_file has the rest)";
        context.push(`【${label} ${path}】\n${r.text.slice(0, FILE_CHARS)}${cut ? `\n${more}` : ""}`);
        attachments.push({ name: nameOf(path), kind: "doc", path });
      } else if (typeof r.blob === "string" && String(r.mimeType ?? "").startsWith("image/")) {
        await picture(r.blob, String(r.mimeType), String(r.uri ?? ""));
      }
    }
  }
  const { said, notes } = apart(joined(words));
  return { text: said, context: [notes, ...context].filter(Boolean).join("\n\n"), images, attachments };
}

/** A file or a thread T3 Code writes as a link, by its name: for a title. */
export function unlinked(text: string): string {
  return text.replace(/\[(?:Thread: )?([^\][]+?)(?:; ref=[^\][]*\]|\]\([^()\s]*\))/g, "$1");
}

/** Text and the files named within it, as one text: a link between two
 *  pieces of a sentence stands where it was put. */
function joined(words: string[]): string {
  let out = "";
  for (const w of words) out += out && !/\s$/.test(out) && !/^\s/.test(w) ? ` ${w}` : w;
  return out;
}

/** Whether an answer given in plan mode is a plan, with headings or steps to
 *  carry out, and not a plain answer to a question asked meanwhile: asking
 *  "carry it out?" holds the editor's message box. */
export function isPlan(answer: string): boolean {
  const prose = answer.replace(/^(```|~~~)[\s\S]*?^\1/gm, "");
  return (prose.match(/^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|\d+、|\*\*[^*]+\*\*[::]?\s*$)/gm) ?? []).length >= 2;
}
