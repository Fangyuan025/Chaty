import { describe, expect, it } from "vitest";
import { exampleArgs, notTwice, printsOnly, readsPageSource, toolInShell, toolMeant } from "./shellTool";

describe("a tool reached for through the shell", () => {
  it("is that tool's call where it says one thing only (verbatim, Qwen3.5 9B)", () => {
    expect(toolInShell("browser_navigate http://localhost:8080/index.html")).toEqual({
      name: "browser_navigate",
      args: { url: "http://localhost:8080/index.html" },
    });
    expect(toolInShell('bash_bg "cd /tmp/x && python3 -m http.server 8081"')).toEqual({
      name: "bash_bg",
      args: { command: "cd /tmp/x && python3 -m http.server 8081" },
    });
    expect(toolInShell("bash_bg npm run dev")?.args).toEqual({ command: "npm run dev" });
    expect(toolInShell('read_file({"path":"a.ts"})')).toEqual({ name: "read_file", args: { path: "a.ts" } });
    expect(toolInShell("browser_click '开始'")?.args).toEqual({ text: "开始" });
    expect(toolInShell("browser_refresh")).toEqual({ name: "browser_refresh", args: {} });
  });

  it("is left alone where it is a program, changes a file, or says more", () => {
    for (const c of [
      "npm run build",
      "pg_dump mydb",
      "write_file a.txt",
      "read_file a.ts | head",
      "read_file a.ts && ls",
      "read_file",
      'browser_type "a" "b"',
      "read_file {path: a}",
    ])
      expect(toolInShell(c), c).toBeNull();
  });

  it("puts a command in the background once", () => {
    expect(notTwice("npm run dev &")).toBe("npm run dev");
    expect(notTwice("bash -c \"cd x && python3 -m http.server 8080 &\"")).toBe("bash -c \"cd x && python3 -m http.server 8080\"");
    for (const c of ["a && b", "a & b", "node s.js", 'echo "a &"']) expect(notTwice(c)).toBe(c);
  });

  it("knows a command that only prints a sentence", () => {
    expect(printsOnly("bash -c \"sleep 2 && echo 'Browser opened...'\"")).toBe(true);
    expect(printsOnly("echo hi")).toBe(true);
    for (const c of ["echo hi > a.txt", "echo $(date)", "ls && echo done", "sleep 5", "echo a | wc", "npm run dev & echo up"])
      expect(printsOnly(c), c).toBe(false);
  });

  it("finds the tool the thought ends on", () => {
    expect(toolMeant("服务器已经启动了，现在用 browser_navigate 打开页面。", "bash")).toBe("browser_navigate");
    expect(toolMeant("I'll run it with bash", "bash")).toBeNull();
    expect(toolMeant("No need for write_file here: bash with echo does it.", "bash")).toBeNull();
    expect(toolMeant("read_file showed it; now bash_bg", "bash_bg")).toBeNull();
    expect(exampleArgs("browser_navigate", "http://localhost:8080")).toBe('{"url":"http://localhost:8080"}');
  });
});

describe("a page's source looked through", () => {
  it("is told from an answer of an API's", () => {
    for (const c of [
      'curl -s "http://localhost:8080" | grep -E "(setInterval|clearInterval)" ',
      "sleep 1 && curl -s http://localhost:8080 | head -50",
      'curl -s "http://localhost:8080?mode=tomato" | grep -E "(timer)" | head -10',
      "curl -s http://localhost:8080/ 2>/dev/null | grep title",
    ])
      expect(readsPageSource(c), c).toMatch(/^http:\/\/localhost:8080\/?$/);
    expect(readsPageSource("curl -s http://127.0.0.1:3000/index.html | grep -c function")).toBe("http://127.0.0.1:3000/index.html");
    for (const c of [
      "curl -s http://localhost:3000/api/items | head -5",
      "curl -s http://localhost:3000/health",
      "curl -s https://example.com | grep title",
      "curl -X POST http://localhost:3000/api/items -d '{}' | grep id",
      "grep -n localhost README.md | head",
    ])
      expect(readsPageSource(c), c).toBeNull();
  });
});
