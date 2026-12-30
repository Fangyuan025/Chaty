/** "Set up for me": the models Chaty recommends, and how it picks among them
 *  for a machine.
 *
 *  Only models whose family runs on Chaty's engines end to end — its template,
 *  calls, thinking switch and cache reuse checked in the app, not just loaded —
 *  are listed. Each comes in the builds a person can actually download: GGUF
 *  quantizations (llama.cpp) and, where an MLX conversion is the common one on
 *  a Mac, MLX. The planner sizes a pick to the memory the machine can give a
 *  model, so a 16 GB laptop and a 64 GB desktop are offered different families,
 *  different sizes and different quantizations, not the same three cards. */

export type SetupKind = "chat" | "image" | "music";

/** What a model is good for — what the card says it does. */
export type Cap =
  | "code" // Code mode: edits and tool calls land
  | "vision" // reads pictures
  | "think" // a thinking mode that can be switched
  | "zh" // strong Chinese
  | "multi" // many languages
  | "long" // long documents
  | "fast" // quick on this class of machine
  | "design" // single-file web design
  | "draw" // pictures from words
  | "edit" // edits a picture
  | "sing" // songs with lyrics
  | "instrumental"; // music without words

export interface Build {
  format: "gguf" | "mlx";
  /** Hugging Face repo (a package folder of a larger repo for audio.cpp). */
  repo: string;
  /** The store's quant label for a GGUF build ("Q4_K_M"); "MLX" builds are
   *  the whole repo. */
  quant: string;
  /** What the card calls it: "Q4_K_M", "MLX 4-bit". */
  label: string;
  /** Download size, GB — everything the store's Get brings. */
  gb: number;
  /** Of `gb`, the GB llama.cpp leaves on the CPU and reads from the mapped
   *  file a row per token — Qwen4's n-gram table — never all in memory at
   *  once, so not part of what the model takes while it runs. */
  mapped?: number;
}

export interface SetupModel {
  id: string;
  kind: SetupKind;
  name: string;
  /** Who makes it and its shape: "Qwen · 27B dense". */
  maker: string;
  /** One line on what it is best at, in each language. */
  bestZh: string;
  bestEn: string;
  bestPt: string;
  caps: Cap[];
  /** Relative quality inside its kind — what the planner leads with. */
  rank: number;
  /** Builds, smallest first within each format. */
  builds: Build[];
}

const gguf = (repo: string, quant: string, gb: number, label = quant): Build => ({ format: "gguf", repo, quant, label, gb });
const mlx = (repo: string, bits: string, gb: number): Build => ({ format: "mlx", repo, quant: "MLX", label: `MLX ${bits}`, gb });
/** A Qwen4 GGUF: of its download, the n-gram table (the second shard) stays
 *  on the CPU. */
const ngram = (b: Build, mapped: number): Build => ({ ...b, mapped });

export const SETUP_MODELS: SetupModel[] = [
  {
    id: "qwen3.8-27b",
    kind: "chat",
    name: "Qwen3.8 27B",
    maker: "Qwen · 27B",
    bestZh: "综合与编程最强的一档，思考深度可调，中文出色，还能看图",
    bestEn: "The strongest all-rounder and coder here, with adjustable thinking depth, great Chinese and vision",
    bestPt: "O mais completo e o melhor em código aqui, com profundidade de raciocínio ajustável, ótimo chinês e visão",
    caps: ["code", "vision", "think", "zh", "multi"],
    rank: 100,
    builds: [
      gguf("unsloth/Qwen3.8-27B-GGUF", "IQ4_XS", 15.3),
      gguf("unsloth/Qwen3.8-27B-GGUF", "Q4_K_M", 17.5),
      gguf("unsloth/Qwen3.8-27B-GGUF", "Q5_K_M", 20.8),
      gguf("unsloth/Qwen3.8-27B-GGUF", "Q6_K", 22.9),
      gguf("unsloth/Qwen3.8-27B-GGUF", "Q8_0", 30.0),
      mlx("lmstudio-community/Qwen3.8-27B-MLX-4bit", "4-bit", 16.1),
      mlx("lmstudio-community/Qwen3.8-27B-MLX-6bit", "6-bit", 22.8),
    ],
  },
  {
    id: "qwen4-35b-a3b",
    kind: "chat",
    name: "Qwen4 35B-A3B",
    maker: "Qwen · 35B MoE",
    bestZh: "新一代千问：3B 的速度，多步任务和编程更稳，思考深浅三档可调，能看图，能读很长的文档",
    bestEn: "The new generation of Qwen at the speed of 3B: steadier at multi-step work and code, three depths of thinking, vision and very long documents",
    bestPt: "A nova geração do Qwen na velocidade de 3B: mais firme em tarefas de várias etapas e código, três profundidades de raciocínio, visão e documentos muito longos",
    caps: ["code", "vision", "think", "fast", "long", "zh", "multi"],
    rank: 98,
    builds: [
      ngram(gguf("unsloth/Qwen4-35B-A3B-GGUF", "Q3_K_XL", 31.8), 11.5),
      ngram(gguf("unsloth/Qwen4-35B-A3B-GGUF", "IQ4_XS", 32.9), 11.5),
      ngram(gguf("unsloth/Qwen4-35B-A3B-GGUF", "Q4_K_XL", 37.1), 11.5),
      ngram(gguf("unsloth/Qwen4-35B-A3B-GGUF", "Q5_K_XL", 44.1), 15.4),
      ngram(gguf("unsloth/Qwen4-35B-A3B-GGUF", "Q6_K_XL", 53.1), 21.8),
      // MLX holds the n-gram table whole: 9 of the 3-bit's 24.3 GB.
      mlx("mlx-community/Qwen4-35B-A3B-3bit-text", "3-bit", 24.3),
      mlx("mlx-community/Qwen4-35B-A3B-4bit-text", "4-bit", 31.3),
    ],
  },
  {
    id: "inkling-2-mini",
    kind: "chat",
    name: "Inkling 2 Mini",
    maker: "Thinking Machines · MoE",
    bestZh: "编程与工具调用很稳的 MoE，每个字只算一小部分参数，速度快，还能看图",
    bestEn: "A MoE that is steady at code and tool calls, quick because each token runs a small part of it, and sees pictures",
    bestPt: "Um MoE firme em código e chamadas de ferramentas, rápido porque cada token usa só uma pequena parte dele, e enxerga imagens",
    caps: ["code", "vision", "think", "fast", "multi"],
    rank: 96,
    builds: [
      gguf("unsloth/Inkling-2-Mini-GGUF", "IQ4_XS", 16.4),
      gguf("unsloth/Inkling-2-Mini-GGUF", "Q4_K_M", 17.3),
      gguf("unsloth/Inkling-2-Mini-GGUF", "Q4_K_XL", 18.3),
      mlx("lmstudio-community/Inkling-2-Mini-MLX-4bit", "4-bit", 17.3),
    ],
  },
  {
    id: "qwen3.6-35b-a3b",
    kind: "chat",
    name: "Qwen3.6 35B-A3B",
    maker: "Qwen · 35B MoE",
    bestZh: "35B 的知识面、3B 的速度：长对话和多步任务都稳，能看图",
    bestEn: "35B of knowledge at the speed of 3B: steady over long chats and multi-step work, with vision",
    bestPt: "Conhecimento de 35B na velocidade de 3B: firme em conversas longas e tarefas de várias etapas, com visão",
    caps: ["code", "vision", "think", "fast", "zh", "multi"],
    rank: 94,
    builds: [
      gguf("unsloth/Qwen3.6-35B-A3B-GGUF", "IQ4_XS", 18.6),
      gguf("unsloth/Qwen3.6-35B-A3B-GGUF", "Q4_K_M", 23.0),
      gguf("unsloth/Qwen3.6-35B-A3B-GGUF", "Q5_K_M", 27.4),
      gguf("unsloth/Qwen3.6-35B-A3B-GGUF", "Q6_K", 30.2),
      mlx("lmstudio-community/Qwen3.6-35B-A3B-MLX-4bit", "4-bit", 20.4),
    ],
  },
  {
    id: "gigachat4-37b",
    kind: "chat",
    name: "GigaChat 4 37B-A4B",
    maker: "Sber · 37B MoE",
    bestZh: "俄语与英语最强，长文档、结构化输出和编程都好，思考可开关",
    bestEn: "Best here at Russian and English, strong at long documents, structured output and code, thinking on demand",
    bestPt: "O melhor aqui em russo e inglês, forte em documentos longos, saída estruturada e código, com raciocínio sob demanda",
    caps: ["code", "think", "long", "multi", "fast"],
    rank: 90,
    builds: [
      gguf("ai-sage/GigaChat4-37B-A4B-GGUF", "Q4_K_M", 23.3),
      gguf("ai-sage/GigaChat4-37B-A4B-GGUF", "Q6_K", 30.6),
      mlx("Xylolabs/GigaChat4-37B-A4B-MLX-4bit", "4-bit", 22.3),
    ],
  },
  {
    id: "gemma-4-26b-a4b",
    kind: "chat",
    name: "Gemma 4 26B-A4B",
    maker: "Google · 26B MoE",
    bestZh: "写作与多语言出色的 MoE，回答自然，看图也好",
    bestEn: "A MoE with fine writing and many languages, natural answers and good vision",
    bestPt: "Um MoE que escreve bem em muitos idiomas, com respostas naturais e boa visão",
    caps: ["vision", "think", "multi", "fast"],
    rank: 88,
    builds: [
      gguf("unsloth/gemma-4-26B-A4B-it-GGUF", "IQ4_XS", 14.8),
      gguf("unsloth/gemma-4-26B-A4B-it-GGUF", "Q4_K_M", 18.1),
      gguf("unsloth/gemma-4-26B-A4B-it-GGUF", "Q5_K_M", 22.3),
      mlx("lmstudio-community/gemma-4-26B-A4B-it-QAT-MLX-4bit", "4-bit", 15.6),
    ],
  },
  {
    id: "raon-1-mini",
    kind: "chat",
    name: "Raon-1 mini",
    maker: "KRAFTON · 29B MoE",
    bestZh: "数学与难题推理突出，思考深浅五档可调，韩语和英语都好",
    bestEn: "Strong at maths and hard reasoning, with five depths of thinking to choose from, good in Korean and English",
    bestPt: "Forte em matemática e raciocínio difícil, com cinco profundidades à escolha, bom em coreano e inglês",
    caps: ["think", "code", "multi"],
    // Its rungs are steering vectors the engine applies; 24 tokens a second
    // on an M4 Pro, below the MoE models that answer faster.
    rank: 86,
    builds: [
      gguf("KRAFTON/Raon-1-mini-gguf", "IQ4_XS", 16.2),
      gguf("KRAFTON/Raon-1-mini-gguf", "Q4_K_M", 19.7),
      gguf("KRAFTON/Raon-1-mini-gguf", "Q5_K_M", 22.2),
      gguf("KRAFTON/Raon-1-mini-gguf", "Q6_K", 25.8),
    ],
  },
  {
    id: "bonsai-2.5-27b",
    kind: "chat",
    name: "Ternary Bonsai 2.5 27B",
    maker: "PrismML · 27B ternary",
    bestZh: "27B 的能力压进 8 GB：16 GB 内存的电脑也能跑大模型，工具调用接近原版",
    bestEn: "27B squeezed into 8 GB: a large model for a 16 GB machine, its tool calling close to the full one",
    bestPt: "27B comprimido em 8 GB: um modelo grande para uma máquina de 16 GB, com chamadas de ferramentas próximas às do completo",
    caps: ["code", "vision", "think", "zh", "multi"],
    // Below Qwen3.5 9B: on the 16 GB machines it is for, it decodes at half
    // the speed or less (20 tokens a second on an M4 Pro).
    rank: 70,
    builds: [gguf("prism-ml/Ternary-Bonsai-2.5-27B-GGUF", "Q2_0", 8.3), mlx("prism-ml/Ternary-Bonsai-2.5-27B-mlx-2bit", "2-bit", 8.9)],
  },
  {
    id: "qwen3.5-9b",
    kind: "chat",
    name: "Qwen3.5 9B",
    maker: "Qwen · 9B",
    bestZh: "日常对话和编程的均衡之选，能看图，留得出长上下文的内存",
    bestEn: "The balanced pick for everyday chat and code, with vision and memory to spare for long context",
    bestPt: "A escolha equilibrada para conversa e código do dia a dia, com visão e memória de sobra para contexto longo",
    caps: ["code", "vision", "think", "zh", "multi"],
    rank: 72,
    builds: [
      gguf("unsloth/Qwen3.5-9B-GGUF", "Q4_K_M", 6.6),
      gguf("unsloth/Qwen3.5-9B-GGUF", "Q5_K_M", 7.5),
      gguf("unsloth/Qwen3.5-9B-GGUF", "Q6_K", 8.4),
      gguf("unsloth/Qwen3.5-9B-GGUF", "Q8_0", 10.5),
      mlx("lmstudio-community/Qwen3.5-9B-MLX-4bit", "4-bit", 6.0),
      mlx("lmstudio-community/Qwen3.5-9B-MLX-8bit", "8-bit", 10.4),
    ],
  },
  {
    id: "sensenova-loop-9b",
    kind: "chat",
    name: "SenseNova Loop 9B",
    maker: "SenseTime · 9B",
    bestZh: "看图和图文推理见长，思考可开关",
    bestEn: "At its best with pictures and reasoning over them, thinking on demand",
    bestPt: "No seu melhor com imagens e raciocínio sobre elas, pensando sob demanda",
    caps: ["vision", "think", "zh"],
    rank: 66,
    builds: [gguf("sensenova/SenseNova-Loop-9B-GGUF", "Q4_K_M", 6.7), gguf("sensenova/SenseNova-Loop-9B-GGUF", "Q8_0", 10.7)],
  },
  {
    id: "gemma-4-e4b",
    kind: "chat",
    name: "Gemma 4 E4B",
    maker: "Google · 8B (4B active)",
    bestZh: "轻快好用：对话流畅、多语言、能看图，编程小任务也能做",
    bestEn: "Light and handy: fluent chat in many languages, vision, and small code tasks",
    bestPt: "Leve e prático: conversa fluente em muitos idiomas, visão e pequenas tarefas de código",
    caps: ["vision", "think", "multi", "fast", "code"],
    rank: 62,
    builds: [
      gguf("unsloth/gemma-4-E4B-it-GGUF", "Q4_K_M", 6.0),
      gguf("unsloth/gemma-4-E4B-it-GGUF", "Q5_K_M", 6.5),
      gguf("unsloth/gemma-4-E4B-it-GGUF", "Q8_0", 9.2),
      mlx("lmstudio-community/gemma-4-E4B-it-MLX-4bit", "4-bit", 6.8),
      mlx("lmstudio-community/gemma-4-E4B-it-MLX-8bit", "8-bit", 8.9),
    ],
  },
  {
    id: "qwen3.5-4b",
    kind: "chat",
    name: "Qwen3.5 4B",
    maker: "Qwen · 4B",
    bestZh: "小而能打：轻薄本也跑得快，编程和看图都行",
    bestEn: "Small but capable: quick on a thin laptop, and it codes and sees pictures",
    bestPt: "Pequeno mas capaz: rápido em um notebook fino, programa e enxerga imagens",
    caps: ["code", "vision", "think", "fast", "zh"],
    rank: 54,
    builds: [
      gguf("unsloth/Qwen3.5-4B-GGUF", "Q4_K_M", 3.4),
      gguf("unsloth/Qwen3.5-4B-GGUF", "Q6_K", 4.2),
      gguf("unsloth/Qwen3.5-4B-GGUF", "Q8_0", 5.2),
    ],
  },
  {
    id: "chaty-design-4b",
    kind: "chat",
    name: "Chaty Design 4B",
    maker: "Chaty · Qwen3.5 4B fine-tune",
    bestZh: "Chaty 自家微调：单文件网页设计更强、输出更精简，懂 Chaty 自己",
    bestEn: "Chaty's own fine-tune: stronger, leaner single-file web design, and it knows Chaty",
    bestPt: "O ajuste fino do próprio Chaty: web design em um só arquivo, mais forte e enxuto, e conhece o Chaty",
    caps: ["design", "code", "zh", "fast"],
    rank: 50,
    builds: [gguf("stevenpr/chaty-qwen3.5-4b-design-GGUF", "Q4_K_M", 2.8)],
  },
  {
    id: "gemma-4-e2b",
    kind: "chat",
    name: "Gemma 4 E2B",
    maker: "Google · 5B (2B active)",
    bestZh: "最省资源的看图模型，响应快",
    bestEn: "The lightest model that sees pictures, quick to answer",
    bestPt: "O modelo mais leve que enxerga imagens, rápido para responder",
    caps: ["vision", "multi", "fast"],
    rank: 40,
    builds: [gguf("unsloth/gemma-4-E2B-it-GGUF", "Q4_K_M", 4.1), mlx("lmstudio-community/gemma-4-E2B-it-MLX-4bit", "4-bit", 4.3)],
  },
  {
    id: "lfm3-1.7b",
    kind: "chat",
    name: "LFM3 1.7B",
    maker: "Liquid AI · 1.7B",
    bestZh: "极小极快，旧电脑也流畅，适合简单问答和改写",
    bestEn: "Tiny and very fast, smooth on an old machine — for quick questions and rewriting",
    bestPt: "Minúsculo e muito rápido, fluido em uma máquina antiga — para perguntas rápidas e reescrita",
    caps: ["fast", "think", "multi"],
    rank: 30,
    builds: [gguf("LiquidAI/LFM3-1.7B-GGUF", "Q4_K_M", 1.1), gguf("LiquidAI/LFM3-1.7B-GGUF", "Q8_0", 1.9), mlx("LiquidAI/LFM3-1.7B-MLX-4bit", "4-bit", 1.0)],
  },

  // ── pictures ──
  {
    id: "qwen-image-2.1-turbo",
    kind: "image",
    name: "Qwen-Image 2.1 Turbo",
    maker: "Qwen · image",
    bestZh: "画面里写字最准（中英文都行），几步就出图",
    bestEn: "The most accurate text inside a picture, Chinese or English, in a few steps",
    bestPt: "O texto mais preciso dentro de uma imagem, em chinês ou inglês, em poucos passos",
    caps: ["draw", "zh"],
    rank: 90,
    builds: [gguf("unsloth/Qwen-Image-2.1-Turbo-GGUF", "Q4_K_M", 10.0), gguf("unsloth/Qwen-Image-2.1-Turbo-GGUF", "Q8_0", 13.5)],
  },
  {
    id: "z-image-turbo",
    kind: "image",
    name: "Z-Image Turbo",
    maker: "Tongyi · image",
    bestZh: "写实照片质感好、出图快，内存要求不高",
    bestEn: "Photographic results, fast, and modest on memory",
    bestPt: "Resultados fotográficos, rápido e modesto na memória",
    caps: ["draw", "fast"],
    rank: 84,
    builds: [gguf("unsloth/Z-Image-Turbo-GGUF", "Q4_K_M", 6.7), gguf("unsloth/Z-Image-Turbo-GGUF", "Q8_0", 10.1)],
  },
  {
    id: "flux2-klein-4b",
    kind: "image",
    name: "FLUX.2 [klein] 4B",
    maker: "Black Forest Labs · image",
    bestZh: "最轻的高质量出图，还能按参考图改图",
    bestEn: "The lightest high-quality drawing, and it edits from a reference picture",
    bestPt: "O desenho de alta qualidade mais leve, e edita a partir de uma imagem de referência",
    caps: ["draw", "edit", "fast"],
    rank: 76,
    builds: [gguf("unsloth/FLUX.2-klein-4B-GGUF", "Q4_K_M", 5.4), gguf("unsloth/FLUX.2-klein-4B-GGUF", "Q8_0", 7.1)],
  },

  // ── music ──
  {
    id: "ace-step-1.5",
    kind: "music",
    name: "ACE-Step 1.5",
    maker: "ACE Studio · music",
    bestZh: "带歌词的完整歌曲，风格多、速度快，还能重写某一段",
    bestEn: "Whole songs with lyrics in many styles, quickly, and it can redo a stretch",
    bestPt: "Músicas completas com letra em muitos estilos, rapidamente, e pode refazer um trecho",
    caps: ["sing", "instrumental", "fast"],
    rank: 90,
    builds: [gguf("audio-cpp/audio.cpp-gguf/ACE-Step1.5-GGUF", "turbo · Q8_0", 6.2, "Turbo Q8_0")],
  },
  {
    id: "heartmula",
    kind: "music",
    name: "HeartMuLa",
    maker: "HeartMuLa · music",
    bestZh: "人声自然的流行歌曲，按描述和标签作曲",
    bestEn: "Pop songs with natural vocals, written to a description and tags",
    bestPt: "Canções pop com vocais naturais, a partir de uma descrição e tags",
    caps: ["sing", "instrumental"],
    rank: 80,
    builds: [gguf("audio-cpp/audio.cpp-gguf/HeartMuLa-GGUF", "Q8_0", 7.7)],
  },
  {
    id: "magenta-rt2",
    kind: "music",
    name: "Magenta RealTime 2",
    maker: "Google · music",
    bestZh: "按一句风格描述生成纯音乐，比实时还快，体积很小",
    bestEn: "Instrumentals from a line describing the style, faster than real time, and small",
    bestPt: "Instrumentais a partir de uma linha que descreve o estilo, mais rápido que o tempo real, e pequeno",
    caps: ["instrumental", "fast"],
    rank: 74,
    builds: [
      gguf("audio-cpp/Magenta-RealTime-2-GGUF", "small · Q8_0", 1.3, "Small Q8_0"),
      gguf("audio-cpp/Magenta-RealTime-2-GGUF", "base · Q8_0", 3.7, "Base Q8_0"),
    ],
  },
  {
    id: "stable-audio-3-small",
    kind: "music",
    name: "Stable Audio 3 Small",
    maker: "Stability AI · music",
    bestZh: "纯音乐和配乐，体积小，能在已有片段上续写或补一段",
    bestEn: "Instrumentals and scores, small, and it can vary or fill in a piece",
    bestPt: "Instrumentais e partituras, pequeno, e pode variar ou completar uma peça",
    caps: ["instrumental", "fast"],
    rank: 70,
    builds: [gguf("audio-cpp/audio.cpp-gguf/Stable-Audio-3-Small-Music-GGUF", "Q8_0", 1.7)],
  },
];

/** Memory a build needs while it runs, GB: its weights plus room for the
 *  context (chat) or the working buffers (pictures, music). */
export function runGb(m: SetupModel, b: Build): number {
  if (m.kind === "chat") return (b.gb - (b.mapped ?? 0)) * 1.04 + 1.2;
  return b.gb * 1.1 + 1;
}

/** The GB this machine can give a model. Unified memory (macOS) reports the
 *  GPU's working set; a discrete GPU its VRAM; a machine without one — or
 *  with one built into the processor, whose own share is a few hundred MB of
 *  the system's — half its RAM. */
export function budgetGb(hw: { ramMb: number; gpu?: { kind?: string; vramMb: number } | null }, mac: boolean): number {
  return ((mac || hw.gpu?.kind === "discrete") && hw.gpu ? hw.gpu.vramMb : hw.ramMb / 2) / 1024;
}

/** The build a card offers first on this machine: the largest GGUF that
 *  leaves comfortable headroom (a quarter of the budget for the system and
 *  the app), else the smallest that fits; an MLX build only where no GGUF
 *  fits. GGUF goes first everywhere — llama.cpp is the engine every family
 *  here was checked on most, the one with speculative decoding and paired
 *  vision encoders — and on a Mac the card's menu offers the MLX build
 *  beside it. Null when nothing fits. */
export function defaultBuild(m: SetupModel, budgetGb: number, mac: boolean): Build | null {
  const fits = buildsThatFit(m, budgetGb, mac);
  if (!fits.length) return null;
  const ggufs = fits.filter((b) => b.format === "gguf");
  const pool = ggufs.length ? ggufs : fits;
  const roomy = pool.filter((b) => runGb(m, b) <= budgetGb * 0.75);
  if (roomy.length) return roomy.reduce((a, b) => (b.gb > a.gb ? b : a));
  return pool.reduce((a, b) => (b.gb < a.gb ? b : a));
}

/** The builds of a model that run on this machine, in the order shown. MLX
 *  runs only on a Mac (Apple silicon — the only Mac Chaty is built for); on
 *  Windows and Linux a card offers its GGUF builds alone, and a model whose
 *  only build that fits is MLX is not offered there. */
export function buildsThatFit(m: SetupModel, budgetGb: number, mac: boolean): Build[] {
  return m.builds.filter((b) => (mac || b.format !== "mlx") && runGb(m, b) <= budgetGb * 0.85);
}

export interface Plan {
  /** The one model this machine is best served by, for its kind. */
  lead: SetupModel | null;
  /** The rest that fit, best first. */
  more: SetupModel[];
}

/** What to offer for one kind on a machine with `budgetGb` for a model.
 *  The lead is the best-ranked model that fits; the list after it is every
 *  other model that fits — so the set changes with the machine: a large
 *  model leads on a big one, a smaller family on a laptop. */
export function plan(kind: SetupKind, budgetGb: number, mac: boolean): Plan {
  const fitting = SETUP_MODELS.filter((m) => m.kind === kind && defaultBuild(m, budgetGb, mac) !== null).sort(
    (a, b) => b.rank - a.rank,
  );
  return { lead: fitting[0] ?? null, more: fitting.slice(1) };
}
