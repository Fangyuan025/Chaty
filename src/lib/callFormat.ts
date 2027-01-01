/** The tool-call format the current agent turn teaches — the one the loaded
 *  model's chat template was trained on (ModelInfo.toolFormat), or the
 *  fallback the user picked for a family whose template names none:
 *
 *    xml    Qwen3.5/3.6/3.8   <tool_call>\n<function=name>\n<parameter=key>\nvalue\n</parameter>\n</function>\n</tool_call>
 *    json   Qwen3, QwQ        <tool_call>{"name":"…","arguments":{…}}</tool_call>
 *    gemma  Gemma 4           <|tool_call>call:name{key:<|"|>text<|"|>,n:5}<tool_call|>
 *    lfm    LFM2              <|tool_call_start|>[name(key="value")]<|tool_call_end|>
 *    minicpm MiniCPM5         <function name="name"><param name="key">value</param></function>
 *    ifm    K2 Horizon        <ifm|tool_calls>\n<ifm|tool_call>name\n<ifm|arg_key>key</ifm|arg_key>\n<ifm|arg_value>value</ifm|arg_value>\n</ifm|tool_call>\n</ifm|tool_calls>
 *    glm    GLM-4.5/4.6/4.7   <tool_call>name\n<arg_key>key</arg_key>\n<arg_value>value</arg_value>\n</tool_call>
 *    inkling Inkling 2        <|message_model|>name<|content_invoke_tool_json|>{"name":"name","args":{…}}<|end_message|>
 *    olala  Olala             <|channel_start|>tools<|content|><toolcalls><call id="call_1"><name>name</name><arguments>{…}</arguments></call></toolcalls><|channel_end|>
 *    gcml   GigaChat 4        <｜GCML｜tool_calls>\n<｜GCML｜invoke name="name">\n<｜GCML｜parameter name="key" string="true">value</｜GCML｜parameter>\n</｜GCML｜invoke>\n</｜GCML｜tool_calls>
 *    aion   Aion Instruct     <|tool_call|>{"name": "name", "arguments": {…}}<|/tool_call|>
 *
 *  Every format is always PARSED; this decides what the prompt and every
 *  correction teach, so none of them teaches a model a format it was not
 *  trained on. Set at the start of each turn. */
export type CallFormat = "json" | "xml" | "gemma" | "lfm" | "ifm" | "glm" | "minicpm" | "inkling" | "olala" | "gcml" | "aion";

let format: CallFormat = "json";

/** The format a turn uses: the model's own when the setting is "auto" and its
 *  template names one, else the fallback picked for unknown families; a format
 *  chosen by hand overrides both. */
export function resolveToolFormat(
  setting: "auto" | CallFormat,
  native: CallFormat | null | undefined,
  fallback: "xml" | "json",
): CallFormat {
  return setting === "auto" ? (native ?? fallback) : setting;
}

export function setCallFormat(f: CallFormat): void {
  format = f;
}

export function callFormat(): CallFormat {
  return format;
}

/** How the system prompt tells the model to write a call. */
export function callRule(zh: boolean, f: CallFormat): string {
  switch (f) {
    case "xml":
      return zh
        ? "- 每次只调用一个工具。想清楚要做什么之后,按下面的格式输出这一个调用就立即停止——调用之后不要再写任何文字,也不要写第二个调用:\n<tool_call>\n<function=工具名>\n<parameter=参数名>\n参数值(可以多行,原样书写,不需要任何转义)\n</parameter>\n</function>\n</tool_call>\n  必填参数一个都不能少,每个参数一对 <parameter=…></parameter>;数组或对象类型的参数(比如 multi_edit 的 edits)写成 JSON。"
        : "- Call ONE tool at a time. Think it through, then write the one call in this form and STOP immediately — nothing after the call, and no second call:\n<tool_call>\n<function=tool_name>\n<parameter=argument_name>\nthe value (any number of lines, written as is, nothing escaped)\n</parameter>\n</function>\n</tool_call>\n  Every required argument must be there, each in its own <parameter=…></parameter>; an array or object argument (multi_edit's edits, say) is written as JSON.";
    case "gemma":
      return zh
        ? '- 每次只调用一个工具。想清楚要做什么之后,按下面的格式输出这一个调用就立即停止——调用之后不要再写任何文字,也不要写第二个调用:\n<|tool_call>call:工具名{参数名:<|"|>文字值<|"|>,数字参数:5,开关参数:true}<tool_call|>\n  文字值放在两个 <|"|> 之间,原样书写(可以多行,不需要任何转义);必填参数一个都不能少;数组写成 [..],对象写成 {..}。'
        : '- Call ONE tool at a time. Think it through, then write the one call in this form and STOP immediately — nothing after the call, and no second call:\n<|tool_call>call:tool_name{argument_name:<|"|>text value<|"|>,number_argument:5,flag_argument:true}<tool_call|>\n  A text value goes between two <|"|>, written as is (any number of lines, nothing escaped); every required argument must be there; arrays are [..] and objects {..}.';
    case "lfm":
      return zh
        ? '- 每次只调用一个工具。想清楚要做什么之后,按下面的格式输出这一个调用就立即停止——调用之后不要再写任何文字,也不要写第二个调用:\n<|tool_call_start|>[工具名(参数名="文字值", 数字参数=5)]<|tool_call_end|>\n  必填参数一个都不能少;文字值里的双引号写成 \\",换行写成 \\n。'
        : '- Call ONE tool at a time. Think it through, then write the one call in this form and STOP immediately — nothing after the call, and no second call:\n<|tool_call_start|>[tool_name(argument_name="text value", number_argument=5)]<|tool_call_end|>\n  Every required argument must be there; inside a text value write a double quote as \\" and a newline as \\n.';
    case "minicpm":
      return zh
        ? '- 每次只调用一个工具。想清楚要做什么之后,按下面的格式输出这一个调用就立即停止——调用之后不要再写任何文字,也不要写第二个调用:\n<function name="工具名"><param name="参数名">参数值</param></function>\n  必填参数一个都不能少,每个参数一对 <param name="…"></param>;参数值里有 <、& 或换行时,用 <![CDATA[ … ]]> 包住;数组或对象类型的参数(比如 multi_edit 的 edits)写成 JSON。'
        : '- Call ONE tool at a time. Think it through, then write the one call in this form and STOP immediately — nothing after the call, and no second call:\n<function name="tool_name"><param name="argument_name">the value</param></function>\n  Every required argument must be there, each in its own <param name="…"></param>; a value holding <, & or a line break goes inside <![CDATA[ … ]]>; an array or object argument (multi_edit\'s edits, say) is written as JSON.';
    case "ifm":
      return zh
        ? "- 每次只调用一个工具。想清楚要做什么之后,按下面的格式输出这一个调用就立即停止——调用之后不要再写任何文字,也不要写第二个调用:\n<ifm|tool_calls>\n<ifm|tool_call>工具名\n<ifm|arg_key>参数名</ifm|arg_key>\n<ifm|arg_value>参数值(可以多行,原样书写,不需要任何转义)</ifm|arg_value>\n</ifm|tool_call>\n</ifm|tool_calls>\n  必填参数一个都不能少,每个参数一对 arg_key/arg_value;数组或对象类型的参数(比如 multi_edit 的 edits)写成 JSON。"
        : "- Call ONE tool at a time. Think it through, then write the one call in this form and STOP immediately — nothing after the call, and no second call:\n<ifm|tool_calls>\n<ifm|tool_call>tool_name\n<ifm|arg_key>argument_name</ifm|arg_key>\n<ifm|arg_value>the value (any number of lines, written as is, nothing escaped)</ifm|arg_value>\n</ifm|tool_call>\n</ifm|tool_calls>\n  Every required argument must be there, each as an arg_key/arg_value pair; an array or object argument (multi_edit's edits, say) is written as JSON.";
    case "glm":
      return zh
        ? "- 每次只调用一个工具。想清楚要做什么之后,按下面的格式输出这一个调用就立即停止——调用之后不要再写任何文字,也不要写第二个调用:\n<tool_call>工具名\n<arg_key>参数名</arg_key>\n<arg_value>参数值(可以多行,原样书写,不需要任何转义)</arg_value>\n</tool_call>\n  必填参数一个都不能少,每个参数一对 arg_key/arg_value;数组或对象类型的参数(比如 multi_edit 的 edits)写成 JSON。"
        : "- Call ONE tool at a time. Think it through, then write the one call in this form and STOP immediately — nothing after the call, and no second call:\n<tool_call>tool_name\n<arg_key>argument_name</arg_key>\n<arg_value>the value (any number of lines, written as is, nothing escaped)</arg_value>\n</tool_call>\n  Every required argument must be there, each as an arg_key/arg_value pair; an array or object argument (multi_edit's edits, say) is written as JSON.";
    case "inkling":
      // Its call is a block of its own, opened and closed by special tokens
      // that would be read as tokens here too — so the rule describes the
      // block rather than writing one into the system prompt.
      return zh
        ? '- 每次只调用一个工具。想清楚要做什么之后,用你自己的工具调用块写出这一个调用:工具名,然后是 JSON {"name":"工具名","args":{"参数名":"参数值"}}——写完就立即停止,调用之后不要再写任何文字,也不要写第二个调用。\n  必填参数一个都不能少;args 是一个 JSON 对象。'
        : '- Call ONE tool at a time. Think it through, then write the one call as your own tool-call block: the tool\'s name, then the JSON {"name":"tool_name","args":{"argument_name":"value"}} — and STOP immediately: nothing after the call, and no second call.\n  Every required argument must be there; args is a JSON object.';
    case "olala":
      // The channel is opened and closed by special tokens, which would be read
      // as tokens here too — so the rule names the channel and writes only the
      // call inside it, which is plain text.
      return zh
        ? '- 每次只调用一个工具。想清楚要做什么之后,在你的 tools 频道里写出这一个调用:<toolcalls><call id="call_1"><name>工具名</name><arguments>{"参数名": "参数值"}</arguments></call></toolcalls>——写完就立即停止,调用之后不要再写任何文字,也不要写第二个调用。\n  必填参数一个都不能少;arguments 是一个 JSON 对象。'
        : '- Call ONE tool at a time. Think it through, then write the one call in your tools channel: <toolcalls><call id="call_1"><name>tool_name</name><arguments>{"argument_name": "value"}</arguments></call></toolcalls> — and STOP immediately: nothing after the call, and no second call.\n  Every required argument must be there; arguments is a JSON object.';
    case "gcml":
      return zh
        ? '- 每次只调用一个工具。想清楚要做什么之后,按下面的格式输出这一个调用就立即停止——调用之后不要再写任何文字,也不要写第二个调用:\n<｜GCML｜tool_calls>\n<｜GCML｜invoke name="工具名">\n<｜GCML｜parameter name="参数名" string="true">文字值(可以多行,原样书写,不需要任何转义)</｜GCML｜parameter>\n<｜GCML｜parameter name="数字参数" string="false">5</｜GCML｜parameter>\n</｜GCML｜invoke>\n</｜GCML｜tool_calls>\n  必填参数一个都不能少,每个参数一对 <｜GCML｜parameter></｜GCML｜parameter>;文字值写 string="true",数字、开关、数组和对象(比如 multi_edit 的 edits)写 string="false" 并写成 JSON。'
        : '- Call ONE tool at a time. Think it through, then write the one call in this form and STOP immediately — nothing after the call, and no second call:\n<｜GCML｜tool_calls>\n<｜GCML｜invoke name="tool_name">\n<｜GCML｜parameter name="argument_name" string="true">a text value (any number of lines, written as is, nothing escaped)</｜GCML｜parameter>\n<｜GCML｜parameter name="number_argument" string="false">5</｜GCML｜parameter>\n</｜GCML｜invoke>\n</｜GCML｜tool_calls>\n  Every required argument must be there, each in its own <｜GCML｜parameter></｜GCML｜parameter>; a text value is string="true", and a number, flag, array or object (multi_edit\'s edits, say) is string="false", written as JSON.';
    case "aion":
      return zh
        ? '- 每次只调用一个工具。想清楚要做什么之后,按下面的格式输出这一个调用就立即停止——调用之后不要再写任何文字,也不要写第二个调用:\n<|tool_call|>{"name": "工具名", "arguments": {"参数名": "参数值"}}<|/tool_call|>\n  必填参数一个都不能少;arguments 是一个 JSON 对象。'
        : '- Call ONE tool at a time. Think it through, then write the one call in this form and STOP immediately — nothing after the call, and no second call:\n<|tool_call|>{"name": "tool_name", "arguments": {"argument_name": "value"}}<|/tool_call|>\n  Every required argument must be there; arguments is a JSON object.';
    default:
      return zh
        ? '- 每次只调用一个工具。想清楚要做什么之后,输出一行 <tool_call>{"name":"工具名","arguments":{...}}</tool_call> 就立即停止——调用之后不要再写任何文字,也不要写第二个调用。'
        : '- Call ONE tool at a time. Think it through, then output a single line <tool_call>{"name":"tool","arguments":{...}}</tool_call> and STOP immediately — nothing after the call, and no second call.';
  }
}

/** GigaChat 4's call block — its markers' bars are fullwidth (U+FF5C). */
export const GCML_OPEN = "<｜GCML｜tool_calls>";
export const GCML_CLOSE = "</｜GCML｜tool_calls>";
/** Aion's call markers, special tokens of its own. */
export const AION_OPEN = "<|tool_call|>";
export const AION_CLOSE = "<|/tool_call|>";

/** The closing marker of each format — generation stops at whichever comes. */
export const CALL_CLOSERS = ["</tool_call>", "<tool_call|>", "<|tool_call_end|>", "</ifm|tool_call>", GCML_CLOSE, "<|/tool_call|>"];

/** Where generation stops for a turn taught `f`: every format's closer, plus
 *  MiniCPM5's `</function>` — which only closes a call in that format; in the
 *  XML one it is followed by `</tool_call>`, which is where that call ends. */
export function callClosers(f: CallFormat): string[] {
  return f === "minicpm" ? [...CALL_CLOSERS, "</function>"] : [...CALL_CLOSERS];
}

/** Olala's tools channel opener — its calls sit inside it. */
const OLALA_TOOLS = "<|channel_start|>tools<|content|>";

// Inner before outer: K2's call closes, then the block around it — with the
// newline its template writes before the block's closer.
const CALL_PAIRS: [string, string][] = [
  ["<tool_call>", "</tool_call>"],
  ["<|tool_call>", "<tool_call|>"],
  ["<|tool_call_start|>", "<|tool_call_end|>"],
  ["<ifm|tool_call>", "</ifm|tool_call>"],
  ["<ifm|tool_calls>", "\n</ifm|tool_calls>"],
  ["<function name=", "</function>"],
  ["<|message_model|>", "<|end_message|>"],
  ["<|content_invoke_tool_json|>", "<|end_message|>"],
  [OLALA_TOOLS, "<|channel_end|>"],
  ["<call id=", "</call>"],
  ["<toolcalls>", "</toolcalls>"],
  ["<｜GCML｜invoke", "</｜GCML｜invoke>"],
  [GCML_OPEN, "\n" + GCML_CLOSE],
  [AION_OPEN, AION_CLOSE],
];

/** Muse-Glimmer (ATEM) addresses each span of a turn to a recipient:
 *  `to=self` is its thought, `to=user` and `to=commentary` are text, and any
 *  other name is a tool — `<|start|>assistant to=write_file<|message|>` and
 *  then the arguments, in whatever form it writes them: Chaty's XML with or
 *  without the `<function=…>` the recipient already names, its own
 *  `<atem:invoke>`, or JSON. Without the recipient read as the call's name,
 *  1.5 asked for a new file wrote `<parameter name=path>…` after
 *  `to=write_file`, nothing ran, and the turn ended as prose. The
 *  generation prompt stops at `<|start|>assistant`, so a turn that calls a
 *  tool straight away opens bare, at ` to=NAME<|message|>`. After a span's
 *  `<|start|>assistant` a header that ends in `>` instead of `<|message|>` is
 *  one too: 1.5 wrote `to=glob>` once in eight tasks, and its call was text. */
const ATEM_HEAD = String.raw`<\|start\|>[ \t]*assistant[ \t]*to=([A-Za-z_][\w.-]*)[ \t]*(?:<\|message\|>|>)|^[ \t]*to=([A-Za-z_][\w.-]*)[ \t]*<\|message\|>`;
const ATEM_TEXT = new Set(["self", "user", "commentary", "all"]);

/** The first span of `text` addressed to a tool: where its header begins,
 *  the tool, and where its body begins. */
export function atemCall(text: string): { at: number; name: string; body: number } | null {
  const re = new RegExp(ATEM_HEAD, "g");
  for (let m: RegExpExecArray | null; (m = re.exec(text)); ) {
    // `to=functions.write_file`, the recipient as other families name it.
    const name = (m[1] ?? m[2]).replace(/^(?:functions|tools)\.(?=.)/, "");
    if (!ATEM_TEXT.has(name)) return { at: m.index, name, body: m.index + m[0].length };
  }
  return null;
}

/** Whether `text` addresses a span to anything but the thought and the user:
 *  to commentary, or to a tool. */
export function atemAside(text: string): boolean {
  const re = new RegExp(ATEM_HEAD, "g");
  for (let m: RegExpExecArray | null; (m = re.exec(text)); ) {
    const name = m[1] ?? m[2];
    if (name !== "self" && name !== "user") return true;
  }
  return false;
}

/** The call an ATEM span holds, for a `text` that starts with one (null
 *  otherwise): its body to the span's end, in a form the other readers know —
 *  `<atem:invoke>` as XML, and named by the recipient where the body does not
 *  name the tool itself. */
export function atemAsCall(text: string): string | null {
  const c = atemCall(text);
  if (!c || c.at !== 0) return null;
  let body = text.slice(c.body);
  const end = body.search(/<\|eo[mt]\|>|<\|start\|>/);
  if (end !== -1) body = body.slice(0, end);
  if (/<atem:invoke\b/.test(body)) {
    return body
      .replace(/<\/?atem:function_calls>\n?/g, "")
      .replace(/<atem:invoke\s+name\s*=\s*"([^"]*)"\s*>/g, "<function=$1>")
      .replace(/<\/atem:invoke>/g, "</function>")
      .replace(/<atem:parameter\s+name\s*=\s*"([^"]*)"[^>\n]*>/g, "<parameter=$1>")
      .replace(/<\/atem:parameter>/g, "</parameter>");
  }
  // A wrapper of another family's, a code fence, or the tool's own name as a
  // tag: what is inside is the call. Taken for an argument, `<function_call>`
  // held all the others, and the call ran without its path.
  body = body
    .replace(new RegExp(`^\\s*(?:(?:<(?:function_calls?|tool_calls|${c.name.replace(/[.]/g, "\\.")})>|\`\`\`(?:json|xml)?[ \\t]*\\n)\\s*)+`), "")
    .replace(/^\s*\{\s*"(?:arguments|parameters|args)"\s*:\s*(?=\{)/, "");
  // What stands around the arguments may name nothing — `<function>` alone,
  // `<tool_call>` with the arguments right in it: the recipient does. A name
  // is looked for ahead of the arguments only: one inside them is text, and a
  // file about tool calls is not a call.
  const lead = /^\s*<tool_call>\s*/.exec(body)?.[0] ?? "";
  let t = body.slice(lead.length).trimStart();
  const args = t.startsWith("{") ? 0 : t.search(/<(?:parameter|param)\b/);
  if (/<function(?:\s*[=:]|\s+name\s*=)/.test(args === -1 ? t : t.slice(0, args))) return body;
  if (t.startsWith("{")) {
    // What closes a wrapper or a fence is not the JSON's.
    t = t.replace(/\}(?:\s*(?:<\/(?:tool_calls?|function_calls?|function|[a-z]+_[a-z_]+)>|```))+\s*$/, "}");
    if (/^\{\s*"name"\s*:/.test(t)) return `<tool_call>${t}</tool_call>`;
    const closed = end !== -1 || t.trimEnd().endsWith("}");
    return `<tool_call>{"name":${JSON.stringify(c.name)},"arguments":${t}${closed ? "}</tool_call>" : ""}`;
  }
  if (lead && !/^<(?:function>|parameter\b|param\b)/.test(t)) return body;
  return `<function=${c.name}>\n${(lead ? t : body).replace(/^\s*<function>/, "").replace(/^\n/, "")}`;
}

/** `text` without the spans addressed to a tool, header and arguments and all;
 *  one still being written runs to the end. For what a person reads: the
 *  recipient is the only thing that marks such a span as a call, and once the
 *  headers are taken out for display its arguments read as the reply —
 *  Muse-Glimmer 1.5's `<function><parameter name=note>…` stood under its
 *  words, and a whole file would have. */
export function withoutAtemCalls(text: string): string {
  if (!text.includes("to=")) return text;
  let out = "";
  let rest = text;
  for (;;) {
    const c = atemCall(rest);
    if (!c) return out + rest;
    out += rest.slice(0, c.at);
    const body = rest.slice(c.body);
    const end = /<\|eo[mt]\|>|(?=<\|start\|>)/.exec(body);
    if (!end) return out;
    rest = body.slice(end.index + end[0].length);
  }
}

/** An XML call whose `<function>` names no tool. Not a call by itself, and not
 *  words either: it is left out of the text, and a turn with nothing else in
 *  it is sent back as a broken call. */
export const NAMELESS_CALL = /<function>\s*<(?:parameter|param)\b/;

/** Where the first tool call in a model's output begins, in any format; -1
 *  when there is none. */
export function callStart(text: string): number {
  let at = -1;
  for (const m of ["<tool_call>", "<|tool_call>", "<|tool_call_start|>", "<function=", "<ifm|tool_call", "<function name=", GCML_OPEN, "<｜GCML｜invoke", AION_OPEN]) {
    const i = text.indexOf(m);
    if (i !== -1 && (at === -1 || i < at)) at = i;
  }
  const ink = inklingCallStart(text);
  if (ink !== -1 && (at === -1 || ink < at)) at = ink;
  const ol = olalaCallStart(text);
  if (ol !== -1 && (at === -1 || ol < at)) at = ol;
  const atem = atemCall(text)?.at ?? -1;
  if (atem !== -1 && (at === -1 || atem < at)) at = atem;
  return at;
}

/** Where an Olala call begins — its tools channel, or the `<toolcalls>` it
 *  holds when the channel's opener is not there — or -1. */
function olalaCallStart(text: string): number {
  const c = text.indexOf(OLALA_TOOLS);
  if (c !== -1) return c;
  return text.indexOf("<toolcalls>");
}

const INKLING_CALL = "<|content_invoke_tool_json|>";
const INKLING_HEADER = "<|message_model|>";

/** Where an Inkling call's block begins — the header before the tool's name
 *  and `<|content_invoke_tool_json|>` — or -1. */
function inklingCallStart(text: string): number {
  const k = text.indexOf(INKLING_CALL);
  if (k === -1) return -1;
  const h = text.lastIndexOf(INKLING_HEADER, k);
  return h !== -1 && /^[\w.-]+$/.test(text.slice(h + INKLING_HEADER.length, k)) ? h : k;
}

/** `text` without the tool calls written in it — reasoning as a person reads
 *  it, where a call is markup, not thought (its step card shows it). A call
 *  still being written runs to the end. */
export function withoutCalls(text: string): string {
  let out = "";
  let rest = text;
  for (;;) {
    const c = callStart(rest);
    if (c === -1) return out + rest;
    out += rest.slice(0, c);
    const tail = rest.slice(c);
    // An ATEM call is its span, to the span's end.
    const close = atemCall(tail)?.at === 0
      ? (/<\|eo[mt]\|>/.exec(tail)?.[0] ?? "<|eom|>")
      : CALL_PAIRS.find(([o]) => tail.startsWith(o))?.[1] ?? "</function>";
    const k = tail.indexOf(close);
    if (k === -1) return out;
    rest = tail.slice(k + close.length);
  }
}

/** Put back the closer the stop sequence trimmed off, in the format the call
 *  was opened in — the model wrote it and the engine's cache holds it. */
export function closeOpenCalls(turn: string): string {
  for (const [open, close] of CALL_PAIRS) {
    if (turn.split(open).length > turn.split(close).length) turn += close;
  }
  return turn;
}

/** The format a call in a model's output was written in. */
export function formatOf(text: string): CallFormat {
  if (text.includes(INKLING_CALL)) return "inkling";
  if (text.includes("<｜GCML｜invoke") || text.includes(GCML_OPEN)) return "gcml";
  if (text.includes(AION_OPEN)) return "aion";
  if (text.includes("<toolcalls>") || text.includes(OLALA_TOOLS)) return "olala";
  if (text.includes("<ifm|tool_call")) return "ifm";
  if (/<tool_call>\s*[A-Za-z_][\w.-]*\s*(?:<arg_key>|<\/tool_call>)/.test(text)) return "glm";
  if (/<function\s+name\s*=/.test(text)) return "minicpm";
  if (text.includes("<|tool_call>")) return "gemma";
  if (text.includes("<|tool_call_start|>")) return "lfm";
  // An ATEM call is the XML one whether or not it names its tool itself.
  const atem = atemCall(text);
  if (atem) text = atemAsCall(text.slice(atem.at)) ?? text;
  const at = text.indexOf("<tool_call>");
  const body = at === -1 ? text : text.slice(at + "<tool_call>".length);
  return !/^\s*\{/.test(body) && body.includes("<function=") ? "xml" : "json";
}

/** A whole call as the model writes it in this format — for the calls Chaty
 *  itself puts into history. A turn stored with its call re-written as JSON is
 *  a JSON call in the model's own hand, the strongest example there is: Gemma 4
 *  switched to JSON from its second call on because each of its native calls
 *  came back in its history followed by a JSON copy. */
export function renderCall(name: string, args: Record<string, unknown>, f: CallFormat = format): string {
  const entries = Object.entries(args);
  switch (f) {
    case "xml":
      return `<tool_call>\n<function=${name}>\n${entries
        .map(([k, v]) => `<parameter=${k}>\n${typeof v === "string" ? v : JSON.stringify(v)}\n</parameter>\n`)
        .join("")}</function>\n</tool_call>`;
    case "gemma":
      return `<|tool_call>call:${name}{${entries.map(([k, v]) => `${k}:${gemmaValue(v)}`).join(",")}}<tool_call|>`;
    case "lfm":
      return `<|tool_call_start|>[${name}(${entries.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ")})]<|tool_call_end|>`;
    case "minicpm":
      return `<function name="${name}">${entries.map(([k, v]) => `<param name="${k}">${minicpmValue(v)}</param>`).join("")}</function>`;
    case "glm":
      return `<tool_call>${name}\n${entries
        .map(([k, v]) => `<arg_key>${k}</arg_key>\n<arg_value>${typeof v === "string" ? v : JSON.stringify(v)}</arg_value>\n`)
        .join("")}</tool_call>`;
    case "inkling":
      return `${INKLING_HEADER}${name}${INKLING_CALL}${JSON.stringify({ name, args })}<|end_message|>`;
    case "olala":
      return `${OLALA_TOOLS}<toolcalls><call id="call_1"><name>${name}</name><arguments>${JSON.stringify(args)}</arguments></call></toolcalls><|channel_end|>`;
    case "gcml":
      return `${GCML_OPEN}\n<｜GCML｜invoke name="${name}">\n${entries.map(([k, v]) => `${gcmlParam(k, v)}\n`).join("")}</｜GCML｜invoke>\n${GCML_CLOSE}`;
    case "aion":
      return `${AION_OPEN}{"name": "${name}", "arguments": ${pyJson(args)}}${AION_CLOSE}`;
    case "ifm":
      return `<ifm|tool_calls>\n<ifm|tool_call>${name}\n${entries
        .map(([k, v]) => `<ifm|arg_key>${k}</ifm|arg_key>\n<ifm|arg_value>${typeof v === "string" ? v : JSON.stringify(v)}</ifm|arg_value>\n`)
        .join("")}</ifm|tool_call>\n</ifm|tool_calls>`;
    default:
      return `<tool_call>${JSON.stringify({ name, arguments: args })}</tool_call>`;
  }
}

/** "a <tool_call>" as a nudge names it: the JSON wording as it always was,
 *  the format's own call for the others. */
export function callTag(zh: boolean): string {
  if (format === "json") return zh ? "一行 <tool_call>" : "a single <tool_call> line";
  return oneCall(zh);
}

/** "a tool call", spelled the way this turn's format writes one. */
export function oneCall(zh: boolean): string {
  switch (format) {
    case "xml":
      return zh ? "一个 <tool_call><function=…> 工具调用" : "one <tool_call><function=…> tool call";
    case "gemma":
      return zh ? "一个 <|tool_call>call:工具名{…}<tool_call|> 工具调用" : "one <|tool_call>call:tool_name{…}<tool_call|> tool call";
    case "lfm":
      return zh ? "一个 <|tool_call_start|>[工具名(…)]<|tool_call_end|> 工具调用" : "one <|tool_call_start|>[tool_name(…)]<|tool_call_end|> tool call";
    case "ifm":
      return zh ? "一个 <ifm|tool_call>工具名 …</ifm|tool_call> 工具调用" : "one <ifm|tool_call>tool_name …</ifm|tool_call> tool call";
    case "glm":
      return zh ? "一个 <tool_call>工具名<arg_key>…</tool_call> 工具调用" : "one <tool_call>tool_name<arg_key>…</tool_call> tool call";
    case "minicpm":
      return zh ? '一个 <function name="工具名">…</function> 工具调用' : 'one <function name="tool_name">…</function> tool call';
    case "inkling":
      return zh ? '一个工具调用块(工具名,然后 {"name":…,"args":{…}})' : 'one tool-call block (the tool\'s name, then {"name":…,"args":{…}})';
    case "olala":
      return zh ? "tools 频道里的一个 <toolcalls><call …>…</call></toolcalls> 工具调用" : "one <toolcalls><call …>…</call></toolcalls> tool call in your tools channel";
    case "gcml":
      return zh ? '一个 <｜GCML｜tool_calls><｜GCML｜invoke name="工具名">…</｜GCML｜tool_calls> 工具调用' : 'one <｜GCML｜tool_calls><｜GCML｜invoke name="tool_name">…</｜GCML｜tool_calls> tool call';
    case "aion":
      return zh ? '一个 <|tool_call|>{"name":…,"arguments":{…}}<|/tool_call|> 工具调用' : 'one <|tool_call|>{"name":…,"arguments":{…}}<|/tool_call|> tool call';
    default:
      return zh
        ? '一行 <tool_call>{"name":"...","arguments":{...}}</tool_call>'
        : 'a single line <tool_call>{"name":"...","arguments":{...}}</tool_call>';
  }
}

/** One argument the way GigaChat 4's template writes it: text as is with
 *  string="true", anything else as JSON with string="false". */
function gcmlParam(k: string, v: unknown): string {
  return typeof v === "string"
    ? `<｜GCML｜parameter name="${k}" string="true">${v}</｜GCML｜parameter>`
    : `<｜GCML｜parameter name="${k}" string="false">${pyJson(v)}</｜GCML｜parameter>`;
}

/** JSON as Python's json.dumps writes it (`, ` and `: `, non-ASCII kept) —
 *  how Aion's and GigaChat 4's templates write a call's values. */
export function pyJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(pyJson).join(", ")}]`;
  return `{${Object.entries(v as Record<string, unknown>)
    .map(([k, x]) => `${JSON.stringify(k)}: ${pyJson(x)}`)
    .join(", ")}}`;
}

/** A value the way MiniCPM5's template writes it: as is, unless it holds `<`,
 *  `&` or a line break, which go inside CDATA; anything not text as JSON. */
function minicpmValue(v: unknown): string {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return typeof v === "string" && /[<&\n]/.test(s) ? `<![CDATA[${s}]]>` : s;
}

/** A value the way Gemma 4's template writes it: text between <|"|>, numbers
 *  and booleans bare, arrays and objects in brackets, keys unquoted. */
function gemmaValue(v: unknown): string {
  if (typeof v === "string") return `<|"|>${v}<|"|>`;
  if (Array.isArray(v)) return `[${v.map(gemmaValue).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}:${gemmaValue(x)}`).join(",")}}`;
  }
  return String(v);
}

/** One call, written the way this turn's format writes it, on one line — for
 *  the examples inside corrections and hints. A JSON example in a turn that
 *  teaches another format is what pulled Gemma 4 back to JSON after its
 *  first native call. */
export function callExample(name: string, json: string, f: CallFormat = format): string {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return `${name} ${json}`;
  }
  const entries = Object.entries(o);
  switch (f) {
    case "xml":
      return `<function=${name}>${entries
        .map(([k, v]) => `<parameter=${k}>${typeof v === "string" ? v : JSON.stringify(v)}</parameter>`)
        .join("")}</function>`;
    case "gemma":
      return `call:${name}{${entries.map(([k, v]) => `${k}:${gemmaValue(v)}`).join(",")}}`;
    case "lfm":
      return `${name}(${entries.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ")})`;
    case "minicpm":
      return `<function name="${name}">${entries.map(([k, v]) => `<param name="${k}">${minicpmValue(v)}</param>`).join("")}</function>`;
    case "glm":
      return `<tool_call>${name}${entries
        .map(([k, v]) => `<arg_key>${k}</arg_key><arg_value>${typeof v === "string" ? v : JSON.stringify(v)}</arg_value>`)
        .join("")}</tool_call>`;
    case "ifm":
      return `<ifm|tool_call>${name} ${entries
        .map(([k, v]) => `<ifm|arg_key>${k}</ifm|arg_key><ifm|arg_value>${typeof v === "string" ? v : JSON.stringify(v)}</ifm|arg_value>`)
        .join("")}</ifm|tool_call>`;
    case "inkling":
      return JSON.stringify({ name, args: o });
    case "olala":
      return `<call id="call_1"><name>${name}</name><arguments>${json}</arguments></call>`;
    case "gcml":
      return `<｜GCML｜invoke name="${name}">${entries.map(([k, v]) => gcmlParam(k, v)).join("")}</｜GCML｜invoke>`;
    case "aion":
      return `${AION_OPEN}{"name": "${name}", "arguments": ${pyJson(o)}}${AION_CLOSE}`;
    default:
      return `${name} ${json}`;
  }
}

/** A tool doc line with its argument list written plainly — `args: { "path":
 *  string, "offset"?: number }` becomes `args: path: string, offset?: number`
 *  — for a turn that teaches a format other than JSON, where a JSON object in
 *  every tool's description is a JSON example on every line of the prompt. */
export function plainArgs(line: string): string {
  const at = line.indexOf("args: {");
  const end = line.lastIndexOf("}");
  if (at === -1 || end < at) return line;
  const inner = line
    .slice(at + "args: {".length, end)
    .trim()
    .replace(/"([A-Za-z_][A-Za-z0-9_]*)"(\??):/g, "$1$2:")
    // Names listed without a type (`"path", "old_string"`) too: a quoted name
    // in the docs came back as `<parameter="path">`.
    .replace(/"([A-Za-z_][A-Za-z0-9_]*)"/g, "$1");
  return `${line.slice(0, at)}args: ${inner}${line.slice(end + 1)}`;
}

/** A JSON argument example ({"path":"src/app.ts"}) in this turn's format. */
export function argsExample(json: string): string {
  if (format === "json") return `arguments: ${json}`;
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return `arguments: ${json}`;
  }
  const entries = Object.entries(o);
  switch (format) {
    case "xml":
      return entries.map(([k, v]) => `<parameter=${k}>\n${typeof v === "string" ? v : JSON.stringify(v)}\n</parameter>`).join("\n");
    case "gemma":
      return entries.map(([k, v]) => `${k}:${gemmaValue(v)}`).join(",");
    case "lfm":
      return entries.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ");
    case "ifm":
      return entries
        .map(([k, v]) => `<ifm|arg_key>${k}</ifm|arg_key>\n<ifm|arg_value>${typeof v === "string" ? v : JSON.stringify(v)}</ifm|arg_value>`)
        .join("\n");
    case "glm":
      return entries.map(([k, v]) => `<arg_key>${k}</arg_key>\n<arg_value>${typeof v === "string" ? v : JSON.stringify(v)}</arg_value>`).join("\n");
    case "minicpm":
      return entries.map(([k, v]) => `<param name="${k}">${minicpmValue(v)}</param>`).join("");
    case "inkling":
      return `"args": ${json}`;
    case "olala":
      return `<arguments>${json}</arguments>`;
    case "gcml":
      return entries.map(([k, v]) => gcmlParam(k, v)).join("\n");
    case "aion":
      return `"arguments": ${pyJson(o)}`;
  }
  return `arguments: ${json}`;
}

/** XML-attribute bleed (Qwen3.6 MoE, quick15 baseline pytest-7571: 15+ rounds
 *  of ONE task): the model fuses `<tool_call name="x">` XML with the JSON
 *  body and emits `{"name="search_code", …}` / `{"name="x">arguments": {…}}`.
 *  The generic "re-issue valid JSON" correction failed to break the attractor
 *  17 rounds straight — so parse the shape instead. Anchored to the object
 *  head; a call is only parsed so AFTER a normal parse failed, and shown so
 *  while it is written (mendedHead). */
export function repairXmlBleed(body: string): string {
  // Specific before general: {"name=read_file"… (value's opening quote
  // dropped) must be caught before the plain name= rule eats the equals.
  let b = body.replace(/^\{"name=([\w.-]+)"/, '{"name":"$1"');
  b = b.replace(/^\{\s*"name=/, '{"name":');
  // {"name":"tool">arguments": …  (or >"arguments": …) → ,"arguments": …
  b = b.replace(/^(\{"name":"[\w.-]+")>\s*"?(\w+"\s*:)/, '$1,"$2');
  // {"name":"tool">  with nothing usable after → a bare, argument-less call.
  b = b.replace(/^(\{"name":"[\w.-]+")>\s*$/, "$1}");
  // {"name":"tool","arguments>{…}  →  ,"arguments":{…}  (sympy-23950 dumps —
  // the same XML-bracket bleed landing on the arguments key instead).
  b = b.replace(/^(\{"name":"[\w.-]+"\s*,\s*)"arguments>\s*/, '$1"arguments":');
  // django-13925 dumps, three more of the family:
  // {"name{"name":"bash"…            — stuttered opener
  b = b.replace(/^\{"name\{"name":/, '{"name":');
  // {"name":"x",arguments":{…}       — opening quote dropped on the key
  b = b.replace(/^(\{"name":"[\w.-]+"\s*,\s*)arguments"\s*:/, '$1"arguments":');
  // {"name":"grep">\n{"pattern":…}   — args as a SEPARATE object after the tag
  b = b.replace(/^(\{"name":"[\w.-]+")>\s*\{/, '$1,"arguments":{');
  // postfix-round escapees (quick15@3.6 rerun dumps), same family:
  // {"name{"bash",…                   — stutter fused with the VALUE
  b = b.replace(/^\{"name\{"([\w.-]+)"\s*,/, '{"name":"$1",');
  // {"name":"grep", {"pattern":…}}    — the arguments KEY dropped entirely
  b = b.replace(/^(\{"name":"[\w.-]+"\s*,\s*)\{/, '$1"arguments":{');
  // {"name":"grep"}\n{"pattern":…}    — name object CLOSED, args as a sibling
  // object. Without this, balancedSlice "successfully" returns the bare name
  // object and the arguments are silently dropped — the model then gets
  // blamed for an empty-args call it never made (owner dev repro: grep/bash
  // ladder spam while read_file args passed fine).
  b = b.replace(/^(\{"name":"[\w.-]+")\}\s*\{/, '$1,"arguments":{');
  return b;
}

/** How much of a call the mending above looks at. */
const HEAD_CHARS = 240;
/** A JSON call still being written, its head put right as it will be when it
 *  is run. Left as it was written, such a call showed neither its file nor a
 *  line of it: fifteen of 383 recorded ones, all of which ran. */
export function mendedHead(call: string): string {
  const at = /^(?:<tool_call>)?\s*(?=\{\s*")/.exec(call)?.[0].length;
  if (at === undefined) return call;
  const head = call.slice(at, at + HEAD_CHARS);
  const mended = repairXmlBleed(head);
  return mended === head ? call : call.slice(0, at) + mended + call.slice(at + HEAD_CHARS);
}
