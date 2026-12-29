import { describe, expect, it } from "vitest";

const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.localStorage ??= {
  getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0,
};
g.navigator ??= { userAgent: "chaty-test" };
const { withoutNoteTags } = await import("./agentLoop");

describe("an answer written as a note", () => {
  it("is its words", () => {
    expect(withoutNoteTags("<note>已创建 index.html。</note>")).toBe("已创建 index.html。");
    expect(withoutNoteTags("<note>\n做好了。\n\n- 一\n- 二\n</note>\n还有一句。")).toBe("做好了。\n\n- 一\n- 二\n\n还有一句。");
    // Still being written.
    expect(withoutNoteTags("<note>已创建")).toBe("已创建");
  });
  it("is left alone where the tag is what is spoken of", () => {
    const xml = "XML 的例子:\n```xml\n<note>\n  <to>Tove</to>\n</note>\n```";
    expect(withoutNoteTags(xml)).toBe(xml);
    expect(withoutNoteTags("用 `<note>` 标签包起来。</note>")).toBe("用 `<note>` 标签包起来。</note>");
  });
});
