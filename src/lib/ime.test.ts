import { describe, expect, it } from "vitest";
import { imeEsc } from "./ime";

const kept = (more: object) => {
  let n = 0;
  imeEsc({ key: "Escape", isComposing: false, keyCode: 27, stopImmediatePropagation: () => void n++, ...more } as unknown as KeyboardEvent);
  return n === 1;
};

describe("an Esc in an input method", () => {
  it("is the input method's", () => {
    expect(kept({ isComposing: true })).toBe(true);
    // WebKit's, once the composition is over.
    expect(kept({ keyCode: 229 })).toBe(true);
  });
  it("is the app's otherwise, as other keys are", () => {
    expect(kept({})).toBe(false);
    expect(kept({ key: "Enter", isComposing: true })).toBe(false);
  });
});
