/** What a person reads of a Muse-Glimmer (ATEM) turn that calls a tool: its
 *  words, and never the call. Such a call may be marked by its recipient
 *  alone, and the recipient goes with the headers when they are taken out for
 *  display — 1.5 asked for a page then had the whole page standing in its
 *  message, next to the card that was counting its lines. */
import { describe, expect, it } from "vitest";

const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0,
};
g.navigator ??= { userAgent: "chaty-test" };

const { proseAfter, streamingProse, turnCall, stubWrittenBodies, xmlRunsOn, describeInvalidCall } = await import("./agentLoop");
const { withoutAtemCalls, atemCall, NAMELESS_CALL } = await import("./callFormat");
const { withoutToolCallSpans, normalizeChannels } = await import("./voiceText");
const { liveFileCall, callingName } = await import("./liveCall");

const THOUGHT = " to=self<|message|>Let me start: list_dir.<|eom|>";
const WORDS = "先看一下工作区现状。";
const SAY = `<|start|>assistant to=commentary<|message|>${WORDS}<|eom|>`;
const PAGE = '<!DOCTYPE html>\n<html>\n<body>\n<div class="cat"><p>喵 &amp; 1 < 2</p></div>\n<script>if (a < b) go("to=x");</script>\n</body>\n</html>\n';

/** Every way the model has written what follows the recipient. */
const BODIES: Record<string, { tool: string; body: string; args: Record<string, unknown> }> = {
  "a <function> that names nothing": {
    tool: "list_dir",
    body: "<function>\n<parameter name=note>先查看工作区里是否已有项目，避免覆盖。</parameter>\n</function>",
    args: { note: "先查看工作区里是否已有项目，避免覆盖。" },
  },
  "a page in a <function> that names nothing": {
    tool: "write_file",
    body: `<function>\n<parameter name=path>index.html</parameter>\n<parameter name=content>\n${PAGE}</parameter>\n</function>`,
    args: { path: "index.html", content: PAGE.trimEnd() },
  },
  "the arguments alone": {
    tool: "write_file",
    body: `<parameter name=path>index.html</parameter>\n<parameter name=content>\n${PAGE}</parameter>\n</function>`,
    args: { path: "index.html", content: PAGE.trimEnd() },
  },
  "a <tool_call> around a <function> that names nothing": {
    tool: "write_file",
    body: `<tool_call>\n<function>\n<parameter=path>index.html</parameter>\n<parameter=content>\n${PAGE}</parameter>\n</function>`,
    args: { path: "index.html", content: PAGE.trimEnd() },
  },
  "a <tool_call> around the arguments": {
    tool: "read_file",
    body: "<tool_call>\n<parameter=path>a.ts</parameter>\n</function>",
    args: { path: "a.ts" },
  },
  "the whole XML call": {
    tool: "write_file",
    body: `<function=write_file>\n<parameter=path>\nindex.html\n</parameter>\n<parameter=content>\n${PAGE}</parameter>\n</function>`,
    args: { path: "index.html", content: PAGE.trimEnd() },
  },
  "its own invoke form": {
    tool: "read_file",
    body: '<atem:function_calls>\n<atem:invoke name="read_file">\n<atem:parameter name="path">a.ts</atem:parameter>\n</atem:invoke>\n</atem:function_calls>',
    args: { path: "a.ts" },
  },
  "JSON arguments": { tool: "read_file", body: '{"path": "a.ts"}', args: { path: "a.ts" } },
  "JSON arguments in a <tool_call>": { tool: "read_file", body: '<tool_call>{"path": "a.ts"}</tool_call>', args: { path: "a.ts" } },
  "nothing": { tool: "list_dir", body: "", args: {} },
};

describe("the words of an ATEM turn", () => {
  for (const [how, { tool, body, args }] of Object.entries(BODIES)) {
    for (const [end, header] of [["<|message|>", "a whole header"], [">", "a header ended in >"]] as const) {
      const raw = `${THOUGHT}${SAY}<|start|>assistant to=${tool}${end}${body}`;

      it(`hold none of a call written as ${how}, after ${header}, at any moment of it`, () => {
        const steps: string[] = [];
        for (let n = 1; n <= raw.length; n++) {
          const now = raw.slice(0, n);
          for (const shown of [streamingProse(now), proseAfter(now)]) {
            if (!WORDS.startsWith(shown) && steps[steps.length - 1] !== shown) steps.push(shown);
          }
        }
        // The reply's first token, ` to`, is only held back where it streams.
        expect(steps.filter((s) => s !== "t" && s !== "to")).toEqual([]);
        expect(streamingProse(raw)).toBe(WORDS);
        expect(proseAfter(raw)).toBe(WORDS);
        expect(proseAfter(`${raw}<|eom|><|start|>assistant to=user<|message|>made up`)).toBe(WORDS);
      });

      it(`do not cost the call written as ${how}, after ${header}`, () => {
        expect(turnCall(raw)).toEqual({ name: tool, args });
        expect(turnCall(`${raw}</tool_call>`)).toEqual({ name: tool, args });
        expect(callingName(raw)).toBe(tool);
      });
    }
  }

  it("never flash part of a marker on the screen", () => {
    const { tool, body } = BODIES["a page in a <function> that names nothing"];
    const raw = `${THOUGHT}${SAY}<|start|>assistant to=${tool}<|message|>${body}`;
    let most = 0;
    for (let n = 1; n <= raw.length; n++) {
      const shown = streamingProse(raw.slice(0, n));
      expect(WORDS.startsWith(shown)).toBe(true);
      // Nothing shown is taken back.
      expect(shown.length).toBeGreaterThanOrEqual(most);
      most = shown.length;
    }
  });

  it("leave a page being written to its card", () => {
    const { tool, body } = BODIES["a page in a <function> that names nothing"];
    const raw = `${THOUGHT}${SAY}<|start|>assistant to=${tool}<|message|>${body}`;
    const cut = raw.indexOf("喵");
    expect(liveFileCall(raw.slice(0, cut))).toMatchObject({ name: "write_file", path: "index.html", contentDone: false });
    expect(liveFileCall(raw)).toMatchObject({ content: PAGE.trimEnd(), contentDone: true });
  });

  it("are all there when no tool is called", () => {
    const answer = "用 `to=x` 作参数,`a < b`,<div>好</div>";
    expect(proseAfter(`${THOUGHT}<|start|>assistant to=user<|message|>${answer}`)).toBe(answer);
    expect(withoutAtemCalls("Open ?to=home<|message|>")).toBe("Open ?to=home<|message|>");
    expect(withoutAtemCalls("plain")).toBe("plain");
  });

  it("read the same where a whole reply is drawn", () => {
    const raw = `${THOUGHT}${SAY}<|start|>assistant to=read_file<|message|>{"path":"a.ts"}<|eom|><|start|>assistant to=user<|message|>看完了。`;
    const shown = normalizeChannels(withoutToolCallSpans(raw));
    expect(shown).not.toContain("path");
    expect(shown).toContain(WORDS);
    expect(shown).toContain("看完了。");
  });
});

describe("a call named by its recipient alone", () => {
  const span = (tool: string, body: string) => `${THOUGHT}${SAY}<|start|>assistant to=${tool}<|message|>${body}`;

  it("gives up the file it wrote when the window is compacted", () => {
    const long = PAGE.repeat(20);
    for (const body of [
      `<function>\n<parameter name=path>index.html</parameter>\n<parameter name=content>\n${long}</parameter>\n</function></tool_call>`,
      `<function=write_file>\n<parameter=path>index.html</parameter>\n<parameter=content>\n${long}</parameter>\n</function></tool_call>`,
      `<parameter name=path>index.html</parameter>\n<parameter name=content>\n${long}</parameter>\n</function>`,
      JSON.stringify({ path: "index.html", content: long }),
    ]) {
      const turn = span("write_file", body);
      const slim = stubWrittenBodies(turn, "zh");
      expect(slim.length).toBeLessThan(600);
      expect(slim.startsWith(`${THOUGHT}${SAY}<|start|>assistant to=write_file<|message|>`)).toBe(true);
      expect(atemCall(slim)?.name).toBe("write_file");
      const call = turnCall(slim);
      expect(call?.name).toBe("write_file");
      expect(call?.args.path).toBe("index.html");
      expect(String(call?.args.content)).toContain("已省略");
      // Once is enough.
      expect(stubWrittenBodies(slim, "zh")).toBe(slim);
    }
    const small = span("read_file", '{"path":"a.ts"}');
    expect(stubWrittenBodies(small, "zh")).toBe(small);
  });

  it("is cut when it is over and closing tags go on", () => {
    const whole = span("write_file", "<function>\n<parameter name=path>a.txt</parameter>\n<parameter name=content>\nhello\n</parameter>\n</function>");
    expect(xmlRunsOn(whole)).toBe(false);
    expect(xmlRunsOn(`${whole}\n</function>\n</function>\n</function>\n</function>`)).toBe(true);
    // The page's own closers, while it is being written, are the page.
    expect(xmlRunsOn(span("write_file", "<parameter name=path>a.html</parameter>\n<parameter name=content>\n<main><section><div><p>x</p></div></section></main></body></html>"))).toBe(false);
  });

  it("is not taken for a call its file writes about", () => {
    const doc = "Call it so: <function=bash><parameter=command>ls</parameter></function> and wait.";
    for (const body of [
      JSON.stringify({ path: "a.md", content: doc }),
      `<tool_call>${JSON.stringify({ path: "a.md", content: doc })}</tool_call>`,
    ]) {
      expect(turnCall(span("write_file", body))).toEqual({ name: "write_file", args: { path: "a.md", content: doc } });
    }
    const half = "<function>\n<parameter name=path>a.md</parameter>\n<parameter name=content>\nCall it so: <function=bash><parameter=command>ls";
    expect(callingName(span("write_file", half))).toBe("write_file");
    expect(turnCall(span("write_file", half))?.name).toBe("write_file");
  });

  it("is told what is wrong with it, not that some JSON is", () => {
    expect(describeInvalidCall("<function>\n<parameter=path>a.ts</parameter>\n</function>", 1, "en")).toContain("names no tool");
    expect(describeInvalidCall("<function>\n<parameter=path>a.ts</parameter>\n</function>", 1, "zh")).toContain("没写工具名");
    expect(NAMELESS_CALL.test("a <function> in words")).toBe(false);
  });
});
