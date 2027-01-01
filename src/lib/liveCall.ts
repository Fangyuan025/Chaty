// A file write or edit the model is still writing, read out of its unfinished
// output so Code mode can show the card — and the diff — while the arguments
// arrive, instead of only once the call has run.
//
// Every call format a model may write in is read (xml, json, gemma, lfm; see
// callFormat.ts). Nothing here decides what runs: the finished output still
// goes through parseToolCall. This only has to be right about what is on the
// screen, and tolerant of output that ends anywhere — mid-key, mid-escape,
// mid-marker.

import { atemAsCall, atemCall, callStart, mendedHead, withoutCalls } from "./callFormat";
import { changeCounts, diffLines } from "./diff";

export type LiveTool = "write_file" | "edit_file" | "multi_edit";

const LIVE_TOOLS = new Set<string>(["write_file", "edit_file", "multi_edit"]);

/** What a live card knows so far. A `…Done` flag is set once that argument's
 *  closing delimiter has arrived; until then the text is a prefix of it. */
export interface LiveView {
  name: LiveTool;
  path?: string;
  /** The call's word to the user (its `note`), once written whole. */
  note?: string;
  /** The file as it was before the call, once read ("" for a new file). */
  before?: string;
  content?: string;
  contentDone?: boolean;
  old?: string;
  oldDone?: boolean;
  new?: string;
  newDone?: boolean;
  /** The replacements, in the order the model wrote them: one for
   *  old_string/new_string, several for an edits array. */
  edits?: LiveEdit[];
  /** Still being written: the call has not been accepted to run. A host must
   *  not keep such a card if the session is saved. */
  pending?: boolean;
}

/** One replacement as far as it has arrived. */
export interface LiveEdit {
  old?: string;
  oldDone?: boolean;
  new?: string;
  newDone?: boolean;
}

interface Arg {
  key: string;
  /** Text so far for a string value; undefined for anything else. */
  text?: string;
  /** An array or object value, as written so far. */
  raw?: string;
  done: boolean;
}

const PATH_KEYS = ["path", "file_path", "filename", "file"];
const CONTENT_KEYS = ["content", "text", "contents", "body", "file_text"];
const OLD_KEYS = ["old_string", "old_str", "old", "search", "from"];
const NEW_KEYS = ["new_string", "new_str", "new", "replace", "to"];
const EDITS_KEYS = ["edits", "changes", "replacements"];
/** What a model calls the one argument it puts all the others in. */
export const ARG_WRAPPERS = new Set(["args", "arguments", "parameters", "params", "input"]);

/** The call at the end of the model's output, from where it opens; null when
 *  there is none yet or the model is still reasoning. A call quoted inside a
 *  thought is not the call — but a thought marker AFTER the call opens is
 *  text the call is writing (a file may well contain `<think>`). */
function callText(raw: string): string | null {
  const at = callAt(raw);
  if (at === -1) return null;
  // An ATEM call is read as the call its span holds (see atemAsCall).
  const s = raw.slice(at);
  return mendedHead(atemAsCall(s) ?? s);
}

/** The tool a call being written is for: null while no call has begun, ""
 *  until its name is written out whole — a half-written name is not one. */
export function callingName(raw: string): string | null {
  const s = callText(raw);
  if (s === null) return null;
  const m =
    /^<\|tool_call>call:([\w.-]+)\s*\{/.exec(s) ??
    /^<\|tool_call_start\|>\s*\[?\s*([\w.-]+)\s*\(/.exec(s) ??
    /"name"\s*:\s*"([\w.-]+)"/.exec(s) ??
    /<function=([\w.-]+)>/.exec(s) ??
    /<function\s+name\s*=\s*["']?([\w.-]+)["'\s>]/.exec(s) ??
    /<ifm\|tool_call>\s*([A-Za-z_][\w.-]*)\s/.exec(s) ??
    /^(?:<\|message_model\|>)?([\w.-]+)<\|content_invoke_tool_json\|>/.exec(s) ??
    OLALA_CALL_HEAD.exec(s) ??
    GCML_CALL_HEAD.exec(s) ??
    /^<tool_call>\s*([A-Za-z_][\w.-]*)\s*(?:<arg_key>|<\/tool_call>)/.exec(s);
  // An ATEM call's recipient names it while its `<function=…` is coming in.
  return m ? m[1] : (atemCall(raw.slice(callAt(raw)))?.name ?? "");
}

/** Where a turn's reasoning ends: past its last closing think marker — any
 *  family's (`</think>`, Gemma's `<channel|>`, K2's `</ifm|think…>`) — or -1. */
export function thoughtEnd(raw: string): number {
  const close = /<\/think>|<channel\|>|<\/ifm[|｜]think\w*>/g;
  let end = -1;
  for (let m: RegExpExecArray | null; (m = close.exec(raw)); ) end = m.index + m[0].length;
  // Inkling: a thought is a block of its own, closed by `<|end_message|>`.
  const ink = raw.lastIndexOf("<|content_thinking|>");
  if (ink !== -1) {
    const e = raw.indexOf("<|end_message|>", ink);
    if (e !== -1) end = Math.max(end, e + "<|end_message|>".length);
  }
  // ATEM: a thought is the span addressed to self, closed by its span's end.
  const self = /to=self[ \t]*<\|message\|>/g;
  for (let m: RegExpExecArray | null; (m = self.exec(raw)); ) {
    const from = m.index + m[0].length;
    const e = raw.slice(from).search(/<\|eo[mt]\|>/);
    if (e !== -1) end = Math.max(end, from + e + "<|eom|>".length);
  }
  return end;
}

/** Where the call a turn makes begins, or -1. A call after the reasoning is
 *  the one the model settled on. Otherwise the first call, even one written
 *  mid-thought — Qwen3.5 does that, and generation stops at its closer, still
 *  inside the thought: it runs, and its card is the only place the change can
 *  be watched, since the shown thought leaves call markup out. But a call the
 *  thought went on past was only quoted in it, and is not one. */
export function callAt(raw: string): number {
  const c = callStart(raw);
  if (c === -1) return -1;
  const end = thoughtEnd(raw);
  if (end !== -1) {
    const c2 = callStart(raw.slice(end));
    if (c2 !== -1) return end + c2;
  }
  const inThought = end !== -1 ? c < end : /<think>|<\|channel>|<ifm[|｜]think|<\|content_thinking\|>|to=self[ \t]*<\|message\|>/.test(raw.slice(0, c));
  if (inThought) {
    const rest = end !== -1 ? raw.slice(c, end).replace(/(?:<\/think>|<channel\|>|<\/ifm[|｜]think\w*>|<\|end_message\|>|<\|eo[mt]\|>)$/, "") : raw.slice(c);
    if (withoutCalls(rest).trim()) return -1;
  }
  return c;
}

/** The part of a turn a call is looked for in: after the reasoning once it
 *  has closed — markup inside a finished thought was thought, not a call. */
export function callRegion(raw: string): string {
  const end = thoughtEnd(raw);
  return end === -1 ? raw : raw.slice(end);
}

/** `v` without a trailing prefix of `marker` — the start of a closing marker
 *  that has not finished arriving is not part of the value. */
function withoutPartialMarker(v: string, marker: string): string {
  for (let k = Math.min(marker.length - 1, v.length); k > 0; k--) {
    if (v.endsWith(marker.slice(0, k))) return v.slice(0, -k);
  }
  return v;
}

/** The opening tag of an XML call's `<function=…>` or `<parameter=…>`, as
 *  models actually write it — not only as the template does. Names come back
 *  quoted (`<parameter="path">`, `<parameter=path">`: a 4B told "path is
 *  missing" for one it had written spent a dozen rounds on it), and with the
 *  `=` turned into a `>`: a Qwen3.5 4B wrote `<parameter>old_string>` for
 *  every edit's second argument, the whole argument was dropped, and it was
 *  told "old_string is missing" until it gave up. Also `<parameter name="…">`.
 *  The name must look like one, so a value is never read as a name. Captures
 *  the name. Shared by the call parser and the live one, so a call is read
 *  the same way while it streams as when it is run. */
export function xmlOpenTag(tag: "function" | "parameter"): string {
  // MiniCPM5's template writes an argument as `<param name="…">`.
  const name = tag === "parameter" ? "(?:parameter|param)" : tag;
  // `</parameter=note>` opens one too: Qwen3.6 35B, asked for a note, wrote
  // it so — a closing slash on an opener, never on a plain `</parameter>` —
  // and the note was read as missing, three times running.
  const slash = tag === "parameter" ? "(?:\\/(?=(?:parameter|param)\\s*=))?" : "";
  // `<parameter:content>` too: the colon some templates name a value with.
  // And one closed by a second `=` with the JSON right after it:
  // `<parameter=edits=[{…}]</parameter>`, a 4B's way out of an edit that would
  // not go in, answered with "old_string is missing".
  const close = tag === "parameter" ? "(?:\\s*>|\\s*=(?=\\s*[\\[{]))" : "\\s*>";
  return `<${slash}${name}(?:\\s*[=:]\\s*|>|\\s+name\\s*=\\s*|\\s+)["']?([A-Za-z_][\\w.-]*)["']?${close}`;
}

/** A value wrapped in CDATA — MiniCPM5's template wraps any that holds `<`,
 *  `&` or a newline — is the text inside it. Still arriving, the wrapper's
 *  head is dropped and a half-written tail held back. */
export function unCdata(v: string): string {
  const head = /^\s*<!\[CDATA\[/.exec(v);
  if (!head) return v;
  const body = v.slice(head[0].length);
  const end = body.lastIndexOf("]]>");
  if (end !== -1) return body.slice(0, end);
  return body.replace(/\]\]?$/, "");
}

/** Arguments whose value is a file's or a program's text — markup of any
 *  kind may be in it. */
const MARKUP_VALUES = new Set(["content", "old_string", "new_string", "code", "text", "edits"]);

/** Where an XML argument's value ends: at its closer, or at the closer of
 *  the other style where that is plainly the end — the next thing after it
 *  is another argument, the end of the call, or nothing. `whole`: the body is
 *  all of the call's, so its end is the call's. `param`: opened as
 *  `<parameter=…>` (else as `<name>`). Null when it has not ended. Shared by the
 *  call parser and the live reader, so both end a value at the same place. */
export function xmlValueEnd(body: string, from: number, key: string, param: boolean, whole = false): { at: number; len: number } | null {
  // One line, never closed, with the next argument or the end of the call
  // right after it: that is where it ends. A 4B began write_file with
  // `<parameter=path>index.html\n</function>`, was told it had given no path —
  // it was the text that it had left out — and began it so again.
  // The next one has to open on a line of its own, and to leave this one
  // without a closer: a command may have such tags in its text.
  if (param && !MARKUP_VALUES.has(key)) {
    const rest = body.slice(from);
    const line = /^\s*[^\s<][^\n<]*(?=\n|$)/.exec(rest);
    if (line) {
      const next = rest.slice(line[0].length).trimStart();
      const count = (re: RegExp) => (rest.match(re) ?? []).length;
      const open = count(/<\/param(?:eter)?>/g) <= count(/<parameter\s*=/g);
      if (open && (/^<parameter\s*=/.test(next) || (whole && next === ""))) return { at: from + line[0].trimEnd().length, len: 0 };
    }
  }
  // The value's own closer: `</parameter>` — or `</param>`, MiniCPM5's form —
  // when it was opened as a parameter, `</key>` when opened as an element.
  const find = (tags: string[]) =>
    tags
      .map((t) => ({ at: body.indexOf(t, from), len: t.length }))
      .filter((c) => c.at !== -1)
      .sort((x, y) => x.at - y.at)[0] ?? null;
  const own = find(param ? ["</parameter>", "</param>"] : [`</${key}>`]);
  const other = param ? `</${key}>` : "</parameter>";
  // A file's text may hold `</content>` of its own (an Atom feed does), so a
  // bulk value opened as a parameter ends there only with another parameter
  // or the end of the call right after it. Never, and Qwen3.5 9B could press
  // no button: `<parameter=text>\n开始</text>\n</function>`, six in six, was
  // read as a call without its text.
  const bulk = param && MARKUP_VALUES.has(key);
  let b = body.indexOf(other, from);
  // The other style's closer counts only where an argument could end.
  while (b !== -1 && (!own || b < own.at)) {
    const next = body.slice(b + other.length).trimStart();
    if (bulk ? (whole && next === "") || /^<(?:parameter\s*=|\/function>|\/tool_call>)/.test(next) : next === "" || /^<(?:param(?:eter)?\b|\/function>|\/tool_call>|\/param(?:eter)?>|[A-Za-z_][\w-]*(?:>|\s*=))/.test(next)) break;
    b = body.indexOf(other, b + other.length);
  }
  const end = b !== -1 && (!own || b < own.at) ? { at: b, len: other.length } : own;
  // One half of an edit closed with the other half's name: a 4B ended its
  // `<new_string>` with `</old_string>\n</parameter>`, and those words were
  // written into the file, which no longer parsed; it wrote the file anew.
  // Not where the value has an opener of that name, or goes on after it.
  const twin = /^(old|new)(_str(?:ing)?)$/.exec(key);
  if (twin) {
    const name = `${twin[1] === "old" ? "new" : "old"}${twin[2]}`;
    const tag = `</${name}>`;
    for (let at = body.indexOf(tag, from); at !== -1 && (!end || at < end.at); at = body.indexOf(tag, at + tag.length)) {
      if (body.slice(from, at).includes(`<${name}>`)) break;
      const rest = body.slice(at + tag.length);
      const closer = /^\s*<\/param(?:eter)?>/.exec(rest)?.[0] ?? "";
      const next = rest.slice(closer.length).trimStart();
      if ((whole && next === "") || /^<(?:param(?:eter)?\s*=|\/function>|\/tool_call>|(?:old|new)_str(?:ing)?>)/.test(next)) {
        return { at, len: tag.length + closer.length };
      }
    }
  }
  return end;
}

/** `<parameter=bash>` right before the arguments of a bash call: the tool's
 *  name once more, holding them, and not an argument (Qwen3.5 9B). */
export function opensTheArgs(key: string, tool: string, after: string): boolean {
  return key === tool && /^\s*<parameter\s*=/.test(after);
}

/** Tags that are the call's own scaffolding, never an argument. */
export const XML_SCAFFOLD = new Set([
  "function", "tool_call", "parameter", "param", "function_call", "function_calls", "tool_calls", "invoke",
]);

/** `<path=a.ts>` — an argument written in the shape of the opener around it,
 *  name and value in one tag. A Qwen2.5 32B tune wrote read_file this way and
 *  once lost the `>` as well (`<symbol=applyDiscount</symbol>`); read as
 *  nothing, the call went out with no path, came back "missing path", and was
 *  sent again exactly as before. One-line values only — anything longer is
 *  not this slip. Group 1 is the name, group 2 the value. */
export const XML_COMPACT = /<([A-Za-z_][\w-]*)\s*=\s*("[^"\n]*"|'[^'\n]*'|[^<>\n]*?)\s*(?:>(?:<\/\1>)?|<\/\1>)/g;

/** The value of a compact argument, without the quotes it may carry. */
export function compactValue(v: string): string {
  return /^(["']).*\1$/.test(v) ? v.slice(1, -1) : v;
}

// ── xml: <function=name> <parameter=key>\nvalue\n</parameter> ──
// …and one element per argument (`<path>a.ts</path>`), mixed with the above
// and closed either way — read in order, each value consumed whole, so markup
// inside a value is never taken for an argument.
function xmlArgs(body: string, whole: boolean, tool: string): Arg[] {
  // A list with no name on it is the edits.
  if (LIVE_TOOLS.has(tool)) body = body.replace(/<parameter>(?=\s*\[)/, "<parameter=edits>");
  const args: Arg[] = [];
  const param = new RegExp(xmlOpenTag("parameter"), "g");
  // `</name>` where nothing is open and a value follows opens one too.
  const element = /<(\/?)([A-Za-z_][\w-]*)>/g;
  const opens = (e: RegExpExecArray) =>
    !XML_SCAFFOLD.has(e[2]) && (!e[1] || /^\n?[^<\s]/.test(body.slice(e.index + e[0].length)));
  const compact = new RegExp(XML_COMPACT.source, "g");
  let i = 0;
  for (;;) {
    param.lastIndex = i;
    element.lastIndex = i;
    compact.lastIndex = i;
    const p = param.exec(body);
    let e = element.exec(body);
    while (e && !opens(e)) e = element.exec(body);
    let c = compact.exec(body);
    while (c && XML_SCAFFOLD.has(c[1])) c = compact.exec(body);
    if (c && (!p || c.index < p.index) && (!e || c.index < e.index)) {
      if (!args.some((a) => a.key === c![1])) args.push({ key: c[1], text: compactValue(c[2]), done: true });
      i = c.index + c[0].length;
      continue;
    }
    const m = p && (!e || p.index <= e.index) ? p : e;
    if (!m) return args;
    const key = m === p ? m[1] : m[2];
    let start = m.index + m[0].length;
    if (m === p && opensTheArgs(key.trim(), tool, body.slice(start))) {
      i = start;
      continue;
    }
    if (body[start] === "\n") start++;
    const end = xmlValueEnd(body, start, key, m === p, whole);
    if (!end) {
      let v = body.slice(start);
      for (const c of ["</parameter>", "</param>", `</${key}>`]) v = withoutPartialMarker(v, `\n${c}`);
      args.push({ key, text: unCdata(v), done: false });
      return args;
    }
    const close = end.at;
    let v = body.slice(start, close);
    if (v.endsWith("\n")) v = v.slice(0, -1);
    if (!args.some((a) => a.key === key)) args.push({ key, text: unCdata(v), done: true });
    i = close + end.len;
  }
}

// ── A cursor over text that may end at any point ──
class Scan {
  i = 0;
  constructor(readonly s: string) {}
  get end(): boolean {
    return this.i >= this.s.length;
  }
  ws(): void {
    while (this.i < this.s.length && /\s/.test(this.s[this.i])) this.i++;
  }
  /** A quoted string with backslash escapes, as JSON and LFM write them. */
  quoted(q: string): { text: string; done: boolean } {
    let out = "";
    this.i++; // the opening quote
    while (this.i < this.s.length) {
      const c = this.s[this.i];
      if (c === q) {
        this.i++;
        return { text: out, done: true };
      }
      if (c === "\\") {
        if (this.i + 1 >= this.s.length) break; // the escape has not arrived
        const e = this.s[this.i + 1];
        if (e === "u") {
          const hex = this.s.slice(this.i + 2, this.i + 6);
          if (hex.length < 4) break;
          out += String.fromCharCode(parseInt(hex, 16) || 0);
          this.i += 6;
          continue;
        }
        out += e === "n" ? "\n" : e === "t" ? "\t" : e === "r" ? "\r" : e === "b" ? "\b" : e === "f" ? "\f" : e;
        this.i += 2;
        continue;
      }
      out += c;
      this.i++;
    }
    this.i = this.s.length;
    return { text: out, done: false };
  }
  /** Skip a bracketed value; false when it has not closed yet. */
  skipNested(): boolean {
    const stack: string[] = [];
    while (this.i < this.s.length) {
      const c = this.s[this.i];
      if (c === '"' || c === "'") {
        if (!this.quoted(c).done) return false;
        continue;
      }
      if (this.s.startsWith('<|"|>', this.i)) {
        const close = this.s.indexOf('<|"|>', this.i + 5);
        if (close === -1) return false;
        this.i = close + 5;
        continue;
      }
      if (c === "{" || c === "[") stack.push(c === "{" ? "}" : "]");
      else if (c === "}" || c === "]") {
        stack.pop();
        if (stack.length === 0) {
          this.i++;
          return true;
        }
      }
      this.i++;
    }
    return false;
  }
}

// ── json: {"name": "…", "arguments": {…}} — or the arguments laid out flat ──
function jsonArgs(src: string): { name?: string; args: Arg[] } {
  const sc = new Scan(src);
  const top: Arg[] = [];
  const nested: Arg[] = [];
  let name: string | undefined;
  let sawNested = false;
  const object = (into: Arg[], depth: number): boolean => {
    sc.i++; // {
    for (;;) {
      sc.ws();
      if (sc.end) return false;
      if (sc.s[sc.i] === "}") {
        sc.i++;
        return true;
      }
      if (sc.s[sc.i] === ",") {
        sc.i++;
        continue;
      }
      if (sc.s[sc.i] !== '"') return false;
      const key = sc.quoted('"');
      if (!key.done) return false;
      sc.ws();
      if (sc.s[sc.i] !== ":") return false;
      sc.i++;
      sc.ws();
      if (sc.end) return false;
      const c = sc.s[sc.i];
      if (c === '"') {
        const v = sc.quoted('"');
        if (depth === 0 && key.text === "name") {
          if (v.done) name = v.text;
        } else into.push({ key: key.text, text: v.text, done: v.done });
        if (!v.done) return false;
      } else if (c === "{" && depth === 0 && (key.text === "arguments" || key.text === "parameters" || key.text === "args")) {
        sawNested = true;
        if (!object(nested, 1)) return false;
      } else if (c === "{" || c === "[") {
        const from = sc.i;
        const closed = sc.skipNested();
        into.push({ key: key.text, raw: sc.s.slice(from, sc.i), done: closed });
        if (!closed) return false;
      } else {
        while (!sc.end && !/[,}\s]/.test(sc.s[sc.i])) sc.i++;
        into.push({ key: key.text, done: !sc.end });
      }
    }
  };
  const brace = src.indexOf("{");
  if (brace === -1) return { args: [] };
  sc.i = brace;
  object(top, 0);
  return { name, args: sawNested && nested.length > 0 ? nested : top };
}

// ── gemma: call:name{key:<|"|>text<|"|>,n:5} ──
const GEMMA_END = "<tool_call|>";
/** The text at `i`, read as the call is when it runs (gemmaCallAt): a quote
 *  closes it only where a value can end, and text that turns out to have no
 *  quotes around it — a whole file after `content:`, which may open with
 *  `"""` — goes on to the brace that closes the call. Ended at the first
 *  quote, such a file was written to its last line with no line counted. */
function gemmaText(s: string, i: number): { text: string; done: boolean; next: number } {
  const unescaped = (t: string) => new Scan(`"${t}`).quoted('"').text;
  const bare = () => {
    const close = s.indexOf(GEMMA_END, i);
    const end = close === -1 ? -1 : s.lastIndexOf("}", close);
    return end > i
      ? { text: s.slice(i, end), done: true, next: end }
      : { text: withoutPartialMarker(s.slice(i), GEMMA_END), done: false, next: s.length };
  };
  const q = s[i];
  if (q === '"') {
    let j = i + 1;
    while (j < s.length && s[j] !== '"') j += s[j] === "\\" ? 2 : 1;
    const after = /^\s*/.exec(s.slice(j + 1, j + 200))![0].length + j + 1;
    if (j < s.length && after < s.length && !",}]".includes(s[after])) return bare();
    const sc = new Scan(s);
    sc.i = i;
    const v = sc.quoted('"');
    return { text: v.text, done: v.done && after < s.length, next: sc.i };
  }
  if (q === "'") {
    const plain = (t: string) => (t.includes("\n") ? t.replace(/\\'/g, "'") : unescaped(t.replace(/"/g, '\\"')));
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === "\\") {
        j++;
        continue;
      }
      if (s[j] !== "'") continue;
      const rest = s.slice(j + 1, j + 120);
      // What follows the quote is not all there: it may well be the closing one.
      if (j + 1 + rest.length === s.length && /^\s*(?:,\s*["'<|\w]*\s*)?$/.test(rest)) return { text: plain(s.slice(i + 1, j)), done: false, next: s.length };
      if (/^\s*(?:[}\]]|,\s*(?:[A-Za-z_]\w*\s*:|["']\w+["']\s*:|<\|"\|>|[{[]))/.test(rest)) return { text: plain(s.slice(i + 1, j)), done: true, next: j + 1 };
    }
    return { text: plain(s.slice(i + 1)), done: false, next: s.length };
  }
  return bare();
}
function gemmaArgs(src: string): Arg[] {
  const Q = '<|"|>';
  const sc = new Scan(src);
  const args: Arg[] = [];
  for (;;) {
    sc.ws();
    if (sc.end || sc.s[sc.i] === "}") return args;
    if (sc.s[sc.i] === ",") {
      sc.i++;
      continue;
    }
    const at = /^(?:<\|"\|>([^<\n]*)<\|"\|>|"([^"\n]*)"|'([^'\n]*)'|([A-Za-z_][\w-]*))\s*:\s*/.exec(sc.s.slice(sc.i, sc.i + 80));
    if (!at) return args;
    const key = [at[0], at[1] ?? at[2] ?? at[3] ?? at[4]];
    sc.i += key[0].length;
    if (sc.end) return args;
    if (sc.s.startsWith(Q, sc.i)) {
      const close = sc.s.indexOf(Q, sc.i + Q.length);
      if (close === -1) {
        args.push({ key: key[1], text: withoutPartialMarker(sc.s.slice(sc.i + Q.length), Q), done: false });
        return args;
      }
      args.push({ key: key[1], text: sc.s.slice(sc.i + Q.length, close), done: true });
      sc.i = close + Q.length;
    } else if (Q.startsWith(sc.s.slice(sc.i))) {
      return args; // the opening marker itself is still arriving
    } else if (sc.s[sc.i] === '"' || sc.s[sc.i] === "'") {
      const v = gemmaText(sc.s, sc.i);
      args.push({ key: key[1], text: v.text, done: v.done });
      if (!v.done) return args;
      sc.i = v.next;
    } else if (sc.s[sc.i] === "{" || sc.s[sc.i] === "[") {
      const from = sc.i;
      const closed = sc.skipNested();
      args.push({ key: key[1], raw: sc.s.slice(from, sc.i), done: closed });
      if (!closed) return args;
    } else {
      const from = sc.i;
      while (!sc.end && !",}]".includes(sc.s[sc.i])) sc.i++;
      const word = sc.s.slice(from, sc.i).trim();
      if (word.includes("\n")) {
        const v = gemmaText(sc.s, from);
        args.push({ key: key[1], text: v.text, done: v.done });
        if (!v.done) return args;
        sc.i = v.next;
      } else {
        const text = /^(?:true|false|null|-?[\d.]*)$/.test(word) ? undefined : word;
        args.push({ key: key[1], ...(text === undefined ? {} : { text }), done: !sc.end });
      }
    }
  }
}

// ── arg_key/arg_value pairs: K2 Horizon's (`<ifm|arg_key>`) and GLM's (`<arg_key>`) ──
function argKeyArgs(src: string, ns: "ifm|" | "" = "ifm|"): Arg[] {
  const args: Arg[] = [];
  const n = ns ? "ifm\\|" : "";
  const key = new RegExp(`<${n}arg_key>\\s*([^<]*?)\\s*</${n}arg_key>\\s*(?:<${n}arg_type>[^<]*</${n}arg_type>\\s*)?<${n}arg_value>`, "g");
  const closer = `</${ns}arg_value>`;
  let m: RegExpExecArray | null;
  while ((m = key.exec(src))) {
    let start = m.index + m[0].length;
    if (src[start] === "\n") start++;
    const close = src.indexOf(closer, start);
    if (close === -1) {
      args.push({ key: m[1], text: withoutPartialMarker(src.slice(start), `\n${closer}`), done: false });
      return args;
    }
    let v = src.slice(start, close);
    if (v.endsWith("\n")) v = v.slice(0, -1);
    args.push({ key: m[1], text: v, done: true });
    key.lastIndex = close + closer.length;
  }
  return args;
}

// ── lfm: [name(key="text", n=5)] ──
function lfmArgs(src: string): Arg[] {
  const sc = new Scan(src);
  const args: Arg[] = [];
  for (;;) {
    sc.ws();
    if (sc.end || sc.s[sc.i] === ")") return args;
    if (sc.s[sc.i] === ",") {
      sc.i++;
      continue;
    }
    const key = /^([A-Za-z_]\w*)\s*=\s*/.exec(sc.s.slice(sc.i, sc.i + 80));
    if (!key) return args;
    sc.i += key[0].length;
    if (sc.end) return args;
    const c = sc.s[sc.i];
    if (c === '"' || c === "'") {
      const v = sc.quoted(c);
      args.push({ key: key[1], text: v.text, done: v.done });
      if (!v.done) return args;
    } else if (c === "{" || c === "[") {
      const from = sc.i;
      const closed = sc.skipNested();
      args.push({ key: key[1], raw: sc.s.slice(from, sc.i), done: closed });
      if (!closed) return args;
    } else {
      while (!sc.end && !",)".includes(sc.s[sc.i])) sc.i++;
      args.push({ key: key[1], done: !sc.end });
    }
  }
}

/** An edits array as far as it has arrived — `[{old_string, new_string}, …]`
 *  in any of the spellings the call formats produce: JSON, Python-style
 *  quotes, Gemma's bare keys and <|"|> strings. It stops at the first value
 *  that has not finished. */
function partialEdits(src: string): LiveEdit[] {
  const Q = '<|"|>';
  const out: LiveEdit[] = [];
  const open = src.indexOf("[");
  if (open === -1) return out;
  const sc = new Scan(src);
  sc.i = open + 1;
  for (;;) {
    sc.ws();
    if (sc.end || sc.s[sc.i] === "]") return out;
    if (sc.s[sc.i] === ",") {
      sc.i++;
      continue;
    }
    if (sc.s[sc.i] !== "{") return out;
    sc.i++;
    const edit: LiveEdit = {};
    out.push(edit);
    for (;;) {
      sc.ws();
      if (sc.end) return out;
      const c = sc.s[sc.i];
      if (c === "}") {
        sc.i++;
        break;
      }
      if (c === ",") {
        sc.i++;
        continue;
      }
      let key: string;
      if (sc.s.startsWith(Q, sc.i)) {
        const close = sc.s.indexOf(Q, sc.i + Q.length);
        if (close === -1) return out;
        key = sc.s.slice(sc.i + Q.length, close);
        sc.i = close + Q.length;
      } else if (c === '"' || c === "'") {
        const k = sc.quoted(c);
        if (!k.done) return out;
        key = k.text;
      } else {
        const m = /^[A-Za-z_]\w*/.exec(sc.s.slice(sc.i, sc.i + 60));
        if (!m) return out;
        key = m[0];
        sc.i += key.length;
      }
      sc.ws();
      if (sc.s[sc.i] !== ":" && sc.s[sc.i] !== "=") return out;
      sc.i++;
      sc.ws();
      if (sc.end) return out;
      let text: string | undefined;
      let done = true;
      if (sc.s.startsWith(Q, sc.i)) {
        const close = sc.s.indexOf(Q, sc.i + Q.length);
        if (close === -1) {
          text = withoutPartialMarker(sc.s.slice(sc.i + Q.length), Q);
          done = false;
        } else {
          text = sc.s.slice(sc.i + Q.length, close);
          sc.i = close + Q.length;
        }
      } else if (Q.startsWith(sc.s.slice(sc.i))) {
        return out;
      } else if (sc.s[sc.i] === '"' || sc.s[sc.i] === "'") {
        const v = sc.quoted(sc.s[sc.i]);
        text = v.text;
        done = v.done;
      } else if (sc.s[sc.i] === "{" || sc.s[sc.i] === "[") {
        if (!sc.skipNested()) return out;
      } else {
        while (!sc.end && !",}".includes(sc.s[sc.i])) sc.i++;
      }
      if (text !== undefined) {
        if (OLD_KEYS.includes(key)) {
          edit.old = text;
          edit.oldDone = done;
        } else if (NEW_KEYS.includes(key)) {
          edit.new = text;
          edit.newDone = done;
        }
        if (!done) return out;
      }
    }
  }
}

const INKLING_CALL_HEAD = /^(?:<\|message_model\|>)?([\w.-]+)<\|content_invoke_tool_json\|>/;
/** Olala's call as its tools channel holds it, up to where the arguments begin. */
const OLALA_CALL_HEAD = /^(?:<\|channel_start\|>tools<\|content\|>)?\s*<toolcalls>\s*<call\b[^>]*>\s*<name>\s*([\w.-]+)\s*<\/name>\s*<arguments>/;

/** GigaChat 4's call, up to where its arguments begin. */
const GCML_CALL_HEAD = /^(?:<｜GCML｜tool_calls>\s*)?<｜GCML｜invoke\s+name\s*=\s*"([\w.-]+)"\s*>/;

// ── gcml: <｜GCML｜parameter name="key" string="true">value</｜GCML｜parameter> ──
function gcmlArgs(body: string): Arg[] {
  const CLOSE = "</｜GCML｜parameter>";
  const open = /<｜GCML｜parameter\s+name\s*=\s*"([^"]+)"(?:\s+string\s*=\s*"(true|false)")?\s*>/g;
  const args: Arg[] = [];
  for (let m: RegExpExecArray | null; (m = open.exec(body)); ) {
    const start = m.index + m[0].length;
    const end = body.indexOf(CLOSE, start);
    const done = end !== -1;
    const v = done ? body.slice(start, end) : withoutPartialMarker(body.slice(start), CLOSE);
    if (!args.some((a) => a.key === m![1])) {
      args.push(m[2] === "false" ? { key: m[1], raw: v, done } : { key: m[1], text: v, done });
    }
    if (!done) break;
    open.lastIndex = end + CLOSE.length;
  }
  return args;
}

/** The call being written at the end of `raw` and its arguments, as far as
 *  they have arrived; null until its tool is named. */
function callSoFar(raw: string): { name: string; args: Arg[] } | null {
  const s = callText(raw);
  if (s === null) return null;
  let name: string | undefined;
  let args: Arg[] = [];
  if (s.startsWith("<|tool_call>")) {
    const head = /^<\|tool_call>call:([\w.-]+)\s*\{/.exec(s);
    if (!head) return null;
    name = head[1];
    args = gemmaArgs(s.slice(head[0].length));
  } else if (s.startsWith("<ifm|tool_call")) {
    const head = /^(?:<ifm\|tool_calls>\s*)?<ifm\|tool_call>/.exec(s);
    if (!head) return null;
    const body = s.slice(head[0].length);
    if (body.trimStart().startsWith("{")) {
      const j = jsonArgs(body.trimStart());
      name = j.name;
      args = j.args;
    } else {
      const nm = /^([A-Za-z_][\w.-]*)\s/.exec(body);
      if (!nm) return null;
      name = nm[1];
      args = argKeyArgs(body.slice(nm[0].length));
    }
    if (!name) return null;
  } else if (INKLING_CALL_HEAD.test(s)) {
    // Inkling: `<|message_model|>NAME<|content_invoke_tool_json|>` and
    // `{"name":"NAME","args":{…}}`.
    const head = INKLING_CALL_HEAD.exec(s);
    if (!head) return null;
    name = head[1];
    const end = s.indexOf("<|end_message|>", head[0].length);
    args = jsonArgs(s.slice(head[0].length, end === -1 ? undefined : end).trimStart()).args;
  } else if (GCML_CALL_HEAD.test(s)) {
    // GigaChat 4: `<｜GCML｜invoke name="NAME">` and its parameters, text
    // written as is (string="true"), the rest as JSON.
    const head = GCML_CALL_HEAD.exec(s);
    if (!head) return null;
    name = head[1];
    const end = s.indexOf("</｜GCML｜invoke>", head[0].length);
    args = gcmlArgs(s.slice(head[0].length, end === -1 ? undefined : end));
  } else if (s.startsWith("<|tool_call|>")) {
    // Aion: the JSON form between `<|tool_call|>` and `<|/tool_call|>`.
    const end = s.indexOf("<|/tool_call|>");
    const j = jsonArgs(s.slice("<|tool_call|>".length, end === -1 ? undefined : end).trimStart());
    name = j.name;
    args = j.args;
    if (!name) return null;
  } else if (OLALA_CALL_HEAD.test(s)) {
    // Olala: `<toolcalls><call …><name>NAME</name><arguments>{…}` in its tools
    // channel, the arguments a JSON object of their own.
    const head = OLALA_CALL_HEAD.exec(s);
    if (!head) return null;
    name = head[1];
    const end = s.indexOf("</arguments>", head[0].length);
    args = jsonArgs(s.slice(head[0].length, end === -1 ? undefined : end).trimStart()).args;
  } else if (s.startsWith("<|tool_call_start|>")) {
    const head = /^<\|tool_call_start\|>\s*\[?\s*([\w.-]+)\s*\(/.exec(s);
    if (!head) return null;
    name = head[1];
    args = lfmArgs(s.slice(head[0].length));
  } else {
    const body = s.startsWith("<tool_call>") ? s.slice("<tool_call>".length) : s;
    const trimmed = body.trimStart();
    const glm = s.startsWith("<tool_call>") ? /^([A-Za-z_][\w.-]*)\s*<arg_key>/.exec(trimmed) : null;
    if (trimmed.startsWith("{")) {
      const j = jsonArgs(trimmed);
      name = j.name;
      args = j.args;
      // Its name in a call of its own, and the arguments in the next one.
      const apart = name && !args.length ? /^\{[^{}]*\}\s*<\/tool_call>\s*<tool_call>\s*(?=\{)/.exec(trimmed) : null;
      const next = apart && jsonArgs(trimmed.slice(apart[0].length));
      if (next && !next.name) args = next.args;
    } else if (glm) {
      name = glm[1];
      const end = trimmed.indexOf("</tool_call>");
      args = argKeyArgs(trimmed.slice(glm[1].length, end === -1 ? undefined : end), "");
    } else {
      const fn = new RegExp(xmlOpenTag("function")).exec(body);
      if (!fn) return null;
      name = fn[1];
      const end = body.indexOf("</function>", fn.index + fn[0].length);
      args = xmlArgs(body.slice(fn.index + fn[0].length, end === -1 ? undefined : end), end !== -1, fn[1].trim());
    }
    if (!name) return null;
  }
  // Everything in one argument more, `args` or `arguments`, as the list of the
  // tools writes them: what is in it is the call's (unwrappedArgs).
  const wrapped = args.find((a) => ARG_WRAPPERS.has(a.key));
  if (wrapped && LIVE_TOOLS.has(name) && args.every((a) => a === wrapped || a.key === "note")) {
    const inner = jsonArgs(wrapped.raw ?? wrapped.text ?? "").args;
    args = [...inner, ...args.filter((a) => a !== wrapped && !inner.some((b) => b.key === a.key))];
  }
  return name ? { name, args } : null;
}

/** How a call being written begins: its tool ("" until named), what it says
 *  to the user, and whether that is all there is of it yet — its `note` comes
 *  ahead of its other arguments, and a file call's path is no name until it is
 *  whole. Null when no call is being written. */
export interface CallOpening {
  name: string;
  note: string;
  pending: boolean;
}
export function callOpening(raw: string): CallOpening | null {
  const s = callText(raw);
  if (s === null) return null;
  const c = callSoFar(raw);
  // With no argument read, it has only begun — or is written in no way known
  // here, and then its name is all there will be.
  if (!c?.args.length) return { name: c?.name ?? "", note: "", pending: s.length < 160 };
  const arg = c.args.find((a) => a.key === "note");
  // Its closing tag comes in a piece at a time, and is not a word of it.
  const said = (arg?.done ? arg.text : arg?.text?.replace(/<[^<>]*$/, "")) ?? "";
  const file = LIVE_TOOLS.has(c.name);
  return {
    name: c.name,
    // `…` is what a call sent back for a note was shown (see takeNote).
    note: /\p{L}/u.test(said) ? said.trim() : "",
    pending: c.args.every((a) => a.key === "note" || (file && PATH_KEYS.includes(a.key) && !a.done)),
  };
}

/** The file write or edit being written at the end of `raw`, as far as it has
 *  got; null when the output is not (yet) such a call. */
export function liveFileCall(raw: string): LiveView | null {
  const c = callSoFar(raw);
  if (!c || !LIVE_TOOLS.has(c.name)) return null;
  const { name, args } = c;
  const pick = (keys: string[]) => args.find((a) => keys.includes(a.key));
  const view: LiveView = { name: name as LiveTool };
  const path = pick(PATH_KEYS);
  if (path?.done && path.text) view.path = path.text;
  const note = pick(["note"]);
  if (note?.done && note.text?.trim()) view.note = note.text.trim();
  const content = pick(CONTENT_KEYS);
  const editsArg = pick(EDITS_KEYS);
  // A file written whole is its content, whatever else was given with it.
  if (editsArg && !(name === "write_file" && content?.text !== undefined)) {
    // XML writes the array as the parameter's text; the others as a value.
    view.edits = partialEdits(editsArg.raw ?? editsArg.text ?? "");
    return view;
  }
  if (content?.text !== undefined) {
    view.content = content.text;
    view.contentDone = content.done;
  }
  const old = pick(OLD_KEYS);
  const nu = pick(NEW_KEYS);
  if (old?.text !== undefined || nu?.text !== undefined) {
    view.edits = [
      {
        ...(old?.text !== undefined ? { old: old.text, oldDone: old.done } : {}),
        ...(nu?.text !== undefined ? { new: nu.text, newDone: nu.done } : {}),
      },
    ];
  }
  return view;
}

/** How much of a file a live card lays out whole: past this, the changes are
 *  shown on their own. */
const LIVE_BEFORE_MAX = 200_000;
/** A live view redraws several times a second — a smaller diff matrix than
 *  the finished card may use. */
const LIVE_LCS_CELLS = 1_000_000;

/** `pending`: an old line the text being written has not reached yet — not
 *  removed, not kept, only not there yet (drawn dimmed). */
export type LiveRowKind = "ctx" | "add" | "del" | "pending";
export interface LiveRow {
  kind: LiveRowKind;
  text: string;
  /** Part of the block the model is copying out to replace (being found). */
  found?: boolean;
}

/** What a live card draws: the file, with the changes in it so far, and the
 *  line the model is at — the view follows it the way Canvas's patch view
 *  does: to a block, through its rewrite, on to the next. */
export interface LiveScan {
  rows: LiveRow[];
  /** Row the model is at, or null before it is anywhere. */
  head: number | null;
  added: number;
  removed: number;
}

const splitLines = (s: string): string[] => (s.length ? s.split("\n") : []);
/** Never a line of anything: keeps a half-written text's last line from being
 *  matched against the end of the file. */
const SENTINEL = "\u0000chaty-live-end\u0000";

/** a → b as rows over the whole of both: shared lines at either end as they
 *  are, the stretch between them diffed. */
function wholeRows(a: string[], b: string[], weight?: (line: string) => number): LiveRow[] {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length;
  let eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) {
    ea--;
    eb--;
  }
  const rows: LiveRow[] = a.slice(0, s).map((text) => ({ kind: "ctx", text }));
  if (ea > s || eb > s) {
    const mid = diffLines(a.slice(s, ea).join("\n"), b.slice(s, eb).join("\n"), Number.POSITIVE_INFINITY, LIVE_LCS_CELLS, weight);
    // A middle that is all one side diffs to rows from a joined empty string —
    // keep the line counts exact.
    if (ea === s) rows.push(...b.slice(s, eb).map((text): LiveRow => ({ kind: "add", text })));
    else if (eb === s) rows.push(...a.slice(s, ea).map((text): LiveRow => ({ kind: "del", text })));
    else rows.push(...mid.rows.map((r): LiveRow => ({ kind: r.kind, text: r.text })));
  }
  rows.push(...a.slice(ea).map((text): LiveRow => ({ kind: "ctx", text })));
  return rows;
}

/**
 * a → b where b is still being written. The lines written so far are matched
 * against the old ones; old lines past the last one matched are `pending` and
 * go after what has been written, dimmed — the model has not got there, and
 * may yet write them again. The head is the line being written.
 *
 * Only whole lines are matched, one that is in the file once before a brace or
 * an empty line, and with the nearest old line it can be. Old lines are
 * passed over — removed — only for one that says where the model is: a brace
 * is found again anywhere further on, and each one written called everything
 * up to the next like it removed, "−100" for a moment in a file two lines were
 * changed in. Until a line that is in the file once, the old lines wait.
 */
function writingRows(a: string[], b: string[]): { rows: LiveRow[]; head: number } {
  const typing = b[b.length - 1] ?? "";
  const times = new Map<string, number>();
  for (const l of a) times.set(l, (times.get(l) ?? 0) + 1);
  const tells = (l: string) => times.get(l) === 1 && /[\p{L}\p{N}]/u.test(l);
  const raw = wholeRows(a, [...b.slice(0, -1), SENTINEL], (l) => (tells(l) ? 8 : 1)).filter((r) => r.text !== SENTINEL);
  let lastKept = -1;
  let passed = false;
  raw.forEach((r, k) => {
    if (r.kind === "del") passed = true;
    else if (r.kind === "ctx" && (!passed || tells(r.text))) {
      lastKept = k;
      passed = false;
    }
  });
  const written: LiveRow[] = [];
  const pending: LiveRow[] = [];
  raw.forEach((r, k) => {
    if (k <= lastKept) return void written.push(r);
    if (r.kind !== "add") pending.push({ kind: "pending", text: r.text });
    if (r.kind !== "del") written.push({ kind: "add", text: r.text });
  });
  // The line being typed is the start of the next old line: an unchanged line
  // being copied out, shown as it is rather than flashing up as new until its
  // last character arrives. A line only just begun — nothing on it yet — is
  // not a line of the file so far.
  if (typing) {
    if (pending[0]?.text.startsWith(typing)) written.push({ kind: "ctx", text: pending.shift()!.text });
    else written.push({ kind: "add", text: typing });
  }
  let head = -1;
  for (let k = 0; k < written.length; k++) if (written[k].kind !== "del") head = k;
  return { rows: [...written, ...pending], head: Math.max(0, head) };
}

/** A replacement placed in the file: the whole lines it covers in the text as
 *  it stands, and what surrounds the replaced text on its first and last. */
interface Placed {
  start: number;
  end: number;
  prefix: string;
  suffix: string;
}

/** Where `old` sits in `text`: verbatim first, then line by line ignoring
 *  indentation and trailing space (the edit tool accepts that match too). A
 *  `partial` old may stop mid-line. */
function place(text: string, old: string, partial: boolean): Placed | null {
  const at = text.indexOf(old);
  if (at !== -1) {
    const start = text.lastIndexOf("\n", at - 1) + 1;
    const oldEnd = at + old.length;
    const lineEnd = text.indexOf("\n", oldEnd);
    const stop = lineEnd === -1 ? text.length : lineEnd;
    const startLine = start === 0 ? 0 : text.slice(0, start).split("\n").length - 1;
    const endLine = startLine + text.slice(start, stop).split("\n").length;
    return { start: startLine, end: endLine, prefix: text.slice(start, at), suffix: text.slice(oldEnd, stop) };
  }
  const lines = splitLines(text).map((l) => l.trim());
  const want = old.split("\n").map((l) => l.trim());
  if (partial && want.length > 1 && want[want.length - 1] === "") want.pop();
  while (want.length && want[0] === "") want.shift();
  if (!want.length || (want.length === 1 && want[0].length < 3)) return null;
  for (let i = 0; i + want.length <= lines.length; i++) {
    let ok = true;
    for (let j = 0; j < want.length && ok; j++) {
      const last = j === want.length - 1;
      ok = partial && last ? lines[i + j].startsWith(want[j]) : lines[i + j] === want[j];
    }
    if (ok) return { start: i, end: i + want.length, prefix: "", suffix: "" };
  }
  return null;
}

interface Hunk {
  /** Where it is in the file as it was. */
  baseStart: number;
  baseLen: number;
  lines: string[];
  /** Still being written. */
  writing: boolean;
}

/** A line range of the text with every earlier hunk applied, in the file as it
 *  was; null when it runs into one of those hunks. */
function toBase(hunks: Hunk[], start: number, end: number): { start: number; end: number } | null {
  let delta = 0;
  for (const h of hunks) {
    const vStart = h.baseStart + delta;
    const vEnd = vStart + h.lines.length;
    if (end <= vStart) break;
    if (start >= vEnd) {
      delta += h.lines.length - h.baseLen;
      continue;
    }
    return null;
  }
  return { start: start - delta, end: end - delta };
}

/** The text of `base` with `hunks` applied. */
function applied(base: string[], hunks: Hunk[]): string {
  const out: string[] = [];
  let at = 0;
  for (const h of hunks) {
    out.push(...base.slice(at, h.baseStart), ...h.lines);
    at = h.baseStart + h.baseLen;
  }
  out.push(...base.slice(at));
  return out.join("\n");
}

/** The rows and the lines they add and remove — or, once the text is written
 *  whole, the change as every other place that shows it counts it
 *  (changeCounts), so the number is the finished card's before it is. */
function counted(rows: LiveRow[], head: number | null, whole?: { added: number; removed: number }): LiveScan {
  if (whole) return { rows, head, ...whole };
  let added = 0;
  let removed = 0;
  for (const r of rows) {
    if (r.kind === "add") added++;
    else if (r.kind === "del") removed++;
  }
  return { rows, head, added, removed };
}

/** Replacements with no file to place them in: each one on its own. */
function editsAlone(edits: LiveEdit[]): LiveScan | null {
  const rows: LiveRow[] = [];
  let head: number | null = null;
  edits.forEach((e, k) => {
    if (e.old === undefined && e.new === undefined) return;
    if (k > 0 && rows.length) rows.push({ kind: "ctx", text: "⋯" });
    const a = splitLines(e.old ?? "");
    if (e.new === undefined) {
      rows.push(...a.map((text): LiveRow => ({ kind: "ctx", text, found: true })));
      head = rows.length - 1;
      return;
    }
    if (e.newDone) {
      rows.push(...wholeRows(a, splitLines(e.new)));
      head = rows.length - 1;
      return;
    }
    const w = writingRows(a, splitLines(e.new));
    head = rows.length + w.head;
    rows.push(...w.rows);
  });
  return rows.length ? counted(rows, head) : null;
}

const scans = new WeakMap<LiveView, LiveScan | null>();
/** The scan of a live step's call, made once for each update of it: its card,
 *  the folded run's line and the status line over the composer all show the
 *  count of this one. */
export function liveScanOf(v: LiveView): LiveScan | null {
  let s = scans.get(v);
  if (s === undefined) scans.set(v, (s = liveScan(v)));
  return s;
}

/** What a live card shows for what has arrived so far. */
export function liveScan(v: LiveView): LiveScan | null {
  const before = v.before !== undefined && v.before.length <= LIVE_BEFORE_MAX ? v.before : undefined;
  if (v.name === "write_file") {
    if (v.content === undefined) return null;
    const a = splitLines(before ?? "");
    const b = splitLines(v.content);
    if (v.contentDone) {
      const rows = wholeRows(a, b);
      let head = -1;
      rows.forEach((r, k) => {
        if (r.kind !== "ctx") head = k;
      });
      return counted(rows, head >= 0 ? head : null, changeCounts(v.before ?? "", v.content));
    }
    const w = writingRows(a, b);
    return counted(w.rows, w.head);
  }
  const edits = v.edits ?? [];
  if (!edits.length) return null;
  if (before === undefined) return editsAlone(edits);

  // The edits in the order they were written, each placed in the file as the
  // ones before it left it — as the tool will apply them.
  const base = splitLines(before);
  const hunks: Hunk[] = [];
  let found: { start: number; end: number } | null = null;
  let aimed: "found" | "writing" | null = null;
  for (const e of edits) {
    if (!e.old) continue;
    const text = applied(base, hunks);
    const at = place(text, e.old, !e.oldDone);
    if (!at) continue;
    const range = toBase(hunks, at.start, at.end);
    if (!range) continue;
    if (!e.oldDone || e.new === undefined) {
      // Still copying out the text to replace: that is where it is looking.
      found = range;
      aimed = "found";
      continue;
    }
    const lines = splitLines(at.prefix + e.new + (e.newDone ? at.suffix : ""));
    hunks.push({ baseStart: range.start, baseLen: range.end - range.start, lines, writing: !e.newDone });
    hunks.sort((x, y) => x.baseStart - y.baseStart);
    if (!e.newDone) aimed = "writing";
    else aimed = null;
  }

  const rows: LiveRow[] = [];
  let head: number | null = null;
  let lastChange: number | null = null;
  let at = 0;
  const context = (from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const inFound = found !== null && i >= found.start && i < found.end;
      rows.push(inFound ? { kind: "ctx", text: base[i], found: true } : { kind: "ctx", text: base[i] });
      if (inFound && aimed === "found") head = rows.length - 1;
    }
  };
  for (const h of hunks) {
    context(at, h.baseStart);
    const old = base.slice(h.baseStart, h.baseStart + h.baseLen);
    if (h.writing) {
      const w = writingRows(old, h.lines);
      if (aimed === "writing") head = rows.length + w.head;
      rows.push(...w.rows);
    } else {
      rows.push(...wholeRows(old, h.lines));
      lastChange = rows.length - 1;
    }
    at = h.baseStart + h.baseLen;
  }
  context(at, base.length);
  const whole = hunks.length > 0 && edits.every((e) => e.newDone) ? changeCounts(before, applied(base, hunks)) : undefined;
  return counted(rows, head ?? lastChange, whole);
}
