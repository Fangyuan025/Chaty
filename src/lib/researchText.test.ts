import { describe, expect, it } from "vitest";
import {
  asQuery,
  headingOf,
  inTurn,
  Library,
  orderCitations,
  partsOf,
  passagesOf,
  readPlan,
  saidAgain,
  terms,
  unreadable,
  urlKey,
  withoutCitations,
  withReferences,
} from "./researchText";

describe("a page made readable", () => {
  it("keeps what it says and drops what the site says", () => {
    const page = [
      "[首页](/) [新闻](/news) [登录](/login)",
      "# 固态电池走到哪一步",
      "![](https://a.b/c.png)",
      "宁德时代计划 2027 年小批量生产全固态电池，自评成熟度 4 分（满分 9 分）[[3]](#cite_note-3)。",
      "**比亚迪** 的 [60Ah 电芯](https://x.y/z_(a) \"电芯 (试验)\") 已经下线。",
      "分享",
      "[上一篇：别的事](/a)",
    ].join("\n");
    const got = passagesOf(page).join("\n");
    expect(got).toContain("固态电池走到哪一步");
    expect(got).toContain("自评成熟度 4 分（满分 9 分）。");
    expect(got).toContain("比亚迪 的 60Ah 电芯 已经下线。");
    for (const gone of ["登录", "上一篇", "cite_note", "c.png", "https"]) expect(got).not.toContain(gone);
  });

  it("cuts a long page where sentences end", () => {
    const page = "电池的能量密度在提高，成本也在下降。".repeat(120);
    const got = passagesOf(page);
    expect(got.length).toBeGreaterThan(3);
    for (const p of got) expect(p.endsWith("。")).toBe(true);
    expect(got.join("")).toBe(page);
  });

  it("takes the words out of data that was to be drawn by a script", () => {
    const got = passagesOf('[{"content":"\\n- 性能指标：能量密度达 400Wh/kg","id":"1","title":"技术与车型规划"},{"content":"\\n- 合作伙伴：出光兴产，供应电解质材料","id":"2"}]').join("");
    expect(got).toContain("性能指标：能量密度达 400Wh/kg");
    expect(got).toContain("合作伙伴：出光兴产，供应电解质材料");
    expect(got).not.toMatch(/content|title|["{}]/);
  });

  it("gets through a page with no sentences at all", () => {
    const got = passagesOf("x".repeat(9000));
    expect(got.join("").length).toBe(9000);
    expect(passagesOf("(".repeat(5000) + "[a](b".repeat(3000)).length).toBeGreaterThan(0);
  });

  it("takes no longer over a table drawn with spaces, or a line of brackets", () => {
    // Each looked for a page's seams from every space of a run to its end: one
    // such page held the window for minutes.
    const wide = `| Tier${" ".repeat(3000)}| Prebuilt${" ".repeat(3000)}| 26 W |`;
    const began = performance.now();
    expect(passagesOf(`${wide}\n`.repeat(4)).join("")).toContain("| Tier | Prebuilt | 26 W |");
    for (const s of ["![", "[", '"', '"a" ', "}", "[a](b", "( ", "\\["]) passagesOf(s.repeat(30_000 / s.length));
    expect(performance.now() - began).toBeLessThan(2500);
  });

  it("knows a wall from a page", () => {
    expect(unreadable("Just a moment… Checking your browser before accessing the site. ".repeat(3))).toBe(true);
    expect(unreadable("\u001f\u0008\ufffd\ufffd\ufffdab".repeat(60))).toBe(true);
    expect(unreadable("固态电池的核心是固态电解质。它不含可燃的液体，所以更安全，也能用上金属锂负极。".repeat(4))).toBe(false);
  });
});

describe("finding what answers a question", () => {
  const lib = () => {
    const l = new Library();
    l.add("固态电池时间表", "https://a.com/1", "", "全固态电池预计 2027 年小批量量产，2030 年前后规模化。这是多家厂商公布的时间表，业内普遍认为存在推迟的风险。\n\n公司食堂今天供应红烧肉，员工反映良好，食堂表示将继续改进菜品与服务，欢迎大家提出宝贵的意见和建议，谢谢支持。");
    l.add("Costs", "https://b.com/2", "", "Solid-state cells cost 400 to 800 dollars per kWh in 2026, against roughly 115 for lithium-ion packs, according to one estimate of the industry; most of the difference is the electrolyte and the yield of the lines that make it.");
    l.add("没打开的页", "https://c.com/3", "搜索摘要里写着：硫化物电解质每公斤上千元。", "");
    return l;
  };

  it("by the words it has, in either language", () => {
    const l = lib();
    expect(l.read).toBe(2);
    const [first] = l.pick(["全固态电池什么时候量产"], 400);
    expect(first.url).toBe("https://a.com/1");
    expect(first.text).toContain("2027");
    expect(l.pick(["solid-state battery cost per kWh"], 400)[0].url).toBe("https://b.com/2");
  });

  it("gives every question its place, however much one of them finds", () => {
    const l = new Library();
    for (let i = 0; i < 30; i++) l.add(`量产 ${i}`, `https://s${i}.com/`, "", `第 ${i} 家公司说它的固态电池会在 ${2027 + (i % 9)} 年量产，产线编号 ${i * 7919}，地点是第 ${i * 31} 号园区，投资 ${i * 13 + 5} 亿元，由第 ${i} 任厂长负责，设备来自第 ${i * 3} 供应商，预计员工 ${i * 97} 人，占地 ${i * 41} 亩。`);
    l.add("回收", "https://late.com/", "", "废旧电池的回收率在 2026 年达到 38%，其中锂的回收最难，湿法冶金是主流的做法，成本约占处理费的一半以上，政策要求在三年内翻倍。");
    const got = l.pick(["固态电池量产", "废旧电池回收"], 700);
    expect(got.some((p) => p.url === "https://late.com/")).toBe(true);
    expect(got.length).toBeGreaterThan(1);
  });

  it("stays within what there is room for, and takes a story told twice once", () => {
    const l = new Library();
    const story = "丰田宣布将在 2027 年推出搭载全固态电池的电动车，续航超过 1000 公里，充电只要 10 分钟，电池由出光兴产供应电解质材料，双方共同建设产线。";
    l.add("甲", "https://a.com", "", story);
    l.add("乙", "https://b.com", "", `据报道，${story}`);
    expect(l.pick(["丰田 全固态电池"], 2000)).toHaveLength(1);
    expect(l.pick(["丰田 全固态电池"], 40)).toHaveLength(0);
  });

  it("knows the same page by its address, and falls back on the search's words", () => {
    const l = lib();
    expect(l.has("http://www.a.com/1/?utm_source=x#top")).toBe(true);
    expect(urlKey("https://m.site.com/a?id=3&spm=1.2")).toBe("site.com/a?id=3");
    expect(l.evidence("硫化物电解质价格", 3, 200)[0]).toContain("每公斤上千元");
  });

  it("comes back from what was kept of it", () => {
    const l = lib();
    const kept = l.keep(["量产时间表"], 2400);
    const again = new Library();
    for (const m of JSON.parse(JSON.stringify(kept))) again.add(m.title, m.url, m.snippet, m.passages);
    expect(again.read).toBe(2);
    expect(again.pick(["全固态电池什么时候量产"], 400)[0].text).toContain("2027");
  });

  it("puts what is about something near the topic behind what is about it", () => {
    const l = new Library();
    for (let i = 0; i < 9; i++) l.add(`NAS guide ${i}`, `https://nas${i}.com`, "", `A ${i % 3 ? "home " : ""}NAS of make ${i} has an average annual maintenance cost of ${i}0 dollars, most of it power.`);
    l.add("Home maintenance", "https://home.com", "", "The average annual home maintenance cost is 1% of its value: budget for the annual maintenance cost of a home.");
    const q = "Average annual home NAS maintenance cost";
    expect(l.pick([q], 200)[0].url).toBe("https://home.com");
    expect(l.pick([q], 200, "A home NAS: price, power and upkeep")[0].url).toContain("nas");
    // Half of them in another language: no word is everywhere, and none is left out.
    const two = new Library();
    for (let i = 0; i < 5; i++) {
      two.add(`固态电池 ${i}`, `https://zh${i}.com`, "", `固态电池第 ${i} 条试产线的良率约为六成，成本是液态电池的数倍。`);
      two.add(`Solid-state ${i}`, `https://en${i}.com`, "", `Pilot line ${i} yields six solid-state battery cells in ten, at several times the cost.`);
    }
    expect(two.pick(["固态电池 良率", "solid-state battery yield"], 2000, "固态电池").some((p) => p.url.startsWith("https://en"))).toBe(true);
  });

  it("reads batteries as battery, and Chinese in pairs", () => {
    expect(terms("The batteries of 固态电池")).toEqual(["battery", "固态", "态电", "电池"]);
  });
});

describe("one thing said twice", () => {
  it("knows it again in other words, in Chinese and in English", () => {
    expect(saidAgain("400毫克咖啡因睡前6小时/3小时/立即服用12名健康成年人研究的具体期刊、作者与原始结论数据", "400毫克咖啡因睡前6小时、3小时、立即服用12名健康成年人研究的具体期刊名称、作者及原始结论数据尚未核实")).toBe(true);
    expect(saidAgain("The power draw of a Synology DS923+ at idle", "the power draw of the Synology DS923+ at idle, measured")).toBe(true);
  });
  it("knows it by what it asks for, where models put it another way each round", () => {
    const pairs = [
      ["2026 年全球固态电池（含半固态）的确切装机量或出货量具体数值（需精确到 GWh 级别，而非仅市场规模预测）。", "2026 年 Q4（截至 12 月）全球固态电池累计装机量或出货量的精确 GWh 数值，需区分半固态与全固态。"],
      ["宁德时代麒麟凝聚态电池 350Wh/kg 能量密度的实测数据及对应车型搭载情况", "宁德时代麒麟凝聚态电池（350Wh/kg）在 2026 年的具体装车车型清单及实际交付数据"],
      ["The specific price ranges for DIY builds (including component costs) are not detailed", "Concrete price ranges for DIY builds (including CPU/RAM/Case) are missing"],
    ];
    for (const [first, then] of pairs) expect(saidAgain(first, then)).toBe(true);
  });
  it("does not take a neighbour for it", () => {
    expect(saidAgain("丰田 2028 年全固态电池首发车型的具体名称及首批交付数量", "宁德时代麒麟凝聚态电池（350Wh/kg）在 2026 年的具体装车车型清单及实际交付数据")).toBe(false);
    expect(saidAgain("Concrete price ranges for DIY builds (including CPU/RAM/Case) are missing", "Specific performance metrics (e.g., IOPS, sustained throughput) comparison between a standard DIY NAS and a cloud plan")).toBe(false);
    expect(saidAgain("2026 年最新的咖啡因睡眠指南对晚间摄入阈值的建议", "CYP1A2 与 ADORA2A 基因型人群的睡眠实验数据")).toBe(false);
    expect(saidAgain("", "anything")).toBe(false);
  });
});

describe("what a model planned", () => {
  it("never searches for what is missing, only for what it says to search", () => {
    const got = readPlan(
      "缺口：资料里没有提到全固态电池的具体成本，也缺少与液态电池的对比\n搜索：全固态电池 成本 元/Wh 2026\n缺口：尚未找到丰田的最新时间表\n搜索词：丰田 全固态电池 2027 量产",
    );
    expect(got.asks.map((a) => a.queries)).toEqual([["全固态电池 成本 元/Wh 2026"], ["丰田 全固态电池 2027 量产"]]);
    expect(got.asks[0].about).toContain("没有提到");
  });

  it("does not take a gap for a search where the model used no tags", () => {
    const got = readPlan("1. 缺少 2026 年的最新装车数据\n2. 固态电池 装车量 2026\n3. 目前资料不足以说明成本问题。\n4. The report lacks cost data\n5. solid state battery cost 2026");
    expect(inTurn(got.asks, 9)).toEqual(["固态电池 装车量 2026", "solid state battery cost 2026"]);
  });

  it("tells work on the report itself from a question about it", () => {
    for (const line of ["改写", "**改写**", "- 改写报告", "〈改写〉", "Rework", "rework.", "2. Rework", "改写 —— 用三句话"]) expect(readPlan(`问题：用三句话重写结论\n${line}`), line).toMatchObject({ rework: true, enough: false });
    for (const line of ["足够", "搜索：改写 历史", "Search: rework cost", "搜索：固态电池 现状"]) expect(readPlan(`问题：现状如何\n${line}`).rework, line).toBe(false);
  });

  it("reads the forms models write it in", () => {
    const got = readPlan("**Question 1:** What does it cost?\n- Search: \"home NAS price 2026\"\n- **Search:** NAS power draw watts; NAS idle power\n\n2. Question: How is it kept up?\n   Search query: NAS drive replacement interval");
    expect(got.asks).toEqual([
      { about: "What does it cost?", queries: ["home NAS price 2026", "NAS power draw watts", "NAS idle power"] },
      { about: "How is it kept up?", queries: ["NAS drive replacement interval"] },
    ]);
    expect(readPlan("【问题】：现状如何\n【搜索】：固态电池 现状").asks).toEqual([{ about: "现状如何", queries: ["固态电池 现状"] }]);
  });

  it("shares searches written after all the questions out among them", () => {
    const got = readPlan("问题：量产时间是什么时候\n问题：成本有多高\n问题：谁在做\n搜索：固态电池 成本\n搜索：固态电池 量产时间\n搜索：solid state battery makers");
    expect(got.asks.map((a) => a.queries)).toEqual([["固态电池 量产时间"], ["固态电池 成本"], ["solid state battery makers"]]);
  });

  it("knows enough when it is told so", () => {
    for (const s of ["足够", "足够。", "Enough", "DONE", "- 足够", "缺口：无\n足够"]) expect(readPlan(s)).toMatchObject({ enough: true, asks: [] });
    expect(readPlan("").asks).toEqual([]);
  });

  it("takes a search for a few words, not a sentence", () => {
    expect(asQuery("“咖啡因 半衰期”")).toBe("咖啡因 半衰期");
    expect(asQuery("What is the best NAS?")).toBe("What is the best NAS");
    expect(asQuery("我们还应该进一步去了解一下不同厂商在这个问题上面公开发表过的各种不同看法和立场")).toBeNull();
    expect(asQuery("缺少成本数据")).toBeNull();
    expect(asQuery("gap year 2026 costs")).toBeNull();
    expect(asQuery("gap year 2026 costs", "Is a gap year worth it")).toBe("gap year 2026 costs");
  });

  it("does not take the form it was shown for an answer", () => {
    const got = readPlan("缺口：〈还缺什么〉\n搜索：丰田 雷克萨斯 产能\n缺口：还缺什么\n搜索：〈关键词〉");
    expect(got.asks).toEqual([{ about: "", queries: ["丰田 雷克萨斯 产能"] }]);
    expect(readPlan("问题：〈成本有多高〉\n搜索：〈固态电池 成本〉").asks).toEqual([{ about: "成本有多高", queries: ["固态电池 成本"] }]);
  });

  it("goes round the questions rather than through one", () => {
    expect(inTurn([{ about: "a", queries: ["1", "2", "3"] }, { about: "b", queries: ["4"] }], 3)).toEqual(["1", "4", "2"]);
  });
});

describe("the numbers in a report", () => {
  it("run from 1 as they come up, and name what was given", () => {
    const { text, used } = orderCitations("甲[7]。乙【3】[7]。丙[3, 12]。", 12);
    expect(text).toBe("甲[1]。乙[2][1]。丙[2][3]。");
    expect(used).toEqual([7, 3, 12]);
  });

  it("stay as they were while it is written", () => {
    const whole = "First [5]. Second [2][5]. Third [9–11].\n\n| a | [2] |\n\nLast [来源 4].";
    const end = orderCitations(whole, 12).text;
    for (let i = 1; i <= whole.length; i++) {
      const { text } = orderCitations(whole.slice(0, i), 12, true);
      // What is shown only ever grows: a mark is not shown until it is whole.
      expect(end.startsWith(text.trimEnd().replace(/ $/, "")) || end.replace(/\s+/g, "").startsWith(text.replace(/\s+/g, "")), JSON.stringify(text)).toBe(true);
    }
  });

  it("go when they name nothing that was given", () => {
    expect(orderCitations("甲[1][15]。乙[99]。", 8).text).toBe("甲[1]。乙。");
    expect(orderCitations("an array [0, 1] and a [link](http://x) and `a[1]`", 8).text).toBe("an array [0, 1] and a [link](http://x) and `a[1]`");
  });

  it("take a list of sources the model wrote itself with them", () => {
    const body = "# 标题\n\n" + "正文一句[2]。".repeat(20);
    expect(orderCitations(`${body}\n\n## 参考来源\n\n[2] 某网站`, 4).text).not.toContain("参考来源");
    expect(orderCitations(`${body}\n\n**References**\n1. x`, 4).text).not.toContain("References");
  });

  it("are one for one page, however often it was given", () => {
    expect(orderCitations("甲[1][3]。乙[4]。丙[2]。", 4, false, [1, 2, 1, 4])).toEqual({ text: "甲[1]。乙[2]。丙[3]。", used: [1, 4, 2] });
  });

  it("can be left out, or listed at the end", () => {
    expect(withoutCitations("甲[1][2]。b [3].")).toBe("甲。b.");
    expect(headingOf("# 固态电池[1]：**走到哪一步**\n\n正文")).toBe("固态电池：走到哪一步");
    expect(headingOf("正文")).toBe("");
    expect(withReferences("正文[1]", [{ title: "A [x]", url: "https://a.com" }, { title: "文件.pdf", url: "" }], "来源")).toBe("正文[1]\n\n## 来源\n\n1. [A x](https://a.com)\n2. 文件.pdf\n");
  });
});

describe("the parts of a report", () => {
  it("are its second-level headings, its own title aside", () => {
    const r = "# 固态电池\n\n结论。\n\n## 量产时间 [1]\n\n文\n\n### 细分\n\n## **成本**\n\n文";
    expect(partsOf(r)).toEqual({ level: 2, parts: ["量产时间", "成本"] });
  });
  it("are found at whatever level it wrote them", () => {
    expect(partsOf("Opening words.\n\n### One\n\na\n\n### Two\n")).toEqual({ level: 3, parts: ["One", "Two"] });
    expect(partsOf("# One\n\na\n\n# Two\n\nb")).toEqual({ level: 1, parts: ["One", "Two"] });
  });
  it("leave out a comment in a code block, and a report without any", () => {
    expect(partsOf("# T\n\n```sh\n# not a heading\n## nor this\n```\n\n## Real\n").parts).toEqual(["Real"]);
    expect(partsOf("Just an answer [1].")).toEqual({ level: 2, parts: [] });
  });
});
