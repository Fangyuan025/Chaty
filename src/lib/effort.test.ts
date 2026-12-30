import { describe, expect, test } from "vitest";

import { clampRung, effortLabel, intensityOf, thinkChoices, thinkTabActive } from "./effort";
import { lookup, type TKey } from "./i18n";

const zh = (key: TKey) => lookup(key, "zh");
const en = (key: TKey) => lookup(key, "en");

describe("effortLabel", () => {
  test("gives `high` and `xhigh` names that can be told apart", () => {
    // A four-rung ladder rendered them both as 高, so the top two rungs of
    // Muse Glimmer's ladder were indistinguishable in the menu.
    expect(zh("effortHigh" as TKey)).not.toBe(zh("effortXhigh" as TKey));
    expect(effortLabel("high", zh)).toBe("高");
    expect(effortLabel("xhigh", zh)).toBe("最高");
    expect(effortLabel("high", en)).toBe("High");
    expect(effortLabel("xhigh", en)).toBe("Highest");
  });

  test("names every rung of both ladders in use", () => {
    for (const ladder of [
      ["low", "medium", "xhigh"],
      ["low", "medium", "high", "xhigh"],
      // Raon-1 mini's, steered by the engine rather than its template.
      ["low", "medium", "high", "xhigh", "max"],
    ]) {
      const labels = ladder.map((r) => effortLabel(r, zh));
      expect(new Set(labels).size).toBe(ladder.length);
      expect(labels).not.toContain("");
    }
  });

  test("shows a rung it has no name for verbatim", () => {
    // Better read as the model wrote it than mislabelled as a rung it isn't.
    expect(effortLabel("ultra", zh)).toBe("ultra");
  });
});

describe("thinkTabActive", () => {
  test("lights the chosen tab on a model with no ladder", () => {
    // The ladder rework read `rung` for every model, and a model without one
    // has no rung — so Normal and Deep stopped lighting up at all.
    for (const mode of ["off", "normal", "deep"]) {
      const lit = ["off", "normal", "deep"].filter((tab) =>
        thinkTabActive(tab, { nativeEffort: false, thinkMode: mode, rung: "" }),
      );
      expect(lit).toEqual([mode]);
    }
  });

  test("lights Normal where a ladder's bottom rung was picked before", () => {
    const lit = ["off", "normal", "deep"].filter((tab) => thinkTabActive(tab, { nativeEffort: false, thinkMode: "low", rung: "" }));
    expect(lit).toEqual(["normal"]);
  });

  test("lights the chosen rung on a model with one", () => {
    const tabs = ["off", "low", "medium", "high", "xhigh"];
    const lit = tabs.filter((tab) =>
      thinkTabActive(tab, { nativeEffort: true, thinkMode: "normal", rung: "high" }),
    );
    expect(lit).toEqual(["high"]);
  });

  test("lights `off` alone when thinking is off, whatever rung is remembered", () => {
    const tabs = ["off", "low", "medium", "high", "xhigh"];
    const lit = tabs.filter((tab) =>
      thinkTabActive(tab, { nativeEffort: true, thinkMode: "off", rung: "high" }),
    );
    expect(lit).toEqual(["off"]);
  });
});

describe("intensityOf", () => {
  test("puts a three-rung ladder exactly where the old fixed mapping did", () => {
    // Qwen3.8's ladder was hardcoded as low→low, medium→normal, xhigh→deep.
    // Reading position instead of name must not move it.
    const qwen = ["low", "medium", "xhigh"];
    expect(intensityOf(qwen, "low")).toBe("low");
    expect(intensityOf(qwen, "medium")).toBe("normal");
    expect(intensityOf(qwen, "xhigh")).toBe("deep");
  });

  test("spreads a four-rung ladder across the same three intensities", () => {
    const four = ["low", "medium", "high", "xhigh"];
    expect(four.map((r) => intensityOf(four, r))).toEqual(["low", "normal", "normal", "deep"]);
  });
});

describe("clampRung", () => {
  const qwen = ["low", "medium", "xhigh"];
  const four = ["low", "medium", "high", "xhigh"];

  test("keeps a rung the model offers", () => {
    for (const r of qwen) expect(clampRung(qwen, r)).toBe(r);
    for (const r of four) expect(clampRung(four, r)).toBe(r);
  });

  test("carries a rung across ladders of different lengths", () => {
    // The choice is remembered per app, not per model. Left unresolved, the
    // menu showed nothing ticked while the model fell back to its template
    // default — so what was displayed and what was asked for disagreed.
    expect(clampRung(qwen, "high")).toBe("xhigh");
    expect(qwen).toContain(clampRung(qwen, "high"));
  });

  test("resolves to something the model actually has", () => {
    for (const remembered of ["low", "medium", "high", "xhigh", "ultra"]) {
      expect(qwen).toContain(clampRung(qwen, remembered));
      expect(four).toContain(clampRung(four, remembered));
    }
  });

  test("carries Raon-1 mini's top rung to the top of a shorter ladder", () => {
    const raon = ["low", "medium", "high", "xhigh", "max"];
    for (const r of raon) expect(clampRung(raon, r)).toBe(r);
    expect(clampRung(four, "max")).toBe("xhigh");
    expect(clampRung(qwen, "max")).toBe("xhigh");
  });

  test("leaves a model without a ladder alone", () => {
    expect(clampRung([], "high")).toBe("high");
  });
});

describe("what there is to pick of a model's thinking", () => {
  const cannot = { supportsThinking: false };
  const orNot = { supportsThinking: true, effortLevels: [] };
  const ladder = { supportsThinking: true, effortLevels: ["low", "high", "xhigh"] };
  test("is on or off in chat, and Chaty's levels in Code, for a model without its own", () => {
    expect(thinkChoices(orNot, true)).toEqual(["off", "on"]);
    expect(thinkChoices(orNot, false)).toEqual(["off", "normal", "deep"]);
  });
  test("is the model's own ladder in both, where it has one", () => {
    expect(thinkChoices(ladder, true)).toEqual(["off", "low", "high", "xhigh"]);
    expect(thinkChoices(ladder, false)).toEqual(["off", "low", "high", "xhigh"]);
  });
  test("is nothing for a model that cannot think, and with none loaded", () => {
    for (const chat of [true, false]) {
      expect(thinkChoices(cannot, chat)).toEqual([]);
      expect(thinkChoices({ ...cannot, effortLevels: ["low"] }, chat)).toEqual([]);
      expect(thinkChoices(null, chat)).toEqual([]);
    }
  });
  test("lights the one in force", () => {
    const at = (tab: string, thinkMode: string) => thinkTabActive(tab, { nativeEffort: false, thinkMode, rung: "" });
    expect(["off", "on"].filter((k) => at(k, "on"))).toEqual(["on"]);
    expect(["off", "on"].filter((k) => at(k, "off"))).toEqual(["off"]);
  });
});
