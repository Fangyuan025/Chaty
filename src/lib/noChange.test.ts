import { describe, expect, it } from "vitest";
import { noChangeAsked } from "./noChange";

describe("a message that says nothing is to be changed", () => {
  it("is heard, in its own words", () => {
    for (const [text, said] of [
      ["src/tides.js 里的 sort 为什么是 b 在前 a 在后?不用改,解释一下就行。", "不用改"],
      ["这段逻辑对吗?先别改代码,说说你的看法", "先别改代码"],
      ["说说怎么修复这个 bug,先不要动代码。", "先不要动代码"],
      ["帮我看看这个报错。不要改任何文件!", "不要改任何文件"],
      ["代码不用动,讲讲它怎么跑起来的", "代码不用动"],
      ["怎么优化这个函数?别改", "别改"],
      ["Why does the sort in src/tides.js have b before a? No change needed, just explain.", "No change needed"],
      ["How would you fix the failing test? Don't change anything yet.", "Don't change anything yet"],
      ["Explain what main.ts does — do not edit any files", "do not edit any files"],
      ["Review this module but don’t touch the code", "but don't touch the code"],
    ]) expect(noChangeAsked(text), text).toBe(said);
  });
  it("is not read into one that limits a change, or asks for one", () => {
    for (const text of [
      "把 config.json 里的 port 改成 8080,其它内容保持不变。",
      "把 port 改成 8080,不要改其它内容。",
      "给 parse 加上重试,README 不用改",
      "写个测试,不要改代码",
      "修复这个 bug,别改测试文件",
      "这个项目是做什么的?",
      "为什么改了配置不生效?",
      "Rename fmtTime to formatTime, but don't change the tests.",
      "Fix the bug. Don't change anything else.",
      "Add a test for tidesOn, don't change the code.",
      "Speed this up without changing the code's behaviour.",
      "Make the header sticky; the footer is fine, don't change it.",
      "There are no changes in the output after my edit, why?",
    ]) expect(noChangeAsked(text), text).toBeNull();
  });
});
