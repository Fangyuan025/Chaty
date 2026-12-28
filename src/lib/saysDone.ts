/** Whether a thought ends with the work done and the answer next: "任务完成,
 *  现在给用户一个简洁的总结。" — "All done; now a short summary for the user."
 *
 *  What a model thinks and what it sends can part there. After a turn of
 *  calls the next thing out of a small one is a call again: asked to make a
 *  folder and nothing else, Qwen3.5 9B made it, thought exactly this, and
 *  listed the folder; and thought it, and listed it, to the step limit, three
 *  times in three.
 *
 *  Only the last sentence says what comes next, and one that has something
 *  still to look at, or to do first, is not this. */
export function saysDone(thinking: string): boolean {
  const tail = thinking.replace(/<\/?[\w|]+>/g, "").trim().slice(-400);
  const lines = tail.split(/(?<=[。!!??\n])|(?<=[.])\s/).map((l) => l.trim()).filter((l) => /[\p{L}\p{N}]/u.test(l));
  const last = lines.pop() ?? "";
  if (!last) return false;
  // "不用再调用工具了" says so too; its words are those of one that goes on.
  const next = last.replace(/(不用|不需要|不必|无需|不要|没必要)[^,,。;;]*/g, "").replace(/\b(no need|without|don't need|do not need|not)\b[^,.;]*/gi, "");
  const zh = /(给|向|对)用户[^。]{0,24}(总结|答复|回复|说明|汇报|反馈|回答)|(总结|答复|回复|汇报|反馈|回答)[^。]{0,8}用户|(直接|可以|应该|需要|现在)[^。]{0,16}(总结|答复|最终回答|交付)/;
  const en = /\b(summary|summari[sz]e|final answer|answer the user|respond|reply|report back|tell the user|let the user know|wrap up)\b/i;
  if (!zh.test(next) && !en.test(next)) return false;
  if (/先|然后|之前|再(看|确认|检查|验证|运行|读|查|跑)|还(需|要|没|差)|确认一下|检查一下|验证一下|看一下/.test(next)) return false;
  if (/\b(before|first|then|after (that|which)|once|one (last|more)|double.?check|(let me|need to|should|will|going to|to) (check|verify|confirm|run|look|read|list|test|make sure))\b/i.test(next)) return false;
  // "现在可以总结给用户了" — enough is known: a question's work is done so.
  if (/现在[^。,,]{0,6}可以|(足够|够了|全面)[^。]{0,16}(总结|答复|回复|回答)|可以[^。]{0,20}了[。!!]?$/.test(next)) return true;
  if (/\b(now I can|I can now|I have (enough|everything|all (the|I))|enough (information|context|detail))\b/i.test(next)) return true;
  const said = `${lines.slice(-3).join(" ")} ${last}`;
  return /完成|做完|已经?成功|成功(创建|执行|写入|修改|运行|了)|都?通过了?|搞定/.test(said) || /\b(complete[d]?|done|finished|successful(ly)?|succeeded|passed|works as expected)\b/i.test(said);
}
