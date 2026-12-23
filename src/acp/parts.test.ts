import { describe, expect, it, vi } from "vitest";
import type { ToolCall } from "../lib/agentLoop";
import { absolute, changeOf, kindOf, lineOf, pathsOf, proposed, rawInput, titleOf } from "./calls";
import { Models, configOptions, pick, thinkAtFirst, thinkFor, type ChatModel, type Picks } from "./options";
import { apart, isPlan, pathOf, readPrompt, unlinked } from "./prompt";

vi.mock("../lib/ipc", async (orig) => ({ ...(await orig<object>()), readAttachment: async () => ({ text: "STOP", name: "x", kind: "image", chars: 4, truncated: false }) }));

const call = (name: string, args: Record<string, unknown>) => ({ name, args }) as unknown as ToolCall;
const model = (name: string, more: Partial<ChatModel> = {}): ChatModel => ({
  name, path: `/m/${name}`, format: "gguf", supportsThinking: false, thinkSwitch: false, thinkOnly: false, effortLevels: [], vision: false, ...more,
});

describe("calls", () => {
  it("names files from the root of the disk", () => {
    expect(absolute("src/./a.ts", "/w/p/")).toBe("/w/p/src/a.ts");
    expect(absolute("../b", "/w/p")).toBe("/w/b");
    expect(absolute("/x", "/w")).toBe("/x");
    expect(absolute("~/x", "/w", "/home/me/")).toBe("/home/me/x");
    expect(absolute("src/a.ts", "C:\\w")).toBe("C:\\w\\src\\a.ts");
    expect(pathsOf(call("multi_read", { paths: ["a", "b", "a"] }), "/w")).toEqual(["/w/a", "/w/b"]);
  });

  it("says what kind of thing a call does: only looking may go unasked", () => {
    expect(["read_file", "grep", "write_file", "bash", "web_fetch", "browser_click", "some_mcp__tool"].map(kindOf)).toEqual([
      "read", "search", "edit", "execute", "fetch", "fetch", "other",
    ]);
  });

  it("shows a change by what it replaces, and leaves long bodies to it", () => {
    const edit = call("edit_file", { path: "a", old_string: "x", new_string: "y" });
    expect(proposed(edit, "/w")).toEqual([{ type: "diff", path: "/w/a", oldText: "x", newText: "y" }]);
    expect(proposed(call("multi_edit", { path: "a", edits: [{ old: "1", new: "2" }, { old: "3", new: "" }] }), "/w")).toHaveLength(2);
    expect(titleOf(edit)).toBe("Edit a");
    expect(titleOf(call("bash", { command: "npm test" }))).toBe("npm test");
    expect(changeOf(edit)).toEqual({ cmd: "agent_edit_file", args: { path: "a", old_string: "x", new_string: "y", replace_all: false } });
    expect(changeOf(call("bash", { command: "x" }))).toBeNull();
    expect(lineOf({ path: "a", before: "1\n2\n3\n", after: "1\n2\nx\n3\n" })).toBe(3);
    expect(lineOf({ path: "a", before: "", after: "1" })).toBe(1);
    expect(lineOf({ path: "a", before: "1\n2", after: "1" })).toBe(1);
    const raw = rawInput(call("write_file", { path: "a", content: "z".repeat(9000) }), "/w");
    expect(raw.path).toBe("/w/a");
    expect(String(raw.content).length).toBeLessThan(2100);
  });
});

describe("options", () => {
  const list = [model("a"), model("a", { path: "/m/a-mlx", format: "mlx" }), model("b", { supportsThinking: true, effortLevels: ["low", "medium", "xhigh"] }), model("c", { supportsThinking: true, thinkOnly: true })];
  const models = new Models(list);

  it("tells models of one name apart and starts on the one Chaty ran last", () => {
    expect([...models.byId.keys()]).toEqual(["a", "a (MLX)", "b", "c"]);
    expect(models.first("/m/b")).toBe("b");
    expect(models.first("/gone")).toBe("a");
    expect(new Models([]).first(null)).toBe("");
    const sized = new Models([model("big", { sizeMb: 30000 }), model("mid-00001-of-00002", { sizeMb: 9000 }), model("small", { sizeMb: 300 })]);
    expect(sized.first(null, 32768)).toBe("mid");
    expect(sized.first("/m/big", 32768)).toBe("big");
    expect(sized.first(null, 512)).toBe("small");
  });

  it("offers a model its own levels, and off only where it can be", () => {
    const at = (m: string, think: string): Picks => ({ model: m, think, mode: "manual" });
    const levels = (p: Picks) => (configOptions(models, p, "en").find((o) => o.id === "thought_level")?.options as { value: string }[] | undefined)?.map((o) => o.value);
    expect(levels(at("a", "off"))).toBeUndefined();
    expect(levels(at("b", "low"))).toEqual(["off", "low", "medium", "xhigh"]);
    expect(levels(at("c", "normal"))).toEqual(["normal", "deep"]);
    expect(thinkAtFirst(list[3], "off", null)).toBe("normal");
    expect(thinkAtFirst(list[2], "deep", null)).toBe("xhigh");
    expect(thinkAtFirst(list[2], "normal", "low")).toBe("low");
    expect(thinkFor(list[2], "xhigh")).toEqual({ thinkMode: "deep", effort: "xhigh" });
    expect(thinkFor(list[2], "off")).toEqual({ thinkMode: "off" });
    expect(thinkFor(list[3], "off")).toEqual({ thinkMode: "normal" });
  });

  it("takes only what it offered, and moves the level with the model", () => {
    const p: Picks = { model: "b", think: "xhigh", mode: "manual" };
    const first = (m: ChatModel | undefined) => thinkAtFirst(m, null, null);
    expect(pick(models, p, "model", "c", first)).toEqual({ model: "c", think: "normal", mode: "manual" });
    expect(pick(models, p, "model", "zz", first)).toBeNull();
    expect(pick(models, p, "thought_level", "deep", first)).toBeNull();
    expect(pick(models, p, "mode", "yolo", first)).toBeNull();
    expect(pick(models, p, "mode", "plan", first)?.mode).toBe("plan");
  });
});

describe("an answer in plan mode", () => {
  it("is a plan when it has headings or steps", () => {
    expect(isPlan("## Plan\n\n1. **math.js** - add `halve`\n2. **test.js** - test it")).toBe(true);
    expect(isPlan("方案如下:\n1、改 math.js\n2、补测试")).toBe(true);
    expect(isPlan("**Files to change:**\n- math.js\n\nOnce you approve, I'll start.")).toBe(true);
  });
  it("is none when it only answers", () => {
    expect(isPlan("QX-4471")).toBe(false);
    expect(isPlan("The function is on line 4 of math.js; it returns a - b, which is wrong.")).toBe(false);
    expect(isPlan("It prints this:\n\n```md\n# One\n- two\n- three\n```\n")).toBe(false);
    expect(isPlan("")).toBe(false);
  });
});

describe("a prompt's blocks", () => {
  const opts = { vision: true, zh: false, save: async (_: string, ext: string) => `/f/1.${ext}` };

  it("reads file addresses", () => {
    expect(pathOf("file:///w/a%20b.ts#L3")).toBe("/w/a b.ts");
    expect(pathOf("file:///C:/w/a.ts")).toBe("C:\\w\\a.ts");
    expect(pathOf("https://x.y/z")).toBe("https://x.y/z");
  });

  it("tells the user's words from what the editor put around them", async () => {
    const t3 = "<t3_code_instructions>\n## Mode\n<user_request> goes below.\n</t3_code_instructions>\n\n<user_request>\n/compact\n</user_request>";
    const info = "<runtime_info>In case you're asked.</runtime_info>\n\n<pull_request_linking>\nLink each.\n</pull_request_linking>";
    const said = await readPrompt([{ type: "text", text: "<t3_code_instructions>\n## Mode\n</t3_code_instructions>\n\n<user_request>\n/compact\n</user_request>" }, { type: "text", text: info }], { vision: true, zh: false, save: async () => "" });
    expect(said.text).toBe("/compact");
    expect(said.context).toBe(`<t3_code_instructions>\n## Mode\n</t3_code_instructions>\n\n${info}`);
    expect(apart(t3).notes).toContain("## Mode");
    expect(apart(`${info}\n\nFix it`)).toEqual({ said: "Fix it", notes: info });
    expect(apart(`<t3_notes v="1">a</t3_notes>\nFix it`)).toEqual({ said: "Fix it", notes: `<t3_notes v="1">a</t3_notes>` });
    // What a mention stands for, below the words it is in.
    const mention = `<t3_context version="1">\n<context kind="thread">\ntitle: A\n</context>\n</t3_context>`;
    expect(apart(`<user_request>\nWhat was done in [Thread: A; ref=thread_1]\n\n${mention}\n</user_request>`)).toEqual({ said: "What was done in [Thread: A; ref=thread_1]", notes: mention });
    expect(apart(`<user_request>\n${mention}\n</user_request>`).said).toBe(mention);
    // The user's own: a page, a block with nothing else to it.
    expect(apart("<div>a</div> is off").said).toBe("<div>a</div> is off");
    expect(apart("<my_tag>a</my_tag>").said).toBe("<my_tag>a</my_tag>");
  });

  it("names a linked file or thread in a title by its name", () => {
    expect(unlinked("What does [math.js](math.js)  export?")).toBe("What does math.js  export?");
    expect(unlinked("Done in [Thread: Rename a to b....; ref=thread_be17-2b] yet?")).toBe("Done in Rename a to b.... yet?");
    expect(unlinked("a[0](x y) and [draft]")).toBe("a[0](x y) and [draft]");
  });

  it("keeps a linked file where it stands in the sentence, and an embedded one beside it", async () => {
    const got = await readPrompt(
      [
        { type: "text", text: "Fix " },
        { type: "resource_link", uri: "file:///w/a.ts", name: "a.ts" },
        { type: "text", text: "please" },
        { type: "resource", resource: { uri: "file:///w/b.ts", text: "let b" } },
      ],
      opts,
    );
    expect(got.text).toBe("Fix /w/a.ts please");
    expect(got.context).toContain("/w/b.ts】\nlet b");
    expect(got.attachments.map((a) => a.name)).toEqual(["a.ts", "b.ts"]);
  });

  it("gives a picture to a model that sees, and its words to one that does not", async () => {
    const block = [{ type: "image", data: "AA==", mimeType: "image/jpeg" }];
    expect((await readPrompt(block, opts)).images).toEqual(["/f/1.jpg"]);
    const blind = await readPrompt(block, { ...opts, vision: false });
    expect(blind.images).toEqual([]);
    expect(blind.context).toContain("STOP");
  });
});
