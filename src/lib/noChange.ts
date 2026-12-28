/** Whether a message says that nothing is to be changed — "不用改,解释一下就行",
 *  "No change needed, just explain." — in the words it says it with.
 *
 *  A small model asked so explains, and then mends what it explained: Qwen3.5
 *  9B, told exactly that, rewrote the line. So the loop holds it to the words
 *  (see runAgentTurn). Only a clause that says this and nothing else counts:
 *  "README 不用改" and "don't change the tests" are about one thing among
 *  others, and a message that also asks for a change means that change. */
export function noChangeAsked(text: string): string | null {
  const clauses = text
    .replace(/[’`]/g, "'")
    .split(/[,,。;;!!??\n—]|\.(?=\s|$)|\s-\s|\s(?=but\s)/i)
    .map((c) => c.trim())
    .filter(Boolean);
  const zh = /^(请|你|就|但是?|所以|也|都)*(代码|文件|源码)?(请|都|也)?先?(别|不要|不用|不必|无需|不需要|不许|不准)(去|再|帮我|给我)?(修改|改动|改|动|碰)(任何|我的|这些|现有的?)?(代码|文件|源码|东西|内容)?(了|哦|啊|哈|呢|它)?$/;
  const en =
    /^((please|but|and|so|also|just)\s+)*(no (code |file )?(changes?|edits?)( (is|are))?( (needed|necessary|required|please|yet|for now))*|(don't|dont|do not) (change|edit|modify|touch|fix)( (anything|it|them|any (files?|code)|the (code|files?)|code|files))?( (yet|for now|please))*|without (changing|editing|modifying|touching) (anything|any (files?|code)|the (code|files?)))$/i;
  const said = clauses.find((c) => zh.test(c) || en.test(c));
  if (!said) return null;
  // "先别改", "not yet": of this turn whatever else is spoken of.
  if (/先(别|不)|\b(yet|for now)\b/i.test(said)) return said;
  const asks = clauses.some(
    (c) =>
      c !== said &&
      !/怎么|怎样|如何|为什么|为何|哪|什么|是不是|有没有|会不会/.test(c) &&
      !/\b(why|how|what|which|where|whether|explain)\b/i.test(c) &&
      (/改成|改为|改掉|换成|替换|添加|加上|加个|加一|新增|新建|创建|建一|建个|删掉|删除|删了|修好|修复|修一|重构|实现|重命名|写一|写个|写份|补一|补上|生成|优化|更新/.test(c) ||
        /\b(change|rename|add|create|make|fix|delete|remove|replace|write|update|refactor|implement|set|build|generate|move|improve|convert)\b/i.test(c)),
  );
  return asks ? null : said;
}
