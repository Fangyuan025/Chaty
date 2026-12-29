import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null, Channel: class {}, convertFileSrc: (s: string) => s }));

const { storeInstalled } = await import("./storeDownload");
import type { HfModelDetail, ModelEntry } from "./ipc";

const detail = (o: Partial<HfModelDetail>) =>
  ({
    id: "unsloth/Qwen3.5-9B-GGUF",
    format: "gguf",
    quants: [
      { label: "Q4_K_M", size: 5, files: ["Qwen3.5-9B-Q4_K_M.gguf"] },
      { label: "Q8_0", size: 9, files: ["Q8_0/Qwen3.5-9B-Q8_0-00001-of-00002.gguf", "Q8_0/Qwen3.5-9B-Q8_0-00002-of-00002.gguf"] },
    ],
    mmproj: null,
    mmprojSize: 0,
    ...o,
  }) as HfModelDetail;

describe("what the store says is here", () => {
  const at = (path: string, o: Partial<ModelEntry> = {}): ModelEntry => ({ name: "m", path, format: "gguf", ...o });

  it("knows a build by its folder and file", () => {
    const have = [at("/m/Qwen3.5-9B/Qwen3.5-9B-Q4_K_M.gguf"), at("C:\\m\\Qwen3.5-9B\\Qwen3.5-9B-Q8_0-00001-of-00002.gguf")];
    expect(storeInstalled(detail({}), 0, have)).toBe(have[0].path);
    expect(storeInstalled(detail({}), 1, have)).toBe(have[1].path);
    expect(storeInstalled(detail({}), 0, [at("/m/Other/Qwen3.5-9B-Q4_K_M.gguf")])).toBeNull();
    expect(storeInstalled(detail({}), 7, have)).toBeNull();
  });

  it("and an MLX build by its folder", () => {
    const d = detail({ id: "mlx-community/Qwen3.5-9B-4bit", format: "mlx", quants: [{ label: "MLX", size: 5, files: [] }] as unknown as HfModelDetail["quants"] });
    expect(storeInstalled(d, 0, [at("/m/Qwen3.5-9B-4bit", { format: "mlx" })])).toBe("/m/Qwen3.5-9B-4bit");
    expect(storeInstalled(d, 0, [at("/m/Qwen3.5-9B-4bit/x.gguf")])).toBeNull();
  });

  it("not where something of it is missing", () => {
    const path = "/m/Qwen3.5-9B/Qwen3.5-9B-Q4_K_M.gguf";
    const eyes = detail({ mmproj: "mmproj-F16.gguf", mmprojSize: 1 });
    expect(storeInstalled(eyes, 0, [at(path)])).toBeNull();
    expect(storeInstalled(eyes, 0, [at(path, { vision: true })])).toBe(path);
    expect(storeInstalled(detail({}), 0, [at(path, { missing: ["vae"] })])).toBeNull();
  });
});
