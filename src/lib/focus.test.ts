import { describe, expect, it } from "vitest";
import { answers } from "./focus";

const enter = (timeStamp: number, more = {}) => ({ repeat: false, isComposing: false, keyCode: 13, timeStamp, ...more });

describe("a key and a question on screen", () => {
  it("answers one that has been there, with the keys at rest", () => {
    expect(answers(enter(5000), 3000, 1000)).toBe(true);
    expect(answers(enter(5000), 3000, -Infinity)).toBe(true);
  });
  it("does not where it came up a moment ago", () => {
    expect(answers(enter(3200), 3000, 1000)).toBe(false);
  });
  it("does not at the end of a line typed on over it", () => {
    expect(answers(enter(9000), 3000, 8850)).toBe(false);
  });
  it("does not where it is the input method's, or a key held down", () => {
    expect(answers(enter(9000, { isComposing: true }), 3000, 1000)).toBe(false);
    expect(answers(enter(9000, { keyCode: 229 }), 3000, 1000)).toBe(false);
    expect(answers(enter(9000, { repeat: true }), 3000, 1000)).toBe(false);
  });
});
