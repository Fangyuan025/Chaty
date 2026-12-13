// Channel-style reasoning normalization (Gemma 4 / Harmony → <think>).
// The shapes here are real: the Gemma 4 chat template opens thought with
// `<|channel>thought\n` and closes it with `<channel|>`; small quants
// routinely sail past their turn end and re-open the channel, and streaming
// buffers end mid-marker. Each case is a leak we shipped at least once.
import { describe, expect, it } from "vitest";
import { answerOnly, cleanTitle, cutOffReply, lastTextBlock, normalizeChannels, stripThink, titleRequest } from "./voiceText";

describe("normalizeChannels", () => {
  it("leaves marker-free text untouched", () => {
    const s = "plain answer with a < b and <div> markup";
    expect(normalizeChannels(s)).toBe(s);
  });

  it("converts the canonical Gemma 4 shape", () => {
    expect(normalizeChannels("<|channel>thought\nreasoning<channel|>answer")).toBe(
      "<think>reasoning</think>answer",
    );
  });

  it("keeps a streaming thought open", () => {
    expect(normalizeChannels("<|channel>thought\nstill going")).toBe("<think>still going");
  });

  // ATEM (Muse Glimmer) names a recipient instead of a channel, and the
  // generation prompt has already emitted `<|start|>assistant`, so what the
  // engine streams begins bare at ` to=self<|message|>`.
  it("converts an ATEM turn addressed to self and then to the user", () => {
    expect(
      normalizeChannels(
        " to=self<|message|>reasoning here<|eom|><|start|>assistant to=user<|message|>42<|eot|>",
      ),
    ).toBe("<think>reasoning here</think>42");
  });

  it("keeps a streaming ATEM thought open", () => {
    expect(normalizeChannels(" to=self<|message|>still thinking")).toBe("<think>still thinking");
  });

  it("reads an ATEM turn that never reasons as plain answer text", () => {
    expect(normalizeChannels(" to=user<|message|>direct answer<|eot|>")).toBe("direct answer");
  });

  // The recipient arrives before the tag that terminates it, so without a hold
  // ` to=self` renders as answer text at the head of every ATEM turn.
  it("does not show a recipient that is still being typed", () => {
    const opener = " to=self<|message|>thinking";
    for (let i = 1; i <= opener.length; i++) {
      expect(normalizeChannels(opener.slice(0, i))).not.toMatch(/to=|<[|｜]/);
    }
    expect(normalizeChannels("a<|eom|><|start|>assistant to=us")).toBe("a");
  });

  it("keeps a reply that merely ends on `to=`", () => {
    // Held only where a span can open — the head of the stream or right after
    // `<|start|>assistant` — so ordinary prose keeps its text.
    for (const prose of ["set the param to=", "append ?to=user", "auto="]) {
      expect(normalizeChannels(prose)).toBe(prose);
    }
  });

  it("treats a tool recipient as leaving the reasoning channel", () => {
    expect(
      normalizeChannels(" to=self<|message|>plan<|eom|><|start|>assistant to=fs.read<|message|>call"),
    ).toBe("<think>plan</think>call");
  });

  it("converts EVERY thought block, not just the first", () => {
    expect(
      normalizeChannels(
        "<|channel>thought\nfirst<channel|>part one<turn|>\n<|turn>model\n<|channel>thought\nsecond<channel|>part two",
      ),
    ).toBe("<think>first</think>part one<think>second</think>part two");
  });

  it("a close marker followed by prose starting with 'Final' stays prose", () => {
    expect(normalizeChannels("<|channel>thought\nplan<channel|>Final result: 55")).toBe(
      "<think>plan</think>Final result: 55",
    );
  });

  it("closes a thought at a Harmony final channel", () => {
    expect(
      normalizeChannels("<|channel|>analysis<|message|>reasoning<|channel|>final<|message|>answer"),
    ).toBe("<think>reasoning</think>answer");
  });

  it("holds back a partial marker at the buffer end while streaming", () => {
    expect(normalizeChannels("<|")).toBe("");
    expect(normalizeChannels("<|chan")).toBe("");
    expect(normalizeChannels("<|channel>thou")).toBe("");
    expect(normalizeChannels("answer text <|channel>thou")).toBe("answer text ");
    // Ordinary text tails are not markers.
    expect(normalizeChannels("a < b")).toBe("a < b");
    expect(normalizeChannels("use <div")).toBe("use <div");
  });

  it("strips control tokens (<|think|>, turn markers) everywhere", () => {
    expect(normalizeChannels("<|think|>\n<|turn>model\nanswer<turn|>\n")).toBe("answer");
  });

  it("plain <think> tags (Qwen convention) pass through untouched", () => {
    const s = "<think>reasoning</think>answer";
    expect(normalizeChannels(s)).toBe(s);
    // …even when a piped control token sits in the same message.
    expect(normalizeChannels("<|think|><think>r</think>a")).toBe("<think>r</think>a");
  });

  it("unpiped <end>/<message> in ordinary text are not markers", () => {
    const s = "tags like <end> and <message> are prose";
    expect(normalizeChannels(s)).toBe(s);
  });

  // K2 Horizon names its reasoning `<ifm|think>` (and `think_fast` /
  // `think_faster` at lower effort). The generation prompt opens the span, so
  // the stream carries the engine's synthetic `<think>` and the model's close.
  it("reads namespaced reasoning tags as <think>", () => {
    expect(normalizeChannels("<ifm|think>\nplan\n</ifm|think>42")).toBe("<think>\nplan\n</think>42");
    expect(normalizeChannels("<think>\nplan</ifm|think_fast>42")).toBe("<think>\nplan</think>42");
    expect(stripThink("<think>\nplan</ifm|think_faster>42")).toBe("42");
    expect(answerOnly("<ifm|think>still going")).toBe("");
  });

  it("does not flash a namespaced tag that is still arriving", () => {
    // K2's tags are single tokens, but a text-level split (a byte-level
    // tokenizer spelling one out) must not show the half that has arrived.
    for (const partial of ["</ifm|", "</ifm|th", "</ifm|think_fa"]) {
      expect(normalizeChannels(`<think>\nplan${partial}`)).toBe("<think>\nplan");
    }
    // Comparisons and ordinary markup keep their text.
    for (const prose of ["a<b", "x < y", "<div>ok</div>", "use a|b"]) {
      expect(normalizeChannels(prose)).toBe(prose);
    }
  });
});

describe("stripThink / answerOnly on channel input", () => {
  it("stripThink drops all reasoning including an unclosed tail", () => {
    expect(
      stripThink("<|channel>thought\na<channel|>mid<|channel>thought\ncut off by eos"),
    ).toBe("mid");
  });

  // A thinking-only model given thinking-off's empty thought thinks on after
  // it: the reply starts in the thought and closes it with no opener.
  it("stripThink drops a thought that came without its opening tag", () => {
    expect(stripThink("Three sentences, then.\n</think>\n\n1. The Moon orbits Earth.")).toBe("1. The Moon orbits Earth.");
    expect(stripThink("plan</think>answer<think>again</think> more")).toBe("answer more");
    expect(stripThink("<think>a</think>b</think>c")).toBe("bc");
  });

  it("answerOnly never reads a re-opened thought aloud", () => {
    expect(
      answerOnly("<|channel>thought\na<channel|>speak this<|channel>thought\nnot this"),
    ).toBe("speak this");
  });
});

describe("side answers in blocks", () => {
  // Inkling 2 Mini (MLX), thinking off, asked for a chat title: it works the
  // title out in a text block, closes it, and gives the title in the next.
  const raw =
    "<|message_model|><|content_thinking|><|end_message|><|message_model|><|content_text|>" +
    "用户要求用不超过12个汉字的简短短语概括这条消息的主题，作为对话标题。\n\n" +
    "数一下：\n- “丝绸之路历史介绍” = 丝(1)绸2之3路4历5史6介7绍8，8字。可以。<|end_message|>" +
    "<|message_model|><|content_text|>丝绸之路历史介绍<|end_message|>";

  it("takes the title from the last text block", () => {
    expect(cleanTitle(raw)).toBe("丝绸之路历史介绍");
  });

  it("leaves an answer in one block, or none, as it is", () => {
    const one = "<|message_model|><|content_thinking|><|end_message|><|message_model|><|content_text|>请假邮件撰写请求<|end_message|>";
    expect(lastTextBlock(one)).toBe(one);
    expect(cleanTitle(one)).toBe("请假邮件撰写请求");
    expect(lastTextBlock("<think>x</think>Git 分支合并")).toBe("<think>x</think>Git 分支合并");
    expect(cleanTitle("<think>x</think>Git 分支合并")).toBe("Git 分支合并");
  });

  it("ends a long title at a whole word", () => {
    // Qwen4 35B-A3B's title for "What does this chart show?".
    expect(cleanTitle("Chart explanation request")).toBe("Chart explanation");
    expect(cleanTitle("Supercalifragilisticexpialidocious")).toBe("Supercalifragilisticexpi");
    expect(cleanTitle("黄山三日游攻略与住宿交通餐饮门票全指南及注意事项汇总说明")).toBe("黄山三日游攻略与住宿交通餐饮门票全指南及注意事项");
  });
});

describe("titleRequest", () => {
  it("gives the message as a quote to name and says its pictures", () => {
    expect(titleRequest("这张图里有哪几种颜色？", 1, "zh")).toBe(
      "这是一段对话的第一条消息（消息附有一张图片，这里没有给出）。用它说的事起标题，不要回答它。\n「这张图里有哪几种颜色？」",
    );
    expect(titleRequest("hi", 0, "en")).toBe('The first message of a chat. Title it by what it is about; do not answer it.\n"hi"');
    expect(titleRequest("compare", 2, "en")).toContain("(it came with 2 pictures, not shown here)");
  });
});

describe("cutOffReply", () => {
  it("keeps what was heard and marks the cut", () => {
    expect(cutOffReply("The first reason is speed. The second ")).toBe("The first reason is speed. The second…");
  });
  it("records nothing when nothing was heard", () => {
    expect(cutOffReply("  ")).toBe("");
  });
});
