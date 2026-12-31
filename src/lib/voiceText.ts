// Text helpers shared by the composer's read-aloud and the live voice mode.

import { withoutAtemCalls } from "./callFormat";

const SOURCE_RE = /[【[（(]\s*来源\s*[\d０-９,，、\s]+[】\])）]/g;

const THINK = "\x00THINK\x00";
const FINAL = "\x00FINAL\x00";
const END = "\x00END\x00";

// Streaming buffers can end mid-marker (`<|`, `<|channel>thou`) — until the
// fragment resolves it must not render as answer text. Anything after the
// last `<` that is still a prefix of a known marker (optionally a channel
// opener awaiting its name) is held back; ordinary text tails (`a < b`,
// `<div`) are left alone.
const MARKER_WORDS = [
  "channel", "turn", "think", "message", "end", "return", "start", "eom", "eot",
  // Inkling's blocks.
  "message_model", "message_user", "message_system", "message_tool", "end_message",
  "content_text", "content_thinking", "content_invoke_tool_json", "content_invoke_tool_text",
  "content_model_end_sampling", "content_tool_error", "content_image", "content_xml",
  // Olala's channels.
  "channel_start", "channel_end", "content", "im_start", "im_end",
  // Unlimited-OCR's page layout.
  "PAGE", "BLOCK", "FORK",
];
const CHANNEL_NAMES = ["analysis", "thought", "thinking", "final"];
function trimPartialMarker(s: string): string {
  return trimPartialOlalaHeader(trimPartialInklingHeader(trimPartialRecipient(trimPartialStart(trimPartialTag(s)))));
}

/// `<|start|>` opens a message, and `assistant to=…` comes after it a token at
/// a time: until the recipient has begun (trimPartialRecipient's part), the
/// words between are protocol. Shown, a `to` stood at the end of the text for
/// a moment at every span.
function trimPartialStart(s: string): string {
  const m = /<[|｜]start[|｜]>[ \t]*([a-z]*[ \t]*[a-z]*)$/.exec(s.slice(-32));
  if (!m || !m[1] || !"assistant to".startsWith(m[1].replace(/[ \t]+/, " "))) return s;
  return s.slice(0, s.length - m[1].length);
}

/// The first token of an ATEM reply is ` to`, before anything says that it is
/// one. While a reply streams it waits for the next; a finished reply of that
/// one word is the word.
export function withoutHeaderStart(s: string): string {
  return /^[ \t]+to?$/.test(s) ? "" : s;
}

/// Inkling opens a block with `<|message_model|>` and only then says what it
/// is: a content token for a thought or text, or a tool's name before the
/// call's own marker. Until that arrives, the header and any name after it
/// are protocol — shown, a call's tool name flashed up as answer text.
function trimPartialInklingHeader(s: string): string {
  const m = /<\|message_model\|>[\w.-]*$/.exec(s);
  return m ? s.slice(0, m.index) : s;
}

/// ATEM opens a span with `to=<recipient><|message|>`, and the recipient
/// arrives BEFORE the tag that terminates it — outside the `<` the tag rule
/// looks behind. Until the tag lands, that text is protocol rather than
/// answer, and rendering it flashes ` to=self` at the head of every reply.
/// Only where a span can actually open — the head of the stream, or straight
/// after `<|start|>assistant` — so a reply that ends on a literal `to=…` (a
/// URL parameter, say) keeps its text instead of losing it to this rule.
/// Olala opens a channel with `<|channel_start|>`, names it in plain text and
/// only then starts it with `<|content|>`. Until then the name is protocol:
/// shown, a `final` or `tools` flashed up as answer text.
function trimPartialOlalaHeader(s: string): string {
  const m = /<\|channel_start\|>[a-z_]*$/.exec(s);
  return m ? s.slice(0, m.index) : s;
}

function trimPartialRecipient(s: string): string {
  const m = /(?:^|(<[|｜]start[|｜]>[ \t]*assistant))[ \t]*to=[\w.*-]*$/.exec(s);
  if (!m) return s;
  // Keep the `<|start|>assistant` that opened it — the tag rules below are
  // what erase that — and cut only the recipient still being typed.
  return s.slice(0, m.index + (m[1]?.length ?? 0));
}

function trimPartialTag(s: string): string {
  const lt = s.lastIndexOf("<");
  if (lt === -1) return s;
  const tail = s.slice(lt);
  if (tail.includes(">")) {
    // Tag complete — only a channel opener still typing its name is partial.
    const m = /^<[|｜]?channel[|｜]?>[ \t]*([a-z]*)$/.exec(tail);
    if (m && CHANNEL_NAMES.some((n) => n !== m[1] && n.startsWith(m[1]))) return s.slice(0, lt);
    return s;
  }
  const body = tail.replace(/^<[|｜]?/, "");
  if (MARKER_WORDS.some((w) => w.startsWith(body) || (w + "|").startsWith(body) || (w + "｜").startsWith(body)))
    return s.slice(0, lt);
  // A namespaced reasoning tag still arriving: `<ifm|thi`, `</ifm|`.
  if (/^\/?[a-z0-9]+[|｜](?:t(?:h(?:i(?:n(?:k(?:_[a-z]*)?)?)?)?)?)?$/i.test(body)) return s.slice(0, lt);
  return s;
}

/**
 * Translate "channel"-style reasoning markup (Harmony-like:
 * `<|channel|>thought<|message|>…<|channel|>final<|message|>…`, including
 * partially-rendered spellings like `<|channel>` / `<channel|>`) into the
 * `<think>…</think>` convention the rest of the app understands. Returns the
 * input untouched when no channel markers are present.
 *
 * A single generation can carry SEVERAL reasoning spans (a small model that
 * sails past its turn end re-opens a thought channel), so the conversion
 * walks the text sequentially: every thought span becomes its own
 * `<think>…</think>` block, text between spans stays answer text, and an
 * unterminated span is left open for the streaming UI.
 */
/** A person never reads LFM2's tool calls. Dropping only the markers (as
 *  normalizeChannels does) left `[read_file(path='…')]` on screen as if it were
 *  the reply; the whole span goes, an unfinished one included. Display only —
 *  the recorded turn keeps every token of it. */
export function withoutToolCallSpans(s: string): string {
  return withoutAtemCalls(s)
    // Inkling's call block: the tool's name, its marker and the JSON.
    .replace(/(?:<\|message_model\|>)?[\w.-]*<\|content_invoke_tool_(?:json|text)\|>[\s\S]*?(?:<\|end_message\|>|$)/g, "")
    // Olala's tools channel: `<toolcalls><call …>…</call></toolcalls>`.
    .replace(/<\|channel_start\|>tools<\|content\|>[\s\S]*?(?:<\|channel_end\|>|$)/g, "")
    .replace(/<toolcalls>[\s\S]*?(?:<\/toolcalls>|$)/g, "")
    // GigaChat 4's call block, and Aion's.
    .replace(/<｜GCML｜tool_calls>[\s\S]*?(?:<\/｜GCML｜tool_calls>|$)/g, "")
    .replace(/<\|tool_call\|>[\s\S]*?(?:<\|\/tool_call\|>|$)/g, "")
    .replace(/<[|｜]tool_call_start[|｜]>[\s\S]*?(?:<[|｜]tool_call_end[|｜]>|$)/gi, "")
    // K2 Horizon's call block, and a bare call without the block around it.
    .replace(/<ifm[|｜]tool_calls>[\s\S]*?(?:<\/ifm[|｜]tool_calls>|$)/gi, "")
    .replace(/<ifm[|｜]tool_call>[\s\S]*?(?:<\/ifm[|｜]tool_call>|$)/gi, "");
}

/** Unlimited-OCR reads a page as blocks — `<PAGE>`, then `<BLOCK>kind[x0, y0,
 *  x1, y1]<FORK>` before each one's text. The boxes and the markers are the
 *  layout; what a person reads is the text, a title as a heading and a new
 *  page after a rule. A block still being opened is held back. */
export function ocrPages(s: string): string {
  if (!s.includes("<BLOCK>") && !s.startsWith("<PAGE>")) return s;
  let page = 0;
  return s
    .replace(/<BLOCK>[^<]*$/, "")
    .replace(/<PAGE>/g, () => (page++ === 0 ? "" : "\n\n---\n\n"))
    .replace(/<BLOCK>(\w*)\[[\d,\s.]*\]<FORK>/g, (_m, kind: string) => (/title/i.test(kind) ? "\n## " : "\n"))
    .replace(/<BLOCK>|<FORK>/g, "")
    .replace(/^\n+/, "");
}

export function normalizeChannels(s: string): string {
  // LFM2 writes its tool calls as `<|tool_call_start|>[fn(arg='v')]<|tool_call_end|>`
  // whatever format the system prompt asks for. The engine now streams those
  // markers instead of deleting them — the recorded turn needs them verbatim or
  // the next prompt cannot reproduce the tokens and the KV prefix breaks — so
  // this is where they stop being shown to a person. The call itself is read
  // out of the raw text by parseNativeToolCall; what is left here is display.
  const held = ocrPages(trimPartialMarker(s)).replace(
    /<[|｜]tool_(?:call|list)_(?:start|end)[|｜]>/gi,
    "",
  );
  // Control-token words (think/message/end/return/start) require AT LEAST ONE
  // pipe — a plain `<think>` is the Qwen convention this function's OUTPUT
  // uses and must pass through untouched.
  if (
    !/<[|｜]?(channel|turn)\b|\b(channel|turn)[|｜]>|<(?:[|｜](?:think|message|end|return|start|eom|eot)|(?:think|message|end|return|start|eom|eot)[|｜])|\bto=[\w.*-]+[ \t]*<[|｜]message[|｜]>|<\/?[a-z0-9]+[|｜]think|<\|(?:content_|end_message|channel_start\|>|channel_end\|>)/i.test(
      held,
    )
  )
    return held;
  const t = held
    // Inkling writes a turn as blocks — `<|message_model|>` opens one, a
    // content token says what it is, `<|end_message|>` closes it: a thought,
    // text, or a call (taken out above for display; kept in the record). The
    // turn's own end and the tokens of other roles never show.
    .replace(/(?:<\|message_model\|>)?<\|content_thinking\|>/g, THINK)
    .replace(/(?:<\|message_model\|>)?<\|content_text\|>/g, FINAL)
    .replace(/<\|end_message\|>/g, END)
    .replace(/<\|(?:message_model|content_model_end_sampling)\|>/g, "")
    // Olala writes a turn in named channels — `<|channel_start|>NAME<|content|>`
    // to `<|channel_end|>`: its reasoning in `analysis`, the answer in `final`,
    // calls in `tools` (shown nowhere; kept in the record). A turn with thinking
    // off opens on an empty analysis channel.
    .replace(/<\|channel_start\|>analysis<\|content\|>/g, THINK)
    .replace(/<\|channel_start\|>final<\|content\|>/g, FINAL)
    .replace(/<\|channel_start\|>tools<\|content\|>[\s\S]*?(?:<\|channel_end\|>|$)/g, "")
    .replace(/<\|channel_start\|>[a-z_]*<\|content\|>/g, FINAL)
    .replace(/<\|channel_end\|>/g, END)
    .replace(/<\|im_(?:start|end)\|>/g, "")
    // Namespaced reasoning tags: K2 Horizon writes `<ifm|think>…</ifm|think>`
    // and, at lower effort, `think_fast` / `think_faster` spans. They are the
    // plain `<think>` convention under another name, so they become exactly
    // that — including a close whose opener was the generation prompt's and
    // reached this text as the engine's synthetic `<think>`. The namespace
    // comes before the pipe, which keeps these apart from Gemma 4's `<|think|>`.
    .replace(/<[a-z0-9]+[|｜]think(?:_[a-z]+)*>/gi, "<think>")
    .replace(/<\/[a-z0-9]+[|｜]think(?:_[a-z]+)*>/gi, "</think>")
    // ATEM (Muse Glimmer) addresses each span to a recipient rather than
    // naming a channel: `to=self` is the reasoning, anything else — `to=user`,
    // `to=<tool>` — is the turn leaving that channel. The opening
    // `<|start|>assistant` is optional because the generation prompt already
    // emitted it, so a fresh stream begins bare at ` to=self<|message|>`.
    // These run before the generic `<|start|>` rule below, which would
    // otherwise strip the tag and orphan the recipient.
    .replace(
      /(?:<[|｜]start[|｜]>[ \t]*assistant)?[ \t]*to=self[ \t]*<[|｜]message[|｜]>/gi,
      THINK,
    )
    .replace(
      /(?:<[|｜]start[|｜]>[ \t]*assistant)?[ \t]*to=[\w.*-]+[ \t]*<[|｜]message[|｜]>/gi,
      FINAL,
    )
    // A span's header ended in `>` rather than `<|message|>`, which a call
    // read from it has to leave unshown too (callFormat's ATEM_HEAD).
    .replace(/<[|｜]start[|｜]>[ \t]*assistant[ \t]*to=[\w.*-]+[ \t]*>/gi, FINAL)
    .replace(/<[|｜](?:eom|eot)[|｜]>/gi, END)
    // Gemma 4 control tokens that should never render: <|think|>, turn markers.
    .replace(/<(?:[|｜]think[|｜]?|think[|｜])>\n?/gi, "")
    .replace(/<[|｜]?turn[|｜]?>[ \t]*(model|assistant|user|system|tool)?[ \t]*\n?/gi, "")
    .replace(/<(?:[|｜]start[|｜]?|start[|｜])>[ \t]*(assistant)?/gi, "")
    .replace(/<(?:[|｜](?:end|return)[|｜]?|(?:end|return)[|｜])>/gi, END)
    // Reasoning channel opener: <|channel>thought\n (Gemma 4) / Harmony
    // variants. The name must be terminated by a newline, a <|message|> tag,
    // or the buffer end — a bare close marker followed by prose that merely
    // STARTS with one of these words ("<channel|>Final result: …") is a close
    // plus ordinary text, not an opener.
    .replace(
      /<[|｜]?channel[|｜]?>[ \t]*(analysis|thought|thinking)(?:[ \t]*\n|<(?:[|｜]message[|｜]?|message[|｜])>|$)/g,
      THINK,
    )
    .replace(/<[|｜]?channel[|｜]?>[ \t]*final(?:[ \t]*\n|<(?:[|｜]message[|｜]?|message[|｜])>|$)/g, FINAL)
    .replace(/<(?:[|｜]message[|｜]?|message[|｜])>/gi, "")
    // Any remaining bare channel marker is a close: Gemma 4 ends thought with <channel|>.
    .replace(/<[|｜]?channel[|｜]?>/gi, END);
  const dropMarks = (x: string) => x.split(END).join("").split(FINAL).join("").split(THINK).join("");

  let out = "";
  let i = 0;
  for (;;) {
    const ti = t.indexOf(THINK, i);
    if (ti === -1) {
      out += dropMarks(t.slice(i));
      break;
    }
    out += dropMarks(t.slice(i, ti));
    const from = ti + THINK.length;
    const fi = t.indexOf(FINAL, from);
    const ei = t.indexOf(END, from);
    const close = fi === -1 ? ei : ei === -1 ? fi : Math.min(fi, ei);
    if (close === -1) {
      // Still reasoning (streaming) — leave the think block open.
      out += `<think>${dropMarks(t.slice(from))}`;
      break;
    }
    out += `<think>${dropMarks(t.slice(from, close))}</think>`;
    i = close + (close === fi ? FINAL.length : END.length);
  }
  return out;
}

/** Reasoning that came without its opening tag ends at a `</think>` before
 *  any `<think>`, and all of it before that close is reasoning: a model that
 *  thinks whatever it is asked, given the empty thought of thinking-off
 *  (`<think>\n\n</think>`), thinks on after it and closes the thought again;
 *  so does one trained on a prompt that opens the thought, given one that
 *  does not. */
export function dropOrphanThought(s: string): string {
  const open = s.indexOf("<think>");
  const close = s.indexOf("</think>");
  return close !== -1 && (open === -1 || close < open) ? s.slice(close + "</think>".length) : s;
}

/** Strip `<think>` reasoning and inline source markers; trim. A trailing
 *  unclosed block (generation cut mid-thought) is reasoning too — dropped. */
export function stripThink(s: string): string {
  return dropOrphanThought(normalizeChannels(s))
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/<think>[\s\S]*$/, "")
    .replace(/<\/?think>/g, "")
    .replace(SOURCE_RE, "")
    .trim();
}

/** The answer portion only — skip `<think>` reasoning so TTS never reads it. */
export function answerOnly(text: string): string {
  const t = normalizeChannels(text);
  const ci = t.lastIndexOf("</think>");
  if (ci === -1) return t.includes("<think>") ? "" : t; // reasoning still open
  const rest = t.slice(ci + "</think>".length);
  // A RE-OPENED thought after the last close (interleaved reasoning) must not
  // be spoken either.
  const oi = rest.indexOf("<think>");
  return oi === -1 ? rest : rest.slice(0, oi);
}

/** Split off the prefix ending at the last sentence boundary: [complete, rest]. */
export function cutSentences(buf: string): [string, string] {
  const m = buf.match(/^[\s\S]*[.!?。！？\n]/);
  if (!m) return ["", buf];
  return [buf.slice(0, m[0].length), buf.slice(m[0].length)];
}

// Emoji + pictographs + variation selectors / ZWJ / regional indicators.
const EMOJI_RE = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u{FE0F}\u{20E3}\u{200D}]/gu;

/** Remove emoji/pictographs (TTS can't read them; live mode forbids them). */
export function stripEmoji(s: string): string {
  return s.replace(EMOJI_RE, "");
}

// Common LLM "closer" filler that sounds robotic when spoken aloud.
const OFFER = String.raw`(?:and |so |well |okay,? )?(?:please )?(?:just )?(?:let me know\b|feel free\b|don'?t hesitate\b|hope (?:this|that|it) helps\b|is there anything else\b)[^.!?]*[.!?"')\]]*`;
const TRAILING_OFFER_MID = new RegExp(String.raw`([.!?])\s+${OFFER}\s*$`, "i");
const TRAILING_OFFER_ALL = new RegExp(String.raw`^${OFFER}\s*$`, "i");

/** Drop a trailing "let me know if…/feel free to…/hope this helps" closer. */
export function dropTrailingOffer(s: string): string {
  return s.replace(TRAILING_OFFER_MID, "$1").replace(TRAILING_OFFER_ALL, "").trim();
}

/** Reduce assistant text to something natural to read aloud (TTS). Flattens
 *  any lists the model produced into flowing prose and drops robotic closers. */
export function forSpeech(text: string): string {
  const cleaned = stripEmoji(stripThink(text))
    .replace(/```[\s\S]*?```/g, ". ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    // Drop line-leading bullet / numbered-list markers so lists read as prose.
    .replace(/^[ \t]*(?:[-*•‣◦·]|\d+[.)])[ \t]+/gm, "")
    .replace(/[*_`#>~|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return dropTrailingOffer(cleaned).slice(0, 1200);
}

/** Strip a model's reasoning/quotes from a generated title and clamp length. */
/** What a side generation — a title, a search query, a summary — answered,
 *  of what it wrote. A model that writes its turn in blocks (Inkling) may,
 *  with thinking off, work the answer out in one text block and give it in
 *  the next: "the user wants a title of at most 12 characters… count: 丝1
 *  绸2…", then the title. The last text block is the answer. */
export function lastTextBlock(raw: string): string {
  const mark = "<|content_text|>";
  const i = raw.lastIndexOf(mark);
  return i > raw.indexOf(mark) ? raw.slice(i) : raw;
}

export function cleanTitle(raw: string, max = 24): string {
  // answerOnly normalizes channel-style reasoning (Gemma 4) into <think> and
  // returns only the answer — empty if the model never left its reasoning,
  // in which case callers keep their default title rather than show thought text.
  const t = answerOnly(lastTextBlock(raw));
  const firstLine = t.split("\n").map((s) => s.trim()).find(Boolean) ?? "";
  const title = firstLine.replace(/^["'「『《<[(]+|["'」』》>\])。.!！?？:：]+$/g, "").trim();
  const cut = title.slice(0, max);
  // A word cut in half ("Chart explanation reques") reads as a typo: end at
  // the last whole one.
  const halfWord = /\w$/.test(cut) && /^\w/.test(title.slice(max));
  return halfWord && cut.includes(" ") ? cut.slice(0, cut.lastIndexOf(" ")).trim() : cut;
}

/** The user turn of a title call: the first message as a quote to name, not
 *  a question to answer, and the pictures it came with said — given bare, a
 *  model answers it ("这张图里有哪几种颜色?" was titled "请提供您想要我分析的
 *  图片…", the title call having no picture). */
export function titleRequest(msg: string, pictures: number, lang: string): string {
  if (lang === "zh") {
    const pics = pictures ? `（消息附有${pictures > 1 ? ` ${pictures} 张` : "一张"}图片，这里没有给出）` : "";
    return `这是一段对话的第一条消息${pics}。用它说的事起标题，不要回答它。\n「${msg}」`;
  }
  const pics = pictures ? ` (it came with ${pictures > 1 ? `${pictures} pictures` : "a picture"}, not shown here)` : "";
  return `The first message of a chat${pics}. Title it by what it is about; do not answer it.\n"${msg}"`;
}

/** What Live mode records a reply as when the user cut it off: the words
 *  that were heard, and a mark that the rest was not — so the next turn
 *  knows where it was stopped, not what it would have gone on to say. */
export function cutOffReply(spoken: string): string {
  const s = spoken.trim();
  return s ? `${s}…` : "";
}
