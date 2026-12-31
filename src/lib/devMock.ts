// Browser-only IPC mock so the UI can be developed and visually verified with
// `vite dev` in a plain browser — no Tauri build needed. Installed by main.tsx
// ONLY when running in dev mode outside a Tauri webview; never ships.
//
// Fixtures are deliberately rich: they exercise every surface we polish
// (markdown showcase, thinking, code-agent steps with diffs/plan, models,
// hardware) so screenshots represent real-world density.

import { CAFE_EVENING, CAFE_PAGE } from "./canvasDemo";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

const now = Date.now();

const MODEL = {
  name: "Qwen3.6-35B-A3B-Q4_K_P.gguf",
  path: "/models/Qwen3.6-35B-A3B-Q4_K_P.gguf",
  backend: "llama.cpp",
  loaded: true,
  arch: "qwen3moe",
  sizeMb: 21800,
  paramsB: 34.7,
  nCtxTrain: 262144,
  nCtx: 40960,
  nLayer: 48,
  // A model that CAN speculate, with the feature off — which is how it ships:
  // the switch is live, and turned off.
  speculative: true,
  speculativeOn: false,
  gpuLayers: 48,
  gpuName: "Apple M4 Pro",
  modelName: "Qwen3.6 35B A3B",
  quant: "Q4_K_P",
  supportsThinking: true,
  thinkSwitch: false,
  multimodal: true,
  visionReady: true,
  mmproj: "/models/Qwen3.6-35B-A3B/mmproj-F16.gguf",
};

const CONVERSATIONS = [
  { id: "c1", title: "Explain Rust lifetimes", modelPath: MODEL.path, createdAt: now - 86400e3, updatedAt: now - 3600e3, pinned: true },
  { id: "c2", title: "Weekend trip around Montréal", modelPath: MODEL.path, createdAt: now - 2 * 86400e3, updatedAt: now - 7200e3, pinned: false },
  { id: "c3", title: "SQL window function examples", modelPath: MODEL.path, createdAt: now - 3 * 86400e3, updatedAt: now - 86400e3, pinned: false },
  { id: "c4", title: "Notes on the Q3 roadmap PDF", modelPath: MODEL.path, createdAt: now - 4 * 86400e3, updatedAt: now - 2 * 86400e3, pinned: false },
  { id: "c5", title: "KaTeX & table rendering", modelPath: MODEL.path, createdAt: now - 5 * 86400e3, updatedAt: now - 3 * 86400e3, pinned: false },
];

const SHOWCASE_MESSAGES = [
  { id: "m1", role: "user", content: "Explain Rust lifetimes with a code example and a comparison table, and throw in a formula." },
  {
    id: "m2",
    role: "assistant",
    content: `<think>They want code + a table + a formula. I'll use the classic borrow-checker example, a comparison table, and a KaTeX formula for the borrowing rule.</think>A lifetime is essentially **a name for the region a reference is valid**. Here's the classic example:

\`\`\`rust
fn longest<'a>(x: &'a str, y: &'a str) -> &'a str {
    if x.len() > y.len() { x } else { y }
}

fn main() {
    let s1 = String::from("long string is long");
    let result;
    {
        let s2 = String::from("xyz");
        result = longest(s1.as_str(), s2.as_str());
        println!("the longest is {result}");
    } // s2 is dropped here
}
\`\`\`

The key ideas at a glance:

| Concept | Meaning | Compiler behavior |
| --- | --- | --- |
| \`'a\` | Generic lifetime parameter | Takes the **shorter** of the two inputs |
| Dangling ref | Reference outlives its value | Rejected at compile time |
| NLL | Non-lexical lifetimes | A reference ends at its last use |

The borrowing rule can be summarized as: at any instant there are either $n \\ge 0$ shared borrows, or exactly $1$ mutable borrow:

$$\\text{borrows}(t) \\in \\{\\,(n, 0) : n \\ge 0\\,\\} \\cup \\{(0, 1)\\}$$

> In one line: **lifetimes change nothing at runtime — they're a proof handed to the compiler.**

If you want to go deeper, start with \`std::mem::drop\` and the NLL RFC.`,
  },
  { id: "m3", role: "user", content: "Nice. So what does 'static actually mean?", images: ["/Users/demo/Pictures/whiteboard.png"] },
  {
    id: "m4",
    role: "assistant",
    content: `<think>Two senses of 'static: the lifetime of literals, and the trait-bound meaning.</think>\`'static\` has two commonly-confused uses:

1. **A reference that lives as long as the program** — e.g. a string literal \`&'static str\`, which lives in the binary's read-only section;
2. **A type that holds no non-'static references** (the \`T: 'static\` bound) — meaning "T owns everything it contains", which \`String\` and \`Vec<u8>\` both satisfy.

The second has nothing to do with "living forever" — it just means **fully owned**. That's why \`thread::spawn\` requires \`'static\`: the thread may outlive the stack frame that created it.`,
  },
];

/** A rich Code-mode session: plan, web tools, code tools, diff, final answer. */
const CODE_SESSION_MSGS = [
  {
    id: "u1",
    role: "user",
    text: "Match the upstream fix for the tokenizer overflow — check their repo, then patch ours and run the tests.",
    steps: [],
    checkpointId: 3,
  },
  {
    id: "a1",
    role: "assistant",
    text: "Matched the upstream fix in `lexer.rs`: empty input now returns early in `tokenize` instead of reading past the end. Both call sites updated atomically, and all 96 tests pass.",
    thinking: "First find the upstream fix on GitHub, read the exact change, then locate and patch our tokenizer to match. Small, contained edit.",
    plan: [
      { content: "Find the upstream fix on GitHub", status: "done" },
      { content: "Locate our tokenizer and apply it", status: "done" },
      { content: "Re-run the test suite", status: "done" },
    ],
    steps: [
      {
        id: "s1",
        call: { name: "web_search", args: { query: "tokenizer overflow fix", site: "github.com" } },
        status: "done",
        result: "[repo] parser-labs/lexer (★2.4k, Rust) — a fast incremental lexer\n[issue] Panic on empty input in tokenize() [closed, 6 comments]\n[code] parser-labs/lexer/src/lexer.rs — fn tokenize(src)",
      },
      {
        id: "s2",
        call: { name: "web_fetch", args: { url: "https://github.com/parser-labs/lexer/blob/main/src/lexer.rs" } },
        status: "done",
        result: "https://raw.githubusercontent.com/parser-labs/lexer/main/src/lexer.rs [text]\npub fn tokenize(src: &str) -> Vec<Token> {\n    if src.is_empty() { return Vec::new(); }  // guard added in #214\n    …",
      },
      {
        id: "s3",
        call: { name: "search_files", args: { query: "tokenize" } },
        status: "done",
        result: "file names (1):\n  src/parser.ts\n\nfile contents:\nsrc/parser.ts:41: export function tokenize(src: string) {",
      },
      {
        id: "s3b",
        call: { name: "multi_read", args: { paths: ["src/parser.ts", "src/lexer.ts", "src/token.ts"] } },
        status: "done",
        result:
          "===== src/parser.ts =====\nexport function tokenize(src: string) {\n\n===== src/lexer.ts =====\nERROR: no such file: src/lexer.ts\n\n===== src/token.ts =====\nexport interface Token { kind: string }",
      },
      {
        id: "s4",
        call: { name: "outline", args: { path: "src/parser.ts" } },
        status: "done",
        result: "   12  export interface Token\n   41  export function tokenize(src: string)\n   88  function scanIdent(src: string, pos: number)",
      },
      {
        id: "s5",
        call: { name: "edit_file", args: { path: "src/parser.ts", edits: [{}, {}] } },
        status: "done",
        result: "Edited src/parser.ts (applied all 2 edits)",
        diff: {
          path: "src/parser.ts",
          before: "export function tokenize(src: string) {\n  let pos = 0;\n  const first = src.charAt(pos);",
          after: "export function tokenize(src: string) {\n  if (src.length === 0) return [];\n  let pos = 0;\n  const first = src.charAt(pos);",
        },
      },
      {
        id: "s6",
        call: { name: "bash", args: { command: "npm test" } },
        status: "done",
        result: "Tests: 96 passed, 96 total\nTime: 4.1s\n[exit 0]",
      },
    ],
  },
];

/** A second, much shorter session: two sessions that render identically make
 *  switching between them untestable in the preview (the DOM does not even
 *  change). */
const CODE_SESSION_README = [
  { id: "u1", role: "user", text: "Add a README to the project", steps: [] },
  {
    id: "a1",
    role: "assistant",
    text: "Written: what the project is, how to install it, and how to run the tests.",
    steps: [
      {
        id: "s0",
        call: { name: "read_file", args: { path: "README.md" } },
        status: "error",
        result: "ERROR: no such file: README.md",
      },
      {
        id: "s1",
        call: { name: "write_file", args: { path: "README.md" } },
        status: "done",
        result: "Wrote README.md (24 lines)",
      },
    ],
  },
];

// Live session store: sessions saved during a preview run (deletable).
const SAVED_CODE_SESSIONS: { id: string; title: string; workspace: string }[] = [];
const SAVED_CODE_BODIES = new Map<string, string>();

/** A long summary the way models write them: headings, lists, a table, code,
 *  a quote, a rule — what Code's answer typography has to carry. */
const CODE_SESSION_SUMMARY = [
  { id: "u1", role: "user", text: "Refactor the config loader so env vars override the file, and document it.", steps: [] },
  {
    id: "a1",
    role: "assistant",
    text: `## Summary

The config loader now reads \`config.toml\` first and lets environment variables override any key. All **42 tests** pass.

### What changed

1. \`src/config.rs\` — \`load()\` merges three layers in order:
   - built-in defaults
   - the file, if present
   - \`APP_*\` environment variables
2. \`src/main.rs\` — the \`--config\` flag is optional now.
3. \`README.md\` — a new *Configuration* section.

| Key | File | Env var | Default |
|---|---|---|---|
| \`port\` | \`port = 8080\` | \`APP_PORT\` | 8080 |
| \`log_level\` | \`log_level = "info"\` | \`APP_LOG_LEVEL\` | info |

\`\`\`rust
pub fn load(path: Option<&Path>) -> Result<Config> {
    let mut cfg = Config::default();
    if let Some(p) = path { cfg.merge(read_toml(p)?); }
    cfg.merge(from_env("APP_")?);
    Ok(cfg)
}
\`\`\`

> A malformed value in an env var is an error, not a silent fallback.

---

#### Next steps

- Consider a \`--print-config\` flag to show the merged result.
- See the [TOML spec](https://toml.io) for nested tables.`,
    steps: [
      { id: "s1", call: { name: "read_file", args: { path: "src/config.rs" } }, status: "done", result: "pub fn load() -> Config { … }" },
      { id: "s2", call: { name: "bash", args: { command: "cargo test" } }, status: "done", result: "test result: ok. 42 passed\n[exit 0]" },
    ],
  },
];

const CODE_SESSIONS = [
  { id: "cs1", title: "Match the upstream tokenizer fix", workspace: "/Users/dev/projects/parser-kit", updatedAt: now - 1800e3 },
  { id: "cs2", title: "Add a README to the project", workspace: "/Users/dev/projects/parser-kit", updatedAt: now - 86400e3 },
  { id: "cs3", title: "Refactor the config loader", workspace: "/Users/dev/projects/parser-kit", updatedAt: now - 3 * 86400e3 },
];

/** The load in progress, and whether it was asked to stop (see load_model). */
const MOCK_LOAD = { active: false, cancelled: false };
/** Downloads the preview was asked to stop (see download_model). */
const MOCK_DL_CANCEL = new Set<string>();

// ---- Image studio fixtures ----
const IMAGE_MODEL = {
  name: "qwen-image-2.1-Q4_K_M",
  path: "/models/Qwen-Image-2.1/qwen-image-2.1-Q4_K_M.gguf",
  backend: "sd.cpp",
  loaded: true,
  arch: "Qwen-Image 2.1",
  sizeMb: 10900,
  paramsB: 7.1,
  gpuLayers: -1,
  gpuName: "Apple M4 Pro",
  modelName: "qwen-image-2.1-Q4_K_M",
  quant: "Q4_K_M",
  hasChatTemplate: false,
  supportsThinking: false,
  thinkSwitch: false,
  supportsTools: false,
  multimodal: false,
  visionReady: false,
  speculative: false,
  speculativeOn: false,
  kind: "image",
  image: {
    family: "qwen-image-2.1",
    familyName: "Qwen-Image 2.1",
    engineVersion: "Qwen Image 2.1",
    components: [
      { role: "vae", path: "/models/Qwen-Image-2.1/qwen_image_2.1_vae_bf16.safetensors", sizeMb: 648, source: "folder" },
      { role: "llm", path: "/models/Qwen-Image-2.1/Qwen3-VL-8B-Instruct-UD-Q4_K_XL.gguf", sizeMb: 4911, source: "folder" },
      { role: "llmVision", path: "/models/Qwen-Image-2.1/mmproj-F16.gguf", sizeMb: 1106, source: "folder" },
    ],
    defaults: { steps: 20, cfgScale: 6, guidance: null, sampler: "euler", scheduler: "", flowShift: 0, baseSize: 1024, align: 32, negativePrompt: true },
    edits: true,
    defaultSampler: "euler",
    defaultScheduler: "simple",
    device: "Apple M4 Pro",
    onCpu: false,
  },
};

/** A picture for a mock image path: a landscape whose hue follows the name. */
function mockPicture(path: string, blur = 0): string {
  let h = 0;
  for (const c of path) h = (h * 31 + c.charCodeAt(0)) % 360;
  const sky1 = `hsl(${h},70%,72%)`;
  const sky2 = `hsl(${(h + 40) % 360},60%,86%)`;
  const hill = `hsl(${(h + 150) % 360},35%,45%)`;
  const hill2 = `hsl(${(h + 170) % 360},40%,30%)`;
  const f = blur ? `<filter id='b'><feGaussianBlur stdDeviation='${blur}'/></filter>` : "";
  const g = blur ? " filter='url(%23b)'" : "";
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='1024' height='1024'><defs>${f}<linearGradient id='s' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='${sky1}'/><stop offset='1' stop-color='${sky2}'/></linearGradient></defs><g${g}><rect width='1024' height='1024' fill='url(%23s)'/><circle cx='760' cy='230' r='90' fill='%23fff3c4'/><path d='M0 700 L300 430 L520 640 L720 480 L1024 720 L1024 1024 L0 1024 Z' fill='${hill}'/><path d='M0 830 L240 640 L560 850 L1024 700 L1024 1024 L0 1024 Z' fill='${hill2}'/></g></svg>`;
  return "data:image/svg+xml;utf8," + svg.replace(/#/g, "%23");
}

type MockRound = {
  id: string;
  prompt: string;
  negativePrompt: string;
  params: Record<string, unknown>;
  images: { path: string; width: number; height: number; seed: number }[];
  model: string;
  family: string;
  createdAt: number;
  elapsedMs: number;
  sessionId: string;
  parentId: string | null;
};
type MockSession = { id: string; title: string; createdAt: number; updatedAt: number; pinned: boolean; draft: string };

// Image sessions: a single-round one, and a multi-turn edit (four cats, then
// one of them given a straw hat).
const IMAGE_SESSIONS: MockSession[] = [
  { id: "is1", title: "A neon sign that reads \"LATE NIGHT DINER\"", createdAt: now - 20 * 60e3, updatedAt: now - 20 * 60e3, pinned: false, draft: "" },
  { id: "is2", title: "水彩风格的橘猫趴在洒满阳光的窗台上，旁边一盆薄荷", createdAt: now - 26 * 3600e3, updatedAt: now - 25 * 3600e3, pinned: false, draft: "" },
];
const IMAGE_ROUNDS: MockRound[] = [
  {
    id: "ih1",
    prompt: "A neon sign that reads \"LATE NIGHT DINER\" on a rainy street corner, reflections on wet pavement, cinematic",
    negativePrompt: "",
    params: { width: 1024, height: 1024, steps: 20, cfgScale: 6, sampler: "euler", batchCount: 1 },
    images: [{ path: "/mock/images/diner.png", width: 1024, height: 1024, seed: 3141592 }],
    model: "qwen-image-2.1-Q4_K_M",
    family: "qwen-image-2.1",
    createdAt: now - 20 * 60e3,
    elapsedMs: 41200,
    sessionId: "is1",
    parentId: null,
  },
  {
    id: "ih2",
    prompt: "水彩风格的橘猫趴在洒满阳光的窗台上，旁边一盆薄荷",
    negativePrompt: "模糊，变形",
    params: { width: 1184, height: 896, steps: 20, cfgScale: 6, sampler: "euler", batchCount: 4 },
    images: [
      { path: "/mock/images/cat-1.png", width: 1184, height: 896, seed: 42 },
      { path: "/mock/images/cat-2.png", width: 1184, height: 896, seed: 43 },
      { path: "/mock/images/cat-3.png", width: 1184, height: 896, seed: 44 },
      { path: "/mock/images/cat-4.png", width: 1184, height: 896, seed: 45 },
    ],
    model: "qwen-image-2.1-Q4_K_M",
    family: "qwen-image-2.1",
    createdAt: now - 26 * 3600e3,
    elapsedMs: 158000,
    sessionId: "is2",
    parentId: null,
  },
  {
    id: "ih3",
    prompt: "给第一只猫戴上一顶小草帽，其余保持不变",
    negativePrompt: "",
    params: { width: 1184, height: 896, steps: 20, cfgScale: 6, sampler: "euler", batchCount: 1, refImages: ["/mock/images/cat-1.png"] },
    images: [{ path: "/mock/images/cat-hat.png", width: 1184, height: 896, seed: 777 }],
    model: "z_image_turbo-Q4_K",
    family: "z-image-turbo",
    createdAt: now - 25 * 3600e3,
    elapsedMs: 52000,
    sessionId: "is2",
    parentId: "ih2",
  },
];

function mockSessionList() {
  return [...IMAGE_SESSIONS]
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
    .map(({ draft: _d, ...s }) => s);
}

// ---- Music studio fixtures ----
const YUE2_SPEC = {
  id: "yue2",
  name: "YuE2",
  repo: "audio-cpp/Yue2-3B-GGUF",
  repoDir: "",
  layout: "yue2",
  promptText: false,
  promptOption: "style",
  lyrics: "lyrics",
  lyricsRequired: false,
  instrumentalLyrics: "",
  length: { option: "semantic_max_tokens", perSecond: 25, defaultS: 0, minS: 10, maxS: 360, autoValue: null, isLimit: true },
  planning: true,
  fixed: [],
  edits: ["rearrange", "continue"],
  stages: [
    ["score", 0.18],
    ["tokens", 0.26],
    ["render", 0.37],
    ["decode", 0.19],
  ],
  tokenRate: 25,
  promptTemplate: null,
};
const MUSIC_MODEL = {
  ...IMAGE_MODEL,
  name: "yue2-3b-q4_0",
  path: "/models/Yue2-3B-GGUF/yue2-3b-q4_0.gguf",
  backend: "audio.cpp",
  arch: "YuE2",
  sizeMb: 2130,
  paramsB: 3.4,
  modelName: "yue2-3b-q4_0",
  quant: "Q4_0",
  kind: "music",
  image: null,
  music: {
    family: "yue2",
    familyName: "YuE2",
    engineVersion: "853657577f91bbee946dce8b5111be0ddd8cbe66",
    device: "Apple M4 Pro",
    onCpu: false,
    components: [
      { role: "vae", file: "yue2-vae-f16.gguf", size: 265_218_656 },
      { role: "config", file: "sidecars/yue2-model-config.json", size: 959 },
      { role: "config", file: "sidecars/yue2-vae-config.json", size: 1378 },
      { role: "tokenizer", file: "sidecars/yue2-qwen.tiktoken", size: 2_561_218 },
    ],
    files: { "yue2.model_gguf": "yue2-3b-q4_0.gguf", "yue2.vae_gguf": "yue2-vae-f16.gguf" },
    spec: YUE2_SPEC,
    requestOptions: [
      { name: "guidance_scale", kind: "float", description: "Classifier-free guidance while composing", default: "1.5", min: "1", max: "5", required: false },
    ],
    sessionOptions: [
      { name: "yue2.attention", kind: "auto|flash|eager", description: "Attention kernel", default: "auto", min: "", max: "", required: false },
      { name: "yue2.vae_weight_type", kind: "string", description: "VAE weight type override", default: "", min: "", max: "", required: false },
    ],
  },
};

/** A waveform outline for a mock piece: verses, a louder chorus, a fade. */
function mockPeaks(seed: number, bars = 240): number[] {
  let x = seed || 1;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  return Array.from({ length: bars }, (_, i) => {
    const t = i / bars;
    const shape = t < 0.04 ? t / 0.04 : t > 0.93 ? (1 - t) / 0.07 : t > 0.35 && t < 0.6 ? 0.95 : 0.7;
    return Math.max(0.04, Math.min(1, shape * (0.72 + 0.28 * rnd())));
  });
}

type MockTrack = {
  id: string;
  sessionId: string;
  parentId: string | null;
  prompt: string;
  lyrics: string;
  params: Record<string, unknown>;
  audio: { path: string; seconds: number; sampleRate: number; channels: number; seed: number; scorePath?: string | null; tokensPath?: string | null };
  peaks: number[];
  model: string;
  family: string;
  createdAt: number;
  elapsedMs: number;
};

// Music sessions: a song with a rearrangement of it, and an instrumental.
const MUSIC_SESSIONS: MockSession[] = [
  { id: "ms1", title: "夏夜城市流行", createdAt: now - 40 * 60e3, updatedAt: now - 30 * 60e3, pinned: false, draft: "" },
  { id: "ms2", title: "Lo-fi rain, piano and vinyl crackle", createdAt: now - 28 * 3600e3, updatedAt: now - 28 * 3600e3, pinned: false, draft: "" },
];
const MUSIC_LYRICS = "[verse]\n霓虹灯下的晚风 吹过空荡的街\n耳机里是你 没说完的那一页\n\n[chorus]\n夏夜的城市 慢慢亮起来\n我们在人海里 把心事摊开";
const MUSIC_TRACKS: MockTrack[] = [
  {
    id: "mt1",
    sessionId: "ms1",
    parentId: null,
    prompt: "city pop, female vocal, bright synth, 110 bpm, nostalgic",
    lyrics: MUSIC_LYRICS,
    params: { instrumental: false, seconds: 0, seed: -1, options: {} },
    audio: { path: "/mock/music/city-pop.wav", seconds: 94.2, sampleRate: 48000, channels: 2, seed: 20240611, scorePath: "/mock/music/city-pop.abc", tokensPath: "/mock/music/city-pop.tokens.json" },
    peaks: mockPeaks(7),
    model: "yue2-3b-q4_0",
    family: "yue2",
    createdAt: now - 40 * 60e3,
    elapsedMs: 612000,
  },
  {
    id: "mt2",
    sessionId: "ms1",
    parentId: "mt1",
    prompt: "city pop, male vocal, warm electric piano, slower groove",
    lyrics: MUSIC_LYRICS,
    params: {
      instrumental: false,
      seconds: 0,
      seed: -1,
      options: { cot: "melody" },
      edit: { kind: "rearrange", parentId: "mt1", start: 0, end: 0, strength: 0 },
    },
    audio: { path: "/mock/music/city-pop-2.wav", seconds: 97.8, sampleRate: 48000, channels: 2, seed: 88, scorePath: "/mock/music/city-pop-2.abc", tokensPath: "/mock/music/city-pop-2.tokens.json" },
    peaks: mockPeaks(21),
    model: "yue2-3b-q4_0",
    family: "yue2",
    createdAt: now - 30 * 60e3,
    elapsedMs: 540000,
  },
  {
    id: "mt3",
    sessionId: "ms2",
    parentId: null,
    prompt: "lo-fi hip hop, rain, soft piano, vinyl crackle, 72 bpm",
    lyrics: "",
    params: { instrumental: true, seconds: 60, seed: -1, options: {} },
    audio: { path: "/mock/music/lofi.wav", seconds: 60, sampleRate: 48000, channels: 2, seed: 4242, scorePath: null, tokensPath: "/mock/music/lofi.tokens.json" },
    peaks: mockPeaks(99),
    model: "yue2-3b-q4_0",
    family: "yue2",
    createdAt: now - 28 * 3600e3,
    elapsedMs: 391000,
  },
];

function mockMusicSessionList() {
  return [...MUSIC_SESSIONS]
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
    .map(({ draft: _d, ...s }) => s);
}

/** A playable stand-in for a mock piece: a few seconds of a soft chord
 *  arpeggio (a WAV blob), so the player has something to play. */
const MOCK_WAVS = new Map<string, string>();
function mockWavUrl(path: string): string {
  const hit = MOCK_WAVS.get(path);
  if (hit) return hit;
  const rate = 16000;
  const secs = 8;
  const n = rate * secs;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  str(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, n * 2, true);
  const root = 196 * (1 + ([...path].reduce((a, c) => a + c.charCodeAt(0), 0) % 5) / 12);
  const notes = [1, 5 / 4, 3 / 2, 2, 3 / 2, 5 / 4];
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const k = Math.floor(t * 4);
    const local = t * 4 - k;
    const f = root * notes[k % notes.length];
    const env = Math.exp(-local * 3) * Math.min(1, (secs - t) * 2);
    const s = Math.sin(2 * Math.PI * f * t) * 0.5 + Math.sin(2 * Math.PI * root * 0.5 * t) * 0.15;
    v.setInt16(44 + i * 2, Math.round(s * env * 0.6 * 32767), true);
  }
  const url = URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
  MOCK_WAVS.set(path, url);
  return url;
}

/** The heavy page fixture (重网页), fetched from the dev server when there is one. */
let HEAVY_PAGE = "<!DOCTYPE html><title>heavy</title><p>(dev server only)</p>";
void fetch("/bench/ui/probe/heavy-page.html")
  .then((r) => (r.ok ? r.text() : Promise.reject()))
  .then((t) => (HEAVY_PAGE = t.trimEnd()))
  .catch(() => {});

// Which model the preview has "loaded": ?model=image starts in the image
// studio, ?model=music in the music studio.
const START_MODEL = new URLSearchParams(window.location.search).get("model");
/** ?models=none: nothing downloaded yet; ?models=many: more than a page offers,
 *  one of them cut short. ?load=fail: a model that won't load. */
const NO_MODELS = new URLSearchParams(window.location.search).get("models") === "none";
const MANY_MODELS = new URLSearchParams(window.location.search).get("models") === "many";
const LOAD_FAILS = new URLSearchParams(window.location.search).get("load") === "fail";
// ?ws=none starts Code mode without a workspace; ?os=windows draws the
// Windows window controls.
const NO_WORKSPACE = new URLSearchParams(window.location.search).get("ws") === "none";
const OS = new URLSearchParams(window.location.search).get("os") === "windows" ? "windows" : "macos";
const MEM_GB = Number(new URLSearchParams(window.location.search).get("mem") ?? 0);
/** `?readme=rich`: the store's model page shows a README written the way
 *  Hugging Face model cards are — badge rows and lists in HTML, a centred
 *  banner, tables both ways, <details>, code — and an attempt at script and
 *  style the sanitiser must take out. */
const DEMO_README = new URLSearchParams(window.location.search).get("readme");
/** What each conversation's / session's last reply counted (session_stats_*). */
const SESSION_STATS = new Map<string, string>();
const RICH_README = [
  "# Run Gemma 4 12B with our [setup guide](https://example.com/guide)",
  '<div>\n  <p style="margin: 0"><em>See <a href="https://example.com/quants">our quantization notes</a> for benchmarks.</em></p>',
  '  <div style="display: flex; gap: 5px;">\n    <a href="https://example.com"><img src="https://img.shields.io/badge/docs-guide-blue" width="96"></a>\n    <a href="https://example.com/chat"><img src="https://img.shields.io/badge/chat-community-green" width="110"></a>\n  </div>',
  "  <ul>\n    <li>NEW: tool calling works in agents and editors.</li>\n    <li>Runs in <a href=\"https://example.com/studio\">the studio</a> with vision.</li>\n  </ul>\n</div>",
  '<img src="javascript:alert(1)" onerror="alert(2)"><script>alert(3)</script><style>body{display:none}</style>',
  "",
  '<p align="center"><img src="assets/banner.png" alt="banner" width="70%"></p>',
  "",
  "> [!Note]",
  "> This repository contains the weights in GGUF format.",
  ">",
  "> They run in llama.cpp, LM Studio, Ollama and Chaty.",
  "",
  "> [!WARNING]",
  "> The Q8_0 file needs 14 GB of memory.",
  "",
  "## Model overview",
  "",
  "Gemma 4 12B QAT keeps quality close to **bfloat16** while using much less memory. It reads text and images, and holds `128K` tokens of context.",
  "",
  "> Quantization-aware training means the model learned with the rounding it will run with.",
  "",
  "| Quant | Size | Notes |",
  "| --- | ---: | --- |",
  "| Q4_0 | 7.15 GB | Recommended for most machines |",
  "| Q8_0 | 12.8 GB | Near-lossless |",
  "",
  "<table><tr><th>Benchmark</th><th>Score</th></tr><tr><td>MMLU</td><td>78.3</td></tr><tr><td>GSM8K</td><td>91.2</td></tr></table>",
  "",
  "### Quick start",
  "",
  "1. Download a quant.",
  "2. Load it in your app.",
  "   - Turn thinking on for harder questions.",
  "",
  "```bash",
  "llama-server -m gemma-4-12b-qat-Q4_0.gguf --ctx-size 32768 --temp 1.0 --top-p 0.95",
  "```",
  "",
  "<details><summary>Recommended sampling</summary>",
  "",
  "Use `temperature = 1.0`, `top_p = 0.95` and `top_k = 64`.",
  "",
  "</details>",
  "",
  "---",
  "",
  "See the [license](LICENSE) and the ![chart](./assets/chart.png) for details.",
].join("\n");
/** `?sources=web` / `?sources=kb`: the last answer of the showcase chat cites
 *  web pages / knowledge-base passages, to look at the sources under it. */
const DEMO_SOURCES = new URLSearchParams(window.location.search).get("sources");
// ?update=1: a newer version; ?update=rebuilt: this version built again.
const DEMO_UPDATE = new URLSearchParams(window.location.search).get("update");

/** Settings → Runtimes: one engine with an update, one on a pack, one current. */
const MOCK_RUNTIMES = {
  autoUpdate: false,
  lastCheck: Math.floor(Date.now() / 1000) - 3600,
  runtimes: [
    { engine: "llama", swappable: true, active: "bundled", upstream: "ggml-org/llama.cpp", rev: "918fe468dbaae80bcdaf975c1b368023f2578ead", date: "2026-11-28T22:03:31Z", update: null, needsApp: null },
    {
      engine: "sd", swappable: true, active: "bundled", upstream: "leejet/stable-diffusion.cpp", rev: "532d2c15c430a785a712b2d94281f04e733008a4", date: "2026-11-15T10:33:53Z",
      update: { engine: "sd", version: "2026.10.29-3f2a91c", platform: "macos-arm64", protocol: "1", minApp: "2.3.8", upstream: "leejet/stable-diffusion.cpp", rev: "3f2a91c0d4e5b6a7c8d9e0f1a2b3c4d5e6f7a8b9", date: "2026-10-29T08:12:00Z", url: "", size: 38200000, sha256: "" },
      needsApp: null,
    },
    { engine: "audio", swappable: true, active: "2026.10.21-b7e4410", upstream: "0xShug0/audio.cpp", rev: "b7e44102c9a8d7e6f5a4b3c2d1e0f9a8b7c6d5e4", date: "2026-10-21T19:03:00Z", update: null, needsApp: null },
    { engine: "mlx", swappable: true, active: "bundled", upstream: "ml-explore/mlx-swift-lm", rev: "6759555f2bd8f18c242102d73d149efde9f2f2e0", date: "2026-11-20T03:26:22Z", update: null, needsApp: null },
  ],
};
/** A generation told to stop (cancel_generation) stops streaming. */
let mockGenStop = false;
/** Skip asked for (skip_thinking): the thought closes where it stands. */
let mockSkipThink = false;
/** Background jobs in the preview, stopped and cleared for real. */
const MOCK_BG = [
  { id: 2, command: "npm run dev", running: true, code: null as number | null, killed: false, elapsedSecs: 94, tail: "" },
  { id: 1, command: "npm test -- --run", running: false, code: 0 as number | null, killed: false, elapsedSecs: 12, tail: "" },
];
/** The agent's files in the preview: written and edited for real, so a diff
 *  (and the +N/−M the cards and folded runs show) has something to count. */
const MOCK_FS = new Map<string, string>([
  ["src/parser.ts", "export function parse(s: string) {\n  const out = [];\n  for (const ch of s) out.push(ch);\n  return out;\n}\n"],
  ["package.json", '{\n  "name": "parser-kit",\n  "scripts": { "test": "vitest run" }\n}\n'],
]);
/** `?long=N`: every conversation is the showcase N times over — a long
 *  history, for measuring what typing and streaming cost beside it. */
const LONG_REPEAT = Number(new URLSearchParams(window.location.search).get("long") ?? 0);
/** `?convs=N`: the sidebars list N more conversations and sessions. */
const EXTRA_CONVS = Number(new URLSearchParams(window.location.search).get("convs") ?? 0);
const WEB_SOURCES = [
  ["The Rust Reference — Lifetime elision", "https://doc.rust-lang.org/reference/lifetime-elision.html", "Rust's lifetime elision rules allow lifetimes to be elided in function signatures when the compiler can infer them from the inputs."],
  ["Validating References with Lifetimes — The Rust Book", "https://doc.rust-lang.org/book/ch10-03-lifetime-syntax.html", "Every reference in Rust has a lifetime, which is the scope for which that reference is valid."],
  ["What does the 'static lifetime mean?", "https://stackoverflow.com/questions/52463103/what-does-static-mean", "'static as a trait bound means the type does not contain any non-static references; the receiver can hold on to it for as long as it wants."],
  ["Common Rust Lifetime Misconceptions", "https://github.com/pretzelhammer/rust-blog/blob/master/posts/common-rust-lifetime-misconceptions.md", "T: 'static should be read as \"T is bounded by a 'static lifetime\", not \"T has a 'static lifetime\"."],
  ["std::thread::spawn", "https://doc.rust-lang.org/std/thread/fn.spawn.html", "The 'static constraint means that the closure and its return value must have a lifetime of the whole program execution."],
  ["Static — Rust By Example", "https://doc.rust-lang.org/rust-by-example/scope/lifetime/static_lifetime.html", "As a reference lifetime 'static indicates that the data pointed to by the reference lives for the remaining lifetime of the running program."],
  ["Understanding 'static in trait bounds", "https://users.rust-lang.org/t/understanding-static-in-trait-bounds/71312", "A type with no borrowed data at all satisfies 'static — String, Vec<u8>, and i32 all do."],
  ["Lifetimes — The Rustonomicon", "https://doc.rust-lang.org/nomicon/lifetimes.html", "Rust enforces these rules through lifetimes. Lifetimes are named regions of code that a reference must be valid for."],
  ["Rust lifetimes explained with examples", "https://www.lurklurk.org/effective-rust/lifetimes.html", "The lifetime of an item on the stack is the period where it is guaranteed to stay at the same place."],
  ["Lifetime (computer science) — Wikipedia", "https://en.wikipedia.org/wiki/Object_lifetime", "In object-oriented programming, the object lifetime of an object is the time between an object's creation and its destruction."],
  // A real page's title and text run long and do not break: the list keeps to the answer's width.
  ["日历万年历查询今天是农历几月几日,今天是什么日子,今天几月几号星期几_万年历_日历_今天是几月几日_农历查询_黄历查询_节气查询", "https://www.example-calendar.com.cn/wannianli/today/index_2026_10_14.html?from=search&utm_source=chaty", "日历万年历查询今天是农历几月几日、今天是什么日子、今天几月几号星期几。https://www.example-calendar.com.cn/wannianli/today/index_2026_10_14.html?from=search&utm_source=chaty&utm_medium=web&utm_campaign=calendar_lookup_long_unbroken_parameter_value"],
].map(([title, url, snippet]) => ({ title, url, snippet }));
const KB_SOURCES = [
  ["Rust 内存模型笔记.pdf", "借用检查器在编译期确认每个引用都不会比它指向的数据活得更久；生命周期标注只是给编译器看的名字，不改变任何值实际存活的时间。"],
  ["团队 Rust 编码规范 v3.docx", "跨线程传递的数据一律要求 'static：要么完全拥有（String、Vec），要么用 Arc 共享；不允许把栈上数据的引用交给新线程。"],
  ["异步运行时选型.md", "tokio::spawn 与 thread::spawn 一样要求 future 为 'static，这正是需要把数据 move 进 async 块的原因。"],
  // A long name and a passage that does not break: the list keeps to the answer's width.
  ["2026年第三季度后端服务架构评审会议纪要_最终修订版_含附录A至附录F_内部资料请勿外传_v12_final_final.pdf", "附录C：配置项 tokio_runtime_worker_threads_override_for_high_throughput_ingestion_pipeline_service_cluster_east_2 默认值为 0，表示按 CPU 核数自动设置；仅在压测环境里调大。"],
].map(([title, snippet]) => ({ title, url: "", snippet }));
// ?model=none: nothing loaded — the chat welcome offers "Set up for me".
// ?model=thinkonly: a model that cannot be asked not to think.
const THINK_ONLY_MODEL = { ...MODEL, modelName: "QwQ 32B", thinkOnly: true };
// ?model=plain: one that cannot think.
const PLAIN_MODEL = { ...MODEL, modelName: "Spark X2.6 4B", supportsThinking: false };
// ?model=ladder: one with thinking levels of its own, as many as there are.
const LADDER_MODEL = { ...MODEL, modelName: "Raon-1 mini", supportsThinking: true, effortLevels: ["low", "medium", "high", "xhigh", "max"] };
// ?model=levels: one with levels and no way not to think.
const LEVELS_MODEL = { ...LADDER_MODEL, modelName: "Muse Glimmer 1.5 30B", thinkOnly: true, effortLevels: ["low", "medium", "high", "xhigh"], effortDefault: "xhigh" };
let CURRENT: unknown =
  START_MODEL === "none"
    ? null
    : START_MODEL === "image"
      ? IMAGE_MODEL
      : START_MODEL === "music"
        ? MUSIC_MODEL
        : START_MODEL === "thinkonly"
          ? THINK_ONLY_MODEL
          : START_MODEL === "ladder"
            ? LADDER_MODEL
            : START_MODEL === "plain"
              ? PLAIN_MODEL
              : START_MODEL === "levels"
                ? LEVELS_MODEL
                : MODEL;

/** Command → canned response. Anything unlisted returns a benign default. */
// Session dir grants (out-of-workspace access) — lets the grant pipeline be
// exercised end-to-end in the browser preview.
const GRANTS: string[] = [];
const SECRET_DIR = "/Users/dev/secrets";

function handle(cmd: string, args: Record<string, unknown> | undefined): unknown {
  switch (cmd) {
    // ---- model / hardware ----
    case "get_model":
      return CURRENT;
    case "load_model": {
      // As a load goes: the old model let go, then the weights read in — so
      // the model chip and the load bar can be looked at while it happens.
      const ch = args?.onProgress as { onmessage?: (ev: unknown) => void } | undefined;
      const next = String(args?.path ?? "").includes("Qwen-Image")
        ? IMAGE_MODEL
        : /yue2/i.test(String(args?.path ?? ""))
          ? MUSIC_MODEL
          : MODEL;
      return (async () => {
        const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
        MOCK_LOAD.cancelled = false;
        MOCK_LOAD.active = true;
        if (LOAD_FAILS) {
          await wait(600);
          MOCK_LOAD.active = false;
          throw "无法加载模型：unknown model architecture: 'newarch3'";
        }
        if (CURRENT) {
          ch?.onmessage?.({ phase: "eject", frac: 0 });
          await wait(400);
          // The old model goes before the new one comes, as in the backend.
          CURRENT = null;
        }
        for (let i = 0; i <= 40; i++) {
          if (MOCK_LOAD.cancelled) {
            MOCK_LOAD.active = false;
            throw "LOAD_CANCELLED";
          }
          ch?.onmessage?.({ phase: "weights", frac: i / 40 });
          await wait(100);
        }
        MOCK_LOAD.active = false;
        ch?.onmessage?.({ phase: "ready", frac: 1 });
        // Named as what was picked.
        const path = String(args?.path ?? MODEL.path);
        CURRENT = next === MODEL && path !== MODEL.path ? { ...MODEL, path, name: path.split("/").pop()!.replace(/\.gguf$/i, "") } : next;
        return CURRENT;
      })();
    }
    case "eject_model":
      CURRENT = null;
      return null;
    case "cancel_load":
      if (MOCK_LOAD.active) MOCK_LOAD.cancelled = true;
      return null;
    case "image_model_probe": {
      const p = String(args?.path ?? "");
      const lacks = p.includes("Z-Image") && !(args?.components as Record<string, string> | null)?.llm;
      return {
        path: p.includes("Z-Image") ? "/models/Z-Image-Turbo/z_image_turbo-Q4_K.gguf" : IMAGE_MODEL.path,
        family: p.includes("Z-Image") ? "z-image-turbo" : "qwen-image-2.1",
        familyName: p.includes("Z-Image") ? "Z-Image Turbo" : "Qwen-Image 2.1",
        allInOne: false,
        paramsB: p.includes("Z-Image") ? 6.2 : 7.1,
        quant: "Q4_K_M",
        sizeMb: 4200,
        components: lacks
          ? [{ role: "vae", path: "/models/Z-Image-Turbo/ae.safetensors", sizeMb: 320, source: "folder" }]
          : IMAGE_MODEL.image.components,
        missing: lacks ? ["llm"] : [],
        suggestions: lacks ? [{ role: "llm", repo: "unsloth/Qwen3-4B-Instruct-2507-GGUF", file: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf", size: 2.5e9 }] : [],
        requires: ["vae", "llm"],
        optional: p.includes("Z-Image") ? [] : ["llmVision"],
        defaults: IMAGE_MODEL.image.defaults,
        edits: !p.includes("Z-Image"),
      };
    }
    case "image_session_list":
      return mockSessionList();
    case "image_session_get": {
      const sess = IMAGE_SESSIONS.find((x) => x.id === args?.id);
      if (!sess) return null;
      const { draft, ...session } = sess;
      const records = IMAGE_ROUNDS.filter((r) => r.sessionId === sess.id).sort((a, b) => a.createdAt - b.createdAt);
      return { session, draft, records };
    }
    case "image_session_save": {
      const id = String(args?.id);
      const title = String(args?.title ?? "");
      const sess = IMAGE_SESSIONS.find((x) => x.id === id);
      if (sess) Object.assign(sess, { title, updatedAt: Date.now() });
      else IMAGE_SESSIONS.push({ id, title, createdAt: Date.now(), updatedAt: Date.now(), pinned: false, draft: "" });
      return null;
    }
    case "image_session_draft": {
      const sess = IMAGE_SESSIONS.find((x) => x.id === args?.id);
      if (sess) sess.draft = String(args?.draft ?? "");
      return null;
    }
    case "image_session_rename": {
      const sess = IMAGE_SESSIONS.find((x) => x.id === args?.id);
      if (sess) sess.title = String(args?.title ?? sess.title);
      return null;
    }
    case "image_session_set_pinned": {
      const sess = IMAGE_SESSIONS.find((x) => x.id === args?.id);
      if (sess) sess.pinned = !!args?.pinned;
      return null;
    }
    case "image_session_delete": {
      const i = IMAGE_SESSIONS.findIndex((x) => x.id === args?.id);
      if (i >= 0) IMAGE_SESSIONS.splice(i, 1);
      for (let k = IMAGE_ROUNDS.length - 1; k >= 0; k--) if (IMAGE_ROUNDS[k].sessionId === args?.id) IMAGE_ROUNDS.splice(k, 1);
      return null;
    }
    case "image_session_search": {
      const q = String(args?.query ?? "").toLowerCase();
      return [...new Set(IMAGE_ROUNDS.filter((r) => r.prompt.toLowerCase().includes(q)).map((r) => r.sessionId))];
    }
    case "image_generation_delete": {
      const i = IMAGE_ROUNDS.findIndex((r) => r.id === args?.id);
      if (i >= 0) IMAGE_ROUNDS.splice(i, 1);
      return null;
    }
    case "image_history_clear":
      IMAGE_SESSIONS.length = 0;
      IMAGE_ROUNDS.length = 0;
      return null;
    case "image_cancel":
    case "image_copy":
      return null;
    case "image_attach":
      return null;
    case "image_output_dir":
      return "/Users/dev/Library/Application Support/com.chaty.desktop/images";
    case "image_data_url":
      return mockPicture(String(args?.path ?? ""));
    // A generation: prompt, a few denoising steps with sharpening previews,
    // decode, then the pictures — the whole progress UI, in the browser.
    case "image_generate": {
      const ch = args?.onEvent as { onmessage?: (ev: unknown) => void } | undefined;
      const emit = (ev: unknown) => ch?.onmessage?.(ev);
      const req = args?.request as { prompt: string; negativePrompt: string; width: number; height: number; steps: number; cfgScale: number; sampler: string; batchCount: number; seed: number; sessionId?: string | null; parentId?: string | null };
      const id = `mock-${Date.now()}`;
      const startedAt = Date.now();
      const seed0 = req.seed >= 0 ? req.seed : Math.floor(Math.random() * 4e9);
      const n = Math.max(1, req.batchCount);
      const steps = Math.max(1, Math.min(req.steps, 12));
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      return (async () => {
        emit({ type: "started", id, request: req, startedAt });
        emit({ type: "engine", event: { type: "stage", stage: "encode", index: 0, count: n } });
        const seen = IMAGE_ROUNDS.some((r) => r.prompt === req.prompt);
        if (seen) emit({ type: "engine", event: { type: "cache", kind: "conditioning", skipped: 0, total: 0 } });
        await wait(seen ? 100 : 600);
        const images: { path: string; width: number; height: number; seed: number }[] = [];
        for (let b = 0; b < n; b++) {
          emit({ type: "engine", event: { type: "stage", stage: "sample", index: b, count: n, seed: seed0 + b } });
          for (let st = 0; st <= steps; st++) {
            emit({ type: "engine", event: { type: "progress", stage: "sample", step: st, steps, secs: st ? 0.45 : 0 } });
            if (st) emit({ type: "engine", event: { type: "preview", step: st, width: 128, height: 128, dataUrl: mockPicture(`/mock/images/${id}-${b}.png`, 40 - (36 * st) / steps) } });
            await wait(450);
          }
          const accel = (req as { accel?: string }).accel;
          if (accel === "balanced" || accel === "fast") {
            emit({ type: "engine", event: { type: "cache", kind: "steps", skipped: accel === "fast" ? Math.floor(steps / 2) : Math.floor(steps / 4), total: steps } });
          }
        }
        emit({ type: "engine", event: { type: "stage", stage: "decode", index: 0, count: n } });
        await wait(500);
        for (let b = 0; b < n; b++) {
          const im = { path: `/mock/images/${id}-${b}.png`, width: req.width, height: req.height, seed: seed0 + b };
          images.push(im);
          emit({ type: "engine", event: { type: "image", index: b, ...im } });
        }
        emit({ type: "engine", event: { type: "progress", stage: "decode", step: n, steps: n, secs: 0 } });
        const sessionId = req.sessionId || id;
        let sess = IMAGE_SESSIONS.find((x) => x.id === sessionId);
        if (!sess) {
          sess = { id: sessionId, title: req.prompt.slice(0, 40), createdAt: startedAt, updatedAt: startedAt, pinned: false, draft: "" };
          IMAGE_SESSIONS.push(sess);
        }
        sess.updatedAt = Date.now();
        const record: MockRound = {
          id,
          prompt: req.prompt,
          negativePrompt: req.negativePrompt,
          params: req,
          images,
          model: IMAGE_MODEL.name,
          family: "qwen-image-2.1",
          createdAt: startedAt,
          elapsedMs: Date.now() - startedAt,
          sessionId,
          parentId: req.parentId ?? null,
        };
        IMAGE_ROUNDS.push(record);
        emit({ type: "done", record, cancelled: false });
        return record;
      })();
    }

    // ---- music studio ----
    case "music_model_probe": {
      const p = String(args?.path ?? "");
      if (!/yue2/i.test(p)) return null;
      return {
        path: MUSIC_MODEL.path,
        family: "yue2",
        familyName: "YuE2",
        supported: true,
        quant: "Q4_0",
        paramsB: 3.4,
        sizeMb: 2130,
        components: MUSIC_MODEL.music.components,
        missing: [],
        suggestions: [],
        modelPath: "/models/Yue2-3B-GGUF",
        files: MUSIC_MODEL.music.files,
      };
    }
    case "music_session_list":
      return mockMusicSessionList();
    case "music_session_get": {
      const s = MUSIC_SESSIONS.find((x) => x.id === args?.id);
      if (!s) return null;
      const { draft, ...session } = s;
      return { session, draft, records: MUSIC_TRACKS.filter((r) => r.sessionId === s.id).sort((a, b) => a.createdAt - b.createdAt) };
    }
    case "music_session_save": {
      const id = String(args?.id);
      if (!MUSIC_SESSIONS.some((x) => x.id === id)) {
        MUSIC_SESSIONS.push({ id, title: String(args?.title ?? ""), createdAt: Date.now(), updatedAt: Date.now(), pinned: false, draft: "" });
      }
      return null;
    }
    case "music_session_draft": {
      const s = MUSIC_SESSIONS.find((x) => x.id === args?.id);
      if (s) s.draft = String(args?.draft ?? "");
      return null;
    }
    case "music_session_rename": {
      const s = MUSIC_SESSIONS.find((x) => x.id === args?.id);
      if (s) s.title = String(args?.title ?? "");
      return null;
    }
    case "music_session_set_pinned": {
      const s = MUSIC_SESSIONS.find((x) => x.id === args?.id);
      if (s) s.pinned = Boolean(args?.pinned);
      return null;
    }
    case "music_session_delete": {
      const i = MUSIC_SESSIONS.findIndex((x) => x.id === args?.id);
      if (i >= 0) MUSIC_SESSIONS.splice(i, 1);
      for (let j = MUSIC_TRACKS.length - 1; j >= 0; j--) if (MUSIC_TRACKS[j].sessionId === args?.id) MUSIC_TRACKS.splice(j, 1);
      return null;
    }
    case "music_session_search": {
      const q = String(args?.query ?? "").toLowerCase();
      return MUSIC_SESSIONS.filter(
        (s) => s.title.toLowerCase().includes(q) || MUSIC_TRACKS.some((r) => r.sessionId === s.id && (r.prompt + r.lyrics).toLowerCase().includes(q)),
      ).map((s) => s.id);
    }
    case "music_track_delete": {
      const i = MUSIC_TRACKS.findIndex((r) => r.id === args?.id);
      if (i >= 0) MUSIC_TRACKS.splice(i, 1);
      return null;
    }
    case "music_history_clear":
      MUSIC_SESSIONS.splice(0);
      MUSIC_TRACKS.splice(0);
      return null;
    case "music_attach":
    case "music_cancel":
      return null;
    case "music_output_dir":
      return "/Users/dev/Library/Application Support/com.chaty.desktop/music";
    // A piece: YuE2's stages — a score, the music tokens counted against the
    // budget, the rendering steps, the decode — then the audio. About twenty
    // seconds, so the whole progress display can be watched in the browser.
    case "music_generate": {
      const ch = args?.onEvent as { onmessage?: (ev: unknown) => void } | undefined;
      const emit = (ev: unknown) => ch?.onmessage?.(ev);
      const req = args?.request as {
        prompt: string;
        lyrics: string;
        instrumental: boolean;
        seconds: number;
        seed: number;
        options: Record<string, string>;
        scorePath?: string | null;
        edit?: { kind: string; parentId: string } | null;
        sessionId?: string | null;
      };
      const id = `mock-${Date.now()}`;
      const startedAt = Date.now();
      const seed = req.seed >= 0 ? req.seed : Math.floor(Math.random() * 4e9);
      const secs = req.seconds > 0 ? req.seconds : 90 + Math.round(Math.random() * 20);
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const planning = req.options?.cot !== "off" && !req.scorePath && !req.edit;
      return (async () => {
        emit({ type: "started", id, request: req, startedAt });
        emit({ type: "engine", event: { type: "stage", stage: "prepare", seed } });
        await wait(600);
        if (planning) {
          emit({ type: "engine", event: { type: "stage", stage: "score" } });
          for (let d = 0; d <= 600; d += 60) {
            emit({ type: "engine", event: { type: "progress", stage: "score", done: d, total: 4096 } });
            await wait(200);
          }
        }
        emit({ type: "engine", event: { type: "stage", stage: "tokens" } });
        const budget = req.seconds > 0 ? req.seconds * 25 : 9000;
        const tokens = secs * 25;
        for (let d = 0; d <= tokens; d += Math.ceil(tokens / 24)) {
          emit({ type: "engine", event: { type: "progress", stage: "tokens", done: d, total: budget } });
          await wait(300);
        }
        emit({ type: "engine", event: { type: "info", key: "seconds", value: secs } });
        emit({ type: "engine", event: { type: "stage", stage: "render" } });
        for (let st = 1; st <= 8; st++) {
          emit({ type: "engine", event: { type: "progress", stage: "render", done: st, total: 8 } });
          await wait(450);
        }
        emit({ type: "engine", event: { type: "stage", stage: "decode" } });
        for (let t = 1; t <= 4; t++) {
          emit({ type: "engine", event: { type: "progress", stage: "decode", done: t, total: 4 } });
          await wait(200);
        }
        emit({ type: "engine", event: { type: "stage", stage: "save" } });
        await wait(200);
        const audio = {
          path: `/mock/music/${id}.wav`,
          seconds: secs,
          sampleRate: 48000,
          channels: 2,
          seed,
          scorePath: `/mock/music/${id}.abc`,
          tokensPath: `/mock/music/${id}.tokens.json`,
        };
        emit({ type: "engine", event: { type: "audio", audio } });
        const sessionId = req.sessionId || id;
        let sess = MUSIC_SESSIONS.find((x) => x.id === sessionId);
        if (!sess) {
          sess = { id: sessionId, title: (req.prompt || req.lyrics).slice(0, 40), createdAt: startedAt, updatedAt: startedAt, pinned: false, draft: "" };
          MUSIC_SESSIONS.push(sess);
        }
        sess.updatedAt = Date.now();
        const record: MockTrack = {
          id,
          sessionId,
          parentId: req.edit?.parentId ?? null,
          prompt: req.prompt,
          lyrics: req.instrumental ? "" : req.lyrics,
          params: req,
          audio,
          peaks: mockPeaks(seed % 1000),
          model: MUSIC_MODEL.name,
          family: "yue2",
          createdAt: startedAt,
          elapsedMs: Date.now() - startedAt,
        };
        MUSIC_TRACKS.push(record);
        emit({ type: "done", record, cancelled: false });
        return record;
      })();
    }
    case "list_models":
      if (NO_MODELS) return [];
      return [
        ...(MANY_MODELS
          ? [
              { name: "Aion-2-9B-Q4_K_M", path: "/models/aion/Aion-2-9B-Q4_K_M.gguf", sizeMb: 5600, format: "gguf" },
              { name: "Bonsai-8B-Q4_K_M-00001-of-00002", path: "/models/bonsai/Bonsai-8B-Q4_K_M-00001-of-00002.gguf", sizeMb: 2500, format: "gguf", missing: ["Bonsai-8B-Q4_K_M-00002-of-00002.gguf"] },
              { name: "GigaChat-4-Lite-Q4_K_M", path: "/models/giga/GigaChat-4-Lite-Q4_K_M.gguf", sizeMb: 6200, format: "gguf" },
            ]
          : []),
        { name: MODEL.name, path: MODEL.path, sizeMb: MODEL.sizeMb, format: "gguf" },
        { name: "chaty-qwen3.5-4b-design-v3-Q4_K_M.gguf", path: "/models/chaty-4b.gguf", sizeMb: 2600, format: "gguf" },
        { name: "Gemma-4-E4B-Q8.gguf", path: "/models/gemma4.gguf", sizeMb: 4900, mmproj: "/models/gemma4/mmproj-F16.gguf", format: "gguf", vision: true },
        { name: "Qwen3.5-2B-4bit-MLX", path: "/models/Qwen3.5-2B-4bit-MLX", sizeMb: 1600, format: "mlx", vision: true },
        { name: "Qwen3-4B-4bit-MLX", path: "/models/Qwen3-4B-4bit-MLX", sizeMb: 2200, format: "mlx" },
        { name: "qwen-image-2.1-Q4_K_M", path: IMAGE_MODEL.path, sizeMb: 10900, format: "gguf", kind: "image", family: "Qwen-Image 2.1", missing: [] },
        { name: "z_image_turbo-Q4_K", path: "/models/Z-Image-Turbo/z_image_turbo-Q4_K.gguf", sizeMb: 4200, format: "gguf", kind: "image", family: "Z-Image Turbo", missing: ["llm"] },
        { name: "yue2-3b-q4_0", path: MUSIC_MODEL.path, sizeMb: 2130, format: "gguf", kind: "music", family: "YuE2", missing: [] },
        { name: "ace-step-1.5-q8_0", path: "/models/ACE-Step1.5-GGUF/ace-step-1.5-q8_0.gguf", sizeMb: 4400, format: "gguf", kind: "music", family: "ACE-Step 1.5", missing: [] },
      ];
    case "image_thumb":
      if (String(args?.path ?? "").startsWith("/mock/")) return mockPicture(String(args?.path));
      return "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='320' height='220'><defs><linearGradient id='s' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='%23aee3f5'/><stop offset='1' stop-color='%23e8f6dd'/></linearGradient></defs><rect width='320' height='220' fill='url(%23s)'/><circle cx='250' cy='58' r='26' fill='%23ffd66e'/><path d='M0 160 L90 92 L150 150 L210 105 L320 175 L320 220 L0 220 Z' fill='%236fae7a'/><path d='M0 190 L70 140 L160 195 L320 150 L320 220 L0 220 Z' fill='%23477a54'/></svg>";
    case "get_hardware_info":
      // ?mem=16: a machine with that much memory (the Metal working set is
      // about three quarters of it), for the setup picks.
      // ?os=windows: a desktop with a 12 GB card, or with ?gpu=igpu a laptop
      // whose graphics are built into the processor (128 MB of its own).
      if (OS === "windows") {
        const ramMb = (MEM_GB || 32) * 1024;
        return new URLSearchParams(window.location.search).get("gpu") === "igpu"
          ? { cpu: "Intel Core Ultra 7 155H", cpuThreads: 22, ramMb, gpuBackend: "Vulkan", gpu: { name: "Intel(R) Arc(TM) Graphics", vramMb: 128, kind: "integrated" } }
          : { cpu: "AMD Ryzen 7 7800X3D", cpuThreads: 16, ramMb, gpuBackend: "Vulkan", gpu: { name: "NVIDIA GeForce RTX 4070", vramMb: 12282, dedicatedVramMb: 12282, kind: "discrete" } };
      }
      if (MEM_GB) {
        return { cpu: "Apple M-series", cpuThreads: 10, ramMb: MEM_GB * 1024, gpuBackend: "Metal", gpu: { name: "Apple M3", vramMb: Math.round(MEM_GB * 1024 * 0.75) } };
      }
      return { cpu: "Apple M4 Pro (14 核)", cpuThreads: 14, ramMb: 49152, gpuBackend: "Metal", gpu: { name: "Apple M4 Pro", vramMb: 40200 } };
    case "get_gpu_usage":
      return { usedMb: 22300, totalMb: 40200 };
    // ---- runtimes ----
    case "runtimes_info":
    case "runtimes_set_auto":
    case "runtimes_use_bundled":
      if (cmd === "runtimes_set_auto") {
        MOCK_RUNTIMES.autoUpdate = !!(args as { on?: boolean })?.on;
        // Turned on: the pass that starts at once installs a known update,
        // its progress on the row, then the engine it switched to.
        const r = MOCK_RUNTIMES.autoUpdate ? MOCK_RUNTIMES.runtimes.find((x) => x.update) : undefined;
        if (r?.update) {
          const pack = r.update;
          const total = pack.size;
          for (let i = 0; i <= 4; i++) {
            setTimeout(() => void emit("runtime-progress", { engine: r.engine, progress: { downloaded: (i * total) / 4, total, stage: "download" } }), 400 * i);
          }
          setTimeout(() => void emit("runtime-progress", { engine: r.engine, progress: { downloaded: total, total, stage: "start" } }), 2000);
          setTimeout(() => {
            Object.assign(r, { active: pack.version, rev: pack.rev, date: pack.date, update: null });
            void emit("runtime-updated", { engine: r.engine, version: pack.version });
          }, 2600);
        }
      }
      if (cmd === "runtimes_use_bundled") {
        const r = MOCK_RUNTIMES.runtimes.find((x) => x.engine === (args as { engine?: string })?.engine);
        if (r) Object.assign(r, { active: "bundled", rev: "853657577f91bbee946dce8b5111be0ddd8cbe66", date: "2026-11-28T23:15:49Z" });
      }
      return structuredClone(MOCK_RUNTIMES);
    case "runtimes_check":
      MOCK_RUNTIMES.lastCheck = Math.floor(Date.now() / 1000);
      return structuredClone(MOCK_RUNTIMES);
    case "runtimes_auto_pass":
      if (MOCK_RUNTIMES.autoUpdate) {
        MOCK_RUNTIMES.lastCheck = Math.floor(Date.now() / 1000);
        setTimeout(() => void emit("runtime-checked", {}), 300);
      }
      return null;
    case "runtimes_update": {
      const ch = (args as { onProgress?: { onmessage?: (ev: unknown) => void } } | undefined)?.onProgress;
      const total = 38_200_000;
      for (let i = 0; i <= 4; i++) setTimeout(() => ch?.onmessage?.({ downloaded: i * 6_100_000, total, stage: "download" }), 150 * i);
      return new Promise(() => {});
    }
    case "check_update":
      // ?update=1: a newer version, to see the banner and its download.
      return DEMO_UPDATE
        ? DEMO_UPDATE === "rebuilt"
          ? { available: true, rebuilt: true, current: "2.3.9", latest: "2.3.9", url: "https://example.invalid/Chaty_2.3.9_aarch64.dmg" }
          : { available: true, current: "2.3.8", latest: "2.3.9", url: "https://example.invalid/Chaty_2.3.9_aarch64.dmg" }
        : { available: false, current: "1.5.0", latest: "1.5.0" };
    // The download, told in steps (it never finishes: the app would exit).
    case "run_update": {
      const ch = (args as { onProgress?: { onmessage?: (ev: unknown) => void } } | undefined)?.onProgress;
      const total = 92_400_000;
      for (let i = 0; i <= 5; i++) {
        setTimeout(() => ch?.onmessage?.({ downloaded: i * 7_760_000, total }), 120 * i);
      }
      return new Promise(() => {});
    }

    // ---- conversations ----
    case "list_conversations":
      return [
        ...CONVERSATIONS,
        ...Array.from({ length: EXTRA_CONVS }, (_, i) => ({ ...CONVERSATIONS[CONVERSATIONS.length - 1], id: `x${i}`, pinned: false, title: `Earlier conversation ${i}`, updatedAt: now - (4 + i / 4) * 86400e3 })),
      ];
    case "get_messages":
      if (LONG_REPEAT > 0) {
        return Array.from({ length: LONG_REPEAT }, (_, i) =>
          SHOWCASE_MESSAGES.map((m) => ({ ...m, id: `${m.id}-${i}` })),
        ).flat();
      }
      if (DEMO_SOURCES) {
        const sources = DEMO_SOURCES === "kb" ? KB_SOURCES : WEB_SOURCES;
        return SHOWCASE_MESSAGES.map((m) => (m.id === "m4" ? { ...m, sources } : m));
      }
      return SHOWCASE_MESSAGES;
    case "search_conversations":
      return [];
    // Exports: the save dialog picks a path, and what would be written is
    // kept on `window.__lastExport` for the preview to inspect.
    case "plugin:dialog|save":
      return "/tmp/chaty-preview-export";
    case "portal_pick":
      return { kind: "unavailable" };
    case "keep_awake":
      return null;
    case "save_pasted_file":
      return `/tmp/chaty-preview/${String(args?.name || "pasted.png")}`;
    case "write_text_file":
      (window as unknown as { __lastExport?: string }).__lastExport = String(args?.content ?? "");
      return null;
    case "write_base64_file":
      (window as unknown as { __lastExport?: string }).__lastExport = String(args?.data ?? "");
      return null;
    // The page a PDF would be printed from.
    case "export_pdf":
      (window as unknown as { __lastExport?: string }).__lastExport = String(args?.html ?? "");
      return null;
    case "conversation_branches_get":
      return SESSION_STATS.get(`branches:${args?.id}`) ?? "";
    case "conversation_branches_set":
      SESSION_STATS.set(`branches:${args?.id}`, String(args?.data ?? ""));
      return null;
    case "conversation_doc_get":
      return SESSION_STATS.get(`doc:${args?.id}`) ?? "";
    case "conversation_doc_set":
      SESSION_STATS.set(`doc:${args?.id}`, String(args?.data ?? ""));
      return null;
    case "session_stats_get":
      return SESSION_STATS.get(`${args?.kind}:${args?.id}`) ?? "";
    case "session_stats_set":
      SESSION_STATS.set(`${args?.kind}:${args?.id}`, String(args?.stats ?? ""));
      return null;
    case "save_conversation":
    case "save_message":
    case "replace_messages":
    case "message_model_content_set":
    case "rename_conversation":
    case "set_conversation_pinned":
    case "delete_conversation": {
      const i = CONVERSATIONS.findIndex((c) => c.id === (args as { id?: string })?.id);
      if (i >= 0) CONVERSATIONS.splice(i, 1);
      return null;
    }
    case "clear_all_conversations":
      return null;

    case "data_stats":
      return { conversations: 5, messages: 48, codeSessions: 2, images: 5, music: MUSIC_TRACKS.length, dbBytes: 2_400_000 };

    // ---- extended web tools (Code mode) ----
    case "site_search": {
      const site = String(args?.site ?? "");
      if (/bilibili/.test(site)) {
        return [
          { kind: "video", title: "Rust 编程语言入门教程（已完结）(729:37, 软件工艺师, 1672594 播放)", url: "https://www.bilibili.com/video/BV1hp4y1k7SV", snippet: "Rust 权威指南配套视频教程" },
        ];
      }
      return [
        { kind: "repo", title: "fastapi/fastapi (★85000, Python)", url: "https://github.com/fastapi/fastapi", snippet: "FastAPI framework, high performance, easy to learn" },
        { kind: "code", title: "github.com/fastapi/fastapi/fastapi/main.py", url: "https://github.com/fastapi/fastapi/blob/HEAD/fastapi/main.py#L1", snippet: "from fastapi import FastAPI" },
      ];
    }
    case "fetch_page_ex": {
      const u = String(args?.url ?? "");
      if (/youtube\.com|youtu\.be/.test(u)) {
        return {
          url: u, kind: "video", contentType: "video/youtube",
          title: "示例视频", truncated: false,
          text: "视频 (video): 示例视频\n频道: Demo · 时长: 3:21\n\n—— 字幕转写 (transcript, en) ——\n[0:01] mock transcript for the preview environment",
          links: [], images: [], bytes: null,
        };
      }
      return {
        url: u, kind: "markdown", contentType: "text/html",
        title: "示例页面", text: "# 示例\n\n预览环境的模拟页面内容。", truncated: false,
        links: [{ url: "https://example.com/sub", text: "子页面" }], images: [], bytes: null,
      };
    }
    case "agent_web_download":
      return `已下载 ${String(args?.path ?? "file")} (12345 字节, image/png)`;
    case "agent_multi_edit":
      return `已编辑 ${String(args?.path ?? "?")}(应用全部 ${Array.isArray(args?.edits) ? (args.edits as unknown[]).length : 0} 处修改)`;
    case "agent_outline":
      return "    3  export function parse(s: string) {\n   12  class Lexer {\n   18    advance() {";

    // ---- knowledge base ----
    case "rag_status":
      return { modelReady: true, docs: 12, chunks: 486 };
    case "rag_clear_all":
    case "rag_stop_indexing":
      return null;
    // A dropped path with no extension is a folder holding two documents.
    case "rag_list_supported_files": {
      const dir = String(args?.dir ?? "");
      if (/\.[^/\\]+$/.test(dir)) throw "不是有效的文件夹 (not a directory)";
      return [`${dir}/notes.md`, `${dir}/deck.pptx`];
    }
    case "rag_add_document": {
      const w = window as unknown as { __ragAdded?: string[] };
      (w.__ragAdded ??= []).push(`${String(args?.path)}${args?.root ? ` @${String(args.root)}` : ""}`);
      return true;
    }
    case "rag_corpus_docs":
      return [
        { name: "Product requirements v3.pdf", text: "Offline first: every feature works with the network off. Import of folders, citations per file, reports in one click." },
        { name: "architecture-notes.md", text: "Two engines behind one protocol. The index keeps vectors and words side by side and merges the two rankings." },
      ];
    case "web_research": {
      const q = String(args?.query ?? "");
      const at = [...q].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % 900;
      const zh = /[一-龥]/.test(q);
      const hit = (i: number) => ({
        title: zh ? `${q.slice(0, 18)}：第 ${i + 1} 份资料` : `${q.slice(0, 40)}, source ${i + 1}`,
        url: `https://example.org/${at + i}`,
        snippet: zh ? "试产线良率、界面阻抗与成本的最新数据，附测试条件与样本量。" : "Pilot-line yield, interface resistance and cost, with test conditions and sample sizes.",
      });
      return new Promise((r) => setTimeout(() => r({ results: [hit(0), hit(1), hit(2)], pages: [{ title: hit(3).title, url: hit(3).url, text: hit(3).snippet }] }), 700));
    }
    case "rag_list_documents":
      return [
        { id: 1, name: "Product requirements v3.pdf", chunks: 84, enabled: true },
        { id: 2, name: "architecture-notes.md", chunks: 42, enabled: true },
        { id: 3, name: "Q2 financials.xlsx", chunks: 18, enabled: false },
      ];

    // ---- code mode ----
    case "code_session_list":
      return [
        ...SAVED_CODE_SESSIONS,
        ...CODE_SESSIONS.filter((s) => !SAVED_CODE_SESSIONS.some((x) => x.id === s.id)),
        ...Array.from({ length: EXTRA_CONVS }, (_, i) => ({ ...CODE_SESSIONS[0], id: `x${i}`, title: `Earlier session ${i}`, updatedAt: now - (4 + i / 4) * 86400e3 })),
      ];
    case "code_session_load": {
      const id = String(args?.id ?? "");
      const hit = SAVED_CODE_SESSIONS.find((s) => s.id === id);
      if (hit) return SAVED_CODE_BODIES.get(hit.id) ?? "[]";
      if (LONG_REPEAT > 0) {
        return JSON.stringify(
          Array.from({ length: LONG_REPEAT }, (_, i) =>
            CODE_SESSION_SUMMARY.map((m) => ({ ...m, id: `${m.id}-${i}`, steps: m.steps?.map((s) => ({ ...s, id: `${s.id}-${i}` })) })),
          ).flat(),
        );
      }
      return JSON.stringify(id === "cs2" ? CODE_SESSION_README : id === "cs3" ? CODE_SESSION_SUMMARY : CODE_SESSION_MSGS);
    }
    case "code_session_save": {
      // Real save/delete semantics so delete-while-running is drivable in
      // the preview (the fixtures alone made every session immortal).
      const id = String(args?.id ?? "");
      const i = SAVED_CODE_SESSIONS.findIndex((s) => s.id === id);
      const meta = { id, title: String(args?.title ?? "session"), workspace: String(args?.workspace ?? ""), updatedAt: Date.now() };
      if (i >= 0) SAVED_CODE_SESSIONS[i] = meta;
      else SAVED_CODE_SESSIONS.unshift(meta);
      SAVED_CODE_BODIES.set(id, String(args?.data ?? "[]"));
      return null;
    }
    // What a Mac reports, so the shell picker is drivable in the preview.
    case "agent_shells":
    case "agent_set_shell":
      return [
        { id: "bash", name: "bash", path: "/bin/bash", default: true },
        { id: "zsh", name: "zsh", path: "/bin/zsh", default: false },
        { id: "sh", name: "sh", path: "/bin/sh", default: false },
      ];
    case "code_session_search": {
      // The real search runs in SQLite; the preview searches the fixtures the
      // same way, so the tool card and the @-reference are drivable here.
      // Scored, like the real one: a model writes a sentence, so words are
      // weighed rather than all required.
      const q = String(args?.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const want = String(args?.sessionId ?? "");
      const all = [...SAVED_CODE_SESSIONS, ...CODE_SESSIONS].filter((s) => !want || s.id === want);
      const hits: unknown[] = [];
      for (const meta of all) {
        const body = SAVED_CODE_BODIES.get(meta.id);
        const msgs = body ? JSON.parse(body) : meta.id === "cs2" ? CODE_SESSION_README : CODE_SESSION_MSGS;
        (msgs as { role: string; text?: string; steps?: { call?: { name?: string }; result?: string }[] }[]).forEach(
          (m, i) => {
            const pieces: [string, string][] = [[m.role, m.text ?? ""]];
            for (const st of m.steps ?? []) pieces.push([st.call?.name ?? "tool", st.result ?? ""]);
            for (const [role, text] of pieces) {
              const low = text.toLowerCase();
              if (!text || (q.length > 0 && !q.some((w) => low.includes(w)))) continue;
              hits.push({
                sessionId: meta.id,
                title: meta.title,
                updatedAt: ("updatedAt" in meta ? meta.updatedAt : now) as number,
                turn: i + 1,
                role,
                text: text.slice(0, 400),
              });
            }
          },
        );
      }
      return hits.slice(0, Number(args?.limit ?? 8));
    }
    case "code_session_read": {
      const want = String(args?.sessionId ?? "");
      const meta = [...SAVED_CODE_SESSIONS, ...CODE_SESSIONS].find((s) => s.id === want);
      const body = SAVED_CODE_BODIES.get(want);
      const msgs = (body ? JSON.parse(body) : want === "cs2" ? CODE_SESSION_README : CODE_SESSION_MSGS) as {
        role: string;
        text?: string;
        steps?: { id?: string; status?: string; call?: { name?: string; args?: Record<string, unknown> }; result?: string }[];
      }[];
      const turn = args?.turn ? Number(args.turn) : undefined;
      return {
        sessionId: want,
        title: meta?.title ?? "session",
        updatedAt: now,
        totalTurns: msgs.length,
        turns: msgs
          .map((m, i) => ({ m, i }))
          .filter(({ i }) => turn === undefined || i + 1 === turn)
          .map(({ m, i }) => ({
            turn: i + 1,
            role: m.role,
            text: m.text ?? "",
            steps: (m.steps ?? []).map((st) => ({
              stepId: st.id ?? "",
              name: st.call?.name ?? "tool",
              args: Object.entries(st.call?.args ?? {})
                .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
                .join(" "),
              status: st.status ?? "done",
              resultChars: (st.result ?? "").length,
            })),
          })),
      };
    }
    case "code_step_text_get":
      return "(preview: the model's own copy of that step's result)";
    case "code_session_rename": {
      const id = String(args?.id ?? "");
      const s = SAVED_CODE_SESSIONS.find((x) => x.id === id) ?? (CODE_SESSIONS as { id: string; title: string }[]).find((x) => x.id === id);
      if (s) s.title = String(args?.title ?? "").trim();
      return null;
    }
    case "code_session_delete": {
      const id = String(args?.id ?? "");
      const i = SAVED_CODE_SESSIONS.findIndex((s) => s.id === id);
      if (i >= 0) SAVED_CODE_SESSIONS.splice(i, 1);
      SAVED_CODE_BODIES.delete(id);
      return null;
    }
    case "agent_grant_dir": {
      const d = String(args?.path ?? "");
      if (!GRANTS.includes(d)) GRANTS.push(d);
      return d;
    }
    case "agent_revoke_dir": {
      const d = String(args?.path ?? "");
      const i = GRANTS.indexOf(d);
      if (i >= 0) GRANTS.splice(i, 1);
      return null;
    }
    case "agent_list_grants":
      return [...GRANTS];
    case "agent_clear_grants":
      GRANTS.length = 0;
      return null;
    case "agent_bash":
      return /npm test|vitest/.test(String(args?.command ?? ""))
        ? { stdout: " ✓ src/parser.test.ts (4 tests)\n Test Files  1 passed (1)\n      Tests  4 passed (4)", stderr: "", code: 0, timedOut: false }
        : { stdout: "(preview) cowsay installed", stderr: "", code: 0, timedOut: false };
    case "agent_read_file_raw": {
      const f = MOCK_FS.get(String(args?.path ?? ""));
      if (f == null) throw "文件不存在 (no such file)";
      return f;
    }
    case "agent_write_file": {
      const path = String(args?.path ?? "");
      const content = String(args?.content ?? "");
      MOCK_FS.set(path, content);
      return `已写入 ${path} (${content.split("\n").length} 行)`;
    }
    case "agent_edit_file": {
      const path = String(args?.path ?? "");
      const cur = MOCK_FS.get(path);
      const oldS = String(args?.oldString ?? "");
      if (cur == null || !cur.includes(oldS)) throw `old_string 在 ${path} 里找不到`;
      MOCK_FS.set(path, cur.replace(oldS, String(args?.newString ?? "")));
      return `已编辑 ${path}`;
    }
    case "agent_list_dir":
      return [
        { name: "src", isDir: true, size: 0 },
        { name: "package.json", isDir: false, size: 72 },
        { name: "README.md", isDir: false, size: 240 },
      ];
    case "agent_grep":
      return "src/parser.ts:1:export function parse(s: string) {\nsrc/parser.ts:3:  for (const ch of s) out.push(ch);";
    case "agent_read_file": {
      const path = String(args?.path ?? "");
      if (path.startsWith(SECRET_DIR)) {
        if (GRANTS.some((g) => path.startsWith(g))) {
          return "外部文件内容:数据集清单 v3 (outside-content: dataset manifest v3)";
        }
        // Same marker protocol as the Rust backend.
        throw `NEED_DIR_GRANT\t${SECRET_DIR}\t路径在工作区外，需要用户授权: ${path}`;
      }
      return "// mock file contents\nexport function tokenize(src: string) {}\n";
    }
    case "agent_get_workspace":
      return NO_WORKSPACE ? null : "/Users/dev/projects/parser-kit";
    case "agent_set_workspace":
      return String(args?.path ?? "");
    case "agent_bg_list":
    case "agent_bg_reap":
      return [];
    // A dev server still up and a test run that finished, so the background
    // tasks panel has something to show in the browser — stopped and cleared
    // for real, so the panel can be watched emptying.
    case "agent_bg_all":
      return MOCK_BG.map((j) => ({ ...j }));
    case "agent_bg_kill": {
      const j = MOCK_BG.find((x) => x.id === Number(args?.id));
      if (j) Object.assign(j, { running: false, killed: true });
      return null;
    }
    case "agent_bg_log":
      return {
        id: Number(args?.id ?? 0),
        command: "npm run dev",
        running: true,
        code: null,
        killed: false,
        elapsedSecs: 94,
        tail: "  VITE v5.4.2  ready in 312 ms\n\n  ➜  Local:   http://localhost:5173/\n",
      };
    case "agent_bg_clear_finished": {
      const n = MOCK_BG.filter((j) => !j.running).length;
      MOCK_BG.splice(0, MOCK_BG.length, ...MOCK_BG.filter((j) => j.running));
      return n;
    }
    case "agent_set_session":
      return null;
    case "agent_checkpoint_changes":
      return [];
    case "agent_checkpoint_revert_file":
    case "agent_restore_file":
      return null;
    case "agent_checkpoint_begin":
      return 1;
    case "agent_gone_files":
      return [];
    case "agent_list_files":
      return ["src/parser.ts", "src/index.ts", "src/parser.test.ts", "package.json", "README.md"];

    // ---- generation: a long prefill (progress ring 0→100%) then a short
    // streamed answer, so chat/Code streaming UI is testable in the browser ----
    case "generate": {
      const ch = args?.onEvent as { onmessage?: (ev: unknown) => void } | undefined;
      const emit = (ev: unknown) => ch?.onmessage?.(ev);
      const total = 6144;
      // Code-agent script: typing a task containing 外部文件 makes the mock
      // model read an out-of-workspace file, driving the dir-grant pipeline
      // (marker error → approval card → grant → retry) end-to-end in preview.
      const req = args?.request as { messages?: { role: string; content: string }[] } | undefined;
      const msgs = req?.messages ?? [];
      const last = msgs[msgs.length - 1]?.content ?? "";
      // Title-generation requests get a clean short title (never a tool_call).
      const sysAll = msgs.filter((m) => m.role === "system").map((m) => m.content).join("\n");
      const isTitleReq = /12个汉字|short chat title|作为对话标题/.test(sysAll);
      const wantsOutside = msgs.some((m) => m.role === "user" && (m.content.includes("外部文件") || /dataset manifest/i.test(m.content)));
      const outsideEn = msgs.some((m) => m.role === "user" && /dataset manifest/i.test(m.content));
      // Typing a task with 安装/sudo makes the mock model emit a sudo bash call,
      // driving the high-risk sudo approval dialog end-to-end in preview.
      const wantsSudo = msgs.some((m) => m.role === "user" && m.content.includes("sudo"));
      // Asking about the date makes the mock model echo the current-date line
      // injected into the Code system prompt — proves the agent is grounded.
      const wantsDate = msgs.some((m) => m.role === "user" && /日期|今天|date|today/i.test(m.content));
      const sysMsg = msgs.find((m) => m.role === "system")?.content ?? "";
      const dateEcho = (sysMsg.match(/当前日期时间:([^\n]+)/) || sysMsg.match(/Current date & time: ([^\n]+)/) || [])[1];
      // Typing a task with 演示/demo runs a scripted multi-step turn: words,
      // then reads and a search; words, then a file created and one edited;
      // words, then the tests — the folded view's runs and their summaries.
      const wantsDemo = msgs.some((m) => m.role === "user" && /演示|demo/i.test(m.content));
      // Typing 长回答 / long answer streams a long mixed reply at a model's
      // pace — paragraphs, a list, code — for looking at streaming itself.
      const wantsLong = /长回答|long answer/i.test(last);
      // 富文本 / rich markdown streams every kind of block at once — a list
      // right under a paragraph, a rule, a table, code, math, a diagram — to
      // look for what flashes while it streams; with 快 / fast, very fast.
      const wantsRich = /富文本|rich markdown/i.test(last);
      const wantsFast = /快|fast/i.test(last);
      // With 坏图 / bad diagram, the diagram's last line is wrong: it builds
      // while it streams and, finished, is drawn without that line, a quiet
      // note under it saying one was left out — never turned into its source.
      const wantsBadDiagram = /坏图|bad diagram/i.test(last);
      // With 大图 / big diagram, a diagram the size models draw: thirty nodes
      // in three subgraphs, labels of a few words.
      const wantsBigDiagram = /大图|big diagram/i.test(last);
      // With 错字图 / misspelt diagram, a diagram right in what it says and
      // wrong in how its labels are spelt (brackets and quotes unquoted, a
      // node named end): drawn all the same.
      const wantsMisspelt = /错字图|misspelt diagram/i.test(last);
      // 缺尾图: a diagram as a model sent it — its last subgraph never
      // closed, comments, a dotted arrow — drawn whole, nothing left out.
      // 中坏图: a line wrong in the middle and right lines after it — drawn
      // without that line, the rest growing past it as it streams.
      const wantsUnclosed = /缺尾图|unclosed diagram/i.test(last);
      const wantsMidBad = /中坏图|broken middle/i.test(last);
      // 网页 / web page streams a single-file page — a style, a comment over
      // two lines, a script — to look at its highlighting as it streams.
      const wantsPage = /网页|web page|长代码|long code|思考长答|think then long/i.test(last);
      // 设计网页 / design page: a page as models make them — a title, a nav, a
      // hero, cards — for looking at the folded page's picture.
      const wantsDesign = /设计网页|design page/i.test(last);
      // 重网页 / heavy page: a page a 35B wrote — a loader, canvas particles,
      // a cursor follower, scroll reveals — to measure what its picture costs
      // the frames (served by the dev server from bench/ui/probe).
      const wantsHeavy = /重网页|heavy page/i.test(last);
      // 长网页 / long page: a page with thousands of elements below its first
      // screen; 大坏图 / big bad diagram: 150 nodes with a wrong line early —
      // what froze the app when pictured and drawn.
      const wantsLongPage = /长网页|long page/i.test(last);
      const wantsBigBad = /大坏图|big bad diagram/i.test(last);
      const wantsVeryBad = /很坏图|very bad diagram/i.test(last);
      const fast = wantsOutside || wantsSudo || wantsDate;
      // Thinking first, so the preview exercises the think panel (and stopping
      // a turn mid-thought, which is where its spinner used to stay turning).
      let reply =
        "<think>\n先看看要做什么:这是预览里的模拟推理,足够长到可以在中途按停止。\n" +
        Array.from({ length: 24 }, (_, i) => `第 ${i + 1} 步:读一点、想一点、再决定下一步该做什么。`).join("\n") +
        "\n</think>\n\n" +
        "收到。这是浏览器预览的模拟输出 — the mock stream after a simulated prompt-processing phase.";
      // Deep Research and the knowledge-base report: their queries, what is
      // still missing, and the report itself, by the prompt that asks.
      const zhAsk = /[一-龥]/.test(sysAll);
      const wantsPlan = /网络搜索查询词|web search queries covering/.test(sysAll);
      const wantsGaps = /你在做深度调研|You are doing deep research/.test(sysAll);
      const wantsReport = /撰写一篇结构清晰|生成一篇结构清晰|long-form English report|clear, objective (English|overview) report/.test(sysAll);
      const demoStep = msgs.filter((m) => m.role !== "system" && /<tool_result/.test(m.content)).length;
      const call = (name: string, a: Record<string, unknown>) => `<tool_call>${JSON.stringify({ name, arguments: a })}</tool_call>`;
      const DEMO = [
        "<think>先摸清结构。</think>\n先看看现有的代码结构。\n" + call("list_dir", { path: "." }),
        "<think>看 parser。</think>\n" + call("read_file", { path: "src/parser.ts" }),
        "<think>找调用点。</think>\n" + call("grep", { pattern: "parse" }),
        "<think>拆出 tokenizer。</think>\n结构清楚了:把逐字符切分拆成独立的 tokens 模块,再让 parser 用它。\n" +
          call("write_file", { path: "src/tokens.ts", content: "export function tokenize(s: string): string[] {\n  return [...s];\n}\n" }),
        "<think>改 parser。</think>\n" +
          call("edit_file", { path: "src/parser.ts", old_string: "  const out = [];\n  for (const ch of s) out.push(ch);\n  return out;", new_string: "  return tokenize(s);" }),
        // The update in the call's note, as a model that thinks writes it.
        "<think>验证。</think>\n" + call("bash", { note: "改完了,跑一下测试确认没破坏原有行为。", command: "npm test" }),
        "<think>都通过了。</think>\n完成:新增 `src/tokens.ts`,`parser.ts` 改为调用它,4 个测试全部通过。",
      ];
      // 改写 / rewrite, with 演示: the file it creates is a long one and the
      // next is rewritten whole, two of its lines changed — what the count on
      // the status lines does while a file is written.
      if (msgs.some((m) => m.role === "user" && /改写|rewrite/i.test(m.content))) {
        const fn = (i: number) => `export function step${i}(s: string) {\n  if (!s) {\n    return ${i};\n  }\n\n  return s.length + ${i};\n}\n`;
        const file = Array.from({ length: 8 }, (_, i) => fn(i)).join("\n");
        MOCK_FS.has("src/steps.ts") || MOCK_FS.set("src/steps.ts", file);
        DEMO[3] = "<think>写表。</think>\n先写一张对照表。\n" + call("write_file", { path: "src/generated/lookup/tables/unicode/categories.ts", content: Array.from({ length: 40 }, (_, i) => `export const c${i} = ${i * 7};`).join("\n") + "\n" });
        DEMO[4] = "<think>改写。</think>\n" + call("write_file", { path: "src/steps.ts", content: file.replace("return 1;", "return -1;").replace("  return s.length + 5;", "  const n = s.length;\n  return n + 5;") });
      }
      // 长说明: the explanation a model writes after a page, for as long as
      // it takes — the page's picture is not to wait for it.
      const longTail = /长说明|long explanation/i.test(last)
        ? "\n\n" + Array.from({ length: 16 }, (_, i) => `${i + 1}. 这一段说明页面里的第 ${i + 1} 处设计:配色、间距、字号与交互,以及为什么这样安排更适合阅读。`).join("\n")
        : "";
      // 长思考 / long think: the demo's thoughts go on for a few seconds each
      // — what shows a folded run's thought under its line.
      const longThink = msgs.some((m) => m.role === "user" && /长思考|long think/i.test(m.content));
      const thinkLong = (r: string) =>
        r.replace(/<think>([\s\S]*?)<\/think>/, (_, t: string) =>
          `<think>${t}\n\n` + Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 点:**先确认**这一步要改什么,再看会不会影响别处。`).join("\n") + "</think>",
        );
      // 回显网页 / echo page: the page a probe put in window.__chatyEchoPage,
      // as a model's reply — any page's picture tried in the app's own view.
      const echoPage = (globalThis as { __chatyEchoPage?: string }).__chatyEchoPage;
      // The design canvas: a café's page asked for, and moved to the evening.
      const cafe = /咖啡馆|café page/i.test(last);
      if (/正在修改一个单文件 HTML|editing a single-file HTML/.test(sysAll) && last.includes("Aurora Roasters")) reply = CAFE_EVENING;
      else if (cafe && !isTitleReq) reply = `${zhAsk ? "一个单文件页面，配色取自烘焙的暖调：" : "One file, in the warm tones of a roast:"}\n\n${"```"}html\n${CAFE_PAGE}\n${"```"}\n\n${zhAsk ? "在画布里可以边看边改。" : "Open it in the canvas to change it as you look at it."}`;
      else if (wantsPlan) reply = zhAsk ? "固态电池 量产 时间表 2027\n硫化物电解质 界面阻抗 进展\n固态电池 成本 每千瓦时" : "solid-state battery mass production timeline 2027\nsulfide electrolyte interface resistance progress\nsolid-state battery cost per kWh";
      else if (wantsGaps) reply = zhAsk ? "半固态电池 装车 车型\n固态电池 低温 循环寿命 实测" : "semi-solid batteries cars shipping today\nsolid-state battery cycle life cold weather tests";
      else if (wantsReport) reply = mockReport(zhAsk, /综述报告|overview report/.test(sysAll));
      else if (wantsDemo && !isTitleReq) reply = longThink ? thinkLong(DEMO[Math.min(demoStep, DEMO.length - 1)]) : DEMO[Math.min(demoStep, DEMO.length - 1)];
      else if (/回显网页|echo page/i.test(last) && echoPage && !isTitleReq) reply = "做好了:\n\n```html\n" + echoPage + "\n```\n\n完成。";
      else if (wantsLongPage && !isTitleReq) {
        const items = Array.from({ length: 600 }, (_, i) => `    <li class="item"><b>第 ${i + 1} 项</b> <span>说明文字 ${i}</span></li>`).join("\n");
        reply = "做好了:\n\n```html\n<!DOCTYPE html>\n<html lang=\"zh\">\n<head>\n  <meta charset=\"utf-8\">\n  <title>长清单</title>\n  <style>body{font-family:system-ui;margin:0;padding:40px} .item{padding:8px;border-bottom:1px solid #ddd}</style>\n</head>\n<body>\n  <h1>长清单</h1>\n  <ul>\n" + items + "\n  </ul>\n</body>\n</html>\n```\n\n完成。";
      } else if (wantsVeryBad && !isTitleReq) {
        const lines = ["flowchart TD", ...Array.from({ length: 200 }, (_, i) => (i % 5 === 2 ? `  B${i} -->|坏 Y[` : `  B${i}[第 ${i} 步] --> B${i + 1}[第 ${i + 1} 步]`))];
        reply = "图:\n\n```mermaid\n" + lines.join("\n") + "\n```\n\n完。";
      } else if (wantsBigBad && !isTitleReq) {
        const lines = ["flowchart TD", "  A0[开始] --> A1[第 1 步]", "  A1 -->|未闭合 X[", ...Array.from({ length: 150 }, (_, i) => `  A${i + 1}[第 ${i + 1} 步] --> A${i + 2}[第 ${i + 2} 步]`)];
        reply = "图:\n\n```mermaid\n" + lines.join("\n") + "\n```\n\n完。";
      } else if (/思考长答|think then long/i.test(last) && !isTitleReq) {
        // A thought, then a long answer: the thought folds itself away as the
        // answer starts, and the view is to keep following the answer.
        reply =
          "<think>\n" + Array.from({ length: 16 }, (_, i) => `第 ${i + 1} 步:先想清楚要讲什么,再决定怎么组织。`).join("\n") + "\n</think>\n\n" +
          Array.from({ length: 30 }, (_, i) => `${i + 1}. 这是回答的第 ${i + 1} 段,讲一个具体的细节,写得足够长,好让整个回答超出一屏、需要一路跟着往下滚。`).join("\n\n");
      } else if (/长代码|long code/i.test(last) && !isTitleReq) {
        // A long block, then words after it: the block is to fold to its
        // first lines as its fence closes, not when the reply ends.
        const code = Array.from({ length: 40 }, (_, i) => `    total += step(${i})  # 第 ${i + 1} 步`).join("\n");
        reply = "```python\ndef run():\n    total = 0\n" + code + "\n    return total\n```\n\n" +
          Array.from({ length: 12 }, (_, i) => `${i + 1}. 这一段解释上面代码里的第 ${i + 1} 处细节,以及为什么这样写更清楚。`).join("\n");
      } else if (/长标题网页|long title page/i.test(last) && !isTitleReq) {
        // A title too long to sit beside the page's picture.
        reply =
          "好的:\n\n```html\n<!DOCTYPE html>\n<html lang=\"zh-CN\">\n<head>\n  <meta charset=\"UTF-8\">\n  <title>这是一个超级超级超级超级超级长标题示例</title>\n  <style>\n" +
          "    body { margin: 0; height: 100vh; display: flex; align-items: center; justify-content: center; background: #f1f2f6; font-family: sans-serif; }\n" +
          "    h1 { max-width: 80%; text-align: center; color: #222; font-size: 28px; line-height: 1.5; }\n" +
          "  </style>\n</head>\n<body>\n  <h1>这是一个用于演示超长文本标题排版效果的网页，看看它怎么自动换行显示在屏幕中间。</h1>\n</body>\n</html>\n```\n\n完成。";
      } else if (wantsHeavy && !isTitleReq) {
        reply = "做好了:\n\n```html\n" + HEAVY_PAGE + "\n```\n\n直接用浏览器打开即可。";
      } else if (wantsDesign && !isTitleReq) {
        reply =
          "做好了，一个单文件页面:\n\n```html\n<!DOCTYPE html>\n<html lang=\"zh-CN\">\n<head>\n  <meta charset=\"utf-8\">\n  <title>Aurora Studio — 光的工作室</title>\n  <style>\n" +
          "    * { box-sizing: border-box; margin: 0; }\n" +
          "    body { font-family: -apple-system, 'PingFang SC', sans-serif; background: linear-gradient(135deg, #0f172a, #312e81 60%, #7c3aed); color: #f8fafc; min-height: 100vh; }\n" +
          "    nav { display: flex; justify-content: space-between; align-items: center; padding: 24px 56px; }\n" +
          "    nav b { font-size: 20px; letter-spacing: 1px; }\n" +
          "    nav a { color: #c7d2fe; margin-left: 28px; text-decoration: none; font-size: 15px; }\n" +
          "    .hero { padding: 72px 56px 40px; max-width: 760px; }\n" +
          "    .hero h1 { font-size: 56px; line-height: 1.1; }\n" +
          "    .hero p { margin-top: 18px; font-size: 18px; color: #cbd5e1; line-height: 1.6; }\n" +
          "    .cta { display: inline-block; margin-top: 28px; padding: 14px 26px; border-radius: 999px; background: #f472b6; color: #111; font-weight: 600; }\n" +
          "    .cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; padding: 24px 56px; }\n" +
          "    .card { background: rgba(255,255,255,.08); border: 1px solid rgba(255,255,255,.15); border-radius: 16px; padding: 22px; }\n" +
          "    .card h3 { font-size: 18px; } .card p { margin-top: 8px; color: #cbd5e1; font-size: 14px; line-height: 1.5; }\n" +
          "  </style>\n</head>\n<body>\n  <nav><b>AURORA</b><div><a href=\"#\">作品</a><a href=\"#\">服务</a><a href=\"#\">关于</a></div></nav>\n" +
          "  <section class=\"hero\">\n    <h1>让光成为你的<br>第一种材料</h1>\n    <p>我们为品牌设计会呼吸的数字体验:动效、排版与色彩,一起讲一个故事。</p>\n    <a class=\"cta\" href=\"#\">开始合作</a>\n  </section>\n" +
          "  <section class=\"cards\">\n    <div class=\"card\"><h3>品牌视觉</h3><p>从标志到整套视觉语言。</p></div>\n    <div class=\"card\"><h3>交互动效</h3><p>每一次点击都有回应。</p></div>\n    <div class=\"card\"><h3>网站开发</h3><p>快速、可访问、易维护。</p></div>\n  </section>\n" +
          "</body>\n</html>\n```\n\n用浏览器直接打开即可。";
        // 连不上: its fonts asked of a host that never answers (a
        // non-routable address), as Google Fonts is where it cannot be
        // reached — what kept a page's picture grey for good.
        if (/连不上|unreachable/i.test(last)) {
          reply = reply
            .replace("<style>\n", "<link href=\"http://10.255.255.1/css2?family=Inter:wght@400;600&display=swap\" rel=\"stylesheet\">\n  <style>\n    @import url('http://10.255.255.1/x?family=A:wght@3;4');\n")
            .replace("</body>", "  <script>document.querySelector('.cta').textContent = '开始合作 →';</script>\n</body>");
        }
      } else if (wantsPage && !isTitleReq) {
        reply =
          "一个单文件页面:\n\n```html\n<!DOCTYPE html>\n<html lang=\"zh\">\n<head>\n  <meta charset=\"utf-8\">\n  <style>\n" +
          "    body { margin: 0; font-family: system-ui, sans-serif; background: #111; }\n" +
          "    .card { display: grid; padding: 24px; border-radius: 12px; color: #eee; }\n" +
          "    .card:hover { transform: translateY(-2px); }\n" +
          "  </style>\n</head>\n<body>\n  <!-- 卡片列表:\n       由下面的脚本填充 -->\n  <main id=\"list\"></main>\n  <script>\n" +
          "    const items = [\"读代码\", \"写测试\", \"重构\"];\n" +
          "    const list = document.getElementById(\"list\");\n" +
          "    for (const [i, name] of items.entries()) {\n" +
          "      const el = document.createElement(\"div\");\n" +
          "      el.className = \"card\";\n" +
          "      el.textContent = `${i + 1}. ${name}`;\n" +
          "      list.appendChild(el);\n" +
          "    }\n  </script>\n</body>\n</html>\n```\n\n保存成 .html 直接打开即可。";
      }
      else if (wantsRich && !isTitleReq) {
        reply =
          "先说结论:这件事分三步。\n" +
          "- 第一步,读懂**现有结构**,别急着改;\n" +
          "- 第二步,用 `cargo test` 守住行为;\n" +
          "- 第三步,再动手重构。\n\n" +
          "---\n\n" +
          "## 对比\n\n" +
          "| 方案 | 速度 | 风险 |\n|---|---|---|\n| 原地改 | 快 | 高 |\n| 先测后改 | 稍慢 | 低 |\n\n" +
          "```rust\nfn main() {\n    println!(\"hello\");\n}\n```\n\n" +
          "面积公式:\n\n$$\nA = \\pi r^2\n$$\n\n" +
          (wantsUnclosed
            ? "```mermaid\ngraph TD\n    Start[开始：唤起] --> Arousal[兴奋期 Arousal<br/>生理/心理刺激]\n    \n" +
              "    subgraph 准备阶段 [Preparation]\n        A1[感官接触/心理预期] --> A2[分泌润滑]\n        A2 --> A3[充血扩张]\n    end\n\n" +
              "    subgraph 上升期 [Plateau Phase<br/>平台与前奏]\n        A3 --> Build[刺激强度增加]\n        Build --> B1[肌肉收缩加快]\n        B1 --> B2[心跳加速/呼吸急促]\n    end\n\n" +
              "    subgraph 高潮期 [Peak Phase<br/>峰值]\n        B2 --> Peak[收缩波峰]\n        Peak --> P1[肌肉剧烈收缩]\n        P1 --> P2[内啡肽/多巴胺释放<br/>强烈愉悦]\n    end\n\n" +
              "    subgraph 消退期 [Resolution Phase<br/>恢复]\n        P2 --> Relax[肌肉放松/心率平缓]\n        Relax --> End[平静或睡意]\n        \n" +
              "    %% 分支说明\n    Note1[个体差异<br/>并非每次都有] -.-> Start\n    Type1[刺激类型：<br/>A/B/混合] -.-> Arousal\n"
            : wantsMidBad
              ? "```mermaid\nflowchart LR\n  A[需求] --> B[设计]\n  B --> C[实现]\n  C -->|未闭合 X[\n  C --> D[测试]\n  D --> E[上线]\n  E --> F[复盘]\n"
              : wantsBigDiagram
            ? "```mermaid\nflowchart TD\n" +
              ["输入", "处理", "输出"]
                .map(
                  (g, gi) =>
                    `  subgraph S${gi}[${g}阶段]\n` +
                    Array.from({ length: 10 }, (_, i) => `    N${gi}_${i}[${g}步骤 ${i + 1}:读取配置并校验参数] --> N${gi}_${i + 1}{检查 ${i + 1} 是否通过}\n`).join("") +
                    "  end\n",
                )
                .join("") +
              "  N0_10 --> N1_0\n  N1_10 --> N2_0\n"
            : wantsMisspelt
              ? '```mermaid\nflowchart TD\n  A[调用 foo(bar)] --> B{价格 > 5?}\n  B -->|是(通过)| C[say "hi"]\n  C --> end[结束: 完成]\n'
              : "```mermaid\ngraph TD\n  A[读代码] --> B[写测试]\n  B --> C[重构]\n") +
          (wantsBadDiagram ? "  C -->|未闭合 D[\n" : "") +
          "```\n\n" +
          "***\n\n" +
          "**小结**:先测后改,稳。";
      } else if (wantsLong && !isTitleReq) {
        reply =
          "Rust 的生命周期(lifetime)是编译器用来保证**引用始终有效**的标注。它不改变值活多久,只是把引用之间的关系写清楚,让借用检查器能证明不会出现悬垂引用。\n\n" +
          "A lifetime names the span during which a borrow is valid. Most of the time the compiler infers it; you write one when a function returns a reference and the compiler cannot tell which input it came from.\n\n" +
          "常见的三种情况:\n\n" +
          "1. **省略规则能推断**——只有一个引用参数时,返回值自动沿用它的生命周期;\n" +
          "2. **多个引用参数**——需要显式写 `'a`,说明返回值借自哪一个;\n" +
          "3. **结构体持有引用**——结构体本身也要带上生命周期参数,表示它不能比所借的数据活得更久。\n\n" +
          "```rust\nfn longest<'a>(x: &'a str, y: &'a str) -> &'a str {\n    if x.len() > y.len() { x } else { y }\n}\n```\n\n" +
          "Here `'a` says the result lives no longer than the shorter of the two inputs, which is exactly what the caller can rely on. 如果确实需要一个活到程序结束的引用,用 `'static`——字符串字面量就是这样存在二进制只读段里的。";
      }
      else if (isTitleReq) {
        reply = /dataset manifest/i.test(last) ? "Summarize dataset manifest" : "读取数据集清单";
      } else if (wantsDate && dateEcho) {
        reply = `根据系统提示,当前日期时间是:${dateEcho}`;
      } else if (wantsOutside) {
        if (last.includes("<tool_result")) {
          reply = last.includes("outside-content")
            ? (outsideEn
                ? "Read the external file — **dataset manifest v3**: 3 datasets, 12,400 files, last updated 2026-06. The granted folder shows as a chip in the header; revoke it anytime."
                : "已读取外部文件:数据集清单 v3。授权目录已在顶部显示,可随时取消。")
            : (outsideEn
                ? "The user denied access to that folder — continuing with workspace files only."
                : "用户拒绝了该目录的访问,我改用工作区内的资料继续。");
        } else {
          // Words before the call, as models write them: they stay above its card.
          reply = (outsideEn ? "Let me read the manifest first.\n" : "先读一下这份清单。\n") +
            '<tool_call>{"name":"read_file","arguments":{"path":"/Users/dev/secrets/manifest.txt"}}</tool_call>';
        }
      } else if (msgs.some((m) => m.role === "user" && /让我选|ask me/i.test(m.content))) {
        // "ask me" / 让我选: the model puts a question, driving the question card.
        const en = msgs.some((m) => m.role === "user" && /ask me/i.test(m.content));
        reply = last.includes("<tool_result")
          ? (en ? "Right, going with that." : "好，就按这个来。")
          : call(
              "ask_user",
              en
                ? { question: "The parser drops comments today. What should the new version do with them?", options: ["Keep them as tokens of their own", "Drop them, as now", "Keep them only behind a flag"] }
                : { question: "现在的解析器会丢掉注释，新版本要怎么处理？", options: ["保留，单独作为一种 token", "照旧丢掉", "加一个开关，打开时才保留"] },
            );
      } else if (wantsSudo) {
        reply = last.includes("<tool_result")
          ? (last.includes("denied") || last.includes("拒绝")
              ? "用户拒绝了 sudo 命令,我改用无需管理员权限的方式。"
              : "命令已执行完成。")
          : "先装上 cowsay。\n" + call("bash", { command: "sudo apt-get install -y cowsay" });
      }
      // As both engines do with thinking on: the thought the template opened
      // goes out as a token before the prompt is read.
      const thinkOn = (args?.request as { params?: { think?: boolean } } | undefined)?.params?.think;
      const opened = thinkOn && reply.startsWith("<think>\n") ? "<think>\n" : "";
      reply = reply.slice(opened.length) + longTail;
      mockGenStop = false;
      return (async () => {
        emit({ type: "started" });
        if (opened) emit({ type: "token", text: opened });
        for (let done = 0; done <= total && !mockGenStop; done += 512) {
          emit({ type: "prefill", processed: Math.min(done, total), total });
          await new Promise((r) => setTimeout(r, fast ? 15 : 140));
        }
        const pieceRe = wantsHeavy || wantsLongPage || wantsBigBad || wantsVeryBad ? /[\s\S]{1,24}/g : wantsRich && wantsFast ? /[\s\S]{1,12}/g : wantsLong || wantsRich || wantsPage ? /[\s\S]{1,3}/g : /[\s\S]{1,6}/g;
        // Skip, as the engines take it: the thought is closed where it
        // stands and the reply goes on with its answer.
        let skipTo = -1;
        mockSkipThink = false;
        for (const m of reply.matchAll(pieceRe)) {
          const piece = m[0];
          // Told to stop, it stops, as the engines do.
          if (mockGenStop) break;
          // `__mockPause` holds the stream mid-reply, to look at a frame of it.
          while ((globalThis as { __mockPause?: boolean }).__mockPause) await new Promise((r) => setTimeout(r, 50));
          if (m.index! < skipTo) continue;
          if (mockSkipThink) {
            mockSkipThink = false;
            const sofar = opened + reply.slice(0, m.index);
            const close = reply.indexOf("</think>", m.index);
            if (close !== -1 && sofar.lastIndexOf("<think>") > sofar.lastIndexOf("</think>")) {
              emit({ type: "token", text: (sofar.endsWith("\n") ? "" : "\n") + "</think>\n\n" });
              skipTo = close + "</think>".length;
              while (reply[skipTo] === "\n") skipTo++;
              continue;
            }
          }
          emit({ type: "token", text: piece });
          await new Promise((r) => setTimeout(r, wantsHeavy || wantsLongPage || wantsBigBad || wantsVeryBad || (wantsRich && wantsFast) ? 16 : wantsLong || wantsRich || wantsPage ? 28 : 30));
        }
        emit({
          type: "done",
          stats: { promptTokens: total, completionTokens: 64, tokensPerSecond: 42.5, stopReason: mockGenStop ? "cancelled" : "eos" },
        });
      })();
    }

    // ---- misc ----
    case "set_tray_language":
    case "open_data_dir":
    case "open_models_dir":
    case "open_external":
    case "browser_set_headless":
      return null;
    case "cancel_generation":
      mockGenStop = true;
      return null;
    case "skip_thinking":
      mockSkipThink = true;
      return null;
    // A download that takes ~14s, streaming progress, so the store's and the
    // setup cards' downloads — and taking them to the background — can be
    // driven in the preview. cancel_download stops it as the backend does.
    case "download_model":
    case "download_mlx_repo": {
      const ch = args?.onProgress as { onmessage?: (ev: unknown) => void } | undefined;
      const name = String(args?.filename ?? String(args?.repo ?? "").split("/").pop() ?? "");
      const key = String(args?.key ?? name);
      const total = 2_400_000_000;
      MOCK_DL_CANCEL.delete(key);
      return (async () => {
        for (let i = 1; i <= 70; i++) {
          await new Promise((r) => setTimeout(r, 200));
          if (MOCK_DL_CANCEL.has(key)) {
            MOCK_DL_CANCEL.delete(key);
            throw "DOWNLOAD_CANCELLED";
          }
          ch?.onmessage?.({ type: "progress", downloaded: Math.round((total * i) / 70), total });
        }
        const path = `/Users/demo/Models/${name}`;
        ch?.onmessage?.({ type: "done", path });
        return cmd === "download_mlx_repo" ? path : null;
      })();
    }
    case "cancel_download":
      MOCK_DL_CANCEL.add(String(args?.key ?? ""));
      return null;
    case "agent_dl_list":
    case "agent_dl_reap":
      return [];
    // Browser preview approximation of the native webview zoom.
    case "set_ui_zoom": {
      const f = Number(args?.factor ?? 1);
      (document.body.style as CSSStyleDeclaration & { zoom: string }).zoom = f === 1 ? "" : String(f);
      return null;
    }
    // 0.4s of silence so the Settings voice preview is testable in the browser.
    case "synthesize": {
      const silence = new Uint8Array(4 * 9600);
      let bin = "";
      for (let i = 0; i < silence.length; i += 8192) {
        bin += String.fromCharCode(...silence.subarray(i, i + 8192));
      }
      return { audio: btoa(bin), sampleRate: 24000 };
    }

    case "hf_author_avatar": {
      const av: Record<string, string> = {
        Qwen: "https://cdn-avatars.huggingface.co/v1/production/uploads/6215ca5692c0ecfba9186921/hrRM50-6XcdWgg2AKpENG.jpeg",
        google: "https://cdn-avatars.huggingface.co/v1/production/uploads/5dd96eb166059660ed1ee413/WtA3YYitedOr9n02eHfJe.png",
        "mlx-community": "https://cdn-avatars.huggingface.co/v1/production/uploads/623c830997ddced06d78699b/3qTjC7d3YFCJTwpxd2noq.png",
      };
      return av[(args?.author as string) ?? ""] ?? null;
    }
    case "hf_search":
      if (args?.task === "music") {
        const day = 864e5;
        return { hits: [
          { id: "audio-cpp/Yue2-3B-GGUF", name: "Yue2-3B-GGUF", author: "audio-cpp", downloads: 18420, likes: 212, updatedAt: new Date(Date.now() - 6 * day).toISOString(), vision: false, music: true, paramsB: 3 },
          { id: "audio-cpp/MiniMax-Music3-GGUF", name: "MiniMax-Music3-GGUF", author: "audio-cpp", downloads: 9310, likes: 164, updatedAt: new Date(Date.now() - 3 * day).toISOString(), vision: false, music: true, paramsB: null },
          { id: "audio-cpp/audio.cpp-gguf/ACE-Step1.5-GGUF", name: "ACE-Step1.5-GGUF", author: "audio-cpp", downloads: 0, likes: 0, updatedAt: "", vision: false, music: true, paramsB: null },
          { id: "audio-cpp/audio.cpp-gguf/Stable-Audio-3-Small-Music-GGUF", name: "Stable-Audio-3-Small-Music-GGUF", author: "audio-cpp", downloads: 0, likes: 0, updatedAt: "", vision: false, music: true, paramsB: null },
        ] };
      }
      return { hits: [
        { id: "Qwen/Qwen3-4B-GGUF", name: "Qwen3-4B-GGUF", author: "Qwen", downloads: 2512124, likes: 2710, updatedAt: new Date(Date.now() - 38 * 864e5).toISOString(), vision: false, paramsB: 4 },
        { id: "google/gemma-4-12b-qat-GGUF", name: "gemma-4-12b-qat-GGUF", author: "google", downloads: 901906, likes: 1074, updatedAt: new Date(Date.now() - 40 * 864e5).toISOString(), vision: true, paramsB: 12 },
        { id: "mlx-community/Qwen3.5-2B-4bit", name: "Qwen3.5-2B-4bit", author: "mlx-community", downloads: 315434, likes: 101, updatedAt: new Date(Date.now() - 5 * 864e5).toISOString(), vision: true, paramsB: 2 },
      ] };
    case "hf_model_detail":
      if (/yue2|minimax-music|audio\.cpp-gguf/i.test(String(args?.repo ?? ""))) {
        const repo = String(args?.repo);
        return {
          id: repo,
          format: "gguf",
          vision: false,
          paramsB: 3.4,
          arch: "yue2",
          quants: [
            { label: "Q4_0", size: 2.03 * 2 ** 30, files: ["yue2-3b-q4_0.gguf"], extra: 270 * 2 ** 20 },
            { label: "Q8_0", size: 3.62 * 2 ** 30, files: ["yue2-3b-q8_0.gguf"], extra: 270 * 2 ** 20 },
            { label: "F16", size: 6.81 * 2 ** 30, files: ["yue2-3b-f16.gguf"], extra: 270 * 2 ** 20 },
          ],
          mmproj: null,
          mmprojSize: 0,
          readme: "# YuE2 3B — GGUF\n\nYuE2 for audio.cpp: lyrics to a full song, vocals and accompaniment together. The main model, its VAE and the `sidecars/` folder go side by side.",
          totalRamMb: 49152,
          music: true,
          musicFamily: "YuE2",
          repo: "audio-cpp/Yue2-3B-GGUF",
        };
      }
      return {
        id: (args?.repo as string) ?? "Qwen/Qwen3-4B-GGUF",
        format: "gguf",
        vision: true,
        paramsB: 12,
        arch: "gemma4",
        quants: [
          { label: "Q4_0", size: 7.15 * 2 ** 30, files: ["gemma-4-12b-qat-Q4_0.gguf"] },
          { label: "Q8_0", size: 12.8 * 2 ** 30, files: ["gemma-4-12b-qat-Q8_0.gguf"] },
        ],
        mmproj: "mmproj-F16.gguf",
        mmprojSize: 812 * 2 ** 20,
        readme: DEMO_README === "rich" ? RICH_README : '<p align="center"> <img src="assets/banner.png" alt="banner" width="100%"/> </p>\n\n# Gemma 4 12B QAT\n\n<b>V2.0 is available</b> — Gemma 4 12B QAT is the <em>Quantization-Aware Training</em> version of Gemma 4 12B. It aims to keep quality close to bfloat16 while using much less memory.\n\n- Text and image input\n- 128K context\n\n<details><summary>Benchmarks</summary>MMLU 78.3 · GSM8K 91.2</details>\n\n![chart](./assets/chart.png)',
        totalRamMb: 49152,
      };

    default:
      console.warn(`[devMock] unhandled command: ${cmd}`, args);
      return null;
  }
}

/** The report a research, or the knowledge base, comes to in the preview. */
function mockReport(zh: boolean, kb: boolean): string {
  if (kb)
    return zh
      ? "# 离线优先的产品，两套引擎，一个索引\n\n## 整体概览\n\n知识库由两份文档组成：产品需求定下离线优先的边界，架构笔记说明它怎么落地 [1][2]。\n\n## 关键要点\n\n- **断网可用**：每项功能都不依赖网络，导入、引用、报告都在本机完成 [1]。\n- **两套引擎一个协议**：上层不需要知道模型由谁在跑 [2]。\n- **向量与关键词并存**：两种排序合并后再取片段 [2]。\n\n## 文件之间的关联\n\n需求里的“逐文件引用”，对应架构中索引按文件保存片段的做法 [1][2]。\n\n## 结论\n\n两份文档互相印证，暂无冲突之处。"
      : "# An offline-first product on two engines and one index\n\n## Overview\n\nThe knowledge base holds two documents: the requirements draw the line at offline first, and the architecture notes say how it is met [1][2].\n\n## Key points\n\n- **Works with the network off**: importing, citing and reporting all happen on the machine [1].\n- **Two engines, one protocol**: nothing above them knows which one runs a model [2].\n- **Vectors and words side by side**: the two rankings are merged before a passage is taken [2].\n\n## How the files relate\n\nThe citations per file asked for in the requirements rest on an index that keeps its passages by file [1][2].\n\n## Conclusion\n\nThe two agree, and nothing in them is at odds.";
  return zh
    ? "# 固态电池离量产还有多远\n\n全固态电池已走出实验室，进入小批量试产。真正的分水岭在 2027 年前后：届时能否把良率和成本压到可以装车的水平 [1][3]。\n\n## 现在走到哪一步\n\n半固态方案已经装车，全固态仍以样品和试产线为主 [2]。三条技术路线的进度并不一致：\n\n| 路线 | 优势 | 主要难点 | 进度 |\n|---|---|---|---|\n| 硫化物 | 离子电导率高 | 对空气敏感、界面阻抗 | 试产 |\n| 氧化物 | 稳定、耐高温 | 脆、难以成型 | 半固态已装车 |\n| 聚合物 | 易加工 | 室温电导率低 | 小规模应用 |\n\n## 卡在哪里\n\n- **界面**：固体与固体之间贴合不紧，充放电几百次后阻抗明显上升 [4]。\n- **成本**：目前每千瓦时的成本是液态电池的数倍，主要来自电解质和干燥环境 [3]。\n- **良率**：试产线的良率还不足以支撑大规模装车 [5]。\n\n## 时间表\n\n多家厂商把小批量装车定在 2027 年，规模化则普遍指向 2030 年之后 [1][5]。这些日期来自厂商自己的说法，历史上多次推迟。\n\n## 结论\n\n近两年能买到的“固态”大多是半固态。如果现在就要换车，没有必要为它等待。"
    : "# How far solid-state batteries are from mass production\n\nAll-solid-state cells have left the lab for pilot lines. The turning point comes around 2027, when yield and cost either reach what a car needs or do not [1][3].\n\n## Where things stand\n\nSemi-solid packs are already in cars, while all-solid cells are still samples and pilot runs [2]. The three routes are not at the same point:\n\n| Route | Strength | Main difficulty | Stage |\n|---|---|---|---|\n| Sulfide | High conductivity | Air-sensitive, interface resistance | Pilot line |\n| Oxide | Stable, takes heat | Brittle, hard to form | Semi-solid in cars |\n| Polymer | Easy to process | Low conductivity when cool | Small scale |\n\n## What holds it back\n\n- **The interface**: solid against solid does not stay in contact, and resistance climbs after a few hundred cycles [4].\n- **Cost**: several times a liquid cell per kWh, most of it in the electrolyte and the dry rooms [3].\n- **Yield**: pilot lines do not yet turn out enough good cells for a car programme [5].\n\n## The timetable\n\nSeveral makers put small series in cars in 2027 and volume after 2030 [1][5]. The dates are the makers' own, and have slipped before.\n\n## Conclusion\n\nWhat is sold as solid-state in the next two years is mostly semi-solid. For a car needed now, it is no reason to wait.";
}

export function installDevMock() {
  // plugin-os `platform()` reads an injected global; fake macOS.
  (window as unknown as Record<string, unknown>).__TAURI_OS_PLUGIN_INTERNALS__ =
    OS === "windows"
      ? { platform: "windows", os_type: "windows", family: "windows", version: "10.0.26100", arch: "x86_64", exe_extension: "exe", eol: "\r\n" }
      : { platform: "macos", os_type: "macos", family: "unix", version: "15.0", arch: "aarch64", exe_extension: "", eol: "\n" };
  mockWindows("main");
  mockIPC((cmd, args) => {
    // Tauri plugins arrive as "plugin:name|method".
    if (cmd.startsWith("plugin:")) {
      if (cmd === "plugin:os|platform") return OS;
      if (cmd === "plugin:dialog|save") return handle(cmd, args as Record<string, unknown> | undefined);
      return null;
    }
    return handle(cmd, args as Record<string, unknown> | undefined);
  }, { shouldMockEvents: true });
  // getCurrentWebview() wants webview metadata that mockWindows doesn't set.
  const internals = (window as unknown as Record<string, any>).__TAURI_INTERNALS__;
  if (internals?.metadata) {
    internals.metadata.currentWebview ??= { label: "main" };
    internals.metadata.webviews ??= [{ label: "main" }];
  }
  // The music player reads pieces through convertFileSrc; a mock piece plays
  // a generated stand-in.
  if (internals) {
    internals.convertFileSrc = (path: string, protocol = "asset") =>
      path.startsWith("/mock/music/") ? mockWavUrl(path) : `${protocol}://localhost${encodeURI(path)}`;
  }
  console.info("[devMock] Tauri IPC mocked — browser preview mode");
}
