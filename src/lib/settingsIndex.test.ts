import { describe, expect, it } from "vitest";
import { T } from "./i18n";
import { SETTINGS_INDEX } from "./settingsIndex.gen";
import { extractSettings } from "./settingsIndexExtract";
import { searchSettings } from "./settingsIndex";
import panelSrc from "../components/SettingsPanel.tsx?raw";

const ALL = ["general", "appearance", "chat", "knowledge", "voice", "model", "sampling", "code", "extensions", "data", "runtimes", "about"];
const cat = (c: string) => c;

describe("settings search", () => {
  it("is built from the panel as it stands (node scripts/settings-index.mts)", () => {
    expect(SETTINGS_INDEX).toEqual(extractSettings(panelSrc));
    for (const e of SETTINGS_INDEX) {
      if (e.label) expect(T, e.label).toHaveProperty(e.label);
      if (e.hint) expect(T, e.hint).toHaveProperty(e.hint);
    }
  });

  it("finds a row by its label in either language, and by its hint", () => {
    const zh = searchSettings("温度", "zh", ALL, cat);
    expect(zh[0]).toMatchObject({ cat: "sampling" });
    const en = searchSettings("temperature", "zh", ALL, cat);
    expect(en.map((h) => h.cat)).toContain("sampling");
    expect(searchSettings("top-p", "en", ALL, cat)[0]).toMatchObject({ cat: "sampling", label: "Top-P" });
    expect(searchSettings("send", "en", ALL, cat)[0]).toMatchObject({ cat: "general" });
  });

  it("keeps to the categories this mode has, and every word must match", () => {
    expect(searchSettings("temperature", "en", ["general", "appearance"], cat)).toEqual([]);
    expect(searchSettings("theme nonsense", "en", ALL, cat)).toEqual([]);
    expect(searchSettings("   ", "en", ALL, cat)).toEqual([]);
  });
});
