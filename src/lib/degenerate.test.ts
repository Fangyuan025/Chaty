import { describe, expect, test } from "vitest";

(globalThis as Record<string, unknown>).window = globalThis;
const { mockIPC } = await import("@tauri-apps/api/mocks");
mockIPC(() => Promise.resolve(null));
const { looksDegenerate, callKeepsReopening } = await import("./agentLoop");

/** The guard has to catch a stream that has stopped saying anything without
 *  ever cutting one that is merely repetitive — a false positive here kills a
 *  working step, which is worse than the thing being guarded against. */
describe("output that has stopped carrying information", () => {
  test("one character to the token cap", () => {
    expect(looksDegenerate("Here we go: " + "!".repeat(2000))).toBe(true);
    expect(looksDegenerate("x".repeat(500))).toBe(true);
  });

  test("a short cycle counts too, once it has gone on long enough", () => {
    expect(looksDegenerate("ab".repeat(500))).toBe(true);
    expect(looksDegenerate("...".repeat(400))).toBe(true);
    // Under the longer bar a cycle is left alone — it might still be prose.
    expect(looksDegenerate("ab".repeat(300))).toBe(false);
  });

  test("a longer cycle of digits and marks — Gemma-4's opening thought", () => {
    expect(looksDegenerate("<|channel>thought\n6" + "42327".repeat(300))).toBe(true);
    expect(looksDegenerate("x = " + "1, 0, ".repeat(160))).toBe(true);
    // Not until it has gone round long enough to be nothing else.
    expect(looksDegenerate("ids: " + "42327".repeat(100))).toBe(false);
  });

  test("nothing shorter than the window is ever cut", () => {
    expect(looksDegenerate("!".repeat(399))).toBe(false);
    expect(looksDegenerate("")).toBe(false);
  });
});

describe("things a model writes on purpose, which must survive", () => {
  test("a markdown rule and a table separator", () => {
    expect(looksDegenerate("intro\n\n" + "-".repeat(80) + "\n\nmore prose here")).toBe(false);
    expect(looksDegenerate("| a | b |\n|" + "-".repeat(60) + "|\n| 1 | 2 |")).toBe(false);
  });

  test("a banner comment", () => {
    expect(looksDegenerate("// " + "=".repeat(76) + "\n// Section\n// " + "=".repeat(76))).toBe(false);
  });

  test("base64 and a hash — high entropy, long, legitimate", () => {
    const b64 = "iVBORw0KGgoAAAANSUhEUg".repeat(40);
    expect(looksDegenerate(b64)).toBe(false);
    // A real hash is not a repeating cycle; this is what one looks like.
    const hash = [...Array(64)].map((_, i) => "0123456789abcdef"[(i * 7 + 3) % 16]).join("");
    expect(looksDegenerate(hash.repeat(20))).toBe(false);
  });

  test("indented code — a lot of spaces, but not only spaces", () => {
    const code = Array.from({ length: 60 }, (_, i) => "    ".repeat(4) + `const v${i} = ${i};`).join("\n");
    expect(looksDegenerate(code)).toBe(false);
  });

  test("prose that repeats a word is not degenerate", () => {
    expect(looksDegenerate("very ".repeat(200))).toBe(false);
  });

  test("only the TAIL decides — a clean answer after a long rule survives", () => {
    expect(looksDegenerate("=".repeat(500) + "\n\nAnd here is the actual answer to your question.")).toBe(false);
  });
});

/** A call opened again and again and never closed — flint 1.1 with thinking
 *  off, twice, each to the 12,288-token cap. */
describe("a call that keeps reopening", () => {
  test("results of its own making in place of arguments", () => {
    const loop =
      "I'll locate config.json and check its current contents." +
      '<tool_call>bash<arg_key>tool_result>{"paths":["config.json"]}</tool_result>' +
      '<tool_call>bash<arg_key>tool_result>{"pattern":"port"}</arg_value><arg_key>tool_result>{"path":"."}</tool_result>'.repeat(5);
    expect(callKeepsReopening(loop)).toBe(true);
    expect(looksDegenerate(loop)).toBe(false);
  });

  test("the same call opened over and over", () => {
    const one = '<tool_call>tool_use>{"name":"bash","note":"查看 config.json 内容。","path":"/tmp/ws/config.json"}';
    expect(callKeepsReopening(one.repeat(6))).toBe(true);
    expect(callKeepsReopening(one.repeat(5))).toBe(false);
  });

  test("in every format's own markup", () => {
    expect(callKeepsReopening("<|tool_call>call:read_file{".repeat(6))).toBe(true);
    expect(callKeepsReopening('<|tool_call_start|>[read_file(path="a")'.repeat(6))).toBe(true);
    expect(callKeepsReopening("<tool_call>\n<function=read_file>\n<parameter=path>a".repeat(6))).toBe(true);
  });

  test("calls that close are calls, however many", () => {
    const calls = Array.from({ length: 10 }, (_, i) =>
      `<tool_call>read_file<arg_key>path</arg_key><arg_value>src/f${i}.ts</arg_value></tool_call>`,
    ).join("\n");
    expect(callKeepsReopening(calls)).toBe(false);
    const xml = "<tool_call>\n<function=read_file>\n<parameter=path>\na.ts\n</parameter>\n</function>\n</tool_call>\n";
    expect(callKeepsReopening(xml.repeat(8))).toBe(false);
    expect(callKeepsReopening('<|tool_call>call:read_file{path:<|"|>a<|"|>}<tool_call|>'.repeat(8))).toBe(false);
  });

  test("a file being written that shows the format once is left be", () => {
    const content = 'const call = `<tool_call>${JSON.stringify(c)}</tool_call>`;\nconst open = "<tool_call>";\n';
    expect(callKeepsReopening(`<tool_call>write_file<arg_key>path</arg_key><arg_value>a.ts</arg_value><arg_key>content</arg_key><arg_value>${content.repeat(3)}`)).toBe(false);
  });

  test("a thought may talk about calls as much as it likes", () => {
    const thought = "<think>" + "Maybe <tool_call> with bash, or <tool_call> with read_file. ".repeat(6) + "</think>";
    expect(callKeepsReopening(thought + "<tool_call>read_file<arg_key>path</arg_key>")).toBe(false);
  });
});
