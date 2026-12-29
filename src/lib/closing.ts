/** Whether a message only closes the talk — "谢谢,就这样。", "Perfect, thanks!"
 *  — with nothing asked in it.
 *
 *  In Code every turn carries the rules of a job (see narrateLine), and a
 *  model thanked under them reported the whole job once more: Qwen3.5 9B took
 *  21 seconds over "谢谢,就这样。" to list each thing it had done. Such a turn
 *  carries a line of its own instead.
 *
 *  Every clause has to be thanks, an end, or praise, and one of them thanks or
 *  an end. "好的,谢谢" to a question is a yes, though: where the last answer
 *  asked something, only a plain end counts. */
export function closesTalk(text: string, lastAnswer = ""): boolean {
  const clauses = text
    .replace(/[’`]/g, "'")
    .replace(/[\p{Extended_Pictographic}\u200d\ufe0f\u{1f3fb}-\u{1f3ff}]/gu, " ")
    .split(/[,,。.;;!!~~、\n—]|\s-\s/)
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean);
  if (!clauses.length || clauses.length > 5) return false;
  const thanks =
    /^((好的?|ok|okay|嗯嗯?|great|perfect|awesome|cool|many|no)\s*)?((太|非常|十分|真的?)?(感谢|谢谢|多谢|谢啦|谢了|辛苦)(你|您|帮忙|啦|了|咯|哈|啊|呀)*|(thanks|thank you|thx|ty|cheers)( (a lot|so much|very much|again|a bunch|for (the|your) help|for (this|that)|chaty))?)$/;
  const over =
    /^((那|好|行|嗯|先|今天)*(就)?(先)?(这样|到这里?)(吧|了|啦|就好|就行|就可以了?)*|没(有)?(别的|其他|其它|什么)(事|事情|问题|要求|需要)?了|没事了|不用了|(ok |okay |and )?(that's|that is|that'll be) (all|it|everything)( (for now|for today|i need|i needed|thanks))?|nothing else( for now)?|(we're|i'm|all) done|no further questions)$/;
  const praise =
    /^(好的?|行|可以了?|不错|挺好的?|很好|非常好|太好了|太棒了?|真棒|棒|完美|满意|很满意|搞定了?|收到|明白了?|知道了|嗯嗯?|ok|okay|great|perfect|nice|awesome|excellent|cool|good( (job|work))?|great (job|work)|well done|looks (good|great)|(it )?works( (great|well|now))?|got it|all good|love it)$/;
  if (!clauses.every((c) => thanks.test(c) || over.test(c) || praise.test(c))) return false;
  if (clauses.some((c) => over.test(c))) return true;
  return clauses.some((c) => thanks.test(c)) && !/[??]/.test(lastAnswer.trim().slice(-300));
}

export function closingLine(zh: boolean): string {
  return zh
    ? "\n\n(我只是在收尾,没有新的要求:用一句话回应就好。不要再总结做过的事,也不要调用任何工具。)"
    : "\n\n(I am only closing, there is nothing new to do: one sentence is enough. Don't sum up what was done again, and call no tool.)";
}
