// The few tags models write in Markdown for what Markdown has no mark for: a
// line break in a table's cell, most of all, and 10<sup>-3</sup>. HTML is not
// run in a reply, and is shown as it was written; these are drawn as what they
// mean, without any attributes they have.

/* eslint-disable @typescript-eslint/no-explicit-any */
const BREAK = /^<br\s*\/?>$/i;
const TAG = /^<(\/?)(sub|sup|kbd|mark|u|small|ins)(?:\s[^<>]*)?>$/i;

/** Is there any of it in this text? */
export const hasInlineHtml = (text: string): boolean => /<(?:br\s*\/?|\/(?:sub|sup|kbd|mark|u|small|ins))>/i.test(text);

export function remarkInlineHtml() {
  const walk = (node: any) => {
    const kids: any[] | undefined = node.children;
    if (!kids) return;
    for (let i = 0; i < kids.length; i++) {
      const kid = kids[i];
      if (kid.type !== "html") {
        walk(kid);
        continue;
      }
      const html = String(kid.value).trim();
      if (BREAK.test(html)) {
        // On a line of its own it is a block, and there is a gap there as it is.
        if (node.type === "root" || node.type === "listItem" || node.type === "blockquote") kids.splice(i--, 1);
        else kids[i] = { type: "break" };
        continue;
      }
      const open = TAG.exec(html);
      if (!open || open[1]) continue;
      const name = open[2].toLowerCase();
      const end = kids.findIndex((k, j) => j > i && k.type === "html" && new RegExp(`^</${name}\\s*>$`, "i").test(k.value));
      if (end < 0) continue;
      const within = { type: "emphasis", data: { hName: name }, children: kids.slice(i + 1, end) };
      kids.splice(i, end - i + 1, within);
      walk(within);
    }
  };
  return (tree: any) => walk(tree);
}
