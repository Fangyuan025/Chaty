/** What a failed command's output says about where the fault is: in the code,
 *  at a line it names, or in the command itself. */

/** A path as an error prints it, with the line after it. `file://` in front is
 *  how Node names a module (an ES one always), `C:` how Windows starts one. */
const SITE = /(?:^|[\s"'(])((?:file:\/\/)?(?:\/?[A-Za-z]:(?=[\\/]))?[^\s"'()<>:|]*[^\s"'()<>:|.]\.[A-Za-z]\w*)(?::(\d+)|\((\d+),\d+\))/gm;
const PY_SITE = /File "([^"\n]+)", line (\d+)/g;

/** The places in files `output` names, in order. */
function sites(output: string): { path: string; line: number }[] {
  const found: { at: number; path: string; line: number }[] = [];
  for (const m of output.matchAll(PY_SITE)) found.push({ at: m.index, path: m[1], line: Number(m[2]) });
  for (const m of output.matchAll(SITE)) found.push({ at: m.index, path: m[1], line: Number(m[2] ?? m[3]) });
  return found.sort((a, b) => a.at - b.at);
}

/** Does a command's output point at a line of source — `src/app.ts:12`,
 *  `main.rs:4:5`, tsc's `a.ts(3,5)`, Python's `File "x.py", line 3`, Node's
 *  `file:///w/count.js:17:20`? */
export function namesSourceLine(output: string): boolean {
  return sites(output).length > 0;
}

/** Is a failed command's fault in the code rather than in the command? Its
 *  output names a line of source, or it builds, tests or checks — a build
 *  that went red is usually right, whatever it printed ("error: build
 *  failed", "1 failed"). Anything else that failed without naming a line is
 *  the command's own: BSD sed refusing GNU's `-i`, a mistyped path. */
export function failureIsInCode(command: string, output: string): boolean {
  return (
    namesSourceLine(output) ||
    /\b(?:build|test|tests|check|lint|tsc|pytest|jest|vitest|mocha|make|cmake|ninja|gradlew?|mvn|xcodebuild|cargo|rustc|gcc|g\+\+|clang|javac|go\s+(?:vet|run)|swift\s+run|npm\s+run|npx|pnpm|yarn|bun)\b/.test(command)
  );
}

/** The first line of the workspace's own code that `output` names, by its path
 *  in the workspace; null where it names none, or only a library's. */
export function failureSite(output: string, workspace: string): { path: string; line: number } | null {
  // macOS keeps /var, /tmp and /etc under /private, and errors name both.
  const plain = (p: string) => p.replace(/\\/g, "/").replace(/^\/private(?=\/)/, "").replace(/\/+$/, "");
  const root = plain(workspace);
  for (const s of sites(output)) {
    let p = s.path;
    if (p.startsWith("file://")) {
      p = p.slice("file://".length).replace(/^\/(?=[A-Za-z]:)/, "");
      try {
        p = decodeURI(p);
      } catch {
        /* as it was printed */
      }
    }
    p = plain(p);
    const absolute = /^(?:\/|[A-Za-z]:)/.test(p);
    if (absolute && !p.toLowerCase().startsWith(`${root.toLowerCase()}/`)) continue;
    const rel = absolute ? p.slice(root.length + 1) : p.replace(/^\.\//, "");
    if (/(?:^|\/)(?:node_modules|site-packages|\.venv|vendor)\//.test(rel) || rel.startsWith("../")) continue;
    return { path: rel, line: s.line };
  }
  return null;
}

/** A command by what it runs: with the workspace's own path in it or without,
 *  gone into first or not. */
export function plainCommand(command: string, workspace: string): string {
  const root = workspace.replace(/[\\/]+$/, "");
  let c = command.trim().replace(/\s+/g, " ");
  if (!root) return c;
  for (const r of [`/private${root}`, root]) c = c.split(`${r}/`).join("").split(r).join(".");
  return c.replace(/^cd (?:"\."|'\.'|\.\/?) *(?:&&|;) */, "").replace(/(^|\s)\.\/(?=\S)/g, "$1");
}

/** Does a command change files or fetch things, rather than run or test the
 *  code? One that fails says nothing of the edits before it. */
export function onlyHandlesFiles(command: string): boolean {
  return /^\s*(?:cd\s+\S+\s*(?:&&|;)\s*)?(?:sudo\s+)?(?:sed|perl|awk|mv|cp|rm|mkdir|rmdir|chmod|chown|ln|touch|tar|unzip|zip|git|curl|wget|brew|apt(?:-get)?|pip3?|npm\s+(?:i|install|ci)|pnpm\s+(?:i|install|add)|yarn\s+(?:install|add))\b/.test(command);
}

/** One failure of a command: what it printed, and the line of code it names. */
export type Failure = { output: string; code: string };

/** The same failure once more? How long it took differs from run to run, and
 *  an edit higher up moves the line: it is the same one with the same code on
 *  it, and another where the code differs. */
export function sameFailure(a: Failure, b: Failure): boolean {
  const bare = (t: string) =>
    t
      .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds)\b/g, "")
      .replace(/(\.[A-Za-z]\w*)(?::\d+){1,2}/g, "$1")
      .replace(/(\.[A-Za-z]\w*", line) \d+/g, "$1")
      .trim();
  return a.code.trim() === b.code.trim() && bare(a.output) === bare(b.output);
}

/** The line that printed `output`, among the files changed this turn, where a
 *  program reports a fault in words of its own ("无法读取 5") and no line is
 *  named: the longest piece of it that one line of them holds, and only one. */
export function printedAt(
  output: string,
  files: { path: string; text: string }[],
): { path: string; line: number; code: string } | null {
  const pieces = new Set<string>();
  for (const raw of output.split("\n")) {
    const l = raw.trim();
    if (!l || /^\[(?:exit|stderr|stdout)\b/.test(l)) continue;
    // What is filled in as it is printed — numbers, names, paths — is not in
    // the code, so the pieces are what stands between those.
    for (const p of l.split(/\d+|["'`<>()[\]{}]|\S*[/\\]\S*|\s-{1,2}\S+/)) {
      const t = p.trim();
      const wide = (t.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) ?? []).length;
      if (wide >= 4 || (t.length >= 10 && /[A-Za-z]{3,}\s+[A-Za-z]{2,}/.test(t))) pieces.add(t);
    }
  }
  for (const piece of [...pieces].sort((a, b) => b.length - a.length)) {
    const at: { path: string; line: number; code: string }[] = [];
    for (const f of files) {
      f.text.split("\n").forEach((code, i) => {
        if (code.includes(piece)) at.push({ path: f.path, line: i + 1, code });
      });
    }
    if (at.length === 1) return at[0];
  }
  return null;
}

/** After this many edits with not a letter of the error changed, the turn
 *  pauses and says what it is stuck on. */
export const SAME_FAILURE_LIMIT = 6;

/** For a command that fails after an edit exactly as it did before it: the
 *  edit was not where the fault is. `code`: the line the error names; `times`:
 *  how many edits have left it so. */
export function sameFailureNote(site: { path: string; line: number } | null, code: string, zh: boolean, times = 1): string {
  const at = site && code.trim() ? `${site.path}:${site.line}\n    ${code.trim().slice(0, 200)}` : "";
  if (times >= 2) {
    return zh
      ? `[提示] 已经改了 ${times} 次,报错一个字都没变:一直改的地方不是出错的地方。先别再改,弄清楚原因:${at ? `报错出自这一行:\n${at}\n在它前面临时加一句打印,把它用到的每个值打出来,` : "在出错的那一步前面临时加一句打印,把用到的值打出来,"}用同样的命令跑一次,看是哪个值不对、它最后一次是在哪一行被赋值的,只改那一行,再把打印去掉。`
      : `[note] ${times} edits, and not a letter of the error has changed: what you keep editing is not where the fault is. Stop editing and find out why. ${at ? `The error comes from this line:\n${at}\nPrint every value it uses just before it for now, ` : "Print the values in use just before the step that fails for now, "}run the same command, see which value is wrong and which line set it last, change only that line, and take the print out again.`;
  }
  return zh
    ? `[提示] 报错和修改之前一模一样,说明刚才的修改没有碰到出错的地方。${at ? `报错出自这一行:\n${at}\n先弄清楚这一行用到的值是在哪里得到的、此刻是什么,再去改那里——看不出来就在它前面临时加一句打印,用同样的命令再跑一次。` : "不要原样重跑。"}`
    : `[note] This is the very error from before the edit, so the edit did not touch what causes it. ${at ? `It comes from this line:\n${at}\nWork out where the values used on that line come from and what they are here, and change it there; if you cannot tell, print them just before it for now and run the same command.` : "Do not run this again unchanged."}`;
}
