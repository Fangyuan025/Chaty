/** A picture whose file is gone must not end the conversation it is in: macOS
 *  empties its temp folder as it restarts, screenshots were kept there, and
 *  every message after was answered with "cannot read the picture". */
import { afterEach, describe, expect, it } from "vitest";

const g = globalThis as Record<string, unknown>;
g.window = globalThis;
const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");
const { failedOnPictures, withoutGonePictures } = await import("./gonePictures");

const there = (...have: string[]) => {
  const asked: string[][] = [];
  mockIPC((cmd, args) => {
    if (cmd !== "missing_pictures") return null;
    const { paths } = args as { paths: string[] };
    asked.push(paths);
    return paths.filter((p) => !have.includes(p));
  });
  return asked;
};

describe("pictures whose files are gone", () => {
  afterEach(() => clearMocks());

  it("are left out, and the message says so", async () => {
    const asked = there("/b.png");
    const msgs = [
      { role: "user", content: "看", images: ["/a.png", "/b.png", "/c.png"] },
      { role: "assistant", content: "好。" },
      { role: "user", content: "再看", images: ["/b.png"] },
    ];
    const out = await withoutGonePictures(msgs, true);
    expect(asked).toEqual([["/a.png", "/b.png", "/c.png"]]);
    expect(out[0].images).toEqual(["/b.png"]);
    expect(out[0].content).toContain("2 张图片文件已不在");
    expect(out[1]).toBe(msgs[1]);
    expect(out[2]).toBe(msgs[2]);
    expect(msgs[0].images).toHaveLength(3);
    // Sent as it was, the next turn's prompt begins the same.
    const again = await withoutGonePictures([{ ...out[0], images: msgs[0].images }], true);
    expect(again[0].content).toBe(out[0].content);
  });

  it("costs nothing where all are there, there are none, or it cannot be told", async () => {
    const asked = there("/a.png");
    const none = [{ content: "hi" }];
    expect(await withoutGonePictures(none, false)).toBe(none);
    expect(asked).toEqual([]);
    const all = [{ content: "hi", images: ["/a.png"] }];
    expect(await withoutGonePictures(all, false)).toBe(all);
    mockIPC(() => { throw new Error("unknown command"); });
    expect(await withoutGonePictures(all, false)).toBe(all);
  });

  it("an engine's refusal of a file is known in each one's words", () => {
    for (const e of [
      "无法读取图片 /T/chaty-browser-shot-1-t0.png: Bitmap creation returned null",
      "无法读取图片 /a.png:文件已不在",
      "failed to read image /a.png: the file is no longer there",
      "Unable to load image from URL: /a.png.",
      "cannot read image /a.png",
      "图文预填充失败:Eval failed with code: 1",
    ]) expect(failedOnPictures(new Error(e))).toBe(true);
    expect(failedOnPictures("无法加载模型")).toBe(false);
  });
});
