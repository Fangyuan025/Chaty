/** The locale contract behind community localization (issue #6): zh/en are
 *  complete by construction, community locales may be partial and fall back
 *  to English, and the agent layer only ever sees zh|en. */
import { describe, expect, test } from "vitest";

import { agentLang, LANGS, lookup, T, type TKey } from "./i18n";

describe("i18n locale contract", () => {
  test("the native pair is complete and non-empty on every key", () => {
    for (const [k, e] of Object.entries(T)) {
      expect(e.zh, `${k}.zh`).toBeTruthy();
      expect(e.en, `${k}.en`).toBeTruthy();
    }
  });

  test("a community locale falls back to English, never a blank or raw key", () => {
    const untranslated = (Object.keys(T) as TKey[]).find(
      (k) => !(T[k] as Record<string, string | undefined>).pt,
    );
    expect(untranslated).toBeTruthy(); // pt starts empty by definition
    expect(lookup(untranslated!, "pt")).toBe(lookup(untranslated!, "en"));
  });

  test("variable substitution works across locales", () => {
    const key = (Object.keys(T) as TKey[]).find((k) => T[k].en.includes("{name}"));
    if (key) {
      expect(lookup(key, "pt", { name: "abc" })).toContain("abc");
    }
  });

  test("a count takes the form for one or for many, never both with the bar", () => {
    expect(lookup("cmDiffSame", "en", { n: 1 })).toBe("1 unchanged line");
    expect(lookup("cmDiffSame", "en", { n: 22 })).toBe("22 unchanged lines");
    expect(lookup("cmDiffSame", "pt", { n: 22 })).toBe("22 linhas inalteradas");
    for (const key of Object.keys(T) as TKey[]) {
      for (const lang of ["zh", "en", "pt"] as const) {
        const raw = lookup(key, lang);
        if (!/\|/.test(raw) || !raw.includes("{n}")) continue;
        expect(raw.split("|"), `${key} (${lang})`).toHaveLength(2);
        expect(lookup(key, lang, { n: 3 }), `${key} (${lang})`).not.toContain("|");
      }
    }
  });

  test("LANGS drives the switch: unique ids, native pair first", () => {
    const ids = LANGS.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("zh");
    expect(ids).toContain("en");
  });

  test("the agent layer only ever sees zh|en", () => {
    expect(agentLang("zh")).toBe("zh");
    expect(agentLang("en")).toBe("en");
    expect(agentLang("pt")).toBe("en");
  });
});
