<div align="center">

[English](README.md) · [简体中文](README.zh-CN.md) · **Português (BR)**

<img src="icon.png" width="84" height="84" alt="Chaty" />

# Chaty

**Os modelos no seu disco, trabalhando de verdade.**

Chat, um agente de programação, estúdios de imagem e de música, respostas a partir dos seus próprios documentos e uma voz para conversar —<br />
com modelos abertos rodando inteiramente no seu Mac ou PC. Sem conta, sem nuvem, sem telemetria.

[![Release](https://img.shields.io/github/v/release/Fangyuan025/Chaty?label=release&color=3a3a3a)](../../releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Fangyuan025/Chaty/total?color=3a3a3a&cacheSeconds=3600)](../../releases)
[![CI](https://img.shields.io/github/actions/workflow/status/Fangyuan025/Chaty/ci.yml?branch=main&label=CI)](../../actions)
[![License: MIT](https://img.shields.io/badge/license-MIT-3a3a3a)](LICENSE)

[**Baixar**](../../releases/latest) · [**Site**](https://chaty.ca) · [**Documentação**](https://chaty.ca/docs.html) · [**Changelog**](CHANGELOG.md)

<sub>macOS (Apple Silicon) · Windows 10/11 · Linux (AppImage) — GGUF no llama.cpp, MLX nativo no Apple Silicon, texto para imagem no stable-diffusion.cpp, texto para música no audio.cpp</sub>

<br />

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/shot-code-light.jpg" />
  <img src="docs/screenshots/shot-code.jpg" width="900" alt="Modo Code do Chaty: o agente diz o que está fazendo entre as chamadas de ferramenta recolhidas, um grupo aberto num diff real e os arquivos que a rodada alterou" />
</picture>

<sub>Modo Code: o agente encontrou a correção no projeto original, corrigiu o parser, adicionou um teste e rodou a suíte — com um modelo rodando no mesmo notebook.</sub>

</div>

---

## Por que o Chaty

- **Um app, seis trabalhos.** Chat, um agente de programação, um estúdio de imagens, um estúdio de música, respostas a partir dos seus próprios documentos e uma voz para conversar — com os mesmos modelos locais, numa só janela. Sem servidor para rodar, sem porta, sem chave de API.
- **Feito para o modelo que cabe no seu notebook.** Chamadas de ferramenta no formato em que cada modelo foi treinado, edições conferidas com o arquivo enquanto ainda estão sendo escritas, deslizes pegos no passo em que acontecem — para que um modelo pequeno termine trabalho de verdade. [Como →](#feito-para-o-que-modelos-pequenos-erram)
- **GGUF e MLX, ambos nativos.** llama.cpp em Metal ou Vulkan em todas as plataformas, MLX no Apple Silicon, e uma loja de modelos que busca no Hugging Face e diz quais arquivos cabem na sua memória.
- **Totalmente seu.** Modelos, conversas, documentos, imagens e músicas ficam numa pasta no seu disco. Sem conta, sem telemetria — apague a pasta e não sobra nada.

## Conteúdo

[Chat](#chat) · [Code](#code) · [Imagem](#imagem) · [Música](#música) · [Documentos e pesquisa](#documentos-e-pesquisa) · [Voz](#voz) · [Feito para modelos pequenos](#feito-para-o-que-modelos-pequenos-erram) · [Modelos](#modelos) · [Privacidade](#privacidade) · [Instalação](#instalação) · [Compilação](#compilação) · [Arquitetura](#arquitetura)

## Chat

Um chat que mostra o raciocínio. O pensamento aparece num painel que você pode recolher; em modelos com níveis de esforço — low · high · xhigh do Qwen4, low · medium · xhigh do Qwen3.8, os quatro do Muse-Glimmer, os do K2 Horizon — você escolhe o quanto ele pensa, mensagem a mensagem.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/shot-chat-light.jpg" />
  <img src="docs/screenshots/shot-chat.jpg" width="860" alt="Uma resposta com código Rust destacado, uma tabela e uma fórmula KaTeX" />
</picture>

- **Renderizado enquanto chega** — código destacado, tabelas, KaTeX, Mermaid e HTML que roda ali mesmo. Os blocos são renderizados um a um, então um modelo rápido não faz a janela travar.
- **O que está ligado, num relance** — a própria caixa de mensagem mostra o que a próxima mensagem vai usar: o quanto o modelo pensa, escolhido ali mesmo, e a busca na web ou a base de conhecimento, cada uma a um clique de desligar.
- **Imagens também** — qualquer modelo com visão: um GGUF com seu projetor, ou uma versão MLX.
- **Canvas** — peça uma página e veja-a ganhar forma numa prévia ao vivo ao lado do código; para mudar algo, diga o que quer, leia o plano em poucas linhas e diga sim. Toda versão fica a um clique.
- **Busca na web sem chave**, busca em texto completo no histórico e exportação para Markdown, JSON, página web ou PDF.
- **Toda resposta guardada** — gere de novo ou edite uma pergunta e a versão anterior continua lá, ‹ 1 / 2 › para alternar entre elas. Vá para outro app e uma notificação avisa quando uma resposta, um turno do Code, uma imagem ou um download termina — clique para voltar lá. Clique no título de uma conversa para ver o roteiro do que você disse nela, e busque as configurações pelo ⌘K.
- **Do seu jeito** — segue o claro ou escuro do sistema; escuro quente ou frio, claro papel ou creme, quatro temas de código, um tamanho de texto para o chat e o código, atalhos de teclado, English · 简体中文 · Português.

## Code

Um agente de programação para o modelo que você consegue rodar. Mude para **Code**, abra uma pasta e descreva a tarefa. O agente lê, busca, edita e roda comandos no seu projeto e conta o que está fazendo enquanto trabalha — as chamadas de ferramenta se recolhem numa linha cada, que se abre para mostrar cada passo e cada edição como um diff real — e fecha a rodada com um cartão listando cada arquivo alterado, cada um reversível.

- **Você no controle** — um plano de tarefas ao vivo e cinco modos de permissão: por padrão o trabalho de rotina segue e o que é difícil de desfazer — apagar, enviar, publicar — espera por você; ou peça um plano antes, aprovação a cada mudança, ou libere tudo. O acesso a arquivos fica restrito ao workspace; no macOS o shell roda na sandbox do sistema.
- **Comandos que continuam rodando** — servidores de desenvolvimento e watchers vão para segundo plano; um comando que faz uma pergunta (`[y/N]`, `Password:`, um REPL, o menu de um scaffolder) ganha um terminal para responder.
- **Ele lembra** — memória do projeto em Markdown simples; ele pode buscar nas próprias sessões anteriores, e você pode mencionar uma com @ para trazê-la.
- **Ferramentas que você adiciona** — servidores MCP (com uma lista curada e testada ao vivo), skills escritas em Markdown e um navegador que ele consegue controlar.
- **Também em outros apps** — o mesmo agente roda no [T3 Code](https://github.com/pingdotgg/t3code) e em outros apps que falam o [Agent Client Protocol](https://agentclientprotocol.com), com os modelos que você tem no Chaty: adicione `chaty-headless acp` como comando local (no macOS ele está no app: `/Applications/Chaty.app/Contents/MacOS/chaty-headless`; no Windows e no Linux, descompacte o `chaty-agent-*` da [última versão](https://github.com/Fangyuan025/Chaty/releases/latest)).
- **Nada concluído no vermelho** — a rodada termina num portão: o que mudou desde a última execução aprovada é verificado antes.

**Medido.** O mesmo modelo local em todas as linhas — Qwen3.5-35B-A3B (MoE, ~3 B ativos), mxfp8 no MLX, raciocínio desligado, uma só máquina:

| SWE-bench Verified, subconjunto de 45 tarefas validado no macOS | Resolvidas |
| --- | --- |
| **Agente do Chaty** (v1.9, contexto de 16K) | **15/45 (33 %)** |
| qwen-code 0.20 — a CLI da própria família do modelo (precisa de 32K) | 12/45 (27 %) |
| pi 0.81 — agente mínimo de 4 ferramentas | 10/45 (22 %) |
| opencode 1.18 | 7/45 (16 %) |
| agente só com bash — ablação de uma ferramenta | 6/45 (13 %) |

É um subconjunto rodado no macOS, então não se compara com os números de leaderboard; método, configurações e ressalvas em [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Imagem

Carregue um modelo de texto para imagem e o app inteiro vira um estúdio: sessões que se leem como conversas, uma prévia ao vivo enquanto desenha e as configurações recomendadas de cada modelo já preenchidas.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/plate-diner.jpg" alt="Um letreiro de neon escrito LATE NIGHT DINER numa esquina chuvosa" /></td>
<td width="50%"><img src="docs/screenshots/plate-shokudo.jpg" alt="Um letreiro de neon vermelho escrito 深夜食堂 numa rua chuvosa à noite" /></td>
</tr>
<tr>
<td><sub>“A neon sign that reads LATE NIGHT DINER on a rainy street corner…” — Z-Image Turbo, Q4_K_M, 1024², 8 passos, 2 min 51 s</sub></td>
<td><sub>“雨夜街角的霓虹灯招牌，写着「深夜食堂」…” — Qwen-Image 2.1, Q4_K_M, 1024², 20 passos, 16 min 10 s</sub></td>
</tr>
</table>

<sub>Direto do Chaty, sem edição, num Apple M4 Pro com 48 GB.</sub>

- **As famílias que importam** — Qwen-Image 2.1 e seu Turbo, Z-Image, FLUX.3 Image Klein, FLUX.2, FIBO 2.0, MiniMax-H3-Image, Krea 2, MOSS-Image, ERNIE-Image, FLUX.1, Chroma, Stable Diffusion e mais.
- **Os outros arquivos, encontrados** — um GGUF de texto para imagem contém só o denoiser; baixado da loja, ele vem com o VAE e o codificador de texto, e um que você já tem os encontra ao lado ou baixa os que faltam com um clique.
- **Continue a partir de uma imagem** — comece a próxima rodada de qualquer imagem; modelos que editam a usam como referência e mudam só o que você pedir.
- **Salva com a receita** — PNGs levam o prompt e as configurações dentro, organizados por data.

Roda no [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) num processo auxiliar — Metal no Mac, Vulkan no Windows e no Linux — então uma falha de driver encerra o auxiliar, não o app. No Mac, modelos de imagem MLX (as pastas do [mflux](https://github.com/filipstrand/mflux) de Z-Image, Qwen-Image e FLUX.1) rodam no motor MLX, ainda mais rápido: o Z-Image Turbo desenha o mesmo prompt em 1 min 45 s, o Qwen-Image 2.1 em 9 min 0 s.

## Música

Carregue um modelo de texto para música e o app inteiro vira um estúdio de música, como um modelo de imagem o transforma num estúdio de imagens: sessões que se leem como conversas, as configurações recomendadas de cada família já preenchidas e uma porcentagem que acompanha a peça por cada etapa — escrever a partitura, compor, renderizar, decodificar.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/shot-music-light.jpg" />
  <img src="docs/screenshots/shot-music.jpg" width="860" alt="Estúdio de música do Chaty: uma canção do YuE2, o estilo e a letra como pedido e a peça como uma forma de onda para tocar" />
</picture>

<sub>Uma canção do YuE2 — o estilo e a letra como a sua vez, a peça como uma forma de onda para tocar, avançar e selecionar.</sub>

- **As famílias que o audio.cpp roda** — YuE2 (letra virando uma música inteira, voz e banda juntas), MiniMax Music 3, ACE-Step 1.5, HeartMuLa, Stable Audio 3, Magenta RealTime 2 e MiDashengLM-Gen, como pacotes GGUF do [audio.cpp](https://github.com/0xShug0/audio.cpp). O Chaty encontra os outros arquivos do pacote ao lado do modelo — um VAE, configurações, um tokenizador, as partes de um modelo de vários arquivos — ou baixa os que faltam num clique.
- **Sua letra, ou nenhuma** — escreva a letra com marcações de seção, deixe-a para o modelo ou peça uma instrumental; o estilo é uma descrição em poucas palavras.
- **Continue a partir de uma peça** — as edições de cada família sobre uma rodada anterior: o YuE2 rearranja uma peça sobre a própria melodia ou a continua de qualquer segundo, o ACE-Step repinta um trecho ou faz um cover em outro estilo, o Stable Audio faz uma variação ou preenche um trecho de novo.
- **Todas as configurações, a recomendada primeiro** — as comuns no compositor, o resto nas Configurações, cada uma com seu caminho de volta à recomendação.

Roda num processo auxiliar próprio, `chaty-audio` — Metal no Mac, Vulkan no Windows e no Linux — e parar uma peça encerra o auxiliar, devolvendo de uma vez toda a memória do modelo. Num M4 Pro, o YuE2 compõe e canta 30 segundos de verso e refrão em 33 s, o ACE-Step 1.5 turbo faz 10 s em 13 s e o Stable Audio 3 Small, 20 s em 1,2 s.

## Documentos e pesquisa

Arraste PDFs, arquivos do Word, apresentações, planilhas, Markdown ou código. O Chaty os indexa na sua máquina, busca por significado e por palavra-chave e cita o trecho por trás de cada afirmação — ou diz claramente quando seus documentos não cobrem a pergunta.

- **Digitalizações, lidas página a página** por um modelo com visão; gráficos dentro dos documentos podem ser descritos para também serem encontrados.
- **Deep Research** — divide o tema em perguntas, busca em várias rodadas e escreve um relatório que cita só o que usou. Cada relatório fica guardado, aceita perguntas e pode ser exportado para PDF ou Markdown.
- **Um podcast com dois apresentadores** a partir de uma base de conhecimento, salvo em WAV.

## Voz

O modo Live é uma conversa sem as mãos: o Whisper escuta, o modelo responde e uma voz local lê a resposta frase por frase — em inglês ou chinês. A fala roda na CPU, então nunca disputa a memória da GPU com o modelo. O silêncio envia sua vez; interrompa uma resposta e a vez é sua na hora, com o modelo lembrando até onde falou. Qualquer resposta pode ser lida em voz alta.

<img src="docs/screenshots/shot-live.jpg" width="860" alt="Modo Live do Chaty: a resposta como legenda sobre uma faixa suave de luz, com os botões para interromper e encerrar" />

## Feito para o que modelos pequenos erram

Um modelo de fronteira segura um fluxo de trabalho sozinho. Um modelo que cabe no seu notebook muitas vezes não: repete a chamada que acabou de fazer, envia um argumento vazio, copia a linha que quer mudar um pouco errada e dá o trabalho por feito sem rodar nada. O Chaty foi construído para esse modelo.

| | |
|---|---|
| **O dialeto de cada um** | Chamadas de ferramenta são ensinadas e lidas no formato em que cada modelo foi treinado — XML, JSON, Gemma, LFM, K2, GLM, MiniCPM, GigaChat — tirado do template de chat dele, não presumido. |
| **Edições que pegam** | Uma edição é conferida contra o arquivo enquanto ainda está sendo escrita. Uma linha copiada com espaços, escapes ou números de linha errados ainda entra quando exatamente um lugar combina. |
| **Deslizes pegos no passo** | Chamadas repetidas, argumentos vazios e planos não executados são notados onde acontecem, com uma correção que mostra ao modelo o que ele escreveu. |
| **Nada concluído no vermelho** | O que mudou desde a última execução aprovada é verificado antes de a rodada poder terminar. |
| **Um cache que continua** | O prompt de cada rodada é um acréscimo ao anterior, então o cache do modelo é reaproveitado em vez de lido de novo desde o início — e uma conversa que você deixa guarda o seu, mesmo depois de outro modelo ou de reiniciar o app, então voltar a ela, regenerar uma resposta ou editar uma pergunta também não a lê inteira de novo. |
| **Um app só** | Sem servidor, sem porta, sem chave de API, sem arquivo de configuração. |

## Modelos

Qualquer GGUF roda no llama.cpp (Metal, ou Vulkan em NVIDIA, AMD e Intel); no Apple Silicon, pastas MLX também rodam nativamente. Busque e baixe do Hugging Face sem sair do app — ou aponte o Chaty para uma pasta que você já tem. Estas famílias têm templates, controles de raciocínio e formatos de chamada de ferramenta integrados:

| Família | O que está integrado |
|---|---|
| Qwen 3 · 3.5 · 3.6 · 3.8 | Raciocínio liga/desliga; níveis de esforço do Qwen3.8; visão quando o modelo tem |
| Qwen4 | Seus três níveis de raciocínio e suas chamadas de ferramenta nos dois motores, visão no llama.cpp, e um contexto do tamanho do que a GPU comporta — no llama.cpp sua tabela de n-gramas fica na CPU |
| Gemma 3 · 4 | Visão; o formato de chamada e o raciocínio próprios do Gemma 4 |
| K2 Horizon · MoVA | Seus níveis de esforço e chamadas `<ifm\|arg_key>`, nos dois motores |
| GLM-4.5 · 4.6 · 4.7 | Suas chamadas `<tool_call>nome<arg_key>…` |
| Llama 3 · Muse-Glimmer | Visão, e os quatro níveis de esforço do Muse-Glimmer |
| LFM3 · LFM3-VL | Raciocínio ligado ou desligado; visão no LFM3-VL |
| MiniCPM5 · LFM 2.5 | O formato de chamada de cada família |
| Inkling 2 · 2 Mini | Seus níveis de esforço, seus próprios blocos de chamada e visão, nos dois motores |
| SenseNova Loop | Raciocínio ligado ou desligado, chamadas de ferramenta e visão |
| GigaChat 4 | Raciocínio ligado ou desligado e suas próprias chamadas de ferramenta, nos dois motores |
| Ternary Bonsai 2.5 | Um modelo de 27B em 8 GB, com raciocínio, chamadas de ferramenta e visão, nos dois motores |
| Aion 1.0 Instruct | Suas chamadas de ferramenta, nos dois motores |
| Raon-1 mini | Seus cinco níveis de raciocínio, de baixo a sem limite, aplicados dentro do motor |
| Olala v1.0 mini | Seus níveis de esforço e seu próprio canal de chamadas |
| Spark-X2.6 · flint | Raciocínio ligado ou desligado e chamadas `arg_key`, nos dois motores |
| Raon-1 · Dory · Maxwell-V1 | Arquiteturas que o llama.cpp ainda não integrou, levadas no motor do Chaty; Dory também no MLX |
| Unlimited-OCR-2 | Lê a imagem de uma página de volta como texto |
| [Chaty · Qwen3.5-4B design](https://huggingface.co/stevenpr/chaty-qwen3.5-4b-design-GGUF) | Nosso próprio ajuste fino para páginas web de um arquivo — um clique na primeira execução |

Um ajuste fino da comunidade cujo template de chat difere do palpite embutido do llama.cpp roda com o próprio template, como o transformers o rodaria. Modelos de texto para imagem e para música carregam do mesmo lugar; as famílias estão em [Imagem](#imagem) e [Música](#música).

Os motores não esperam uma versão do Chaty. **Configurações → Runtimes** troca o llama.cpp, o stable-diffusion.cpp, o audio.cpp e o MLX por um build do upstream mais recente — com um clique, ou sozinho se você ativar — para que uma arquitetura nova rode assim que o motor dela a tiver. Cada um é verificado e iniciado uma vez antes de ser usado; se não iniciar, o motor incluído no app assume.

## Privacidade

Modelos, conversas, documentos, imagens e músicas ficam numa pasta no seu disco. Não há conta nem servidor nosso em que confiar — apague a pasta e não sobra nada.

A rede é usada só para: **busca na web e Deep Research**, quando você as liga; **downloads que você inicia** (modelos, vozes, arquivos de embedding); e **uma verificação de atualização** — um pedido ao GitHub pela versão mais recente, alguns segundos após abrir. Detalhes em [Privacidade e dados](https://chaty.ca/docs.html#privacy).

## Instalação

Baixe da [versão mais recente](../../releases/latest):

| Plataforma | Arquivo | Observações |
|---|---|---|
| macOS (Apple Silicon) | `Chaty_*_aarch64.dmg` | Metal e MLX. Assinado e notarizado pela Apple |
| Windows 10 / 11 (x64) | `Chaty_*_x64-setup.exe` | Vulkan. Instalador por usuário, sem precisar de admin |
| Linux (x86-64) | `Chaty_*_amd64.AppImage` | Vulkan. Beta — `chmod +x` e execute |

**Primeira execução no macOS.** O Chaty é assinado com um Developer ID e notarizado pela Apple. Arraste-o para Aplicativos e abra; o macOS pergunta uma vez se deve abrir um app baixado da internet.

Modelos de linguagem pequenos e quantizados rodam em 8 GB de memória; modelos de texto para imagem pedem 16 GB ou mais. O Chaty dimensiona o uso da GPU à sua memória e recusa um modelo que não cabe, em vez de travar a máquina. Primeira vez? [Primeiros passos](https://chaty.ca/docs.html#getting-started).

## Compilação

Detalhes completos em **[BUILD.md](BUILD.md)**.

```bash
# macOS (Apple Silicon)
npm install
npm run tauri dev      # desenvolvimento (Metal)
npm run tauri build    # → .app + .dmg
```

```powershell
# Windows
npm install
.\dev.ps1                            # desenvolvimento
npm run tauri build -- --no-bundle   # exe de release → compile o instalador Inno
```

```bash
# Linux — os pacotes de WebKitGTK e do Vulkan SDK estão no BUILD.md
npm install
npm run tauri dev
npm run tauri build -- --bundles appimage
```

Os motores MLX, de imagem e de música são auxiliares separados — `scripts/build-mlx-sidecar.sh`, `scripts/build-sd-sidecar.{sh,ps1}` e `scripts/build-audio-sidecar.{sh,ps1}`. As versões saem do CI: ajuste a versão com `scripts/bump-version.sh x.y.z`, envie uma tag `vx.y.z` e o GitHub Actions compila as três plataformas numa só release.

## Arquitetura

| Camada | Stack |
|---|---|
| Shell | Tauri 2 — bandeja, atalho global, instância única |
| Interface | React 19 · Vite · react-markdown · KaTeX · Mermaid |
| Modelos de linguagem | llama.cpp (Metal / Vulkan) no auxiliar `chaty-llama`, via `llama-cpp-2` · MLX via `mlx-swift-lm` no auxiliar `chaty-mlx` no Apple Silicon · templates de chat renderizados com minijinja quando o do modelo difere |
| Modelos de imagem | stable-diffusion.cpp no auxiliar `chaty-sd` · modelos de imagem MLX (pastas do mflux) no auxiliar `chaty-mlx` no Apple Silicon |
| Modelos de música | audio.cpp no auxiliar `chaty-audio` — YuE2, MiniMax Music 3, ACE-Step 1.5, HeartMuLa, Stable Audio 3, Magenta RealTime 2, MiDashengLM-Gen |
| Agente em outros apps | O mesmo loop em QuickJS (`rquickjs`), pelo Agent Client Protocol: `chaty-headless acp`, um processo por conversa e um só host de engine para todas |
| Voz | `sherpa-rs` (ONNX Runtime, CPU) — Whisper, Kokoro-82M e uma voz chinesa VITS |
| Base de conhecimento | Embeddings bge-m3 + BM25 · busca híbrida RRF / MMR · armazenamento vetorial em SQLite |
| Armazenamento | SQLite — conversas, sessões, busca em texto completo |
| Atualização dos motores | O upstream mais recente de cada motor compilado diariamente nos auxiliares da versão · uma lista assinada (Ed25519) · SHA-256 e uma primeira inicialização verificados antes do uso |

## Contribuindo

Relatos de bugs são bem-vindos — anexar o log de erros (**Configurações → Dados → Abrir log de erro**) costuma transformar dias de palpites em minutos. Veja [Contribuindo](https://chaty.ca/docs.html#contributing) e o [guia do desenvolvedor](https://chaty.ca/docs.html#developers) para compilar, testar e rodar os benchmarks.

Se o Chaty for útil para você, uma estrela ajuda outras pessoas a encontrá-lo.

## Licença

MIT — veja [LICENSE](LICENSE). Construído sobre [llama.cpp](https://github.com/ggml-org/llama.cpp), [MLX](https://github.com/ml-explore/mlx-swift), [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp), [audio.cpp](https://github.com/0xShug0/audio.cpp), [Tauri](https://tauri.app) e [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx).
