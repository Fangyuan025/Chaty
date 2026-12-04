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

describe("Set up for me and Qwen4's n-gram table", () => {
  it("sizes a Qwen4 build by what it holds, not by what it downloads", () => {
    const q = byId("qwen4-35b-a3b");
    // A 48 GB Mac's working set: 37.4 GB. Q4_K_XL downloads 37.1 GB, 11.5 of
    // it the n-gram table the engine reads from the file a row at a time.
    expect(defaultBuild(q, 37.4, true)?.quant).toBe("Q4_K_XL");
    expect(buildsThatFit(q, 37.4, true).map((b) => b.label)).toEqual(["Q3_K_XL", "IQ4_XS", "Q4_K_XL", "Q5_K_XL", "MLX 3-bit"]);
    // MLX reads the table whole, so its 4-bit (31.3 GB) is too big for this Mac.
    expect(buildsThatFit(q, 37.4, false).map((b) => b.label)).toEqual(["Q3_K_XL", "IQ4_XS", "Q4_K_XL", "Q5_K_XL"]);
    // Counted whole, the same memory would have been offered no GGUF of it.
    const whole = { ...q, builds: q.builds.map((b) => ({ ...b, mapped: undefined })) };
    expect(defaultBuild(whole, 37.4, false)).toBeNull();
  });
});
