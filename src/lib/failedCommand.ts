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
 *  gone into first or not, in a shell of its own (`bash -c "…"`) or not. */
export function plainCommand(command: string, workspace: string): string {
  const root = workspace.replace(/[\\/]+$/, "");
  let c = command.trim().replace(/\s+/g, " ");
  // A shell started to run it is the same command still.
  const inner = /^(?:\/bin\/)?(?:ba|z|da)?sh (?:-l )?-l?c (["'])(.*)\1$/.exec(c);
  if (inner && !inner[2].replace(/\\./g, "").includes(inner[1])) c = inner[2].replace(/\\(["\\$`])/g, "$1").trim();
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

/** Where a script took an option for the name of a file — `count.js --top 2`
 *  failing with "ENOENT … open '--top'", or "cannot read 2" — what it was given
 *  and where. An option added to a script that reads its first argument as a
 *  file ends so, and chaty-qwen3.5-4b, which saw as much, rewrote the lines
 *  around it twenty times over. Null for any other failure. */
export function optionTakenForFile(command: string, output: string, zh: boolean, text = ""): string | null {
  const [words, script] = scriptIn(command);
  if (script < 0) return null;
  const rest = words.slice(script + 1);
  const end = rest.findIndex((w) => /^(?:[|&;<>]|\d?>)/.test(w));
  const args = end < 0 ? rest : rest.slice(0, end);
  const isOption = (w: string) => /^--?[A-Za-z]/.test(w);
  const isNumber = (w: string | undefined) => w !== undefined && /^-?\d+(?:\.\d+)?$/.test(w);
  const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const missing = output
    .split("\n")
    .filter((l) => /ENOENT|no such file|not found|cannot (?:open|read|find)|can't (?:open|read|find)|could not (?:open|read|find)|failed to (?:open|read)|FileNotFound|无法(?:读取|打开)|找不到|不存在|读取失败|打开失败/i.test(l));
  const taken = args.find((w, i) => {
    if (isOption(w)) return missing.some((l) => new RegExp(`(?:^|[\\s'"\`/\\\\::(「])${esc(w)}(?:$|[\\s'"\`),,。」])`).test(l));
    // A number is a file's name only where it was an option's.
    if (!isNumber(w) || i === 0 || !isOption(args[i - 1])) return false;
    return missing.some((l) => new RegExp(`['"\`/\\\\「]${esc(w)}['"\`」]|[\\s::/\\\\]${esc(w)}\\s*$`).test(l));
  });
  if (taken === undefined) return null;
  const python = words.slice(0, script).some((w) => /python/.test(w)) || /\.py$/i.test(words[script]);
  const js = /\.[mc]?[jt]sx?$/i.test(words[script]);
  const nth = (i: number) => (js ? `process.argv[${i + 2}]` : python ? `sys.argv[${i + 1}]` : zh ? `第 ${i + 1} 个参数` : `argument ${i + 1}`);
  const given = args.map((w, i) => (zh ? `${nth(i)} 是 ${w}` : `${nth(i)} is ${w}`)).join(zh ? "," : ", ");
  const file = args.find((w, i) => !isOption(w) && !(isNumber(w) && i > 0 && isOption(args[i - 1])));
  // How to take it out, in the script's own language: told in words alone, the
  // 4B read `--top` and its number as one argument, and the number was the
  // file's name next.
  const at = args.indexOf(taken);
  const option = (isOption(taken) ? taken : args[at - 1]).replace(/=.*$/, "");
  const valued = !isOption(taken) || (!taken.includes("=") && isNumber(args[at + 1]));
  const after = zh ? "要放在拿走选项之后;… 换成默认的文件名" : "after the option is out, not before; … is the default name";
  const how = taken.includes("=")
    ? js
      ? [
          "const args = process.argv.slice(2);",
          `const at = args.findIndex((a) => a === "${option}" || a.startsWith("${option}="));`,
          `const value = at < 0 ? undefined : args[at].includes("=") ? args.splice(at, 1)[0].split("=")[1] : args.splice(at, 2)[1];`,
          `const file = args[0] || "…"; // ${after}`,
        ].join("\n    ")
      : ""
    : js
      ? [
          "const args = process.argv.slice(2);",
          `const at = args.indexOf("${option}");`,
          valued ? "const value = at < 0 ? undefined : args.splice(at, 2)[1];" : "const given = at >= 0 && args.splice(at, 1).length > 0;",
          `const file = args[0] || "…"; // ${after}`,
        ].join("\n    ")
      : python
        ? [
            "args = sys.argv[1:]",
            ...(valued
              ? ["value = None", `if "${option}" in args:`, `    at = args.index("${option}")`, "    value = args[at + 1]", "    del args[at:at + 2]"]
              : [`given = "${option}" in args`, `args = [a for a in args if a != "${option}"]`]),
            `file = args[0] if args else "…"  # ${after}`,
          ].join("\n    ")
        : "";
  // Its own lines, by number: chaty-qwen3.5-4b wrote the whole file anew five
  // times, the one line it had to change as it was each time.
  const now = argumentLines(text).map(([n, l]) => `    ${words[script]}:${n}  ${l}`).join("\n");
  const own = now ? (zh ? `\n文件里现在是这几行:\n${now}` : `\nIn the file now:\n${now}`) : "";
  const shown =
    own +
    (how
      ? zh
        ? `\n${now ? "用 edit_file 把它们换成这样" : "照这样写,替换掉原来取参数和取文件名的几行"}:\n    ${how}`
        : `\n${now ? "Put this in their place with edit_file" : "Write it like this, in place of the lines that read the arguments and the file's name now"}:\n    ${how}`
      : "");
  return (zh
    ? `[提示] 报错里的 ${taken} 不是文件,是命令里的选项:${given}。取文件名的那一行把它当成了文件名。先把选项${valued ? "和它的值(两个单独的参数)" : ""}从参数里拿走,剩下的第一个才是文件名;${file ? `这条命令里是 ${file}。` : "这条命令没有写文件名,该用默认的那个。"}`
    : `[note] ${taken} in the error is no file but one of the command's options: ${given}. The line that gets the file's name took it for one. Take the option${valued ? " and its value, which are two arguments," : ""} out of the arguments first; the first of what is left is the file's name${file ? `, here ${file}.` : ". This command names no file, so the default is the one to use."}`) + shown;
}

/** The words of a command, and which of them is the script it runs (-1). */
function scriptIn(command: string): [string[], number] {
  const words = (command.match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? []).map((w) => w.replace(/^(["'])(.*)\1$/, "$2"));
  return [
    words,
    words.findIndex(
      (w, i) =>
        /\.(?:[mc]?[jt]sx?|py|rb|pl|php|sh)$/i.test(w) &&
        (/^\.{0,2}\//.test(w) || words.slice(0, i).some((p) => /^(?:.*\/)?(?:node|bun|deno|tsx|ts-node|python[\d.]*|ruby|perl|php|bash|sh|zsh)$/.test(p))),
    ),
  ];
}

/** The script a command runs, as it writes it. */
export function scriptOf(command: string): string | null {
  const [words, at] = scriptIn(command);
  return words[at] ?? null;
}

/** The lines of a script that take its arguments up, at most six. */
function argumentLines(text: string): [number, string][] {
  return text
    .split("\n")
    .map((l, i): [number, string] => [i + 1, l.trim().slice(0, 160)])
    .filter(([, l]) => /\b(?:process\.argv|sys\.argv|argv|ARGV|\w*[aA]rgs)\b/.test(l) && !/^(?:\/\/|#|\*|import\b)|console\.|print\(/.test(l))
    .slice(0, 6);
}

/** For a file written again as it already was: nothing has changed, and what
 *  failed on it fails still. */
export function sameTextNote(path: string, failed: string | null, zh: boolean): string {
  const c = failed && failed.length > 160 ? `${failed.slice(0, 160)}…` : failed;
  return zh
    ? `这次写的内容和 ${path} 里原来的一字不差,文件没有任何变化。${c ? `\`${c}\` 在这份代码上是失败的,再跑一遍还是一样。找到真正要改的那几行,用 edit_file 只改它们。` : "不用再写,做下一步。"}`
    : `What was written is what ${path} already held, letter for letter: nothing has changed. ${c ? `\`${c}\` failed on this very code, and will again. Find the lines that have to change and change only those, with edit_file.` : "No need to write it again; do the next thing."}`;
}

/** A script run with an option and a value: which script, the value, and a
 *  key that is the same for every value. */
export function optionValue(command: string): { key: string; value: string; script: string } | null {
  if (/[|;&<>`$]/.test(command)) return null;
  const [words, at] = scriptIn(command);
  if (at < 0) return null;
  for (let i = at + 1; i < words.length; i++) {
    const joined = /^(--?[A-Za-z][\w-]*)=(.+)$/.exec(words[i]);
    const next = /^--?[A-Za-z][\w-]*$/.test(words[i]) && words[i + 1] !== undefined && !words[i + 1].startsWith("-") ? words[i + 1] : null;
    if (!joined && next === null) continue;
    const name = joined ? joined[1] : words[i];
    const rest = joined ? words.slice(i + 1) : words.slice(i + 2);
    return { key: [...words.slice(0, i), name, ...rest].join("\0"), value: joined ? joined[2] : next!, script: words[at] };
  }
  return null;
}

/** Names a script gives a value and does nothing with, the line of each. */
export function unusedNames(text: string): { name: string; line: number }[] {
  const out: { name: string; line: number }[] = [];
  text.split("\n").forEach((l, i) => {
    const name = /^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/.exec(l)?.[1] ?? /^\s*([A-Za-z_]\w*)\s*=(?!=)/.exec(l)?.[1];
    if (!name) return;
    const uses = text.match(new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`, "g"))?.length ?? 0;
    if (uses === 1) out.push({ name, line: i + 1 });
  });
  return out;
}

/** For two runs that differ in an option's value and in nothing they put out.
 *  chaty-qwen3.5-4b cut its list to the first N into a variable it never
 *  printed, saw all of them, and took the reading of `--top` apart. */
export function sameOutputNote(before: string, now: string, script: string, text: string, zh: boolean): string {
  const idle = unusedNames(text).slice(0, 3);
  const named = idle.map((u) => `${script}:${u.line} \`${u.name}\``).join(zh ? "、" : ", ");
  return zh
    ? `[提示] \`${now}\` 和 \`${before}\` 的输出一字不差。${named ? `文件里有算出来却没有任何地方用到的值:${named}。打印的那几行多半还在用原来的那个,改成用它。` : "如果这个值应当让输出不同,就是输出的地方没有用到它:从打印的那几行往回看,而不是去改读取参数的那几行。"}`
    : `[note] \`${now}\` and \`${before}\` put out exactly the same. ${named ? `The file has a value that is worked out and used nowhere: ${named}. The lines that print most likely still use the one before it; have them use this.` : "If the value ought to change what is put out, it is not used where that is done: look back from the lines that print, and leave the reading of the arguments alone."}`;
}

/** An option the user wrote with a blank after it (`--top N`), tried with an
 *  equals sign only: the way as asked for. Asked for `--top N`, chaty-qwen3.5-4b
 *  read `--top=` alone, tried `--top=3`, and gave `--top N` as the usage. */
export function askedWithABlank(asked: string, command: string): { option: string; as: string } | null {
  for (const m of command.matchAll(/(?:^|\s)(--[a-z][\w-]*)=(["']?)([^\s"']+)\2/gi)) {
    const [, option, , value] = m;
    const wrote = new RegExp(`${option}[ \\u00a0]+(?:[A-Z]\\b|\\d|<|\\[|[\\u4e00-\\u9fff])`);
    if (wrote.test(asked) && !asked.includes(`${option}=`)) return { option, as: `${option} ${value}` };
  }
  return null;
}

export function askedWithABlankNote(a: { option: string; as: string }, zh: boolean): string {
  return zh
    ? `[提示] 用户写的用法是 \`${a.option}\` 后面空一格再写值,刚才试的是等号写法。照用户的写法 \`${a.as}\` 也跑一遍,两种都要能用。`
    : `[note] The user wrote \`${a.option}\` with a space before its value, and this tried it with an equals sign. Run it the user's way too, \`${a.as}\`: both should work.`;
}

/** A path in the form of an address handed to a file call: "ENOENT … open
 *  'file:///w/notes.txt'", for a file that is there. `new URL("notes.txt",
 *  import.meta.url).href` is how it comes about, and chaty-qwen3.5-4b, which
 *  printed the address and found it right, gave up on modules altogether. */
export function urlTakenForFile(output: string, zh: boolean): string | null {
  const said = output
    .split("\n")
    .some((l) => /file:\/\/\/?[^\s'"`)]+/.test(l) && !/^\s*at\s|module|package|import/i.test(l) && /ENOENT|no such file|not found|cannot (?:open|read|find)|could not (?:open|read|find)|failed to (?:open|read)|无法(?:读取|打开)|找不到|不存在|读取失败|打开失败/i.test(l));
  if (!said) return null;
  return zh
    ? `[提示] 文件不一定缺:报错里的路径是网址的写法(file://…),读文件的函数不认这样的字符串。用 new URL(…) 得到的就原样传给 fs,不要取 .href,也不要拼进字符串;要普通路径,就用 node:url 的 fileURLToPath(…) 转一下。`
    : `[note] The file may well be there: the path in the error is written as an address (file://…), and a file call does not take such a string. Hand fs the URL object itself, not its .href or a string made of it; for a plain path use fileURLToPath(…) from node:url.`;
}

/** The blocks of a JavaScript text: where each opens and closes. Null where
 *  the braces do not come out even, so that nothing is said on a guess. */
function blocks(text: string): { from: number; to: number }[] | null {
  const found: { from: number; to: number }[] = [];
  /** Open braces; one of a template's `${` is no block. */
  const open: { from: number; template: boolean }[] = [];
  let last = "";
  let i = 0;
  const template = () => {
    for (; i < text.length; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === "`") return;
      else if (text[i] === "$" && text[i + 1] === "{") return void open.push({ from: ++i, template: true });
    }
  };
  for (; i < text.length; i++) {
    const c = text[i];
    if (/\s/.test(c)) continue;
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
      if (!i) return null;
      continue;
    }
    if (c === "'" || c === '"') {
      for (i++; i < text.length && text[i] !== c && text[i] !== "\n"; i++) if (text[i] === "\\") i++;
    } else if (c === "`") {
      i++;
      template();
    } else if (c === "/" && (!last || /[(,=:[!&|?{};+\-*%~^<>]/.test(last) || /\b(?:return|typeof|case|in|of)\s*$/.test(text.slice(Math.max(0, i - 12), i)))) {
      let set = false;
      for (i++; i < text.length && text[i] !== "\n" && (set || text[i] !== "/"); i++) {
        if (text[i] === "\\") i++;
        else if (text[i] === "[") set = true;
        else if (text[i] === "]") set = false;
      }
    } else if (c === "{") open.push({ from: i, template: false });
    else if (c === "}") {
      const o = open.pop();
      if (!o) return null;
      if (o.template) {
        i++;
        template();
      } else found.push({ from: o.from, to: i });
    }
    last = c;
  }
  return open.length ? null : found;
}

/** "filename is not defined", of a name the file does declare: with `const`
 *  inside a `try { }`, and used in its `catch`. chaty-qwen3.5-4b read the file,
 *  saw the declaration, and put the error down to the arguments, to Node, to
 *  the module's kind, for twenty steps. */
export function outOfScopeNote(output: string, line: number, text: string, zh: boolean): string | null {
  const name = /ReferenceError: ([\w$]+) is not defined|Can't find variable: ([\w$]+)|Cannot find name '([\w$]+)'/.exec(output)?.slice(1).find(Boolean);
  if (!name) return null;
  const lines = text.split("\n");
  const starts = [0];
  for (const l of lines) starts.push(starts[starts.length - 1] + l.length + 1);
  if (line < 1 || line > lines.length) return null;
  const word = `${name.replace(/\$/g, "\\$")}(?![\\w$])`;
  const use = lines[line - 1].search(new RegExp(`(?<![\\w$.])${word}`));
  if (use < 0) return null;
  const at = starts[line - 1] + use;
  const lineAt = (o: number) => starts.findIndex((s) => s > o);
  const all = blocks(text);
  if (!all) return null;
  const around = (o: number) => all.filter((b) => b.from < o && o < b.to).sort((a, b) => a.from - b.from);
  const here = around(at);
  for (const d of text.matchAll(new RegExp(`(?<![\\w$.])(const|let)\\s+(?:${word}|[{[][^=;]*?(?<![\\w$.])${word}[^=;]*?[}\\]]\\s*=)`, "g"))) {
    const block = around(d.index).find((b) => !here.includes(b));
    if (!block) return null;
    const [from, to] = [lineAt(block.from), lineAt(block.to)];
    const declared = lineAt(d.index);
    const opener = lines[from - 1].slice(0, block.from - starts[from - 1]);
    const isFunction = /=>\s*$|\bfunction\b/.test(opener) || (/\)\s*$/.test(opener) && !/(?:^|[\s;}])(?:if|for|while|switch|catch|with)\s*\(/.test(opener));
    const where = zh
      ? `[提示] \`${name}\` 不是没有写:它在第 ${declared} 行用 ${d[1]} 声明在一对花括号里面(第 ${from} 行到第 ${to} 行),只在那里面有效,第 ${line} 行在外面。和命令、参数、模块类型都没有关系。`
      : `[note] \`${name}\` is declared, on line ${declared}, but with ${d[1]} inside a pair of braces (lines ${from} to ${to}), and it exists only in there; line ${line} is outside. The command, its arguments and the kind of module have nothing to do with it.`;
    const simple = d[0].trim().endsWith(name) && !/^\s*\}/.test(opener);
    const how = isFunction
      ? zh
        ? "那是一个函数里面的变量:外面要用,就让函数把它返回,或者改成在函数外面声明。"
        : "It belongs to a function: have the function return it, or declare it outside."
      : simple
        ? zh
          ? `改法:在第 ${from} 行前面加一行 \`let ${name};\`,再把第 ${declared} 行开头的 ${d[1]} 去掉,只留赋值。`
          : `To mend it: put \`let ${name};\` on a line of its own before line ${from}, and take the ${d[1]} off line ${declared}, leaving the assignment.`
        : zh
          ? "改法:把声明挪到这对花括号之前、两处都看得到的地方。"
          : "To mend it: move the declaration out, before those braces, where both places see it.";
    return `${where}${zh ? "" : " "}${how}`;
  }
  return null;
}

/** What the files changed this turn have read like, and what failed on them.
 *  Mending one use of a script broke another, and mending that one brought the
 *  first text back, word for word: chaty-qwen3.5-4b went round so twice, and
 *  ended on the text that did not work. */
export class TriedTexts {
  private now = new Map<string, string>();
  private at = "";
  private failedOn = new Map<string, string>();

  /** `path` as an edit has left it. The command that failed when all of them
   *  read as they do again now, if one did. */
  edited(path: string, text: string): string | null {
    const before = this.at;
    this.now.set(path, mark(text));
    this.at = [...this.now].sort(([a], [b]) => (a < b ? -1 : 1)).map((e) => e.join(":")).join("|");
    return this.at === before ? null : (this.failedOn.get(this.at) ?? null);
  }

  /** What failed on the files as they are, if anything did. */
  failedNow(): string | null {
    return this.failedOn.get(this.at) ?? null;
  }

  /** `command` failed, or worked, on the files as they are. */
  ran(command: string, ok: boolean): void {
    if (!this.at) return;
    if (!ok) this.failedOn.set(this.at, command);
    else if (this.failedOn.get(this.at) === command) this.failedOn.delete(this.at);
  }
}

/** A text's length and hash: enough to know it again within a turn. */
function mark(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  return `${text.length}.${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
}

export function triedNote(command: string, zh: boolean): string {
  const c = command.length > 160 ? `${command.slice(0, 160)}…` : command;
  return zh
    ? `[提示] 这次改完,代码又和先前某一次修改之后一模一样,那时 \`${c}\` 是失败的。不要在两种写法之间来回换:把每种用法各需要什么想清楚,写成同时都能满足的代码,再把这几条命令都跑一遍。`
    : `[note] The code now reads exactly as it did after an earlier edit, and \`${c}\` failed on it then. Do not go back and forth between two ways: work out what each use needs, write what meets them all, and run every one of these commands again.`;
}

/** After this many edits with not a letter of the error changed, the turn
 *  pauses and says what it is stuck on. */
export const SAME_FAILURE_LIMIT = 6;

/** For a command that fails after an edit exactly as it did before it: the
 *  edit was not where the fault is. `code`: the line the error names; `times`:
 *  how many edits have left it so; `back`: it failed another
 *  way in between; `known`: what the fault is gets said beside it, so only that
 *  the edits have not touched it. */
export function sameFailureNote(site: { path: string; line: number } | null, code: string, zh: boolean, times = 1, back = false, known = false): string {
  const at = site && code.trim() ? `${site.path}:${site.line}\n    ${code.trim().slice(0, 200)}` : "";
  if (known) {
    return zh
      ? `[提示] ${times} 次修改之后,报错还是一模一样,没有改到出错的原因。${at ? `报错出自这一行:\n${at}` : ""}`
      : `[note] ${times === 1 ? "An edit" : `${times} edits`} later this is the very same error: what causes it was not touched. ${at ? `It comes from this line:\n${at}` : ""}`;
  }
  if (times >= 2) {
    return zh
      ? `[提示] ${back ? `改来改去,又回到了这个报错,这是第 ${times + 1} 次` : `已经改了 ${times} 次,报错一个字都没变`}:一直改的地方不是出错的地方。先别再改,弄清楚原因:${at ? `报错出自这一行:\n${at}\n在它前面临时加一句打印,把它用到的每个值打出来,` : "在出错的那一步前面临时加一句打印,把用到的值打出来,"}用同样的命令跑一次,看是哪个值不对、它最后一次是在哪一行被赋值的,只改那一行,再把打印去掉。`
      : `[note] ${back ? `This is the same error back again, for the ${times + 1}th time` : `${times} edits, and not a letter of the error has changed`}: what you keep editing is not where the fault is. Stop editing and find out why. ${at ? `The error comes from this line:\n${at}\nPrint every value it uses just before it for now, ` : "Print the values in use just before the step that fails for now, "}run the same command, see which value is wrong and which line set it last, change only that line, and take the print out again.`;
  }
  return zh
    ? `[提示] 报错和修改之前一模一样,说明刚才的修改没有碰到出错的地方。${at ? `报错出自这一行:\n${at}\n先弄清楚这一行用到的值是在哪里得到的、此刻是什么,再去改那里——看不出来就在它前面临时加一句打印,用同样的命令再跑一次。` : "不要原样重跑。"}`
    : `[note] This is the very error from before the edit, so the edit did not touch what causes it. ${at ? `It comes from this line:\n${at}\nWork out where the values used on that line come from and what they are here, and change it there; if you cannot tell, print them just before it for now and run the same command.` : "Do not run this again unchanged."}`;
}
