import { describe, expect, it } from "vitest";
import { SETUP_MODELS, buildsThatFit, defaultBuild, plan } from "./setupCatalog";

const byId = (id: string) => SETUP_MODELS.find((m) => m.id === id)!;

describe("Set up for me off a Mac", () => {
  it("offers no MLX build on Windows or Linux, at any budget", () => {
    for (const budget of [4, 9, 16, 24, 48, 128]) {
      for (const m of SETUP_MODELS) {
        expect(buildsThatFit(m, budget, false).some((b) => b.format === "mlx")).toBe(false);
        expect(defaultBuild(m, budget, false)?.format ?? "gguf").toBe("gguf");
      }
    }
  });

  it("leaves out a model whose only build that fits is MLX", () => {
    // 9 GB: Qwen3.5 9B's MLX 4-bit (6.0 GB) fits, its smallest GGUF (6.6) does not.
    const q = byId("qwen3.5-9b");
    expect(buildsThatFit(q, 9, true).map((b) => b.format)).toEqual(["mlx"]);
    expect(defaultBuild(q, 9, true)?.format).toBe("mlx");
    expect(defaultBuild(q, 9, false)).toBeNull();
    const off = plan("chat", 9, false);
    expect([off.lead, ...off.more].some((m) => m?.id === "qwen3.5-9b")).toBe(false);
    const on = plan("chat", 9, true);
    expect([on.lead, ...on.more].some((m) => m?.id === "qwen3.5-9b")).toBe(true);
  });

  it("still offers MLX beside GGUF on a Mac", () => {
    expect(buildsThatFit(byId("qwen3.8-27b"), 48, true).some((b) => b.format === "mlx")).toBe(true);
    expect(defaultBuild(byId("qwen3.8-27b"), 48, true)?.format).toBe("gguf");
  });
});
