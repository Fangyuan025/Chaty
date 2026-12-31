import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { hasInlineHtml, remarkInlineHtml } from "./inlineHtml";

const html = (src: string) => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, remarkInlineHtml] }, src));

describe("the tags a model writes in Markdown", () => {
  it("break a line where a table's cell has no other way to", () => {
    const out = html("| 时间 | 厂商 |\n|---|---|\n| 2027 | **丰田**：试产<br>**日产**：试产<BR/>完 |");
    expect(out).toContain("<strong>丰田</strong>：试产<br/>");
    expect(out).not.toContain("&lt;");
    expect(html("one<br />two")).toMatch(/^<p>one<br\/>\s*two<\/p>$/);
  });
  it("raise, lower and mark what is between them", () => {
    expect(html("10<sup>-3</sup> S/cm, H<sub>2</sub>O, <kbd>Ctrl</kbd>+<kbd>**C**</kbd>")).toBe(
      "<p>10<sup>-3</sup> S/cm, H<sub>2</sub>O, <kbd>Ctrl</kbd>+<kbd><strong>C</strong></kbd></p>",
    );
    expect(html('<mark class="x" onclick="y()">a</mark>')).toBe("<p><mark>a</mark></p>");
  });
  it("are shown as written when they are not closed, are others, or are code", () => {
    expect(html("the <sup> tag and </sub>")).toContain("&lt;sup&gt; tag and &lt;/sub&gt;");
    expect(html("a <span>b</span> <script>x</script>")).not.toMatch(/<span>|<script>/);
    expect(html("`<br>` breaks")).toBe("<p><code>&lt;br&gt;</code> breaks</p>");
  });
  it("leave no trace on a line of their own", () => {
    expect(html("a\n\n<br>\n\nb")).toBe("<p>a</p>\n<p>b</p>");
  });
  it("are looked for before the text is read again for them", () => {
    expect(hasInlineHtml("a<br>b") && hasInlineHtml("x<sup>2</sup>")).toBe(true);
    expect(hasInlineHtml("a < b, <sup> only") || hasInlineHtml("plain")).toBe(false);
  });
});
