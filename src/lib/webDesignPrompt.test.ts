import { describe, expect, it } from "vitest";
import { requestLang, webDesignPrompt } from "./webDesignPrompt";

describe("what a model is told in web design mode", () => {
  for (const lang of ["zh", "en"] as const) {
    const p = webDesignPrompt(lang);
    it(`${lang}: the page is in the language it was asked for in, and that is said first`, () => {
      const at = p.indexOf(lang === "zh" ? "页面语言" : "Language of the page");
      expect(at).toBeGreaterThan(0);
      expect(at).toBeLessThan(p.indexOf(lang === "zh" ? "\n输出\n" : "\nOutput\n"));
      expect(p).toContain(lang === "zh" ? `lang="zh-CN"` : "<html lang>");
    });
    it(`${lang}: nothing is fetched from outside`, () => {
      expect(p).not.toMatch(/fonts\.googleapis|https?:\/\//);
      expect(p).toContain("CDN");
    });
    it(`${lang}: it opens the prompt, so it is the same every turn`, () => {
      expect(webDesignPrompt(lang)).toBe(p);
      expect(p).not.toMatch(/\d{4}-\d{2}|undefined|\$\{/);
    });
  }
  it("each in its own language", () => {
    // No other language is so much as named: a small model writes in it.
    expect(webDesignPrompt("en")).not.toMatch(/[一-鿿]|Chinese|PingFang/);
    expect(webDesignPrompt("zh")).toMatch(/用户用中文提问，就写中文页面/);
  });
  it("is the one of the request's language, whatever the window's", () => {
    for (const q of ["做一个咖啡店的官网首页", "给我的 SaaS 数据分析平台做个 landing page", "做一个叫 Nimbus 的天气 App 的 dashboard", "改一下：\n```html\n<h1>Hello there my old friend</h1>\n```"])
      expect(requestLang([q], "en")).toBe("zh");
    for (const q of ["make me a todo app", "A landing page for 麦香巷, a neighbourhood bakery", "小さな花屋のホームページを作ってください", "동네 서점 홈페이지를 만들어 주세요", "Crie a página inicial de uma livraria de bairro", "сделай сайт"])
      expect(requestLang([q], "zh")).toBe("en");
    // A greeting settles nothing, and what comes after the first request neither.
    expect(requestLang(["hi", "👍 123"], "zh")).toBe("zh");
    expect(requestLang(["hi", "做一个待办应用", "now make the title shorter please"], "en")).toBe("zh");
  });
});
