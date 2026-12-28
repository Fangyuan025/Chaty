import { describe, expect, test } from "vitest";
import { asksAboutThePast, jitHintFor, missingArgLadder, type HintKey } from "./jitHints";

describe("jitHintFor", () => {
  test("first browser_* result gets the hint once per turn", () => {
    const shown = new Set<HintKey>();
    const h1 = jitHintFor("browser_navigate", "…page text…", "zh", shown);
    expect(h1).toContain("[浏览器提示]");
    expect(jitHintFor("browser_click", "…", "zh", shown)).toBe("");
    // next turn: fresh set → re-arms
    expect(jitHintFor("browser_read", "…", "en", new Set())).toContain("[Browser hint]");
  });

  test("looking anywhere but the record, for a question about the record", () => {
    const shown = new Set<HintKey>();
    // Not that kind of question: no hint, however much it searches.
    expect(jitHintFor("search_code", "…", "zh", shown, "", false)).toBe("");
    const h = jitHintFor("search_code", "…", "zh", shown, "", true);
    expect(h).toContain("[记录提示]");
    expect(h).toContain("search_history");
    // Once per turn, and not for tools that aren't looking elsewhere.
    expect(jitHintFor("search_files", "…", "zh", shown, "", true)).toBe("");
    expect(jitHintFor("read_file", "…", "zh", new Set(), "", true)).toBe("");
    expect(jitHintFor("web_search", "…", "en", new Set(), "", true)).toContain("[Record hint]");
  });

  test("what counts as asking about the past", () => {
    for (const s of [
      "上次我们定的延迟是多少",
      "之前说过的方案",
      "这个会话早先定过 tooltip 的悬停延迟",
      "earlier we decided on 300ms",
      "what did you say last time",
    ]) {
      expect(asksAboutThePast(s)).toBe(true);
    }
    // Ordinary coding requests must not trip it — "before" is a common word.
    for (const s of [
      "把 loading 放在渲染之前",
      "提交之前先跑一遍测试",
      "run the tests before committing",
      "重构网络层",
    ]) {
      expect(asksAboutThePast(s)).toBe(false);
    }
  });

  test("edit failure triggers the recovery hint, success does not", () => {
    const shown = new Set<HintKey>();
    expect(jitHintFor("edit_file", "已编辑 src/x.rs(替换 1 处)", "zh", shown)).toBe("");
    const h = jitHintFor("edit_file", "未找到 old_string(需与文件内容逐字匹配)", "zh", shown);
    expect(h).toContain("[编辑提示]");
    expect(jitHintFor("multi_edit", "old_string not found", "en", new Set())).toContain("[Edit hint]");
    // Not unique: copied right; its own report says what to do.
    expect(jitHintFor("edit_file", "old_string is not unique (3 matches)", "en", new Set())).toBe("");
  });

  test("hints stay bounded and single-language", () => {
    for (const lang of ["zh", "en"] as const) {
      const h = jitHintFor("browser_navigate", "", lang, new Set());
      expect(h.length).toBeLessThanOrEqual(1100);
      if (lang === "en") expect(h).not.toMatch(/[一-鿿]/);
    }
  });

  test("a program that needs a terminal teaches running it as written, once", () => {
    const shown = new Set<HintKey>();
    const failed = "Traceback (most recent call last):\n  File \"menu.py\", line 13\ntermios.error: (25, 'Inappropriate ioctl for device')\n[exit 1]";
    const h = jitHintFor("bash", failed, "zh", shown);
    expect(h).toContain("[交互提示]");
    expect(h).toContain("bg_input");
    expect(jitHintFor("bash", "EOFError: EOF when reading a line", "zh", shown)).toBe("");
    expect(jitHintFor("bash", "the input device is not a TTY", "en", new Set())).toContain("[Interactive hint]");
    expect(jitHintFor("bash", "hello\n[exit 0]", "en", new Set())).toBe("");
    // Answers piped in, and the questions still in the output of a failed run.
    const npm = "Press ^C at any time to quit.\npackage name: (demo) version: (1.0.0) \n[exit 1]";
    expect(jitHintFor("bash", npm, "zh", new Set(), "printf 'demo-app\\n\\n' | npm init")).toContain("[交互提示]");
    expect(jitHintFor("bash", npm, "zh", new Set(), "npm init")).toBe("");
    expect(jitHintFor("bash", "package name: (demo)\n[exit 0]", "zh", new Set(), "printf 'x' | npm init")).toBe("");
    expect(jitHintFor("bash", "grep: nothing\n[exit 1]", "zh", new Set(), "cat a || cat b")).toBe("");
  });

  test("non-matching tools yield nothing", () => {
    expect(jitHintFor("bash", "[exit 1]", "zh", new Set())).toBe("");
    expect(jitHintFor("read_file", "…", "en", new Set())).toBe("");
  });

  test("a local server URL in bash output triggers the webapp-flow hint once", () => {
    const shown = new Set<HintKey>();
    const banner = "VITE ready in 300ms\n➜ Local: http://localhost:5173/\n[已自动转入后台 #3]";
    const h = jitHintFor("bash", banner, "zh", shown);
    expect(h).toContain("[Webapp 提示]");
    expect(h).toContain("bash_bg");
    // Once per turn, across the whole bash family.
    expect(jitHintFor("bg_output", "#3 running… http://localhost:5173/", "zh", shown)).toBe("");
    expect(jitHintFor("bash_bg", "listening on http://127.0.0.1:8000", "en", new Set())).toContain(
      "[Webapp hint]",
    );
  });

  test("bash output without a local URL does not trigger the webapp hint", () => {
    expect(jitHintFor("bash", "compiled 12 files, done\n[exit 0]", "zh", new Set())).toBe("");
    expect(jitHintFor("bash", "fetched https://registry.npmjs.org/react", "en", new Set())).toBe("");
  });

  test("anchored read_file appends the edit_lines bridge once", () => {
    const shown = new Set<Parameters<typeof jitHintFor>[3] extends Set<infer K> ? K : never>();
    const anchored = '1:gaj→"""HTML utilities."""\n2:ddg→\n3:vua→import html';
    const h = jitHintFor("read_file", anchored, "en", shown);
    expect(h).toContain("edit_lines");
    expect(h).toContain('"anchor"');
    expect(jitHintFor("read_file", anchored, "en", shown)).toBe("");
    // Plain (non-anchored) reads stay hint-free.
    expect(jitHintFor("read_file", "import html\nimport json", "en", new Set())).toBe("");
  });

  test("understand_repo appends the concrete-arguments nudge once", () => {
    const shown = new Set<Parameters<typeof jitHintFor>[3] extends Set<infer K> ? K : never>();
    const h = jitHintFor("understand_repo", "[directory, top 2 levels]…", "en", shown);
    expect(h).toContain('search_code {"query"');
    expect(h).not.toMatch(/[一-鿿]/);
    expect(jitHintFor("understand_repo", "…", "en", shown)).toBe("");
  });

  test("an empty workspace gets no nudge to search files that are not there", () => {
    const shown = new Set<Parameters<typeof jitHintFor>[3] extends Set<infer K> ? K : never>();
    expect(jitHintFor("understand_repo", "\n[工作区是空的] 还没有任何文件", "zh", shown)).toBe("");
    expect(jitHintFor("understand_repo", "\n[the workspace is empty] there are no files yet", "en", new Set())).toBe("");
  });
});

describe("missingArgLadder", () => {
  test("says of a value opened right that it was not closed", () => {
    const said = missingArgLadder("browser_click", "text", '{"text":"Submit"}', 1, "en", "<parameter=text>");
    expect(said).toContain("not closed with </parameter>");
    expect(said).not.toContain("is not how an argument is written");
    expect(missingArgLadder("browser_click", "text", '{"text":"Submit"}', 1, "zh", "<text: 开始>")).toContain("不是参数的写法");
  });
  const at = (n: number, lang: "zh" | "en" = "zh") =>
    missingArgLadder("search_code", "query", '{"query":"where login auth is handled"}', n, lang);

  test("every rung adds NEW information — three distinct texts", () => {
    const [a, b, c] = [at(1), at(2), at(3)];
    expect(new Set([a, b, c]).size).toBe(3);
    // 1: fill the argument, with the example
    expect(a).toContain('{"query":"where login auth is handled"}');
    // 2: break the tool fixation — concrete ALTERNATIVE actions
    expect(b).toContain("list_dir");
    expect(b).toContain("read_file");
    expect(b).toContain("grep");
    // 3: the tool is off the table
    expect(c).toContain("停用");
    expect(c).not.toContain("重发");
  });

  test("rung 4 keeps the disable framing", () => {
    expect(at(4)).toContain("停用");
    expect(at(4)).toContain("4");
  });

  test("single-language per lang", () => {
    expect(at(2, "en")).not.toMatch(/[一-鿿]/);
    expect(at(3, "en")).toContain("temporarily disabled");
    expect(at(2, "zh")).not.toMatch(/Stop using/);
  });
});
