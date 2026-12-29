import { describe, expect, it } from "vitest";
import { prefillPct, readLeft, readLeftShown } from "./prefill";

describe("prompt processing as a percent", () => {
  it("is what was reported, never ahead of it", () => {
    expect(prefillPct(0)).toBe(0);
    expect(prefillPct(0.374)).toBe(37);
    expect(prefillPct(0.379)).toBe(37);
    expect(prefillPct(0.5)).toBe(50);
  });
  it("reaches 100 only when the whole prompt is read", () => {
    expect(prefillPct(0.996)).toBe(99);
    expect(prefillPct(1)).toBe(100);
    expect(prefillPct(512 / 512)).toBe(100);
    expect(prefillPct(0.29 * 100 / 100)).toBe(29);
  });
  it("stays in range on odd input", () => {
    expect(prefillPct(1.2)).toBe(100);
    expect(prefillPct(-0.1)).toBe(0);
    expect(prefillPct(NaN)).toBe(0);
  });
});

describe("the time left of a read", () => {
  const marks = (secs: number, perSec: number, start = 0) => Array.from({ length: secs + 1 }, (_, i) => ({ at: i * 1000, frac: start + i * perSec }));
  it("is told once there is something to go by, and while it is worth telling", () => {
    expect(readLeft([])).toBeNull();
    expect(readLeft(marks(2, 0.01))).toBeNull();
    expect(readLeft(marks(10, 0.01))).toBeCloseTo(90, 0);
    expect(readLeft(marks(10, 0.01, 0.85))).toBeNull();
    // Stalled.
    expect(readLeft(marks(10, 0))).toBeNull();
  });
  it("goes by the last stretch, slower than the first", () => {
    const m = [...marks(10, 0.04), ...Array.from({ length: 10 }, (_, i) => ({ at: (11 + i) * 1000, frac: 0.4 + (i + 1) * 0.01 }))];
    expect(readLeft(m)).toBeCloseTo(50, 0);
  });
  it("does not go up and down", () => {
    expect(readLeftShown(null, 171)).toBe(180);
    expect(readLeftShown(180, 200)).toBe(180);
    expect(readLeftShown(180, 300)).toBe(300);
    expect(readLeftShown(180, 84)).toBe(90);
    expect(readLeftShown(30, 21)).toBe(30);
    expect(readLeftShown(30, 19.5)).toBe(20);
    expect(readLeftShown(20, null)).toBeNull();
  });
});
