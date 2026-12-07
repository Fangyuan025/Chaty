import { describe, expect, it } from "vitest";
import { notePreview } from "./notifyText";

describe("what a notification says of a reply", () => {
  it("skips the thought and the marks", () => {
    expect(notePreview("<think>let me see</think>\n\n## Answer\n\n**Yes** — use `snake_case` for [names](https://x.y).")).toBe(
      "Answer Yes — use snake_case for names.",
    );
    expect(notePreview("- one\n- two\n\n> quoted *bit*")).toBe("one two quoted bit");
  });

  it("leaves code out, unless there is nothing else", () => {
    expect(notePreview("Here:\n\n```py\nprint(1)\n```\nDone.")).toBe("Here: Done.");
    expect(notePreview("```js\n\nconsole.log(2)\n```")).toBe("console.log(2)");
  });

  it("keeps it to one short line", () => {
    const s = notePreview("word ".repeat(100), 40);
    expect(s.length).toBe(40);
    expect(s.endsWith("…")).toBe(true);
    expect(notePreview("| a | b |\n|---|---|\n| 1 | 2 |")).toBe("a b 1 2");
  });

  it("says nothing of a reply still thinking", () => {
    expect(notePreview("<think>still going")).toBe("");
  });
});
