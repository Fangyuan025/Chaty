import { describe, expect, it } from "vitest";
import { SUGGESTIONS, SUGGEST_KIND_KEY, drawSuggestions } from "./suggestions";
import { T } from "./i18n";

describe("welcome suggestions", () => {
  it("draws four of different kinds, the same for the same seed", () => {
    const a = drawSuggestions(4, 7);
    expect(a).toHaveLength(4);
    expect(new Set(a.map((s) => s.kind)).size).toBe(4);
    expect(drawSuggestions(4, 7)).toEqual(a);
  });

  it("draws others than those on screen when asked again", () => {
    for (let seed = 1; seed < 40; seed++) {
      const shown = drawSuggestions(4, seed);
      const next = drawSuggestions(4, seed + 1000, shown);
      for (const s of next) expect(shown).not.toContain(s);
    }
  });

  it("says every one in every language, and names every kind", () => {
    for (const s of SUGGESTIONS) {
      expect(s.zh.trim() && s.en.trim() && s.pt.trim()).toBeTruthy();
    }
    for (const key of Object.values(SUGGEST_KIND_KEY)) expect(T[key]).toBeTruthy();
  });
});
