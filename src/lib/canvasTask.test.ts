import { describe, expect, it } from "vitest";
import { asksUpTo, baseOf, countsOf, pageAsk, spokenIn, type CanvasTask, type CanvasVersion } from "./canvasTask";

const v = (html: string, more: Partial<CanvasVersion> = {}): CanvasVersion => ({ html, note: "", ...more });

describe("a version's own beginnings", () => {
  const vs = [
    v("a\nb", { kind: "first" }),
    v("a\nc", { kind: "edit", ask: "b to c", from: 0 }),
    v("a\nc\nd", { kind: "hand", from: 1 }),
    v("a\nb\ne", { kind: "edit", ask: "an  e\nbelow", from: 0 }),
  ];
  it("is the version it was made from, and the one before it where nothing is said", () => {
    expect(baseOf(vs, 3)).toBe(0);
    expect(baseOf([v("a"), v("b")], 1)).toBe(0);
    // Something a file from elsewhere could say.
    expect(baseOf([v("a"), v("b", { from: 5 })], 1)).toBe(0);
  });
  it("counts what changed from there", () => {
    expect(countsOf(vs, 0)).toBeNull();
    expect(countsOf(vs, 1)).toEqual({ added: 1, removed: 1 });
    expect(countsOf(vs, 3)).toEqual({ added: 1, removed: 0 });
  });
  it("what was asked before leaves out what this version has nothing of", () => {
    expect(asksUpTo(vs, 2)).toEqual(["b to c"]);
    expect(asksUpTo(vs, 3)).toEqual(["an e below"]);
    expect(asksUpTo(vs, 0)).toEqual([]);
  });
  it("what was said of a plan is part of what was asked", () => {
    expect(asksUpTo([v("a"), v("b", { kind: "edit", ask: "darker", said: ["but not black"] })], 1)).toEqual(["darker / but not black"]);
  });
});

describe("the language a change is spoken of in", () => {
  it("is the user's, whatever the window is in", () => {
    expect(spokenIn("把 hero 改成 dark mode", "en")).toBe("zh");
    expect(spokenIn("make the title shorter", "zh")).toBe("en");
    expect(spokenIn("見出しを短くして", "zh")).toBe("en");
  });
  it("is the window's where the words say nothing", () => {
    expect(spokenIn("#1a1a1a", "zh")).toBe("zh");
    expect(spokenIn("48px", "zh")).toBe("zh");
  });
});

describe("what the model is asked with", () => {
  const task: CanvasTask = { kind: "edit", from: 1, ask: "更大", picked: [{ name: "h1", html: "<h1>x</h1>" }], talk: [], stage: "planning", draft: "" };
  it("is the version the change is about, with what was asked of it before", () => {
    const ask = pageAsk(task, [v("one"), v("two", { kind: "edit", ask: "two", from: 0 }), v("three")], "en");
    expect(ask).toMatchObject({ lang: "zh", page: "two", kind: "edit", ask: "更大", picked: ["<h1>x</h1>"], before: ["two"] });
  });
  it("errors are in the browser's English: a fix goes by the window", () => {
    expect(pageAsk({ ...task, kind: "fix", ask: "TypeError: x is null" }, [v("one"), v("two")], "zh").lang).toBe("zh");
  });
});
