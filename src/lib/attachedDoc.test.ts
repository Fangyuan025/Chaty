import { describe, expect, it } from "vitest";
import { docPart, docRoom, fitDoc, fitPages, fitText, keepDoc, keptDoc, linksIn } from "./attachedDoc";
import { calibrate, contextLimit, rawTokens, resetCalibration } from "./ctxBudget";
import type { Attachment } from "./ipc";

const doc = (text: string, more: Partial<Attachment> = {}): Attachment => ({ name: "a.pdf", kind: "pdf", text, chars: text.length, truncated: false, ...more });

describe("a document in a chat", () => {
  it("goes whole where the window can take it", () => {
    const text = "A clause of the contract, and its terms.\n".repeat(1500);
    expect(text.length).toBeGreaterThan(60000);
    expect(fitDoc(doc(text), 65536)).toBe(text);
    expect(docPart(doc(text), 65536, "Here: ", false)).toBe("Here: " + text);
  });

  it("is cut to the window, at the end of a line, and says so", () => {
    const text = Array.from({ length: 4000 }, (_, i) => `第${i}条 甲方应当在约定的时间内完成交付。`).join("\n");
    const got = fitDoc(doc(text), 8192);
    expect(text.startsWith(got)).toBe(true);
    expect(got).toMatch(/。$/);
    expect(rawTokens(got) * 0.75).toBeLessThanOrEqual(docRoom(8192) + 1);
    expect(docPart(doc(text), 8192, "", true)).toContain(`文件共 ${text.length} 字,以上只是前 ${got.length} 字`);
    // Read only up to a point: said, though all that was read fits.
    expect(docPart(doc("short", { chars: 900000, truncated: true }), 8192, "", false)).toContain("has 900000 characters");
  });

  it("is cut at the same place on every turn", () => {
    const text = "word and another word here ".repeat(9000);
    const before = fitDoc(doc(text), 16384);
    calibrate(1000, 2500);
    expect(fitDoc(doc(text), 16384)).toBe(before);
    resetCalibration();
  });

  it("leaves the conversation its room at any window", () => {
    for (const n of [2048, 4096, 8192, 32768, 262144]) expect(docRoom(n)).toBeLessThan(contextLimit(n) * 0.61);
    expect(docRoom(0)).toBe(docRoom(8192));
    expect(fitPages(doc("", { images: Array(24).fill("p") }), 8192)).toHaveLength(2);
    expect(fitPages(doc("", { images: Array(24).fill("p") }), 131072)).toHaveLength(24);
  });

  it("does not split a character", () => {
    expect(fitText("😀😀😀😀", 5)).toBe("😀😀");
  });

  it("is kept with its conversation without its pictures", () => {
    const kept = keptDoc(keepDoc(doc("text", { images: ["/x.png"], path: "/a.pdf" })))!;
    expect(kept).toEqual(doc("text"));
    expect(keepDoc(doc("", { kind: "vision", path: "/x.png" }))).toBe("");
    expect(keptDoc("")).toBeNull();
    expect(keptDoc("{broken")).toBeNull();
  });
});

describe("links in a question", () => {
  it("are read without the sentence around them", () => {
    expect(linksIn("看看 https://a.com/x。还有(https://b.org/y_(z)).")).toEqual(["https://a.com/x", "https://b.org/y_(z)"]);
    expect(linksIn("See https://a.com/p?q=1, then https://a.com/p?q=1!")).toEqual(["https://a.com/p?q=1"]);
    expect(linksIn("[here](https://a.com/doc)")).toEqual(["https://a.com/doc"]);
    expect(linksIn("no links, https://")).toEqual([]);
  });
});
