import { describe, expect, test } from "vitest";
import { diffLines, foldUnchanged } from "./diff";

describe("foldUnchanged", () => {
  const lines = (n: number, tag = "l") => Array.from({ length: n }, (_, i) => `${tag}${i}`);
  test("a long unchanged stretch between two changes is one gap, three lines kept on each side", () => {
    const a = lines(60);
    const b = [...a];
    b[5] = "x";
    b[50] = "y";
    const rows = foldUnchanged(diffLines(a.join("\n"), b.join("\n")).rows);
    const gap = rows.find((r) => r.kind === "gap");
    expect(rows.filter((r) => r.kind === "gap")).toHaveLength(1);
    expect(gap?.kind === "gap" && gap.rows.map((r) => r.text)).toEqual(a.slice(9, 47));
    // Nothing is lost: opened out, it is the diff as it was.
    expect(rows.flatMap((r) => (r.kind === "gap" ? r.rows : [r]))).toEqual(diffLines(a.join("\n"), b.join("\n")).rows);
  });
  test("a short stretch stays", () => {
    const a = lines(20);
    const b = [...a];
    b[4] = "x";
    b[12] = "y";
    expect(foldUnchanged(diffLines(a.join("\n"), b.join("\n")).rows).some((r) => r.kind === "gap")).toBe(false);
  });
  test("a new file's closing newline is not a line more", () => {
    const d = diffLines("", "a\nb\n");
    expect(d.rows.map((r) => r.text)).toEqual(["a", "b"]);
    expect(d.added).toBe(2);
    expect(diffLines("a\nb\n", "").removed).toBe(2);
    // An empty line that is the whole of it is one.
    expect(diffLines("", "\n").added).toBe(1);
  });
});
