/** `chaty-headless acp --setup`, in a terminal: a model to work with, of
 *  those Chaty's own "Set up for me" offers for this machine. */

import { dlGet, onDownloadDone } from "../lib/downloads";
import { hfErrorText } from "../lib/hfError";
import { detectLang, lookup } from "../lib/i18n";
import { hfModelDetail, setHfEndpoint } from "../lib/ipc";
import { budgetGb, defaultBuild, plan, type Build, type SetupModel } from "../lib/setupCatalog";
import { runStoreDownload, storeTaskId } from "../lib/storeDownload";
import { call, heard, host } from "./env";
import type { ChatModel } from "./options";

const print = (text: string) => host.say(text);
const gb = (n: number) => (n >= 10 ? n.toFixed(0) : n.toFixed(1));

/** Text no wider than a terminal, each line set in. */
export function wrap(text: string, width: number, indent: string): string {
  const lines: string[] = [];
  let line = "";
  let used = 0;
  // A Chinese character takes two columns, and a line may break after it.
  for (const word of text.match(/[\u2e80-\uffef]|[^\s\u2e80-\uffef]+\s*|\s+/g) ?? []) {
    const w = [...word.trimEnd()].reduce((n, c) => n + (/[\u2e80-\uffef]/.test(c) ? 2 : 1), 0);
    if (used + w > width - indent.length && line) {
      lines.push(line.trimEnd());
      line = "";
      used = 0;
    }
    line += word;
    used += w + (word.length - word.trimEnd().length);
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines.map((l) => indent + l).join("\n");
}

export function bar(done: number, total: number, width = 30): string {
  const at = total > 0 ? Math.min(1, done / total) : 0;
  const n = Math.round(at * width);
  return `[${"#".repeat(n)}${".".repeat(width - n)}] ${String(Math.floor(at * 100)).padStart(3)}%  ${(done / 1e9).toFixed(1)} / ${(total / 1e9).toFixed(1)} GB`;
}

export function setup(): void {
  let answer: ((line: string) => void) | null = null;
  heard.line = (line) => answer?.(String(line).trim());
  const ask = (q: string) =>
    new Promise<string>((resolve) => {
      print(q);
      answer = (l) => {
        answer = null;
        resolve(l);
      };
    });
  void run(ask)
    .catch((e) => print(`\n${String(e)}\n`))
    .finally(() => host.exit());
}

async function run(ask: (q: string) => Promise<string>): Promise<void> {
  const shared = await call<{ values: Record<string, string> }>("acp_settings");
  for (const [k, v] of Object.entries(shared.values)) localStorage.setItem(k, v);
  const lang = detectLang();
  const zh = lang === "zh";
  try {
    setHfEndpoint((JSON.parse(shared.values["chaty.settings"] ?? "{}") as { hfEndpoint?: string }).hfEndpoint);
  } catch {
    /* the official one */
  }
  const hw = await call<{ ramMb: number; cpu: string; gpu?: { name: string; kind: string; vramMb: number } | null }>("get_hardware_info");
  const mac = host.os === "macos";
  const budget = budgetGb(hw, mac);
  const have = await call<ChatModel[]>("acp_models");

  print(zh ? "\nChaty 用这台电脑上的模型工作,不需要账号。\n" : "\nChaty works with models on this computer. No account is needed.\n");
  print(`${hw.gpu?.name ?? hw.cpu} · ${Math.round(hw.ramMb / 1024)} GB · ${zh ? `可给模型约 ${gb(budget)} GB` : `about ${gb(budget)} GB for a model`}\n`);
  if (have.length) {
    print(zh ? `\n已经装好 ${have.length} 个对话模型,可以直接用了:\n` : `\n${have.length === 1 ? "One chat model is" : `${have.length} chat models are`} installed, and ready to use:\n`);
    for (const m of have.slice(0, 8)) print(`  · ${m.name}\n`);
    if (have.length > 8) print(`  · … +${have.length - 8}\n`);
  }

  // Working in a project takes a model that calls tools and edits well.
  const p = plan("chat", budget, mac);
  const offers = [p.lead, ...p.more]
    .filter((m): m is SetupModel => !!m && m.caps.includes("code"))
    .slice(0, 5)
    .map((m) => ({ m, b: defaultBuild(m, budget, mac) as Build }));
  if (!offers.length) {
    print(zh ? "\n推荐的模型都超过了这台电脑的内存。可以在 Chaty 的模型商店里找更小的。\n" : "\nEvery recommended model is larger than this computer's memory. Chaty's model store has smaller ones.\n");
    return;
  }
  print(zh ? "\n适合这台电脑的模型:\n" : "\nModels that suit this computer:\n");
  offers.forEach(({ m, b }, i) => {
    print(`\n  ${i + 1}  ${m.name} · ${b.label} · ${gb(b.gb)} GB${i === 0 ? (zh ? "  (推荐)" : "  (recommended)") : ""}\n`);
    print(`${wrap(zh ? m.bestZh : m.bestEn, 76, "     ")}\n`);
  });
  for (;;) {
    const line = await ask(
      have.length
        ? zh ? "\n输入编号下载,直接回车结束: " : "\nType a number to download one, or press Enter to finish: "
        : zh ? "\n输入编号下载(直接回车下载 1,q 退出): " : "\nType a number to download one (Enter for 1, q to leave): ",
    );
    if (/^q/i.test(line) || (!line && have.length)) return;
    const chosen = offers[line ? Number(line) - 1 : 0];
    if (!chosen) {
      print(zh ? `请输入 1 到 ${offers.length}。\n` : `Type a number from 1 to ${offers.length}.\n`);
      continue;
    }
    if (await get(chosen.b, zh, (msg) => hfErrorText(msg, (k, v) => lookup(k, lang, v)))) return;
  }
}

/** Download a build as the model store does; whether it is there now. */
async function get(b: Build, zh: boolean, explain: (msg: string) => string): Promise<boolean> {
  print("\n");
  let id = "";
  const done = new Promise<void>((r) => onDownloadDone(() => r()));
  try {
    const detail = await hfModelDetail(b.repo, b.format);
    const qi = b.format === "mlx" ? 0 : detail.quants.findIndex((q) => q.label === b.quant);
    if (!detail.quants[qi]) throw new Error(zh ? `${b.repo} 里已经没有这个版本了` : `${b.repo} no longer has this build`);
    id = storeTaskId(detail, qi);
    const going = runStoreDownload(detail, qi);
    const tick = setInterval(() => {
      const t = dlGet(id);
      if (t?.state === "running") print(`\r${bar(t.done, t.total)}   `);
    }, 500);
    await going;
    clearInterval(tick);
    const t = dlGet(id);
    if (t?.state !== "done") throw new Error(t?.error || (zh ? "下载没有完成" : "the download did not finish"));
    await Promise.race([done, Promise.resolve()]);
    print(`\r${bar(t.total, t.total)}   \n`);
    print(zh ? "\n下载好了。回到编辑器就可以开始了。\n" : "\nDone. Go back to your editor and start.\n");
    return true;
  } catch (e) {
    print(`\n${explain(e instanceof Error ? e.message : String(e))}\n`);
    return false;
  }
}
