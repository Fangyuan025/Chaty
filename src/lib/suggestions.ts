/**
 * What a new conversation offers to start with.
 *
 * Four fixed cards — quantum entanglement, a leave email, quicksort, a weekend
 * trip — were the same four every time the app opened, for as long as it was
 * used. Now four are drawn from a pool, each from a different kind of task,
 * drawn again for every new conversation and on asking for others.
 */

export type SuggestKind = "explain" | "write" | "code" | "plan" | "think" | "learn";

export interface Suggestion {
  kind: SuggestKind;
  zh: string;
  en: string;
  pt: string;
}

export const SUGGEST_KIND_KEY = {
  explain: "sgExplain",
  write: "sgWrite",
  code: "sgCode",
  plan: "sgPlan",
  think: "sgThink",
  learn: "sgLearn",
} as const;

export const SUGGESTIONS: Suggestion[] = [
  // explain
  { kind: "explain", zh: "用简单的话解释什么是量子纠缠", en: "Explain quantum entanglement in simple terms", pt: "Explique o emaranhamento quântico em termos simples" },
  { kind: "explain", zh: "为什么飞机能在天上飞？讲到中学生能听懂", en: "Why do planes stay up? Explain it for a high-schooler", pt: "Por que os aviões voam? Explique para um aluno do ensino médio" },
  { kind: "explain", zh: "通货膨胀是怎么发生的，对普通人有什么影响", en: "How does inflation happen, and what does it mean for ordinary people?", pt: "Como a inflação acontece e o que ela significa para as pessoas comuns?" },
  { kind: "explain", zh: "解释一下 HTTPS 是怎样保护我的数据的", en: "Explain how HTTPS keeps my data safe", pt: "Explique como o HTTPS protege meus dados" },
  { kind: "explain", zh: "大语言模型是怎么“预测下一个词”的", en: "How does a language model “predict the next word”?", pt: "Como um modelo de linguagem “prevê a próxima palavra”?" },
  // write
  { kind: "write", zh: "帮我写一封礼貌专业的请假邮件", en: "Write a polite, professional time-off request email", pt: "Escreva um e-mail educado e profissional pedindo folga" },
  { kind: "write", zh: "把这句话改得更有说服力：我们的产品很好用", en: "Make this more persuasive: “our product is easy to use”", pt: "Deixe isto mais persuasivo: “nosso produto é fácil de usar”" },
  { kind: "write", zh: "写一段 100 字以内的自我介绍，用于新团队见面", en: "Write a short self-introduction for meeting a new team", pt: "Escreva uma breve apresentação pessoal para conhecer uma nova equipe" },
  { kind: "write", zh: "帮我婉拒一个周末加班的请求", en: "Help me politely turn down a request to work this weekend", pt: "Me ajude a recusar educadamente um pedido para trabalhar no fim de semana" },
  { kind: "write", zh: "以秋天的第一场雨为题写一首短诗", en: "Write a short poem about the first rain of autumn", pt: "Escreva um poema curto sobre a primeira chuva do outono" },
  // code
  { kind: "code", zh: "用 Python 实现快速排序并讲解思路", en: "Implement quicksort in Python and explain the idea", pt: "Implemente o quicksort em Python e explique a ideia" },
  { kind: "code", zh: "写一个正则表达式匹配常见的邮箱地址，并逐段解释", en: "Write a regex for common email addresses and explain each part", pt: "Escreva uma regex para endereços de e-mail comuns e explique cada parte" },
  { kind: "code", zh: "Git 里 merge 和 rebase 有什么区别，各自什么时候用", en: "Git merge vs rebase: what's the difference, and when to use each?", pt: "Git merge vs rebase: qual a diferença e quando usar cada um?" },
  { kind: "code", zh: "用 SQL 找出每个部门工资最高的员工", en: "Find the highest-paid employee in each department with SQL", pt: "Encontre o funcionário mais bem pago de cada departamento com SQL" },
  { kind: "code", zh: "做一个带倒计时的番茄钟网页，单个 HTML 文件", en: "Build a Pomodoro timer web page in a single HTML file", pt: "Crie uma página de timer Pomodoro em um único arquivo HTML" },
  // plan
  { kind: "plan", zh: "给我三个适合周末的短途旅行点子", en: "Give me three ideas for a weekend getaway", pt: "Me dê três ideias para uma viagem de fim de semana" },
  { kind: "plan", zh: "帮我排一份一周的健康晚餐计划，附采购清单", en: "Plan a week of healthy dinners, with a shopping list", pt: "Planeje uma semana de jantares saudáveis, com lista de compras" },
  { kind: "plan", zh: "我想三个月内跑完 10 公里，帮我制定训练计划", en: "Make me a training plan to run 10 km in three months", pt: "Monte um plano de treino para correr 10 km em três meses" },
  { kind: "plan", zh: "帮我把这周的待办按轻重缓急排个序", en: "Help me sort this week's to-dos by urgency and importance", pt: "Me ajude a ordenar as tarefas da semana por urgência e importância" },
  // think
  { kind: "think", zh: "租房还是买房？帮我列出该考虑的因素", en: "Rent or buy a home? List what I should weigh", pt: "Alugar ou comprar um imóvel? Liste o que devo considerar" },
  { kind: "think", zh: "一个经典的逻辑题：三个开关对应三盏灯，怎么只进一次房间就判断", en: "The classic puzzle: three switches, three bulbs, one trip into the room", pt: "O enigma clássico: três interruptores, três lâmpadas, uma ida ao quarto" },
  { kind: "think", zh: "从正反两面分析：远程办公对团队协作的影响", en: "Argue both sides: how remote work affects teamwork", pt: "Argumente os dois lados: como o trabalho remoto afeta o trabalho em equipe" },
  // learn
  { kind: "learn", zh: "用费曼学习法教我理解复利", en: "Teach me compound interest the Feynman way", pt: "Me ensine juros compostos pelo método Feynman" },
  { kind: "learn", zh: "出 5 道题考考我对二战历史的了解", en: "Quiz me with 5 questions on World War II history", pt: "Faça 5 perguntas para testar o que sei sobre a Segunda Guerra" },
  { kind: "learn", zh: "我想入门摄影，先学哪些概念", en: "I want to get into photography: which ideas should I learn first?", pt: "Quero começar na fotografia: quais conceitos devo aprender primeiro?" },
  { kind: "learn", zh: "教我 10 个日常最常用的日语句子", en: "Teach me the 10 most useful everyday Japanese phrases", pt: "Me ensine as 10 frases em japonês mais úteis do dia a dia" },
];

/** A small seeded generator, so a draw can be repeated (and tested). */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x1_0000_0000;
  };
}

/**
 * `n` suggestions, each of a different kind, in a random order. `avoid`: the
 * ones on screen, not drawn again when there are others to draw.
 */
export function drawSuggestions(n: number, seed: number, avoid: readonly Suggestion[] = []): Suggestion[] {
  const rand = rng(seed);
  const kinds = [...new Set(SUGGESTIONS.map((s) => s.kind))];
  for (let i = kinds.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [kinds[i], kinds[j]] = [kinds[j], kinds[i]];
  }
  const out: Suggestion[] = [];
  for (const k of kinds.slice(0, n)) {
    const all = SUGGESTIONS.filter((s) => s.kind === k);
    const fresh = all.filter((s) => !avoid.includes(s));
    const from = fresh.length ? fresh : all;
    out.push(from[Math.floor(rand() * from.length)]);
  }
  return out;
}
