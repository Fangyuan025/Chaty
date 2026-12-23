/** What the agent loop expects of a web view, for where there is none: this
 *  script runs in QuickJS inside `chaty-headless` (src-tauri/src/acp/js.rs),
 *  which gives it `__host` and calls `__agent`. Imported before anything
 *  else. */

interface Host {
  call(id: number, cmd: string, args: string): void;
  say(line: string): void;
  log(line: string): void;
  now(): number;
  exit(): void;
  mode: string;
  os: "macos" | "windows" | "linux";
}

const g = globalThis as unknown as Record<string, unknown> & { __host: Host };
export const host: Host = g.__host;

// ── Timers ─────────────────────────────────────────────────────────────────

interface Timer {
  at: number;
  fn: () => void;
  every?: number;
}
const timers = new Map<number, Timer>();
let nextId = 1;

function setTimer(fn: () => void, ms = 0, every?: number): number {
  const id = nextId++;
  timers.set(id, { at: host.now() + Math.max(0, ms || 0), fn, every });
  return id;
}

function runTimers(): void {
  const now = host.now();
  const due = [...timers].filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at);
  for (const [id, t] of due) {
    if (!timers.has(id)) continue;
    if (t.every === undefined) timers.delete(id);
    else t.at = now + Math.max(1, t.every);
    try {
      t.fn();
    } catch (e) {
      host.log(`[agent] timer: ${String(e)}`);
    }
  }
}

function nextTimer(): number {
  let at = Infinity;
  for (const t of timers.values()) at = Math.min(at, t.at);
  return at === Infinity ? -1 : Math.max(0, at - host.now());
}

// ── Calls out ──────────────────────────────────────────────────────────────

interface Pending {
  resolve(v: unknown): void;
  reject(e: unknown): void;
  event?: (ev: unknown) => void;
}
const pending = new Map<number, Pending>();
let nextCall = 1;

/** Ask the process for something; `event` hears about it on the way. */
export function call<T = unknown>(cmd: string, args: unknown = {}, event?: (ev: never) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = nextCall++;
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, event: event as Pending["event"] });
    host.call(id, cmd, JSON.stringify(args ?? {}));
  });
}

/** Messages for the session, set by main.ts. */
export const heard: {
  line: (msg: unknown) => void;
  closed: () => void;
  /** A reply waits for another thread's to end, or waits no longer. */
  held: (on: boolean) => void;
} = { line: () => {}, closed: () => {}, held: () => {} };

g.__agent = {
  line: (text: string) => heard.line(JSON.parse(text)),
  event: (id: number, ev: string) => pending.get(id)?.event?.(JSON.parse(ev)),
  done: (id: number, good: boolean, v: string) => {
    const p = pending.get(id);
    pending.delete(id);
    if (good) p?.resolve(JSON.parse(v));
    else p?.reject(v);
  },
  closed: () => heard.closed(),
  timers: runTimers,
  nextTimer,
};

// ── The web view's globals ─────────────────────────────────────────────────

g.setTimeout ??= (fn: () => void, ms?: number) => setTimer(fn, ms);
g.setInterval ??= (fn: () => void, ms?: number) => setTimer(fn, ms, ms ?? 0);
g.clearTimeout ??= (id?: number) => void timers.delete(id ?? 0);
g.clearInterval ??= (id?: number) => void timers.delete(id ?? 0);
g.queueMicrotask ??= (fn: () => void) => void Promise.resolve().then(fn);
g.performance ??= { now: () => host.now() };

const show = (v: unknown): string =>
  v instanceof Error ? `${v.message}\n${v.stack ?? ""}` : typeof v === "string" ? v : (JSON.stringify(v) ?? String(v));
const log = (...a: unknown[]) => host.log(a.map(show).join(" "));
g.console ??= { log, info: log, warn: log, error: log, debug: () => {}, trace: () => {} };

g.window ??= globalThis;
g.navigator ??= { userAgent: host.os, platform: host.os, language: "en" };

const store = new Map<string, string>();
g.localStorage ??= {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
};

let nextCallback = 1;
g.__TAURI_INTERNALS__ ??= {
  invoke: (cmd: string, args?: Record<string, unknown>) => {
    const to = args?.onEvent as { onmessage?: (ev: unknown) => void } | undefined;
    let held = false;
    const wait = (on: boolean) => {
      if (on !== held) heard.held((held = on));
    };
    const done = call(cmd, args, to ? (ev: unknown) => {
      const type = (ev as { type?: string }).type;
      wait(type === "held");
      if (type !== "held") to.onmessage?.(ev);
    } : undefined);
    return to ? done.finally(() => wait(false)) : done;
  },
  transformCallback: () => nextCallback++,
  unregisterCallback: () => {},
  convertFileSrc: (p: string) => p,
  metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
};
g.__TAURI_OS_PLUGIN_INTERNALS__ ??= {
  platform: host.os,
  os_type: host.os,
  family: host.os === "windows" ? "windows" : "unix",
  eol: host.os === "windows" ? "\r\n" : "\n",
};

// QuickJS knows no locales; the loop asks for these two forms, and the prompt
// must read as it does in the window.
const MONTHS = "January February March April May June July August September October November December".split(" ");
const DAYS = "Sunday Monday Tuesday Wednesday Thursday Friday Saturday".split(" ");
const two = (n: number) => String(n).padStart(2, "0");

export function longDate(d: Date, zh: boolean): string {
  return zh
    ? `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日星期${"日一二三四五六"[d.getDay()]}`
    : `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

export function clock(d: Date, zh: boolean): string {
  const h = d.getHours();
  return zh ? `${two(h)}:${two(d.getMinutes())}` : `${two(h % 12 || 12)}:${two(d.getMinutes())} ${h < 12 ? "AM" : "PM"}`;
}

if (host.mode) {
  Date.prototype.toLocaleDateString = function (this: Date, loc?: unknown) {
    return longDate(this, loc === "zh-CN");
  } as typeof Date.prototype.toLocaleDateString;
  Date.prototype.toLocaleTimeString = function (this: Date, loc?: unknown) {
    return clock(this, loc === "zh-CN");
  } as typeof Date.prototype.toLocaleTimeString;
}
