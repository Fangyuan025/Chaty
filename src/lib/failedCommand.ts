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

/** A failure without what differs from run to run: how long it took. */
export function sameFailure(a: string, b: string): boolean {
  const bare = (t: string) => t.replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds)\b/g, "").trim();
  return bare(a) === bare(b);
}

/** For a command that fails after an edit exactly as it did before it: the
 *  edit was not where the fault is. `code`: the line the error names. */
export function sameFailureNote(site: { path: string; line: number } | null, code: string, zh: boolean): string {
  const at = site && code.trim() ? `${site.path}:${site.line}\n    ${code.trim().slice(0, 200)}` : "";
  return zh
    ? `[提示] 报错和修改之前一模一样,说明刚才的修改没有碰到出错的地方。${at ? `报错指的是这一行:\n${at}\n先弄清楚这一行用到的值是在哪里得到的、此刻是什么,再去改那里;` : ""}不要原样重跑。`
    : `[note] This is the very error from before the edit, so the edit did not touch what causes it. ${at ? `The line it names:\n${at}\nWork out where the values used on that line come from and what they are here, and change it there. ` : ""}Do not run this again unchanged.`;
}
