import { afterEach, describe, expect, it, vi } from "vitest";

const cancelled: string[] = [];
const discarded: unknown[] = [];
vi.mock("./ipc", () => ({
  cancelDownload: async (key: string) => void cancelled.push(key),
  discardDownload: async (...a: unknown[]) => void discarded.push(a),
}));

const dl = await import("./downloads");

describe("downloads, the app's", () => {
  afterEach(() => {
    cancelled.length = 0;
  });

  it("goes from begun to done, telling whoever listens once", () => {
    const heard: string[] = [];
    const off = dl.onDownloadDone((t) => heard.push(`${t.name}:${t.path}`));
    expect(dl.dlBegin({ id: "a", name: "Qwen3.5-9B", variant: "Q4_K_M", repo: "unsloth/Qwen3.5-9B-GGUF", total: 100 })).toBe(true);
    // The same thing is not fetched twice at once.
    expect(dl.dlBegin({ id: "a", name: "Qwen3.5-9B", variant: "Q4_K_M", repo: "x", total: 100 })).toBe(false);
    dl.dlProgress("a", 40);
    expect(dl.dlGet("a")?.done).toBe(40);
    expect(dl.dlOverall([dl.dlGet("a")!])).toBeCloseTo(0.4);
    dl.dlDone("a", "/models/Qwen3.5-9B/q.gguf");
    expect(dl.dlGet("a")?.state).toBe("done");
    expect(heard).toEqual(["Qwen3.5-9B:/models/Qwen3.5-9B/q.gguf"]);
    // Finished: no longer counted as running, and put away on request.
    expect(dl.dlOverall([dl.dlGet("a")!])).toBeNull();
    dl.dlDismiss("a");
    expect(dl.dlGet("a")).toBeUndefined();
    off();
  });

  it("stops the file in flight, and the files after it, when cancelled", async () => {
    dl.dlBegin({ id: "b", name: "Gemma", variant: "Q8_0", repo: "r", total: 10 });
    const key = dl.dlFile("b", "gemma-Q8_0.gguf");
    await dl.dlCancel("b");
    expect(cancelled).toEqual([key]);
    expect(dl.dlStopping("b")).toBe(true);
    dl.dlCancelled("b");
    // A cancel leaves nothing to show.
    expect(dl.dlGet("b")).toBeUndefined();
    expect(dl.dlStopping("b")).toBe(false);
  });

  it("stops one of two that fetch a file of the same name", async () => {
    dl.dlBegin({ id: "q4", name: "V", variant: "Q4", repo: "r", total: 10 });
    dl.dlBegin({ id: "q8", name: "V", variant: "Q8", repo: "r", total: 10 });
    const one = dl.dlFile("q4", "mmproj-F16.gguf");
    expect(dl.dlFile("q8", "mmproj-F16.gguf")).not.toBe(one);
    expect(dl.dlGet("q4")?.files).toEqual(["mmproj-F16.gguf"]);
    await dl.dlCancel("q4");
    expect(cancelled).toEqual([one]);
    dl.dlCancelled("q4");
    dl.dlCancelled("q8");
  });

  it("says the connection is gone, and forgets how fast it was", () => {
    dl.dlBegin({ id: "w", name: "M", variant: "Q4", repo: "r", total: 100 });
    dl.dlProgress("w", 40);
    dl.dlWaiting("w");
    expect(dl.dlGet("w")).toMatchObject({ state: "running", waiting: true, done: 40, eta: null });
    dl.dlProgress("w", 41);
    expect(dl.dlGet("w")?.waiting).toBe(false);
    dl.dlFailed("w", "x");
    dl.dlWaiting("w");
    expect(dl.dlGet("w")?.waiting).toBe(false);
    dl.dlDismiss("w");
  });

  it("goes on with a failed one, and takes away what an unfinished one brought", () => {
    discarded.length = 0;
    const begin = () => dl.dlBegin({ id: "s", name: "Big", variant: "Q8", repo: "r", total: 100, folder: "Big", again: () => void begin() });
    begin();
    dl.dlFile("s", "big-00001-of-00002.gguf");
    dl.dlPart("s", "big-00001-of-00002.gguf");
    dl.dlFile("s", "big-00002-of-00002.gguf");
    dl.dlFailed("s", "gone");
    expect(discarded).toEqual([]);
    dl.dlGet("s")?.again?.();
    expect(dl.dlGet("s")).toMatchObject({ state: "running", parts: ["big-00001-of-00002.gguf"] });
    dl.dlFailed("s", "gone");
    dl.dlDismiss("s");
    expect(discarded).toEqual([["Big", ["big-00001-of-00002.gguf", "big-00002-of-00002.gguf"], ["big-00001-of-00002.gguf"]]]);
    // One that is done stays when its row is put away.
    dl.dlBegin({ id: "s", name: "Big", variant: "Q8", repo: "r", total: 100, folder: "Big" });
    dl.dlDone("s", "/m/Big/big-00001-of-00002.gguf");
    dl.dlDismiss("s");
    expect(discarded).toHaveLength(1);
  });

  it("keeps a failure to be read until put away", () => {
    dl.dlBegin({ id: "c", name: "M", variant: "Q4", repo: "r", total: 10 });
    dl.dlFailed("c", "HTTP 404");
    expect(dl.dlGet("c")?.state).toBe("error");
    expect(dl.dlGet("c")?.error).toBe("HTTP 404");
    dl.dlDismiss("c");
    expect(dl.dlGet("c")).toBeUndefined();
  });
});
