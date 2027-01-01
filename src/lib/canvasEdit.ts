// Changing a page in the canvas: what the model is told, how what it writes
// is read, and how that goes into the page. Everything here is text in and
// text out — the app runs it, the live view draws from the same reading
// (canvasStream), and a bench can play real models through it.
import type { ChatMessage } from "./ipc";
import { fixInstruction, precheckScripts } from "./canvasSource";
import { textTokens } from "./ctxBudget";
import { diffLines } from "./diff";
import { answerOnly } from "./voiceText";

// ----- what the model writes ---------------------------------------------

export interface Edit {
  search: string;
  replace: string;
}
export interface ReadEdits {
  done: Edit[];
  /** The one still being written: `replace` is null while its first half is
   *  being copied. */
  active: { search: string; replace: string | null } | null;
  /** Blocks closed, or left for the next, with no second half: small models
   *  put what is new right after what they copied. */
  halves: string[];
}

const OPEN = /^\s*(?:<{4,}|-{5,})\s*SEARCH\b.*$/i;
const MID = /^={5,9}\s*$/;
const CLOSE = /^\s*(?:(?:>{4,}|\+{5,})\s*REPLACE\b.*|>{5,9}\s*)$/i;
/** A marker of which only the beginning has come: no line of the page. */
const BEGUN = /^\s*(?:<+\s*S?E?A?R?C?H?|={1,9}|>+\s*R?E?P?L?A?C?E?)$/i;

/** A side a model put in a fence of its own. */
function unfenced(lines: string[]): string[] {
  const last = lines.length - 1;
  if (last >= 1 && /^\s*```[\w-]*\s*$/.test(lines[0]) && /^\s*```\s*$/.test(lines[last])) return lines.slice(1, last);
  return lines;
}

/** The blocks of a reply, as far as it has come. Read a line at a time: a
 *  block whose second half is empty (something taken out) has its two markers
 *  on neighbouring lines, and one the model forgot to close ends where the
 *  next begins. */
export function readEdits(raw: string): ReadEdits {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const partial = lines.pop() ?? "";
  const done: Edit[] = [];
  const halves: string[] = [];
  let search: string[] | null = null;
  let replace: string[] | null = null;
  /** A second half that was followed by another: the last one is meant. */
  let first: string[] | null = null;
  const close = () => {
    if (replace && first && !replace.some((l) => l.trim())) replace = first;
    first = null;
    if (search && replace) done.push({ search: unfenced(search).join("\n"), replace: unfenced(replace).join("\n") });
    else if (search?.some((l) => l.trim())) halves.push(unfenced(search).join("\n"));
    search = replace = null;
  };
  const take = (line: string) => {
    if (OPEN.test(line)) {
      close();
      search = [];
    } else if (search && !replace) {
      if (MID.test(line)) replace = [];
      else if (CLOSE.test(line)) close();
      else search.push(line);
    } else if (search && replace) {
      if (CLOSE.test(line)) close();
      else if (/^={7}\s*$/.test(line)) {
        first = replace;
        replace = [];
      } else replace.push(line);
    }
  };
  lines.forEach(take);
  // The last line may be half of one: a marker counts once it can be nothing
  // else, and until then it is not shown as a line of the page.
  if (/^\s*(?:>{4,}|\+{5,})\s*REPLACE\b/i.test(partial)) take(partial);
  else if (partial && !BEGUN.test(partial)) take(partial);
  const s = search as string[] | null;
  const r = replace as string[] | null;
  return { done, active: s ? { search: s.join("\n"), replace: r ? r.join("\n") : null } : null, halves };
}

/** All the blocks of a finished reply. The last may lack its closing marker
 *  where the model ended of its own accord; one cut off in the middle is not
 *  a change. */
export function editsOf(raw: string, ended: boolean): Edit[] {
  const { done, active } = readEdits(raw);
  if (ended && active && active.replace !== null) {
    done.push({ search: active.search, replace: active.replace.replace(/\n?```\s*$/, "") });
  }
  return done;
}

/** What was meant as a change and has no second half, so that it cannot be
 *  told what is the page's and what is new. One that only copies the page
 *  changes nothing and is none. */
export function halvesOf(raw: string, ended: boolean, page: string): string[] {
  const { halves, active } = readEdits(raw);
  const all = ended && active && active.replace === null && active.search.trim() ? [...halves, active.search] : halves;
  return all.filter((h) => !findSpot(page, h));
}

/** A page written whole. `whole` is false where it was cut off, or leaves
 *  parts out with a remark ("the rest stays the same"). */
export function pageIn(raw: string, ended = true): { html: string; whole: boolean } | null {
  const text = raw.replace(/\r\n?/g, "\n");
  const start = text.search(/<!doctype html|<html[\s>]/i);
  if (start < 0) return null;
  let html = text.slice(start);
  const end = html.toLowerCase().lastIndexOf("</html>");
  let whole = end >= 0;
  if (whole) html = html.slice(0, end + "</html>".length);
  else {
    html = html.replace(/\n```[\s\S]*$/, "").trimEnd();
    if (ended && /<\/body>\s*$/i.test(html)) {
      html += "\n</html>";
      whole = true;
    }
  }
  if (/(?:<!--|\/\*|\/\/)\s*(?:\.{3}|…)?\s*(?:其余|其他|剩余|以下|以上|此处)[^\n]{0,24}(?:不变|相同|省略|保持|一致)|(?:<!--|\/\*|\/\/)\s*(?:\.{3}|…)?\s*(?:the )?(?:rest|remaining|other|existing|previous)\b[^\n]{0,40}(?:unchanged|same|as before|omitted)/i.test(html)) whole = false;
  return { html: html.trim(), whole };
}

/** Pull a single-file HTML document out of a reply: fenced or raw, and the
 *  first fence where there is no whole document. */
export function extractHtml(text: string): string {
  const fences = [...text.matchAll(/```(?:html|htm)?\s*\n?([\s\S]*?)```/gi)].map((m) => m[1]);
  const fromFence = fences.find((c) => /<!doctype|<html/i.test(c)) ?? fences[0];
  let html = (fromFence ?? text).trim();
  const start = html.search(/<!doctype html|<html/i);
  if (start >= 0) {
    const end = html.toLowerCase().lastIndexOf("</html>");
    html = end >= 0 ? html.slice(start, end + 7) : html.slice(start);
  }
  return html.trim();
}

// ----- into the page -------------------------------------------------------

interface Spot {
  at: number;
  end: number;
  /** What the lines put there are moved by, to stand where the old ones did. */
  indent?: { from: string; to: string };
}

const lead = (s: string) => /^[ \t]*/.exec(s)![0];
/** How two lines are held to be the same, the strictest first. Models copy a
 *  page with other indentation, and straighten its quotes. */
const SAME: ((s: string) => string)[] = [
  (s) => s.trimEnd(),
  (s) => s.trim(),
  (s) => s.replace(/[“”„]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ""),
];

/** Where the text a block replaces stands in the page. */
export function findSpot(html: string, search: string): Spot | null {
  if (!search.trim()) return null;
  const i = html.indexOf(search);
  if (i >= 0) return { at: i, end: i + search.length };
  // Line by line, blank lines aside.
  const rows: { text: string; at: number }[] = [];
  let at = 0;
  for (const text of html.split("\n")) {
    if (text.trim()) rows.push({ text, at });
    at += text.length + 1;
  }
  const want = search.split("\n").filter((l) => l.trim());
  for (const same of SAME) {
    const w = want.map(same);
    for (let r = 0; r + w.length <= rows.length; r++) {
      let k = 0;
      while (k < w.length && same(rows[r + k].text) === w[k]) k++;
      if (k < w.length) continue;
      const last = rows[r + w.length - 1];
      const from = lead(want[0]);
      const to = lead(rows[r].text);
      return { at: rows[r].at, end: last.at + last.text.replace(/\r$/, "").length, ...(from !== to ? { indent: { from, to } } : {}) };
    }
  }
  // A piece of a line, or lines broken elsewhere: the same words with other
  // white space between them.
  const words = search.trim().split(/\s+/);
  if (words.length > 1 && search.length < 4000) {
    const m = new RegExp(words.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+")).exec(html);
    if (m) return { at: m.index, end: m.index + m[0].length };
  }
  return null;
}

const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
/** What a piece of a page leaves open, or closes of what was open before it:
 *  two pieces that take each other's place agree in it. */
function openIn(text: string): string {
  let tags = 0;
  for (const m of text.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<(\/?)([a-z][\w-]*)\b[^>]*?(\/?)>/gi)) {
    if (!m[3] && !VOID.test(m[2])) tags += m[1] ? -1 : 1;
  }
  const count = (c: string) => text.split(c).length - 1;
  return `${tags} ${count("{") - count("}")}`;
}

/** Where the text a block replaces ends. Small models copy a line or two and
 *  then write the whole section, the page's own next lines with it: put in as
 *  it is, that section would stand there twice. Lines copied past the block's
 *  end belong to what it replaces — where one of them is found nowhere else in
 *  the page, or the block does not close what it opens without them, and both
 *  sides leave the same open. `live`: it is still being written, and shown by
 *  the lines alone. */
function endOf(html: string, spot: Spot, e: Edit, live: boolean): number {
  const nl = html.indexOf("\n", spot.end);
  if (nl < 0 || html.slice(spot.end, nl).trim()) return spot.end;
  const rows = (t: string) => t.split("\n").map((l) => l.trim()).filter(Boolean);
  const was = rows(e.search);
  const put = rows(e.replace);
  // Past what it says of its own lines.
  let i = 0;
  const whole = put.findIndex((_, k) => was.every((l, n) => put[k + n] === l));
  if (whole >= 0) i = whole + was.length;
  else {
    for (const l of was) {
      const k = put.indexOf(l, i);
      if (k >= 0 && k - i < 8) i = k + 1;
    }
  }
  if (i >= put.length) return spot.end;
  const next: { text: string; end: number }[] = [];
  let at = nl + 1;
  for (const l of html.slice(nl + 1).split("\n")) {
    if (next.length >= put.length - i + 12) break;
    if (l.trim()) next.push({ text: l.trim(), end: at + l.replace(/\r$/, "").length });
    at += l.length + 1;
  }
  const own = (l: string) => /[a-z]{3}|[\u3400-\u9fff]{2}/i.test(l.replace(/<\/[^>]*>/g, "")) && html.indexOf(l) === html.lastIndexOf(l);
  const open = openIn(e.replace);
  const uneven = open !== openIn(e.search);
  let end = spot.end;
  let known = 0;
  for (let n = 0; i < put.length && n < next.length; i++) {
    const mine = own(put[i]);
    let k = put[i] === next[n].text ? n : -1;
    if (k < 0 && mine) k = next.slice(n, n + 12).findIndex((l) => l.text === put[i]) + n;
    if (k < n || next[k].text !== put[i]) continue;
    if (mine) known++;
    n = k + 1;
    if (live ? known : (known || uneven) && openIn(html.slice(spot.at, next[k].end)) === open) end = next[k].end;
  }
  // Nothing but an end tag more, and the page has one there: it may be the one
  // that was missing.
  if (!known && end > spot.end && rows(html.slice(spot.at, end)).join("\n") === put.join("\n")) return spot.end;
  return end;
}

/** `text` in the place of what is there. */
function putAt(html: string, spot: Spot, text: string): string {
  let put = text;
  if (spot.indent) {
    const { from, to } = spot.indent;
    put = put
      .split("\n")
      .map((l) => (!l.trim() ? l : l.startsWith(from) ? to + l.slice(from.length) : to + l.trimStart()))
      .join("\n");
  }
  // Cut and joined, not `String.replace`: that reads `$&` and `$'` in what is
  // put in, so a script with `'$' + price` had the rest of the page pasted
  // into it.
  // Taken out whole, a line leaves no blank one behind.
  const end = !put && html[spot.end] === "\n" && (spot.at === 0 || html[spot.at - 1] === "\n") ? spot.end + 1 : spot.end;
  return html.slice(0, spot.at) + put + html.slice(end);
}

/** A block whose copy of the page is not in it as a whole — a table with two
 *  of its rows left out, a tag mistyped — put in by what it changes: each
 *  stretch of changed lines goes where the lines next to it stand, if they
 *  stand in one place only. All of them, or none. */
function byParts(html: string, e: Edit): string | null {
  const { rows } = diffLines(e.search, e.replace, Infinity);
  let out = html;
  let parts = 0;
  for (let i = 0; i < rows.length; ) {
    if (rows[i].kind === "ctx") {
      i++;
      continue;
    }
    let end = i;
    while (end < rows.length && rows[end].kind !== "ctx") end++;
    const of = (kind: string) => rows.slice(i, end).filter((r) => r.kind === kind).map((r) => r.text);
    const near = (from: number, step: number) => {
      const lines: string[] = [];
      for (let k = from; lines.length < 3 && rows[k]?.kind === "ctx"; k += step) lines.push(rows[k].text);
      return step < 0 ? lines.reverse() : lines;
    };
    const gone = of("del");
    const come = of("add");
    const before = near(i - 1, -1);
    const after = near(end, 1);
    i = end;
    if (!gone.length && !come.some((l) => l.trim())) continue;
    parts++;
    // There already: this was written before.
    if (come.length && [[...before.slice(-1), ...come], [...come, ...after.slice(0, 1)]].some((l) => l.length > come.length && findSpot(out, l.join("\n")))) continue;
    const sides = [3, 2, 1].map((k) => [before.slice(-k), after.slice(0, k)]);
    const tries = [...sides, ...sides.map(([b]) => [b, []]), ...sides.map(([, a]) => [[], a])];
    let next: string | null = null;
    for (const [b, a] of tries) {
      const text = [...b, ...gone, ...a].join("\n");
      if (!/[a-z]{3}|[\u3400-\u9fff]{2}/i.test(text.replace(/<\/[^>]*>/g, ""))) continue;
      const spot = findSpot(out, text);
      if (!spot || findSpot(out.slice(spot.end), text)) continue;
      next = putAt(out, spot, [...b, ...come, ...a].join("\n"));
      break;
    }
    if (next === null) return null;
    out = next;
  }
  return parts ? out : null;
}

/** One block put into the page, or null where its text is not found. `live`:
 *  it is still being written. */
export function applyOne(html: string, e: Edit, live = false): string | null {
  const spot = findSpot(html, e.search);
  if (!spot) return live || !e.search.trim() || html.includes(e.replace.trim() || "\0") ? null : byParts(html, e);
  return putAt(html, e.replace.trim() ? { ...spot, end: endOf(html, spot, e, live) } : spot, e.replace);
}

/** The blocks put in one after another; what could not be placed is named and
 *  the others stand. */
export function applyEdits(base: string, edits: Edit[]): { html: string; done: number; missed: Edit[] } {
  let html = base;
  let done = 0;
  const missed: Edit[] = [];
  for (const e of edits) {
    const next = applyOne(html, e);
    if (next !== null) {
      html = next;
      done++;
    } else if (e.replace.trim().length > 12 && html.includes(e.replace.trim())) {
      // Written twice: it is in already.
      done++;
    } else missed.push(e);
  }
  return { html, done, missed };
}

/** How many of the blocks written so far change nothing because the page has
 *  them already: a model that goes round makes the same change again and again,
 *  each time with a little more around it. */
export function repeatsIn(base: string, raw: string): number {
  let html = base;
  let n = 0;
  for (const e of readEdits(raw).done) {
    if (e.search.trim() === e.replace.trim()) continue;
    const next = applyOne(html, e);
    if (next === html || (next === null && e.replace.trim().length > 12 && html.includes(e.replace.trim()))) n++;
    else if (next !== null) html = next;
  }
  return n;
}

/** The part of the page most like `search`, with its surroundings: what the
 *  model is shown to copy from when its copy was not in the page. */
export function nearest(html: string, search: string, around = 3): string {
  const rows = html.split("\n");
  const words = (s: string) => s.match(/[\w-]{3,}|[\u3400-\u9fff]{2}/g) ?? [];
  const want = new Set(words(search));
  const span = Math.min(40, Math.max(1, search.split("\n").length));
  if (!want.size) return rows.slice(0, span + around).join("\n");
  const hits = rows.map((r) => words(r).filter((w) => want.has(w)));
  let best = 0;
  let most = -1;
  for (let i = 0; i < rows.length; i++) {
    const seen = new Set<string>();
    for (let k = i; k < Math.min(rows.length, i + span); k++) hits[k].forEach((w) => seen.add(w));
    if (seen.size > most) {
      most = seen.size;
      best = i;
    }
  }
  return rows.slice(Math.max(0, best - around), best + span + around).join("\n");
}

// ----- what the model is told ----------------------------------------------

/** Whether what a block was to bring is in the page by now, in its words or
 *  most of them. */
function arrived(was: string, now: string, put: string): boolean {
  const words = (t: string) => new Set(t.match(/[\w-]{3,}|[\u3400-\u9fff]{2}/g) ?? []);
  const old = words(was);
  const news = [...words(put)].filter((w) => !old.has(w));
  const have = words(now);
  return news.filter((w) => have.has(w)).length * 3 >= news.length;
}

export type Lang = "zh" | "en";
export type Mode = "patch" | "rewrite";
export interface Talk {
  role: "user" | "assistant";
  text: string;
  /** What the model is given of it, where that is not the text as shown. */
  raw?: string;
}
/** A change that is asked for, and what the model gets to know with it. */
export interface PageAsk {
  lang: Lang;
  page: string;
  kind: "edit" | "fix";
  /** In the user's words; for a fix, the errors. */
  ask: string;
  /** The source of the elements picked on the page. */
  picked?: string[];
  /** What was asked of this page before, and is in it. */
  before?: string[];
  /** What the page prints to the console. */
  log?: string;
  /** The page as it looks. */
  images?: string[];
  /** The plan, and what was said about it since. */
  talk?: Talk[];
  /** Put after each of the user's messages (Qwen3's `/no_think`). */
  suffix?: string;
}

const SYSTEM: Record<Lang, string> = {
  zh: `你是一位资深网页设计师兼前端工程师，正在和用户一起修改一个单文件网页。
- 只改用户要的地方，以及为此必须跟着改的地方，其余原样保留。
- 页面是什么语言就继续用什么语言：新写的文字和页面上现有的文字同一种语言，除非用户要求换。
- 沿用页面已有的配色变量、字体、间距和圆角，让改动像是本来就在那里；用户要求换风格时，整页一起换，不留半新半旧。
- 不引用外部文件：没有 CDN、外部字体、图片链接。`,
  en: `You are a senior web designer and front-end engineer, changing a single-file web page together with the user.
- Change what the user asks for and what has to follow from it; leave everything else as it is.
- Keep the page's language: new words are in the language of the words already there, unless the user asks for another.
- Use the page's own colour variables, fonts, spacing and corners, so that the change looks as if it had always been there; when the user asks for another style, change the whole page and leave nothing half old.
- No outside files: no CDN, web fonts or image links.`,
};

const PLAN: Record<Lang, string> = {
  zh: `先不要写代码。先说说你打算怎么改，等我同意再动手：
- 每条一句，以“- ”开头。小改动一条就够，最多四条；只说我要的改动，不顺手改别的。
- 讲页面上看得见的变化：改哪里、改成什么样，给出具体的颜色或位置；要改文字，就把新的文字写出来。
- 不提类名、标签和代码，不寒暄，不重复我的话，也不列出不改的地方。
- 不要反问。拿不准的地方，按最合理的理解定下来写进方案，不合适我会说。
- 说完就停，也不用问我同不同意：我这边有按钮。`,
  en: `Do not write code yet. Say first how you mean to change it, and wait for me to agree:
- One sentence to a point, each starting with "- ". One point is enough for a small change, four at the most; only what I asked for, nothing else along with it.
- Tell what will be seen on the page: what changes and into what, with the actual colours or places; where words change, give the new words.
- No class names, tags or code; no pleasantries, no repeating what I said, no list of what stays.
- Ask nothing back. Where something is open, settle it the likeliest way and put it in the plan; I will say if it does not suit.
- Stop there, and do not ask whether I agree either: I have a button for that.
Write in the language of my request.`,
};

const AGAIN: Record<Lang, string> = {
  zh: "（还是先不写代码。把调整后的方案完整说一遍，格式和刚才一样。）",
  en: "(Still no code. Say the whole plan again with that changed, in the same form.)",
};

const FORMAT: Record<Mode, Record<Lang, string>> = {
  patch: {
    zh: `只输出改动，一处一块，格式如下：
<<<<<<< SEARCH
（从上面的页面里逐字复制的原文，连同缩进）
=======
（换成的新内容）
>>>>>>> REPLACE
- SEARCH 要和页面完全一致，几行就够，但要在整个页面里只出现一次。
- 新增内容：SEARCH 写插入点旁边的一两行原文，REPLACE 写这一两行加上新内容。删除内容：REPLACE 留空。
- REPLACE 只换掉 SEARCH 抄下的那几行，后面的原文不要接着写进去。
- 每一块都要有 SEARCH、=======、REPLACE 三个标记，新内容只写在 ======= 下面。不改的地方不要输出，同一处只写一块，写完就停。
- 块外不写任何文字。`,
    en: `Output only the changes, one block for each place, in this form:
<<<<<<< SEARCH
(text copied from the page above, letter for letter, with its indentation)
=======
(what takes its place)
>>>>>>> REPLACE
- SEARCH matches the page exactly; a few lines are enough, but they must occur only once in the page.
- To add something, SEARCH is a line or two beside it and REPLACE is those lines with the new part. To remove something, leave REPLACE empty.
- REPLACE takes the place of the lines copied in SEARCH and of no others: do not go on with the page's text after them.
- Every block has all three marks, SEARCH, ======= and REPLACE, and what is new stands below the ======= only. Do not output what does not change; one block for each place, and stop when they are done.
- Write nothing outside the blocks.`,
  },
  rewrite: {
    zh: `在一个 \`\`\`html 代码块里输出改好的完整页面，从 <!doctype html> 到 </html>。没改的部分也原样写出来，不省略，不用“其余不变”代替。代码块外不写任何文字。`,
    en: `Output the whole page with the change made in one \`\`\`html code block, from <!doctype html> to </html>. Write out the unchanged parts as they are too, leaving nothing out. Write nothing outside the code block.`,
  },
};

const GO: Record<Lang, string> = { zh: "就按这个方案改，方案里的每一条都要改到。", en: "Go ahead with that, and make every point of it." };

/** The page and what is wanted of it. It begins every request about one
 *  change, so that the page is read once: the plan, a word about it and the
 *  writing go on from there. */
function opening(p: PageAsk): string {
  const zh = p.lang === "zh";
  const parts = [`${zh ? "当前页面的完整代码：" : "The page as it is:"}\n\`\`\`html\n${p.page}\n\`\`\``];
  if (p.before?.length) {
    parts.push(
      `${zh ? "之前已经做过的修改（都在上面的代码里了，不用重做，也不要改回去）：" : "Changes made before (they are in the page above; do not redo them or take them back):"}\n${p.before.map((b, i) => `${i + 1}. ${b}`).join("\n")}`,
    );
  }
  if (p.images?.length) parts.push(zh ? "附图是这个页面现在的样子，改之前先看看实际效果。" : "The picture shows how the page looks now; judge by it before changing anything.");
  if (p.log) parts.push(`${zh ? "页面在浏览器控制台里的输出：" : "What the page prints to the browser console:"}\n${p.log}`);
  if (p.picked?.length) {
    parts.push(
      `${zh ? "我在页面上选中了下面的元素，只改它们：" : "I have picked these elements on the page; change only them:"}\n\`\`\`html\n${p.picked.join("\n\n")}\n\`\`\``,
    );
  }
  parts.push(p.kind === "fix" ? fixInstruction(p.ask, p.lang, zh ? "，只改出错的地方" : ", changing only what is wrong") : `${zh ? "我的要求：" : "What I want: "}${p.ask}`);
  return parts.join("\n\n");
}

/** The request for a plan; with one there already, for it changed by the last
 *  thing said. */
export function planMessages(p: PageAsk): ChatMessage[] {
  const end = p.suffix ?? "";
  return [
    { role: "system", content: SYSTEM[p.lang] },
    { role: "user", content: `${opening(p)}\n\n${PLAN[p.lang]}${end}`, ...(p.images?.length ? { images: p.images } : {}) },
    ...(p.talk ?? []).map((m): ChatMessage => ({ role: m.role, content: m.role === "user" ? `${m.raw ?? m.text}\n${AGAIN[p.lang]}${end}` : m.raw ?? m.text })),
  ];
}

/** The request to write the change: after the plan where there is one. */
export function writeMessages(p: PageAsk, mode: Mode): ChatMessage[] {
  const end = p.suffix ?? "";
  if (p.talk?.length) return [...planMessages(p), { role: "user", content: `${GO[p.lang]}\n\n${FORMAT[mode][p.lang]}${end}` }];
  return [
    { role: "system", content: SYSTEM[p.lang] },
    { role: "user", content: `${opening(p)}\n\n${FORMAT[mode][p.lang]}${end}`, ...(p.images?.length ? { images: p.images } : {}) },
  ];
}

/** Asked again for what could not be put in: blocks that were not found, with
 *  the page's own lines to copy from, and those with no second half. */
function missedWords(html: string, missed: Edit[], halves: string[], lang: Lang): string {
  const zh = lang === "zh";
  const list = missed
    .slice(0, 6)
    .map((e, i) => `${i + 1}.\n\`\`\`\n${nearest(html, e.search)}\n\`\`\``)
    .join("\n");
  const parts: string[] = [];
  if (missed.length) {
    parts.push(
      zh
        ? `有 ${missed.length} 处没改上：你写的 SEARCH 在页面里找不到。这几处在页面里的原文是：\n${list}\nSEARCH 从上面逐字复制。`
        : `${missed.length} of them could not be made: the SEARCH text is not in the page. This is what the page has there:\n${list}\nCopy SEARCH from the lines above letter for letter.`,
    );
  }
  if (halves.length) {
    const first = halves.slice(0, 6).map((h) => h.trim().split("\n")[0].trim().slice(0, 80));
    parts.push(
      zh
        ? `有 ${halves.length} 块没有 =======，分不清哪些是原文、哪些是新内容，所以没改上。它们的开头是：\n${first.join("\n")}\nSEARCH 只写插入点旁边的一两行原文，然后写 =======，再在 REPLACE 里写这一两行加上新内容。`
        : `${halves.length} of the blocks have no =======, so that the page's text and what is new cannot be told apart, and they were not made. They begin with:\n${first.join("\n")}\nSEARCH is only the line or two beside the new part, then comes =======, and REPLACE is those lines with everything new.`,
    );
  }
  parts.push(
    zh
      ? "其余的已经改好了。只把这几处的块重新输出一遍，格式不变，块外不写任何文字。"
      : "The others are done. Output the blocks for these again and no others, in the same form, with nothing outside the blocks.",
  );
  return parts.join("\n\n");
}

const IDLE: Record<Lang, string> = {
  zh: "这些块的 SEARCH 和 REPLACE 一模一样，页面没有任何变化。请重新输出：SEARCH 只写插入点或要改的那几行原文，REPLACE 写改好之后的样子，新增的内容都写在 REPLACE 里面。格式不变，块外不写任何文字。",
  en: "SEARCH and REPLACE were the same in these blocks, so nothing on the page has changed. Output them again: SEARCH is only the few lines to change or to add beside, REPLACE is how they are to be, with everything new inside it. The same form, and nothing outside the blocks.",
};

/** The first line of a plan that is code is where it ends. */
const CODE_BEGINS = /^\s*(?:```|<{4,}|<!doctype|<html|<style|<script)/im;
/** The plan in a reply, and whether code followed it. */
export function planIn(raw: string): { text: string; code: boolean } {
  const text = answerOnly(raw);
  const at = text.search(CODE_BEGINS);
  return { text: (at < 0 ? text : text.slice(0, at)).trim(), code: at >= 0 };
}

// ----- the whole of it -----------------------------------------------------

export interface GenOut {
  text: string;
  /** GenStats.stopReason */
  stop: string;
}
export interface ChangeDeps {
  /** `enough` ends it early: what has come is all that is wanted. */
  gen: (messages: ChatMessage[], onText: (acc: string) => void, enough?: (acc: string) => boolean) => Promise<GenOut>;
  /** All that has been written for this change so far, for the live view. */
  onText?: (soFar: string) => void;
  /** Another go at what was not found, or at a script that does not parse. */
  onStep?: (step: "again" | "check") => void;
  stopped?: () => boolean;
}
export type Change =
  | { ok: true; html: string; missed: number; rounds: number }
  | { ok: false; why: "stopped" | "nothing" | "same" | "cut" };

/** Room the window must have beside the page for a change to be written. */
export const WRITE_ROOM = 1500;
/** What a change to this page takes of the window, at the least. */
export function pageTokens(page: string): number {
  return textTokens(page);
}

/** Write a change into the page. Blocks that do not match are asked for once
 *  more with the page's own text beside them, a reply with neither a block
 *  nor a page is asked for as a whole page where there is room, and a script
 *  that parsed before and no longer does is sent back once. */
export async function changePage(p: PageAsk, mode: Mode, nCtx: number, deps: ChangeDeps): Promise<Change> {
  const stopped = () => !!deps.stopped?.();
  let soFar = "";
  let rounds = 0;
  const run = async (messages: ChatMessage[], base: string): Promise<GenOut> => {
    rounds++;
    const before = soFar ? `${soFar}\n` : "";
    // Asked at every token, looked at where a block has just been closed.
    const round = (acc: string) => /REPLACE\s*$/.test(acc.slice(-12)) && repeatsIn(base, answerOnly(acc)) >= 2;
    const out = await deps.gen(messages, (acc) => deps.onText?.(before + answerOnly(acc)), round);
    const text = answerOnly(out.text);
    soFar = before + text;
    return { text, stop: out.stop };
  };
  const ended = (o: GenOut) => o.stop === "eos" || o.stop === "stop" || !o.stop;
  const roomFor = (m: Mode) => pageTokens(p.page) * (m === "rewrite" ? 2.1 : 1) + WRITE_ROOM < nCtx;

  let how: Mode = mode === "rewrite" && !roomFor("rewrite") ? "patch" : mode;
  let messages = writeMessages(p, how);
  let out = await run(messages, p.page);
  if (stopped()) return { ok: false, why: "stopped" };

  const read = (o: GenOut, base: string) => {
    const edits = editsOf(o.text, ended(o));
    const halves = halvesOf(o.text, ended(o), base);
    if (edits.length || halves.length) {
      // One that puts back what it took out is no change.
      const real = edits.filter((e) => e.search.trim() !== e.replace.trim());
      return { ...applyEdits(base, real), halves, cut: !ended(o), idle: !real.length && !halves.length };
    }
    const page = pageIn(o.text, ended(o));
    if (page?.whole) return { html: page.html, done: 1, missed: [] as Edit[], halves, cut: false, idle: false };
    return { html: base, done: 0, missed: [] as Edit[], halves, cut: !!page || !ended(o), idle: false };
  };

  let got = read(out, p.page);
  let undone = got.missed.length + got.halves.length;
  if (undone) {
    deps.onStep?.("again");
    messages = [...messages, { role: "assistant", content: out.text }, { role: "user", content: missedWords(got.html, got.missed, got.halves, p.lang) + (p.suffix ?? "") }];
    out = await run(messages, got.html);
    if (stopped()) return { ok: false, why: "stopped" };
    const more = read(out, got.html);
    // Still not found, or fewer given than asked for: what stays undone is said.
    // Done in another place than asked is not done.
    const away = [...got.missed.map((e) => e.replace), ...got.halves].filter((t) => !arrived(p.page, more.html, t)).length;
    undone = Math.min(undone, Math.max(more.missed.length + more.halves.length, undone - more.done, away));
    got = { ...more, done: got.done + more.done, idle: false };
  }
  // Nothing but copies of the page: small models put what is new after the
  // block. They are told once, and the page written whole if that is no help.
  if (got.idle && !got.cut) {
    deps.onStep?.("again");
    messages = [...messages, { role: "assistant", content: out.text }, { role: "user", content: IDLE[p.lang] + (p.suffix ?? "") }];
    out = await run(messages, p.page);
    if (stopped()) return { ok: false, why: "stopped" };
    got = read(out, p.page);
    undone = got.missed.length + got.halves.length;
  }
  if ((!got.done || got.html === p.page) && how === "patch" && roomFor("rewrite")) {
    deps.onStep?.("again");
    how = "rewrite";
    out = await run(writeMessages(p, how), p.page);
    if (stopped()) return { ok: false, why: "stopped" };
    got = read(out, p.page);
    undone = got.missed.length + got.halves.length;
  }
  if (!got.done) return { ok: false, why: got.cut ? "cut" : got.idle ? "same" : "nothing" };
  if (got.html === p.page) return { ok: false, why: "same" };

  // A script broken by the change is put right before anyone sees it.
  const had = precheckScripts(p.page, p.lang).length;
  const broken = precheckScripts(got.html, p.lang);
  if (broken.length > had && pageTokens(got.html) + WRITE_ROOM < nCtx) {
    deps.onStep?.("check");
    out = await run(writeMessages({ lang: p.lang, page: got.html, kind: "fix", ask: broken.join("\n"), suffix: p.suffix }, "patch"), got.html);
    if (stopped()) return { ok: false, why: "stopped" };
    const mended = read(out, got.html);
    if (mended.done && precheckScripts(mended.html, p.lang).length < broken.length) got = { ...got, html: mended.html };
  }
  return { ok: true, html: got.html, missed: undone, rounds };
}
