// The canvas in each of its states, without an app or a model round it.
// Served by plain vite at /canvas-harness.html — no Tauri needed.
import React, { useEffect, useMemo, useState } from "react";
import ReactDOM from "react-dom/client";
import "../App.css";
import { LangProvider } from "../lib/i18n";
import { ConfirmProvider } from "../components/ConfirmModal";
import { CanvasPage } from "../components/CanvasPage";
import type { Canvas } from "../components/useCanvas";
import type { CanvasTask, CanvasVersion } from "../lib/canvasTask";
import { applyEdits, editsOf } from "../lib/canvasEdit";
import { applyCodeTheme } from "../lib/codeTheme";
import { CAFE_EVENING, CAFE_PAGE, CAFE_PLAN, inChinese } from "../lib/canvasDemo";

const params = new URLSearchParams(location.search);
const zh = params.get("lang") === "zh";

const ASK = zh ? "改成夜间的氛围，再加几句熟客的评价" : "Give it an evening mood, and add a few words from the regulars";
const PLAN = CAFE_PLAN[zh ? "zh" : "en"];
const PICKED = zh ? ["<h1> 极光之下，清晨更有滋味。"] : ["<h1> Mornings taste…"];

const said = (text: string) => (zh ? inChinese(text) : text);
// ?big=40: a page that many shelves longer, to measure how it goes as it is
// changed.
const card = (n: number, k: number) => `      <div class="card"><h3>Bean ${n}.${k}</h3><p>Washed, ${k + 8} days rested.</p><span class="price">${k + 9} kr</span></div>`;
const shelf = (n: number) =>
  `  <section class="menu">\n    <h2>Shelf ${n}</h2>\n    <div class="grid">\n${Array.from({ length: 24 }, (_, k) => card(n, k)).join("\n")}\n    </div>\n  </section>\n`;
const FOOT = '  <footer id="visit">';
const SHELVES = Array.from({ length: Number(params.get("big") ?? 0) }, (_, n) => shelf(n + 1)).join("");
const V1 = said(CAFE_PAGE.replace(FOOT, SHELVES + FOOT));
const PATCH_STREAM = said(CAFE_EVENING);
const V2 = applyEdits(V1, editsOf(PATCH_STREAM, true)).html;
// Half way through the second of its blocks.
const HALF = zh ? "晚点来也好，六点" : "Come late — the lamps";
const SCAN_FREEZE = PATCH_STREAM.indexOf(HALF) + HALF.length;

// Each state of the page by its address, for pictures and for looking at:
// ?stage=start|planning|ready|adjust|writing|again|done|hand|missed|failed|error
// &view=code|diff|console|edit &theme=light &lang=zh &chrome=hide
const stage = params.get("stage") ?? "start";
localStorage.setItem("chaty.lang", params.get("lang") ?? "en");
if (params.get("split")) localStorage.setItem("chaty.canvasLayout", JSON.stringify({ codePct: Number(params.get("split")) }));
document.documentElement.dataset.os = "macos";

const LONG_ERROR =
  "TypeError: undefined is not an object (evaluating 'document.querySelector(\"#newsletter-signup-form-with-a-rather-long-identifier\").addEventListener') while running https://aurora.example/static/js/reservation-widget-7f5d680c0ffee.chunk.js?version=2027-01-01T00:00:00.000Z&integrity=sha384-oqVuAfXRKap7fdgcCY5uykM6+R9GqQ8K";
const BROKEN = V1.replace("</body>", `<script>\n  setTimeout(function () { throw new Error(${JSON.stringify(LONG_ERROR)}); }, 50);\n</script>\n</body>`);

function boot(): { versions: CanvasVersion[]; task: CanvasTask | null; stream: string | null } {
  const first: CanvasVersion = { html: stage === "error" ? BROKEN : V1, note: "v1", kind: "first" };
  const edited: CanvasVersion = { html: V2, note: ASK, kind: "edit", ask: ASK, plan: PLAN, from: 0 };
  const task: CanvasTask = { kind: "edit", from: 0, ask: ASK, picked: [], talk: [], stage: "planning", draft: "" };
  const plan = { role: "assistant" as const, text: PLAN };
  const more = { role: "user" as const, text: zh ? "底色别太深，评价放三条" : "Not too dark, and three quotes" };
  switch (stage) {
    case "planning": return { versions: [first], task: { ...task, draft: params.get("draft") === "0" ? "" : PLAN.slice(0, 90) }, stream: null };
    case "ready": return { versions: [first], task: { ...task, talk: [plan], stage: "ready", picked: params.get("picked") ? [{ name: PICKED[0], html: "" }] : [] }, stream: null };
    case "adjust": return { versions: [first], task: { ...task, talk: [plan, more, plan], stage: "ready" }, stream: null };
    case "writing":
    case "again": return { versions: [first], task: { ...task, talk: [plan], stage: "writing", step: stage === "again" ? "again" : undefined }, stream: PATCH_STREAM.slice(0, SCAN_FREEZE) };
    case "done": return { versions: [first, edited], task: null, stream: null };
    case "hand": return { versions: [first, edited, { html: V2.replace("Evenings", "Late evenings"), note: "", kind: "hand", from: 1 }, { html: V1.replace("Mornings", "Sundays"), note: "", kind: "fix", ask: LONG_ERROR, from: 0 }], task: null, stream: null };
    case "missed": return { versions: [first, { ...edited, missed: 2 }], task: null, stream: null };
    case "failed": return { versions: [first], task: { ...task, talk: [plan], stage: "failed", failed: { at: "write", why: zh ? "模型交回的页面和原来一样。说得具体一点再试试。" : "The page came back as it was. Try saying it more specifically." } }, stream: null };
    default: return { versions: [first], task: null, stream: null };
  }
}

function Harness() {
  const start = useMemo(boot, []);
  const [versions, setVersions] = useState(start.versions);
  const [index, setIndex] = useState(start.versions.length - 1);
  const [task, setTask] = useState(start.task);
  const [stream, setStream] = useState(start.stream);
  const [open, setOpen] = useState(true);
  const [planFirst, setPlanFirst] = useState(true);
  const busy = task?.stage === "planning" || task?.stage === "writing";
  const w = window as unknown as Record<string, unknown>;
  // A browser pane holds back the timers of a tab in the background: the
  // writing is stepped from outside.
  w.__simTo = (n: number) => setStream(PATCH_STREAM.slice(0, n));
  w.__simLen = PATCH_STREAM.length;
  w.__land = () => {
    setStream(null);
    setTask(null);
    setVersions((vs) => [...vs, { html: V2, note: ASK, kind: "edit", ask: ASK, plan: PLAN, from: index }]);
    setIndex(versions.length);
  };
  const canvas: Canvas = {
    key: "demo", session: 1, versions, index, task, stream, busy,
    open: () => true,
    select: setIndex,
    send: (text, picked) => {
      const cur = task;
      if (cur?.stage === "ready" && !text) return setTask({ ...cur, stage: "writing" }), setStream(""), true;
      if (cur?.stage === "ready") return setTask({ ...cur, talk: [...cur.talk, { role: "user", text }], stage: "planning" }), true;
      setTask({ kind: "edit", from: index, ask: text, picked, talk: [], stage: planFirst ? "planning" : "writing", draft: "" });
      return true;
    },
    go: () => (setTask((c) => c && { ...c, stage: "writing" }), setStream("")),
    drop: () => setTask(null),
    retry: () => setTask((c) => c && { ...c, stage: "writing" }),
    fix: (ask) => setTask({ kind: "fix", from: index, ask, picked: [], talk: [], stage: "writing", draft: "" }),
    stop: () => {
      const cur = task;
      setTask(cur?.talk.length ? { ...cur, stage: "ready" } : null);
      return cur && !cur.talk.length ? { text: cur.ask, picked: cur.picked } : null;
    },
    hand: (html) => (setVersions((vs) => [...vs, { html, note: "", kind: "hand", from: index }]), setIndex(versions.length)),
    reset: () => (setVersions((vs) => vs.slice(0, 1)), setIndex(0)),
  };
  // The views other than the talk, by the buttons that open them.
  useEffect(() => {
    const view = params.get("view");
    const names: Record<string, RegExp> = { code: /^(Code|代码)$/, edit: /^(Code|代码)$/, diff: /^(Changes|变更)$/, console: /^(Console|控制台)/ };
    const press = (re: RegExp) => [...document.querySelectorAll<HTMLButtonElement>(".codepane .cvp-head button")].find((b) => re.test(b.textContent?.trim() ?? ""))?.click();
    if (view && names[view]) setTimeout(() => press(names[view]), 50);
    if (view === "edit") setTimeout(() => press(/^(Edit|编辑)$/), 150);
  }, []);

  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
      {open ? null : <button onClick={() => setOpen(true)}>reopen</button>}
      <CanvasPage
        canvas={canvas}
        open={open}
        shown
        held={params.get("held")}
        planFirst={planFirst}
        onPlanFirst={setPlanFirst}
        onExport={() => {}}
        onOpenExternal={() => {}}
        onBack={() => setOpen(false)}
      />
    </div>
  );
}

const bootLight = params.get("theme") === "light";
document.documentElement.dataset.theme = bootLight ? "light" : "dark";
applyCodeTheme("chaty", bootLight);
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <LangProvider>
      <ConfirmProvider>
        <Harness />
      </ConfirmProvider>
    </LangProvider>
  </React.StrictMode>,
);
