import { beforeEach, describe, expect, it, vi } from "vitest";

type Say = (p: { phase: string; frac: number }) => void;
type Add = { path: string; root?: string; say: Say; end: (fresh: boolean) => void; fail: (why: string) => void };
let asked: Add[] = [];
let stops = 0;
let fetchModel: (say: (p: Record<string, unknown>) => void) => Promise<void> = async () => {};
vi.mock("./ipc", () => ({
  DOWNLOAD_CANCELLED: "DOWNLOAD_CANCELLED",
  ragAddDocument: (path: string, say: Say, root?: string) =>
    new Promise<boolean>((end, fail) => void asked.push({ path, root, say, end, fail: (why) => fail(why) })),
  ragStopIndexing: async () => {
    stops++;
    asked[asked.length - 1]?.fail("KB_STOPPED");
  },
  ragDownloadModel: (say: (p: Record<string, unknown>) => void) => fetchModel(say),
}));
const { kbFetchModel, kbSeen, kbState, kbStop, kbTakeIn } = await import("./kbRun");
const tick = () => new Promise((r) => setTimeout(r));

describe("taking documents in", () => {
  beforeEach(() => {
    kbSeen();
    asked = [];
    stops = 0;
  });

  it("is one run, however often it is asked for, and says how far all of it is", async () => {
    const run = kbTakeIn(["/a/one.md", "/a/two.pdf"], true);
    asked[0].say({ phase: "embed", frac: 0.5 });
    expect(kbState().taking).toMatchObject({ name: "one.md", at: 1, of: 2, pct: 25, waiting: false });
    // The panel closed, opened, and used again.
    kbSeen();
    void kbTakeIn(["/p/x.md", "/p/y.md"], true, "/p");
    expect(asked).toHaveLength(1);
    asked[0].end(true);
    await tick();
    asked[1].say({ phase: "wait", frac: 0.5 });
    expect(kbState().taking).toMatchObject({ name: "two.pdf", at: 2, of: 4, pct: 37, waiting: true });
    asked[1].fail("no text layer");
    await tick();
    expect(asked[2]).toMatchObject({ path: "/p/x.md", root: "/p" });
    asked[2].end(false);
    await tick();
    asked[3].end(true);
    await run;
    expect(kbState()).toMatchObject({ taking: null, took: { added: 2, same: 1, left: [{ name: "two.pdf", why: "no text layer" }], folder: true } });
    kbSeen();
    expect(kbState().took).toBeNull();
  });

  it("has the model stay while it looks at pictures, up to the last file that can have any", async () => {
    const run = kbTakeIn(["/a/notes.md", "/a/scan.PDF", "/a/plan.txt", "/a/photo.jpg", "/a/end.md"], true);
    asked[0].say({ phase: "embed", frac: 0.5 });
    expect(kbState().taking?.looking).toBe(false);
    asked[0].end(true);
    await tick();
    asked[1].say({ phase: "extract", frac: 0 });
    expect(kbState().taking?.looking).toBe(false);
    asked[1].say({ phase: "wait", frac: 0 });
    expect(kbState().taking?.looking).toBe(true);
    asked[1].say({ phase: "vision", frac: 0.4 });
    asked[1].say({ phase: "embed", frac: 0.9 });
    asked[1].end(true);
    await tick();
    expect(kbState().taking).toMatchObject({ name: "plan.txt", looking: true });
    asked[2].end(true);
    await tick();
    asked[3].end(true);
    await tick();
    expect(kbState().taking).toMatchObject({ name: "end.md", looking: false });
    asked[4].end(true);
    await run;
    expect(kbState().taking).toBeNull();
  });

  it("stops at the file in hand, and blames nothing on it", async () => {
    const run = kbTakeIn(["/a/one.md", "/a/two.md", "/a/three.md"], false);
    asked[0].end(true);
    await tick();
    kbStop();
    expect(kbState().taking).toMatchObject({ stopping: true });
    await run;
    expect(stops).toBe(1);
    expect(asked).toHaveLength(2);
    expect(kbState()).toMatchObject({ taking: null, took: { added: 1, left: [] } });
    // And the next lot is not stopped with it.
    const next = kbTakeIn(["/a/two.md"], false);
    asked[2].end(true);
    await next;
    expect(kbState().took).toMatchObject({ added: 1 });
  });
});

describe("the model that reads them", () => {
  it("is fetched once, says the line is down, and why it failed", async () => {
    let say: (p: Record<string, unknown>) => void = () => {};
    let fail: (e: unknown) => void = () => {};
    let calls = 0;
    fetchModel = (s) => new Promise((_, no) => ((say = s), (fail = no), calls++));
    const run = kbFetchModel();
    void kbFetchModel();
    expect(calls).toBe(1);
    say({ type: "progress", downloaded: 30, total: 100 });
    expect(kbState().model).toMatchObject({ pct: 30, waiting: false });
    say({ type: "waiting" });
    expect(kbState().model).toMatchObject({ pct: 30, eta: null, waiting: true });
    fail(new Error("gone"));
    await run;
    expect(kbState()).toMatchObject({ model: null, modelError: "gone" });
    fetchModel = async () => {
      throw "DOWNLOAD_CANCELLED";
    };
    await kbFetchModel();
    expect(kbState().modelError).toBe("");
  });
});
