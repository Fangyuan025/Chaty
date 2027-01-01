import { describe, expect, it } from "vitest";
import { applyEdits, applyOne, changePage, editsOf, findSpot, halvesOf, nearest, pageIn, planIn, planMessages, readEdits, repeatsIn, writeMessages, type GenOut, type PageAsk } from "./canvasEdit";
import { buildScanView } from "./canvasStream";

const PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<style>
  :root { --bg: #faf6ef; }
  h1 { color: #222; }
</style>
</head>
<body>
  <nav>
    <a href="#menu">菜单</a>
  </nav>
  <h1>清晨的第一杯</h1>
  <p>每天现烘，手工冲煮。</p>
  <button onclick="go()">预订</button>
  <script>
    function go() { alert('好的'); }
  </script>
</body>
</html>`;
const block = (a: string, b: string) => `<<<<<<< SEARCH\n${a}\n=======\n${b}${b ? "\n" : ""}>>>>>>> REPLACE\n`;
const put = (raw: string) => applyEdits(PAGE, editsOf(raw, true));

describe("the blocks of a reply", () => {
  it("takes something out where the second half is empty", () => {
    const raw = block("  <p>每天现烘，手工冲煮。</p>", "") + block("  <h1>清晨的第一杯</h1>", "  <h1>夜里的一杯</h1>");
    expect(editsOf(raw, true)).toHaveLength(2);
    const r = put(raw);
    expect(r.missed).toEqual([]);
    expect(r.html).not.toContain("每天现烘");
    expect(r.html).toContain("夜里的一杯");
    expect(r.html).toContain("</h1>\n  <button");
  });
  it("ends a block that was not closed where the next begins, or the reply does", () => {
    const raw = "<<<<<<< SEARCH\n<h1>A</h1>\n=======\n<h1>B</h1>\n<<<<<<< SEARCH\n<p>C</p>\n=======\n<p>D</p>";
    expect(editsOf(raw, true)).toEqual([
      { search: "<h1>A</h1>", replace: "<h1>B</h1>" },
      { search: "<p>C</p>", replace: "<p>D</p>" },
    ]);
  });
  it("is not a change where it was cut off in the middle", () => {
    expect(editsOf("<<<<<<< SEARCH\n<p>C</p>\n=======\n<p>D", false)).toEqual([]);
  });
  it("reads the marks other tools use, and sides in fences of their own", () => {
    expect(editsOf("------- SEARCH\nx = 1\n=======\nx = 2\n+++++++ REPLACE", true)).toEqual([{ search: "x = 1", replace: "x = 2" }]);
    expect(editsOf("<<<<<<< SEARCH\n```html\n<b>1</b>\n```\n=======\n```html\n<b>2</b>\n```\n>>>>>>> REPLACE", true)).toEqual([{ search: "<b>1</b>", replace: "<b>2</b>" }]);
  });
  it("knows one with no second half, and does not take the next into it", () => {
    const raw = `<<<<<<< SEARCH\n  <h1>清晨的第一杯</h1>\n>>>>>>> REPLACE\n<<<<<<< SEARCH\n  <nav>\n  <form id="book"></form>\n>>>>>>> REPLACE\n${block("  <p>每天现烘，手工冲煮。</p>", "  <p>灯亮着。</p>")}`;
    expect(editsOf(raw, true)).toEqual([{ search: "  <p>每天现烘，手工冲煮。</p>", replace: "  <p>灯亮着。</p>" }]);
    // The first only copies the page.
    expect(halvesOf(raw, true, PAGE)).toEqual(['  <nav>\n  <form id="book"></form>']);
    const open = "<<<<<<< SEARCH\n  <form>";
    expect(halvesOf(open, true, PAGE)).toEqual(["  <form>"]);
    expect(halvesOf(open, false, PAGE)).toEqual([]);
  });
  it("takes the last of two second halves", () => {
    const raw = "<<<<<<< SEARCH\n  <h1>清晨的第一杯</h1>\n=======\n  <h1>一</h1>\n=======\n  <h1>二</h1>\n>>>>>>> REPLACE\n";
    expect(editsOf(raw, true)).toEqual([{ search: "  <h1>清晨的第一杯</h1>", replace: "  <h1>二</h1>" }]);
    expect(editsOf(raw.replace("  <h1>二</h1>\n", ""), true)[0].replace).toBe("  <h1>一</h1>");
  });
  it("reads the same in whatever pieces it comes", () => {
    const raw = `说明一句。\n${block("  <h1>清晨的第一杯</h1>", "  <h1>夜里的一杯</h1>")}${block("  <p>每天现烘，手工冲煮。</p>", "")}`;
    let seen = 0;
    for (let n = 1; n <= raw.length; n++) {
      const { done } = readEdits(raw.slice(0, n));
      expect(done.length).toBeGreaterThanOrEqual(seen);
      seen = done.length;
    }
    expect(seen).toBe(2);
  });
});

describe("where a block goes", () => {
  it("goes in as it is written, whatever it has in it", () => {
    const r = put(block("    function go() { alert('好的'); }", "    function go() { alert('$' + 12 + \" $& $$ $' $`\"); }"));
    expect(r.html).toContain("alert('$' + 12 + \" $& $$ $' $`\");");
    expect(r.html.length).toBeLessThan(PAGE.length + 60);
  });
  it("is found with other indentation, and put in with the page's", () => {
    const r = put(block('<nav>\n  <a href="#menu">菜单</a>\n</nav>', '<nav>\n  <a href="#menu">菜单</a>\n  <a href="#visit">到店</a>\n</nav>'));
    expect(r.missed).toEqual([]);
    expect(r.html).toContain('    <a href="#menu">菜单</a>\n    <a href="#visit">到店</a>\n  </nav>');
  });
  it("is found with trailing spaces, blank lines and straightened quotes", () => {
    expect(findSpot("a\n  <p>“好”</p>  \n\nb", '  <p>"好"</p>\n b')).not.toBeNull();
    expect(applyOne("x\r\n<b>1</b>\r\ny", { search: "<b>1</b>\ny", replace: "<b>2</b>\ny" })).toBe("x\r\n<b>2</b>\ny");
  });
  it("is found as a part of a line", () => {
    expect(applyOne('<a  class="x"   href="#">go</a>', { search: '<a class="x" href="#">', replace: '<a href="#">' })).toBe('<a href="#">go</a>');
  });
  it("leaves the others standing where one is not found", () => {
    const r = put(block("  <h1>没有这行</h1>", "  <h1>x</h1>") + block("  <p>每天现烘，手工冲煮。</p>", "  <p>新的。</p>"));
    expect(r.done).toBe(1);
    expect(r.missed).toHaveLength(1);
    expect(r.html).toContain("新的。");
  });
  it("counts one written twice as in", () => {
    const b = block("  <h1>清晨的第一杯</h1>", "  <h1>夜里的第一杯咖啡</h1>");
    expect(put(b + b).missed).toEqual([]);
  });
  it("takes in the page's next lines where the block went on with them", () => {
    // A line copied, the whole section written.
    const nav = put(block("  <nav>", '  <nav>\n    <a href="#menu">菜单</a>\n    <a href="#book">预约</a>\n  </nav>')).html;
    expect(nav).toBe(PAGE.replace("</a>\n  </nav>", '</a>\n    <a href="#book">预约</a>\n  </nav>'));
    // A rule begun and ended in the second half, begun only in the first.
    const css = ".a {\n  color: red;\n  margin: 0;\n}\n.b {\n  margin: 0;\n}";
    expect(applyOne(css, { search: ".a {\n  color: red;", replace: ".a {\n  color: blue;\n  margin: 0;\n}" })).toBe(css.replace("red", "blue"));
    // Written once more, it is not put in twice.
    const more = { search: "  <h1>清晨的第一杯</h1>", replace: "  <h1>清晨的第一杯</h1>\n  <h2>还有傍晚的</h2>" };
    const once = applyOne(PAGE, more)!;
    expect(applyOne(once, more)).toBe(once);
  });
  it("leaves what is new and looks like the next lines", () => {
    const list = '<ul>\n  <li class="c">\n    <h3>甲乙</h3>\n  </li>\n  <li class="c">\n    <h3>丙丁</h3>\n  </li>\n</ul>';
    const e = { search: "    <h3>甲乙</h3>", replace: '    <h3>甲乙</h3>\n  </li>\n  <li class="c">\n    <h3>新的</h3>' };
    expect(applyOne(list, e)).toBe(list.replace("    <h3>甲乙</h3>", e.replace));
    // An end tag that was missing is not taken for the page's next one.
    const open = "<div>\n  <div>\n    <p>一段话</p>\n</div>";
    expect(applyOne(open, { search: "    <p>一段话</p>", replace: "    <p>一段话</p>\n</div>" })).toBe("<div>\n  <div>\n    <p>一段话</p>\n</div>\n</div>");
  });
  it("counts the changes that are made over again", () => {
    const a = block("  <h1>清晨的第一杯</h1>", "  <h1>夜里的第一杯酒</h1>");
    const b = block("  <nav>", '  <nav>\n    <a href="#book">预约座位</a>');
    expect(repeatsIn(PAGE, a + b)).toBe(0);
    expect(repeatsIn(PAGE, a + b + a + b)).toBe(2);
    // Copies of the page are no change, and none made again.
    expect(repeatsIn(PAGE, block("  <nav>", "  <nav>") + block("  <nav>", "  <nav>") + a)).toBe(0);
  });
  it("goes in by what it changes where its copy of the page has lines left out", () => {
    const was = "<body>\n  <nav>\n    <a href=\"#menu\">菜单</a>\n  </nav>\n  <p>每天现烘，手工冲煮。</p>\n  <button onclick=\"go()\">预订</button>";
    const now = was.replace("</p>", "</p>\n  <form id=\"book\"></form>").replace("菜单", "今日菜单");
    const html = applyOne(PAGE, { search: was, replace: now })!;
    expect(html).toBe(PAGE.replace("菜单", "今日菜单").replace("煮。</p>", "煮。</p>\n  <form id=\"book\"></form>"));
    // Over again it is in already, and where a part has no place nothing goes in.
    expect(applyOne(html, { search: was, replace: now }) ?? html).toBe(html);
    expect(applyOne(PAGE, { search: `${was}\n  <p>没有的一行</p>`, replace: now.replace("今日菜单", "菜单") })).toBeNull();
  });
  it("does not guess where what it changes could stand in two places", () => {
    const two = "<ul>\n  <li>茶水</li>\n  <li>点心</li>\n</ul>\n<hr>\n<ul>\n  <li>茶水</li>\n  <li>点心</li>\n</ul>";
    expect(applyOne(two, { search: "<b>x</b>\n  <li>茶水</li>", replace: "<b>x</b>\n  <li>茶水</li>\n  <li>汤面</li>" })).toBeNull();
  });
  it("finds the page's own lines for what was copied wrong", () => {
    expect(nearest(PAGE, "<h1 class='hero'>清晨第一杯</h1>")).toContain("清晨的第一杯");
  });
});

describe("a page written whole", () => {
  it("is whole with its end, and not without", () => {
    expect(pageIn("好的\n```html\n" + PAGE + "\n```\n完成")?.html).toBe(PAGE);
    expect(pageIn("```html\n" + PAGE.slice(0, 300))?.whole).toBe(false);
    expect(pageIn("```html\n" + PAGE.replace("\n</html>", ""))?.whole).toBe(true);
    expect(pageIn("```html\n" + PAGE.replace("\n</html>", ""), false)?.whole).toBe(false);
  });
  it("is not whole where it leaves parts out", () => {
    expect(pageIn(PAGE.replace("<nav>", "<!-- 其余部分保持不变 -->"))?.whole).toBe(false);
    expect(pageIn(PAGE.replace("h1 {", "/* ... rest of the styles unchanged */ h1 {"))?.whole).toBe(false);
    expect(pageIn(PAGE.replace("<nav>", "<!-- other pages here? -->"))?.whole).toBe(true);
  });
});

describe("what is drawn is what is done", () => {
  it("has the page of the live view end as the page that is kept", () => {
    const raws = [
      block("  <h1>清晨的第一杯</h1>", "  <h1>价格 $& 和 $'</h1>") + block("<p>每天现烘，手工冲煮。</p>", "<p>新的</p>"),
      block('<nav>\n  <a href="#menu">菜单</a>\n</nav>', "") + block("  h1 { color: #222; }", "  h1 { color: #fff; }"),
      "```html\n" + PAGE.replace("预订", "订位") + "\n```",
    ];
    for (const raw of raws) {
      const page = pageIn(raw);
      const kept = page?.whole ? page.html : put(raw).html;
      const v = buildScanView(PAGE, raw);
      expect(v.text.trim()).toBe(kept);
      const made = v.rows.filter((r) => r.kind === "ctx" || r.kind === "add");
      expect(made.map((r) => r.text).join("\n").trim()).toBe(kept);
      made.forEach((r, i) => expect(r.b).toBe(i));
    }
  });
});

const ask = (more: Partial<PageAsk> = {}): PageAsk => ({ lang: "zh", page: PAGE, kind: "edit", ask: "换成夜里的氛围", ...more });
/** A model that says these, one a request. */
function model(...says: (string | GenOut)[]) {
  const asked: string[][] = [];
  return {
    asked,
    gen: async (m: { role: string; content: string }[], on: (s: string) => void): Promise<GenOut> => {
      asked.push(m.map((x) => x.content));
      const s = says[asked.length - 1] ?? "";
      const out = typeof s === "string" ? { text: s, stop: "eos" } : s;
      on(out.text);
      return out;
    },
  };
}

describe("a change", () => {
  it("is asked for the blocks that did not match once more, with the page's lines", async () => {
    const m = model(block("  <h1>清晨第一杯</h1>", "  <h1>夜里</h1>") + block("  <p>每天现烘，手工冲煮。</p>", "  <p>灯亮着。</p>"), block("  <h1>清晨的第一杯</h1>", "  <h1>夜里</h1>"));
    const steps: string[] = [];
    const r = await changePage(ask(), "patch", 16384, { gen: m.gen, onStep: (s) => steps.push(s) });
    expect(r).toMatchObject({ ok: true, missed: 0, rounds: 2 });
    if (r.ok) expect(r.html).toContain("夜里");
    expect(steps).toEqual(["again"]);
    expect(m.asked[1].slice(-1)[0]).toContain("清晨的第一杯");
  });
  it("keeps what went in and says what did not", async () => {
    const bad = block("  <h1>没有</h1>", "  <h1>x</h1>");
    const r = await changePage(ask(), "patch", 16384, model(bad + block("  <p>每天现烘，手工冲煮。</p>", "  <p>灯亮着。</p>"), bad) as never);
    expect(r).toMatchObject({ ok: true, missed: 1 });
  });
  it("asks for the page whole where no block came, and room is there", async () => {
    const whole = "```html\n" + PAGE.replace("清晨", "夜里") + "\n```";
    const r = await changePage(ask(), "patch", 16384, model("我来帮你改成夜里的氛围。", whole) as never);
    expect(r).toMatchObject({ ok: true, missed: 0 });
    const small = await changePage(ask(), "patch", 1700, model("好的。", whole) as never);
    expect(small).toEqual({ ok: false, why: "nothing" });
  });
  it("does not keep half a page", async () => {
    const r = await changePage(ask(), "rewrite", 16384, model({ text: "```html\n" + PAGE.slice(0, 260), stop: "context" }) as never);
    expect(r).toEqual({ ok: false, why: "cut" });
  });
  it("says so where nothing was changed", async () => {
    const idle = block("  <h1>清晨的第一杯</h1>", "  <h1>清晨的第一杯</h1>");
    const r = await changePage(ask(), "patch", 16384, model(idle, idle, idle) as never);
    expect(r).toEqual({ ok: false, why: "same" });
  });
  it("is asked for again where the blocks only put back what was there", async () => {
    const idle = block("  <h1>清晨的第一杯</h1>", "  <h1>清晨的第一杯</h1>") + "  <h1>夜里</h1>\n  <p>新的一段</p>\n";
    const good = block("  <h1>清晨的第一杯</h1>", "  <h1>夜里</h1>");
    const m = model(idle, good);
    expect(await changePage(ask(), "patch", 16384, m as never)).toMatchObject({ ok: true, missed: 0, rounds: 2 });
    expect(m.asked[1].slice(-1)[0]).toContain("一模一样");
    // No help: the page is written whole.
    const whole = "```html\n" + PAGE.replace("清晨", "夜里") + "\n```";
    expect(await changePage(ask(), "patch", 16384, model(idle, idle, whole) as never)).toMatchObject({ ok: true, rounds: 3 });
    // One of them beside a real change is nothing to ask about.
    expect(await changePage(ask(), "patch", 16384, model(idle + good) as never)).toMatchObject({ ok: true, rounds: 1, missed: 0 });
  });
  it("is asked for the blocks that had no second half, and says so where they stay undone", async () => {
    const half = '<<<<<<< SEARCH\n  <p>每天现烘，手工冲煮。</p>\n  <form id="book"></form>\n>>>>>>> REPLACE\n';
    const real = block("  <h1>清晨的第一杯</h1>", "  <h1>夜里</h1>");
    const m = model(real + half, block("  <p>每天现烘，手工冲煮。</p>", '  <p>每天现烘，手工冲煮。</p>\n  <form id="book"></form>'));
    const r = await changePage(ask(), "patch", 16384, m as never);
    expect(r).toMatchObject({ ok: true, missed: 0, rounds: 2 });
    if (r.ok) expect(r.html).toContain('<form id="book">');
    expect(m.asked[1].slice(-1)[0]).toContain("没有 =======");
    expect(await changePage(ask(), "patch", 16384, model(real + half, half) as never)).toMatchObject({ ok: true, missed: 1 });
    // Nothing else came of it: the page is written whole.
    const whole = "```html\n" + PAGE.replace("清晨", "夜里") + "\n```";
    expect(await changePage(ask(), "patch", 16384, model(half, half, whole) as never)).toMatchObject({ ok: true, missed: 0, rounds: 3 });
  });
  it("says so where the second time brought something else than what was missing", async () => {
    const form = '  <form id="book"><label>姓名</label><input name="guest"></form>';
    const real = block("  <h1>清晨的第一杯</h1>", "  <h1>夜里</h1>");
    const lost = block("  <section>没有这一段</section>", form);
    const link = block('    <a href="#menu">菜单</a>', '    <a href="#menu">菜单</a>\n    <a href="#book">预约</a>');
    expect(await changePage(ask(), "patch", 16384, model(real + lost, link) as never)).toMatchObject({ ok: true, missed: 1 });
    const there = block("  <p>每天现烘，手工冲煮。</p>", `  <p>每天现烘，手工冲煮。</p>\n${form}`);
    expect(await changePage(ask(), "patch", 16384, model(real + lost, there) as never)).toMatchObject({ ok: true, missed: 0 });
  });
  it("ends a model that goes round", async () => {
    const a = block("  <h1>清晨的第一杯</h1>", "  <h1>夜里的第一杯酒</h1>");
    const all = a.repeat(50);
    let asked = 0;
    const r = await changePage(ask(), "patch", 16384, {
      gen: async (_m, on, enough) => {
        let acc = "";
        for (const c of all) {
          acc += c;
          on(acc);
          asked++;
          if (enough?.(acc)) return { text: acc, stop: "stop" };
        }
        return { text: acc, stop: "eos" };
      },
    });
    expect(r).toMatchObject({ ok: true, missed: 0, rounds: 1 });
    expect(asked).toBeLessThan(a.length * 3 + 1);
  });
  it("has a script it broke put right before it is shown", async () => {
    const r = await changePage(
      ask(),
      "patch",
      16384,
      model(block("    function go() { alert('好的'); }", "    function go() { alert('好的'; }"), block("    function go() { alert('好的'; }", "    function go() { alert('好'); }")) as never,
    );
    expect(r).toMatchObject({ ok: true, rounds: 2 });
    if (r.ok) expect(r.html).toContain("alert('好');");
  });
  it("leaves a thought out of it", async () => {
    const r = await changePage(ask(), "patch", 16384, model("<think>先试 " + block("  <h1>清晨的第一杯</h1>", "  <h1>想想</h1>") + "</think>" + block("  <h1>清晨的第一杯</h1>", "  <h1>夜里</h1>")) as never);
    expect(r.ok && r.html.includes("想想")).toBe(false);
    expect(r.ok && r.html.includes("夜里")).toBe(true);
  });
  it("stops where it is stopped", async () => {
    expect(await changePage(ask(), "patch", 16384, { ...model("x"), stopped: () => true })).toEqual({ ok: false, why: "stopped" });
  });
});

describe("what the model is told", () => {
  const talk = [{ role: "assistant" as const, text: "- 背景换成深棕" }];
  it("begins alike for the plan and for the writing, so that the page is read once", () => {
    for (const lang of ["zh", "en"] as const) {
      const a = ask({ lang, talk, suffix: "\n/no_think" });
      const plan = planMessages({ ...a, talk: [] });
      const write = writeMessages(a, "patch");
      expect(write.slice(0, plan.length)).toEqual(plan);
      expect(write[write.length - 1].content).toContain("SEARCH");
      expect(plan[plan.length - 1].content).not.toContain("SEARCH");
    }
  });
  it("has the elements that were picked, and what was asked before", () => {
    const text = planMessages(ask({ picked: ["<h1>清晨的第一杯</h1>"], before: ["标题短一点"] }))[1].content;
    expect(text).toContain("只改它们");
    expect(text).toContain("1. 标题短一点");
  });
  it("takes a plan up to where code begins", () => {
    expect(planIn("- 背景换成深棕\n- 标题改短\n\n```html\n<h1>")).toEqual({ text: "- 背景换成深棕\n- 标题改短", code: true });
    expect(planIn("<think>嗯</think>- 一条")).toEqual({ text: "- 一条", code: false });
  });
});
