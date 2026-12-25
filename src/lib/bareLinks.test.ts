import { describe, expect, it } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { addressEnd, remarkBareLinks, runsOn } from "./bareLinks";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The text as it is read: a link as <address>, bold as **…**, code as `…`. */
function read(src: string): string {
  const p = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
  if (runsOn(src)) p.use(remarkBareLinks as any);
  const say = (n: any): string => {
    const inner = (n.children ?? []).map(say).join("");
    if (n.type === "text") return n.value;
    if (n.type === "inlineCode") return `\`${n.value}\``;
    if (n.type === "strong") return `**${inner}**`;
    if (n.type === "link") return n.url === inner ? `<${n.url}>` : `[${inner}](${n.url})`;
    return inner;
  };
  return say(p.runSync(p.parse(src)));
}
/* eslint-enable @typescript-eslint/no-explicit-any */

describe("an address written bare in a sentence", () => {
  it("ends where the bold around it does, and the bold is bold", () => {
    expect(read("预览服务器仍在运行:**http://127.0.0.1:8734**(如需关闭告诉我即可,或自行 `bg_kill` #272)。")).toBe(
      "预览服务器仍在运行:**<http://127.0.0.1:8734>**(如需关闭告诉我即可,或自行 `bg_kill` #272)。",
    );
    expect(read("在**http://localhost:5173**查看")).toBe("在**<http://localhost:5173>**查看");
    expect(read("Open **http://localhost:3000** now")).toBe("Open **<http://localhost:3000>** now");
  });

  it("ends before the punctuation and the words of a sentence in Chinese", () => {
    expect(read("打开 http://localhost:5173，即可查看")).toBe("打开 <http://localhost:5173>，即可查看");
    expect(read("见 https://example.com/a/b?c=1。")).toBe("见 <https://example.com/a/b?c=1>。");
    expect(read("已启动http://localhost:8000查看效果")).toBe("已启动<http://localhost:8000>查看效果");
    expect(read("地址（http://localhost:8000/x.html）已打开")).toBe("地址（<http://localhost:8000/x.html>）已打开");
    expect(read("先 http://a.dev,再 http://localhost:1/b;完成")).toBe("先 <http://a.dev>,再 <http://localhost:1/b>;完成");
    expect(read("访问 www.example.com，谢谢")).toBe("访问 [www.example.com](http://www.example.com)，谢谢");
  });

  it("keeps an address that has such words, or brackets, of its own", () => {
    for (const url of [
      "https://zh.wikipedia.org/wiki/沙丘_(2021年电影)",
      "https://zh.wikipedia.org/wiki/沙丘(電影)",
      "https://en.wikipedia.org/wiki/Dune_(novel)",
      "https://example.com/a_b_/c~d*e?q=x,y;z",
    ]) {
      expect(addressEnd(url)).toBe(url.length);
      expect(read(`见 ${url} 。`)).toBe(`见 <${url}> 。`);
    }
  });

  it("leaves code, written links and what GitHub's rule reads well as they are", () => {
    expect(read("`http://localhost:1，x` 和 [文档](http://localhost:2/a，b)，见 http://localhost:3，好")).toBe(
      "`http://localhost:1，x` 和 [文档](http://localhost:2/a，b)，见 <http://localhost:3>，好",
    );
    expect(read("<http://localhost:1/>，见 http://localhost:3，好")).toBe("<http://localhost:1/>，见 <http://localhost:3>，好");
    expect(runsOn("See https://example.com/a, and http://localhost:5173.")).toBe(false);
    expect(runsOn("No address, 没有链接。")).toBe(false);
  });
});
