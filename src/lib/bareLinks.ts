// Where an address written bare in a sentence ends.
//
// GitHub's rule takes everything up to a space, and a model writing Chinese
// puts none after an address: "**http://127.0.0.1:8734**(如需关闭告诉我)" was
// one long link that opened nowhere, with the bold's stars left in the text.

const CJK = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}";
/** Full-width punctuation is never part of an address. */
const WIDE = "，。、；：！？（）【】「」『』《》〈〉“”‘’…—～";
/** The end: full-width punctuation; ASCII punctuation with a Chinese word
 *  after it; or such a word right after the host. */
const END = new RegExp(`[${WIDE}]|[(),;:!?\\[\\]]+(?=[${CJK}${WIDE}])`, "u");
const HOST = new RegExp(`^(?:https?:\\/\\/)?[\\w.-]+(?::\\d+)?(?=[${CJK}])`, "iu");
const ASCII = /^[\x21-\x7e]*$/;

/** How much of a bare address is the address. */
export function addressEnd(url: string): number {
  const host = HOST.exec(url);
  if (host) return host[0].length;
  const end = END.exec(url);
  if (!end) return url.length;
  // "wiki/沙丘(電影)": in an address that has such words of its own, only
  // full-width punctuation ends it.
  if (WIDE.includes(end[0][0]) || ASCII.test(url.slice(0, end.index))) return end.index;
  const wide = new RegExp(`[${WIDE}]`, "u").exec(url);
  return wide ? wide.index : url.length;
}

/** Text with an address GitHub's rule would run past the end of. */
export function runsOn(text: string): boolean {
  for (const m of text.matchAll(/(?:https?:\/\/|www\.)[^\s<]+/gi))
    if (m[0].includes("**") || addressEnd(m[0]) < m[0].length) return true;
  return false;
}

/** The address at the start of `run`, without the punctuation that ends the
 *  sentence rather than it. A bracket is the address's when it opened there. */
function addressIn(run: string): string {
  let url = run.slice(0, addressEnd(run));
  for (;;) {
    const last = url[url.length - 1];
    if (last === ")" && url.split("(").length >= url.split(")").length) return url;
    if (!last || !/[!"&'),.:;<>?\]}*_~]/.test(last)) return url;
    url = url.slice(0, -1);
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
const link = (text: string) => ({
  type: "link",
  title: null,
  url: /^www\./i.test(text) ? `http://${text}` : text,
  children: [{ type: "text", value: text }],
});

/** After remark-gfm, for text that `runsOn`. The tokenizer's own addresses are
 *  turned off, so that bold and code beside one are read as such, and the ones
 *  in what is left, plain text, are linked here — the package's second look at
 *  it finds only hosts with a dot in them, and "localhost" has none. */
export function remarkBareLinks(this: any) {
  const data = this.data();
  (data.micromarkExtensions ??= []).push({ disable: { null: ["protocolAutolink", "wwwAutolink"] } });
  const split = (value: string): any[] | null => {
    const out: any[] = [];
    let at = 0;
    for (const m of value.matchAll(/(?<![A-Za-z0-9])(?:https?:\/\/|www\.)[^\s<]+/gi)) {
      // One run may hold two, with a comma between.
      if (m.index < at) continue;
      const url = addressIn(m[0]);
      if (!/^(?:https?:\/\/|www\.)[\w-]/i.test(url)) continue;
      if (m.index > at) out.push({ type: "text", value: value.slice(at, m.index) });
      out.push(link(url));
      at = m.index + url.length;
    }
    if (!out.length) return null;
    const rest = value.slice(at);
    if (rest) out.push(...(split(rest) ?? [{ type: "text", value: rest }]));
    return out;
  };
  const walk = (node: any) => {
    const kids: any[] | undefined = node.children;
    if (!kids) return;
    for (let i = 0; i < kids.length; i++) {
      const kid = kids[i];
      if (kid.type === "link") {
        // One the package linked: its text back, to be cut like the rest.
        if (!isPlainLink(kid)) continue;
        kids[i] = { type: "text", value: kid.children[0].value };
      } else if (kid.type !== "text") {
        if (kid.type !== "linkReference") walk(kid);
        continue;
      }
      // Beside each other again, as they were in the text.
      while (kids[i + 1]?.type === "text" || isPlainLink(kids[i + 1])) {
        const [next] = kids.splice(i + 1, 1);
        kids[i] = { type: "text", value: kids[i].value + (next.value ?? next.children[0].value) };
      }
      const parts = split(kids[i].value);
      if (!parts) continue;
      kids.splice(i, 1, ...parts);
      i += parts.length - 1;
    }
  };
  return (tree: any) => walk(tree);
}

/** An address the package linked out of plain text: it has no place in the
 *  source, as a link written as one has. */
function isPlainLink(n: any): boolean {
  if (n?.type !== "link" || n.position || n.children.length !== 1 || n.children[0].type !== "text") return false;
  const text = n.children[0].value;
  return n.url === text || n.url === `http://${text}`;
}
/* eslint-enable @typescript-eslint/no-explicit-any */
