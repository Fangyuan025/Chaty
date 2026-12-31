/** Deep Research from its box to the disk and back, over a backend, a web and
 *  a model that are made up: what is searched for, what is kept when it is
 *  stopped, where a report goes that its reader has left, and what is there
 *  when the app comes back. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const g = globalThis as Record<string, unknown>;
g.window = globalThis;
const shelf = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: (k: string) => shelf.get(k) ?? null, setItem: (k: string, v: string) => void shelf.set(k, v), removeItem: (k: string) => void shelf.delete(k), clear: () => shelf.clear(), key: () => null, length: 0 },
});
g.navigator ??= { userAgent: "chaty-test" };

const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");

type Json = Record<string, unknown>;
type Chan = { onmessage?: (ev: Json) => void };
interface Row { id: string; sessionId: string; topic: string; report: string; data: string; createdAt: number }
interface Sess { id: string; title: string; kind: string; pinned: boolean; draft: string; createdAt: number; updatedAt: number }

/** The disk outlives the app: `restart` below loads the store anew over it. */
let disk: { sessions: Sess[]; rounds: Row[]; material: Map<string, string> };
let searched: string[];
/** What the model is asked, by kind. */
let asked: { kind: string; system: string; last: string; thread: number }[];
let hold: { search?: Promise<void>; write?: Promise<void> };
let cancelled: boolean;
let say: Partial<Record<"plan" | "review" | "write" | "judge" | "answer" | "rework" | "library", string | ((n: number) => string)>>;
let offline: string | null;

const PAGE = "The pilot line in Ningbo turned out six good cells in ten during 2026, and the interface resistance doubled after five hundred cycles. ".repeat(6);
const REPORT = "# How far along it is\n\nSmall series reach cars in 2027 [1].\n\n## Where it stands\n\nYield is six in ten [1][2].\n\n## What it costs\n\nSeveral times a liquid cell [2].";

function kindOf(system: string, last: string): keyof typeof say {
  if (/answer this:/.test(last)) return "answer";
  if (/new request, for the whole of the report/.test(last)) return "rework";
  if (/You are planning/.test(system)) return "plan";
  if (/is enough to write the report/.test(system)) return "review";
  if (/asks something more/.test(system)) return "judge";
  if (/answering a question from the material/.test(system)) return "answer";
  if (/overview of the files/.test(system)) return "library";
  return "write";
}

function backend() {
  mockIPC(async (cmd, raw) => {
    const a = (raw ?? {}) as Json;
    switch (cmd) {
      case "research_session_list":
        return disk.sessions.map(({ draft: _d, ...s }) => s).sort((x, y) => y.updatedAt - x.updatedAt);
      case "research_session_get": {
        const s = disk.sessions.find((x) => x.id === a.id);
        if (!s) return null;
        const { draft, ...session } = s;
        return { session, draft, rounds: disk.rounds.filter((r) => r.sessionId === a.id) };
      }
      case "research_session_save":
        if (!disk.sessions.some((s) => s.id === a.id)) disk.sessions.push({ id: a.id as string, title: a.title as string, kind: a.kind as string, pinned: false, draft: "", createdAt: Date.now(), updatedAt: Date.now() });
        return null;
      case "research_session_rename":
        disk.sessions.forEach((s) => s.id === a.id && (s.title = a.title as string));
        return null;
      case "research_session_draft":
        disk.sessions.forEach((s) => s.id === a.id && (s.draft = a.draft as string));
        return null;
      case "research_session_delete":
        disk.sessions = disk.sessions.filter((s) => s.id !== a.id);
        disk.rounds = disk.rounds.filter((r) => r.sessionId !== a.id);
        return null;
      case "research_history_clear":
        disk.sessions = [];
        disk.rounds = [];
        return null;
      case "research_round_save": {
        const r = a.round as Row;
        if (!disk.sessions.some((s) => s.id === r.sessionId)) return false;
        disk.rounds = [...disk.rounds.filter((x) => x.id !== r.id), r].sort((x, y) => x.createdAt - y.createdAt);
        if (typeof a.material === "string") disk.material.set(r.id, a.material);
        return true;
      }
      case "research_round_delete":
        disk.rounds = disk.rounds.filter((r) => r.id !== a.id);
        return null;
      case "research_material":
        return disk.rounds.filter((r) => r.sessionId === a.sessionId && disk.material.has(r.id)).map((r) => ({ id: r.id, material: disk.material.get(r.id) }));
      case "web_search":
        searched.push(a.query as string);
        await hold.search;
        if (offline) throw offline;
        return [1, 2].map((n) => ({ title: `${a.query} — ${n}`, url: `https://s${searched.length}-${n}.test/page`, snippet: "yield and cost" }));
      case "fetch_page_ex":
        return { url: a.url, kind: "markdown", contentType: "text/html", title: "", text: `According to ${a.url}, not all lines are alike. ${PAGE}`, truncated: false, links: [], images: [], bytes: null };
      case "rag_list_documents":
        return [{ id: "d1", name: "notes.md", enabled: true }];
      case "rag_corpus_docs":
        return [{ name: "notes.md", text: PAGE }];
      case "rag_search":
        return [{ docName: "notes.md", text: "The pilot line in Ningbo." }];
      case "cancel_generation":
        cancelled = true;
        return null;
      case "generate": {
        const req = a.request as { messages: { role: string; content: string }[] };
        const ch = a.onEvent as Chan;
        const system = req.messages[0].content;
        const last = req.messages[req.messages.length - 1].content;
        const kind = kindOf(system, last);
        const nth = asked.filter((x) => x.kind === kind).length;
        asked.push({ kind, system, last, thread: req.messages.length });
        const line = say[kind];
        const text = typeof line === "function" ? line(nth) : (line ?? "");
        cancelled = false;
        const parts = text.split(/(?<=\n)/);
        for (const [i, p] of parts.entries()) {
          if (cancelled) break;
          ch.onmessage?.({ type: "token", text: p });
          if (i === 2 && (kind === "write" || kind === "library")) await hold.write;
        }
        ch.onmessage?.({ type: "done", stats: { completionTokens: 1, tokensPerSecond: 50, promptTokens: 10, stopReason: cancelled ? "cancelled" : "eos" } });
        return null;
      }
    }
    return null;
  });
}

const MODEL = { name: "Tiny-Q4.gguf", nCtx: 16384, supportsThinking: false, thinkSwitch: false, thinkOnly: false } as never;
let store: typeof import("./researchStore");
/** The app opened again: nothing in memory, all that was on the disk. */
async function restart() {
  vi.resetModules();
  store = await import("./researchStore");
  await store.refreshResearch();
}
const until = async (yes: () => boolean) => {
  for (let i = 0; i < 400 && !yes(); i++) await new Promise((r) => setTimeout(r, 2));
  if (!yes()) throw new Error("it never came to that");
};
const gate = () => {
  let open = () => {};
  const shut = new Promise<void>((r) => (open = r));
  return { shut, open };
};
const st = () => store.researchState();
const report = (topic = "Solid-state batteries", depth: "quick" | "standard" = "standard") => store.startResearch({ kind: "report", topic, depth }, MODEL, topic);
const ask = (topic: string) => store.startResearch({ kind: "ask", topic }, MODEL, topic);

beforeEach(async () => {
  disk = { sessions: [], rounds: [], material: new Map() };
  searched = [];
  asked = [];
  hold = {};
  cancelled = false;
  offline = null;
  shelf.clear();
  say = {
    plan: "Question: Where does it stand\nSearch: pilot line yield 2026\nQuestion: What does it cost\nSearch: cost per kWh",
    review: (n) => (n ? "Enough" : "Gap: No source gives the interface resistance after a year of use in a real car, which matters most\nSearch: interface resistance cycles"),
    write: REPORT,
    judge: "Question: What about the cold\nEnough",
    answer: "Worse than when warm [1].",
    library: "# The notes\n\nOne file [1].",
  };
  backend();
  await restart();
});
afterEach(() => clearMocks());

describe("a report", () => {
  it("is a session of its own, searched for by keywords and never by what was found missing", async () => {
    await report();
    const { rounds, sessions, live } = st();
    expect(live).toBeNull();
    expect(sessions.map((s) => s.title)).toEqual(["Solid-state batteries"]);
    expect(rounds).toHaveLength(1);
    expect(rounds[0]).toMatchObject({ state: "done", kind: "report", by: "Tiny-Q4" });
    expect(rounds[0].report).toContain("## Where it stands");
    expect(searched).toEqual(["Solid-state batteries", "pilot line yield 2026", "cost per kWh", "interface resistance cycles"]);
    // What is missing is told to the reader, beside the search made for it.
    expect(rounds[0].trace.steps[1].gaps[0]).toMatch(/^No source gives/);
    expect(searched.join()).not.toMatch(/No source/);
  });

  it("what stays missing is looked for once more, and told once", async () => {
    say.review = (n) =>
      n
        ? "Gap: No source gives the interface resistance after a year of use in a real car, as before\nSearch: solid electrolyte interphase ageing\nGap: Which makers have a pilot line in Europe\nSearch: pilot line Europe solid-state"
        : "Gap: No source gives the interface resistance after a year of use in a real car, which matters most\nSearch: interface resistance cycles";
    await report();
    const steps = st().rounds[0].trace.steps;
    expect(steps.map((s) => s.gaps.length)).toEqual([0, 1, 1]);
    expect(steps[2].gaps[0]).toMatch(/^Which makers/);
    expect(steps[2].looks.map((l) => l.q)).toEqual(["solid electrolyte interphase ageing", "pilot line Europe solid-state"]);
    // It is not among the questions of the report when it is asked for again.
    const again = asked.filter((a) => /checking whether/.test(a.system))[1];
    expect(again.last.split("Already looked for:")[0]).not.toMatch(/interface resistance after a year/);
    expect(again.last.split("Already looked for:")[1]).toMatch(/interface resistance after a year/);
  });

  it("names itself where the question asked is too long for a name", async () => {
    const long = "How far are all-solid-state batteries from being put into cars that one can buy";
    await store.startResearch({ kind: "report", topic: long, depth: "quick" }, MODEL, long);
    expect(st().sessions[0].title).toBe("How far along it is");
  });

  it("one asked for while another is written is not begun", async () => {
    const g1 = gate();
    hold.search = g1.shut;
    const first = report();
    await until(() => searched.length === 1);
    expect(await report("Another")).toBe(false);
    g1.open();
    await first;
    expect(st().sessions).toHaveLength(1);
  });
});

describe("stopped", () => {
  it("while it reads: what was read is kept, and written from without a search", async () => {
    let n = 0;
    const g1 = gate();
    // The third search does not come back.
    Object.defineProperty(hold, "search", { configurable: true, get: () => (++n === 3 ? g1.shut : undefined) });
    const run = report();
    await until(() => searched.length === 3 && (st().rounds[0]?.read ?? 0) >= 2);
    store.stopResearch();
    await run;
    const r = st().rounds[0];
    expect(r).toMatchObject({ state: "stopped", kept: true, report: "" });
    // A search that was never made is not shown as made.
    expect(r.trace.steps[0].looks.map((l) => l.state)).toEqual(["done", "done", "done"]);
    g1.open();
    await new Promise((d) => setTimeout(d, 20));
    expect(st().rounds[0].trace).toEqual(r.trace);

    const before = searched.length;
    await store.startResearch({ kind: "report", topic: r.topic, depth: r.depth, from: r }, MODEL, r.topic);
    expect(searched).toHaveLength(before);
    expect(st().rounds).toHaveLength(1);
    expect(st().rounds[0]).toMatchObject({ id: r.id, state: "done" });
    expect(asked[asked.length - 1].last).toContain("Ningbo");
  });

  it("part of the way through writing: what is there stays, and can be asked about", async () => {
    const g1 = gate();
    hold.write = g1.shut;
    const run = report();
    await until(() => !!st().rounds[0]?.report);
    store.stopResearch();
    g1.open();
    await run;
    expect(st().rounds[0]).toMatchObject({ state: "stopped", kept: true });
    expect(st().rounds[0].report).toContain("Small series");
    await ask("What about the cold?");
    expect(st().rounds[1]).toMatchObject({ kind: "ask", state: "done", report: "Worse than when warm [1]." });
    expect(asked[asked.length - 1].thread).toBe(4);
  });

  it("told to write now, it looks no further", async () => {
    let n = 0;
    const g1 = gate();
    Object.defineProperty(hold, "search", { configurable: true, get: () => (++n === 3 ? g1.shut : undefined) });
    const run = report();
    await until(() => searched.length === 3 && (st().rounds[0]?.read ?? 0) >= 2);
    store.writeResearchNow();
    await run;
    expect(st().rounds[0]).toMatchObject({ state: "done" });
    expect(asked.map((a) => a.kind)).toEqual(["plan", "write"]);
    g1.open();
  });

  it("asked again, one that came to nothing gives its place", async () => {
    const g1 = gate();
    hold.search = g1.shut;
    const run = report();
    await until(() => searched.length === 1);
    store.stopResearch();
    await run;
    hold.search = undefined;
    g1.open();
    await report();
    expect(st().rounds).toHaveLength(1);
    expect(st().rounds[0].state).toBe("done");
    expect(disk.rounds).toHaveLength(1);
  });

  it("with no network, says so rather than that there is nothing to find", async () => {
    offline = "no network";
    await report();
    expect(st().rounds[0]).toMatchObject({ state: "failed", nothing: false, error: "no network" });
  });
});

describe("asked about", () => {
  it("goes on from the report as it was told, and searches only where that does not say", async () => {
    await report();
    const before = searched.length;
    await ask("What about the cold?");
    expect(searched).toHaveLength(before);
    say.judge = "Question: What does one cost today\nSearch: cell price today";
    await ask("And the price?");
    expect(searched.slice(before)).toEqual(["cell price today"]);
    expect(st().rounds.map((r) => r.kind)).toEqual(["report", "ask", "ask"]);
    // Report, its answer, then each question with its own: word for word as
    // it was, so that the engine has read it already.
    const last = asked[asked.length - 1];
    expect(last.thread).toBe(6);
    expect(last.system).toBe(asked.find((a) => a.kind === "write")!.system);
  });

  it("asked to rework the report, all of it is given and nothing is searched, whatever was said since", async () => {
    await report();
    say.judge = "Question: Its conclusions in one sentence\nRework";
    say.rework = "Cars get it in 2027 [1].";
    const before = searched.length;
    await ask("In one sentence");
    let last = asked[asked.length - 1];
    expect(last).toMatchObject({ kind: "rework", thread: 4 });
    expect(st().rounds[1]).toMatchObject({ report: "Cars get it in 2027 [1].", state: "done" });
    expect(st().rounds[1].sources).toHaveLength(1);
    // In a window the thread no longer fits, the report is told again whole.
    const { sessionId } = st();
    await restart();
    store.openResearch(sessionId);
    await until(() => !st().opening);
    await store.startResearch({ kind: "ask", topic: "In one sentence" }, { ...(MODEL as object), name: "Other.gguf", nCtx: 1200 } as never, "x");
    last = asked[asked.length - 1];
    expect(last).toMatchObject({ kind: "rework", thread: 2 });
    expect(last.last).toContain("## What it costs");
    // Its numbers are still the report's.
    const again = st().rounds[2];
    expect(again.sources[0].url).toBe(st().rounds[0].sources[0].url);
    expect(again.sources[0].snippet).toContain("Ningbo");
    expect(searched).toHaveLength(before);
  });

  it("after a restart, from what is on the disk", async () => {
    await report();
    const { sessionId } = st();
    await restart();
    expect(st().sessionId).toBeNull();
    store.openResearch(sessionId);
    await until(() => !st().opening);
    expect(st().rounds[0].report).toContain("Yield is six in ten");
    const before = searched.length;
    await ask("What about the cold?");
    expect(searched).toHaveLength(before);
    expect(asked[asked.length - 1].thread).toBe(4);
  });
});

describe("its sessions", () => {
  it("left while it is written, it is written on, and is news when done", async () => {
    await report("First");
    const first = st().sessionId!;
    store.openResearch(null);
    expect(st()).toMatchObject({ sessionId: null, rounds: [] });
    const g1 = gate();
    hold.write = g1.shut;
    const run = report("Second");
    await until(() => !!st().live && st().live!.stage === "write");
    const second = st().sessionId!;
    store.openResearch(first);
    await until(() => !st().opening);
    expect(st().rounds[0].topic).toBe("First");
    g1.open();
    await run;
    expect(st().rounds[0].topic).toBe("First");
    expect(st().news).toEqual([second]);
    store.openResearch(second);
    await until(() => !st().opening);
    expect(st().rounds[0]).toMatchObject({ topic: "Second", state: "done" });
    expect(st().news).toEqual([]);
  });

  it("come back to while it is written, it is all there", async () => {
    await report("First");
    const first = st().sessionId!;
    store.openResearch(null);
    const g1 = gate();
    hold.write = g1.shut;
    const run = report("Second");
    await until(() => st().live?.stage === "write");
    const second = st().sessionId!;
    store.openResearch(first);
    store.openResearch(second);
    expect(st().rounds[0]).toMatchObject({ topic: "Second", state: "running" });
    g1.open();
    await run;
    expect(st().rounds[0].report).toContain("## What it costs");
    expect(st().news).toEqual([]);
  });

  it("deleted while it is written, it stops and leaves nothing behind", async () => {
    const g1 = gate();
    hold.search = g1.shut;
    const run = report();
    await until(() => searched.length === 1);
    await store.deleteResearch(st().sessionId!);
    g1.open();
    await run;
    expect(st()).toMatchObject({ sessionId: null, rounds: [], sessions: [], live: null, news: [] });
    expect(disk.sessions).toEqual([]);
    expect(disk.rounds).toEqual([]);
  });

  it("the app closed over it, it is a stopped one with what was read", async () => {
    const g1 = gate();
    hold.write = g1.shut;
    void report();
    await until(() => st().live?.stage === "write" && disk.material.size === 1);
    const id = st().sessionId!;
    await restart();
    store.openResearch(id);
    await until(() => !st().opening);
    expect(st().rounds[0]).toMatchObject({ state: "stopped", kept: true });
    g1.open();
  });

  it("each keeps what was typed and not sent, over a restart too", async () => {
    await report("First");
    const first = st().sessionId!;
    store.setResearchWords("half a question");
    store.openResearch(null);
    expect(st().words).toBe("");
    store.setResearchWords("a new topic");
    store.openResearch(first);
    expect(st().words).toBe("half a question");
    await until(() => !st().opening);
    expect(st().words).toBe("half a question");
    store.openResearch(null);
    expect(st().words).toBe("a new topic");
    expect(disk.sessions[0].draft).toBe("half a question");
    await restart();
    store.openResearch(first);
    await until(() => !st().opening);
    expect(st().words).toBe("half a question");
  });
});

describe("the knowledge base", () => {
  it("has one report for the same files, and its questions are not searched on the web", async () => {
    await store.askKnowledge("d1");
    expect(st()).toMatchObject({ sessionId: null, kind: "kb", due: "d1" });
    await store.startResearch({ kind: "kb", topic: "", zh: false }, MODEL, "Knowledge base");
    const id = st().sessionId!;
    expect(st().sessions[0]).toMatchObject({ kind: "kb", title: "The notes" });
    await ask("Where is the line?");
    expect(searched).toEqual([]);
    store.openResearch(null);
    await store.askKnowledge("d1");
    await until(() => !st().opening);
    expect(st()).toMatchObject({ sessionId: id, due: null });
    expect(st().rounds).toHaveLength(2);
    // Other files, another report.
    await store.askKnowledge("d1,d2");
    expect(st()).toMatchObject({ sessionId: null, due: "d1,d2" });
  });
});
