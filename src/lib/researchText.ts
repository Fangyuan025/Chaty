// What Deep Research does with words before and after the model: a page made
// readable and cut into passages, the passages that answer a question found
// among everything read, what a model wrote taken apart into questions, gaps
// and searches, and the [n] of a report put in order. No model and no network
// in here.

import { rawTokens } from "./ctxBudget";

// ------------------------------------------------------------------ pages

const CJK = "\\u3400-\\u9fff\\uf900-\\ufaff\\u3040-\\u30ff\\uac00-\\ud7af";
const WORDS = new RegExp(`[${CJK}]+|[^\\s\\p{P}\\p{S}${CJK}]+`, "gu");
const IS_CJK = new RegExp(`^[${CJK}]`);
const HAS_CJK = new RegExp(`[${CJK}]`);
const COMMON = new Set(
  "a an and are as at be been but by can do does for from had has have how in into is it its more not of on or than that the their there these they this to was were what when where which who why will with would you your".split(" "),
);

/** What a text is searched by: Chinese, Japanese and Korean in pairs of
 *  characters, the rest in words, without the ones every text has. */
export function terms(text: string): string[] {
  const out: string[] = [];
  for (const m of text.toLowerCase().matchAll(WORDS)) {
    const w = m[0];
    if (IS_CJK.test(w)) {
      if (w.length === 1) out.push(w);
      for (let i = 0; i + 1 < w.length; i++) out.push(w.slice(i, i + 2));
    } else if (!COMMON.has(w)) {
      // One form for "battery" and "batteries", near enough.
      out.push(w.length > 4 ? w.replace(/ies$/, "y").replace(/([^s])s$/, "$1") : w);
    }
  }
  return out;
}

/** Whether two sentences of what is missing ask for the same thing. Models put
 *  it another way each round: over the runs measured, such pairs had 0.47 of
 *  their words in common and more, and different ones of a round 0.29 at the
 *  most. Two short ones that differ by a name can pass for it, so it is for
 *  what is shown and not for what is done. */
export function saidAgain(a: string, b: string): boolean {
  const x = new Set(terms(a));
  const y = new Set(terms(b));
  if (!x.size || !y.size) return false;
  let both = 0;
  for (const t of x) if (y.has(t)) both++;
  return (2 * both) / (x.size + y.size) >= 0.4;
}

/** A page a person would not have got anything from either: a check for a
 *  robot, a wall, a script that never ran, or bytes read as letters. */
export function unreadable(text: string): boolean {
  const t = text.trim();
  if (weigh(t.slice(0, 400)) < 24) return true;
  let bad = 0;
  for (const c of t.slice(0, 4000)) if (c === "\ufffd" || (c < " " && c !== "\n" && c !== "\t" && c !== "\r")) bad++;
  if (bad * 50 > Math.min(t.length, 4000)) return true;
  return (
    t.length < 1200 &&
    /enable javascript|verify (?:you are|that you are) (?:a )?human|are you a robot|checking your browser|access denied|captcha|安全验证|访问验证|人机验证|请完成验证|环境异常/i.test(t)
  );
}

// An address may have brackets of its own, and a title after it. How long each
// part may be is said for all of them: a page can be a line of brackets, each
// of which would be looked from to the end.
const TO = "\\((?:[^()\\s]|\\([^()]{0,200}\\))*(?:\\s\"[^\"]{0,300}\")?\\s?\\)";
const PICTURE = new RegExp(`!\\[[^\\]]{0,300}\\]${TO}`, "g");
/** A page's own footnote marks: they would be taken for the report's. */
const FOOTNOTE = new RegExp(`\\[\\\\?\\[[^\\]]{1,24}\\]\\]${TO}|\\[(?:\\d{1,3}|\\^)\\]${TO}|\\[(?:\\d{1,3}|citation needed|来源请求|edit|编辑)\\]`, "g");
const LINK = new RegExp(`\\[([^\\]]{0,300})\\]${TO}`, "g");

/** The seams of data a page's script was to draw: `","title":"`. */
const SEAM = /"? ?[}\]]{0,6} ?,? ?[{[]{0,6} ?"\w{1,24}" ?: ?(?:"|\d{1,12}\b)?/g;
const unseamed = (s: string) => ((s.match(SEAM)?.length ?? 0) < 3 ? s : s.replace(SEAM, " ").replace(/\\[nt]/g, " ").replace(/[{}[\]"\\]{2,}/g, " "));

/** A line of a page as text: no pictures, links as their words, no marks.
 *  Empty when it is the site's and not the page's: a line of links. */
function plainLine(raw: string): string {
  let linked = 0;
  // The runs of spaces first: a table drawn in text has thousands, and what
  // follows looks from each of them on.
  const line = unseamed(raw.replace(/[ \t\u00a0]+/g, " "))
    .replace(PICTURE, "")
    .replace(FOOTNOTE, "")
    .replace(LINK, (_, words: string) => {
      linked += words.trim().length;
      return words;
    })
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1")
    .replace(/\*{2,}|__|`/g, "")
    .replace(/ {2,}/g, " ")
    .trim();
  if (/^[\s*_=|:\-–—]*$/.test(line)) return "";
  const words = line.replace(/^[\s>*+\-\d.|#]+/, "").length;
  if (linked > 0 && linked >= words * 0.7 && !/[。！？.!?]$/.test(line)) return "";
  return line;
}

const weigh = (s: string) => {
  let n = 0;
  for (const c of s) n += c > "\u2e80" ? 1 : 0.3;
  return n;
};
/** How long a passage is, in what `weigh` counts: enough to say one thing
 *  with its numbers, little enough that many fit. */
const PASSAGE = 260;
const PASSAGE_MAX = 420;

/** A long paragraph in pieces, each ending where a sentence does. */
function pieces(paragraph: string): string[] {
  if (weigh(paragraph) <= PASSAGE_MAX) return [paragraph];
  const out: string[] = [];
  let buf = "";
  for (const s of paragraph.match(/[^。！？!?；;\n]+(?:[。！？!?；;\n]+|\.(?=\s)|$)/g) ?? [paragraph]) {
    if (buf && weigh(buf) + weigh(s) > PASSAGE_MAX) {
      out.push(buf.trim());
      buf = "";
    }
    // A sentence with no end in sight: a page without punctuation.
    if (weigh(s) > PASSAGE_MAX) {
      for (let rest = s; rest; ) {
        let cut = Math.min(rest.length, PASSAGE);
        while (cut < rest.length && weigh(rest.slice(0, cut)) < PASSAGE) cut += 40;
        out.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut);
      }
      continue;
    }
    buf += s;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

/** A page's text cut into passages of about a paragraph, each under the
 *  heading it stands under. */
export function passagesOf(page: string): string[] {
  const out: string[] = [];
  let head = "";
  let buf: string[] = [];
  let size = 0;
  const flush = () => {
    const body = buf.join("\n").trim();
    buf = [];
    size = 0;
    // A few words on their own are a button or a caption.
    if (weigh(body) < 18 && !/\d/.test(body)) return;
    if (body) out.push(head ? `${head}\n${body}` : body);
  };
  for (const raw of page.split("\n")) {
    const line = plainLine(raw);
    if (!line) continue;
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) {
      flush();
      head = h[1].trim().slice(0, 120);
      continue;
    }
    for (const p of pieces(line)) {
      const w = weigh(p);
      if (size && size + w > PASSAGE_MAX) flush();
      buf.push(p);
      size += w;
      if (size >= PASSAGE) flush();
    }
  }
  flush();
  return out;
}

// ---------------------------------------------------------------- library

/** Something read (or, where its page would not open, what the search said of
 *  it): a web page, or a document of the knowledge base (no address). */
export interface Material {
  title: string;
  url: string;
  /** What the search engine said of it. */
  snippet: string;
  /** The passages kept of it. */
  passages: string[];
}

interface Passage {
  at: number;
  src: number;
  text: string;
  tf: Map<string, number>;
  len: number;
  cost: number;
}

export interface Picked {
  title: string;
  url: string;
  text: string;
}

/** As much of a page as is looked at: past it is comments and the footer. */
const PAGE_MAX = 40_000;

/** Everything one session has read, to find in it what answers a question. */
export class Library {
  readonly items: Material[] = [];
  private byUrl = new Map<string, number>();
  private passages: Passage[] = [];
  private df = new Map<string, number>();
  private total = 0;
  private seen = new Set<string>();

  has(url: string): boolean {
    return this.byUrl.has(urlKey(url));
  }

  get read(): number {
    return this.items.filter((m) => m.passages.length > 0).length;
  }

  /** What was kept of a page. */
  textOf(url: string): string {
    const at = this.byUrl.get(urlKey(url));
    if (at === undefined) return "";
    const m = this.items[at];
    return m.passages.join("\n") || m.snippet;
  }

  /** A page, as text (cut up here) or in the passages kept of it. What
   *  another page already said word for word is left out: news is reprinted. */
  add(title: string, url: string, snippet: string, page: string | string[]): void {
    const key = url ? urlKey(url) : `\u0000${title}`;
    if (this.byUrl.has(key)) return;
    const src = this.items.length;
    this.byUrl.set(key, src);
    let cut = typeof page === "string" ? (unreadable(page) ? [] : passagesOf(page.slice(0, PAGE_MAX))) : page;
    // A page that opened on next to nothing: what the search said is more.
    const opened = typeof page === "string" ? weigh(cut.join("")) >= 48 : cut.length > 0;
    if (!opened && snippet.trim()) cut = [snippet.trim()];
    const kept: string[] = [];
    for (const text of cut) {
      const mark = text.replace(/\s+/g, "").slice(0, 160);
      if (this.seen.has(mark)) continue;
      this.seen.add(mark);
      const words = terms(text);
      if (!words.length) continue;
      const tf = new Map<string, number>();
      for (const w of words) tf.set(w, (tf.get(w) ?? 0) + 1);
      for (const w of tf.keys()) this.df.set(w, (this.df.get(w) ?? 0) + 1);
      this.total += words.length;
      this.passages.push({ at: kept.length, src, text, tf, len: words.length, cost: rawTokens(text) + 2 });
      kept.push(text);
    }
    this.items.push({ title: title.trim() || url, url, snippet: snippet.trim(), passages: opened ? kept : [] });
  }

  /** The sources without the one word of the topic that nearly all the others
   *  have: about something near it. What everything here is about counts for
   *  next to nothing in finding a passage, being everywhere, and what a home
   *  costs in upkeep then answered for what a home NAS does. */
  private strays(topic: string): Set<number> {
    const all = this.items.length;
    let without = new Set<number>();
    if (all < 8) return without;
    const titles = this.items.map((m) => new Set(terms(m.title)));
    let most = all * 0.8;
    for (const w of new Set(terms(topic))) {
      const has = new Set(titles.flatMap((t, i) => (t.has(w) ? [i] : [])));
      for (const p of this.passages) if (p.tf.has(w)) has.add(p.src);
      if (has.size < most) continue;
      most = has.size;
      without = new Set(this.items.flatMap((_, i) => (has.has(i) ? [] : [i])));
    }
    return without;
  }

  /** The passages that are about `query`, best first (BM25). What the page is
   *  called counts too, and whether it is on the `topic`. */
  private rank(query: string, topic = ""): { p: Passage; score: number }[] {
    const want = [...new Set(terms(query))];
    if (!want.length || !this.passages.length) return [];
    const strays = topic ? this.strays(topic) : null;
    const n = this.passages.length;
    const mean = this.total / n;
    const idf = new Map(want.map((w) => [w, Math.log(1 + (n - (this.df.get(w) ?? 0) + 0.5) / ((this.df.get(w) ?? 0) + 0.5))]));
    const titles = this.items.map((m) => new Set(terms(m.title)));
    const out: { p: Passage; score: number }[] = [];
    for (const p of this.passages) {
      let score = 0;
      let hits = 0;
      for (const w of want) {
        const f = p.tf.get(w) ?? 0;
        const k = idf.get(w)!;
        if (f) {
          hits++;
          score += (k * f * 2.2) / (f + 1.2 * (0.4 + (0.6 * p.len) / mean));
        } else if (titles[p.src].has(w)) score += 0.3 * k;
      }
      // Numbers and dates are what a report is made of.
      if (hits) out.push({ p, score: score * (/\d/.test(p.text) ? 1.12 : 1) * (strays?.has(p.src) ? 0.4 : 1) });
    }
    return out.sort((a, b) => b.score - a.score);
  }

  /** What to write from: for each question in turn its best passage not yet
   *  taken, for as long as they fit `budget` (in `rawTokens`), so that what was looked
   *  up last has its place beside what was found first. In the order the
   *  sources are wanted, each with its passages as they stand in it. */
  pick(questions: string[], budget: number, topic = ""): Picked[] {
    const lists = questions.map((q) => {
      const ranked = this.rank(q, topic);
      const floor = (ranked[0]?.score ?? 0) * 0.3;
      return ranked.filter((r) => r.score >= floor);
    });
    const taken = new Set<Passage>();
    const spent = new Map<number, number>();
    const bags: Set<string>[] = [];
    let left = budget;
    const most = Math.max(budget * 0.3, 700);
    const at = lists.map(() => 0);
    for (let live = true; live && left > 60; ) {
      live = false;
      lists.forEach((list, i) => {
        while (at[i] < list.length) {
          const { p } = list[at[i]++];
          const head = spent.has(p.src) ? 0 : rawTokens(this.items[p.src].title + this.items[p.src].url) + 8;
          const used = spent.get(p.src) ?? 0;
          if (taken.has(p) || p.cost + head > left || used + p.cost > most) continue;
          const bag = new Set(p.tf.keys());
          if (bags.some((b) => alike(bag, b))) continue;
          bags.push(bag);
          taken.add(p);
          spent.set(p.src, used + p.cost);
          left -= p.cost + head;
          live = true;
          break;
        }
      });
    }
    return [...spent.keys()].map((src) => ({
      title: this.items[src].title,
      url: this.items[src].url,
      text: [...taken].filter((p) => p.src === src).sort((a, b) => a.at - b.at).map((p) => p.text).join("\n…\n"),
    }));
  }

  /** The few best lines on one question, to judge whether it is answered. */
  evidence(question: string, count: number, chars: number, topic = ""): string[] {
    const out: string[] = [];
    const from = new Map<number, number>();
    for (const { p } of this.rank(question, topic)) {
      if ((from.get(p.src) ?? 0) >= 2) continue;
      from.set(p.src, (from.get(p.src) ?? 0) + 1);
      out.push(`${near(p.text, question, chars)}（${siteOf(this.items[p.src])}）`);
      if (out.length >= count) break;
    }
    return out;
  }

  /** What is worth keeping of all of it to go on from later: of each source
   *  the passages nearest to what was asked, up to `chars`. */
  keep(questions: string[], chars: number): Material[] {
    const score = new Map<Passage, number>();
    for (const q of questions) {
      const ranked = this.rank(q);
      const top = ranked[0]?.score || 1;
      for (const { p, score: s } of ranked) score.set(p, Math.max(score.get(p) ?? 0, s / top));
    }
    return this.items.map((m, src) => {
      let left = chars;
      const mine = this.passages.filter((p) => p.src === src).sort((a, b) => (score.get(b) ?? 0) - (score.get(a) ?? 0));
      const kept = mine.filter((p) => (left -= p.text.length) > 0).sort((a, b) => a.at - b.at);
      return { ...m, passages: m.passages.length ? kept.map((p) => p.text) : [] };
    });
  }
}

function alike(a: Set<string>, b: Set<string>): boolean {
  const [s, l] = a.size < b.size ? [a, b] : [b, a];
  if (s.size < l.size * 0.6) return false;
  let same = 0;
  for (const w of s) if (l.has(w)) same++;
  return same / (a.size + b.size - same) > 0.72;
}

/** The stretch of a passage where most of the question's words are. */
export function near(text: string, question: string, chars: number): string {
  const flat = text.replace(/\s+/g, " ");
  if (flat.length <= chars) return flat;
  const want = [...new Set(terms(question))];
  const low = flat.toLowerCase();
  let best = 0;
  let most = -1;
  for (let i = 0; i < flat.length; i += Math.max(20, Math.floor(chars / 4))) {
    const part = low.slice(i, i + chars);
    const n = want.filter((w) => part.includes(w)).length;
    if (n > most) [best, most] = [i, n];
  }
  return `${best ? "…" : ""}${flat.slice(best, best + chars)}…`;
}

/** An address as the same page is known by. */
export function urlKey(url: string): string {
  return url
    .replace(/^https?:\/\/(?:www\.|m\.|amp\.)?/i, "")
    .replace(/#.*$/, "")
    .replace(/[?&](?:utm_[^=&]*|spm|from|source|share[^=&]*)=[^&]*/gi, "")
    .replace(/[/?&]+$/, "")
    .toLowerCase();
}

/** The site a source is from, or the document's name. */
export function siteOf(s: { url: string; title: string }): string {
  return hostOf(s.url) || s.title;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

// ----------------------------------------------------- what a model planned

/** Something to find out, and what to search for it by. */
export interface Ask {
  about: string;
  queries: string[];
}

export interface Planned {
  /** The question put so that it stands on its own. */
  topic: string;
  /** Questions to answer, or what is still missing. Searches that came with
   *  neither are under one with no words. */
  asks: Ask[];
  /** It said nothing more is needed. */
  enough: boolean;
  /** It is the report itself that is to be worked on, not a question. */
  rework: boolean;
}

const TAGS = [
  ["topic", "主题|topic|完整问题|full question"],
  ["ask", "问题|question|缺口|缺|gap|missing"],
  ["query", "搜索词|搜索|检索词|检索|查询词|查询|search query|search|query"],
] as const;
const TAGGED = new RegExp(
  `^[\\s>*•·#-]*(?:\\d+\\s*[.)、:：]\\s*)?[*[【]*\\s*(${TAGS.map(([, w]) => w).join("|")})\\s*\\d*\\s*[*\\]】]*\\s*[:：]\\s*\\**\\s*(.*)$`,
  "i",
);
const kindOf = (tag: string) => TAGS.find(([, w]) => new RegExp(`^(?:${w})$`, "i").test(tag))![0];
const ENOUGH = /^[\s>*•·#"「[【-]*(?:\d+\s*[.)、:：]\s*)?(?:已?足够|够了|资料已?(?:经)?足够|enough|done|sufficient)[\s*"」\]】。.!！]*$/i;
const REWORK = /^[\s>*•·#"「[【〈<-]*(?:\d+\s*[.)、:：]\s*)?(?:改写(?:报告)?|报告本身|rework|the report itself)[\s*"」\]】〉>]*(?:$|[。.:：—–-])/i;
/** The form a prompt shows, given back as it was. */
const FORM =
  /^(?:还缺什么(?:，一句话)?|一个具体的问题|关键词(?:：.*)?|不看前文也能懂的完整主题|把这个问题写完整.*|what is missing(?:, in a sentence)?|one specific question|keywords(?::.*)?|the (?:topic|question) in full.*)$/i;
/** Words of a note on what is missing; a search has none of them. */
const ABOUT_A_GAP =
  /缺少|缺乏|缺口|尚未|未提及|未说明|未涉及|未找到|没有(?:提到|说明|找到|具体)|不明确|不充分|不够|仍需|还需|需要(?:补充|更多|进一步)|资料|\b(?:missing|lack(?:s|ing)?|gaps?|unclear|insufficient|not (?:covered|mentioned|found|stated|specified)|need(?:s|ed)? more|more (?:information|details?) (?:on|about))\b/i;

/** A line as a search, or nothing where it is a remark: a search is a few
 *  words, not a sentence, and says nothing of what is missing. `topic` lifts
 *  that where the topic itself is such a word. */
export function asQuery(line: string, topic = ""): string | null {
  const q = line
    .replace(/[*`]/g, "")
    .replace(/^[\s"'“”‘’「」『』《〈<【[(（]+|[\s"'“”‘’「」『』》〉>】\])）。.!！]+$/g, "")
    .replace(/[?？]+$/, "")
    .replace(/[，,、;；:：|]+/g, " ")
    .replace(/["“”]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (q.length < 2 || /[。！!？?<>]/.test(q)) return null;
  const said = ABOUT_A_GAP.exec(q);
  if (said && !topic.toLowerCase().includes(said[0].toLowerCase())) return null;
  if (HAS_CJK.test(q) ? weigh(q) > 34 : q.split(" ").length > 14) return null;
  return q;
}

/** Take apart what a model answered to a plan or a review: tagged lines go by
 *  their tag and by nothing else. Only where it used no tag at all are its
 *  lines tried as searches, and then only those that look like one. */
export function readPlan(answer: string, topic = ""): Planned {
  const out: Planned = { topic: "", asks: [], enough: false, rework: false };
  const loose: string[] = [];
  let tags = 0;
  const seen = new Set<string>();
  const addQuery = (text: string) => {
    // Several on one line, set apart as such.
    for (const part of text.split(/\s*(?:[;；|]|\s\/\s)\s*/)) {
      const q = asQuery(part, topic);
      const key = q?.toLowerCase().replace(/\s+/g, "");
      if (!q || !key || seen.has(key)) continue;
      seen.add(key);
      if (!out.asks.length) out.asks.push({ about: "", queries: [] });
      out.asks[out.asks.length - 1].queries.push(q);
    }
  };
  for (const raw of answer.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (ENOUGH.test(line)) {
      out.enough = true;
      continue;
    }
    if (REWORK.test(line)) {
      out.rework = true;
      continue;
    }
    const m = TAGGED.exec(line);
    if (!m) {
      loose.push(line);
      continue;
    }
    tags++;
    const value = m[2].replace(/\*\*/g, "").replace(/^[〈<「"“]+|[〉>」"”]+$/g, "").trim();
    const kind = kindOf(m[1].toLowerCase());
    if (kind === "ask" && FORM.test(value)) {
      out.asks.push({ about: "", queries: [] });
      continue;
    }
    if (!value || FORM.test(value) || /^(?:无|没有|none|n\/a|-)[。.]?$/i.test(value)) continue;
    if (kind === "query") addQuery(value);
    else if (kind === "topic") out.topic ||= value;
    else if (ENOUGH.test(value)) out.enough = true;
    else if (weigh(value) >= 2 && !out.asks.some((a) => a.about === value)) out.asks.push({ about: value, queries: [] });
  }
  if (!tags && !out.enough && !out.rework) {
    for (const line of loose) {
      const item = /^\s*(?:[-*+•]|\d+\s*[.)、])\s*(.+)$/.exec(line);
      if (item || loose.length <= 6) addQuery(item ? item[1] : line);
    }
  }
  return { ...out, asks: shareOut(out.asks.filter((a) => a.about || a.queries.length)) };
}

/** All the questions first and then all the searches: each search goes to the
 *  question it has most words of, or else to the next one without any. */
function shareOut(asks: Ask[]): Ask[] {
  const last = asks[asks.length - 1];
  if (asks.length < 2 || last.queries.length < 2 || asks.slice(0, -1).some((a) => a.queries.length)) return asks;
  const out = asks.map((a) => ({ about: a.about, queries: [] as string[] }));
  const words = asks.map((a) => new Set(terms(a.about)));
  for (const q of last.queries) {
    const of = terms(q);
    const score = words.map((w) => of.filter((x) => w.has(x)).length - 0.1);
    const most = Math.max(...score);
    const empty = out.findIndex((a) => !a.queries.length);
    // Words every question has say nothing of whose it is.
    const alone = score.filter((s) => s === most).length === 1;
    out[most > 0 && alone ? score.indexOf(most) : empty >= 0 ? empty : 0].queries.push(q);
  }
  return out;
}

/** The searches of several questions in turn: the first of each, then the
 *  second of each, for as many as there is time for. */
export function inTurn(asks: Ask[], most: number): string[] {
  const out: string[] = [];
  for (let i = 0; asks.some((a) => a.queries.length > i); i++) for (const a of asks) if (a.queries[i]) out.push(a.queries[i]);
  return out.slice(0, most);
}

// -------------------------------------------------------------- citations

const ONE = "(?:来源|资料|文献|sources?|refs?\\.?)?\\s*\\^?\\d{1,3}";
const CITED = new RegExp(`[\\[【［]\\s*(${ONE}(?:\\s*[,，、;；–~～-]\\s*${ONE})*)\\s*[\\]】］](?!\\()`, "gi");
const OWN_LIST = /\n+(?:#{1,6}\s*|\*\*)\s*(?:参考(?:来源|资料|文献)|引用(?:来源|资料)?|资料来源|references?|sources?|bibliography|works cited|fontes|referências)\s*[:：]?\s*(?:\*\*)?\s*(?:\n|$)/i;

/** A report with its sources numbered from 1 in the order they come up. The
 *  number a source has is known as soon as it is first named, so a report
 *  still being written keeps the ones it shows. A mark that names no source
 *  there is goes, and so does a list of sources the model wrote itself.
 *  `used`: which source each number is, by its place in what was given.
 *  `is`: for each of those, the number of the first that is the same page: one
 *  found again for a later question is given again, with other passages. */
export function orderCitations(report: string, given: number, writing = false, is?: number[]): { text: string; used: number[] } {
  const used: number[] = [];
  let body = report;
  const own = OWN_LIST.exec(body);
  if (own && own.index > body.length * 0.4) body = body.slice(0, own.index).trimEnd();
  // A mark still arriving.
  if (writing) body = body.replace(/[[【［][^\]】］\n]{0,14}$/, (m) => (/[\d来资sr^]/i.test(m.slice(1, 2)) || m.length === 1 ? "" : m));
  const text = body
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(CITED, (whole, inner: string) => {
              const nums: number[] = [];
              const bits = inner.replace(/[^\d,，、;；–~～-]/g, "").split(/[,，、;；]/);
              for (const b of bits) {
                const r = /^(\d+)[–~～-](\d+)$/.exec(b);
                if (r && +r[1] < +r[2] && +r[2] - +r[1] <= 8) for (let k = +r[1]; k <= +r[2]; k++) nums.push(k);
                else nums.push(parseInt(b, 10));
              }
              // [0, 1] is a range of numbers.
              if (nums.includes(0)) return whole;
              const out = [...new Set(nums.filter((k) => k >= 1 && k <= given).map((k) => is?.[k - 1] ?? k))].map((k) => {
                if (!used.includes(k)) used.push(k);
                return `[${used.indexOf(k) + 1}]`;
              });
              return out.join("");
            })
            // The same source twice in a row, as "[3] [3]" or "[2][3]" after "[3]".
            .replace(/(\[\d{1,3}\])(?:\s*\1)+/g, "$1")
            .replace(/[ \t]+([。，；：！？、])/g, "$1"),
    )
    .join("");
  return { text, used };
}

/** A text without its [n]: the numbers are another list's. */
export function withoutCitations(text: string): string {
  return text.replace(CITED, "").replace(/[ \t]+([。，；：！？、,.;:!?])/g, "$1");
}

/** The report's sources as its last section, for a copy or a file. */
export function withReferences(report: string, sources: { title: string; url: string }[], heading: string): string {
  if (!sources.length) return report;
  const line = (s: { title: string; url: string }, i: number) => {
    const title = s.title.replace(/[[\]]/g, "").replace(/\s+/g, " ").trim();
    return s.url ? `${i + 1}. [${title}](${s.url})` : `${i + 1}. ${title}`;
  };
  return `${report.trimEnd()}\n\n## ${heading}\n\n${sources.map(line).join("\n")}\n`;
}

/** What a report is called: its own first heading. */
export function headingOf(report: string): string {
  const h = /^\s*#{1,2}\s+(.+)$/m.exec(report.slice(0, 600));
  return h ? withoutCitations(h[1]).replace(/[*_`#]/g, "").trim() : "";
}

/** The report's parts, by its headings: of the highest level below its own
 *  title's, and which level that is, to find them on the page by. */
export function partsOf(report: string): { level: number; parts: string[] } {
  const all: { level: number; text: string }[] = [];
  let fence = "";
  for (const line of report.split("\n")) {
    const f = /^\s{0,3}(```+|~~~+)/.exec(line)?.[1][0];
    if (f && (!fence || fence === f)) {
      fence = fence ? "" : f;
      continue;
    }
    const h = fence ? null : /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) all.push({ level: h[1].length, text: withoutCitations(h[2]).replace(/[*_`]/g, "").trim() });
  }
  const own = all[0]?.level === 1 && all.filter((h) => h.level === 1).length === 1 && /^\s*#\s/.test(report) ? all.slice(1) : all;
  const level = Math.min(...own.map((h) => h.level));
  return own.length ? { level, parts: own.filter((h) => h.level === level).map((h) => h.text) } : { level: 2, parts: [] };
}
