import { describe, expect, it } from "vitest";
import { closesTalk } from "./closing";

describe("a message that only closes the talk", () => {
  it("is one of thanks, an end and praise", () => {
    for (const text of [
      "谢谢,就这样。", "谢谢", "好的,谢谢你!", "太棒了,辛苦了", "很好,先这样吧", "没别的了,谢谢", "多谢🙏", "不用了,谢谢", "完美!谢谢啦~",
      "Thanks!", "Perfect, thanks a lot", "Great work. That's all for now.", "thank you so much", "Looks good, that’s it", "ok thanks",
    ]) expect(closesTalk(text), text).toBe(true);
  });
  it("is not one that asks for something, or only agrees", () => {
    for (const text of [
      "好的", "行", "可以", "OK", "Great", "继续", "谢谢,再把标题改大一点", "谢谢。为什么要这样写?", "谢谢 README 也更新一下", "就这样改", "这样可以吗", "不用了,删掉它",
      "Thanks, now add tests", "Thanks. Can you also run it?", "that's all wrong", "", "🙏",
    ]) expect(closesTalk(text), text).toBe(false);
  });
  it("is a yes where the last answer asked", () => {
    const asked = "改好了。\n\n要我顺便把测试也补上吗?";
    expect(closesTalk("好的,谢谢", asked)).toBe(false);
    expect(closesTalk("Thanks!", "Done. Shall I commit it?")).toBe(false);
    expect(closesTalk("不用了,谢谢", asked)).toBe(true);
    expect(closesTalk("谢谢,就这样。", asked)).toBe(true);
    expect(closesTalk("好的,谢谢", "改好了。")).toBe(true);
  });
});
