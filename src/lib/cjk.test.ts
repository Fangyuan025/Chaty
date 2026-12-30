import { describe, expect, it } from "vitest";
import { readsInCjk } from "./cjk";

describe("which type a reply is read in", () => {
  it("Chinese, Japanese and Korean are told from English", () => {
    expect(readsInCjk("用 Rust 写一个 HTTP 服务器,可以从 axum 开始。")).toBe(true);
    expect(readsInCjk("こんにちは、元気ですか")).toBe(true);
    expect(readsInCjk("안녕하세요")).toBe(true);
    expect(readsInCjk("Start with axum: it is small and well documented.")).toBe(false);
    expect(readsInCjk("")).toBe(false);
  });

  it("does not go by code, closed or still being written", () => {
    expect(readsInCjk("Here it is:\n```js\n// 计算总和\nsum(a)\n```\nIt adds them up.")).toBe(false);
    expect(readsInCjk("Here it is:\n```js\n// 计算总和\n")).toBe(false);
  });

  it("stays as it was once told: a word of Chinese far into an English reply changes nothing", () => {
    const english = "The greeting is used at any time of the day, among friends and strangers alike. ".repeat(4);
    expect(readsInCjk(english + "It is written 你好.")).toBe(false);
  });
});
