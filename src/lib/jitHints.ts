/** Just-in-time hints: guidance that used to sit in the system prompt on
 *  every step now rides into the conversation only when the situation it
 *  teaches actually occurs — appended INSIDE the tool_result content, so it
 *  inherits compaction and the untrusted-content wrapper automatically.
 *  Shown-tracking is per turn: a hint can reappear next turn (cheap), which
 *  also self-heals when compaction elides the earlier copy. */

import { argsExample, callExample } from "./callFormat";

export type HintKey = "browser" | "editFail" | "webFlow" | "afterOrient" | "anchorRead" | "tty" | "history";

const BROWSER_HINT: Record<"zh" | "en", string> = {
  zh: `[浏览器提示] 内容/状态用 browser_read(交互返回已带最新页面文字,通常直接看返回即可);外观/布局/图片/颜色必须 snapshot 或 screenshot 用视觉亲眼看,读文字看不出;但**截图只证明外观**——验收按钮/表单/跳转等交互功能,必须 browser_click/browser_type 实际操作一遍,再看返回文字或 browser_read 确认结果,截完图就收工不算测试。每次交互后先核实结果再继续,绝不凭猜测连续操作。已想好顺序的多次点击或多字段填表,一次用 steps 传完,不要拆成多次调用;点「提交/检查」等不可逆按钮前,先 snapshot 视觉确认所选内容无误。点导航/提交类按钮后,看返回的最新文字判断成败——成功就继续,绝不重复点同一按钮;翻页要点一次、读一次确认。CSS 选择器只支持标准语法(没有 :contains):按文字定位用 text 参数。浏览器是持久配置,之前登录过的站点仍在登录态。文字摘要对不上预期或页面似乎没反应时,不要反复 read 或硬猜,立即截图亲眼确认。任务做完 browser_close。`,
  en: `[Browser hint] For content/state use browser_read (interaction results already carry the latest page text — usually just read the return). For looks/layout/images/colors you MUST snapshot or screenshot and see it with vision — text can't show those; but a screenshot only proves LOOKS — verify buttons/forms/navigation by actually clicking/typing them and reading the result text; a screenshot alone is not a test. Verify the outcome after every interaction before acting again; never chain actions on guesses. When you already know a sequence of clicks or fields, pass them ALL in one steps call; before any irreversible submit/check button, snapshot first to visually confirm your selections. After a navigation/submit click, judge success from the returned text — if it worked, move on and NEVER click the same button again; paginate as click-once-read-once. CSS selectors are standard-syntax only (no :contains) — locate by visible text via the text arg. The profile is persistent — logins survive. If the text doesn't match expectations, stop guessing and screenshot. browser_close when done.`,
};

const EDIT_FAIL_HINT: Record<"zh" | "en", string> = {
  zh: `[编辑提示] old_string 匹配失败的恢复法:先用 read_file 重读目标区域,以文件**当前**内容为准(你记忆里的内容可能已过时);从读到的内容或上面报告里的最接近位置(标 ✗ 的是和你写的不一样的行)**逐字**复制(含空格与缩进、不带行号)作为 old_string,只放要改的行加一行上下文;同一文件多处修改用 edits 数组一次原子提交。`,
  en: `[Edit hint] Recovering from a failed old_string match: re-read the target region with read_file and trust the file's CURRENT content (your memory of it may be stale); copy old_string VERBATIM (spaces and indentation included, line numbers left out) from what you just read or from the closest place in the report above (the lines marked ✗ are the ones that differ), keeping it to the changed lines plus one line of context; for several changes in one file use one atomic edits array.`,
};

// understand_repo is legitimately called with {} — and in no-think mode the
// next call tends to copy that empty-arguments shape (observed as a
// deterministic `search_code {}` spiral in the A/B-1 bench autopsy). One
// concrete next-step example right after orientation breaks the momentum.
// Getters: the examples are written in the format this turn teaches, read at
// the moment the hint is shown (a JSON example here is where Gemma 4, taught
// its own format, turned to JSON for every call after the first).
const AFTER_ORIENT_HINT: Record<"zh" | "en", string> = {
  get zh() {
    return `[下一步] 接下来的工具调用都要带具体参数,例如 ${callExample("search_code", '{"query":"哪里处理登录鉴权"}')} 或 ${callExample("read_file", '{"path":"src/app.ts"}')}——不要发出没有参数的调用。`;
  },
  get en() {
    return `[Next] Every following tool call needs concrete arguments, e.g. ${callExample("search_code", '{"query":"where login auth is handled"}')} or ${callExample("read_file", '{"path":"src/app.ts"}')} — never issue a call with no arguments.`;
  },
};

// Anchor mode: the first anchored read is where the model decides HOW it will
// edit. Two of three anchor-bench runs on the same task explored, read, and
// then quit without ever touching an editor — the docs alone don't bridge
// "these prefixes" to "this is how you edit". Say it at the moment of reading.
const ANCHOR_READ_HINT: Record<"zh" | "en", string> = {
  get zh() {
    return `[编辑提示] 行首的 "行号:哈希→" 是编辑锚点。要修改这个文件,直接调用 edit_lines,把锚点原样抄进去,例如:${callExample("edit_lines", '{"path":"<该文件>","edits":[{"op":"replace","anchor":"22:abc","content":"新的这一行"}]}')}——不要用 bash/sed 改文件。`;
  },
  get en() {
    return `[Edit hint] The "LINE:HASH→" prefixes are edit anchors. To change this file, call edit_lines and copy an anchor verbatim, e.g. ${callExample("edit_lines", '{"path":"<this file>","edits":[{"op":"replace","anchor":"22:abc","content":"the new line"}]}')} — do not edit files via bash/sed.`;
  },
};

const ANCHOR_LINE_RE = /^\d+:[a-z]{2,4}→/m;

// A program that needs a terminal, fed through a pipe or with no input at all.
// Qwen3.6 35B, handed an arrow-key menu, piped escape codes into it, tried
// `script`, then EDITED the program to take out its terminal handling — it
// never ran the command as written, which is the one thing that works: a
// command that stops to ask moves to the background and is typed into. Said
// where the failure shows, not in a system prompt with no room left.
const TTY_ERROR_RE =
  /Inappropriate ioctl for device|not a tty|not a terminal|is not a TTY|input device is not a TTY|Raw mode is not supported|ERR_TTY_INIT_FAILED|EOFError|EOF when reading a line|Error reading input|open \/dev\/tty|\/dev\/tty: (?:Device not configured|No such device)/i;

/** Answers piped into a command that then failed with its questions still in
 *  its output — `printf 'demo-app\n\n' | npm init` read its answers wrong and
 *  quit, and a 35B spent twelve minutes recounting newlines. */
function pipedIntoQuestions(command: string, resultText: string): boolean {
  if (!/(?:^|[^|])\|(?!\|)/.test(command)) return false;
  const exit = /\[exit (-?\d+)/.exec(resultText);
  if (!exit || exit[1] === "0") return false;
  return /\w[\w ]*: \([^)\n]*\)|\[y\/n\]|\(y\/n\)|\(yes\/no\)|\? \(|^\? /im.test(resultText);
}

const TTY_HINT: Record<"zh" | "en", string> = {
  get zh() {
    return `[交互提示] 这个程序要在终端里交互。不要用管道喂输入,也不要改它的代码绕过:直接用 bash 运行原命令——它停下来等输入时会自动转入后台并给出编号,再用 ${callExample("bg_input", '{"id":1,"text":"y"}')} 回答,方向键、回车这类用 keys,例如 ${callExample("bg_input", '{"id":1,"keys":["down","enter"]}')}。`;
  },
  get en() {
    return `[Interactive hint] This program needs a terminal to talk to. Do not pipe answers into it or change its code to get around that: run the command as written with bash — when it stops to ask, it moves to the background and you are given its id; answer with ${callExample("bg_input", '{"id":1,"text":"y"}')}, and use keys for arrows and Enter, e.g. ${callExample("bg_input", '{"id":1,"keys":["down","enter"]}')}.`;
  },
};

/** Escalating correction for a tool call with a missing required argument —
 *  the quick15 sympy-12419 autopsy: repeating ONE identical correction let a
 *  no-think model re-send `search_code {}` six times straight into the pause.
 *  Each attempt must add NEW information: 1 = fill the argument (an example);
 *  2 = break the tool fixation (name concrete ALTERNATIVE actions);
 *  3 = the tool is disabled for the rest of the turn (the loop enforces it).
 *  Empty-args calls are never executed — recording one plants the exemplar
 *  no-think models then imitate (the original A/B-1 spiral). */
export function missingArgLadder(
  name: string,
  arg: string,
  example: string,
  attempt: number,
  lang: "zh" | "en",
  seen?: string,
): string {
  const zh = lang === "zh";
  // The model did write the argument, in a shape that does not read as one.
  // "Missing path" alone sends it back to write the same thing again — it can
  // see its path right there in its own call.
  if (seen && attempt <= 2) {
    // Opened as it should be, and never closed: told that its opening "is not
    // how an argument is written", Qwen3.5 9B went looking for another way.
    if (/^<parameter\s*=\s*["']?[\w-]+["']?\s*>$/.test(seen)) {
      return zh
        ? `ERROR: 没读到 "${arg}" 参数——\`${seen}\` 开头是对的,但它的值没有用 </parameter> 收尾。按下面的格式重发 ${name}:\n${argsExample(example)}`
        : `ERROR: no "${arg}" argument was read — \`${seen}\` opens it as it should, but its value is not closed with </parameter>. Re-issue ${name} in this form:\n${argsExample(example)}`;
    }
    return zh
      ? `ERROR: 没读到 "${arg}" 参数——你写的 \`${seen}\` 不是参数的写法,所以这次调用等于没带 ${arg}。按下面的格式重发 ${name}:\n${argsExample(example)}`
      : `ERROR: no "${arg}" argument was read — \`${seen}\` is not how an argument is written, so the call went out without ${arg}. Re-issue ${name} in this form:\n${argsExample(example)}`;
  }
  // A write without its content: the model knows what goes in it — it is
  // the page it has been planning — so "use list_dir instead" is no help.
  // What helps is where the text goes, and, once it has failed twice, a
  // shorter first version to grow by edits.
  if (arg === "content" && name === "write_file") {
    if (attempt <= 1) {
      return zh
        ? `ERROR: 这次 write_file 没有 content 参数,文件没有写入。文件的全部内容必须放在 content 参数里,和 path 在同一个调用中:\n${argsExample(example)}`
        : `ERROR: this write_file had no content argument, so nothing was written. The file's whole text goes in the content argument, in the same call as path:\n${argsExample(example)}`;
    }
    return zh
      ? `ERROR: 连续 ${attempt} 次 write_file 都没有 content,文件仍未写入。换个做法:先写一个精简的完整版本(一次写得完的长度),写进 content;之后用 edit_file 分段补充细节。格式:\n${argsExample(example)}`
      : `ERROR: ${attempt} write_file calls in a row without content — the file is still not written. Do it another way: write a short but complete first version, one you can write in a single call, as the content; then add the detail with edit_file, a part at a time. Format:\n${argsExample(example)}`;
  }
  if (attempt <= 1) {
    return zh
      ? `ERROR: 缺少 "${arg}" 参数——请带上它重发 ${name},例如:\n${argsExample(example)}`
      : `ERROR: missing "${arg}" — re-issue ${name} WITH it, e.g.:\n${argsExample(example)}`;
  }
  if (attempt === 2) {
    return zh
      ? `ERROR: 你已连续两次发出没有 "${arg}" 的 ${name}。先停下这个工具。如果还不知道 ${arg} 该填什么,就换一个具体动作推进:${callExample("list_dir", '{"path":"."}')} 看目录结构,或 read_file 打开一个具体文件,或 ${callExample("grep", '{"pattern":"关键词"}')}。想再用 ${name},必须带上 ${arg},例如:\n${argsExample(example)}`
      : `ERROR: that is the second ${name} in a row without "${arg}". Stop using this tool for a moment. If you don't know what ${arg} should be, make a DIFFERENT concrete move instead: ${callExample("list_dir", '{"path":"."}')} to see the layout, read_file on a specific file, or ${callExample("grep", '{"pattern":"a keyword"}')}. To use ${name} again, you MUST include ${arg}, e.g.:\n${argsExample(example)}`;
  }
  return zh
    ? `${name} 已暂时停用(连续 ${attempt} 次空参数)。先用 list_dir / read_file 等带具体参数的工具实际推进几步;之后再用 ${name} 时必须带上 ${arg},例如 ${callExample(name, example)}。`
    : `${name} is temporarily disabled (${attempt} empty-argument calls in a row). Make real progress with other tools first (list_dir / read_file with concrete arguments); when you come back to ${name}, you MUST include ${arg}, e.g. ${callExample(name, example)}.`;
}

// A local dev server just came up (bash/bash_bg/bg_output printed a local
// origin). This is the moment webapp discipline is decided — say it now, not
// in the every-step system prompt.
const WEB_FLOW_HINT: Record<"zh" | "en", string> = {
  zh: `[Webapp 提示] 本地 server 在跑。开发闭环:每次改完代码 → **browser_refresh 刷新页面**(截图/读取看到的都是旧页面)再亲眼验证,不要凭代码推断;首次打开用 browser_navigate;交互结果里的 [console] 段就是页面报错,出现了必须先修掉再继续。长驻命令(dev server、watch)一律用 bash_bg,前台 bash 会卡住;server 日志用 bg_output 查。交付前把改动涉及的页面路径实际走查一遍——交互功能要真点(browser_click)真输(browser_type),截图不算验收。`,
  en: `[Webapp hint] A local server is running. The loop: after EVERY code change → **browser_refresh** (screenshots/reads without it show the STALE page), then verify with your own eyes — never infer from code; browser_navigate only for the first open; a [console] section in interaction results IS the page erroring — fix it before anything else. Long-running commands (dev server, watch) always go through bash_bg — foreground bash stalls; check server logs with bg_output. Before delivering, actually walk the pages your change touches — interactive features get REAL clicks/typing, screenshots don't count as verification.`,
};

const LOCAL_URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?/i;

// The user asked what was said or decided before, and the model went looking
// for it in the workspace. Qwen3-8B answered "what did we settle the tooltip
// delay on" by running search_code five times and then searching the web in
// English for an answer that was two messages up its own transcript.
const HISTORY_HINT: Record<"zh" | "en", string> = {
  get zh() {
    return `[记录提示] 问的是之前说过/定过的事——那在你的会话记录里,不在代码里,也不在网上。用 ${callExample("search_history", '{"query":"当时对话里的原话用词"}')} 查;本会话没有就加 session:"all" 查其他会话。`;
  },
  get en() {
    return `[Record hint] The question is about what was said or decided earlier — that lives in your conversation record, not in the code and not on the web. Use ${callExample("search_history", '{"query":"the words that conversation used"}')}; if this session has nothing, add session:"all".`;
  },
};

/** Does the turn ask about something said or decided earlier? Deliberately
 *  narrow: "把 loading 放在渲染之前" and "run the tests before committing" are
 *  ordinary requests, so 之前/先前 only count when something was SAID around
 *  them, and a bare English "before" never counts. */
export function asksAboutThePast(text: string): boolean {
  if (/上次|上回|刚才|当初|说过|讲过|定过|聊过|谈过|商量过|讨论过|提过/.test(text)) return true;
  if (/(?:之前|先前|早先|当时)[^。,,;;\n]{0,8}(?:说|讲|定|聊|提|谈|决定|商量|讨论|确定|约定|写)/.test(text)) return true;
  return /\b(?:earlier|previously|last time|we (?:said|decided|agreed|settled)|you said|i said)\b/i.test(text);
}

/** Tools that look for an answer anywhere but the conversation record. */
const ELSEWHERE = new Set(["search_code", "search_files", "grep", "glob", "web_search", "search_docs"]);

/** Returns a hint to append to this tool result, or "" — and marks it shown. */
export function jitHintFor(
  name: string,
  resultText: string,
  lang: "zh" | "en",
  shown: Set<HintKey>,
  /** The command, for bash: whether answers were piped into it. */
  command = "",
  /** This turn asks about what was said earlier, and a session record exists
   *  to answer it from. */
  pastAsked = false,
): string {
  if (pastAsked && ELSEWHERE.has(name) && !shown.has("history")) {
    shown.add("history");
    return HISTORY_HINT[lang];
  }
  if (name.startsWith("browser_") && !shown.has("browser")) {
    shown.add("browser");
    return BROWSER_HINT[lang];
  }
  // Not after an empty workspace: there is nothing to search or read, and
  // "e.g. search_code / read_file src/app.ts" pointed a model starting a page
  // from nothing at files that do not exist.
  if (name === "understand_repo" && !shown.has("afterOrient") && !/^\s*\[(?:工作区是空的|the workspace is empty)\]/m.test(resultText)) {
    shown.add("afterOrient");
    return AFTER_ORIENT_HINT[lang];
  }
  if (
    (name === "bash" || name === "bash_bg" || name === "bg_output") &&
    !shown.has("webFlow") &&
    LOCAL_URL_RE.test(resultText)
  ) {
    shown.add("webFlow");
    return WEB_FLOW_HINT[lang];
  }
  if (name === "read_file" && !shown.has("anchorRead") && ANCHOR_LINE_RE.test(resultText.slice(0, 400))) {
    shown.add("anchorRead");
    return ANCHOR_READ_HINT[lang];
  }
  if (name === "bash" && !shown.has("tty") && (TTY_ERROR_RE.test(resultText) || pipedIntoQuestions(command, resultText))) {
    shown.add("tty");
    return TTY_HINT[lang];
  }
  // Only for an old_string that is not in the file. One that is there more
  // than once was copied right, and its report already says what to do
  // (replace_all, or a line of context); "re-read the file and copy it
  // verbatim" sat under that report and pointed the other way.
  if (
    (name === "edit_file" || name === "multi_edit") &&
    !shown.has("editFail") &&
    /未找到 old_string|old_string not found/.test(resultText)
  ) {
    shown.add("editFail");
    return EDIT_FAIL_HINT[lang];
  }
  return "";
}
