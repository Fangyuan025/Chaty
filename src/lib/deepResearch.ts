// Deep Research: take a topic apart into questions, search the web for each and
// read what is found, look at what is still missing and search again, then write
// a report that says where each thing in it is from. What was read stays with
// the session, so that a question asked of the report afterwards is answered
// from it, with a search only for what it does not have.
//
// The model is only ever asked for short lines or for prose, which any instruct
// model can do; what it has read, and which of it goes into a prompt, is kept
// here.

import { calibrationFactor, rawTokens } from "./ctxBudget";
import {
  cancelGeneration,
  fetchPageEx,
  generate,
  ragCorpusDocs,
  ragListDocuments,
  ragSearch,
  webSearch,
  type ChatMessage,
  type GenParams,
  type ModelInfo,
} from "./ipc";
import { asQuery, hostOf, inTurn, Library, near, orderCitations, readPlan, saidAgain, unreadable, urlKey, type Ask, type Material, type Picked } from "./researchText";
import { dropOrphanThought, normalizeChannels } from "./voiceText";

export type Depth = "quick" | "standard" | "deep";

/** How far each goes. `least`: the rounds it takes even where the model finds
 *  the first enough: it is seldom right about that. `material` and `out` are
 *  tokens, of what is written from and of what is written. */
const LEVELS: Record<Depth, { rounds: number; least: number; questions: string; first: number; next: number; pages: number; material: number; out: number }> = {
  quick: { rounds: 1, least: 1, questions: "3", first: 3, next: 0, pages: 4, material: 6000, out: 3000 },
  standard: { rounds: 3, least: 2, questions: "4", first: 5, next: 4, pages: 4, material: 12000, out: 5000 },
  deep: { rounds: 5, least: 3, questions: "5-6", first: 7, next: 5, pages: 5, material: 22000, out: 9000 },
};
export const DEPTHS = Object.keys(LEVELS) as Depth[];

/** One search, as the page shows it. */
export interface Look {
  q: string;
  state: "wait" | "search" | "read" | "done";
  found: number;
  /** The sites whose pages were read. */
  sites: string[];
}
export interface Step {
  /** What was missing, for which these were searched. */
  gaps: string[];
  looks: Look[];
}
export interface Trace {
  questions: string[];
  steps: Step[];
}
export type Stage = "plan" | "search" | "review" | "read" | "write";

export interface Cited {
  title: string;
  url: string;
  /** The words of it that say what it is named for. */
  snippet: string;
}

/** What the model was told and what it wrote, word for word: gone on from as
 *  it was, the engine need not read any of it again. */
export interface Exchange {
  user: string;
  raw: string;
  /** What the numbers in it name, after those of the exchanges before. */
  given: { title: string; url: string }[];
  /** How much of its window the model that wrote it had filled by the end. */
  tokens?: number;
  by?: string;
}

/** What a round leaves for the ones after it. */
export interface Kept {
  topic: string;
  asks: Ask[];
  read: Material[];
  /** With it, a new thread begins here: a report, or an answer for which
   *  there was no room after all that was said before. */
  system?: string;
  said?: Exchange;
  /** What was said is a report, for later questions to be about. */
  report?: boolean;
}

export interface Outcome {
  state: "done" | "stopped" | "failed";
  text: string;
  sources: Cited[];
  /** It was longer than there was room for. */
  cut: boolean;
  /** Nothing was found to write from. */
  nothing?: boolean;
  error?: string;
}

export interface Watch {
  onStage: (stage: Stage) => void;
  onTrace: (trace: Trace) => void;
  onText: (text: string, sources: Cited[]) => void;
  /** How much of what it writes from the model has read (0..1): minutes of
   *  it on a small computer, with nothing written yet. */
  onReading: (part: number) => void;
  /** What there is to go on from so far, each time there is more of it. */
  onKept: (kept: Kept) => void;
}

/** A run that can be stopped, or told to write from what it has. */
export class Run {
  stopped = false;
  hurried = false;
  /** The model is writing for it: only then is there something to cancel, and
   *  a cancel come late would be the next one's. */
  writing = false;
  /** What this model makes of our count of a text's tokens, by its last turn:
   *  Chinese counts for half as many again as most models make of it. */
  ratio = calibrationFactor();
  private wake = new Set<() => void>();
  /** No more is to be looked for. */
  get over(): boolean {
    return this.stopped || this.hurried;
  }
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.rouse();
  }
  /** Enough looked for: write now. */
  hurry(): void {
    if (this.over) return;
    this.hurried = true;
    this.rouse();
  }
  private rouse(): void {
    if (this.writing) void cancelGeneration().catch(() => {});
    for (const w of this.wake) w();
    this.wake.clear();
  }
  /** What comes of `p`, or nothing once the run is over: a page that is still
   *  loading is not waited for. */
  until<T>(p: Promise<T>): Promise<T | undefined> {
    if (this.over) return Promise.resolve(undefined);
    return new Promise((done, fail) => {
      const wake = () => done(undefined);
      this.wake.add(wake);
      p.then(done, fail).finally(() => this.wake.delete(wake));
    });
  }
}

export type ResearchModel = Pick<ModelInfo, "name" | "nCtx" | "supportsThinking" | "thinkSwitch" | "thinkOnly">;

/** Everything a session knows: what it has read, asked and written. */
export class Study {
  readonly library = new Library();
  asks: Ask[] = [];
  searched: string[] = [];
  /** What it is about, by the latest report. */
  topic = "";
  report = "";
  /** What the numbers in the report name. */
  cited: { title: string; url: string }[] = [];
  /** The thread begins with the report itself, not with a part of it. */
  whole = false;
  system = "";
  thread: Exchange[] = [];
  /** Sites that let no program read them, by how often they did not. */
  deaf = new Map<string, number>();
  /** Why the last search came to nothing, where it was not for want of
   *  anything to find: no network, most of all. */
  trouble = "";

  static from(kept: Kept[]): Study {
    const s = new Study();
    for (const k of kept) s.take(k);
    return s;
  }

  take(k: Kept): void {
    for (const m of k.read ?? []) this.library.add(m.title, m.url, m.snippet, m.passages);
    for (const a of k.asks ?? []) this.asks.push(a);
    for (const a of k.asks ?? []) this.searched.push(...a.queries);
    if (k.system && k.said) {
      this.system = k.system;
      this.thread = [k.said];
      this.whole = !!k.report;
      if (k.report) {
        this.cited = k.said.given;
        this.topic = k.topic;
        this.report = k.said.raw;
      }
    } else if (k.said && this.system) this.thread.push(k.said);
  }

  get given(): { title: string; url: string }[] {
    return this.thread.flatMap((e) => e.given);
  }
}

// ------------------------------------------------------------------- words

/** Chinese is asked in Chinese; everything else in English, to be answered in
 *  the language it was asked in. */
function isChinese(text: string): boolean {
  return /[\u3400-\u9fff]/.test(text) && !/[\u3040-\u30ff\uac00-\ud7af]/.test(text);
}

function today(zh: boolean, d = new Date()): string {
  return zh
    ? `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`
    : d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

function planWords(zh: boolean, level: (typeof LEVELS)[Depth], before: string): string {
  const year = new Date().getFullYear();
  return zh
    ? `你在为一次深度研究定计划。今天是 ${today(true)}。

把用户的主题拆成 ${level.questions} 个研究问题，合起来足以写成一篇完整的报告：是什么、现状和数字、不同的做法或观点、代价和问题、接下来会怎样，按主题需要来取。每个问题下面写 1 到 2 条搜索词。${before ? "\n用户之前已经研究过一些内容，这次的主题可能是接着那些说的：先用一行「主题」把它写完整，再拆问题；已经清楚的不用再问。" : ""}

只输出下面这种行，不要别的话：${before ? "\n主题：〈不看前文也能懂的完整主题〉" : ""}
问题：〈一个具体的问题〉
搜索：〈关键词〉

搜索词是给搜索引擎的，写法：
- 2 到 6 个词，用空格分开，像平时在搜索框里打的那样；不要写成句子
- 写出具体的名称。价格、进展、数据这类会变的事才带年份（今年是 ${year} 年），原理、机制、历史不带
- 每条搜的方面都不同；国外资料更多的主题，其中一两条用英文`
    : `You are planning a piece of deep research. Today is ${today(false)}.

Break the user's topic into ${level.questions} research questions that together make a complete report: what it is, where things stand and the figures, the different approaches or views, the costs and problems, what comes next — whichever the topic needs. Under each question write 1 or 2 web searches.${before ? "\nThe user has already researched some of this, and the topic may go on from it: first write it out in full on a \"Topic\" line, then break it down; do not ask again what is already clear." : ""}

Output only lines like these and nothing else:${before ? "\nTopic: <the topic in full, understandable on its own>" : ""}
Question: <one specific question>
Search: <keywords>

How to write a search:
- 2 to 7 words, as typed into a search box; not a sentence
- use specific names; add the year only for what changes, such as prices, progress and statistics (this year is ${year}), not for how something works or its history
- each one covers a different side
Write the questions in the language of the user's topic, and the searches in the language most of the sources will be in.`;
}

/** `sought`: some of it was missing before, and has been looked for. */
function reviewWords(zh: boolean, more: boolean, most: number, sought: boolean): string {
  return zh
    ? `你在做深度研究，正在检查手上的资料够不够写报告。今天是 ${today(true)}。

下面是主题、要回答的问题，和每个问题目前找到的最相关的资料。逐个问题看：有没有具体的事实、数字和时间来回答它；说法有没有矛盾；最新的情况有没有。
把还缺的写出来，最多 ${most} 条，最要紧的在前，每条下面写 1 条搜索词：

缺口：〈还缺哪个事实，一句话，不要评论资料本身〉
搜索：〈关键词〉

只输出这两种行，〈〉里换成你写的内容。搜索词是 2 到 6 个用空格分开的词，要写出具体的名称，不要写成句子，不要和已经搜过的重复。${
        sought ? "\n“已经补查过”的那几条不要换个说法再写：找到了就算补上，没找到就当作公开资料里没有，去看别的方面。" : ""
      }${
        more
          ? "\n即使看起来都有了，也要写出 2 条：最关键的数字换一个来源核对，或者找一找不同的看法。"
          : "\n如果每个问题都已经有具体的资料，只输出：足够"
      }`
    : `You are doing deep research and checking whether what has been found is enough to write the report. Today is ${today(false)}.

Below are the topic, the questions to answer, and for each the most relevant passages found so far. Go question by question: are there concrete facts, figures and dates to answer it; do the sources disagree; is the latest state there.
Write down what is still missing, at most ${most}, the most important first, each with one search under it:

Gap: <the fact that is missing, in a sentence, with no comment on the sources>
Search: <keywords>

Output only these two kinds of line, with your own words in place of the <>. A search is 2 to 7 words with specific names, not a sentence, and not one that was already searched.${
        sought ? "\nDo not write what is under \"Already looked for\" again in other words: what was found settles it, and what was not is not to be had in public sources. Look at another side." : ""
      }${
        more
          ? "\nEven if everything seems covered, write 2: check the most important figure against another source, or look for a different view."
          : "\nIf every question already has concrete material, output only: Enough"
      }`;
}

function writeWords(zh: boolean, depth: Depth): string {
  const length = zh
    ? { quick: "全文 600 到 1000 字", standard: "全文 1500 到 2500 字", deep: "全文 3000 到 5000 字，每个部分都写透" }[depth]
    : { quick: "400 to 700 words in all", standard: "1000 to 1600 words in all", deep: "2000 to 3200 words in all, each part in depth" }[depth];
  return zh
    ? `你是一名严谨的研究员，根据搜集到的资料写研究报告。今天是 ${today(true)}。

写法：
- 第一行是一级标题（# 标题），点明主题。接着用三四句话直接说出最重要的结论，不要写"引言"之类的开场
- 然后按内容分成几个部分，每部分一个二级标题（##），标题说出这部分的要点。${length}
- 每一句事实、数字、时间后面都用 [n] 标出它来自哪条资料，n 是资料的编号；一句话有几个来源就写成 [1][3]
- 数字和时间写具体的。几样东西放在一起比较时用表格
- 资料说法不一致时，把各方的说法和时间都写出来，不要只挑一个。分清已经发生的、宣布要做的和别人预测的
- 资料里没有的不要写，也不要凭印象补充。重要而没有查到的，在最后一部分用一两句话说明，不要逐条罗列
- 和主题无关的资料不要用。不要提"资料""根据提供的内容"这类字眼，不要在结尾列参考来源`
    : `You are a rigorous researcher writing a report from the material that was gathered. Today is ${today(false)}.

How to write it:
- The first line is a top-level heading (# Title) that names the subject. Then state the most important conclusions in three or four sentences; no "Introduction"
- Then divide the content into parts, each with a second-level heading (##) that says what the part finds. ${length}
- After every sentence with a fact, a figure or a date, mark the material it comes from as [n], n being its number; with several sources write [1][3]
- Give figures and dates exactly. Use a table where several things are compared
- Where sources disagree, give each side with its date rather than choosing one. Keep apart what has happened, what was announced and what someone predicts
- Write nothing that is not in the material, and add nothing from memory. What matters and was not found is said in a sentence or two in the last part, not as a list
- Leave out material that has nothing to do with the topic. Do not write of "the material" or "the provided sources", and do not list references at the end
- Write in the language of the topic`;
}

function libraryWords(zh: boolean): string {
  return zh
    ? `你是一名严谨的分析师，根据用户本地知识库里的文件写一篇综述。

写法：
- 第一行是一级标题（# 标题），概括这些文件讲的是什么。接着用三四句话直接说出整体内容和最重要的几点，不要写"引言"之类的开场
- 然后按主题（不是按文件）分成几个部分，每部分一个二级标题（##），写清要点、关键的数字和结论，以及文件之间的关系；有文件结构时，用它说明材料是怎么组织的
- 每一句来自文件的内容后面都用 [n] 标出文件编号，几个文件就写成 [1][3]
- 只写文件里有的，不要补充，不要编造。不要在结尾列参考来源
- 用文件主要使用的语言写；文件语言混杂时用中文`
    : `You are a rigorous analyst writing an overview of the files in the user's local knowledge base.

How to write it:
- The first line is a top-level heading (# Title) that captures what the files are about. Then say what is in them and the most important points in three or four sentences; no "Introduction"
- Then divide it into parts by theme, not by file, each with a second-level heading (##): the key points, figures and conclusions, and how the files relate; if a file structure is given, use it to say how the material is organized
- After every sentence that comes from a file, mark it as [n], n being the file's number; with several files write [1][3]
- Write only what is in the files; add nothing and invent nothing. Do not list references at the end
- Write in the language most of the files are in`;
}

function askWords(zh: boolean): string {
  return zh
    ? `用户读完研究报告，接着问了一个问题，或者提了一个要求。今天是 ${today(true)}。你来判断该怎么处理。

第一行写：
问题：〈把这个问题写完整，不看前文也能懂〉
然后从下面三种里选一种：
- 要处理的是报告本身（改写、缩短、总结、翻译、换成表格或清单），写：改写
- 手上的资料里已经有答案，写：足够
- 资料里没有、只是沾边，或者问的是更新的情况，写 1 到 3 行：
搜索：〈关键词：2 到 6 个用空格分开的词，写出具体的名称，不要写成句子〉

只输出这些行，不要回答问题。`
    : `The user has read a research report and asks something more, or wants something done with it. Today is ${today(false)}. Decide how to go about it.

On the first line write:
Question: <the question in full, understandable on its own>
Then choose one of three:
- it is the report itself that is to be worked on (rewritten, shortened, summarised, translated, made into a table or a list): write: Rework
- the material at hand has the answer: write: Enough
- the material does not have it, only touches on it, or something newer is asked for: write 1 to 3 lines:
Search: <keywords: 2 to 7 words with specific names, not a sentence>

Output only these lines. Do not answer the question.`;
}

function answerWords(zh: boolean, question: string, more: string): string {
  return zh
    ? `${more ? `又找到这些资料，编号接着前面的：\n\n${more}\n\n---\n` : ""}接着上面的报告，回答这个问题：${question}

先直接回答，再用几句话讲清楚，不要分出"依据""说明"这样的小节。事实后面照样用 [n] 标出来源。前面的资料都可以用；都没有的就直说没有查到，不要猜。正文里不要提“资料”。篇幅看问题需要，一般几句到几段：这是回答，不是另一篇报告，不要写大标题，不要重复报告里已经说过的，不要在结尾列来源。如果这其实是要改写、总结或翻译报告，就按要求处理整篇报告，只写出结果。`
    : `${more ? `More material was found, numbered on from the above:\n\n${more}\n\n---\n` : ""}Going on from the report above, answer this: ${question}

Answer straight away, then explain in a few sentences, without parts headed "Basis" or "Explanation". Mark facts with [n] as before. Any of the material above may be used; if it is in none of it, say that it was not found rather than guess, without writing of "the material". Make it as long as the question needs, usually a few sentences to a few paragraphs: it is an answer, not another report, so no title, nothing repeated from the report, and no list of sources at the end. If this is in fact asking for the report to be rewritten, summarised or translated, do that with all of it and write only the result. Answer in the language of the question.`;
}

/** For what is to be done with the report itself. `full` is the same in full:
 *  "in English" after a table was asked for is the table in English. The
 *  request comes last, or the shape of the answer before is taken again. */
function reworkWords(zh: boolean, question: string, full: string): string {
  const also = full && full !== question ? (zh ? `（也就是：${full}）` : ` (that is: ${full})`) : "";
  return zh
    ? `下面是对整篇报告的一个新要求，和前面的问答无关，形式也不要跟着前面的走。只写出结果：要表格就用 Markdown 表格，要清单就用列表，要几句就写几句。不要另加标题，不要说明是怎么改的，不要附上依据。意思和数字以报告为准，不添加报告里没有的；用到的事实保留它后面的 [n]。

要求：${question}${also}`
    : `Here is a new request, for the whole of the report. It has nothing to do with the questions since, nor does its form follow from theirs. Write only the result: a Markdown table where a table is wanted, a list where a list is, as many sentences as are asked for. Add no title of your own, no word on how it was done and nothing on what it rests on. Keep to what the report says and to its figures, add nothing to it, and keep the [n] after the facts you use. Write in the language of the request, unless it asks for another.

The request: ${question}${also}`;
}

// ------------------------------------------------------------------- model

/** Without the thoughts; `writing`: it may still be in one. */
function said(raw: string): string {
  return dropOrphanThought(normalizeChannels(raw))
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/<think>[\s\S]*$/, "")
    .replace(/<\/?think>/g, "")
    .trim();
}

/** The room a thought gets where the model cannot be told not to have one. */
const THOUGHT = 1200;

/** One turn of the model. Thinking is off: what to do next is asked a line at
 *  a time, and a report is written from what was found. */
async function turn(
  messages: ChatMessage[],
  model: ResearchModel,
  params: Pick<GenParams, "maxTokens" | "temperature"> & { scratch?: boolean },
  run: Run,
  onText?: (raw: string) => void,
  onReading?: (part: number) => void,
): Promise<{ raw: string; ended: string; tokens: number }> {
  let raw = "";
  let ended = "eos";
  let tokens = 0;
  const last = messages[messages.length - 1];
  const asked = model.thinkSwitch ? [...messages.slice(0, -1), { ...last, content: `${last.content}\n/no_think` }] : messages;
  run.writing = true;
  await generate(
    {
      messages: asked,
      params: {
        topP: 0.9,
        ...params,
        maxTokens: params.maxTokens + (model.thinkOnly ? THOUGHT : 0),
        think: model.supportsThinking && !model.thinkSwitch ? false : undefined,
        ...(model.thinkOnly ? { thinkBudget: THOUGHT } : {}),
      },
    },
    (ev) => {
      if (ev.type === "token") {
        raw += ev.text;
        if (!run.stopped) onText?.(raw);
      } else if (ev.type === "prefill") {
        if (!run.stopped && ev.total > 0) onReading?.(ev.processed / ev.total);
      } else if (ev.type === "done") {
        ended = ev.stats.stopReason;
        tokens = (ev.stats.promptTokens || 0) + (ev.stats.completionTokens || 0);
        const ours = messages.reduce((n, m) => n + rawTokens(m.content) + 8, 0);
        if (ev.stats.promptTokens > 100) run.ratio = Math.min(1.5, Math.max(0.5, ev.stats.promptTokens / ours));
      }
    },
  ).finally(() => {
    run.writing = false;
  });
  return { raw, ended, tokens };
}

/** What the page shows of a report being written: from its heading on. Some
 *  models begin with a word to the user, or put it all in a code block. */
function reportOf(raw: string, writing: boolean, headed: boolean): string {
  let text = said(raw).replace(/^```(?:markdown|md)?\s*\n/i, "");
  if (text !== said(raw)) text = text.replace(/\n```\s*$/, "");
  if (!headed) return text;
  const h = /^#{1,2}\s/m.exec(text.slice(0, 500));
  if (h) return text.slice(h.index);
  return writing && text.length < 200 ? "" : text;
}

/** Ended for want of room: up to where its last whole sentence does. */
function wholeSentences(text: string): string {
  const at = Math.max(...["。", "！", "？", ". ", ".\n", "\n\n", "|\n"].map((s) => text.lastIndexOf(s)));
  const tail = /\[\d+\]\s*[。.]?$/.exec(text);
  return tail || at < text.length * 0.6 ? text : text.slice(0, at + 1).trimEnd();
}

const words = (list: Picked[], from: number) =>
  list.map((s, i) => `[${from + i + 1}] ${s.title.replace(/\s+/g, " ").slice(0, 140)}${s.url ? ` — ${hostOf(s.url)}` : ""}\n${s.text}`).join("\n\n");

/** For each source, what in it says what it was named for. */
function citedWith(text: string, used: number[], given: { title: string; url: string }[], texts: Map<number, string>): Cited[] {
  const list = used.length ? used : [];
  return list.map((g, i) => {
    const at = text.indexOf(`[${i + 1}]`);
    const from = Math.max(text.lastIndexOf("\n", at), text.lastIndexOf("。", at - 2), text.lastIndexOf(". ", at - 2)) + 1;
    const sentence = at >= 0 ? text.slice(from, at) : "";
    const s = given[g - 1];
    return { title: s.title, url: s.url, snippet: near(texts.get(g) ?? "", sentence || s.title, 300) };
  });
}

/** The passages of each number, read back from what the model was told. */
function textsOf(thread: { user: string }[]): Map<number, string> {
  const out = new Map<number, string>();
  for (const e of thread) {
    const parts = e.user.split(/^\[(\d{1,3})\] .*$/m);
    for (let i = 1; i + 1 < parts.length; i += 2) out.set(Number(parts[i]), parts[i + 1].split(/\n\n---\n/)[0].trim());
  }
  return out;
}

// --------------------------------------------------------------- searching

/** Pages read at once. */
const AT_ONCE = 6;
const PAGE_MS = 15_000;

function pool(size: number) {
  let free = size;
  const waiting: (() => void)[] = [];
  return async <T>(job: () => Promise<T>): Promise<T> => {
    if (free > 0) free--;
    else await new Promise<void>((r) => waiting.push(r));
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}

const same = (q: string) => q.toLowerCase().replace(/\s+/g, "");

/** Search for each in turn, reading what one found while the next is searched:
 *  the search engines want time between questions, and pages are slow. */
async function look(study: Study, queries: string[], pages: number, run: Run, put: (i: number, change: Partial<Look>) => void): Promise<number> {
  const gate = pool(AT_ONCE);
  const claimed = new Set<string>();
  const perSite = new Map<string, number>();
  const before = study.library.items.length;
  const reading: Promise<void>[] = [];
  for (let i = 0; i < queries.length && !run.over; i++) {
    put(i, { state: "search" });
    study.searched.push(queries[i]);
    const hits = await run.until(
      webSearch(queries[i], true).then(
        (found) => ((study.trouble = ""), found),
        (e) => ((study.trouble = e instanceof Error ? e.message : String(e)), []),
      ),
    );
    if (!hits) break;
    const list = hits.filter((h) => {
      const key = urlKey(h.url);
      if (!h.url || claimed.has(key) || study.library.has(h.url)) return false;
      const site = hostOf(h.url);
      return (study.deaf.get(site) ?? 0) < 2;
    });
    put(i, { found: hits.length, state: list.length ? "read" : "done" });
    let want = pages;
    let next = 0;
    const take = () => {
      while (next < list.length) {
        const h = list[next++];
        const site = hostOf(h.url);
        if (claimed.has(urlKey(h.url)) || (perSite.get(site) ?? 0) >= 2) continue;
        claimed.add(urlKey(h.url));
        perSite.set(site, (perSite.get(site) ?? 0) + 1);
        return h;
      }
      return null;
    };
    const sites: string[] = [];
    const one = async () => {
      // A page that will not open gives its place to the next result.
      for (let h = take(); h && want > 0 && !run.over; h = take()) {
        want--;
        const { url, title, snippet } = h;
        const page = await gate(() =>
          run.over ? Promise.resolve(null) : Promise.race([fetchPageEx(url).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), PAGE_MS))]),
        );
        if (run.over) return;
        const text = page && /^(?:markdown|text|pdf)$/.test(page.kind) ? page.text : "";
        const site = hostOf(url);
        const read = !!text && !unreadable(text);
        const name = /(?:\.\.\.|…)\s*$/.test(title) && page?.title && page.title.length > 8 ? page.title : title;
        study.library.add(name, url, snippet, text);
        if (!read) {
          study.deaf.set(site, (study.deaf.get(site) ?? 0) + 1);
          want++;
          continue;
        }
        sites.push(site);
        put(i, { sites: [...sites] });
      }
    };
    reading.push(Promise.all(Array.from({ length: Math.min(pages, list.length) }, one)).then(() => put(i, { state: "done" })));
  }
  await run.until(Promise.all(reading));
  return study.library.items.length - before;
}

// -------------------------------------------------------------------- runs

/** What there is room for in the model's window. */
function room(model: ResearchModel, depth: Depth): { out: number; material: number } {
  const level = LEVELS[depth];
  const all = model.nCtx || 8192;
  const thought = model.thinkOnly ? THOUGHT : 0;
  const out = Math.min(level.out, Math.floor((all - thought) * 0.42));
  return { out, material: Math.max(900, Math.min(level.material, Math.floor((all - thought - out - 1300) * 0.92))) };
}

const askedBy = (a: Ask) => [a.about, ...a.queries].join(" ");

function outcome(run: Run, e: unknown, text = "", sources: Cited[] = []): Outcome {
  if (run.stopped) return { state: "stopped", text, sources, cut: false };
  return { state: "failed", text, sources, cut: false, error: e instanceof Error ? e.message : String(e) };
}

/** Nothing to write from: there was nothing to find, or no way to look. */
const nothing = (study: Study): Outcome => ({ state: "failed", text: "", sources: [], cut: false, ...(study.trouble ? { error: study.trouble } : { nothing: true }) });

export interface ResearchJob {
  topic: string;
  depth: Depth;
  model: ResearchModel;
  study: Study;
  run: Run;
  /** Write from what was found before, looking for nothing. */
  asFound?: { asks: Ask[]; trace: Trace };
}

/** A report on a topic, from the web. */
export async function research(job: ResearchJob, on: Watch): Promise<Outcome> {
  const { depth, model, study, run } = job;
  const zh = isChinese(job.topic);
  const level = LEVELS[depth];
  let topic = job.topic.trim();
  let asks: Ask[] = job.asFound?.asks ?? [];
  let trace: Trace = job.asFound?.trace ?? { questions: [], steps: [] };
  const tell = (t: Trace) => {
    trace = t;
    on.onTrace(t);
  };
  const first = study.library.items.length;
  const kept = (said?: Exchange, system?: string): Kept => ({
    topic,
    asks,
    read: study.library.keep([topic, ...asks.map(askedBy)], 2400).slice(job.asFound ? 0 : first),
    ...(said ? { said, system, report: true } : {}),
  });

  try {
    if (!job.asFound) {
      // ---- what to find out ----
      on.onStage("plan");
      const before = [study.topic, ...study.asks.map((a) => a.about)].filter(Boolean).slice(0, 12);
      const plan = await turn(
        [
          { role: "system", content: planWords(zh, level, before.join("\n")) },
          {
            role: "user",
            content: `${before.length ? `${zh ? "之前研究过" : "Researched before"}:\n${before.map((b) => `- ${b}`).join("\n")}\n\n` : ""}${zh ? "主题" : "Topic"}: ${topic}`,
          },
        ],
        model,
        { temperature: 0.4, maxTokens: 700, scratch: true },
        run,
      );
      if (run.stopped) return outcome(run, "");
      const planned = readPlan(said(plan.raw), topic);
      if (before.length && planned.topic.length > 3) topic = planned.topic;
      asks = planned.asks.filter((a) => a.about || a.queries.length).slice(0, 7);
      tell({ questions: asks.map((a) => a.about).filter(Boolean), steps: [] });
      // The topic in its own words comes first where it can be a search: a
      // model can be led astray by a subject, and this is what was asked.
      const own = asQuery(topic, topic);
      const done = new Set(study.searched.map(same));
      let queries = [...(own ? [own] : []), ...inTurn(asks, 99)].filter((q, i, all) => !done.has(same(q)) && all.findIndex((o) => same(o) === same(q)) === i).slice(0, level.first);
      if (!queries.length) queries = [topic.replace(/\s+/g, " ").slice(0, 80)];
      let gaps: string[] = [];
      const atFirst = asks.length;

      // ---- look, and look again for what is missing ----
      for (let round = 1; round <= level.rounds && !run.over; round++) {
        on.onStage("search");
        const at = trace.steps.length;
        tell({ ...trace, steps: [...trace.steps, { gaps, looks: queries.map((q) => ({ q, state: "wait", found: 0, sites: [] })) }] });
        const more = await look(study, queries, level.pages, run, (i, change) =>
          tell({ ...trace, steps: trace.steps.map((s, k) => (k === at ? { ...s, looks: s.looks.map((l, j) => (j === i ? { ...l, ...change } : l)) } : s)) }),
        );
        // Stopped over it as well: what was read by then can be written from.
        if (study.library.items.length > first) on.onKept(kept());
        if (run.stopped) return outcome(run, "");
        if (run.over || round === level.rounds || (!more && round > 1)) break;

        on.onStage("review");
        const chars = (model.nCtx || 8192) < 12_000 ? 120 : 200;
        const found = (a: Ask, most: number) => {
          const lines = study.library.evidence(askedBy(a), most, chars, topic);
          return lines.length ? lines.map((l) => `   - ${l}`).join("\n") : zh ? "   （没有找到）" : "   (nothing found)";
        };
        // Apart from the questions: among them, what had been missing was
        // found missing once more, in other words, round after round.
        const seen = asks.slice(0, atFirst).filter((a) => a.about);
        const sought = asks.slice(atFirst).filter((a) => a.about).slice(-6);
        const review = await turn(
          [
            { role: "system", content: reviewWords(zh, round < level.least, level.next, sought.length > 0) },
            {
              role: "user",
              content: [
                `${zh ? "主题" : "Topic"}: ${topic}`,
                ...seen.map((a, i) => `${i + 1}. ${a.about}\n${found(a, 3)}`),
                ...(sought.length ? [`${zh ? "已经补查过" : "Already looked for"}:\n${sought.map((a) => `- ${a.about}\n${found(a, 2)}`).join("\n")}`] : []),
                `${zh ? "已经搜过" : "Already searched"}: ${study.searched.slice(-24).join(zh ? "；" : "; ")}`,
              ].join("\n\n"),
            },
          ],
          model,
          { temperature: 0.3, maxTokens: 500 },
          run,
        );
        if (run.stopped) return outcome(run, "");
        if (run.over) break;
        const read = readPlan(said(review.raw), topic);
        const old = new Set(study.searched.map(same));
        const fresh = read.asks.map((a) => ({ ...a, queries: a.queries.filter((q) => !old.has(same(q))) })).filter((a) => a.queries.length);
        queries = inTurn(fresh, level.next);
        if (!queries.length) break;
        // One that comes back in other words is looked for once more, and is
        // not news to who reads along.
        gaps = fresh.map((a) => a.about).filter((g) => g && !sought.some((o) => saidAgain(o.about, g))).slice(0, level.next);
        asks = [...asks, ...fresh];
      }
    }
    if (run.stopped) return outcome(run, "");
    if (!study.library.items.some((m) => m.passages.length || m.snippet)) return nothing(study);

    // ---- write it ----
    on.onStage("write");
    const { out, material } = room(model, depth);
    const picked = study.library.pick([topic, ...asks.map(askedBy)], material / run.ratio, topic);
    if (!picked.length) return nothing(study);
    const system = writeWords(zh, depth);
    // What was asked at the start; what turned out to be missing would be
    // answered with a list of what is missing.
    const questions = trace.questions;
    const user = `${zh ? "资料" : "Material"}:\n\n${words(picked, 0)}\n\n---\n${zh ? "主题" : "Topic"}: ${topic}${
      questions.length ? `\n\n${zh ? "报告要回答" : "The report should answer"}:\n${questions.map((q) => `- ${q}`).join("\n")}` : ""
    }`;
    const report = await write(system, [], user, picked, out, model, run, true, on, study.library);
    if (report.said) {
      on.onKept(kept(report.said, system));
      study.take({ topic, asks: [], read: [], system, said: report.said, report: true });
      study.asks.push(...asks);
    }
    return report.outcome;
  } catch (e) {
    return outcome(run, e);
  }
}

/** Have it written, and put its numbers in order as it comes. */
async function write(
  system: string,
  thread: Exchange[],
  user: string,
  given: { title: string; url: string }[],
  out: number,
  model: ResearchModel,
  run: Run,
  headed: boolean,
  on: Watch,
  library: Library,
): Promise<{ outcome: Outcome; said?: Exchange }> {
  const all = [...thread.flatMap((e) => e.given), ...given.map(({ title, url }) => ({ title, url }))];
  const texts = textsOf([...thread, { user }]);
  all.forEach((s, i) => {
    if (!texts.has(i + 1) && s.url) texts.set(i + 1, library.textOf(s.url));
  });
  // One page is one source, whatever was taken from it for each question.
  const is = all.map((s) => 1 + all.findIndex((o) => (s.url ? o.url === s.url : !o.url && o.title === s.title)));
  is.forEach((first, i) => {
    if (first !== i + 1) texts.set(first, [texts.get(first), texts.get(i + 1)].filter(Boolean).join("\n"));
  });
  let shown = "";
  let sources: Cited[] = [];
  const show = (raw: string, writing: boolean) => {
    const { text, used } = orderCitations(reportOf(raw, writing, headed), all.length, writing, is);
    shown = text;
    if (used.length !== sources.length || !writing) sources = citedWith(text, used, all, texts);
    on.onText(text, sources);
  };
  const messages: ChatMessage[] = [
    { role: "system", content: system },
    ...thread.flatMap((e): ChatMessage[] => [
      { role: "user", content: e.user },
      { role: "assistant", content: e.raw },
    ]),
    { role: "user", content: user },
  ];
  // Putting the numbers in order reads all of it again: as often as the page
  // is drawn, not at every word.
  let last = 0;
  const { raw, ended, tokens } = await turn(
    messages,
    model,
    { temperature: 0.5, maxTokens: out },
    run,
    (r) => {
      const now = Date.now();
      if (now - last < 50) return;
      last = now;
      show(r, true);
    },
    on.onReading,
  );
  const text = said(raw);
  const mine = { user, raw: text, given: given.map(({ title, url }) => ({ title, url })), ...(tokens ? { tokens, by: model.name } : {}) };
  // Stopped part of the way, what is there can still be asked about.
  if (run.stopped) show(raw, true);
  if (run.stopped) return { outcome: { state: "stopped", text: shown, sources, cut: false }, ...(shown.trim() ? { said: mine } : {}) };
  const cut = ended === "length" || ended === "context";
  show(cut ? wholeSentences(text) : text, false);
  if (!shown.trim()) return { outcome: { state: "failed", text: "", sources: [], cut } };
  // A report that names none: what it was given stands as what it was
  // written from.
  if (headed && !sources.length) sources = all.slice(0, 8).map((s, i) => ({ ...s, snippet: (texts.get(i + 1) ?? "").slice(0, 300) }));
  return {
    outcome: { state: "done", text: shown, sources, cut },
    said: mine,
  };
}

export interface QuestionJob {
  question: string;
  model: ResearchModel;
  study: Study;
  run: Run;
  /** The session is on the knowledge base: that is searched, not the web. */
  kb: boolean;
}

/** A question asked of a report: answered from what it was written from, and
 *  from one more search where that does not say. */
export async function answer(job: QuestionJob, on: Watch): Promise<Outcome> {
  const { question, model, study, run, kb } = job;
  const zh = isChinese(question);
  let asks: Ask[] = [{ about: question, queries: [] }];
  let trace: Trace = { questions: [], steps: [] };
  const tell = (t: Trace) => {
    trace = t;
    on.onTrace(t);
  };
  const first = study.library.items.length;
  const kept = (said?: Exchange): Kept => ({
    topic: study.topic,
    asks,
    read: study.library.keep([...asks.map(askedBy)], 2400).slice(first),
    ...(said ? { said } : {}),
  });
  try {
    const before = [study.topic, ...study.asks.slice(-3).map((a) => a.about)].join(" ");
    let more: Picked[] = [];
    let rework = false;
    let looked = false;
    const heard = study.thread.map((e) => e.user).join("\n");
    if (kb) {
      on.onStage("read");
      const hits = (await run.until(ragSearch(question.length < 12 ? `${study.topic} ${question}` : question, 8))) ?? [];
      const byDoc = new Map<string, string[]>();
      for (const h of hits) if (!heard.includes(h.text.slice(0, 80))) byDoc.set(h.docName, [...(byDoc.get(h.docName) ?? []), h.text.trim()]);
      more = [...byDoc].map(([title, texts]) => ({ title, url: "", text: texts.join("\n…\n") }));
    } else {
      on.onStage("plan");
      const heads = [...study.report.matchAll(/^#{1,3}\s+(.+)$/gm)].map((m) => m[1]).slice(0, 14);
      const close = study.library.evidence(`${question} ${before}`, 5, 260);
      const judged = await turn(
        [
          { role: "system", content: askWords(zh) },
          {
            role: "user",
            content: [
              `${zh ? "报告" : "Report"}: ${study.topic}\n${heads.map((h) => `- ${h}`).join("\n")}`,
              `${zh ? "手上最相关的资料" : "Closest material at hand"}:\n${close.map((l) => `- ${l}`).join("\n") || (zh ? "（没有）" : "(none)")}`,
              ...(study.thread.length > 1 ? [`${zh ? "上一个问题" : "The question before"}: ${study.asks[study.asks.length - 1]?.about ?? ""}`] : []),
              `${zh ? "用户的问题" : "The user asks"}: ${question}`,
            ].join("\n\n"),
          },
        ],
        model,
        { temperature: 0.2, maxTokens: 260, scratch: true },
        run,
      );
      if (run.stopped) return outcome(run, "");
      const read = readPlan(said(judged.raw), question);
      const about = read.asks.find((a) => a.about)?.about ?? question;
      const old = new Set(study.searched.map(same));
      const queries = inTurn(read.asks, 9).filter((q) => !old.has(same(q))).slice(0, 3);
      rework = read.rework && !queries.length && !!study.report;
      asks = [{ about, queries }];
      if (queries.length && !read.enough && !run.over) {
        looked = true;
        on.onStage("search");
        tell({ questions: [], steps: [{ gaps: [], looks: queries.map((q) => ({ q, state: "wait", found: 0, sites: [] })) }] });
        await look(study, queries, 3, run, (i, change) =>
          tell({ ...trace, steps: trace.steps.map((s) => ({ ...s, looks: s.looks.map((l, j) => (j === i ? { ...l, ...change } : l)) })) }),
        );
        if (study.library.items.length > first) on.onKept(kept());
        if (run.stopped) return outcome(run, "");
      }
      // What bears on it and was not in what the report was written from.
      if (!rework) more = study.library.pick([askedBy(asks[0]), question], 3200 / run.ratio).filter((p) => !p.text.split("\n…\n").every((t) => heard.includes(t)));
    }
    if (run.stopped) return outcome(run, "");

    on.onStage("write");
    const all = model.nCtx || 8192;
    const size = (text: string) => Math.ceil(rawTokens(text) * run.ratio * 1.05);
    // All of a report in another language takes as much room as it did.
    const out = rework ? Math.min(Math.floor(all * 0.42), Math.ceil(size(said(study.report)) * 1.25) + 300) : Math.min(2200, Math.floor(all * 0.3));
    const cap = (list: Picked[], tokens: number) => {
      let left = tokens;
      return list.filter((p) => (left -= size(p.text) + 30) > 0);
    };
    let system = study.system;
    let thread = study.thread;
    // Gone on from as it was, the engine has all of it read already: what is
    // new gives way to that, down to a page of it where it was looked up.
    const last = thread[thread.length - 1];
    const held = last?.tokens && last.by === model.name ? last.tokens : size(system) + thread.reduce((n, e) => n + size(e.user) + size(e.raw) + 16, 0);
    const left = all - out - 400 - size(question) - held;
    let user = "";
    let given: { title: string; url: string }[] = more;
    if (thread.length && (rework ? study.whole && left >= 0 : left >= (!more.length ? 0 : looked ? 1000 : 400))) {
      given = more = cap(more, Math.min(all * 0.2, left));
      user = rework ? reworkWords(zh, question, asks[0].about) : answerWords(zh, question, words(more, study.given.length));
    } else {
      system = zh
        ? `你是一名严谨的研究员，根据搜集到的资料回答问题。今天是 ${today(true)}。`
        : `You are a rigorous researcher answering a question from the material that was gathered. Today is ${today(false)}.`;
      thread = [];
      // No room for all that was said: the report again, and what bears on
      // the question of everything there is.
      const budget = Math.max(700, Math.floor((all - out - 900) * 0.8));
      const report = said(study.report);
      if (rework) {
        given = study.cited;
        user = `${zh ? "报告" : "Report"}:\n\n${report.slice(0, Math.floor(report.length * Math.min(1, budget / size(report))))}\n\n---\n${reworkWords(zh, question, asks[0].about)}`;
      } else {
        given = more = kb ? cap([...more, ...study.library.pick([question], budget / run.ratio)], budget * 0.6) : study.library.pick([askedBy(asks[0]), question, study.topic], Math.floor((budget * 0.6) / run.ratio));
        const part = report.slice(0, Math.floor(budget * (zh ? 0.35 : 1.2)));
        user = `${zh ? "资料" : "Material"}:\n\n${words(more, 0)}\n\n---\n${zh ? "已经写好的报告（其中的编号是另一套，不要引用）" : "The report as written (its numbers are another list's: do not cite by them)"}:\n${part.replace(/\[\d{1,3}\]/g, "")}\n\n---\n${answerWords(zh, question, "")}`;
      }
    }
    const written = await write(system, thread, user, given, out, model, run, false, on, study.library);
    if (written.said) {
      const k: Kept = { ...kept(written.said), ...(thread.length ? {} : { system }) };
      on.onKept(k);
      study.take({ ...k, asks: [], read: [] });
      study.asks.push(...asks);
    }
    return written.outcome;
  } catch (e) {
    return outcome(run, e);
  }
}

/** Render an indented file tree from relative-path document names (folder import
 *  stores e.g. `myproject/src/lib/ipc.ts`), so the writer can describe how the
 *  project/material is organized. Returns "" when names carry no structure. */
function buildFileTree(names: string[]): string {
  interface Node {
    children: Map<string, Node>;
    file: boolean;
  }
  const root: Node = { children: new Map(), file: false };
  for (const name of names) {
    const parts = name.split("/").filter(Boolean);
    let cur = root;
    parts.forEach((p, i) => {
      let next = cur.children.get(p);
      if (!next) {
        next = { children: new Map(), file: false };
        cur.children.set(p, next);
      }
      if (i === parts.length - 1) next.file = true;
      cur = next;
    });
  }
  const lines: string[] = [];
  const walk = (node: Node, depth: number) => {
    const entries = [...node.children.entries()].sort((a, b) => {
      const ad = a[1].children.size > 0;
      const bd = b[1].children.size > 0;
      if (ad !== bd) return ad ? -1 : 1; // directories first
      return a[0].localeCompare(b[0]);
    });
    for (const [seg, child] of entries) {
      const isDir = child.children.size > 0;
      lines.push(`${"  ".repeat(depth)}${isDir ? `${seg}/` : seg}`);
      if (isDir) walk(child, depth + 1);
    }
  };
  walk(root, 0);
  return lines.join("\n").slice(0, 2000);
}

export interface KBReportJob {
  /** The app's language: what the files are in decides, where they are in one. */
  zh: boolean;
  model: ResearchModel;
  study: Study;
  run: Run;
}

/** An overview of everything in the knowledge base, a source for each file:
 *  nothing is asked and nothing leaves the computer. */
export async function knowledgeReport(job: KBReportJob, on: Watch): Promise<Outcome> {
  const { zh, model, study, run } = job;
  try {
    on.onStage("read");
    const names = ((await run.until(ragListDocuments().catch(() => []))) ?? []).filter((d) => d.enabled).map((d) => d.name);
    const tree = names.some((n) => n.includes("/")) ? buildFileTree(names) : "";
    const { out, material } = room(model, "standard");
    // Asked for in characters, of which Chinese takes a token each.
    const docs = ((await run.until(ragCorpusDocs(Math.min(60_000, material * 3)))) ?? []).filter((d) => d.text.trim());
    if (run.stopped) return outcome(run, "");
    if (!docs.length) return { state: "failed", text: "", sources: [], cut: false, nothing: true };
    const size = (text: string) => Math.ceil(rawTokens(text) * run.ratio);
    let left = material - size(tree);
    const picked: Picked[] = [];
    docs.forEach((d, i) => {
      const share = Math.max(120, Math.floor(left / (docs.length - i)) - 20);
      const cost = size(d.text);
      const text = cost > share ? d.text.slice(0, Math.floor((d.text.length * share) / cost)) : d.text;
      const takes = size(text) + 20;
      if (takes > left) return;
      left -= takes;
      picked.push({ title: d.name, url: "", text });
    });
    on.onStage("write");
    const system = libraryWords(zh);
    const user = `${tree ? `${zh ? "文件结构" : "File structure"}:\n${tree}\n\n---\n` : ""}${zh ? "文件" : "Files"}:\n\n${words(picked, 0)}`;
    const report = await write(system, [], user, picked, out, model, run, true, on, study.library);
    if (report.said) {
      const topic = /^#{1,2}\s+(.+)$/m.exec(report.outcome.text)?.[1].replace(/\[\d+\]/g, "").trim() ?? "";
      const k: Kept = { topic, asks: [], read: [], system, said: report.said, report: true };
      on.onKept(k);
      study.take(k);
    }
    return report.outcome;
  } catch (e) {
    return outcome(run, e);
  }
}
