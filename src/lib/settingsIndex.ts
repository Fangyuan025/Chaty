/**
 * Searching the settings: by a row's label or its hint, in the language on
 * screen and in English (so "temperature" finds 温度), and by category.
 * Settings → the search box, and the ⌘K palette, both read it.
 */
import { lookup, type Lang, type TKey } from "./i18n";
import { SETTINGS_INDEX } from "./settingsIndex.gen";

/** Each category's name. */
export const CAT_LABEL_KEY: Record<string, TKey> = {
  general: "setCatGeneral",
  appearance: "setCatAppearance",
  chat: "setCatChat",
  knowledge: "setCatKnowledge",
  voice: "setCatVoice",
  model: "setCatModel",
  sampling: "setCatSampling",
  code: "modeCode",
  extensions: "setCatExtensions",
  imageGen: "setCatImageGen",
  imageModel: "setCatImageModel",
  musicGen: "setCatMusicGen",
  musicModel: "setCatMusicModel",
  data: "setCatData",
  runtimes: "setCatRuntimes",
  about: "setCatAbout",
};

/** The categories, group by group. An image model loaded makes the app the
 *  image studio, and the panel shows the studio's categories in place of
 *  those only a language model reads; a music model, the music studio's. */
export function settingsCatGroups(mode: "chat" | "image" | "music"): string[][] {
  if (mode === "music") return [["general", "appearance"], ["musicGen", "musicModel"], ["data", "runtimes", "about"]];
  return mode === "image"
    ? [["general", "appearance"], ["imageGen", "imageModel"], ["data", "runtimes", "about"]]
    : [
        ["general", "appearance"],
        ["chat", "knowledge", "voice"],
        ["model", "sampling"],
        ["code", "extensions"],
        ["data", "runtimes", "about"],
      ];
}

export interface SettingHit {
  cat: string;
  /** The row's label as shown, or "" for the category itself. */
  label: string;
  hint?: string;
}

const norm = (s: string) => s.toLowerCase().normalize("NFKC");

/**
 * The settings matching `query` among `cats` (the categories this mode has),
 * best first: a label that starts with it, then one that holds it, then a
 * hint or category that does. Every word of the query must be found.
 */
export function searchSettings(
  query: string,
  lang: Lang,
  cats: readonly string[],
  catLabel: (cat: string) => string,
  limit = 40,
): SettingHit[] {
  const q = norm(query.trim());
  if (!q) return [];
  const words = q.split(/\s+/);
  const scored: { hit: SettingHit; score: number; order: number }[] = [];
  const avail = new Set(cats);
  const rank = (label: string, hay: string): number | null => {
    if (!words.every((w) => hay.includes(w))) return null;
    const l = norm(label);
    return l.startsWith(q) ? 0 : l.includes(q) ? 1 : 2;
  };
  cats.forEach((cat, i) => {
    const name = catLabel(cat);
    const en = CAT_LABEL_KEY[cat] ? lookup(CAT_LABEL_KEY[cat], "en") : "";
    const score = rank(name, norm(`${name} ${en}`));
    if (score != null) scored.push({ hit: { cat, label: "" }, score: Math.min(score, 1) - 0.5, order: i });
  });
  SETTINGS_INDEX.forEach((e, i) => {
    if (!avail.has(e.cat)) return;
    const label = e.label ? lookup(e.label as TKey, lang) : (e.text ?? "");
    const hint = e.hint ? lookup(e.hint as TKey, lang) : undefined;
    const en = e.label ? lookup(e.label as TKey, "en") : "";
    const enHint = e.hint ? lookup(e.hint as TKey, "en") : "";
    const score = rank(label, norm(`${label} ${en} ${hint ?? ""} ${enHint} ${catLabel(e.cat)}`));
    if (score != null) scored.push({ hit: { cat: e.cat, label, hint }, score, order: 100 + i });
  });
  scored.sort((a, b) => a.score - b.score || a.order - b.order);
  return scored.slice(0, limit).map((s) => s.hit);
}

/** Show a row the search found: scrolled to, and lit for a moment. */
export function flashSetting(root: HTMLElement | null, label: string): void {
  if (!root || !label) return;
  const want = norm(label);
  const rows = [...root.querySelectorAll<HTMLElement>(".field, .settings-section")];
  const row =
    rows.find((r) => norm((r.querySelector(".field-row-text > span, :scope > span") ?? r).textContent ?? "").startsWith(want)) ??
    rows.find((r) => norm(r.textContent ?? "").includes(want));
  if (!row) return;
  row.scrollIntoView({ block: "center", behavior: "smooth" });
  row.classList.remove("field-flash");
  void row.offsetWidth;
  row.classList.add("field-flash");
  window.setTimeout(() => row.classList.remove("field-flash"), 1800);
}
