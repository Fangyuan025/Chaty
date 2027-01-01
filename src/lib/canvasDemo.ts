// The canvas's demo page and the change asked of it, for the preview build:
// the pictures of the design canvas are taken in the app itself with them.
// A page the model could plausibly have generated: it is in the release
// screenshots, so it has to look real.
export const CAFE_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Aurora Roasters</title>
<style>
  :root {
    --bg: #faf6ef;
    --ink: #2b2119;
    --muted: #8a7a68;
    --card: #ffffff;
    --accent: #b4552d;
    --accent-ink: #fff7f0;
    --line: rgba(43, 33, 25, 0.1);
  }
  * { box-sizing: border-box; margin: 0; }
  body { font-family: "Avenir Next", "Segoe UI", sans-serif; background: var(--bg); color: var(--ink); }
  nav {
    position: sticky; top: 0;
    display: flex; align-items: center; gap: 22px;
    padding: 16px 36px;
    background: color-mix(in srgb, var(--bg) 90%, transparent);
    backdrop-filter: blur(8px);
    border-bottom: 1px solid var(--line);
  }
  .logo { font-weight: 700; letter-spacing: 0.04em; }
  .logo::before { content: "●"; color: var(--accent); margin-right: 8px; }
  nav a { color: var(--muted); text-decoration: none; font-size: 14px; }
  nav a:hover { color: var(--ink); }
  .spacer { flex: 1; }
  .pill { background: var(--accent); color: var(--accent-ink); padding: 7px 14px; border-radius: 999px; font-size: 13px; }
  header { padding: 76px 36px 56px; max-width: 680px; }
  .eyebrow { color: var(--accent); font-size: 13px; font-weight: 600; letter-spacing: 0.14em; text-transform: uppercase; }
  h1 { font-family: Georgia, "Times New Roman", serif; font-size: 46px; line-height: 1.1; margin: 14px 0 16px; }
  .sub { color: var(--muted); font-size: 16px; line-height: 1.65; max-width: 52ch; }
  .cta-row { display: flex; gap: 12px; margin-top: 26px; }
  .btn { padding: 11px 20px; border-radius: 10px; font-size: 14px; border: 1px solid transparent; cursor: pointer; }
  .btn.primary { background: var(--ink); color: var(--bg); }
  .btn.ghost { border-color: var(--line); background: transparent; color: var(--ink); }
  .menu { padding: 0 36px 60px; }
  .menu h2 { font-family: Georgia, serif; font-size: 26px; margin-bottom: 18px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
  .card { background: var(--card); border-radius: 14px; padding: 20px; box-shadow: 0 2px 12px rgba(20, 12, 6, 0.07); }
  .card .icon { font-size: 24px; }
  .card h3 { margin: 10px 0 6px; font-size: 16px; }
  .card p { color: var(--muted); font-size: 13.5px; line-height: 1.5; }
  .card .price { display: block; margin-top: 12px; font-weight: 700; color: var(--accent); }
  footer { padding: 26px 36px; border-top: 1px solid var(--line); color: var(--muted); font-size: 13px; display: flex; gap: 22px; }
</style>
</head>
<body>
  <nav>
    <span class="logo">Aurora Roasters</span>
    <a href="#menu">Menu</a>
    <a href="#visit">Visit</a>
    <span class="spacer"></span>
    <span class="pill">Open · until 6 pm</span>
  </nav>
  <header>
    <p class="eyebrow">Small-batch coffee, roasted on site</p>
    <h1>Mornings taste better under the aurora.</h1>
    <p class="sub">We roast twelve kilos at a time, pull shots on a lever machine, and bake the cardamom buns before sunrise. Come early — the window seats go first.</p>
    <div class="cta-row">
      <button class="btn primary">See the menu</button>
      <button class="btn ghost">Find the shop</button>
    </div>
  </header>
  <section class="menu" id="menu">
    <h2>On the bar this week</h2>
    <div class="grid">
      <div class="card"><span class="icon">☕️</span><h3>Polar Espresso</h3><p>Honey-processed Huila, pulled ristretto. Cherry &amp; cocoa.</p><span class="price">$4</span></div>
      <div class="card"><span class="icon">🫐</span><h3>Blueberry Cortado</h3><p>Single-origin Sidamo under silky oat milk.</p><span class="price">$5.5</span></div>
      <div class="card"><span class="icon">🥐</span><h3>Cardamom Bun</h3><p>Laminated overnight, glazed while warm.</p><span class="price">$4.5</span></div>
    </div>
  </section>
  <footer id="visit">
    <span>14 Harbor Lane, Tromsø</span>
    <span>Mon–Sun · 7:30–18:00</span>
    <span>hello@auroraroasters.no</span>
  </footer>
</body>
</html>`;

/** The page moved to the evening: other colours, later hours, other words, and
 *  what the regulars say before the footer. Each is a piece of the page as it
 *  is and what it becomes, as a model writes them. */
const EVENING: [string, string][] = [
  [
    `    <h1>Mornings taste better under the aurora.</h1>`,
    `    <h1>Evenings glow longer under the aurora.</h1>`,
  ],
  [
    `    <p class="sub">We roast twelve kilos at a time, pull shots on a lever machine, and bake the cardamom buns before sunrise. Come early — the window seats go first.</p>`,
    `    <p class="sub">We roast twelve kilos at a time, pull shots on a lever machine, and bake the cardamom buns before sunrise. Come late — the lamps come on at six.</p>`,
  ],
  [
    `    --bg: #faf6ef;
    --ink: #2b2119;
    --muted: #8a7a68;
    --card: #ffffff;
    --accent: #b4552d;
    --accent-ink: #fff7f0;
    --line: rgba(43, 33, 25, 0.1);`,
    `    color-scheme: dark;
    --bg: #171210;
    --ink: #f3ece2;
    --muted: #a3927f;
    --card: #211a15;
    --accent: #e0a458;
    --accent-ink: #171210;
    --line: rgba(243, 236, 226, 0.12);`,
  ],
  [
    `    <span class="pill">Open · until 6 pm</span>`,
    `    <span class="pill">Open late · until 11 pm</span>`,
  ],
  [
    `  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }`,
    `  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
  .grid.two { grid-template-columns: repeat(2, 1fr); }`,
  ],
  [
    `  <footer id="visit">`,
    `  <section class="menu" id="voices">
    <h2>What the regulars say</h2>
    <div class="grid two">
      <div class="card"><p>“The cortado converted me. I don't even like oat milk.”</p><span class="price">— Mari, every morning</span></div>
      <div class="card"><p>“Half my thesis was written at the window seat.”</p><span class="price">— Jonas, table four</span></div>
    </div>
  </section>
  <footer id="visit">`,
  ],
];

/** The change as the model streams it. */
export const CAFE_EVENING = EVENING.map(([was, is]) => `<<<<<<< SEARCH\n${was}\n=======\n${is}\n>>>>>>> REPLACE\n`).join("");

export const CAFE_PLAN = {
  en: "- The whole page turns to night: dark brown ground, cream text, and the accent goes from brick to the amber of a lamp\n- The headline becomes “Evenings glow longer under the aurora.”, and the line under it says the lamps come on at six\n- A section with what the regulars say, two cards side by side above the footer, one under the other on a phone",
  zh: "- 整页换成夜色：深棕底、米白字，强调色从砖红改成灯光的琥珀色\n- 主标题改成“极光之下，夜晚更长一些。”，副标题改说六点亮灯\n- 页脚上方加一块“熟客怎么说”，两张评价卡片并排，手机上改成上下排列",
};

// The same page for the Chinese pictures: a page is in the language it was
// asked for in.
const ZH: [string, string][] = [
  ['<html lang="en">', '<html lang="zh-CN">'],
  ["Aurora Roasters", "极光咖啡"],
  ["Open late · until 11 pm", "夜间营业 · 到 23:00"],
  ["Open · until 6 pm", "营业中 · 到 18:00"],
  [">Menu<", ">菜单<"],
  [">Visit<", ">到店<"],
  ["Small-batch coffee, roasted on site", "小批量咖啡，店内现烘"],
  ["Mornings taste better under the aurora.", "极光之下，清晨更有滋味。"],
  ["Evenings glow longer under the aurora.", "极光之下，夜晚更长一些。"],
  ["We roast twelve kilos at a time, pull shots on a lever machine, and bake the cardamom buns before sunrise. ", "每炉只烘十二公斤，用拉杆机萃取，日出之前烤好豆蔻面包。"],
  ["Come early — the window seats go first.", "趁早来，靠窗的位子最先坐满。"],
  ["Come late — the lamps come on at six.", "晚点来也好，六点一到就亮灯。"],
  ["See the menu", "看看菜单"],
  ["Find the shop", "怎么走"],
  ["On the bar this week", "本周供应"],
  ["Polar Espresso", "极地浓缩"],
  ["Honey-processed Huila, pulled ristretto. Cherry &amp; cocoa.", "蜜处理慧兰，短萃。樱桃与可可的味道。"],
  ["Blueberry Cortado", "蓝莓可塔朵"],
  ["Single-origin Sidamo under silky oat milk.", "单一产地西达摩，配绵密的燕麦奶。"],
  ["Cardamom Bun", "豆蔻面包"],
  ["Laminated overnight, glazed while warm.", "隔夜开酥，趁热刷糖浆。"],
  ["14 Harbor Lane, Tromsø", "特罗姆瑟 港口巷 14 号"],
  ["Mon–Sun · 7:30–18:00", "每天 7:30–18:00"],
  ["What the regulars say", "熟客怎么说"],
  ["“The cortado converted me. I don't even like oat milk.”", "“喝了可塔朵我才改主意，以前根本不喝燕麦奶。”"],
  ["— Mari, every morning", "— 小满，每天早上来"],
  ["“Half my thesis was written at the window seat.”", "“我的论文有一半是在靠窗那个位子写的。”"],
  ["— Jonas, table four", "— 阿哲，四号桌"],
  ["Georgia, ", 'Georgia, "Songti SC", '],
];
/** The demo's page, or the change to it, in Chinese. */
export const inChinese = (text: string): string => ZH.reduce((t, [en, zh]) => t.split(en).join(zh), text);
