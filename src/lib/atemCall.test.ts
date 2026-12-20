/** Muse-Glimmer's calls (ATEM): a span addressed to the tool, the arguments
 *  after it in whatever form the model writes them. The turns here are what
 *  Muse-Glimmer 1.5 wrote in Code mode, taught Chaty's XML format. */
import { describe, expect, it } from "vitest";

const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0,
};
g.navigator ??= { userAgent: "chaty-test" };

const { turnCall, storeAssistantTurn } = await import("./agentLoop");
const { callStart, withoutCalls, closeOpenCalls } = await import("./callFormat");
const { liveFileCall, callingName, callAt } = await import("./liveCall");

const THOUGHT = " to=self<|message|>The user wants hello.txt with one line.<|eom|>";
const SAY = "<|start|>assistant to=commentary<|message|>好的，我来新建 hello.txt 文件。<|eom|>";

describe("ATEM calls", () => {
  it("are named by their recipient when the body does not name the tool", () => {
    const raw = `${THOUGHT}${SAY}<|start|>assistant to=write_file<|message|><parameter name=path>hello.txt</parameter>\n<parameter name=content>hi from chaty\n</parameter>\n</function>`;
    expect(turnCall(raw)).toEqual({ name: "write_file", args: { path: "hello.txt", content: "hi from chaty" } });
    expect(callingName(raw)).toBe("write_file");
  });

  it("read the call the body writes out itself", () => {
    const raw = " to=self<|message|>Find config.json<|eom|><|start|>assistant to=commentary<|message|>先定位 config.json。<|eom|><|start|>assistant to=glob<|message|><function=glob>\n<parameter=pattern>**/config.json</parameter>\n</function>\n</glob>";
    expect(turnCall(raw)).toEqual({ name: "glob", args: { pattern: "**/config.json" } });
  });

  it("read the model's own invoke form", () => {
    const raw = ' to=read_file<|message|><atem:function_calls>\n<atem:invoke name="read_file">\n<atem:parameter name="path">src/a.ts</atem:parameter>\n</atem:invoke>\n</atem:function_calls>';
    expect(turnCall(raw)).toEqual({ name: "read_file", args: { path: "src/a.ts" } });
  });

  it("read bare JSON arguments", () => {
    const raw = `${THOUGHT}<|start|>assistant to=read_file<|message|>{"path": "a.ts"}`;
    expect(turnCall(raw)).toEqual({ name: "read_file", args: { path: "a.ts" } });
  });

  it("are not text addressed to the user, nor a recipient written in it", () => {
    expect(turnCall(`${THOUGHT}<|start|>assistant to=user<|message|>Done.`)).toBeNull();
    expect(callStart(" to=user<|message|>Write to=foo<|message|> to address foo.")).toBe(-1);
    expect(callStart(`${THOUGHT}${SAY}`)).toBe(-1);
  });

  it("quoted in a thought that goes on is not a call", () => {
    const raw = " to=self<|message|>Maybe <function=read_file><parameter=path>x</parameter></function>, but first think more.<|eom|><|start|>assistant to=user<|message|>ok";
    expect(callAt(raw)).toBe(-1);
  });

  it("leave the shown text and are not closed with another format's closer", () => {
    const call = "<|start|>assistant to=read_file<|message|><parameter=path>a.ts</parameter>";
    expect(withoutCalls(`${SAY}${call}<|eom|><|start|>assistant to=user<|message|>Read.`)).toBe(
      `${SAY}<|start|>assistant to=user<|message|>Read.`,
    );
    expect(closeOpenCalls(`${THOUGHT}${call}`)).toBe(`${THOUGHT}${call}`);
  });

  it("are read when a span's header ends in > rather than <|message|>", () => {
    const raw = `${THOUGHT}<|start|>assistant to=commentary<|message|>定位 config.json。<|eom|><|start|>assistant to=glob>\n<parameter name=pattern>**/config.json</parameter>\n</function>`;
    expect(turnCall(raw)).toEqual({ name: "glob", args: { pattern: "**/config.json" } });
    expect(callStart("Write to=glob> to call it.")).toBe(-1);
  });

  it("are kept as written, so each span goes back to its recipient", () => {
    const call = `${THOUGHT}${SAY}<|start|>assistant to=read_file<|message|><parameter=path>a.ts</parameter>\n</function>`;
    const kept: { role: string; content: string; reasoning_content?: string }[] = [];
    storeAssistantTurn(kept as never, call, true);
    expect(kept[0]).toEqual({ role: "assistant", content: call });
    // An answer to the user alone is still cut into thought and answer.
    storeAssistantTurn(kept as never, `${THOUGHT}<|start|>assistant to=user<|message|>Done.`, true);
    expect(kept[1]).toEqual({
      role: "assistant",
      content: "Done.",
      reasoning_content: "The user wants hello.txt with one line.",
    });
  });

  it("show a file being written while it streams", () => {
    const raw = `${THOUGHT}<|start|>assistant to=write_file<|message|><parameter=path>a.txt</parameter>\n<parameter=content>hel`;
    expect(liveFileCall(raw)).toMatchObject({ name: "write_file", path: "a.txt", content: "hel", contentDone: false });
  });
});
