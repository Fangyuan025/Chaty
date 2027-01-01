<div align="center">

**English** · [简体中文](README.zh-CN.md) · [Português (BR)](README.pt-BR.md)

<img src="icon.png" width="84" height="84" alt="Chaty" />

# Chaty

**The models on your disk, put to work.**

Chat, a coding agent, image and music studios, answers from your own documents, and a voice to talk to —<br />
on open models running entirely on your own Mac or PC. No account, no cloud, no telemetry.

[![Release](https://img.shields.io/github/v/release/Fangyuan025/Chaty?label=release&color=3a3a3a)](../../releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Fangyuan025/Chaty/total?color=3a3a3a&cacheSeconds=3600)](../../releases)
[![CI](https://img.shields.io/github/actions/workflow/status/Fangyuan025/Chaty/ci.yml?branch=main&label=CI)](../../actions)
[![License: MIT](https://img.shields.io/badge/license-MIT-3a3a3a)](LICENSE)

[**Download**](../../releases/latest) · [**Website**](https://chaty.ca) · [**Docs**](https://chaty.ca/docs.html) · [**Changelog**](CHANGELOG.md)

<sub>macOS (Apple Silicon) · Windows 10/11 · Linux (AppImage) — GGUF on llama.cpp, MLX natively on Apple Silicon, text-to-image on stable-diffusion.cpp, text-to-music on audio.cpp</sub>

<br />

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/shot-code-light.jpg" />
  <img src="docs/screenshots/shot-code.jpg" width="900" alt="Chaty's Code mode: the agent saying what it is doing between folded tool calls, one group opened on a real diff, and the files the turn changed" />
</picture>

<sub>Code mode: the agent found the upstream fix, patched the parser, added a test and ran the suite — on a model running on the same laptop.</sub>

</div>

---

## Why Chaty

- **One app, six jobs.** Chat, a coding agent, an image studio, a music studio, answers from your own documents, and a voice to talk to — on the same local models, in one window. No server to run, no port, no API key.
- **Built for the model that fits on your laptop.** Tool calls in the format each model was trained on, edits checked against the file while they're still being written, slips caught at the step they happen — so a small model finishes real work. [How it's done →](#built-around-what-small-models-get-wrong)
- **GGUF and MLX, both native.** llama.cpp on Metal or Vulkan on every platform, MLX on Apple Silicon, and a model store that searches Hugging Face and tells you which files fit in your memory.
- **Yours, completely.** Models, chats, documents, pictures and music live in a folder on your disk. No account, no telemetry — delete the folder and it's gone.

## Contents

[Chat](#chat) · [Code](#code) · [Image](#image) · [Music](#music) · [Documents and research](#documents-and-research) · [Voice](#voice) · [Built for small models](#built-around-what-small-models-get-wrong) · [Models](#models) · [Privacy](#privacy) · [Install](#install) · [Build](#build) · [Architecture](#architecture)

## Chat

A chat that shows its work. Reasoning streams into a panel you can fold away; on models with an effort ladder — Qwen4's low · high · xhigh, Qwen3.8's low · medium · xhigh, Muse-Glimmer's four rungs, K2 Horizon's — you choose how hard it thinks, message by message.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/shot-chat-light.jpg" />
  <img src="docs/screenshots/shot-chat.jpg" width="860" alt="A chat answer with highlighted Rust code, a table and a KaTeX formula" />
</picture>

- **Rendered as it streams** — highlighted code, tables, KaTeX, Mermaid, and HTML you can run in place. Blocks render one by one, so a fast model doesn't make the window stutter.
- **What's on, at a glance** — the message box itself shows what the next message will use: how hard the model thinks, picked right there, and web search or the knowledge base, each one click from off.
- **Pictures in** — any vision model: a GGUF with its projector, or an MLX build.
- **Canvas** — ask for a page and watch it build in a live preview beside its source; to change it, say what you want, read the plan in a few lines, and say yes. Every version stays a click away.
- **Web search without a key**, full-text search across your history, and export to Markdown, JSON, a web page or PDF.
- **Every answer kept** — regenerate or edit a question and the earlier version stays, ‹ 1 / 2 › to turn between them. Switch to another app and a notification says when a reply, a Code turn, a picture or a download is done — click it to go back there. Click a chat's title for an outline of what you said in it, and search the settings from ⌘K.
- **Your way** — follows your system's light or dark; warm or cool dark, paper or cream light, four code themes, one text size for chat and code, keyboard shortcuts, English · 简体中文 · Português.

## Code

A coding agent for the model you can actually run. Switch to **Code**, open a folder, describe the task. The agent reads, searches, edits and runs commands in your project and tells you what it is doing as it goes — its tool calls fold into a line each, opened to show every step and every edit as a real diff — and ends the turn with a card listing every file it changed, each one undoable.

- **You stay in charge** — a live task plan and five permission modes: by default routine work goes ahead and anything hard to take back — deleting, pushing, publishing — waits for you; or have it plan first, ask before every change, or let it all run. File access is confined to the workspace; on macOS its shell runs in the system sandbox.
- **Commands that keep running** — dev servers and watchers move to the background; a command that asks a question (`[y/N]`, `Password:`, a REPL, a scaffolder's menu) gets a terminal to answer in.
- **It remembers** — project memory in plain Markdown; it can search its own past sessions, and you can @-mention one to bring it in.
- **Tools you add** — MCP servers (with a curated, live-tested list), skills written as Markdown, and a browser it can drive.
- **In other apps too** — the same agent runs in [T3 Code](https://github.com/pingdotgg/t3code) and other apps that speak the [Agent Client Protocol](https://agentclientprotocol.com), on the models you have in Chaty: add `chaty-headless acp` as a local command (on macOS it is in the app: `/Applications/Chaty.app/Contents/MacOS/chaty-headless`; for Windows and Linux, unpack `chaty-agent-*` from the [latest release](https://github.com/Fangyuan025/Chaty/releases/latest)).
- **Nothing done on red** — a turn ends at a gate: whatever changed since the last passing run is verified first.

**Measured.** One local model for every row — Qwen3.5-35B-A3B (MoE, ~3 B active), mxfp8 on MLX, reasoning off, one machine:

| SWE-bench Verified, 45-task macOS-validated subset | Resolved |
| --- | --- |
| **Chaty agent** (v1.9, 16K context) | **15/45 (33 %)** |
| qwen-code 0.20 — the model family's own CLI (needs 32K) | 12/45 (27 %) |
| pi 0.81 — minimal 4-tool agent | 10/45 (22 %) |
| opencode 1.18 | 7/45 (16 %) |
| bare bash agent — single-tool ablation | 6/45 (13 %) |

A subset on a macOS harness, so not comparable with leaderboard numbers; the method, configs and caveats are in [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Image

Load a text-to-image model and the whole app becomes an image studio: sessions that read like conversations, a live preview while it draws, and each model's recommended settings filled in.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/plate-diner.jpg" alt="A neon sign reading LATE NIGHT DINER on a rainy street corner" /></td>
<td width="50%"><img src="docs/screenshots/plate-shokudo.jpg" alt="A red neon sign reading 深夜食堂 on a rainy street at night" /></td>
</tr>
<tr>
<td><sub>“A neon sign that reads LATE NIGHT DINER on a rainy street corner…” — Z-Image Turbo, Q4_K_M, 1024², 8 steps, 2 min 51 s</sub></td>
<td><sub>“雨夜街角的霓虹灯招牌，写着「深夜食堂」…” — Qwen-Image 2.1, Q4_K_M, 1024², 20 steps, 16 min 10 s</sub></td>
</tr>
</table>

<sub>Straight out of Chaty, unedited, on an Apple M4 Pro with 48 GB.</sub>

- **The families that matter** — Qwen-Image 2.1 and its Turbo, Z-Image, FLUX.3 Image Klein, FLUX.2, FIBO 2.0, MiniMax-H3-Image, Krea 2, MOSS-Image, ERNIE-Image, FLUX.1, Chroma, Stable Diffusion, and more.
- **The other files, found** — a text-to-image GGUF is only the denoiser; downloaded from the store, it comes with its VAE and text encoder, and one you already have finds them beside it or downloads the missing ones in one click.
- **Keep going from a picture** — start the next round from any image; models that edit take it as a reference and change only what you ask.
- **Saved with its recipe** — PNGs carry the prompt and settings inside, filed by date.

It runs on [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) in a helper process — Metal on a Mac, Vulkan on Windows and Linux — so a driver crash ends the helper, not the app. On a Mac, MLX image models ([mflux](https://github.com/filipstrand/mflux)'s folders of Z-Image, Qwen-Image and FLUX.1) run on the MLX engine instead, faster still: Z-Image Turbo draws the same prompt in 1 min 45 s, Qwen-Image 2.1 in 9 min 0 s.

## Music

Load a text-to-music model and the whole app becomes a music studio, the way an image model makes it an image studio: sessions that read like conversations, each family's recommended settings filled in, and a percentage that follows the piece through its stages — writing the score, composing, rendering, decoding.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/shot-music-light.jpg" />
  <img src="docs/screenshots/shot-music.jpg" width="860" alt="Chaty's music studio: a YuE2 song, its style and lyrics as the request and the piece as a waveform to play" />
</picture>

<sub>A YuE2 song — the style and lyrics as your turn, the piece as a waveform to play, seek and select.</sub>

- **The families audio.cpp runs** — YuE2 (lyrics to a whole song, voice and band together), MiniMax Music 3, ACE-Step 1.5, HeartMuLa, Stable Audio 3, Magenta RealTime 2 and MiDashengLM-Gen, as [audio.cpp](https://github.com/0xShug0/audio.cpp)'s GGUF packages. Chaty finds a package's other files beside the model — a VAE, configs, a tokenizer, the parts of a multi-file model — or downloads the missing ones in one click.
- **Your lyrics, or none** — write lyrics with section tags, leave them to the model, or ask for an instrumental; the style is a few words of description.
- **Keep going from a piece** — each family's own edits of an earlier round: YuE2 rearranges a piece on its own melody or continues it from any second, ACE-Step repaints a stretch or covers it in a new style, Stable Audio makes a variation or fills a stretch in again.
- **Every setting, the recommended one first** — the common ones on the composer, the rest in Settings, each with its way back to the recommendation.

It runs in a helper process of its own, `chaty-audio` — Metal on a Mac, Vulkan on Windows and Linux — and stopping a piece ends the helper, which hands back every byte of the model at once. On an M4 Pro, YuE2 writes and sings a 30-second verse and chorus in 33 s, ACE-Step 1.5 turbo makes 10 s in 13 s, and Stable Audio 3 Small makes 20 s in 1.2 s.

## Documents and research

Drop in PDFs, Word files, slides, spreadsheets, Markdown or code. Chaty indexes them on your machine, retrieves by meaning and by keyword, and cites the passage behind each claim — or says plainly when your documents don't cover the question.

- **Scans, read page by page** by a vision model; charts inside documents can be described so they're searchable too.
- **Deep Research** — the topic taken apart into questions, searched in several rounds and written up as a report that cites only what it used. Every report is kept, can be asked about, and exports to PDF or Markdown.
- **A two-host podcast** from a knowledge base, saved as WAV.

## Voice

Live mode is a hands-free conversation: Whisper listens, the model answers, and a local voice reads the reply back sentence by sentence — in English or Chinese. Speech runs on the CPU, so it never competes with the model for GPU memory. Silence sends your turn; interrupt a reply and it's your turn at once, the model remembering what it said up to there. Any answer can be read aloud.

<img src="docs/screenshots/shot-live.jpg" width="860" alt="Chaty's Live mode: the reply as a caption over a soft band of light, with the buttons to interrupt it and to end" />

## Built around what small models get wrong

A frontier model can hold a workflow together on its own. A model that fits on your laptop often can't: it repeats the call it just made, sends an empty argument, retypes the line it means to change slightly wrong, and calls the job done without running it. Chaty is engineered for that model.

| | |
|---|---|
| **Its own dialect** | Tool calls are taught and read in the format each model was trained on — XML, JSON, Gemma, LFM, K2, GLM, MiniCPM, GigaChat — taken from its chat template, not assumed. |
| **Edits that land** | An edit is checked against the file while it's still being written. A retyped line with the wrong spaces, escapes or line numbers still lands when exactly one place fits. |
| **Slips caught at the step** | Repeated calls, empty arguments and plans left unexecuted are noticed where they happen, with a correction that shows the model what it wrote. |
| **Nothing done on red** | Changes since the last passing run are verified before a turn may end. |
| **A cache that carries over** | Each turn's prompt is an append to the last, so the model's cache is reused instead of read again from the top — and a conversation you leave keeps its own, through another model and a restart, so going back to it, regenerating an answer or editing a question doesn't read it all again either. |
| **One app** | No server, no port, no API key, no config file. |

## Models

Any GGUF runs on llama.cpp (Metal, or Vulkan on NVIDIA, AMD and Intel); on Apple Silicon, MLX folders run natively too. Search and download from Hugging Face inside the app — or point Chaty at a folder you already have. These families get their templates, reasoning controls and tool-call formats wired in:

| Family | What's wired in |
|---|---|
| Qwen 3 · 3.5 · 3.6 · 3.8 | Thinking on or off; Qwen3.8's effort ladder; vision where the model has it |
| Qwen4 | Its three rungs of thinking and its tool calls on both engines, vision on llama.cpp, and a context sized to what the GPU holds — on llama.cpp its n-gram table stays on the CPU |
| Gemma 3 · 4 | Vision; Gemma 4's own tool-call format and reasoning |
| K2 Horizon · MoVA | Its effort ladder and `<ifm\|arg_key>` tool calls, on both engines |
| GLM-4.5 · 4.6 · 4.7 | Its `<tool_call>name<arg_key>…` tool calls |
| Llama 3 · Muse-Glimmer | Vision, and Muse-Glimmer's four-rung effort ladder |
| LFM3 · LFM3-VL | Thinking on or off; vision on LFM3-VL |
| MiniCPM5 · LFM 2.5 | Each family's own tool-call format |
| Inkling 2 · 2 Mini | Its effort ladder, its own tool-call blocks and vision, on both engines |
| SenseNova Loop | Thinking on or off, tool calls and vision |
| GigaChat 4 | Reasoning on or off and its own tool calls, on both engines |
| Ternary Bonsai 2.5 | A 27B model in 8 GB, with thinking, tool calls and vision, on both engines |
| Aion 1.0 Instruct | Its tool calls, on both engines |
| Raon-1 mini | Its five rungs of thinking, low to max, steered inside the engine |
| Olala v1.0 mini | Its effort ladder and its own tool-call channel |
| Spark-X2.6 · flint | Thinking on or off and `arg_key` tool calls, on both engines |
| Raon-1 · Dory · Maxwell-V1 | Architectures llama.cpp has not merged yet, carried in Chaty's engine; Dory on MLX too |
| Unlimited-OCR-2 | Reads a picture of a page back as its text |
| [Chaty · Qwen3.5-4B design](https://huggingface.co/stevenpr/chaty-qwen3.5-4b-design-GGUF) | Our own fine-tune for single-file web pages — one click at first launch |

A community fine-tune whose chat template differs from llama.cpp's built-in guess is run with its own template, as transformers would run it. Text-to-image and text-to-music models load from the same place; their families are listed under [Image](#image) and [Music](#music).

The engines don't wait for a Chaty release. **Settings → Runtimes** moves llama.cpp, stable-diffusion.cpp, audio.cpp and MLX to a build of their newest upstream — at a click, or by itself if you turn that on — so a new architecture can run as soon as its engine has it. Each one is checked and started once before it's used, and if it won't start, the bundled engine takes over.

## Privacy

Models, conversations, documents, pictures and music live in a folder on your disk. There's no account and no server of ours to trust — delete the folder, and it's gone.

The network is used only for: **web search and Deep Research** when you turn them on; **downloads you start** (models, voices, embedding files); and **one update check** — a request to GitHub for the latest release, a few seconds after launch. Details in [Privacy & data](https://chaty.ca/docs.html#privacy).

## Install

Download from the [latest release](../../releases/latest):

| Platform | File | Notes |
|---|---|---|
| macOS (Apple Silicon) | `Chaty_*_aarch64.dmg` | Metal and MLX. Signed and notarized by Apple |
| Windows 10 / 11 (x64) | `Chaty_*_x64-setup.exe` | Vulkan. Per-user installer, no admin needed |
| Linux (x86-64) | `Chaty_*_amd64.AppImage` | Vulkan. Beta — `chmod +x`, then run it |

**macOS first launch.** Chaty is signed with a Developer ID and notarized by Apple. Drag it to Applications and open it; macOS asks once whether to open an app downloaded from the internet.

Small quantized language models run in 8 GB of memory; text-to-image models want 16 GB or more. Chaty sizes GPU offload to your memory and refuses a model that can't fit rather than freezing the machine. New to it? [Getting started](https://chaty.ca/docs.html#getting-started).

## Build

Full details in **[BUILD.md](BUILD.md)**.

```bash
# macOS (Apple Silicon)
npm install
npm run tauri dev      # dev (Metal)
npm run tauri build    # → .app + .dmg
```

```powershell
# Windows
npm install
.\dev.ps1                            # dev
npm run tauri build -- --no-bundle   # release exe → compile the Inno installer
```

```bash
# Linux — WebKitGTK and Vulkan SDK packages are listed in BUILD.md
npm install
npm run tauri dev
npm run tauri build -- --bundles appimage
```

The MLX, image and music engines are separate helpers — `scripts/build-mlx-sidecar.sh`, `scripts/build-sd-sidecar.{sh,ps1}` and `scripts/build-audio-sidecar.{sh,ps1}`. Releases come from CI: bump with `scripts/bump-version.sh x.y.z`, push a `vx.y.z` tag, and GitHub Actions builds all three platforms onto one release.

## Architecture

| Layer | Stack |
|---|---|
| Shell | Tauri 2 — tray, global shortcut, single instance |
| Interface | React 19 · Vite · react-markdown · KaTeX · Mermaid |
| Language models | llama.cpp (Metal / Vulkan) in the `chaty-llama` helper, through `llama-cpp-2` · MLX through `mlx-swift-lm` in the `chaty-mlx` helper on Apple Silicon · chat templates rendered with minijinja where a model's own differs |
| Image models | stable-diffusion.cpp in the `chaty-sd` helper · MLX image models (mflux saves) in the `chaty-mlx` helper on Apple Silicon |
| Music models | audio.cpp in the `chaty-audio` helper — YuE2, MiniMax Music 3, ACE-Step 1.5, HeartMuLa, Stable Audio 3, Magenta RealTime 2, MiDashengLM-Gen |
| Agent in other apps | The same loop in QuickJS (`rquickjs`), over the Agent Client Protocol: `chaty-headless acp`, a process per thread and one engine host for them all |
| Voice | `sherpa-rs` (ONNX Runtime, CPU) — Whisper, Kokoro-82M, and a VITS Chinese voice |
| Knowledge base | bge-m3 embeddings + BM25 · hybrid RRF / MMR retrieval · SQLite vector store |
| Storage | SQLite — conversations, sessions, full-text search |
| Engine updates | Each engine's newest upstream built daily into the release's helpers · a signed (Ed25519) list · SHA-256 and a first start checked before use |

## Contributing

Bug reports are welcome — attaching the error log (**Settings → Data → Open error log**) usually turns days of guessing into minutes. See [Contributing](https://chaty.ca/docs.html#contributing) and the [developer guide](https://chaty.ca/docs.html#developers) for building, testing and the benchmarks.

If Chaty is useful to you, a star helps other people find it.

## License

MIT — see [LICENSE](LICENSE). Built on [llama.cpp](https://github.com/ggml-org/llama.cpp), [MLX](https://github.com/ml-explore/mlx-swift), [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp), [audio.cpp](https://github.com/0xShug0/audio.cpp), [Tauri](https://tauri.app) and [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx).
