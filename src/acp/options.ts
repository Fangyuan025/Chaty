/** What a session can be set to — its model, how hard it thinks, what it may
 *  do unasked — in the protocol's terms. */

import type { ThinkMode } from "../lib/agentLoop";
import { rungOf } from "../lib/codeTurn";
import { effortLabel, intensityOf } from "../lib/effort";
import { lookup, type Lang, type TKey } from "../lib/i18n";
import { PERM_MODES, isPermMode, type PermMode } from "../lib/permMode";

/** A chat model as the process lists it (models.rs). */
export interface ChatModel {
  name: string;
  path: string;
  sizeMb?: number | null;
  format: string;
  supportsThinking: boolean;
  thinkSwitch: boolean;
  thinkOnly: boolean;
  effortLevels: string[];
  effortDefault?: string | null;
  vision: boolean;
  nCtx?: number | null;
}

export interface Picks {
  /** The model's id among `Models`. */
  model: string;
  /** "off", one of the model's own rungs, or "normal" / "deep". */
  think: string;
  mode: PermMode;
}

/** The models under ids an editor can keep: the name, told apart where two
 *  share one. */
export class Models {
  readonly byId = new Map<string, ChatModel>();

  constructor(list: ChatModel[]) {
    for (const m of list) {
      const name = m.name.replace(/-\d{5}-of-\d{5}$/, "");
      let id = name;
      if (this.byId.has(id)) id = `${name} (${m.format === "mlx" ? "MLX" : "GGUF"})`;
      for (let n = 2; this.byId.has(id); n++) id = `${name} (${n})`;
      this.byId.set(id, m);
    }
  }

  get(id: string): ChatModel | undefined {
    return this.byId.get(id);
  }

  idOf(path: string | null | undefined): string | undefined {
    for (const [id, m] of this.byId) if (m.path === path) return id;
    return undefined;
  }

  /** What a new session starts on: the one Chaty ran last, else the largest
   *  that leaves two thirds of the memory to the rest of the work, else the
   *  smallest. */
  first(last: string | null, memoryMb = 0): string {
    const known = this.idOf(last);
    if (known) return known;
    const bySize = [...this.byId].sort(([, a], [, b]) => (a.sizeMb ?? 0) - (b.sizeMb ?? 0));
    return (bySize.filter(([, m]) => m.sizeMb && m.sizeMb <= memoryMb / 3).pop() ?? bySize[0])?.[0] ?? "";
  }
}

/** An editor shows a list, and some keep to the first of it. */
const MOST = 64;

export function thinkChoices(m: ChatModel | undefined): string[] {
  if (!m?.supportsThinking) return [];
  return [...(m.thinkOnly ? [] : ["off"]), ...(m.effortLevels.length ? m.effortLevels : ["normal", "deep"])];
}

/** The level a model starts at: what Code mode in the window would use. */
export function thinkAtFirst(m: ChatModel | undefined, storedThink: string | null, storedRung: string | null): string {
  const choices = thinkChoices(m);
  if (!m || !choices.length) return "off";
  const mode = (["off", "low", "normal", "deep"].includes(storedThink ?? "") ? storedThink : "normal") as ThinkMode;
  if (mode === "off" && choices.includes("off")) return "off";
  if (m.effortLevels.length) return rungOf(m.effortLevels, storedRung ?? "", mode === "off" ? "normal" : mode);
  return mode === "deep" ? "deep" : "normal";
}

/** What the loop is told for a level. */
export function thinkFor(m: { effortLevels?: string[]; thinkOnly?: boolean }, picked: string): { thinkMode: ThinkMode; effort?: string } {
  const levels = m.effortLevels ?? [];
  if (picked === "off" && !m.thinkOnly) return { thinkMode: "off" };
  if (levels.includes(picked)) return { thinkMode: intensityOf(levels, picked) as ThinkMode, effort: picked };
  const thinkMode: ThinkMode = picked === "deep" ? "deep" : "normal";
  return levels.length ? { thinkMode, effort: rungOf(levels, "", thinkMode) } : { thinkMode };
}

const MODE_KEYS: Record<PermMode, [TKey, TKey]> = {
  auto: ["permAuto", "permAutoDesc"],
  manual: ["permManual", "permManualDesc"],
  acceptEdits: ["permAcceptEdits", "permAcceptEditsDesc"],
  plan: ["permPlan", "permPlanDesc"],
  bypass: ["permBypass", "permBypassDesc"],
};
/** What asks first comes first: a client may fall back to it. */
const MODES: PermMode[] = ["manual", ...PERM_MODES.filter((m) => m !== "manual")];

export function modes(mode: PermMode, lang: Lang): Record<string, unknown> {
  return {
    currentModeId: mode,
    availableModes: MODES.map((id) => ({ id, name: lookup(MODE_KEYS[id][0], lang), description: lookup(MODE_KEYS[id][1], lang) })),
  };
}

const thinkName = (id: string, lang: Lang): string => {
  const plain: Record<string, TKey> = { off: "cmThinkOff", normal: "cmThinkNormal", deep: "cmThinkDeep" };
  return plain[id] ? lookup(plain[id], lang) : effortLabel(id, (k) => lookup(k, lang));
};

export function configOptions(models: Models, picks: Picks, lang: Lang): Record<string, unknown>[] {
  const zh = lang === "zh";
  const ids = [...models.byId.keys()];
  const shown = ids.slice(0, MOST);
  if (picks.model && !shown.includes(picks.model)) shown[shown.length - 1] = picks.model;
  const out: Record<string, unknown>[] = [
    {
      id: "model",
      name: zh ? "模型" : "Model",
      category: "model",
      type: "select",
      currentValue: picks.model,
      options: shown.map((id) => {
        const m = models.get(id)!;
        const size = m.sizeMb ? `${(m.sizeMb / 1024).toFixed(1)} GB` : "";
        const about = [m.format === "mlx" ? "MLX" : "GGUF", size, m.vision ? (zh ? "能看图" : "vision") : ""];
        return { value: id, name: id, description: about.filter(Boolean).join(" · ") };
      }),
    },
  ];
  const levels = thinkChoices(models.get(picks.model));
  if (levels.length > 1) {
    out.push({
      id: "thought_level",
      name: zh ? "思考" : "Thinking",
      category: "thought_level",
      type: "select",
      currentValue: picks.think,
      options: levels.map((id) => ({ value: id, name: thinkName(id, lang) })),
    });
  }
  out.push({
    id: "mode",
    name: lookup("permTitle", lang),
    category: "mode",
    type: "select",
    currentValue: picks.mode,
    options: MODES.map((id) => ({ value: id, name: lookup(MODE_KEYS[id][0], lang), description: lookup(MODE_KEYS[id][1], lang) })),
  });
  return out;
}

/** `picks` with one of them changed; null when that is not a choice. */
export function pick(models: Models, picks: Picks, id: string, value: unknown, stored: (m: ChatModel | undefined) => string): Picks | null {
  if (id === "model") {
    const m = models.get(String(value));
    if (!m) return null;
    // A level the new model has too stays; another starts at its own.
    const think = thinkChoices(m).includes(picks.think) ? picks.think : stored(m);
    return { ...picks, model: String(value), think };
  }
  if (id === "thought_level") return thinkChoices(models.get(picks.model)).includes(String(value)) ? { ...picks, think: String(value) } : null;
  if (id === "mode") return isPermMode(value) ? { ...picks, mode: value } : null;
  return null;
}
