/** Chinese, Japanese or Korean letters (not their punctuation, which English
 *  text quoted from them can carry). */
const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/;

/** How far into a reply its language is looked for. */
const LEAD = 160;

/** Whether a reply is to be read in the type its Chinese, Japanese or Korean
 *  is in. Told from its start, code left out, so a reply being written
 *  settles on one within its first line or two and stays with it: an English
 *  one that comes to quote a word of Chinese does not change its type. */
export function readsInCjk(text: string): boolean {
  let prose = text.slice(0, 4000);
  if (prose.includes("```")) prose = prose.replace(/```[\s\S]*?(?:```|$)/g, " ");
  return CJK.test(prose.trimStart().slice(0, LEAD));
}
