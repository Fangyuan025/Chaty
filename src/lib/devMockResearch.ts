// Deep Research in the browser preview: its sessions, what a search finds, and
// what the model says at each step, for looking at the page without a model
// or a network.

interface MockSession {
  id: string;
  title: string;
  kind: "web" | "kb";
  createdAt: number;
  updatedAt: number;
  pinned: boolean;
  draft: string;
}
interface MockRound {
  id: string;
  sessionId: string;
  topic: string;
  report: string;
  data: string;
  createdAt: number;
}

const zhUi = () => (localStorage.getItem("chaty.lang") ?? navigator.language).startsWith("zh");
const DAY = 86_400_000;
let seeded = false;
const sessions: MockSession[] = [];
const rounds: MockRound[] = [];
const material = new Map<string, string>();

function seed() {
  if (seeded) return;
  seeded = true;
  if (new URLSearchParams(location.search).get("research") === "none") return;
  const zh = zhUi();
  const now = Date.now();
  const put = (id: string, title: string, ago: number, kind: "web" | "kb", report: string, ask?: [string, string]) => {
    const at = now - ago;
    sessions.push({ id, title, kind, createdAt: at, updatedAt: at, pinned: id === "res-nas", draft: "" });
    const looks = ["example.org", "docs.example", "lab.example"];
    const data = (over: object) =>
      JSON.stringify({
        kind: kind === "kb" ? "kb" : "report",
        depth: "standard",
        state: "done",
        trace:
          kind === "kb"
            ? { questions: [], steps: [] }
            : {
                questions: zh ? ["现在走到哪一步", "主要的难点是什么", "成本和时间表"] : ["Where things stand", "What holds it back", "Cost and timetable"],
                steps: [{ gaps: [], looks: [{ q: title, state: "done", found: 10, sites: looks }] }],
              },
        sources: hits(title, zh).slice(0, 5).map((h) => ({ title: h.title, url: kind === "kb" ? "" : h.url, snippet: h.snippet })),
        read: kind === "kb" ? 0 : 3,
        kept: true,
        ms: 83_000,
        by: "Qwen3.5-9B-Q8_0",
        ...over,
      });
    rounds.push({ id: `${id}-1`, sessionId: id, topic: kind === "kb" ? "" : title, report, data: data({}), createdAt: at });
    if (ask) rounds.push({ id: `${id}-2`, sessionId: id, topic: ask[0], report: ask[1], data: data({ kind: "ask", trace: { questions: [], steps: [] }, sources: [hits(title, zh)[0]] }), createdAt: at + 1000 });
  };
  put("res-caffeine", zh ? "咖啡因如何影响睡眠" : "How caffeine affects sleep", 2 * 3_600_000, "web", researchReport(zh, false), [
    zh ? "下午几点以后就不该喝了？" : "How late in the day is too late?",
    zh ? "多数资料给出的界线是睡前 6 小时 [1]。代谢慢的人要再提前两三个小时。" : "Most sources put the line at six hours before bed [1]; two or three more for those who clear it slowly.",
  ]);
  put("res-nas", zh ? "家用 NAS：自己组还是买成品" : "A home NAS, built or bought", 3 * DAY, "web", researchReport(zh, false));
  put("res-kb", zh ? "离线优先的产品，两套引擎，一个索引" : "An offline-first product on two engines", DAY, "kb", researchReport(zh, true));
}

/** What each site has on it: a title, and a page of its own (one that says
 *  what another did is left out of a report's sources). */
const SITES: Record<string, { zh: [string, string]; en: [string, string] }> = {
  "batterynotes.example": {
    zh: ["2026 固态电池进度盘点：谁在试产，谁还在送样", "全固态电池仍以试产线和送样为主。\n\n2026 年有四家厂商的全固态试产线投入运行，最大的一条年产能 0.2 GWh。半固态电池已经量产装车。"],
    en: ["Solid-state batteries in 2026: who is piloting, who is sampling", "All-solid-state cells are still pilot lines and samples.\n\nFour makers have an all-solid pilot line running in 2026, the largest at 0.2 GWh a year. Semi-solid packs are in volume production."],
  },
  "cells.example.org": {
    zh: ["半固态电池装车清单与实测能量密度", "目前在售的半固态车型有十一款，电池包能量密度在 260 到 300 Wh/kg 之间。\n\n电解液占比 5% 到 10%，低温下的表现比液态电池好。"],
    en: ["Cars with semi-solid packs, and their measured energy density", "Eleven models on sale carry a semi-solid pack, at 260 to 300 Wh/kg.\n\nThey hold 5 to 10 percent liquid electrolyte and do better in the cold than liquid cells."],
  },
  "evreview.example": {
    zh: ["固态电池成本拆解：钱花在了哪里", "硫化物电解质占电芯成本的一半以上，干燥环境又占去两成。\n\n按试产规模计算，每千瓦时的成本是液态电池的四到六倍。"],
    en: ["What a solid-state cell costs, part by part", "Sulfide electrolyte is over half the cost of a cell, and dry rooms another fifth.\n\nAt pilot scale a kilowatt-hour costs four to six times what a liquid cell does."],
  },
  "materials-lab.example": {
    zh: ["硫化物电解质的界面阻抗：五百次循环后的变化", "固体与固体之间的接触随体积变化而松动，界面阻抗在五百次循环后上升近一倍。\n\n加压装配能缓解，但压力要保持在 5 MPa 以上。"],
    en: ["Interface resistance in sulfide cells after five hundred cycles", "Solid against solid works loose as the cell swells and shrinks, and interface resistance nearly doubles after 500 cycles.\n\nPressure helps, if it is kept above 5 MPa."],
  },
  "gridwatch.example": {
    zh: ["试产线良率调查：六成是目前的平均水平", "2026 年的全固态试产线良率平均约为六成，装车项目要求九成以上。\n\n主要的损失来自电解质膜的裂纹。"],
    en: ["Pilot-line yield: six cells in ten is the average", "All-solid pilot lines yield about 60 percent in 2026, where a car programme asks for over 90.\n\nMost of the loss is cracks in the electrolyte film."],
  },
  "journal.example.net": {
    zh: ["氧化物、聚合物与硫化物：三条路线的对比综述", "氧化物稳定但脆，难以做成大面积的薄膜；聚合物容易加工，室温电导率却低两个数量级。\n\n硫化物的电导率最高，对水汽敏感。"],
    en: ["Oxide, polymer and sulfide electrolytes compared: a review", "Oxides are stable but brittle, and hard to make into large thin films; polymers are easy to process, with conductivity two orders lower at room temperature.\n\nSulfides conduct best and cannot stand moisture."],
  },
  "carnews.example": {
    zh: ["各车企的全固态装车时间表", "多家厂商把小批量装车定在 2027 年，规模化则指向 2030 年之后。\n\n这些日期来自厂商公告，其中两家此前已经推迟过。"],
    en: ["When each maker says it will put all-solid cells in cars", "Several makers put small series in cars in 2027 and volume after 2030.\n\nThe dates are from their own announcements, and two of them have been put back before."],
  },
  "patents.example": {
    zh: ["固态电池专利地图：近五年的申请趋势", "近五年全固态电池的专利申请翻了一番，日本企业的存量最多，中国企业的增量最多。\n\n与界面处理有关的占三分之一。"],
    en: ["Solid-state battery patents over the last five years", "Filings on all-solid cells doubled in five years; Japanese firms hold the most, and Chinese ones add the most.\n\nA third of them concern the interface."],
  },
};
const HOSTS = Object.keys(SITES);
function hits(q: string, zh: boolean) {
  const at = [...q].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
  return Array.from({ length: 8 }, (_, i) => {
    const host = HOSTS[(at + i * 3) % HOSTS.length];
    const [title, text] = SITES[host][zh ? "zh" : "en"];
    return { title, url: `https://${host}/${(at + i) % 9000}`, snippet: text.split("\n")[0] };
  });
}
const wait = <T,>(ms: number, v: T): Promise<T> => new Promise((r) => setTimeout(() => r(v), ms));

/** The answer to a command of Deep Research's, or undefined. */
export function handleResearch(cmd: string, args: Record<string, unknown> | undefined): unknown {
  const id = String(args?.id ?? "");
  switch (cmd) {
    case "research_session_list":
      seed();
      return [...sessions].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt).map(({ draft: _d, ...s }) => ({ ...s }));
    case "research_session_get": {
      const s = sessions.find((x) => x.id === id);
      if (!s) return null;
      const { draft, ...session } = s;
      return wait(60, { session, draft, rounds: rounds.filter((r) => r.sessionId === id).sort((a, b) => a.createdAt - b.createdAt) });
    }
    case "research_session_save": {
      const was = sessions.find((x) => x.id === id);
      if (was) was.updatedAt = Date.now();
      else sessions.push({ id, title: String(args?.title), kind: args?.kind === "kb" ? "kb" : "web", createdAt: Date.now(), updatedAt: Date.now(), pinned: false, draft: "" });
      return null;
    }
    case "research_session_rename":
    case "research_session_set_pinned":
    case "research_session_draft": {
      const s = sessions.find((x) => x.id === id);
      if (s && cmd.endsWith("rename")) s.title = String(args?.title);
      if (s && cmd.endsWith("pinned")) s.pinned = !!args?.pinned;
      if (s && cmd.endsWith("draft")) s.draft = String(args?.draft);
      return null;
    }
    case "research_session_delete":
      sessions.splice(0, sessions.length, ...sessions.filter((x) => x.id !== id));
      rounds.splice(0, rounds.length, ...rounds.filter((r) => r.sessionId !== id));
      return null;
    case "research_session_search": {
      const q = String(args?.query ?? "").toLowerCase();
      return [...new Set(rounds.filter((r) => `${r.topic}\n${r.report}`.toLowerCase().includes(q)).map((r) => r.sessionId))];
    }
    case "research_round_save": {
      const r = args?.round as MockRound;
      if (!sessions.some((s) => s.id === r.sessionId)) return false;
      const at = rounds.findIndex((x) => x.id === r.id);
      if (at >= 0) rounds[at] = r;
      else rounds.push(r);
      if (typeof args?.material === "string") material.set(r.id, args.material);
      return true;
    }
    case "research_round_delete":
      rounds.splice(0, rounds.length, ...rounds.filter((r) => r.id !== id));
      return null;
    case "research_material":
      return rounds.filter((r) => r.sessionId === args?.sessionId && material.has(r.id)).map((r) => ({ id: r.id, material: material.get(r.id) }));
    case "research_history_clear":
      sessions.length = rounds.length = 0;
      return null;
    case "web_search": {
      const q = String(args?.query ?? "");
      return wait(args?.patient ? 700 : 300, hits(q, /[一-龥]/.test(q)));
    }
    case "fetch_page_ex": {
      const url = String(args?.url ?? "");
      if (!/\.example/.test(url)) return undefined;
      const [title, body] = SITES[new URL(url).hostname]?.[zhUi() ? "zh" : "en"] ?? ["", ""];
      const text = `# ${title}\n\n${body}`;
      return wait(300 + (url.length % 7) * 160, { url, kind: "markdown", contentType: "text/html", title: "", text, truncated: false, links: [], images: [], bytes: null });
    }
  }
  return undefined;
}

/** What the model answers a prompt of Deep Research's, or null. */
export function researchReply(messages: { role: string; content: string }[]): string | null {
  const sys = messages.find((m) => m.role === "system")?.content ?? "";
  const last = messages[messages.length - 1]?.content ?? "";
  const zh = /[一-龥]/.test(sys);
  if (/接着上面的报告，回答这个问题|Going on from the report above, answer this/.test(last))
    return zh
      ? "如果现在就要用车，不必等。2027 年装车的只是小批量，价格也不会便宜 [1][3]。\n\n值得等的只有一种情况：手上的车还能开三四年，而且在意低温续航——那是固态电池最先见效的地方 [2]。"
      : "If you need a car now, do not wait. What reaches cars in 2027 is a small series, and it will not be cheap [1][3].\n\nIt is worth waiting only if the one you have will do for three or four more years and range in the cold matters to you, which is where solid-state helps first [2].";
  if (/对整篇报告的一个新要求|new request, for the whole of the report/.test(last) && /要求：.*表|The request:.*table/i.test(last))
    return zh
      ? "| 时间 | 厂商 | 要做的事 |\n|---|---|---|\n| 2027 | **丰田**<br>**日产** | 小批量装车 [1]<br>试产线扩到 GWh 级 [2] |\n| 2030 | 多数厂商 | 规模化，电导率 10<sup>-2</sup> S/cm [4] |"
      : "| When | Who | What |\n|---|---|---|\n| 2027 | **Toyota**<br>**Nissan** | Small series in cars [1]<br>Pilot lines at GWh scale [2] |\n| 2030 | Most makers | Volume, at 10<sup>-2</sup> S/cm [4] |";
  if (/对整篇报告的一个新要求|new request, for the whole of the report/.test(last))
    return zh
      ? "全固态电池还在试产，2027 年前后才会小批量装车 [1][3]。卡住它的是界面阻抗、成本和良率 [4][5]。近两年能买到的大多是半固态，不必为它推迟换车。"
      : "All-solid-state cells are still on pilot lines, with small series in cars around 2027 [1][3]. The interface, cost and yield hold them back [4][5]. What is on sale before then is mostly semi-solid, and no reason to put off a car.";
  if (/你在为一次深度研究定计划|You are planning a piece of deep research/.test(sys))
    return zh
      ? "问题：全固态电池现在走到了哪一步\n搜索：固态电池 量产 进度 2026\n问题：几条技术路线各卡在哪里\n搜索：硫化物电解质 界面阻抗\n搜索：氧化物 聚合物 固态电池 对比\n问题：成本和良率是多少\n搜索：固态电池 成本 每千瓦时\n问题：什么时候能买到装它的车\n搜索：固态电池 装车 时间表 2027"
      : "Question: How far along all-solid-state cells are today\nSearch: solid-state battery production progress 2026\nQuestion: Where each of the technical routes is stuck\nSearch: sulfide electrolyte interface resistance\nSearch: oxide vs polymer solid-state battery\nQuestion: What they cost and what the lines yield\nSearch: solid-state battery cost per kWh\nQuestion: When a car with one can be bought\nSearch: solid-state battery cars timeline 2027";
  if (/正在检查手上的资料够不够写报告|checking whether what has been found is enough/.test(sys)) {
    if ((/(?:已经搜过|Already searched): (.*)$/m.exec(last)?.[1].match(/[；;]/g) ?? []).length > 5) return zh ? "足够" : "Enough";
    return zh
      ? "缺口：半固态电池已经装在哪些车上\n搜索：半固态电池 装车 车型\n缺口：低温和循环寿命的实测数据\n搜索：固态电池 低温 循环寿命 实测"
      : "Gap: Which cars already carry semi-solid packs\nSearch: semi-solid battery cars on sale\nGap: Measured cycle life and performance in the cold\nSearch: solid-state battery cycle life cold test";
  }
  if (/用户读完研究报告，接着问了一个问题|has read a research report and asks something more/.test(sys)) {
    if (/三句话|重写|总结|翻译|表格?$|three sentences|rewrite|summar|translate|table$/i.test(last)) return zh ? "问题：用三句话重写报告的结论\n改写" : "Question: The report's conclusions in three sentences\nRework";
    const q = /(?:用户的问题|The user asks): (.+)/.exec(last)?.[1] ?? "";
    return zh ? `问题：${q}\n${/价格|价钱/.test(q) ? "搜索：固态电池 车型 售价" : "足够"}` : `Question: ${q}\n${/price/i.test(q) ? "Search: solid-state battery car price" : "Enough"}`;
  }
  if (/写一篇综述|writing an overview of the files/.test(sys)) return researchReport(zh, true);
  if (/根据搜集到的资料写研究报告|writing a report from the material/.test(sys)) return researchReport(zh, false);
  return null;
}

export function researchReport(zh: boolean, kb: boolean): string {
  if (kb)
    return zh
      ? "# 离线优先的产品，两套引擎，一个索引\n\n## 整体概览\n\n知识库由两份文档组成：产品需求定下离线优先的边界，架构笔记说明它怎么落地 [1][2]。\n\n## 关键要点\n\n- **断网可用**：每项功能都不依赖网络，导入、引用、报告都在本机完成 [1]。\n- **两套引擎一个协议**：上层不需要知道模型由谁在跑 [2]。\n- **向量与关键词并存**：两种排序合并后再取片段 [2]。\n\n## 文件之间的关联\n\n需求里的“逐文件引用”，对应架构中索引按文件保存片段的做法 [1][2]。\n\n## 结论\n\n两份文档互相印证，暂无冲突之处。"
      : "# An offline-first product on two engines and one index\n\n## Overview\n\nThe knowledge base holds two documents: the requirements draw the line at offline first, and the architecture notes say how it is met [1][2].\n\n## Key points\n\n- **Works with the network off**: importing, citing and reporting all happen on the machine [1].\n- **Two engines, one protocol**: nothing above them knows which one runs a model [2].\n- **Vectors and words side by side**: the two rankings are merged before a passage is taken [2].\n\n## How the files relate\n\nThe citations per file asked for in the requirements rest on an index that keeps its passages by file [1][2].\n\n## Conclusion\n\nThe two agree, and nothing in them is at odds.";
  return zh
    ? "# 固态电池离量产还有多远\n\n全固态电池已走出实验室，进入小批量试产。真正的分水岭在 2027 年前后：届时能否把良率和成本压到可以装车的水平 [1][3]。\n\n## 现在走到哪一步\n\n半固态方案已经装车，全固态仍以样品和试产线为主 [2]。三条技术路线的进度并不一致：\n\n| 路线 | 优势 | 主要难点 | 进度 |\n|---|---|---|---|\n| 硫化物 | 离子电导率高 | 对空气敏感、界面阻抗 | 试产 |\n| 氧化物 | 稳定、耐高温 | 脆、难以成型 | 半固态已装车 |\n| 聚合物 | 易加工 | 室温电导率低 | 小规模应用 |\n\n## 卡在哪里\n\n- **界面**：固体与固体之间贴合不紧，充放电几百次后阻抗明显上升 [4]。\n- **成本**：目前每千瓦时的成本是液态电池的数倍，主要来自电解质和干燥环境 [3]。\n- **良率**：试产线的良率还不足以支撑大规模装车 [5]。\n\n## 时间表\n\n多家厂商把小批量装车定在 2027 年，规模化则普遍指向 2030 年之后 [1][5]。这些日期来自厂商自己的说法，历史上多次推迟。\n\n## 结论\n\n近两年能买到的“固态”大多是半固态。如果现在就要换车，没有必要为它等待。"
    : "# How far solid-state batteries are from mass production\n\nAll-solid-state cells have left the lab for pilot lines. The turning point comes around 2027, when yield and cost either reach what a car needs or do not [1][3].\n\n## Where things stand\n\nSemi-solid packs are already in cars, while all-solid cells are still samples and pilot runs [2]. The three routes are not at the same point:\n\n| Route | Strength | Main difficulty | Stage |\n|---|---|---|---|\n| Sulfide | High conductivity | Air-sensitive, interface resistance | Pilot line |\n| Oxide | Stable, takes heat | Brittle, hard to form | Semi-solid in cars |\n| Polymer | Easy to process | Low conductivity when cool | Small scale |\n\n## What holds it back\n\n- **The interface**: solid against solid does not stay in contact, and resistance climbs after a few hundred cycles [4].\n- **Cost**: several times a liquid cell per kWh, most of it in the electrolyte and the dry rooms [3].\n- **Yield**: pilot lines do not yet turn out enough good cells for a car programme [5].\n\n## The timetable\n\nSeveral makers put small series in cars in 2027 and volume after 2030 [1][5]. The dates are the makers' own, and have slipped before.\n\n## Conclusion\n\nWhat is sold as solid-state in the next two years is mostly semi-solid. For a car needed now, it is no reason to wait.";
}
