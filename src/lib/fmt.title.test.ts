import { describe, expect, it } from "vitest";
import { convTitle } from "./fmt";

describe("a session's title", () => {
  it("is the first message on one line", () => {
    expect(convTitle("  改一下\n标题  ", "新对话")).toBe("改一下 标题");
    expect(convTitle("a".repeat(40), "")).toBe("a".repeat(40));
  });
  it("ends with a word where there was more", () => {
    expect(convTitle("a city folk song on a summer night, acoustic guitar", "")).toBe("a city folk song on a summer night…");
    expect(convTitle("an old pier after the rain, a ginger cat on a bollard", "")).toBe("an old pier after the rain, a ginger…");
    // No words to end at: cut where it stands.
    expect(convTitle("https://example.com/a/very/long/address/that/goes/on", "")).toBe("https://example.com/a/very/long/address…");
    const zh = "帮我写一个单页网站介绍我们家开在街角的咖啡店要有菜单营业时间地址电话还要有一张大图";
    expect(convTitle(zh, "")).toBe(`${zh.slice(0, 39)}…`);
  });
  it("cuts no character in half", () => {
    const t = convTitle("🙂".repeat(60), "");
    expect([...t].length).toBe(40);
    expect(encodeURIComponent(t)).toContain("%F0%9F%99%82"); // throws on half of one
  });
  it("is the language's own word where nothing was said", () => {
    expect(convTitle(" \n ", "New chat")).toBe("New chat");
  });
});
