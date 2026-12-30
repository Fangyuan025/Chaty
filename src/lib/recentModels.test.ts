/** The models used last come first on the empty page, those that are there. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const kept = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
const { firstRecentModels, modelsToBeginWith, noteModelUsed, recentModels } = await import("./recentModels");
const { isCutShort } = await import("./ipc");

const m = (path: string) => ({ path });
const paths = (l: { path: string }[]) => l.map((x) => x.path);

describe("recent models", () => {
  beforeEach(() => kept.clear());

  it("goes by the last use, each model once", () => {
    for (const p of ["/m/a", "/m/b", "/m/c", "/m/a"]) noteModelUsed(p);
    expect(recentModels()).toEqual(["/m/a", "/m/c", "/m/b"]);
    for (let i = 0; i < 40; i++) noteModelUsed(`/m/${i}`);
    expect(recentModels()).toHaveLength(20);
    expect(recentModels()[0]).toBe("/m/39");
  });

  it("starts from the model loaded last and those of the conversations", () => {
    const held = [
      { modelPath: "/m/old", updatedAt: 1 },
      { modelPath: null, updatedAt: 9 },
      { modelPath: "/m/new", updatedAt: 5 },
      { modelPath: "/m/old", updatedAt: 3 },
    ];
    expect(firstRecentModels("/m/last", held)).toEqual(["/m/last", "/m/new", "/m/old"]);
    expect(recentModels()).toEqual(["/m/last", "/m/new", "/m/old"]);
    kept.clear();
    expect(firstRecentModels(null, [])).toEqual([]);
    expect(kept.size).toBe(0);
  });

  it("reads anything else kept there as nothing", () => {
    for (const v of ["{", "null", "{}", "[1,null]"]) {
      kept.set("chaty.recentModels", v);
      expect(recentModels()).toEqual([]);
    }
  });

  it("offers those there are, newest first, and others up to the room", () => {
    const all = ["/m/a", "/m/b", "/m/c", "/m/d", "/m/e", "/m/f"].map(m);
    const some = modelsToBeginWith(all, ["/m/gone", "/m/d", "/m/b"]);
    expect(paths(some.recent)).toEqual(["/m/d", "/m/b"]);
    expect(paths(some.others)).toEqual(["/m/a", "/m/c", "/m/e"]);
    const full = modelsToBeginWith(all, ["/m/f", "/m/e", "/m/d", "/m/c", "/m/b", "/m/a"]);
    expect(paths(full.recent)).toEqual(["/m/f", "/m/e", "/m/d", "/m/c", "/m/b"]);
    expect(full.others).toEqual([]);
    expect(modelsToBeginWith(all, []).others).toHaveLength(5);
  });

  it("knows a model by its name when the models folder was moved", () => {
    const now = [m("D:\\models\\Q\\q.gguf"), m("/new/Mlx-4bit")];
    const { recent, others } = modelsToBeginWith(now, ["/old/Mlx-4bit/", "/old/Q/q.gguf", "D:\\models\\Q\\q.gguf"]);
    expect(paths(recent)).toEqual(["/new/Mlx-4bit", "D:\\models\\Q\\q.gguf"]);
    expect(others).toEqual([]);
  });

  it("counts only a chat model as cut short; an image model's parts are fetched as it loads", () => {
    expect(isCutShort({ name: "a", path: "/a", missing: ["a-00002-of-00002.gguf"] })).toBe(true);
    expect(isCutShort({ name: "a", path: "/a", missing: [] })).toBe(false);
    expect(isCutShort({ name: "a", path: "/a" })).toBe(false);
    expect(isCutShort({ name: "a", path: "/a", kind: "image", missing: ["vae"] })).toBe(false);
  });
});
