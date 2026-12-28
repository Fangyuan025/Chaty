// chaty-mlx — MLX inference sidecar for Chaty.
//
// Protocol: JSON-lines. Commands arrive on stdin, events leave on stdout,
// human-readable logs go to stderr. One model per process; the Rust side
// ejects a model by killing the process, which is what guarantees the
// memory actually comes back (nothing survives process exit).
//
//   → {"cmd":"load","path":"/abs/model/dir","nCtx":8192}
//     (an automatic context — no nCtx — may carry "ctxKnown":{"nCtx",
//     "tokenBytes","fixedBytes"}: what the model settled on here last time,
//     as the loaded info's "ctxFit" reported it)
//   → {"cmd":"generate","messages":[{"role":"user","content":"hi"}],
//      "params":{"temperature":0.7,"topP":0.95,"topK":40,"minP":0.05,
//                "repeatPenalty":1.1,"maxTokens":512,"seed":1,"think":false}}
//   → {"cmd":"cancel"}   → {"cmd":"quit"}
//
//   ← {"event":"ready"}
//   ← {"event":"loadProgress","frac":0.42}
//   ← {"event":"loaded","info":{…}}
//   ← {"event":"prefill","processed":512,"total":8000}
//   ← {"event":"token","text":"…"}
//   ← {"event":"done","promptTokens":8000,"completionTokens":42,
//      "tokensPerSecond":31.5,"stopReason":"eos|length|context|cancelled"}
//   ← {"event":"error","message":"…"}
//
// Stop *sequences* are deliberately not handled here: the Rust engine does
// boundary-safe holdback on the token stream (same code path as llama.cpp)
// and sends {"cmd":"cancel"} when a stop matches.

import Foundation
import MLX
import MLXHuggingFace
import MLXLLM
import MLXLMCommon
import MLXVLM
import Tokenizers

// MARK: - wire types

struct WireMessage: Decodable {
    let role: String
    var content: String
    /// The turn's thinking, kept out of `content`. Some templates (Qwen3.8)
    /// read reasoning ONLY from this field and never split it back out of the
    /// content, so a turn stored inline reaches them as an empty thought
    /// followed by its own markup — and the prompt stops reproducing what the
    /// model generated. Sent only where the template is probed to use it.
    var reasoningContent: String?
    /// Image attachments as absolute file paths (VLM-loaded models only).
    let images: [String]?
}

struct WireParams: Decodable {
    var temperature: Float?
    var topP: Float?
    var topK: Int?
    var minP: Float?
    var repeatPenalty: Float?
    var maxTokens: Int?
    var seed: UInt64?
    /// Reasoning control: `false` forces no-think (template arg when the chat
    /// template supports `enable_thinking`, else an empty-<think> prefill).
    var think: Bool?
    /// Native reasoning-effort rung for templates taking a `reasoning_effort`
    /// kwarg (Qwen3.8: low | medium | xhigh). Passed straight through.
    var effort: String?
    /// A side generation (a title, a search-query rewrite): run it on a cache
    /// of its own and leave the conversation's cache as it was.
    var scratch: Bool?
    /// Whose turn this is (a conversation's or a Code session's id): what is
    /// kept of it is known by it.
    var keepTag: String?
    /// How many bytes of the system message every new conversation of this
    /// kind begins with, and (`prime`) to read those ahead and no more — see
    /// the app's `GenParams`.
    var opening: Int?
    var prime: Bool?
}

/// The automatic context a model settled on on this machine before, and what
/// its cache cost then (see `Engine.load`).
struct KnownContext: Decodable, Sendable {
    let nCtx: Int
    let tokenBytes: Int?
    let fixedBytes: Int?
}

struct WireCmd: Decodable {
    let cmd: String
    let path: String?
    let nCtx: Int?
    let ctxKnown: KnownContext?
    /// Decode with the checkpoint's multi-token-prediction head when it has
    /// one. Absent means no, matching the setting's default: a caller that
    /// does not ask for it does not get it.
    let speculative: Bool?
    let messages: [WireMessage]?
    let params: WireParams?
    /// `skip_think` / `think_floor`: what closes the thought, in the reply's
    /// own markup.
    let text: String?
    /// `think_floor`: the token count before which the thought may not close.
    let until: Int?
    /// `load`: this model's folder in the store of what is kept, as the app
    /// names it, the store's key and the engine's identity, the model's path,
    /// and the bytes the folder may take (see KeepStore.swift).
    let keepDir: String?
    let keepKey: String?
    let keepEngine: String?
    let keepModel: String?
    let keepRoom: Int?
    /// `quit`: save what is kept first.
    let save: Bool?
    /// `forget`: the conversations and Code sessions deleted.
    let tags: [String]?
}

// MARK: - serialized stdout writer

final class Out: @unchecked Sendable {
    private let lock = NSLock()
    private let handle = FileHandle.standardOutput

    func emit(_ obj: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(obj),
            let data = try? JSONSerialization.data(withJSONObject: obj)
        else { return }
        lock.lock()
        defer { lock.unlock() }
        handle.write(data)
        handle.write(Data([0x0A]))
    }

    func error(_ message: String) { emit(["event": "error", "message": message]) }
}

let out = Out()

/// A forward pass came back with NaN logits (see `sample`).
struct SpoiledLogits: Error, CustomStringConvertible {
    var description: String {
        "模型这一步算出了无效数值（多半是显存不足），已停止这次回复并清空缓存；可以直接重试 "
            + "(the model's last step came out as NaN, most likely out of GPU memory; the reply was "
            + "stopped and the cache cleared — try again)"
    }
}

func log(_ s: String) {
    FileHandle.standardError.write(Data(("chaty-mlx: " + s + "\n").utf8))
}

// MARK: - cancel flag

final class Flag: @unchecked Sendable {
    private let lock = NSLock()
    private var v = false
    var isSet: Bool {
        lock.lock()
        defer { lock.unlock() }
        return v
    }
    func set() {
        lock.lock()
        v = true
        lock.unlock()
    }
    func reset() {
        lock.lock()
        v = false
        lock.unlock()
    }
}

/// A text handed from the command reader to the generation running beside it.
final class Slot: @unchecked Sendable {
    private let lock = NSLock()
    private var v: String?
    var isFull: Bool {
        lock.lock()
        defer { lock.unlock() }
        return v != nil
    }
    func put(_ s: String) {
        lock.lock()
        v = s
        lock.unlock()
    }
    func take() -> String? {
        lock.lock()
        defer { lock.unlock() }
        let s = v
        v = nil
        return s
    }
}

/// How far a load has got, as the app's bar shows it. The app used to guess
/// from this process's resident memory over the weights' size, and MLX's
/// weights do not stay counted there: on a 34 GB model the guess climbed to
/// half in five seconds, then fell while the weights went to the GPU, and the
/// bar — which never goes back — stood at half for the fifteen seconds left.
/// Each stage of the load is given its stretch of the bar instead: the
/// weights by what MLX has actually allocated for them, the rest — learning
/// the chat template, measuring what a token of context costs, which is the
/// first pass through the whole model — easing towards the end of theirs, so
/// the bar keeps moving through work no number measures.
final class LoadMeter: @unchecked Sendable {
    private let lock = NSLock()
    private var from = 0.0, to = 0.0, since = Date(), tau = 1.0
    private var measure: (@Sendable () -> Double)?
    private(set) var stage = "start"
    private var shown = 0.0

    /// From where the bar is now to `to`, by `measure` (0…1 of the stage).
    func measured(_ stage: String, to: Double, by measure: @escaping @Sendable () -> Double) {
        begin(stage, to: to, tau: 1, measure: measure)
    }
    /// From where the bar is now towards `to`: two thirds of the way after
    /// `tau` seconds, never quite there until the next stage begins.
    func easing(_ stage: String, to: Double, tau: Double) {
        begin(stage, to: to, tau: tau, measure: nil)
    }
    private func begin(_ stage: String, to: Double, tau: Double, measure: (@Sendable () -> Double)?) {
        lock.lock()
        defer { lock.unlock() }
        self.stage = stage
        from = shown
        self.to = max(to, shown)
        since = Date()
        self.tau = max(tau, 0.1)
        self.measure = measure
    }
    func value() -> Double {
        lock.lock()
        let (from, to, since, tau, measure) = (self.from, self.to, self.since, self.tau, self.measure)
        lock.unlock()
        let part = measure.map { min(max($0(), 0), 1) }
            ?? (1 - exp(-Date().timeIntervalSince(since) / tau))
        let v = from + (to - from) * part
        lock.lock()
        shown = max(shown, v)
        let now = shown
        lock.unlock()
        return now
    }
}

/// The think floor handed from the command reader to the generation: what
/// closes the thought, and how many tokens in it may first close.
final class FloorSlot: @unchecked Sendable {
    private let lock = NSLock()
    private var v: (String, Int)?
    func put(_ close: String, until: Int) {
        lock.lock()
        v = (close, until)
        lock.unlock()
    }
    func take() -> (String, Int)? {
        lock.lock()
        defer { lock.unlock() }
        let x = v
        v = nil
        return x
    }
}

// MARK: - model metadata from config.json / tokenizer_config.json

struct ModelMeta {
    var arch: String?
    var nLayer: Int?
    var nEmbd: Int?
    var nCtxTrain: Int?
    var quantBits: Int?
    var quantGroup: Int = 64
    var sizeBytes: UInt64 = 0
    /// Of `sizeBytes`, the tensors a model's count leaves out (`uncountedBytes`).
    var uncountedBytes: UInt64 = 0
    var multimodal = false
    /// Image/video placeholder token ids from config.json — needed to find
    /// where the media embeddings sit inside the expanded token sequence.
    var imageTokenId: Int?
    var videoTokenId: Int?
    var hasChatTemplate = false
    /// Chat template honours an `enable_thinking` kwarg (Qwen3 family).
    var thinkArg = false
    /// Template offers `preserve_thinking` (LFM3's): asked, it keeps earlier
    /// turns' reasoning rather than dropping it.
    var keepsThinkingOnRequest = false
    /// A layout learned from the template and proven against its own token ids,
    /// used in place of it when the template cannot reproduce its own live
    /// prompt from a stored turn. Nil means the template is already append-safe.
    /// One per thinking mode, because the switch does not live in one place:
    /// Qwen changes only what follows the last message, Gemma also changes the
    /// system turn (its template opens the thought channel there). A layout
    /// learned in one mode and reused in the other silently disables the
    /// switch — which is exactly what shipping a single one did.
    var layoutOff: LearnedLayout?
    var layoutOn: LearnedLayout?
    /// The same layouts, kept even when the template is good enough to render
    /// with. Rendering and anchoring are different jobs: a well-behaved
    /// template is rendered by itself, but replaying a turn's recorded ids
    /// still needs to know where in the token stream that turn begins and
    /// ends, and only the layout knows the role markers.
    var anchorOff: LearnedLayout?
    var anchorOn: LearnedLayout?

    func layout(thinking: Bool) -> LearnedLayout? { thinking ? layoutOn : layoutOff }
    func anchor(thinking: Bool) -> LearnedLayout? { thinking ? anchorOn : anchorOff }

    /// The block a stored assistant turn must carry when thinking is off —
    /// probed against the real template at load, never named. See
    /// `probeTurnPrefix`.
    var turnPrefix = ""
    /// The template refuses an assistant turn with no thinking field (K2
    /// Horizon's does); every prompt is then rendered here with one filled in,
    /// since the library's own path sends role and content only.
    var reasoningRequired = false
    /// Native reasoning-effort ladder the template accepts, weakest first
    /// (Qwen3.8: low/medium/xhigh). Empty ⇒ no effort control.
    var effortLevels: [String] = []
    /// Which kwarg the template reads the rung from — the name differs by
    /// protocol, and passing the wrong one is silently ignored.
    var effortKwarg = "reasoning_effort"
    /// The template dates its system block with today unless given a date,
    /// and leaves the line out for an empty one (Muse Glimmer 1.5's). It is
    /// given an empty one: Chaty's date rides on the newest turn, and a line
    /// that changed at midnight would cost the whole conversation's cache.
    var undated = false
    var toolRole = false
    var reasoningField = false
    /// Inkling's template: a turn is blocks of thought, text and calls,
    /// prompted from its raw text (see `inklingPrompt`).
    var inkling = false
    /// GigaChat 4's or Aion's: a template that builds a turn from structured
    /// parts and refuses one without them (see `familyMessages`).
    var family: TurnFamily?
    /// Best effort: the model emits <think> reasoning.
    var supportsThinking = false
    /// Best effort: the chat template supports tool / function calling.
    var supportsTools = false

    var quantLabel: String {
        if let b = quantBits { return "\(b)-bit" }
        return "bf16"
    }

    /// Effective bits per weight incl. group scale/bias overhead, for a rough
    /// parameter-count estimate from the on-disk tensor bytes.
    var bitsPerWeight: Double {
        guard let b = quantBits else { return 16 }
        return Double(b) + 32.0 / Double(max(quantGroup, 1))
    }

    /// As its makers count it: Qwen4 35B-A3B, not the 56B its n-gram table
    /// makes of it (see `uncountedBytes`).
    var paramsB: Double {
        guard sizeBytes > 0 else { return 0 }
        return Double(sizeBytes - min(uncountedBytes, sizeBytes)) * 8.0 / bitsPerWeight / 1e9
    }
}

/// Some community quants ship a VLM checkpoint without its processor
/// configuration (neither preprocessor_config.json nor processor_config.json)
/// — the vision tower is right there in the weights, but the VLM factory
/// throws a configurationFileError and the whole model refuses to load. For
/// families whose preprocessing values are architecture constants (mirrored
/// in config.json's vision_config, or baked into the library's decoder
/// defaults) the folder can be healed by writing a minimal
/// preprocessor_config.json. Never overwrites an existing file.
func healProcessorConfig(dir: URL) {
    let pre = dir.appendingPathComponent("preprocessor_config.json")
    let proc = dir.appendingPathComponent("processor_config.json")
    let fm = FileManager.default
    guard !fm.fileExists(atPath: pre.path), !fm.fileExists(atPath: proc.path),
        let cfg = readJSON(dir.appendingPathComponent("config.json")),
        let arch = cfg["model_type"] as? String
    else { return }
    var synthesized: [String: Any]
    switch arch {
    case "qwen3_5", "qwen3_5_moe", "qwen3_vl", "qwen3_vl_moe":
        // Qwen3-VL processor family: mean/std are the 0.5 constants, the
        // geometry fields are mirrored in config.json's vision_config.
        guard let vision = cfg["vision_config"] as? [String: Any] else { return }
        synthesized = [
            "processor_class": "Qwen3VLProcessor",
            "image_processor_type": "Qwen2VLImageProcessorFast",
            "image_mean": [0.5, 0.5, 0.5],
            "image_std": [0.5, 0.5, 0.5],
            "patch_size": vision["patch_size"] as? Int ?? 16,
            "merge_size": vision["spatial_merge_size"] as? Int ?? 2,
            "temporal_patch_size": vision["temporal_patch_size"] as? Int ?? 2,
            // Smart-resize band (total pixels), mirroring the official configs.
            // Without it the processor never resizes and an oversized image
            // blows past Metal's limits inside mlx_eval, killing the process.
            "size": ["longest_edge": 16_777_216, "shortest_edge": 65_536],
        ]
    case "gemma4", "gemma4_unified":
        // Gemma4: every pixel constant has an architecture default baked
        // into the library's config decoder, so an almost-empty file
        // suffices — but the processor class must be spelled out (absent,
        // the decoder falls back to the Unified variant, wrong for plain
        // gemma4). Special-token ids are mirrored from config.json where
        // present so quants with re-numbered specials still line up.
        synthesized = [
            "processor_class": arch == "gemma4" ? "Gemma4Processor" : "Gemma4UnifiedProcessor"
        ]
        for key in [
            "image_token_id", "boi_token_id", "eoi_token_id", "audio_token_id", "video_token_id",
        ] {
            if let v = cfg[key] as? Int { synthesized[key] = v }
        }
    default:
        return
    }
    guard
        let data = try? JSONSerialization.data(
            withJSONObject: synthesized, options: [.prettyPrinted, .sortedKeys])
    else { return }
    if (try? data.write(to: pre)) != nil {
        log("healed missing processor config for \(arch): \(pre.path)")
    }
}

/// Jinja comments carry no output, and their `-` markers are supposed to eat
/// the whitespace on that side. The Swift Jinja engine strips the comment but
/// NOT the marked whitespace, so a template written as
///
///     …<turn|>\n{%- endif %}
///     {#- pre-scan -#}
///
/// renders one newline MORE than the reference engine does — and that single
/// stray `\n\n` token (Gemma 4's system/user boundary) is enough to shift the
/// model's behaviour measurably: same weights, same task, the reference
/// runtime writes `.card { }` while we wrote `card { }` on every CSS rule.
///
/// Applying the comment semantics ourselves — delete each comment together
/// with the whitespace its markers claim — makes the rendered prompt
/// byte-identical to the reference. Comments produce no output either way, so
/// a correct engine is unaffected by the rewrite. The original is kept beside
/// it once, so the edit is auditable and reversible.
/// Strip jinja comments from a template that lives in its own file.
/// swift-transformers prefers `chat_template.jinja`, then `chat_template.json`;
/// returns true once one of them supplied the template, so the caller knows
/// the copy inside tokenizer_config.json is not the one being rendered.
func healJinjaTemplateFile(dir: URL) -> Bool {
    let jinja = dir.appendingPathComponent("chat_template.jinja")
    if FileManager.default.fileExists(atPath: jinja.path) {
        if let raw = try? String(contentsOf: jinja, encoding: .utf8) {
            if let healed = healedJinja(raw) {
                backUpOriginal(jinja, Data(raw.utf8))
                if (try? healed.write(to: jinja, atomically: true, encoding: .utf8)) != nil {
                    log(
                        "healed chat template: applied jinja comment whitespace semantics (\(raw.count) → \(healed.count) chars)"
                    )
                }
            }
            return true
        }
    }
    let json = dir.appendingPathComponent("chat_template.json")
    guard let raw = try? Data(contentsOf: json),
        var obj = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any],
        let template = obj["chat_template"] as? String
    else { return false }
    guard let healed = healedJinja(template) else { return true }
    obj["chat_template"] = healed
    if let out = try? JSONSerialization.data(
        withJSONObject: obj, options: [.prettyPrinted, .sortedKeys])
    {
        backUpOriginal(json, raw)
        if (try? out.write(to: json, options: .atomic)) != nil {
            log(
                "healed chat template in chat_template.json: applied jinja comment whitespace semantics (\(template.count) → \(healed.count) chars)"
            )
        }
    }
    return true
}

/// The whitespace a `-` marker claims, going left from the comment: spaces
/// and tabs, at most one line break, spaces and tabs.
func trimmedForMarker(_ head: Substring) -> Substring {
    var t = head
    while let c = t.last, c == " " || c == "\t" { t = t.dropLast() }
    if t.last == "\n" {
        t = t.dropLast()
        if t.last == "\r" { t = t.dropLast() }
    }
    while let c = t.last, c == " " || c == "\t" { t = t.dropLast() }
    return t
}

/// The same span going right from the comment.
func skippedForMarker(_ s: String, from idx: String.Index) -> String.Index {
    var i = idx
    while i < s.endIndex, s[i] == " " || s[i] == "\t" { i = s.index(after: i) }
    if i < s.endIndex, s[i] == "\r" {
        let n = s.index(after: i)
        if n < s.endIndex, s[n] == "\n" { i = s.index(after: n) }
    } else if i < s.endIndex, s[i] == "\n" {
        i = s.index(after: i)
    }
    while i < s.endIndex, s[i] == " " || s[i] == "\t" { i = s.index(after: i) }
    return i
}

/// Delete every jinja comment together with the whitespace its `-` markers
/// claim. Returns nil when the template has nothing to strip.
///
/// One comment at a time, closing each at the FIRST `#}` that follows it. A
/// regex cannot do this: `\{#[\s\S]*?-#\}` is lazy but still reaches past an
/// earlier `#}`, so a plain comment followed by a `-#}` one took the template
/// text between them with it — and the healed file is written back over the
/// model's own chat_template.
/// The template as the Swift engine can render it the way the reference
/// does: comments applied with their whitespace (`strippedJinjaComments`),
/// and `call` used as a variable name renamed (`renamedCallVariable`). Nil
/// when it needs neither.
func healedJinja(_ raw: String) -> String? {
    let stripped = strippedJinjaComments(raw)
    let renamed = renamedCallVariable(stripped ?? raw)
    return renamed ?? stripped
}

/// `call` written as a variable — `{% for call in calls %}`, a macro's
/// parameter — renamed `call_`. Python's Jinja reads it as a name everywhere
/// but at the head of a `{% call %}` statement; the Swift engine takes it for
/// the keyword wherever it appears and refuses the whole template
/// ("Unexpected token for primary expression: call" — GigaChat 4's). Only
/// code is touched: text between tags and string literals keep the word.
func renamedCallVariable(_ raw: String) -> String? {
    guard raw.contains("call") else { return nil }
    let chars = Array(raw)
    var out = ""
    out.reserveCapacity(chars.count)
    var i = 0
    var changed = false
    var inCode = false
    var closer: [Character] = []
    var quote: Character? = nil
    // Where the current `{%` tag's first word begins: the word there is the
    // statement, and `call` in that place is the real keyword.
    var stmtStart = -1
    func isIdent(_ c: Character) -> Bool { c.isLetter || c.isNumber || c == "_" }
    while i < chars.count {
        let c = chars[i]
        if !inCode {
            if c == "{", i + 1 < chars.count, chars[i + 1] == "{" || chars[i + 1] == "%" {
                inCode = true
                closer = chars[i + 1] == "{" ? ["}", "}"] : ["%", "}"]
                out.append(c)
                out.append(chars[i + 1])
                i += 2
                if closer[0] == "%" {
                    var j = i
                    if j < chars.count, chars[j] == "-" || chars[j] == "+" { j += 1 }
                    while j < chars.count, chars[j].isWhitespace { j += 1 }
                    stmtStart = j
                } else {
                    stmtStart = -1
                }
                continue
            }
            out.append(c)
            i += 1
            continue
        }
        if let q = quote {
            out.append(c)
            if c == "\\", i + 1 < chars.count {
                out.append(chars[i + 1])
                i += 2
                continue
            }
            if c == q { quote = nil }
            i += 1
            continue
        }
        if c == "'" || c == "\"" {
            quote = c
            out.append(c)
            i += 1
            continue
        }
        if c == closer[0], i + 1 < chars.count, chars[i + 1] == closer[1] {
            inCode = false
            out.append(c)
            out.append(chars[i + 1])
            i += 2
            continue
        }
        if c == "c", i + 4 <= chars.count, String(chars[i..<i + 4]) == "call",
            i == 0 || !(isIdent(chars[i - 1]) || chars[i - 1] == "."),
            i + 4 == chars.count || !isIdent(chars[i + 4]),
            i != stmtStart
        {
            out += "call_"
            changed = true
            i += 4
            continue
        }
        out.append(c)
        i += 1
    }
    return changed ? out : nil
}

func strippedJinjaComments(_ raw: String) -> String? {
    guard raw.contains("{#") else { return nil }
    var out = ""
    var i = raw.startIndex
    var changed = false
    while let open = raw.range(of: "{#", range: i..<raw.endIndex) {
        guard let close = raw.range(of: "#}", range: open.upperBound..<raw.endIndex) else {
            break  // unterminated comment — leave the remainder untouched
        }
        let body = raw[open.upperBound..<close.lowerBound]
        let head = raw[i..<open.lowerBound]
        out += body.hasPrefix("-") ? String(trimmedForMarker(head)) : String(head)
        i = body.hasSuffix("-") ? skippedForMarker(raw, from: close.upperBound) : close.upperBound
        changed = true
    }
    guard changed else { return nil }
    out += String(raw[i..<raw.endIndex])
    return out == raw ? nil : out
}

/// Snapshot the file about to be rewritten. A heal only ever fires on a file
/// it has not already healed — its own output never triggers it again — so
/// whatever sits there now *is* the pristine original, including after the
/// model is re-downloaded over an earlier heal. Overwrite unconditionally:
/// keeping the first snapshot forever would leave a `.chaty-orig` describing a
/// copy of the model that is no longer on disk. Exactly one heal writes any
/// given file, so this never captures another heal's intermediate state.
func backUpOriginal(_ url: URL, _ data: Data) {
    try? data.write(to: URL(fileURLWithPath: url.path + ".chaty-orig"), options: .atomic)
}

/// A string as JSON text: quoted and escaped, slashes left alone.
func jsonString(_ s: String) -> String? {
    let enc = JSONEncoder()
    enc.outputFormatting = [.withoutEscapingSlashes]
    return (try? enc.encode(s)).flatMap { String(data: $0, encoding: .utf8) }
}

/// Where a top-level key's value starts in a JSON object's text, and where
/// the object itself opens — found by walking the text, strings and escapes
/// respected, so nothing else in it is parsed or rewritten. Nil for text that
/// is not an object.
private func jsonTopLevel(_ raw: [UInt8], key: String?) -> Int? {
    var i = 0
    while i < raw.count, raw[i] != UInt8(ascii: "{") {
        guard [9, 10, 13, 32].contains(raw[i]) || i < 3 else { return nil }  // a BOM at most
        i += 1
    }
    guard i < raw.count else { return nil }
    guard let key else { return i }
    var depth = 0
    var expectKey = false
    var p = i
    while p < raw.count {
        let c = raw[p]
        if c == UInt8(ascii: "\"") {
            var q = p + 1
            while q < raw.count, raw[q] != UInt8(ascii: "\"") { q += raw[q] == UInt8(ascii: "\\") ? 2 : 1 }
            guard q < raw.count else { return nil }
            if depth == 1, expectKey {
                let name = (try? JSONSerialization.jsonObject(
                    with: Data(raw[p...q]), options: .fragmentsAllowed)) as? String
                var v = q + 1
                while v < raw.count, raw[v] != UInt8(ascii: ":") { v += 1 }
                v += 1
                while v < raw.count, [9, 10, 13, 32].contains(raw[v]) { v += 1 }
                if name == key { return v < raw.count ? v : nil }
                expectKey = false
                p = v
                continue
            }
            p = q + 1
            continue
        }
        switch c {
        case UInt8(ascii: "{"), UInt8(ascii: "["):
            depth += 1
            expectKey = depth == 1
        case UInt8(ascii: "}"), UInt8(ascii: "]"):
            depth -= 1
        case UInt8(ascii: ","):
            if depth == 1 { expectKey = true }
        default: break
        }
        p += 1
    }
    return nil
}

/// The JSON text with `entries` — names and their values as JSON text — added
/// to the object at the top (`key` nil) or under a top-level key, every other
/// byte as it was. A heal that parsed the file and wrote it back out changed
/// what it never meant to: `0.0` came back `0`, which transformers' typed
/// configs refuse (`router_aux_loss_coef` expected float), so a model folder
/// another app shares stopped loading there. Nil when the text cannot be
/// edited in place or would not parse after.
func jsonInserting(_ text: String, under key: String?, _ entries: [(String, String)]) -> String? {
    guard !entries.isEmpty else { return text }
    var raw = Array(text.utf8)
    guard let open = jsonTopLevel(raw, key: key), raw[open] == UInt8(ascii: "{") else { return nil }
    // Laid out the way the object's first member is.
    var w = open + 1
    while w < raw.count, [9, 10, 13, 32].contains(raw[w]) { w += 1 }
    guard w < raw.count else { return nil }
    let lead = String(decoding: raw[(open + 1)..<w], as: UTF8.self)
    let empty = raw[w] == UInt8(ascii: "}")
    let sep = lead.contains("\n") ? lead : " "
    var members: [String] = []
    for (name, value) in entries {
        guard let n = jsonString(name) else { return nil }
        members.append("\(n): \(value)")
    }
    let joined = members.joined(separator: "," + sep)
    let insert = empty ? sep + joined + (lead.contains("\n") ? "\n" : " ") : sep + joined + ","
    raw.replaceSubrange((open + 1)..<(empty ? w : open + 1), with: Array(insert.utf8))
    let out = String(decoding: raw, as: UTF8.self)
    guard (try? JSONSerialization.jsonObject(with: Data(out.utf8))) != nil else { return nil }
    return out
}

/// The JSON text with a top-level key's string value replaced, every other
/// byte as it was. Nil when the key holds no string or the text cannot be
/// edited in place.
func jsonReplacingString(_ text: String, key: String, with value: String) -> String? {
    var raw = Array(text.utf8)
    guard let start = jsonTopLevel(raw, key: key), raw[start] == UInt8(ascii: "\""),
        let encoded = jsonString(value)
    else { return nil }
    var q = start + 1
    while q < raw.count, raw[q] != UInt8(ascii: "\"") { q += raw[q] == UInt8(ascii: "\\") ? 2 : 1 }
    guard q < raw.count else { return nil }
    raw.replaceSubrange(start...q, with: Array(encoded.utf8))
    let out = String(decoding: raw, as: UTF8.self)
    guard (try? JSONSerialization.jsonObject(with: Data(out.utf8))) != nil else { return nil }
    return out
}

/// The bits each quantized layer was packed with, where a mixed checkpoint's
/// config names only the default. mlx-lm reads them off the tensors' shapes;
/// mlx-swift-lm quantizes every layer at the config's bits, and a layer
/// packed at others does not load — RecursiveSI/flint-int4 keeps its
/// embedding at 8 bits under a config that says 4. Each such layer is written
/// into the config as a layer of its own, with the default group size: what
/// the scales and the packed width then imply, only where that is a real
/// width other than the default. A config that already names the layer, or
/// one that is not affine, is left as it is.
func healMixedQuantization(dir: URL) {
    let cfgURL = dir.appendingPathComponent("config.json")
    guard let raw = try? Data(contentsOf: cfgURL),
        var cfg = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any],
        let q = cfg["quantization"] as? [String: Any],
        let bits = q["bits"] as? Int, let group = q["group_size"] as? Int, group > 0,
        (q["mode"] as? String ?? "affine") == "affine",
        let files = try? FileManager.default.contentsOfDirectory(atPath: dir.path)
    else { return }
    var tensors: [String: (dtype: String, shape: [Int])] = [:]
    for name in files where name.hasSuffix(".safetensors") {
        guard let h = FileHandle(forReadingAtPath: dir.appendingPathComponent(name).path) else { continue }
        defer { try? h.close() }
        guard let n = try? h.read(upToCount: 8), n.count == 8 else { continue }
        let len = n.withUnsafeBytes { $0.loadUnaligned(as: UInt64.self) }
        guard len < 1 << 28, let body = try? h.read(upToCount: Int(len)),
            let header = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
        else { continue }
        for (k, v) in header {
            guard let d = v as? [String: Any], let dtype = d["dtype"] as? String,
                let shape = d["shape"] as? [Int]
            else { continue }
            tensors[k] = (dtype, shape)
        }
    }
    var layers: [String: [String: Int]] = [:]
    for (key, w) in tensors where key.hasSuffix(".weight") {
        let path = String(key.dropLast(".weight".count))
        guard q[path] == nil, let s = tensors[path + ".scales"], s.dtype != "U8",
            let packed = w.shape.last, let groups = s.shape.last, groups > 0
        else { continue }
        let wordBits: Int
        switch w.dtype {
        case "U8": wordBits = 8
        case "U32": wordBits = 32
        default: continue
        }
        let inDims = groups * group
        guard (packed * wordBits) % inDims == 0 else { continue }
        let b = packed * wordBits / inDims
        guard [2, 3, 4, 5, 6, 8].contains(b), b != bits else { continue }
        layers[path] = ["group_size": group, "bits": b]
    }
    guard !layers.isEmpty else { return }
    // Into the file's own text; a full rewrite only where that cannot be done.
    var text: String? = String(data: raw, encoding: .utf8)
    for k in ["quantization", "quantization_config"] {
        guard var entry = cfg[k] as? [String: Any] else { continue }
        let added = layers.keys.filter { entry[$0] == nil }.sorted()
        var members: [(String, String)] = []
        for path in added {
            let layer = layers[path]!
            entry[path] = layer
            members.append((path, "{\"bits\": \(layer["bits"]!), \"group_size\": \(layer["group_size"]!)}"))
        }
        cfg[k] = entry
        text = text.flatMap { jsonInserting($0, under: k, members) }
    }
    guard let out = text.map({ Data($0.utf8) })
        ?? (try? JSONSerialization.data(withJSONObject: cfg, options: [.prettyPrinted, .sortedKeys]))
    else { return }
    backUpOriginal(cfgURL, raw)
    if (try? out.write(to: cfgURL, options: .atomic)) != nil {
        log("healed config.json: \(layers.count) layer(s) packed at other bits than the default \(bits): \(layers.keys.sorted().prefix(4).joined(separator: ", "))")
    }
}

/// One read-modify-write over tokenizer_config.json, covering both repairs it
/// can need, so the file is snapshotted once and the backup is never a
/// half-healed intermediate.
///
/// swift-transformers still defaults `clean_up_tokenization_spaces` to **true**
/// when a tokenizer config omits it, while transformers/mlx-lm default it to
/// false. That legacy BERT-era heuristic rewrites `" ."` → `"."` (and the same
/// for `,` `!` `?`) inside the *decoder*, which mangles code: a CSS rule
/// indented with eight spaces decodes with seven, and the streaming
/// detokenizer that measured new text by character count swallowed the
/// selector's leading `.` outright. Write the modern default in when the
/// config is silent; an explicit setting is left alone.
///
/// `healTemplate` is false when a sibling file already supplied the chat
/// template — then the copy in here is not the one being rendered, and
/// rewriting it would only churn the file.
func healTokenizerConfig(dir: URL, healTemplate: Bool) {
    let cfg = dir.appendingPathComponent("tokenizer_config.json")
    guard let raw = try? Data(contentsOf: cfg),
        var obj = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any]
    else { return }

    var notes: [String] = []
    // Edited in the file's own text (see `jsonInserting`); rewritten whole
    // only where that cannot be done.
    var text: String? = String(data: raw, encoding: .utf8)
    if healTemplate, let template = obj["chat_template"] as? String,
        let healed = healedJinja(template)
    {
        obj["chat_template"] = healed
        text = text.flatMap { jsonReplacingString($0, key: "chat_template", with: healed) }
        notes.append(
            "jinja comment whitespace semantics (\(template.count) → \(healed.count) chars)")
    }
    if obj["clean_up_tokenization_spaces"] == nil {
        obj["clean_up_tokenization_spaces"] = false
        text = text.flatMap { jsonInserting($0, under: nil, [("clean_up_tokenization_spaces", "false")]) }
        notes.append("clean_up_tokenization_spaces=false (was absent)")
    }
    guard !notes.isEmpty,
        let out = text.map({ Data($0.utf8) })
            ?? (try? JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted, .sortedKeys]))
    else { return }
    backUpOriginal(cfg, raw)
    guard (try? out.write(to: cfg, options: .atomic)) != nil else { return }
    log("healed tokenizer config: " + notes.joined(separator: "; "))
}

/// Streaming detokenizer that only ever emits *verified* new text.
///
/// `NaiveStreamingDetokenizer` derives each piece as
/// `newSegment.suffix(newSegment.count - segment.count)` — a character-count
/// delta that assumes re-decoding a longer run of tokens can only append. A
/// decoder that rewrites earlier characters breaks that assumption silently:
/// the piece then starts at the wrong offset and real characters vanish from
/// the model's output (see `healTokenizerConfig` — one eaten space cost every
/// CSS selector its leading `.`). Taking the delta from the verified common
/// prefix instead makes a rewrite cost at most a repeated tail, never a lost
/// character.
struct SafeStreamingDetokenizer {
    private let tokenizer: any MLXLMCommon.Tokenizer
    private var segmentTokens: [Int] = []
    private var segment = ""

    init(tokenizer: any MLXLMCommon.Tokenizer) {
        self.tokenizer = tokenizer
    }

    mutating func append(token: Int) {
        segmentTokens.append(token)
    }

    /// Restart the window at the token just emitted, exactly like the library
    /// detokenizer: a bounded segment keeps re-decoding cheap.
    private mutating func startNewSegment() {
        guard let last = segmentTokens.last else {
            segmentTokens.removeAll()
            segment = ""
            return
        }
        segmentTokens = [last]
        segment = tokenizer.decode(tokenIds: segmentTokens)
    }

    mutating func next() -> String? {
        let newSegment = tokenizer.decode(tokenIds: segmentTokens)
        // A byte-fallback character split across tokens decodes to U+FFFD
        // until its last byte arrives — hold the piece back rather than
        // emitting a replacement character.
        if newSegment.unicodeScalars.last == "\u{fffd}" { return nil }
        // Compared as Unicode scalars, never as Characters. A Swift Character
        // is a grapheme cluster, and a token that brings a combining scalar —
        // the variation selector after "☀", a skin tone, the next person of a
        // ZWJ family, the second half of a flag — turns the last Character
        // streamed into a different one. Character-wise the old text was then
        // no longer a prefix of the new, the fallback below re-sent the whole
        // cluster, and every such emoji came out doubled: "☀☀️". Scalar-wise
        // it is a plain append of U+FE0F, which joins "☀" where it lands.
        let was = Array(segment.unicodeScalars)
        let now = Array(newSegment.unicodeScalars)
        let common: Int
        if now.count >= was.count && now[..<was.count].elementsEqual(was) {
            common = was.count
        } else {
            // The decoder rewrote text already streamed out. Nothing can be
            // retracted, so re-anchor on the longest common prefix and emit
            // the rest: worst case a character repeats, none is dropped.
            common = zip(now, was).prefix { $0 == $1 }.count
        }
        var scalars = String.UnicodeScalarView()
        scalars.append(contentsOf: now[common...])
        let new = String(scalars)
        if new.isEmpty { return nil }
        if new.hasSuffix("\n") {
            startNewSegment()
        } else {
            segment = newSegment
        }
        return new
    }
}

/// How a turn must be written down for the next prompt to be an APPEND onto
/// the last one — the property the KV cache actually needs. Round two has to
/// BEGIN with round one's prompt followed by exactly the text the model
/// generated on top of it; anything less and the prefix dies at the first
/// assistant turn, which a model whose memory cannot rewind answers by
/// re-reading the whole conversation, every step.
///
/// Two dials, because templates disagree on both:
///
/// - **Who speaks a tool result.** A template decides "does this turn still
///   belong to the request being answered" from the index of the last *user*
///   message, so a result wearing that role can push every assistant turn into
///   "already answered" and get its reasoning dropped.
/// - **Where a turn's thinking lives.** Some templates split it back out of
///   `content`; others (Qwen3.8) read it only from a `reasoning_content` field
///   and render an empty thought for anything stored inline.
///
/// Probed rather than assumed, and ordered so the least invasive shape that
/// works is the one adopted.
struct HistoryShape {
    var toolRole = false
    var reasoningField = false
}

/// The tool an Inkling turn last called: the name before the call's marker,
/// or the one in its JSON when the model left it out there.
func inklingLastCall(_ turn: String) -> String? {
    guard let marker = turn.range(of: "<|content_invoke_tool_json|>", options: .backwards) else { return nil }
    let head = turn[..<marker.lowerBound]
    if let h = head.range(of: "<|message_model|>", options: .backwards) {
        let name = head[h.upperBound...].trimmingCharacters(in: .whitespaces)
        if !name.isEmpty, name.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == "." || $0 == "-" }) {
            return name
        }
    }
    let body = turn[marker.upperBound...]
    let json = body.range(of: "<|end_message|>").map { String(body[..<$0.lowerBound]) } ?? String(body)
    guard let data = json.data(using: .utf8),
        let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else { return nil }
    return obj["name"] as? String
}

/// The chat template applied the way the model's own code would call it. A
/// template that refuses an assistant turn carrying no thinking field — K2
/// Horizon's raises "Assistant message is missing a thinking field" — is given
/// an empty one on each such turn: the shape it renders for a turn that did not
/// reason. Anything else that fails, fails as before.
func applyTemplate(
    _ tokenizer: any MLXLMCommon.Tokenizer, messages: [[String: any Sendable]],
    extra: [String: any Sendable]?
) throws -> [Int] {
    var extra = extra
    // GigaChat 4 reads its thinking switch as `reasoning`.
    if let on = extra?["enable_thinking"], extra?["reasoning"] == nil {
        extra?["reasoning"] = on
    }
    do {
        return try tokenizer.applyChatTemplate(
            messages: messages, tools: nil, additionalContext: extra)
    } catch {
        let filled = filledForTemplate(messages)
        let joined = joinedForTemplate(messages)
        for retry in [filled, joined, joined.flatMap(filledForTemplate)] {
            guard let retry else { continue }
            if let ids = try? tokenizer.applyChatTemplate(
                messages: retry, tools: nil, additionalContext: extra)
            {
                return ids
            }
        }
        throw error
    }
}

/// The messages with user turns that follow one another made one, or nil when
/// none do: a reply stopped before its first word is not kept, so the question
/// after it follows the one before. Gemma 3's and Mistral's templates take
/// turns by turns only and raise on that, and every message in such a
/// conversation failed. Only asked after the template refused the messages.
func joinedForTemplate(_ messages: [[String: any Sendable]]) -> [[String: any Sendable]]? {
    var out: [[String: any Sendable]] = []
    for m in messages {
        if let last = out.last, m["role"] as? String == "user", last["role"] as? String == "user",
            let a = last["content"] as? String, let b = m["content"] as? String
        {
            out[out.count - 1]["content"] = a + "\n\n" + b
        } else {
            out.append(m)
        }
    }
    return out.count < messages.count ? out : nil
}

/// The messages with what a strict template refuses to go without, or nil
/// when nothing was missing: an empty `reasoning_content` on an assistant turn
/// that has none, and a name on a tool result that has neither a name nor a
/// call id. Muse-Glimmer 1.5's template raises on a nameless result ("tool
/// message has no name and no matching tool_call_id"), so the probe found
/// the tool role unusable and every result went in as the user speaking. The
/// name is `tool`, as the llama.cpp engine writes one. Only asked after the
/// template refused the messages as they were, so a template that renders
/// them is given them untouched.
func filledForTemplate(_ messages: [[String: any Sendable]]) -> [[String: any Sendable]]? {
    var filled = false
    let out: [[String: any Sendable]] = messages.map { m in
        var c = m
        switch m["role"] as? String {
        case "assistant" where m["reasoning_content"] == nil && m["reasoning"] == nil:
            c["reasoning_content"] = ""
        case "tool" where m["name"] == nil && m["tool_call_id"] == nil:
            c["name"] = "tool"
        default:
            return m
        }
        filled = true
        return c
    }
    return filled ? out : nil
}

/// The reasoning tag a generation prompt ends on when its template pre-opens
/// the block: `<think>`, or a namespaced one — K2 Horizon opens `<ifm|think>`,
/// `<ifm|think_fast>` or `<ifm|think_faster>` by rung. A closing tag is not an
/// opener, and neither is Gemma 4's `<|think|>` control token, whose pipes wrap
/// the name rather than namespace it. Mirrors the llama.cpp engine's
/// `preopened_think_tag`.
func preopenedThinkTag(_ text: String) -> String? {
    let tail = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard tail.hasSuffix(">"), let lt = tail.range(of: "<", options: .backwards) else { return nil }
    let tag = String(tail[lt.lowerBound...])
    let inner = tag.dropFirst().dropLast()
    var name = Substring(inner)
    if let bar = inner.firstIndex(of: "|") {
        let ns = inner[inner.startIndex ..< bar]
        guard !ns.isEmpty, ns.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else {
            return nil
        }
        name = inner[inner.index(after: bar)...]
    }
    let rung = name.hasPrefix("think_") ? name.dropFirst("think_".count) : ""
    let reasoning =
        name == "think" || (!rung.isEmpty && rung.allSatisfy { $0.isASCII && $0.isLowercase })
    return reasoning ? tag : nil
}

/// What turns reasoning off after a prompt: the close of the block its template
/// already opened, spelled as that template spells an empty one, or a whole
/// empty block where it opened none.
func thinkOffSuffix(_ promptText: String) -> String {
    guard let tag = preopenedThinkTag(promptText) else { return Engine.thinkOffPrefix }
    let closer = "</" + tag.dropFirst()
    // A namespaced tag closes as the template that has an off branch closes
    // it: K2 Horizon's writes `<ifm|think>\n</ifm|think>\n`. Without the
    // line break after it, the MoVA 36B took the closed thought as a place to
    // start reasoning in plain text.
    return tag == "<think>" ? "\n" + closer + "\n\n" : closer + "\n"
}

/// Does the template still render earlier turns the same way once a NEW user
/// question arrives? Qwen's does not — history loses its reasoning block the
/// moment it stops being the current query — and that is what costs a full
/// prefill on the first step of every follow-up.
/// `block` is whatever the template writes after the assistant header for the
/// turn being produced — `<think></think>` for Qwen, a thought channel for
/// Gemma. Probing with it is what makes this work for any markup: a template
/// that keeps history intact renders a stored turn carrying that block exactly
/// as it rendered the live one, and a template that strips reasoning out of
/// history does not.
func templateSurvivesFollowUp(
    _ tokenizer: any MLXLMCommon.Tokenizer, extra: [String: any Sendable]?, block: String
) -> Bool {
    func render(_ msgs: [[String: any Sendable]]) -> String? {
        guard
            let ids = try? applyTemplate(tokenizer, messages: msgs, extra: extra)
        else { return nil }
        return tokenizer.decode(tokenIds: ids, skipSpecialTokens: false)
    }
    let turn: [[String: any Sendable]] = [
        ["role": "user", "content": "q1"],
        ["role": "assistant", "content": block + "PROBE_ANS"],
    ]
    guard let first = render(turn),
        let second = render(turn + [["role": "user", "content": "q2"]])
    else { return true }
    // The probe's own answer missing from the render means the template threw
    // the turn away rather than rendering it — Gemma does exactly that to a
    // reasoning block it considers unterminated. That is the opposite of
    // surviving, and reading it as "nothing to see" is how this came back clean
    // for a model whose cache died on every follow-up.
    guard let cut = first.range(of: "PROBE_ANS", options: .backwards) else { return false }
    return second.hasPrefix(String(first[first.startIndex ..< cut.upperBound]))
}

/// What a thinking-off prompt writes after the assistant header — the block the
/// model continues from, and therefore the block a STORED assistant turn has to
/// carry for the next prompt to be an append of this one. Without it the common
/// prefix ends at the header and the whole conversation is re-read every turn.
///
/// Discovered from the template rather than named, because the block is not one
/// string: Qwen writes `<think>\n\n</think>\n\n`, Gemma writes
/// `<|channel>thought\n<channel|>`, and a template that writes nothing must get
/// nothing added. The answer is then VERIFIED by rendering a turn that carries
/// it — templates that refuse to re-emit the block for historical turns (Qwen's
/// `last_query_index` gate) strip whatever the content holds, and for those the
/// honest answer is the empty string.
/// A conversation rendered one message at a time, learned from the template.
///
/// Qwen's template decides how to render an assistant turn from WHERE it sits:
/// everything before the newest user question is history and loses its reasoning
/// block. So the moment a follow-up question arrives, every earlier turn renders
/// differently and the prompt stops being an append of the last one — a 7856
/// character transcript diverging 161 characters in, which costs a full prefill
/// on every new question. llama.cpp never had this: it renders each message
/// verbatim through its own ChatML fallback, which is what ships today for
/// these same models and what makes its cross-turn reuse 99%.
///
/// This learns the per-role scaffolding from the template's own output and then
/// lays messages out with it, so position stops mattering. It is only trusted
/// when it reproduces the template's own token ids exactly (see `learn`), and
/// only used when the template has already been shown to break the invariant —
/// the alternative there is a guaranteed full re-prefill.
struct LearnedLayout {
    var head = ""
    var open: [String: String] = [:]
    var close: [String: String] = [:]
    var genTail = ""

    /// The part of the generation tail that sits AFTER the assistant header —
    /// the reasoning block the model continues from. A stored turn has to carry
    /// it, or the next prompt stops being an append; `turnPrefix` is what puts
    /// it there.
    func turnPrefix() -> String {
        guard let head = open["assistant"], genTail.hasPrefix(head) else { return "" }
        return String(genTail.dropFirst(head.count))
    }

    /// The assistant's role header alone: where a generated turn's ids
    /// begin, in the prompt it was generated from and in a later prompt that
    /// carries it. To the first line break — a thinking template can fold a
    /// whole empty thought block into what it writes after `assistant\n`, and
    /// that block is the first thing the turn's body replaces, because the
    /// prompt the turn was generated from wrote a DIFFERENT one there (an
    /// opened thought, not a closed empty one) — and no further than the
    /// generation prompt goes. ATEM's header has no line break: a stored turn
    /// opens `<|start|>assistant to=user<|message|>`, the generation prompt
    /// stops at `<|start|>assistant`, and the model writes the recipient. Taken
    /// whole, a Muse-Glimmer turn's record went in after a `to=user` header of
    /// its own, and the block the prompt ended on was measured from an earlier
    /// turn's header, with everything between.
    func replayHeader() -> String {
        let full = open["assistant"] ?? ""
        let line = full.firstIndex(of: "\n").map { String(full[...$0]) } ?? full
        let shared = String(zip(full, genTail).prefix { $0 == $1 }.map(\.0))
        return !shared.isEmpty && shared.count < line.count ? shared : line
    }

    func render(_ msgs: [(role: String, content: String)]) -> String {
        // A template may open the prompt differently depending on whether a
        // system message starts it — Gemma emits a system block for thinking
        // even when there is nothing to put in it — so the system opening
        // carries everything before its own content and the plain head is used
        // only when no system message leads.
        var out = msgs.first?.role == "system" ? "" : head
        for m in msgs {
            out += (open[m.role] ?? open["user"] ?? "") + m.content
            out += (close[m.role] ?? close["user"] ?? "")
        }
        return out + genTail
    }

    /// Learn the layout, then prove it: the learned rendering of a probe
    /// conversation must tokenize to exactly what the template produces for the
    /// same conversation. Anything less and this returns nil, because a prompt
    /// that merely looks right is a prompt the model was not trained on.
    static func learn(
        _ tokenizer: any MLXLMCommon.Tokenizer, extra: [String: any Sendable]?
    ) -> LearnedLayout? {
        func render(_ msgs: [[String: any Sendable]]) -> String? {
            guard
                let ids = try? applyTemplate(tokenizer, messages: msgs, extra: extra)
            else { return nil }
            return tokenizer.decode(tokenIds: ids, skipSpecialTokens: false)
        }
        func msg(_ role: String, _ c: String) -> [String: any Sendable] {
            ["role": role, "content": c]
        }
        let u1 = "PROBE_U1"
        // Two same-role messages isolate one message's scaffolding: what the
        // second render has beyond the first, minus the generation tail, is
        // exactly one rendered message.
        guard let r1 = render([msg("user", u1)]),
            let r2 = render([msg("user", u1), msg("user", "PROBE_U2")])
        else { return nil }
        let shared = String(r1.prefix(zip(r1, r2).prefix { $0 == $1 }.count))
        let genTail = String(r1.dropFirst(shared.count))
        var seg = String(r2.dropFirst(shared.count))
        seg.removeLast(genTail.count)
        guard let hit = seg.range(of: "PROBE_U2") else { return nil }

        var out = LearnedLayout()
        out.genTail = genTail
        out.open["user"] = String(seg[seg.startIndex ..< hit.lowerBound])
        out.close["user"] = String(seg[hit.upperBound...])
        // `shared` is the head plus the first user message laid out the same way.
        let firstUser = out.open["user"]! + u1 + out.close["user"]!
        out.head = String(shared.dropLast(firstUser.count))

        // The other roles. An assistant turn is read from a HISTORY position —
        // one with a user message after it — because that is where the template
        // shows the bare scaffolding. Read from the live position it would come
        // back wrapped in a reasoning block, and a stored turn that carries its
        // own would then be rendered inside a second one. The block belongs to
        // the content, added by `turnPrefix`, exactly as it is on llama.cpp.
        for role in ["assistant", "tool"] {
            let mark = "PROBE_\(role.uppercased())"
            guard
                let r = render([msg("user", u1), msg(role, mark), msg("user", "PROBE_TAILQ")])
            else { continue }
            guard let h = r.range(of: mark), let nextQ = r.range(of: "PROBE_TAILQ") else { continue }
            // Everything from the end of the first user message to the marker.
            let afterFirst = shared.count
            guard r.count > afterFirst, r.index(r.startIndex, offsetBy: afterFirst) <= h.lowerBound
            else { continue }
            out.open[role] = String(r[r.index(r.startIndex, offsetBy: afterFirst) ..< h.lowerBound])
            // …and from the marker to wherever the next message begins.
            let afterMark = String(r[h.upperBound ..< nextQ.lowerBound])
            guard let userOpen = out.open["user"], afterMark.hasSuffix(userOpen) else { continue }
            out.close[role] = String(afterMark.dropLast(userOpen.count))
        }
        if let r = render([msg("system", "PROBE_SYS"), msg("user", u1)]),
            let h = r.range(of: "PROBE_SYS")
        {
            out.open["system"] = String(r[r.startIndex ..< h.lowerBound])
            if let uOpen = out.open["user"],
                let uPos = r.range(of: u1),
                case let between = String(r[h.upperBound ..< uPos.lowerBound]),
                between.hasSuffix(uOpen)
            {
                out.close["system"] = String(between.dropLast(uOpen.count))
            }
        }

        // Proof. Not "reproduce the template everywhere" — the whole point is to
        // stop it rewriting history — but "reproduce it wherever it is not
        // rewriting anything". Both shapes below are ones the template renders
        // one way only, and the ids must match, since markup that merely looks
        // right can still tokenize differently and miss the cache.
        func matches(_ conv: [(role: String, content: String)]) -> Bool {
            guard
                let expected = try? applyTemplate(
                    tokenizer, messages: conv.map { msg($0.role, $0.content) }, extra: extra)
            else { return false }
            return tokenizer.encode(text: out.render(conv), addSpecialTokens: false) == expected
        }
        let m1 = matches([("system", "PROBE_S"), ("user", "PROBE_A")])
        let m2 = matches([("user", "PROBE_A"), ("assistant", "PROBE_B"), ("user", "PROBE_C")])
        if !m1 || !m2 {
            return nil
        }

        return out
    }
}

/// Does a stored assistant turn keep the reasoning it was written with?
///
/// This is the question that decides whether a template can reproduce its own
/// live prompt, and asking it any other way misses cases. Reading only the
/// generation tail does: with thinking ON Gemma's tail is a bare assistant
/// header — the model opens its own channel — so there is no block to probe
/// with, the check waved it through, and every follow-up re-read the
/// conversation anyway because the template drops the channel from history.
///
/// `emptyBlock` is the same span the template writes when thinking is OFF, which
/// is where the markup is legible: a complete, empty reasoning span. Splitting
/// it at its closing tag gives the opener and closer this model reasons in —
/// `<think>…</think>` for Qwen, a thought channel for Gemma — and a turn built
/// from them is the shape a real one has.
func templateKeepsStoredReasoning(
    _ tokenizer: any MLXLMCommon.Tokenizer, extra: [String: any Sendable]?, emptyBlock: String
) -> Bool {
    guard let close = emptyBlock.range(of: "<", options: .backwards),
        close.lowerBound > emptyBlock.startIndex
    else { return true }
    let opener = String(emptyBlock[emptyBlock.startIndex ..< close.lowerBound])
    let closer = String(emptyBlock[close.lowerBound...])
    let stored = opener + "PROBE_REASON" + closer + "PROBE_ANS"
    guard
        let ids = try? applyTemplate(
            tokenizer,
            messages: [
                ["role": "user", "content": "q1"],
                ["role": "assistant", "content": stored],
                ["role": "user", "content": "q2"],
            ], extra: extra)
    else { return true }
    return tokenizer.decode(tokenIds: ids, skipSpecialTokens: false).contains("PROBE_REASON")
}

func probeTurnPrefix(
    _ tokenizer: any MLXLMCommon.Tokenizer, extra: [String: any Sendable]?,
    appendsOwnBlock: Bool
) -> String {
    func render(_ msgs: [[String: any Sendable]]) -> String? {
        guard
            let ids = try? applyTemplate(tokenizer, messages: msgs, extra: extra)
        else { return nil }
        let text = tokenizer.decode(tokenIds: ids, skipSpecialTokens: false)
        // A template without the kwarg never writes a block; the sidecar adds
        // one after rendering, so the probe has to model that same step.
        return appendsOwnBlock ? text + thinkOffSuffix(text) : text
    }
    let opening: [[String: any Sendable]] = [["role": "user", "content": "q"]]
    let follow: [[String: any Sendable]] = [["role": "user", "content": "q2"]]
    let marker = "PROBE_ANSWER"
    guard let first = render(opening),
        let stored = render(opening + [["role": "assistant", "content": marker]] + follow)
    else { return "" }
    // Where the live prompt and the stored rendering part company is the header;
    // everything the live prompt has past that point is the block.
    let common = zip(first, stored).prefix { $0 == $1 }.count
    let prefix = String(first.dropFirst(common))
    guard !prefix.isEmpty else { return "" }
    guard
        let verify = render(
            opening + [["role": "assistant", "content": prefix + marker]] + follow),
        verify.hasPrefix(first + marker)
    else { return "" }
    return prefix
}

func probeHistoryShape(_ tokenizer: any MLXLMCommon.Tokenizer) -> HistoryShape {
    let reasoning = "PROBE_REASONING"
    let answer = "PROBE_ANSWER"
    // Render the way generation actually will — a template asked without
    // `enable_thinking` takes its no-reasoning branch, and the probe would then
    // be measuring a prompt shape that never occurs.
    func render(_ messages: [[String: any Sendable]]) -> String? {
        guard
            let ids = try? applyTemplate(
                tokenizer, messages: messages, extra: ["enable_thinking": true])
        else { return nil }
        return tokenizer.decode(tokenIds: ids)
    }
    let opening: [[String: any Sendable]] = [
        ["role": "system", "content": "s"],
        ["role": "user", "content": "q"],
    ]
    guard let first = render(opening) else { return HistoryShape() }
    // The stored turn always carries the opening tag; what the model *generated*
    // does not when the template pre-opened it. Both conventions exist (Qwen3.5
    // pre-opens, Qwen3 emits the tag itself).
    // In the model's own tag: K2 Horizon reasons in `<ifm|think>`, and a
    // `<think>` in its stored turn would be text to its template.
    let preopened = preopenedThinkTag(first)
    let tag = preopened ?? "<think>"
    let closeTag = "</" + tag.dropFirst()
    let reasonedInTag = "\(reasoning)\n\(closeTag)\n\n\(answer)"
    var inlineContent = tag + "\n" + reasonedInTag
    var generated = preopened != nil ? reasonedInTag : inlineContent
    // ATEM addresses spans to a recipient instead of tagging them, so a turn
    // that reasoned looks nothing like the `<think>` spelling above and every
    // shape would fail to append. The generation prompt stops after
    // `<|start|>assistant`, so what the model emits begins at the recipient.
    if first.hasSuffix("<|start|>assistant") {
        generated =
            " to=self<|message|>\(reasoning)<|eom|><|start|>assistant to=user<|message|>\(answer)"
        inlineContent = generated
    }

    let probeResult = "PROBE_TOOL_RESULT"
    /// `settled`: compare against the template's own rendering of the stored
    /// turn instead of the spelling guessed above — for a template that
    /// normalises the whitespace around reasoning (K2 Horizon's), where no
    /// guess reproduces it and every shape failed for a reason that says
    /// nothing about the role or the field. Only asked when no shape passes
    /// as generated, so a model that did keeps the shape it had.
    func appends(toolRole: Bool, reasoningField: Bool, settled: Bool = false) -> Bool {
        var turn: [String: any Sendable] = ["role": "assistant"]
        if reasoningField {
            turn["content"] = answer
            turn["reasoning_content"] = reasoning
        } else {
            turn["content"] = inlineContent
        }
        let second =
            opening + [turn, ["role": toolRole ? "tool" : "user", "content": probeResult]]
        guard let p = render(second) else { return false }
        if settled {
            // The template always appends its generation prompt, so the turn as
            // it settles is what precedes the tail it shares with `first`.
            guard let own = render(opening + [turn]), own.hasPrefix(first) else { return false }
            let tail = zip(first.reversed(), own.reversed()).prefix { $0 == $1 }.count
            let body = String(own.dropLast(tail))
            return body.contains(answer) && p.hasPrefix(body) && p.contains(probeResult)
        }
        // The turn has to APPEND — anything else and every round re-reads the
        // conversation — and the result has to actually be in there. A template
        // with no branch for a role can drop the message instead of failing,
        // which appends perfectly well and hands the model nothing.
        return p.hasPrefix(first + generated) && p.contains(probeResult)
    }
    // Most faithful FIRST. Both orders append on a Qwen3.5-family template, and
    // taking the least invasive one — which is what this used to do — put every
    // tool result in as plain user text. That template reads a tool result only
    // when it arrives in the tool role: it scans backwards for the last real
    // user query, skipping the tool turns, and everything downstream of that
    // scan (which reasoning survives, and what the model was TRAINED to treat
    // as its own output rather than as the user speaking) then keys off the
    // wrong message. The symptom is a model that announces the user has sent a
    // new request, halfway through working on the old one.
    for shape in [
        HistoryShape(toolRole: true, reasoningField: true),
        HistoryShape(toolRole: true, reasoningField: false),
        HistoryShape(toolRole: false, reasoningField: true),
        HistoryShape(toolRole: false, reasoningField: false),
    ] where appends(toolRole: shape.toolRole, reasoningField: shape.reasoningField) {
        return shape
    }
    for shape in [
        HistoryShape(toolRole: true, reasoningField: true),
        HistoryShape(toolRole: true, reasoningField: false),
        HistoryShape(toolRole: false, reasoningField: true),
        HistoryShape(toolRole: false, reasoningField: false),
    ] where appends(toolRole: shape.toolRole, reasoningField: shape.reasoningField, settled: true) {
        return shape
    }
    return HistoryShape()
}

/// An ATEM turn (Muse-Glimmer) cut as the app cuts it (`normalizeChannels`,
/// `thinkPart`, `stripThink`): each span addressed `to=self` is thought, each
/// trimmed and joined by a blank line, and every other span — to the user, to
/// commentary — is answer, run together; the span ends (`<|eom|>`, `<|eot|>`)
/// are neither. Nil for a turn that is not ATEM. The turn's record has to be
/// found under the thought and answer the app stores it as: keyed only by the
/// `<think>` cut, a Glimmer turn was never found, and a prompt with a picture
/// in it — rendered by the processor, which drops the stored thought — no
/// longer matched the cache at that turn; past the 2,048-token sliding window
/// the cache cannot go back, and every turn read the conversation and its
/// pictures again from the start.
func atemSplit(_ whole: String) -> (reasoning: String, answer: String)? {
    let header = #"^[ \t]*to=[\w.*-]+[ \t]*<\|message\|>"#
    guard whole.range(of: header, options: .regularExpression) != nil else { return nil }
    let ends = ["<|eom|>", "<|eot|>", "<|end|>", "<|return|>"]
    func unmarked(_ s: Substring) -> String {
        ends.reduce(String(s)) { $0.replacingOccurrences(of: $1, with: "") }
    }
    var thoughts: [String] = []
    var answer = ""
    for span in whole.components(separatedBy: "<|start|>assistant") {
        guard let h = span.range(of: header, options: .regularExpression) else {
            answer += unmarked(Substring(span))
            continue
        }
        let to = span[h].trimmingCharacters(in: .whitespaces).dropFirst(3)
            .prefix { $0 != " " && $0 != "\t" && $0 != "<" }
        let body = span[h.upperBound...]
        guard to == "self" else {
            answer += unmarked(body)
            continue
        }
        // A thought ends at its span's end; anything after it in the span is
        // text, as the app reads it.
        let close = ends.compactMap { body.range(of: $0) }.min { $0.lowerBound < $1.lowerBound }
        thoughts.append(
            String(close.map { body[..<$0.lowerBound] } ?? body)
                .trimmingCharacters(in: .whitespacesAndNewlines))
        if let close { answer += unmarked(body[close.upperBound...]) }
    }
    return (thoughts.filter { !$0.isEmpty }.joined(separator: "\n\n"), answer)
}

/// Cheap identity for an image file (path + size + mtime) — mirrors the GGUF
/// engine's `image_cache_key`.
/// First index at which `needle` occurs in `hay` at or after `from`.
func firstIndex(of needle: [Int], in hay: [Int], from: Int) -> Int? {
    guard !needle.isEmpty, hay.count >= needle.count else { return nil }
    var i = max(0, from)
    while i + needle.count <= hay.count {
        if Array(hay[i ..< i + needle.count]) == needle { return i }
        i += 1
    }
    return nil
}

func imageKey(_ path: String) -> String {
    let attrs = try? FileManager.default.attributesOfItem(atPath: path)
    let size = (attrs?[.size] as? UInt64) ?? 0
    let mtime = (attrs?[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
    return "\(path)|\(size)|\(mtime)"
}

func readJSON(_ url: URL) -> [String: Any]? {
    guard let data = try? Data(contentsOf: url) else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
}

/// The bytes of a checkpoint file's tensors that a model's parameter count
/// leaves out: its per-layer embedding tables — a lookup, not weights a token
/// runs through (Gemma's E models' `embed_tokens_per_layer`: "E4B" is 4B
/// effective; Qwen4's n-gram table, 20.5B of the 56B its 35B-A3B holds) — and
/// multi-token-prediction layers, a draft head beside the model. Read from the
/// safetensors header; 0 when it cannot be.
func uncountedBytes(_ file: URL) -> UInt64 {
    guard let h = try? FileHandle(forReadingFrom: file) else { return 0 }
    defer { try? h.close() }
    guard let lenData = try? h.read(upToCount: 8), lenData.count == 8 else { return 0 }
    let len = lenData.withUnsafeBytes { UInt64(littleEndian: $0.loadUnaligned(as: UInt64.self)) }
    guard len > 0, len < 200_000_000, let json = try? h.read(upToCount: Int(len)),
        let header = (try? JSONSerialization.jsonObject(with: json)) as? [String: Any]
    else { return 0 }
    var bytes: UInt64 = 0
    for (key, value) in header where key != "__metadata__" {
        let lookup = key.contains("embed_tokens_per_layer") || key.contains("ngram_embedding")
        let draft = key.hasPrefix("mtp.") || key.contains(".mtp.")
        guard lookup || draft, let t = value as? [String: Any],
            let o = t["data_offsets"] as? [NSNumber], o.count == 2, o[1].uint64Value >= o[0].uint64Value
        else { continue }
        bytes += o[1].uint64Value - o[0].uint64Value
    }
    return bytes
}

func inspectModelDir(_ dir: URL) -> ModelMeta {
    var meta = ModelMeta()
    let cfg = readJSON(dir.appendingPathComponent("config.json")) ?? [:]
    // Some VLM configs nest the text model under text_config.
    let text = (cfg["text_config"] as? [String: Any]) ?? cfg
    meta.arch = cfg["model_type"] as? String
    meta.nLayer = text["num_hidden_layers"] as? Int
    meta.nEmbd = text["hidden_size"] as? Int
    meta.nCtxTrain = (text["max_position_embeddings"] as? Int) ?? (text["model_max_length"] as? Int)
    if let q = cfg["quantization"] as? [String: Any] {
        meta.quantBits = q["bits"] as? Int
        meta.quantGroup = q["group_size"] as? Int ?? 64
    }
    // A vision tower is a configuration of one: LFM3's text model carries an
    // empty `vision_config`, and was taken for a model with pictures whose
    // processor was missing, loaded with a warning saying so.
    meta.multimodal = (cfg["vision_config"] as? [String: Any]).map { !$0.isEmpty } ?? false
    meta.imageTokenId = (cfg["image_token_id"] ?? cfg["image_token_index"]) as? Int
    meta.videoTokenId = (cfg["video_token_id"] ?? cfg["video_token_index"]) as? Int

    if let files = try? FileManager.default.contentsOfDirectory(
        at: dir, includingPropertiesForKeys: [.fileSizeKey])
    {
        for f in files where f.pathExtension == "safetensors" {
            let size = (try? f.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
            meta.sizeBytes += UInt64(size)
            meta.uncountedBytes += uncountedBytes(f)
        }
    }

    // Chat template lives either in tokenizer_config.json or a sibling
    // chat_template.jinja. Only scanned for capability flags — the actual
    // templating is swift-transformers' job.
    var template = ""
    if let tc = readJSON(dir.appendingPathComponent("tokenizer_config.json")),
        let t = tc["chat_template"] as? String
    {
        template = t
    } else if let t = try? String(
        contentsOf: dir.appendingPathComponent("chat_template.jinja"), encoding: .utf8)
    {
        template = t
    }
    meta.hasChatTemplate = !template.isEmpty
    meta.family = TurnFamily(template: template)
    if meta.family == .gigachat4 {
        // Rendered natively (`gigachat4Prompt`): the template's probes cannot
        // run, and what they would find is known — a result has a tool turn
        // of its own, and thinking has a switch.
        meta.supportsThinking = true
    }
    // GigaChat 4's switch is `reasoning`, which `applyTemplate` passes along
    // wherever `enable_thinking` is given.
    meta.thinkArg = template.contains("enable_thinking") || template.contains("reasoning is not defined")
    meta.keepsThinkingOnRequest = template.contains("preserve_thinking")
    meta.inkling = template.contains("<|message_model|>") && template.contains("<|content_invoke_tool_json|>")
    // Inkling's config does not name its image token; the model's default.
    if meta.inkling, meta.multimodal, meta.imageTokenId == nil { meta.imageTokenId = 200_054 }
    // ATEM (Muse Glimmer) renders its rung into a sentence instead of
    // branching on each name, so the ladder cannot be read back out of the
    // template — these four are the protocol's.
    if template.contains("reasoning_strength") {
        meta.effortLevels = ["low", "medium", "high", "xhigh"]
        meta.effortKwarg = "reasoning_strength"
    } else if template.contains("reasoning_effort") {
        // Whichever of the four rungs the template names: Qwen3.8 takes
        // low/medium/xhigh, K2 Horizon and gpt-oss low/medium/high.
        meta.effortLevels = ["low", "medium", "high", "xhigh"].filter {
            template.contains("'\($0)'") || template.contains("\"\($0)\"")
        }
        meta.effortKwarg = "reasoning_effort"
    }
    meta.undated = template.contains("current_date | default(") && template.contains("if current_date")
    let archLower = (meta.arch ?? "").lowercased()
    // A rung ladder is itself a thinking model: ATEM reasons in a channel of
    // its own, with neither a `<think>` tag nor an `enable_thinking` switch to
    // recognise it by.
    meta.supportsThinking =
        template.contains("<think>") || meta.thinkArg || archLower.contains("qwen3")
        || !meta.effortLevels.isEmpty
    meta.supportsTools = template.contains("tool_call") || template.contains("tools")
    return meta
}

// MARK: - engine

final class Engine: @unchecked Sendable {
    var container: ModelContainer?
    /// The checkpoint's multi-token-prediction head, when it ships one.
    var mtp: MTPSetup?
    var meta = ModelMeta()
    var modelDir: URL?
    var nCtxCap = 0
    /// What a context token costs this model (`ContextCost.perToken`); 0 when
    /// it could not be measured.
    var tokenCost = 0
    let cancelFlag = Flag()
    /// The chat's Skip: the close of the thought the reply is in, given to
    /// the model as its next tokens (see `decode`).
    let skipThought = Slot()
    /// Chat's think floor (experimental): see `decode`.
    let thinkFloor = FloorSlot()

    /// Prompt tokens currently materialized in `kvCache` with positions this
    /// engine computed itself (the cache also holds the sampled tokens past
    /// this list, but those were written by the library's decode loop, whose
    /// M-RoPE positions drift after images — the next turn trims them away
    /// and re-evaluates that text instead of trusting them).
    var kvCache: [KVCache]? {
        // Its points are of this cache and no other.
        didSet { if case .none = kvCache { points.removeAll() } }
    }
    var kvTokens: [Int] = []
    /// Inkling: the text of what the cache holds, as scalars, and its ids —
    /// what the next prompt starts from (see `inklingPrompt`).
    var inklingAnchor: (text: [Unicode.Scalar], ids: [Int])?
    /// Exact number of tokens materialized in `kvCache` (prompt + decoded).
    /// Tracked here because the caches themselves can't be trusted for this:
    /// hybrid models put a MambaCache at layer 0 whose `offset` never
    /// advances, so `cache.first.offset` reads 0 forever — the old code
    /// concluded "nothing to trim" and appended a NEW conversation on top of
    /// the previous one's KV (cross-conversation contamination).
    var kvEvaluated = 0
    /// Identity keys (path|size|mtime) of the images baked into `kvCache`,
    /// in prompt order — the analogue of the GGUF engine's media cache.
    /// Image placeholder tokens are identical for different pictures, so
    /// token equality alone proves nothing about the pixels behind them.
    var kvImageKeys: [String] = []
    /// M-RoPE continuation state (ropeDeltas) from the last prefill chunk.
    /// VLM-factory models compute image-aware positions once per sequence
    /// and continue linearly from this; resuming a trimmed cache without it
    /// would restart positions at zero.
    var kvState: LMOutput.State?
    /// The exact tokens a turn this engine generated occupies in the KV — the
    /// reasoning block the prompt ended with, then the ids the model produced.
    ///
    /// Keyed by the text the app will store for that turn. Re-encoding that
    /// text is NOT the inverse of generating it: the model emits tokens one at
    /// a time, and encoding the finished string is greedy, so the two disagree
    /// wherever a word could be split more than one way. Measured on
    /// Qwen3.5 2B, the word "Chaty" came back as [1106, 48289] from the model
    /// and [15213, 88] from the encoder — one token pair into the previous
    /// turn, the prefix was gone, and a model whose cache cannot be rewound
    /// discarded all of it. Replaying what the model actually produced removes
    /// the whole class.
    var turnIds: [String: [Int]] = [:]
    /// The record keys the current prompt's stored turns answer to, gathered
    /// while it is replayed; nil when it carried none (a title or summary
    /// pass). A record lives exactly as long as its turn is still in the
    /// conversation — see `finish`.
    var liveTurnKeys: Set<String>? = nil
    /// Bounded: a long session must not grow this without limit.
    var turnOrder: [String] = []
    /// The block the CURRENT prompt ends with, so the turn it produces can be
    /// recorded whole.
    var pendingBlock: [Int] = []
    /// The turn records the conversation in `kvCache` replays from: kept
    /// while it is set aside, so going back to it replays what it holds.
    var kvTurnKeys: Set<String> = []
    /// The records of the conversation a side generation set aside for the
    /// time it runs (see `generate`).
    var outerTurnKeys: Set<String> = []

    /// A conversation's cache set aside while another runs, as it was —
    /// going back to it goes on from where it was, not from the start. Kept
    /// by reference: a cache set aside is not written to again until it is
    /// taken up. The app's other engine does the same (kvkeep.rs).
    struct Aside {
        /// Nil: on disk only, in `disk`.
        var cache: [KVCache]?
        var tokens: [Int]
        var evaluated: Int
        var imageKeys: [String]
        var state: LMOutput.State?
        var anchor: (text: [Unicode.Scalar], ids: [Int])?
        var turnKeys: Set<String>
        /// On disk, its points without their layers (read back with it).
        var points: [Point]
        /// Memory it holds.
        var bytes: Int
        var used: UInt64
        /// Whether its cache can be cut back (known without reading it).
        var trimmable: Bool
        /// Where it is on disk, if it is.
        var disk: KeepDisk?
        /// Whose it is: the conversation or Code session that last went on
        /// from it (`WireParams.keepTag`), for the model menu.
        var tag: String?
        /// When it was set aside, in ms since the epoch.
        var at: UInt64
        /// No conversation: what every new one of a kind begins with, read
        /// once and gone on from by each — copied, never taken out of here
        /// (kvkeep.rs's `Aside::opening`).
        var opening = false
    }
    static let maxOpenings = 3
    /// This model's folder in the store (see KeepStore.swift); nil, nothing
    /// is kept on disk.
    var store: KeepStore?
    /// Whose the conversation in `kvCache` is (see `Aside.tag`).
    var kvTag: String?
    /// The conversation in `kvCache` was deleted (`forgetKept`): it is
    /// neither set aside nor saved, until a turn makes it another's.
    var kvGone = false

    /// A place in the conversation in `kvCache` that a cache which cannot be
    /// cut back (a hybrid model's: Qwen3.5/3.8, Inkling 2) can go back to —
    /// what a regenerated answer or an edited question goes back to, instead
    /// of the whole conversation read again. Its recurrent layers' state
    /// there, shared with the cache until the cache moves on; its attention
    /// layers (nil) are cut back to it. `boundary`: where a turn's new text
    /// began, which a prompt can be encoded on from (`inklingPrompt`).
    struct Point {
        var n: Int
        var layers: [KVCache?]
        var state: LMOutput.State?
        var boundary: Bool
        var bytes: Int
    }
    var points: [Point] = []
    static let maxPoints = 8
    static let pointStep = 8192
    var asides: [Aside] = []
    var asideClock: UInt64 = 0
    /// What a cache must lose to be set aside, and a set-aside one must give
    /// beyond the cache in place to be taken up.
    static let keepMin = 256
    /// The most the caches set aside come to, and what is left free whatever
    /// is set aside — as the llama.cpp engine's on a Mac (`FREE_RESERVE`): an
    /// automatic context leaves a 48 GB Mac 2 to 4 GB, and 4 kept clear left
    /// nothing to set aside.
    static let asideCap = 8 << 30
    static let freeReserve = 1 << 30

    static let prefillChunk = 512
    /// What a `prepare` call is given: each model's own chunk boundaries as
    /// they were before mlx-swift-lm balanced them, and so the outputs (and
    /// cache) they gave — a conversation resumed from cache must read on as
    /// it was written.
    static let legacyPrefill = PrefillParameters(chunking: .remainder)
    /// The smallest a prefill chunk gets when memory is short (see
    /// `nextPrefillChunk`), and the scratch room it keeps clear of the
    /// working set.
    static let minPrefillChunk = 32
    static let prefillHeadroom = 256 << 20
    /// Room left beside the weights and the cache for a reply's own working
    /// memory, a side generation's small cache and a picture's encoding.
    static let contextHeadroom = 1 << 30
    /// What a context token is budgeted at, over what its cache costs: the
    /// rest is the scratch a prefill needs at that length in small chunks.
    /// Measured on Qwen3.6 35B-A3B mxfp8 (34 GB) on a 48 GB Mac, Code mode:
    /// past 103k tokens a 512-token chunk's scratch took the GPU over its
    /// working set, macOS paged it out, and decoding fell from 23 to 3 tok/s
    /// and stayed there.
    static let contextTokenFactor = 1.3
    /// The GPU's working set (Metal's recommendedMaxWorkingSetSize): what the
    /// weights, the cache and a prefill's scratch have to fit in. Past it
    /// macOS pages GPU memory — decoding slows to a crawl, and a command
    /// buffer that runs out of memory hands back garbage.
    var workingSet = 0
    /// A prefill's scratch per query token per context token, as last
    /// measured on this model (see `nextPrefillChunk`) — kept across turns, so
    /// a turn that resumes a long cache sizes its first chunk with it.
    var scratchPerPair = 0.0
    /// Only bother the UI with prefill events for prompts big enough to have
    /// a visible gap (mirrors the llama.cpp engine's behaviour).
    static let prefillEventThreshold = 256

    /// What a context costs: per token as it is budgeted (the cache's growth
    /// times `contextTokenFactor`), and what the cache holds at any length.
    struct ContextCost: Sendable {
        let perToken: Int
        let fixed: Int
    }

    /// This model's `ContextCost`, measured (`probeCacheGrowth`). Nil when the
    /// cache cannot be measured.
    static func contextCost(_ context: ModelContext) -> ContextCost? {
        guard let growth = probeCacheGrowth(context), growth.perToken > 0 else { return nil }
        return ContextCost(
            perToken: Int((Double(growth.perToken) * contextTokenFactor).rounded(.up)), fixed: growth.fixed)
    }

    /// The context the GPU can carry beside the weights: what the working set
    /// leaves once the weights, the cache's fixed part and some headroom are
    /// in, divided by what the cache costs per token. Nil when the working
    /// set is unknown.
    static func contextThatFits(_ context: ModelContext, cost: ContextCost, workingSet: Int) -> Int? {
        guard workingSet > 0 else { return nil }
        let paramBytes = context.model.parameters().flattened().reduce(0) { $0 + $1.1.nbytes }
        let weights = max(Memory.activeMemory, paramBytes)
        let room = workingSet - weights - cost.fixed - contextHeadroom
        let fits = max(4096, room / cost.perToken / 1024 * 1024)
        log(
            "context fit: weights \(weights >> 20) MB, cache \(cost.perToken) B/token budgeted"
                + " + \(cost.fixed >> 20) MB fixed, working set \(workingSet >> 20) MB -> \(fits) tokens")
        return fits
    }

    /// The context the memory free right now holds, at `cost`: what macOS can
    /// hand out without paging (`reclaimableMemory`, read with the weights
    /// already in). The working set is what the GPU may use; this is what the
    /// machine has to give today, with other programs holding some of it.
    /// `nCtx` itself while its cache fits in that; else what it holds less the
    /// cache's fixed part and the same headroom. The headroom is kept when
    /// there is cutting to do, not taken off a context that fits: free memory
    /// moves a little from one load to the next, and a context that moved with
    /// it would be a little shorter, and said so, every time. Nil when it
    /// cannot be read.
    static func contextFreeToday(_ nCtx: Int, cost: ContextCost) -> Int? {
        guard let free = reclaimableMemory() else { return nil }
        if cost.fixed + nCtx * cost.perToken <= free { return nCtx }
        return max(4096, (free - cost.fixed - contextHeadroom) / cost.perToken / 1024 * 1024)
    }

    /// Bytes macOS can hand a new allocation without compressing or swapping
    /// anything: free pages, file-backed ones (the file cache, dropped first)
    /// and purgeable ones — not the anonymous memory other programs hold. The
    /// app's engine reads the same (`gpu::reclaimable_memory`).
    static func reclaimableMemory() -> Int? {
        var stats = vm_statistics64()
        var count = mach_msg_type_number_t(
            MemoryLayout<vm_statistics64_data_t>.size / MemoryLayout<integer_t>.size)
        let ok = withUnsafeMutablePointer(to: &stats) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                host_statistics64(mach_host_self(), HOST_VM_INFO64, $0, &count)
            }
        }
        guard ok == KERN_SUCCESS else { return nil }
        // Speculative pages are among the file-backed ones (free leaves them
        // out): adding them again would count them twice.
        let pages = Int(stats.free_count) + Int(stats.external_page_count) + Int(stats.purgeable_count)
        return pages * Int(sysconf(Int32(_SC_PAGESIZE)))
    }

    /// Take a point at `n` in `cache`, if every layer of it either cuts back
    /// or keeps its state in arrays a copy can share. The points stay spread
    /// over the conversation and the last two stay: the most `maxPoints`, and
    /// at most an eighth of free memory.
    func takePoint(_ n: Int, cache: [KVCache], state: LMOutput.State?, boundary: Bool) {
        guard n > 0 else { return }
        var layers: [KVCache?] = []
        var arrays: [MLXArray] = []
        for c in cache {
            if c.isTrimmable {
                layers.append(nil)
                continue
            }
            guard c is ArraysCache else { return }
            let copy = c.copy()
            guard type(of: copy) == type(of: c) else { return }
            arrays += copy.state
            layers.append(copy)
        }
        // Computed now, not left as work that keeps what it reads alive.
        eval(arrays)
        let bytes = arrays.reduce(0) { $0 + $1.nbytes }
        points.removeAll { $0.n == n }
        points.append(Point(n: n, layers: layers, state: state, boundary: boundary, bytes: bytes))
        points.sort { $0.n < $1.n }
        let cap = min(1 << 30, (Self.reclaimableMemory() ?? 0) / 8)
        while points.count > 2,
            points.count > Self.maxPoints || points.reduce(0, { $0 + $1.bytes }) > cap
        {
            // The one nearest the one before it, the last two left alone.
            let i = (0 ..< points.count - 2).min { a, b in
                (points[a].n - (a > 0 ? points[a - 1].n : 0)) < (points[b].n - (b > 0 ? points[b - 1].n : 0))
            }!
            points.remove(at: i)
        }
    }

    /// Take the cache in `kvCache` back to the last point at or before `upTo`:
    /// its attention layers cut back, its recurrent ones as they were there.
    /// The point stays, for going back to again. Returns where it now ends.
    func backToPoint(upTo: Int) -> Int? {
        guard var cache = kvCache, let p = points.last(where: { $0.n <= upTo }),
            p.layers.count == cache.count, kvEvaluated >= p.n
        else { return nil }
        for (i, layer) in p.layers.enumerated() {
            if let saved = layer {
                cache[i] = saved.copy()
            } else if cache[i].trim(kvEvaluated - p.n) != kvEvaluated - p.n {
                return nil
            }
        }
        kvCache = cache
        kvEvaluated = p.n
        kvTokens = Array(kvTokens[..<p.n])
        kvState = p.state
        kvImageKeys = []
        points.removeAll { $0.n > p.n }
        return p.n
    }

    /// Before this prompt cuts the cache back: if most of the conversation in
    /// it would go, set it aside; if a set-aside conversation goes on further
    /// into this prompt, take it up in its place. Switching to another chat
    /// and back re-read the whole of the first on every switch — 19 s on
    /// Inkling 2 Mini for a conversation that opens on a 3 600-token document,
    /// where the next turn takes 3.5. Off with CHATY_KEEP=0.
    func keepBeforeCut(tokens: [Int], textOnly: Bool) {
        let env = ProcessInfo.processInfo.environment
        guard env["CHATY_KEEP"] != "0", tokens.count > 1 else { return }
        let log = env["CHATY_MLX_DUMP_REUSE"] != nil || env["CHATY_DUMP_REUSE"] == "1"
        // How far a cache goes into this prompt, as the reuse below will take
        // it: a cache that cannot be cut back goes no further than all of it,
        // or than its last point within what this prompt shares with it.
        // A conversation on disk is known to cut back or not without reading it.
        func reachOf(trimmable: Bool, _ held: [Int], _ evaluated: Int, _ points: [Point]) -> Int {
            guard !held.isEmpty, evaluated >= held.count else { return 0 }
            let limit = min(held.count, tokens.count - 1)
            var common = 0
            while common < limit, held[common] == tokens[common] { common += 1 }
            if common < evaluated, !trimmable {
                return textOnly ? (points.last { $0.n <= common }?.n ?? 0) : 0
            }
            return common
        }
        func reach(_ cache: [KVCache]?, _ held: [Int], _ evaluated: Int, _ points: [Point]) -> Int {
            guard let cache else { return 0 }
            return reachOf(trimmable: cache.allSatisfy { $0.isTrimmable }, held, evaluated, points)
        }
        let live = reach(kvCache, kvTokens, kvEvaluated, points)
        // The one that goes furthest beyond `live`, and whether it stays: an
        // opening does, for the next conversation, and so does one the prompt
        // only begins like — taken up, it was cut back to what they share and
        // the rest of it lost, for a new conversation's first words.
        func best(beyond live: Int, inMemory: Bool = false) -> (i: Int, reach: Int, stays: Bool)? {
            var best: (i: Int, reach: Int, stays: Bool)? = nil
            for (i, a) in asides.enumerated() where !inMemory || a.cache != nil {
                let r = reachOf(trimmable: a.trimmable, a.tokens, a.evaluated, a.points)
                guard r >= live + Self.keepMin, r * 4 >= a.tokens.count else { continue }
                // As far as an opening goes, the opening: the smaller copy.
                if let b = best, r < b.reach || (r == b.reach && !a.opening) { continue }
                best = (i, r, a.opening || (r * 4 < a.tokens.count * 3 && a.tokens.count - r >= Self.keepMin))
            }
            return best
        }
        /// A copy of the one at `i`, which stays where it is: no one's yet.
        func lend(_ i: Int) -> Aside {
            asideClock += 1
            asides[i].used = asideClock
            var a = asides[i]
            a.cache = a.cache.map { $0.map { $0.copy() } }
            a.tag = nil
            return a
        }
        let found = best(beyond: live)
        var furthest = found?.reach ?? live
        let stays = found?.stays ?? false
        var lent = stays
        var taken = found.map { stays ? lend($0.i) : asides.remove(at: $0.i) }
        // The cache grows by what this prompt reads beyond what it resumes —
        // and one read back from disk takes what it held: the caches set
        // aside hold memory the conversation in hand would grow into, so
        // short of that, what was set aside longest ago goes to disk first
        // (or, with nowhere on disk, goes) — not the one taken up.
        var room = spare() - max(0, tokens.count - furthest) * tokenCost
            - ((taken?.cache == nil) ? (taken?.disk?.loadBytes ?? 0) : stays ? (taken?.bytes ?? 0) : 0)
        while room < 0,
            let i = asides.indices.filter({ asides[$0].cache != nil })
                .min(by: { asides[$0].used < asides[$1].used })
        {
            room += asides[i].bytes
            let moved = spillToDisk(i)
            if log {
                FileHandle.standardError.write(
                    ("mlx-keep: memory short, \(moved ? "moved a conversation to disk" : "dropped a conversation set aside")\n")
                        .data(using: .utf8)!)
            }
        }
        if var a = taken, a.cache == nil, let disk = a.disk {
            // Read back from disk.
            let t0 = Date()
            do {
                let (cache, state, pts) = try KeepStore.read(disk, points: a.points)
                a.cache = cache
                a.state = state ?? a.state
                a.points = pts
                a.bytes = disk.loadBytes
                // Read whole (`loadPromptCacheSnapshot`): its files go now,
                // and it goes to disk again as the engine goes.
                a.disk = nil
                taken = a
                // One that stays, stays there.
                if !stays { store?.letGo(disk.file) }
                if log {
                    FileHandle.standardError.write(
                        ("mlx-keep: read \(a.evaluated) tokens back from disk (\(disk.loadBytes >> 20) MiB, "
                            + "\(Int(Date().timeIntervalSince(t0) * 1000)) ms)\(stays ? "" : ", its files deleted")\n").data(using: .utf8)!)
                }
            } catch {
                // (`log` is the switch above here.)
                FileHandle.standardError.write(Data("chaty-mlx: could not read a conversation back from disk: \(error)\n".utf8))
                store?.letGo(disk.file)
                if stays { asides.removeAll { $0.disk?.file === disk.file } }
                taken = nil
                furthest = live
            }
        }
        let lost = kvEvaluated - live
        if !kvGone, let cache = kvCache, kvEvaluated >= kvTokens.count, lost >= Self.keepMin,
            taken != nil || live * 4 < kvEvaluated * 3
        {
            let size = Self.bytes(cache) + points.reduce(0) { $0 + $1.bytes }
            // What is set aside may come to what is spare: half of what would
            // be free with none of it kept.
            let limit = env["CHATY_KEEP_MEM"] == "0" ? 0 : min(Self.asideCap, max(0, room))
            // The same conversation, set aside earlier and gone on from
            // since, is in this one.
            asides.removeAll { a in !a.opening && kvTokens.starts(with: a.tokens) }
            let entry = Aside(
                cache: cache, tokens: kvTokens, evaluated: kvEvaluated, imageKeys: kvImageKeys,
                state: kvState, anchor: inklingAnchor, turnKeys: kvTurnKeys, points: points,
                bytes: size, used: asideClock + 1, trimmable: cache.allSatisfy { $0.isTrimmable },
                disk: nil, tag: kvTag, at: KeepStore.nowMs())
            var whereTo = "not set aside,"
            if size <= limit {
                var held = asides.reduce(0) { $0 + $1.bytes }
                while held + size > limit,
                    let i = asides.indices.filter({ asides[$0].cache != nil })
                        .min(by: { asides[$0].used < asides[$1].used })
                {
                    held -= asides[i].bytes
                    _ = spillToDisk(i)
                }
                asideClock += 1
                asides.append(entry)
                whereTo = "set aside"
            } else if store != nil {
                // No room in memory: on disk, straight out of the cache.
                asideClock += 1
                asides.append(entry)
                if spillToDisk(asides.count - 1) { whereTo = "set aside on disk," }
            }
            if log {
                FileHandle.standardError.write(
                    ("mlx-keep: \(whereTo) \(kvEvaluated) tokens"
                        + " (\(size >> 20) MiB; room \(limit >> 20) MiB)\n").data(using: .utf8)!)
            }
            // Nothing goes further than what it shares with this prompt: that
            // much is gone on from — cut back where it is, if it went to disk
            // or could not be set aside, and otherwise from a copy, the
            // opening's if that goes as far.
            if taken == nil, live >= Self.keepMin {
                if whereTo == "set aside" {
                    kvCache = nil
                    if let again = best(beyond: 0, inMemory: true) {
                        furthest = again.reach
                        taken = lend(again.i)
                        lent = true
                    }
                } else {
                    kvTag = nil
                }
            } else {
                kvCache = nil
            }
        }
        if let a = taken {
            kvCache = a.cache
            kvTokens = a.tokens
            kvEvaluated = a.evaluated
            kvImageKeys = a.imageKeys
            kvState = a.state
            inklingAnchor = a.anchor
            kvTurnKeys = a.turnKeys
            points = a.points
            kvTag = a.tag
            if log {
                FileHandle.standardError.write(
                    ("mlx-keep: \(!lent ? "took up" : a.opening ? "copied an opening of" : "copied") \(a.evaluated) tokens set aside, resuming at \(furthest)\n")
                        .data(using: .utf8)!)
            }
        }
    }

    static func bytes(_ cache: [KVCache]) -> Int {
        cache.reduce(0) { sum, c in sum + c.state.reduce(0) { $0 + $1.nbytes } }
    }

    /// Free for caches set aside: what the system can hand out and the GPU
    /// still take, less what is left free whatever is set aside. Below zero,
    /// memory is short by that much.
    func spare() -> Int {
        var f = Self.reclaimableMemory() ?? 0
        if let rec = GPU.maxRecommendedWorkingSetBytes() {
            f = min(f, Int(rec) - Memory.snapshot().activeMemory - Self.contextHeadroom)
        }
        return f - Self.freeReserve
    }

    /// How many of the prompt's tokens are the opening every new conversation
    /// of this kind begins with (`WireParams.opening`): those up to where the
    /// words said to be shared end, less the last, which the text after it may
    /// spell otherwise. 0 when none is said, its words are not in the prompt
    /// as they are, or they are too few. As llama.rs's `opening_tokens`.
    func openingTokens(
        _ tok: any MLXLMCommon.Tokenizer, messages: [WireMessage], opening: Int, tokens: [Int]
    ) -> Int {
        guard opening > 0, let head = messages.first, head.role == "system", head.content.utf8.count >= opening
        else { return 0 }
        // Looked for by its last words: a template may trim what comes before.
        let said = String(decoding: Array(head.content.utf8)[..<opening], as: UTF8.self)
        let tail = Data(String(said.reversed().drop { $0.isWhitespace }.prefix(60).reversed()).utf8)
        guard !tail.isEmpty else { return 0 }
        func holds(_ n: Int) -> Bool {
            Data(tok.decode(tokenIds: Array(tokens[..<n]), skipSpecialTokens: false).utf8)
                .range(of: tail, options: .backwards) != nil
        }
        // No more tokens than bytes, and what the template puts before them.
        var hi = min(tokens.count, opening + 1024)
        guard holds(hi) else { return 0 }
        var lo = 0  // does not hold them
        while hi - lo > 1 {
            let mid = (lo + hi) / 2
            if holds(mid) { hi = mid } else { lo = mid }
        }
        return hi - 1 >= Self.keepMin ? hi - 1 : 0
    }

    /// Whether the opening `tokens` is kept — to within the last few, which
    /// the text after it can spell otherwise.
    func hasOpening(_ tokens: ArraySlice<Int>) -> Bool {
        asides.contains { a in
            a.opening && a.cache != nil && abs(a.tokens.count - tokens.count) <= 4
                && zip(a.tokens, tokens).allSatisfy { $0 == $1 }
        }
    }

    /// Keep what the cache holds — `tokens`, the opening of a new
    /// conversation, and nothing past it — for the next one of its kind, if
    /// there is room to spare. Nothing goes for it but an older opening.
    func keepOpening(_ tokens: [Int], cache: [KVCache], state: LMOutput.State?) {
        let env = ProcessInfo.processInfo.environment
        guard env["CHATY_KEEP"] != "0", env["CHATY_KEEP_MEM"] != "0" else { return }
        let size = Self.bytes(cache)
        let room = min(Self.asideCap - asides.reduce(0) { $0 + $1.bytes }, spare())
        let fits = size <= room / 4
        if fits {
            let copy = cache.map { $0.copy() }
            guard zip(copy, cache).allSatisfy({ type(of: $0) == type(of: $1) }) else { return }
            // Computed now, not left as work that keeps what it reads alive.
            eval(copy.flatMap(\.state))
            while asides.filter(\.opening).count >= Self.maxOpenings,
                let i = asides.indices.filter({ asides[$0].opening }).min(by: { asides[$0].used < asides[$1].used })
            {
                asides.remove(at: i)
            }
            asideClock += 1
            asides.append(
                Aside(
                    cache: copy, tokens: tokens, evaluated: tokens.count, imageKeys: [], state: state, anchor: nil,
                    turnKeys: [], points: [], bytes: size, used: asideClock,
                    trimmable: copy.allSatisfy { $0.isTrimmable }, disk: nil, tag: nil, at: KeepStore.nowMs(),
                    opening: true))
        }
        if env["CHATY_MLX_DUMP_REUSE"] != nil || env["CHATY_DUMP_REUSE"] == "1" {
            FileHandle.standardError.write(
                Data("mlx-keep: \(fits ? "kept" : "no room for") the opening, \(tokens.count) tokens (\(size >> 20) MiB)\n".utf8))
        }
    }

    /// The conversation set aside at `i` goes to disk, its memory freed — or,
    /// with no store or the write failing, goes. True if it is on disk. One
    /// on disk already is let go of in memory only.
    @discardableResult
    func spillToDisk(_ i: Int) -> Bool {
        var a = asides[i]
        guard let cache = a.cache else { return true }
        if let disk = a.disk {
            a.cache = nil
            a.points = a.points.map { var p = $0; p.layers = []; return p }
            a.bytes = 0
            asides[i] = a
            _ = disk
            return true
        }
        // One of no conversation is kept in memory or not at all (`saveKept`).
        guard let store, a.tag != nil else {
            asides.remove(at: i)
            return false
        }
        do {
            let (file, layers) = try store.write(cache: cache, state: a.state, points: a.points)
            let diskBytes = file.size
            let disk = KeepDisk(file: file, pointLayers: layers, loadBytes: a.bytes, diskBytes: diskBytes)
            store.remember(entryMeta(a, disk: disk))
            a.disk = disk
            a.cache = nil
            a.points = a.points.map { var p = $0; p.layers = []; return p }
            a.bytes = 0
            asides[i] = a
            fitDisk()
            return asides.contains { $0.disk?.file === file }
        } catch {
            log("could not write a conversation to disk: \(error)")
            asides.remove(at: i)
            return false
        }
    }

    /// What is on disk fits the room the store has: the oldest goes until it does.
    func fitDisk() {
        guard let store else { return }
        func held() -> Int { asides.reduce(0) { $0 + ($1.disk?.diskBytes ?? 0) } }
        while held() > store.room,
            let i = asides.indices.filter({ asides[$0].disk != nil && asides[$0].cache == nil })
                .min(by: { asides[$0].used < asides[$1].used })
        {
            asides.remove(at: i)
        }
    }

    /// The manifest's record of a conversation set aside, on disk at `disk`.
    func entryMeta(_ a: Aside, disk: KeepDisk) -> KeepEntryMeta {
        var records: [String: [Int]] = [:]
        for key in a.turnKeys { if let ids = turnIds[key] { records[key] = ids } }
        return KeepEntryMeta(
            file: disk.file.id, tokens: a.tokens, evaluated: a.evaluated, imageKeys: a.imageKeys,
            anchorText: a.anchor.map { var v = String.UnicodeScalarView(); v.append(contentsOf: $0.text); return String(v) },
            anchorIds: a.anchor?.ids, turnKeys: Array(a.turnKeys), records: records,
            points: a.points.enumerated().map { k, p in
                KeepPointMeta(n: p.n, boundary: p.boundary, bytes: p.bytes, layers: k < disk.pointLayers.count ? disk.pointLayers[k] : [])
            },
            trimmable: a.trimmable, loadBytes: disk.loadBytes, diskBytes: disk.diskBytes, used: a.used,
            tag: a.tag, at: a.at)
    }

    /// Open this model's folder in the store and take what the last load of
    /// it saved as set aside, on disk, to be read back when a prompt goes on
    /// from it.
    func openStore(_ store: KeepStore) {
        self.store = store
        let t0 = Date()
        var tokens = 0
        for (e, file) in store.restore() {
            let disk = KeepDisk(
                file: file, pointLayers: e.points.map(\.layers), loadBytes: e.loadBytes, diskBytes: e.diskBytes)
            let anchor: (text: [Unicode.Scalar], ids: [Int])? =
                e.anchorText.flatMap { t in e.anchorIds.map { (Array(t.unicodeScalars), $0) } }
            for (key, ids) in e.records where turnIds[key] == nil {
                turnIds[key] = ids
                turnOrder.append(key)
            }
            asideClock = max(asideClock, e.used)
            asides.append(
                Aside(
                    cache: nil, tokens: e.tokens, evaluated: e.evaluated, imageKeys: e.imageKeys, state: nil,
                    anchor: anchor, turnKeys: Set(e.turnKeys),
                    points: e.points.map { Point(n: $0.n, layers: [], state: nil, boundary: $0.boundary, bytes: $0.bytes) },
                    bytes: 0, used: e.used, trimmable: e.trimmable, disk: disk, tag: e.tag, at: e.at))
            tokens += e.evaluated
        }
        if !asides.isEmpty {
            log("keep: \(asides.count) conversation(s) read back from disk (\(tokens) tokens, \(Int(Date().timeIntervalSince(t0) * 1000)) ms)")
        }
    }

    /// Save the conversation in the cache and those set aside, the most
    /// recent first, as many as the store has room for; those on disk
    /// already stay where they are.
    /// The conversations and Code sessions `tags` names were deleted: what is
    /// kept of them goes, in memory and its files on disk, and the cache, if
    /// it holds one of them, is not kept past it. How many went.
    func forgetKept(_ tags: [String]) -> Int {
        let of = { (t: String?) in t.map(tags.contains) ?? false }
        var went = 0
        asides.removeAll { a in
            guard of(a.tag) else { return false }
            a.disk?.file.named = false  // its files go with it
            went += 1
            return true
        }
        if of(kvTag) {
            kvTag = nil
            kvGone = true
            went += 1
        }
        return went
    }

    /// Settings → Model → Cache: what is kept goes to `next`'s folder from
    /// now on, emptied first, or (nil) stays in memory; what is on disk goes
    /// either way — the conversations set aside there, and the folder. How
    /// many conversations went.
    func setKeepDisk(_ next: KeepStore?) -> Int {
        let before = asides.count
        asides.removeAll { $0.disk != nil }
        for dir in [store?.dir, next?.dir].compactMap({ $0 }) {
            try? FileManager.default.removeItem(at: dir)
        }
        store = next
        return before - asides.count
    }

    func saveKept() -> String {
        guard let store else { return "no store" }
        let t0 = Date()
        var items: [Aside] = []
        if !kvGone, let cache = kvCache, kvEvaluated >= kvTokens.count, kvEvaluated >= Self.keepMin {
            let size = cache.reduce(0) { s, c in s + c.state.reduce(0) { $0 + $1.nbytes } } + points.reduce(0) { $0 + $1.bytes }
            items.append(
                Aside(
                    cache: cache, tokens: kvTokens, evaluated: kvEvaluated, imageKeys: kvImageKeys, state: kvState,
                    anchor: inklingAnchor, turnKeys: kvTurnKeys, points: points, bytes: size, used: asideClock + 1,
                    trimmable: cache.allSatisfy { $0.isTrimmable }, disk: nil, tag: kvTag, at: KeepStore.nowMs()))
        }
        items += asides.sorted { $0.used > $1.used }
        var entries: [KeepEntryMeta] = []
        var files: [KeepFile] = []
        var total = 0, written = 0, kept = 0, left = 0, older = 0
        // What is no conversation's (a podcast, a Live talk, deep research, an
        // edit in the canvas) is not written: nothing goes on from it later,
        // and no conversation deleted would take it along.
        let unnamed = items.filter { $0.tag == nil }.count
        items.removeAll { $0.tag == nil }
        // Of a conversation, only the copy used last (as kvkeep.rs's save).
        var seen = Set<String>()
        for a in items {
            if let tag = a.tag {
                if seen.contains(tag) {
                    older += 1
                    continue
                }
                seen.insert(tag)
            }
            let estimate = a.disk?.diskBytes ?? a.bytes
            if total + estimate > store.room {
                left += 1
                continue
            }
            if let disk = a.disk, var meta = store.meta(disk.file.id) {
                meta.used = a.used
                meta.tag = a.tag
                meta.at = a.at
                entries.append(meta)
                files.append(disk.file)
                total += disk.diskBytes
                kept += 1
                continue
            }
            guard let cache = a.cache else { left += 1; continue }
            do {
                let (file, layers) = try store.write(cache: cache, state: a.state, points: a.points)
                let disk = KeepDisk(file: file, pointLayers: layers, loadBytes: a.bytes, diskBytes: file.size)
                entries.append(entryMeta(a, disk: disk))
                files.append(file)
                total += disk.diskBytes
                written += 1
            } catch {
                log("could not save a conversation: \(error)")
                left += 1
            }
        }
        do {
            try store.commit(entries, files: files)
        } catch {
            return "save failed: \(error)"
        }
        return "saved \(written) conversation(s), \(kept) already on disk, \(left) left out, \(older) older copies dropped, "
            + "\(unnamed) of no conversation "
            + "(\(total >> 20) MiB, \(Int(Date().timeIntervalSince(t0) * 1000)) ms)"
    }

    /// A first run through the model on a throwaway cache, for a load that
    /// does not measure it (`probeCacheGrowth` is otherwise that run): a short
    /// prompt, then one token more on the cache it left, as a reply reads its
    /// prompt and then writes. The first time the weights are used and the
    /// kernels built costs what it costs — some 9 s on a 34 GB model — and
    /// left to the first reply it held that reply back as long; a single pass
    /// left a second and a half of it there.
    static func warmUp(_ context: ModelContext) {
        guard let cache = try? context.model.newCache(parameters: nil) else { return }
        var state: LMOutput.State? = nil
        func feed(_ ids: [Int32]) {
            let text = LMInput.Text(tokens: MLXArray(ids))
            let out = withPreparedCache(cache, lengths: text.sequenceLengths) {
                context.model(text[text: .newAxis], cache: cache, state: state)
            }
            state = out.state
            eval(out.logits)
        }
        let ids = context.tokenizer.encode(text: warmUpText, addSpecialTokens: false).map { Int32($0) }
        guard let last = ids.last else { return }
        feed(ids)
        feed([last])
    }
    /// Words, another script and code: a mixture-of-experts model sends them
    /// to different experts.
    static let warmUpText =
        "The quick brown fox jumps over the lazy dog. 你好，今天天气怎么样？ def add(a, b): return a + b # 1 2 3"

    /// What this model's cache gains per token of context, and what it holds
    /// that does not grow — measured by reading 64 tokens and 64 more, so it
    /// is right for every architecture: attention layers grow, recurrent
    /// layers (Qwen3.5/3.6's linear attention, Mamba) hold a fixed state, and
    /// a sliding window grows only to its width.
    static func probeCacheGrowth(_ context: ModelContext) -> (perToken: Int, fixed: Int)? {
        guard let cache = try? context.model.newCache(parameters: nil) else { return nil }
        let id = Int32(context.tokenizer.encode(text: " the", addSpecialTokens: false).first ?? 1)
        let step = 64
        // The second read continues the first, so it carries the first's
        // state: the M-RoPE families refuse a warm cache without it.
        var state: LMOutput.State? = nil
        func feed() {
            let text = LMInput.Text(tokens: MLXArray([Int32](repeating: id, count: step)))
            let out = withPreparedCache(cache, lengths: text.sequenceLengths) {
                context.model(text[text: .newAxis], cache: cache, state: state)
            }
            state = out.state
            eval(out.logits)
        }
        func sizes() -> [Int] { cache.map { $0.state.reduce(0) { $0 + $1.nbytes } } }
        let t0 = Date()
        feed()
        let t1 = Date()
        let first = sizes()
        feed()
        let second = sizes()
        // The first pass is the model's warm-up (kernels built, weights made
        // resident) and costs ten times the second; worth seeing when a load
        // seems slow.
        if ProcessInfo.processInfo.environment["CHATY_MLX_LOADLOG"] == "1" {
            log(String(format: "probe first pass %.2fs, second %.2fs", t1.timeIntervalSince(t0), Date().timeIntervalSince(t1)))
        }
        var perToken = 0.0
        var fixed = 0
        for (i, c) in cache.enumerated() {
            let grew = second[i] - first[i]
            if grew <= 0 {
                fixed += second[i]
            } else if let window = c.maxSize {
                fixed += Int(Double(grew) / Double(step) * Double(window))
            } else {
                perToken += Double(grew) / Double(step)
            }
        }
        return perToken > 0 ? (Int(perToken.rounded(.up)), fixed) : nil
    }

    /// How big the next prefill chunk may be: `prefillChunk`, unless the
    /// scratch it would take runs past the working set. The scratch is
    /// measured off the chunk just read, per query token per context token —
    /// an attention the kernels do not fuse (Qwen3.6's 256-wide heads) holds a
    /// chunk × context matrix of scores, 1.5 GB at 50k tokens in 512-token
    /// chunks — so the chunk shrinks only when the context is long and the
    /// memory short, and a model with room keeps its speed.
    func nextPrefillChunk(perPair: Double, context: Int, resident: Int) -> Int {
        guard perPair > 0, workingSet > 0 else { return Self.prefillChunk }
        let room = Double(workingSet - resident - Self.prefillHeadroom)
        let fits = Int(max(0, room) / (perPair * Double(max(context, 1))))
        return min(Self.prefillChunk, max(Self.minPrefillChunk, fits / 32 * 32))
    }

    /// A record key taken apart once per prompt, for `extendedTurn`: the
    /// reasoning (nil for a turn keyed by its text alone) and the answer, as
    /// UTF-8.
    struct TurnKey {
        let key: String
        let reasoning: Substring.UTF8View?
        let answer: Substring.UTF8View
    }

    static func turnKeys(_ keys: Dictionary<String, [Int]>.Keys) -> [TurnKey] {
        keys.map { key in
            if let sep = key.utf8.firstIndex(of: 0) {
                let after = key.utf8.index(after: sep)
                return TurnKey(key: key, reasoning: key[..<sep].utf8, answer: key[after...].utf8)
            }
            return TurnKey(key: key, reasoning: nil, answer: key[...].utf8)
        }
    }

    /// The record a stored turn extends: the longest generated turn whose
    /// text the stored one begins with and goes on past, with the same
    /// reasoning where the reasoning is split out — and what the app added.
    /// Compared as UTF-8, which at whole characters is comparing Unicode
    /// scalars: text added after an emoji or an accent is not folded into it.
    static func extendedTurn(
        of keys: [TurnKey], split: String, body: String, trimmed: String
    ) -> (key: String, added: String)? {
        func rest(_ text: String, after head: Substring.UTF8View) -> String? {
            let t = text.utf8
            guard !head.isEmpty, t.count > head.count, t.starts(with: head) else { return nil }
            return String(decoding: t.dropFirst(head.count), as: UTF8.self)
        }
        var best: (key: String, added: String, length: Int)?
        for k in keys {
            if let best, k.answer.count <= best.length { continue }
            var hit: String?
            if let reasoning = k.reasoning {
                // Reasoning split out: the same thought, the answer extended.
                guard !split.isEmpty, reasoning.count == split.utf8.count,
                    reasoning.elementsEqual(split.utf8)
                else { continue }
                hit = rest(trimmed, after: k.answer)
            } else if split.isEmpty {
                hit = rest(body, after: k.answer) ?? rest(trimmed, after: k.answer)
            }
            if let added = hit { best = (k.key, added, k.answer.count) }
        }
        return best.map { ($0.key, $0.added) }
    }

    func load(path: String, nCtx: Int?, known: KnownContext? = nil, speculative: Bool) async {
        // The folder itself, not a link to it: the weight loader walks the
        // directory with an enumerator that does not follow a symbolic link,
        // so a model linked into the models folder (kept on another drive, or
        // shared with another app) found no weights at all and failed on the
        // first one it asked for.
        let dir = URL(fileURLWithPath: path).resolvingSymlinksInPath()
        var meta = inspectModelDir(dir)
        var loadWarning: String?
        healTokenizerConfig(dir: dir, healTemplate: !healJinjaTemplateFile(dir: dir))
        healMixedQuantization(dir: dir)
        // Inkling's pictures are prepared here (Inkling2Pixels), not by a
        // processor the VLM factory would need a configuration for.
        if meta.multimodal, !meta.inkling {
            healProcessorConfig(dir: dir)
            let hasProcessorConfig = ["preprocessor_config.json", "processor_config.json"]
                .contains { fname in
                    FileManager.default.fileExists(
                        atPath: dir.appendingPathComponent(fname).path)
                }
            // A multimodal config with no processor configuration at all —
            // and no healing recipe for its family — can't drive its vision
            // tower, but the language model underneath is fully loadable:
            // the text factory registers these architectures too and its
            // sanitize drops the vision_tower / multi_modal_projector
            // weights. Degrade to text-only instead of refusing to load.
            if !hasProcessorConfig {
                log(
                    "no processor config for \(meta.arch ?? "?") and no healing recipe; "
                        + "degrading to text-only load")
                meta.multimodal = false
                loadWarning = "vision-config-missing"
            }
        }
        self.meta = meta
        self.modelDir = dir
        let useVLM = meta.multimodal && !meta.inkling
        let meter = LoadMeter()
        let weightBytes = Double(max(meta.sizeBytes, 1))
        let loadLog = ProcessInfo.processInfo.environment["CHATY_MLX_LOADLOG"] == "1"
        let loadStart = Date()
        let reporter = Task.detached {
            while !Task.isCancelled {
                let frac = meter.value()
                out.emit(["event": "loadProgress", "frac": (frac * 1000).rounded() / 1000])
                if loadLog {
                    log(
                        String(
                            format: "load %.2fs %@ %.3f active=%ldMB", Date().timeIntervalSince(loadStart),
                            meter.stage as NSString, frac, Memory.activeMemory >> 20))
                }
                try? await Task.sleep(nanoseconds: 200_000_000)
            }
        }
        defer { reporter.cancel() }
        meter.measured("weights", to: 0.5) { Double(Memory.activeMemory) / weightBytes }
        do {
            // Local-directory load: no downloader involved; the tokenizer
            // comes from swift-transformers via the MLXHuggingFace macro.
            // Natively-multimodal architectures (config carries a
            // vision_config, e.g. the whole Qwen3.5+ family) load through
            // the VLM factory; text-only models — and vision models
            // degraded above — through the LLM factory.
            // withError: C-level MLX failures during weight load (Metal OOM
            // on a too-big model) must surface as a load error, not kill the
            // sidecar — same boxing as the generate path.
            // Architectures mlx-swift-lm does not carry, taught to the
            // factory before it is asked for one. Idempotent.
            await MuseGlimmerRegistration.register()
            await K2HorizonRegistration.register()
            Inkling2Registration.loadingDirectory = dir
            await Inkling2Registration.register()
            await MuseGlimmerVisionRegistration.register()
            await SparkRegistration.register()
            await FlintRegistration.register()
            await DoryRegistration.register()
            await AionRegistration.register()
            await GigaChat4Registration.register()
            await Qwen4Registration.register()
            let loadText: @Sendable () async throws -> ModelContainer = {
                try await LLMModelFactory.shared.loadContainer(
                    from: dir, using: #huggingFaceTokenizerLoader())
            }
            var container: ModelContainer
            do {
                container = try await withError {
                    if useVLM {
                        return try await VLMModelFactory.shared.loadContainer(
                            from: dir, using: #huggingFaceTokenizerLoader())
                    }
                    return try await loadText()
                }
            } catch {
                // The two factories do not carry the same set of
                // architectures. When only the text one knows this model, its
                // language half is still fully loadable — its sanitize drops
                // the vision weights — so load that and say vision is off,
                // rather than refusing a model that mostly works.
                guard useVLM, "\(error)".contains("unsupportedModelType") else { throw error }
                log(
                    "no vision implementation for \(meta.arch ?? "?"); loading text-only: "
                        + "\(error)")
                meta.multimodal = false
                loadWarning = "vision-unsupported"
                self.meta = meta
                container = try await withError { try await loadText() }
            }
            self.container = container
            if meta.inkling, meta.multimodal {
                // A checkpoint whose config names a tower its weights lack
                // (or a text-only conversion) answers in text.
                let sees = await container.perform { ctx in (ctx.model as? Inkling2Model)?.seesPictures ?? false }
                if !sees {
                    meta.multimodal = false
                    self.meta = meta
                }
            }
            // A checkpoint that ships a multi-token-prediction head gets one
            // loaded now; everything else carries on exactly as before. A head
            // that cannot be loaded costs the speedup, never the model.
            let mtpDeclared = MTPSetup.declared(directory: dir)
            let (mtp, mtpNote) = MTPSetup.discover(directory: dir, enabled: speculative)
            self.mtp = mtp
            if let mtpNote {
                FileHandle.standardError.write(Data(("chaty-mlx: " + mtpNote + "\n").utf8))
            } else if let mtp {
                // Run one speculative round's worth of shapes now, on a
                // throwaway cache, so the FIRST reply does not pay to compile
                // them. Metal builds a pipeline per kernel and batch width the
                // first time it sees one, and speculation introduces widths
                // plain decoding never uses: measured at 6 seconds spread
                // across the first reply, which read as the head being slow
                // rather than as a one-off.
                await warmSpeculation(mtp)
                FileHandle.standardError.write(
                    Data(
                        ("chaty-mlx: MTP head loaded ("
                            + (mtp.governor == nil
                                ? "depth \(mtp.depth), pinned"
                                : "depth ≤\(mtp.depth), gated by confidence")
                            + ")\n").utf8))
            }
            meter.easing("template", to: 0.55, tau: 2)
            // Ask the loaded template itself, rather than guessing from a name.
            let shape = await container.perform { ctx in probeHistoryShape(ctx.tokenizer) }
            // GigaChat 4 is written out natively, a result in a turn of its own.
            meta.toolRole = meta.family == .gigachat4 ? true : shape.toolRole
            // Inkling's turns go back raw and are spliced into the prompt as
            // written (`inklingPrompt`): its thought is never split out.
            meta.reasoningField = meta.inkling ? false : shape.reasoningField
            meta.reasoningRequired = await container.perform { ctx in
                let turn: [[String: any Sendable]] = [
                    ["role": "user", "content": "q"], ["role": "assistant", "content": "a"],
                    ["role": "user", "content": "q2"],
                ]
                return (try? ctx.tokenizer.applyChatTemplate(
                    messages: turn, tools: nil, additionalContext: nil)) == nil
                    && (try? applyTemplate(ctx.tokenizer, messages: turn, extra: nil)) != nil
            }
            if meta.supportsThinking {
                let thinkArg = meta.thinkArg
                let appendsOwn = !thinkArg
                meta.turnPrefix = await container.perform { ctx in
                    probeTurnPrefix(
                        ctx.tokenizer,
                        extra: thinkArg ? ["enable_thinking": false] : nil,
                        appendsOwnBlock: appendsOwn)
                }
            }
            // Only worth replacing a template that has been shown to rewrite
            // history as the conversation grows, and only with a layout that
            // reproduces its own token ids.
            let thinkArgForLayout = meta.thinkArg
            // Each mode is learned and judged on its own. If one cannot be
            // proven, that mode keeps using the template — a slower prompt is
            // always better than a prompt that quietly ignores the switch.
            // The thinking-OFF span, where this model's reasoning markup is
            // legible even when the thinking-ON tail says nothing about it.
            let offBlock: String = await container.perform { ctx in
                let e: [String: any Sendable]? =
                    thinkArgForLayout ? ["enable_thinking": false] : nil
                return LearnedLayout.learn(ctx.tokenizer, extra: e)?.turnPrefix() ?? ""
            }
            let learnFor: @Sendable (ModelContext, Bool) -> (LearnedLayout?, LearnedLayout?) = {
                ctx, thinking in
                let extra: [String: any Sendable]? =
                    thinkArgForLayout ? ["enable_thinking": thinking] : nil
                guard let learned = LearnedLayout.learn(ctx.tokenizer, extra: extra) else {
                    return (nil, nil)
                }
                let block = learned.turnPrefix()
                // Two ways a template stops the next prompt being an append, and
                // both end here. Qwen rewrites history once a follow-up question
                // arrives. Gemma keeps history stable but strips the thought
                // channel out of a stored turn, so the block the live prompt
                // ended with can never be put back — which is what
                // `probeTurnPrefix` comes back empty-handed about. The layout
                // answers both: it lays every message out the same way wherever
                // it sits.
                let stable = templateSurvivesFollowUp(
                    ctx.tokenizer, extra: extra, block: block)
                let reproducible =
                    (block.isEmpty
                        || !probeTurnPrefix(
                            ctx.tokenizer, extra: extra,
                            appendsOwnBlock: !thinkArgForLayout
                        ).isEmpty)
                    && templateKeepsStoredReasoning(
                        ctx.tokenizer, extra: extra, emptyBlock: offBlock)
                return (stable && reproducible ? nil : learned, learned)
            }
            ((meta.layoutOff, meta.anchorOff), (meta.layoutOn, meta.anchorOn)) =
                await container.perform { ctx in
                    (learnFor(ctx, false), learnFor(ctx, true))
                }
            log(
                "layout: thinking-off "
                    + (meta.layoutOff == nil ? "template" : "learned")
                    + ", thinking-on "
                    + (meta.layoutOn == nil ? "template" : "learned"))
            self.meta = meta
            let trained = meta.nCtxTrain ?? 4096
            let wanted = min(nCtx ?? trained, trained)
            // The context is held to what memory can carry, as the llama.cpp
            // engine's is: a 34 GB model on a 48 GB Mac was given its whole
            // trained 262k, a long Code session grew its cache past the GPU's
            // working set, and decoding slowed to a crawl and then came out
            // as rows of "!".
            let workingSet = GPU.maxRecommendedWorkingSetBytes() ?? 0
            self.workingSet = workingSet
            self.scratchPerPair = 0
            // An automatic context this model settled on here before is taken
            // as it is: what the working set holds has not changed. The model
            // is still run once, short, so that the first reply does not pay
            // for its first run (`warmUp`); and what the machine has free today
            // is weighed against the context all the same.
            let knownCost: ContextCost? = known.flatMap { k in
                guard nCtx == nil, k.nCtx > 0, let t = k.tokenBytes, t > 0 else { return nil }
                return ContextCost(perToken: t, fixed: k.fixedBytes ?? 0)
            }
            // The context on a usual day here, and what it costs.
            var usual = wanted
            var cost: ContextCost?
            if let known, let knownCost {
                usual = min(wanted, known.nCtx)
                cost = knownCost
                meter.easing("warm-up", to: 0.99, tau: max(1.5, weightBytes / 1e9 * 0.2))
                await container.perform { ctx in Self.warmUp(ctx) }
            } else {
                // The first pass through the model, which this measures with:
                // as long as reading the weights took, near enough — 9.8 s on
                // a 34 GB model whose weights took 9 (the second pass, 0.9 s).
                meter.easing("context", to: 0.99, tau: max(1.5, weightBytes / 1e9 * 0.2))
                let measured = await container.perform { ctx -> (ContextCost, Int?)? in
                    guard let cost = Self.contextCost(ctx) else { return nil }
                    return (cost, Self.contextThatFits(ctx, cost: cost, workingSet: workingSet))
                }
                cost = measured?.0
                if let fits = measured?.1 { usual = min(wanted, fits) }
            }
            let today = cost.flatMap { Self.contextFreeToday(usual, cost: $0) }
            self.nCtxCap = min(usual, today ?? usual)
            self.tokenCost = cost?.perToken ?? 0
            log(
                "context \(self.nCtxCap) (trained \(trained); "
                    + (knownCost != nil ? "as this model held here last time" : "fitted to the working set")
                    + (self.nCtxCap < usual ? "; memory free today holds \(self.nCtxCap) of its \(usual))" : ")"))
            // Said once: a context this model settled on here before is not
            // news, one shorter than it today is.
            if self.nCtxCap < wanted, loadWarning == nil, knownCost == nil || self.nCtxCap < usual {
                loadWarning = "ctx-clamped"
            }
            var info: [String: Any] = [
                "quant": meta.quantLabel,
                "sizeMb": Int(meta.sizeBytes / (1024 * 1024)),
                "paramsB": (meta.paramsB * 100).rounded() / 100,
                "nCtx": self.nCtxCap,
                "hasChatTemplate": meta.hasChatTemplate,
                "supportsThinking": meta.supportsThinking,
                "thinkArg": meta.thinkArg,
                "supportsTools": meta.supportsTools,
                "effortLevels": meta.effortLevels,
                "toolRole": meta.toolRole,
                "reasoningField": meta.reasoningField,
                // VLM-factory models have their vision tower loaded and
                // ready — no separate encoder file like GGUF's mmproj.
                "multimodal": meta.multimodal,
                // Can one prompt carry SEVERAL pictures? Gemma-4's MLX
                // implementation cannot: with three images it encodes one and
                // then refuses the mismatch —
                // `imageTokenCountMismatch(expectedVisionTokens: 280,
                // actualPromptTokens: 840)` — and the whole round fails. A tall
                // page screenshot arrives as several tiles, so every one of them
                // failed, and the retries behind each failure are what made a
                // browsing session look like it re-read everything from scratch.
                // Qwen3.5/3.6 take three without complaint.
                "multiImage": (meta.arch ?? "").lowercased() != "gemma4",
                // Whether the checkpoint carries a multi-token-prediction head,
                // and whether one is running. The first stays true with the
                // feature switched off — it is what the app offers the switch
                // on.
                "speculative": mtpDeclared,
                "speculativeOn": mtp != nil,
            ]
            if let v = meta.arch { info["arch"] = v }
            if let v = meta.nLayer { info["nLayer"] = v }
            if let v = meta.nEmbd { info["nEmbd"] = v }
            if let v = meta.nCtxTrain { info["nCtxTrain"] = v }
            if let v = loadWarning { info["warning"] = v }
            // What the next automatic load of this model here starts from.
            if nCtx == nil {
                var fit: [String: Any] = ["nCtx": usual]
                if let cost {
                    fit["tokenBytes"] = cost.perToken
                    fit["fixedBytes"] = cost.fixed
                }
                info["ctxFit"] = fit
            }
            reporter.cancel()
            out.emit(["event": "loaded", "info": info])
        } catch {
            out.error("模型加载失败 (failed to load MLX model): \(error)")
        }
    }

    /// Inkling's prompt. Its template builds an assistant turn out of
    /// structured fields — a thought, text, calls with their JSON keys sorted
    /// and the tool's name before the call's marker — and the model writes
    /// its turns its own way (a call without the name, text and calls in its
    /// own order); its state is partly recurrent, so a turn that is not the one
    /// in the cache to the token is the whole cache read again. So each stored
    /// turn goes in as written: the template renders a stand-in where it goes,
    /// and the turn's text replaces it. A tool result is named after the call
    /// before it, as the template names one. Then the prompt is encoded from
    /// where the cache's own text ends (`inklingAnchor`): the ids of what the
    /// cache holds, and only what is new encoded — re-encoding the model's own
    /// text is not the inverse of generating it.
    ///
    /// A message's pictures are blocks of their own ahead of its text, as
    /// llama.cpp's server lays them out: `<|content_image|>` and the image
    /// token, which is then repeated once per token the picture takes
    /// (`pictureTokens`, in prompt order).
    func inklingPrompt(
        _ tok: any MLXLMCommon.Tokenizer, messages: [WireMessage], effort: String?,
        pictureTokens: [Int] = []
    ) throws -> [Int] {
        var dicts: [[String: any Sendable]] = []
        var spliced: [(String, String)] = []
        var lastCall: String?
        for (i, m) in messages.enumerated() {
            var d: [String: any Sendable] = ["role": m.role, "content": m.content]
            if let images = m.images, !images.isEmpty {
                var parts: [[String: any Sendable]] = images.map { _ in ["type": "image"] }
                if !m.content.isEmpty { parts.append(["type": "text", "text": m.content]) }
                d["content"] = parts
            }
            if m.role == "assistant" {
                var raw = m.content.trimmingCharacters(in: .whitespacesAndNewlines)
                if raw.hasSuffix("<|content_model_end_sampling|>") {
                    raw = String(raw.dropLast("<|content_model_end_sampling|>".count))
                }
                if raw.hasPrefix("<|message_model|>"), raw.contains("<|end_message|>") {
                    let stand = "\u{F8FF}chaty-turn-\(i)\u{F8FF}"
                    spliced.append(("<|message_model|><|content_text|>\(stand)<|end_message|>", raw))
                    d["content"] = stand
                }
                if let name = inklingLastCall(m.content) { lastCall = name }
            } else if m.role == "tool", let lastCall {
                d["name"] = lastCall
            }
            dicts.append(d)
        }
        var extra: [String: any Sendable] = [:]
        if let effort, meta.effortLevels.contains(effort) { extra[meta.effortKwarg] = effort }
        if meta.undated { extra["current_date"] = "" }
        let ids = try applyTemplate(tok, messages: dicts, extra: extra.isEmpty ? nil : extra)
        var text = tok.decode(tokenIds: ids, skipSpecialTokens: false)
        for (stand, raw) in spliced {
            if let r = text.range(of: stand) { text.replaceSubrange(r, with: raw) }
        }
        if !pictureTokens.isEmpty {
            let slot = "<|content_image|><|unused_200054|>"
            let pieces = text.components(separatedBy: slot)
            guard pieces.count - 1 == pictureTokens.count else {
                throw NSError(
                    domain: "chaty-mlx", code: 1,
                    userInfo: [NSLocalizedDescriptionKey: "the prompt holds \(pieces.count - 1) pictures, not \(pictureTokens.count)"])
            }
            var expanded = pieces[0]
            for (n, piece) in zip(pictureTokens, pieces.dropFirst()) {
                expanded += "<|content_image|>" + String(repeating: "<|unused_200054|>", count: n) + piece
            }
            text = expanded
        }
        let scalars = Array(text.unicodeScalars)
        // The cache's own text, or a set-aside conversation's this prompt
        // goes on from: the longest that it begins with.
        let atPoints = points.filter { $0.boundary && $0.n <= kvTokens.count }.map { p in
            let ids = Array(kvTokens[..<p.n])
            return (text: Array(tok.decode(tokenIds: ids, skipSpecialTokens: false).unicodeScalars), ids: ids)
        }
        let anchors = ([inklingAnchor] + asides.map(\.anchor) + atPoints).compactMap { $0 }
            .filter { a in
                !a.ids.isEmpty && scalars.count > a.text.count
                    && scalars[..<a.text.count].elementsEqual(a.text)
            }
        if let a = anchors.max(by: { $0.text.count < $1.text.count }) {
            var rest = String.UnicodeScalarView()
            rest.append(contentsOf: scalars[a.text.count...])
            return a.ids + tok.encode(text: String(rest), addSpecialTokens: false)
        }
        return tok.encode(text: text, addSpecialTokens: false)
    }

    func generate(messages: [WireMessage], params: WireParams) async {
        // A side generation — a chat title, a search-query rewrite — runs on a
        // cache of its own, and the conversation's cache and ledger come back
        // untouched. Run on the conversation's cache it replaced everything
        // the conversation had built: with web search on, every turn of a
        // chat re-read the whole of it (0% reused, Qwen3.6 35B).
        if params.scratch == true {
            let saved = (kvCache, kvTokens, kvEvaluated, kvImageKeys, kvState, pendingBlock, liveTurnKeys)
            let savedMore = (inklingAnchor, kvTurnKeys, outerTurnKeys, asides, points, kvTag)
            kvCache = nil
            kvTokens = []
            kvEvaluated = 0
            kvImageKeys = []
            kvState = nil
            pendingBlock = []
            liveTurnKeys = nil
            inklingAnchor = nil
            // Its records stay while the side generation runs, and no
            // conversation is set aside or taken up by it.
            outerTurnKeys = asides.reduce(outerTurnKeys.union(kvTurnKeys)) { $0.union($1.turnKeys) }
            kvTurnKeys = []
            asides = []
            var side = params
            side.scratch = nil
            side.keepTag = nil
            await generate(messages: messages, params: side)
            (kvCache, kvTokens, kvEvaluated, kvImageKeys, kvState, pendingBlock, liveTurnKeys) = saved
            (inklingAnchor, kvTurnKeys, outerTurnKeys, asides, points, kvTag) = savedMore
            return
        }
        guard let container else {
            out.error("尚未加载模型 (no model loaded)")
            return
        }
        cancelFlag.reset()
        _ = skipThought.take()
        _ = thinkFloor.take()
        do {
            // withError: box MLX's C-level runtime errors (Metal allocation
            // failures, shape errors) into thrown Swift errors. Without it the
            // GLOBAL handler fires — and its default is assertionFailure,
            // which killed the whole sidecar mid-task ("MLX 引擎意外退出",
            // owner crash report 2026-08-01: _mlx_error during eval on the
            // vision round after a screenshot). A generation must be able to
            // fail without taking the engine down with it.
            try await withError {
                try await container.perform { context in
                    try await self.run(context: context, messages: messages, params: params)
                }
            }
        } catch {
            // A failure can leave half-evaluated KV behind — drop the cache
            // so the next turn starts from a clean slate. After a Metal-level
            // error, also return scratch buffers to the OS so a post-OOM
            // retry starts with headroom.
            kvCache = nil
            kvTokens = []
            kvImageKeys = []
            kvState = nil
            kvEvaluated = 0
            kvTurnKeys = []
            // Those on disk are as they were written.
            asides.removeAll { $0.cache != nil && $0.disk == nil }
            for i in asides.indices where asides[i].cache != nil { spillToDisk(i) }
            Memory.clearCache()
            out.error("生成失败 (generation failed): \(error)")
        }
    }


    /// The empty reasoning block prefilled when thinking is off. Prompt-side and

    /// stored-turn-side must stay the same string or the KV prefix breaks.

    static let thinkOffPrefix = "<think>\n\n</think>\n\n"

    /// How Inkling's reply begins with thinking off — an empty thought, then
    /// a text block opened; any later thought is held back (`held` in
    /// `decode`). The same string as llama.rs's INKLING_NO_THOUGHT.
    static let inklingNoThought =
        "<|message_model|><|content_thinking|><|end_message|><|message_model|><|content_text|>"


    private func run(context: ModelContext, messages: [WireMessage], params p: WireParams)
        async throws
    {
        // The empty reasoning block prefilled when thinking is off (below) has
        // to sit in front of every STORED assistant turn too, or the next
        // prompt is not an append of the last one: round one ends with
        // `…assistant\n<think>\n\n</think>\n\n` and the model continues from
        // there, while round two would render that same turn without it. The
        // common prefix then ends at the assistant header and every turn after
        // the first re-prefills from scratch — measured at 0% KV reuse on the
        // llama.cpp side before the matching fix, with thinking off, which is
        // the default in code mode. A turn that already opens with a reasoning
        // block is left alone; doubling it breaks the prefix just as badly.
        let thinking = p.think != false
        // An ATEM turn with a span to commentary or a tool comes kept as the
        // model wrote it, for llama.cpp to render each span back to its
        // recipient (`storeAssistantTurn`). Here it is cut as the app cut it
        // before: the template takes one answer a turn, and the turn's record is
        // found under that cut (`atemSplit`).
        let atemCut: [WireMessage] = messages.map { m in
            guard m.role == "assistant", (m.reasoningContent ?? "").isEmpty,
                let (reasoning, answer) = atemSplit(m.content)
            else { return m }
            var cut = m
            cut.content = answer.trimmingCharacters(in: .whitespacesAndNewlines)
            cut.reasoningContent = reasoning.isEmpty ? nil : reasoning
            return cut
        }
        let messages: [WireMessage] = {
            // With thinking on the block is the OPENING of a reasoning trace,
            // and a stored turn needs it just as much: the prompt it was
            // generated from ended with it, so a turn recorded without it is
            // not what the model continued from. Only a turn that already
            // carries one is left alone — doubling it breaks the prefix just as
            // badly as omitting it.
            let prefix =
                meta.layout(thinking: thinking).map { $0.turnPrefix() }
                ?? (thinking ? "" : meta.turnPrefix)
            guard !prefix.isEmpty, !meta.inkling else { return atemCut }
            return atemCut.map { m in
                guard m.role == "assistant",
                    !m.content.hasPrefix(prefix),
                    !m.content.trimmingCharacters(in: .whitespaces).hasPrefix("<think>"),
                    (m.reasoningContent ?? "").isEmpty
                else { return m }
                var copy = m
                copy.content = prefix + m.content
                return copy
            }
        }()

        // 1. Chat template → token ids (images ride along inside the chat
        // messages; the VLM processor turns them into embeddings).
        let chat: [Chat.Message] = messages.map { m in
            let imgs: [UserInput.Image] = (m.images ?? []).map {
                .url(URL(fileURLWithPath: $0))
            }
            switch m.role {
            case "system": return .init(role: .system, content: m.content, images: imgs)
            case "assistant": return .init(role: .assistant, content: m.content, images: imgs)
            // A tool result speaks for itself. Folding it into the user role
            // (as the catch-all did) is what makes a template treat every
            // preceding assistant turn as belonging to an already-answered
            // request and drop its reasoning.
            case "tool": return .init(role: .tool, content: m.content, images: imgs)
            default: return .init(role: .user, content: m.content, images: imgs)
            }
        }
        let hasImages = messages.contains { !($0.images ?? []).isEmpty }
        var extra: [String: any Sendable] = [:]
        if let think = p.think, meta.thinkArg {
            extra["enable_thinking"] = think
        }
        // A template that drops earlier turns' reasoning unless asked not to
        // (LFM3's) is asked not to — as the GGUF side asks it. Re-rendered
        // without it, the turn the model just wrote no longer matched the
        // cache, and a hybrid model's state cannot rewind: each turn with
        // thinking on read the whole conversation again.
        if meta.keepsThinkingOnRequest {
            extra["preserve_thinking"] = true
        }
        // Native effort rung — only when the template declares the ladder and
        // thinking isn't off (the template rejects unknown values outright).
        if let effort = p.effort, meta.effortLevels.contains(effort), p.think != false {
            extra[meta.effortKwarg] = effort
        }
        if meta.undated { extra["current_date"] = "" }
        let userInput = UserInput(chat: chat, additionalContext: extra.isEmpty ? nil : extra)
        // The library's message generator emits role/content only, so a
        // structured `reasoning_content` never reaches the template through it.
        // Templates that read thinking ONLY from that field (Qwen3.8) would see
        // an empty thought and the turn's own markup as content — the prompt
        // then reproduces nothing and the prefix dies. Render the template
        // ourselves in that case; media still goes through the processor, which
        // is the only position-correct entry point for pixels.
        let carriesReasoning = messages.contains { !($0.reasoningContent ?? "").isEmpty }
        let lmInput: LMInput
        // Both thinking modes. Laying every message out the same way wherever it
        // sits means a turn's reasoning travels into history, which the official
        // templates strip.
        //
        // For Gemma that is a DELIBERATE departure — do not quietly restore it.
        // Google asks for two things: thoughts kept between the tool calls of
        // one model turn, and dropped from previous turns. Its template does
        // neither cleanly, stripping every model message unconditionally, which
        // breaks the tool-call half and made an agent step re-read its whole
        // transcript. Keeping the channel fixes that half and costs the other:
        // 5% cache reuse across four chat turns became 100%, and the owner ran
        // it and found no drop in answer quality. Compaction reclaims stale
        // reasoning when the window tightens — carrying the substance rather
        // than the raw trace, which is what Google suggests for long sessions.
        //
        // https://ai.google.dev/gemma/docs/capabilities/thinking
        /// Inkling's pictures, read once, in prompt order.
        var inklingPictures: [Inkling2Picture] = []
        if meta.inkling {
            // Pictures in user and tool turns only — the template refuses
            // them anywhere else.
            inklingPictures = try messages.flatMap { $0.images ?? [] }.map {
                try Inkling2Pixels.load(URL(fileURLWithPath: $0))
            }
            let ids = try inklingPrompt(
                context.tokenizer, messages: messages, effort: p.effort,
                pictureTokens: inklingPictures.map(\.tokens))
            lmInput = LMInput(
                text: .init(tokens: MLXArray(ids.map(Int32.init))),
                image: inklingPictures.isEmpty ? nil : Inkling2Pixels.processed(inklingPictures))
        } else if meta.family == .gigachat4, !hasImages {
            // Its template is beyond the Swift engine; written out natively.
            let bos = context.tokenizer.bosToken ?? "<s>"
            let text = gigachat4Prompt(messages, thinking: p.think != false, bos: bos)
            let ids = context.tokenizer.encode(text: text, addSpecialTokens: false)
            lmInput = LMInput(text: .init(tokens: MLXArray(ids.map(Int32.init))))
        } else if let family = meta.family, !hasImages {
            // Handed the parts of each turn, which these templates build a
            // turn from and refuse one without.
            var ids = try applyTemplate(
                context.tokenizer, messages: familyMessages(messages, family),
                extra: extra.isEmpty ? nil : extra)
            if family == .aion {
                let text = context.tokenizer.decode(tokenIds: ids, skipSpecialTokens: false)
                if text.contains(aionCallOpenStandIn) || text.contains(aionCallCloseStandIn) {
                    ids = context.tokenizer.encode(
                        text: text.replacingOccurrences(of: aionCallOpenStandIn, with: "<|tool_call|>")
                            .replacingOccurrences(of: aionCallCloseStandIn, with: "<|/tool_call|>"),
                        addSpecialTokens: false)
                }
            }
            lmInput = LMInput(text: .init(tokens: MLXArray(ids.map(Int32.init))))
        } else if let layout = meta.layout(thinking: thinking), !hasImages {
            // Laid out one message at a time, so a follow-up question cannot
            // change how the turns before it render. Pixels still go through the
            // processor — it is the only position-correct entry point for them.
            let text = layout.render(messages.map { (role: $0.role, content: $0.content) })
            let ids = context.tokenizer.encode(text: text, addSpecialTokens: false)
            lmInput = LMInput(text: .init(tokens: MLXArray(ids.map(Int32.init))))
        } else if (carriesReasoning || meta.reasoningRequired) && !hasImages {
            let dicts: [[String: any Sendable]] = messages.map { m in
                var d: [String: any Sendable] = ["role": m.role, "content": m.content]
                if let r = m.reasoningContent, !r.isEmpty { d["reasoning_content"] = r }
                return d
            }
            let ids = try applyTemplate(
                context.tokenizer, messages: dicts, extra: extra.isEmpty ? nil : extra)
            lmInput = LMInput(text: .init(tokens: MLXArray(ids.map(Int32.init))))
        } else {
            lmInput = try await context.processor.prepare(input: userInput)
        }
        var tokens = lmInput.text.tokens.asArray(Int32.self).map(Int.init)

        // Every stored turn this engine generated, replayed as the tokens the
        // KV actually holds for it. Only `tokens` is rewritten — the library's
        // whole-input fallback still hands the model `lmInput` as the processor
        // built it, so an exotic VLM's path is untouched.
        //
        // Two things break the prompt's ability to reproduce the one before it,
        // and this removes both. The chat template rewrites a stored turn's
        // reasoning — Qwen's cuts everything up to `</think>` with thinking off
        // and writes an empty span in front of the real trace with it on — and
        // that is what the learned layout routes around for a text-only prompt.
        // Pixels cannot use the layout: they must go through the processor,
        // which renders with the template. And re-encoding the turn's text is
        // not the inverse of generating it, so even a faithful rendering can
        // land on different token boundaries. Replaying the recorded ids answers
        // both at once: no rendering to get wrong, nothing to re-encode.
        //
        // Every prompt, not only the ones carrying pictures. Where the cache
        // cannot rewind — a hybrid model's, which is not trimmable — a prompt
        // that stops matching one token early is a prompt that reuses nothing
        // at all, and a plain text turn drifts exactly the same way.
        //
        // Anchored on the role boundary — the layout keeps `<|im_end|>\n<|im_start|>`
        // in the previous role's close and only `assistant\n` in the assistant's
        // open, and those two occur inside ordinary prose. Joined, they cannot.
        //
        // Token-level and BEFORE lastMediaEnd is measured: this moves the image
        // placeholders, and everything downstream reads the final list.
        liveTurnKeys = nil
        if !turnIds.isEmpty, !meta.inkling,
            let layout = meta.layout(thinking: thinking) ?? meta.anchor(thinking: thinking)
        {
            // The role header alone (`replayHeader` says why).
            let opener = layout.replayHeader()
            var markers: [[Int]] = []
            for c in Set(layout.close.values) {
                let ids = context.tokenizer.encode(text: c + opener, addSpecialTokens: false)
                if !ids.isEmpty { markers.append(ids) }
            }
            let closeIds = context.tokenizer.encode(
                text: layout.close["assistant"] ?? "", addSpecialTokens: false)
            let stored = messages.filter { $0.role == "assistant" }
            if !markers.isEmpty, !stored.isEmpty, !closeIds.isEmpty {
                // Every turn this prompt still carries keeps its record, under
                // every key the lookup below may use, whether or not it hits.
                var live = Set<String>()
                for m in stored {
                    var body = m.content
                    let block = layout.turnPrefix()
                    if !block.isEmpty, body.hasPrefix(block) {
                        body = String(body.dropFirst(block.count))
                    }
                    let trimmed = body.trimmingCharacters(in: .whitespacesAndNewlines)
                    let split = (m.reasoningContent ?? "").trimmingCharacters(
                        in: .whitespacesAndNewlines)
                    live.insert(split.isEmpty ? body : split + "\u{0}" + trimmed)
                    live.insert(body)
                    live.insert(trimmed)
                }
                liveTurnKeys = live
                // Where each turn's body starts, and where the next boundary is.
                var starts: [Int] = []
                var i = 0
                while i < tokens.count {
                    if markers.contains(where: { m in
                        i + 1 >= m.count && Array(tokens[(i + 1 - m.count) ... i]) == m
                    }) {
                        starts.append(i + 1)
                    }
                    i += 1
                }
                // Rebuild once, back to front, so earlier offsets stay valid.
                var out = tokens
                /// The records taken apart, on the first turn that needs them.
                var parsedKeys: [TurnKey]?
                for (k, m) in stored.enumerated().reversed() {
                    guard k < starts.count else { continue }
                    // The body the app stored, minus any block it carries —
                    // the recorded ids already begin with one.
                    var body = m.content
                    let block = layout.turnPrefix()
                    if !block.isEmpty, body.hasPrefix(block) {
                        body = String(body.dropFirst(block.count))
                    }
                    let trimmed = body.trimmingCharacters(in: .whitespacesAndNewlines)
                    let split = (m.reasoningContent ?? "").trimmingCharacters(
                        in: .whitespacesAndNewlines)
                    var found = turnIds[split.isEmpty ? body : split + "\u{0}" + trimmed]
                        ?? turnIds[body] ?? turnIds[trimmed]
                    // A turn stored as generated with something added at the
                    // end: the app closes a call it cut short (an edit whose
                    // old_string stopped matching, a call that would not
                    // stop) before it stores it. Replay what the model
                    // produced and encode only what was added. Re-rendered
                    // instead — with its reasoning in a field of its own, the
                    // template writes the thought differently from the model
                    // — the turn stopped matching at its first token, and a
                    // hybrid model re-read the whole conversation: 302 s at
                    // 86k tokens on Qwen3.6 35B.
                    if found == nil, parsedKeys == nil { parsedKeys = Self.turnKeys(turnIds.keys) }
                    if found == nil, let parsed = parsedKeys,
                        let hit = Self.extendedTurn(of: parsed, split: split, body: body, trimmed: trimmed),
                        let ids = turnIds[hit.key], !ids.isEmpty
                    {
                        // The model's own trailing whitespace is in its ids;
                        // the text it is matched by was trimmed.
                        let tail = String(
                            String.UnicodeScalarView(
                                context.tokenizer.decode(tokenIds: ids, skipSpecialTokens: false)
                                    .unicodeScalars.reversed().prefix { $0.properties.isWhitespace }
                                    .reversed()))
                        var rest = hit.added
                        if !tail.isEmpty, rest.unicodeScalars.starts(with: tail.unicodeScalars) {
                            rest = String(
                                String.UnicodeScalarView(rest.unicodeScalars.dropFirst(tail.unicodeScalars.count)))
                        }
                        found = ids + context.tokenizer.encode(text: rest, addSpecialTokens: false)
                        // Its record stays as long as the turn does.
                        liveTurnKeys?.insert(hit.key)
                    }
                    guard let recorded = found, !recorded.isEmpty else {
                        if ProcessInfo.processInfo.environment["CHATY_MLX_DUMP_REUSE"] != nil {
                            FileHandle.standardError.write(
                                ("mlx-replay MISS body=<<<\(body.prefix(40))>>>"
                                    + " splitTail=<<<\((m.reasoningContent ?? "nil").suffix(50))>>>"
                                    + " keyTails=" + turnIds.keys.map { "<<<\($0.suffix(50))>>>" }
                                    .joined(separator: " ") + "\n").data(using: .utf8)!)
                        }
                        continue
                    }
                    let from = starts[k]
                    // A turn ends where its OWN close begins — not at the next
                    // assistant boundary, which has the intervening user and
                    // tool messages between it and here, images included.
                    guard let to = firstIndex(of: closeIds, in: out, from: from), to >= from
                    else { continue }
                    if Array(out[from ..< to]) == recorded { continue }
                    // A generated turn holds no pictures. One that appears to
                    // is a mis-measured record, and splicing it in would add
                    // placeholders no pixels answer for.
                    if let img = meta.imageTokenId, recorded.contains(img) { continue }
                    if let vid = meta.videoTokenId, recorded.contains(vid) { continue }
                    out.replaceSubrange(from ..< to, with: recorded)
                }
                tokens = out
            }
            if ProcessInfo.processInfo.environment["CHATY_MLX_DUMP_REUSE"] != nil {
                FileHandle.standardError.write(
                    ("mlx-replay: ran markers=\(markers.count) stored=\(stored.count)"
                        + " closeIds=\(closeIds.count) records=\(turnIds.count)\n")
                        .data(using: .utf8)!)
            }
        } else if ProcessInfo.processInfo.environment["CHATY_MLX_DUMP_REUSE"] != nil {
            FileHandle.standardError.write(
                ("mlx-replay: SKIPPED records=\(turnIds.count)"
                    + " layout=\(meta.layout(thinking: thinking) != nil)"
                    + " anchor=\(meta.anchor(thinking: thinking) != nil)\n").data(using: .utf8)!)
        }

        // Diagnostic: what the model actually sees. Off unless asked for —
        // prompts can carry user content, so this never logs by default.
        if ProcessInfo.processInfo.environment["CHATY_MLX_DUMP_PROMPT"] == "1" {
            log("PROMPT[\(tokens.count) tok]>>>" + context.tokenizer.decode(tokenIds: tokens) + "<<<END")
            log("PROMPT_IDS \(tokens.prefix(64))")
        }

        // Ordered image identities — must match the order the processor lays
        // the placeholder runs out (messages render in order, images within a
        // message in array order).
        let imagePaths: [String] = messages.flatMap { $0.images ?? [] }
        let imageKeys: [String] = imagePaths.map(imageKey)

        // The placeholder runs, in prompt order — one contiguous block per
        // image, matching `imageKeys` position for position. Knowing where
        // each image sits (not just where the last one ends) is what lets a
        // prompt that only ADDS an image resume from the cache below it.
        var mediaRuns: [(start: Int, end: Int)] = []
        /// One entry per picture from `perImageFrom` on, so each can be given
        /// to `prepare` by itself.
        var perImage: [LMInput.ProcessedImage]? = nil
        var perImageFrom = 0
        var lastMediaEnd = 0
        var segmented = !hasImages
        if hasImages, let imgId = meta.imageTokenId {
            let vidId = meta.videoTokenId ?? Int.min
            for (i, t) in tokens.enumerated() where t == imgId || t == vidId {
                if let last = mediaRuns.last, last.end == i {
                    mediaRuns[mediaRuns.count - 1].end = i + 1
                } else {
                    mediaRuns.append((start: i, end: i + 1))
                }
                lastMediaEnd = i + 1
            }
            segmented = lastMediaEnd > 0
        }

        // Models whose template lacks the enable_thinking kwarg (e.g.
        // Qwen3.5+) get the same treatment as the llama.cpp engine: pre-fill
        // an empty think block so the model skips reasoning. Appended tokens
        // land in the chunked text tail, after every image placeholder, so
        // the processor's image positions are untouched — only the legacy
        if p.think == false, !meta.thinkArg, meta.supportsThinking, segmented, !meta.inkling {
            // Closing the block the template already opened, where it opened
            // one (K2 Horizon pre-opens `<ifm|think>` and has no off switch).
            let tail = context.tokenizer.decode(
                tokenIds: Array(tokens.suffix(8)), skipSpecialTokens: false)
            tokens += context.tokenizer.encode(
                text: thinkOffSuffix(tail), addSpecialTokens: false)
        }

        // Inkling with thinking off: the prompt ends on an empty thought and an
        // opened text block, its rung at the head left as it was (llama.rs's
        // INKLING_NO_THOUGHT says why each part is there); the stream begins
        // with it below, so the turn goes back as the cache holds it.
        if p.think == false, meta.inkling {
            tokens += context.tokenizer.encode(text: Self.inklingNoThought, addSpecialTokens: false)
        }

        // What this prompt ends with after the assistant header. Recorded with
        // the turn it is about to produce, so the NEXT prompt can replay the
        // pair instead of rendering and re-encoding it — see `turnIds`.
        pendingBlock = {
            // Measured off this very prompt rather than derived: whatever the
            // template wrote between the assistant header and here — an opened
            // thought, an empty one, nothing at all — is what the model
            // continued from, so it is what the KV holds and what the next
            // prompt has to put back.
            guard
                let layout = meta.layout(thinking: thinking) ?? meta.anchor(thinking: thinking)
            else { return [] }
            let opener = layout.replayHeader()
            // The LAST header in the prompt, across every marker — not the
            // first one that happens to yield something. An empty block is a
            // real answer (thinking off leaves nothing between the header and
            // the model's first token), and treating it as "not found" sent
            // the search back to an EARLIER boundary, whose span reaches over
            // the messages in between — pictures included. Recorded, that
            // block replays those placeholders into the next prompt a second
            // time: featureTokenMismatch(expected: 2443, actual: 1463), which
            // is exactly two of three pictures counted twice.
            var bodyStart = -1
            for c in Set(layout.close.values) {
                let ids = context.tokenizer.encode(text: c + opener, addSpecialTokens: false)
                guard !ids.isEmpty, tokens.count >= ids.count else { continue }
                var i = tokens.count - ids.count
                while i >= 0 {
                    if Array(tokens[i ..< i + ids.count]) == ids {
                        bodyStart = max(bodyStart, i + ids.count)
                        break
                    }
                    i -= 1
                }
            }
            guard bodyStart >= 0 else { return [] }
            let head = Array(tokens[bodyStart...])
            // A block is what the template wrote before the model spoke. It
            // cannot contain a picture, and a recorded turn that did would
            // duplicate one wherever it is replayed.
            if let img = meta.imageTokenId, head.contains(img) { return [] }
            if let vid = meta.videoTokenId, head.contains(vid) { return [] }
            return head
        }()

        // Qwen3.5-style templates open a `<think>` tag in the prompt when
        // thinking is enabled, so the model streams reasoning without the
        // opening tag. Emit it synthetically so the UI's think panel sees a
        // complete block (mirrors the llama.cpp engine's behaviour).
        // Whatever was asked: a prompt that still ends on an opened thought
        // puts the model inside one, and the stream has to say so.
        if p.prime != true {
            let tail = context.tokenizer.decode(
                tokenIds: Array(tokens.suffix(6)), skipSpecialTokens: false)
            // The template's own tag: a stored turn carries it back to the
            // template, which reads K2 Horizon's `<ifm|think>` and not `<think>`.
            if p.think == false, meta.inkling {
                out.emit(["event": "token", "text": Self.inklingNoThought])
            } else if let tag = preopenedThinkTag(tail) {
                // As the prompt opened it, whitespace after the tag included
                // (the llama.cpp engine's `opened_think_text`): Qwen's ends
                // `<think>\n`, GigaChat 4's `<think>` — a newline added there
                // came back in the stored turn the model never wrote, and with
                // thinking on no turn reused the one before.
                let opened = tail.range(of: tag, options: .backwards).map { String(tail[$0.lowerBound...]) } ?? tag + "\n"
                out.emit(["event": "token", "text": opened])
            }
        }

        // The words every new conversation of this kind begins with — looked
        // for where the cache does not already go on into this prompt.
        let opening =
            p.prime == true || kvTokens.isEmpty || !tokens.starts(with: kvTokens)
            ? openingTokens(context.tokenizer, messages: messages, opening: p.opening ?? 0, tokens: tokens) : 0
        // Asked to read those and no more, while nothing else is asked: so the
        // next new conversation's first words do not wait for them.
        if p.prime == true {
            let held = kvCache.map(Self.bytes) ?? 0
            // Read already; or it would cost the conversation in the cache,
            // memory having no room for both.
            guard segmented, opening > 0, !hasOpening(tokens[..<opening]),
                kvEvaluated < Self.keepMin
                    || held + points.reduce(0, { $0 + $1.bytes }) + asides.reduce(0, { $0 + $1.bytes })
                        <= min(Self.asideCap, spare())
            else {
                out.emit([
                    "event": "done", "promptTokens": opening, "completionTokens": 0,
                    "tokensPerSecond": 0, "stopReason": "primed", "reused": opening,
                ])
                return
            }
            tokens = Array(tokens[...opening])
            pendingBlock = []
        }

        let total = tokens.count
        if nCtxCap > 0 && total >= nCtxCap {
            out.emit([
                "event": "done", "promptTokens": total, "completionTokens": 0,
                "tokensPerSecond": 0, "stopReason": "context",
            ])
            return
        }

        var gp = GenerateParameters(temperature: p.temperature ?? 0.7)
        gp.topP = p.topP ?? 1.0
        gp.topK = p.topK ?? 0
        gp.minP = p.minP ?? 0.0
        gp.seed = p.seed
        if let rp = p.repeatPenalty, rp > 1.0 { gp.repetitionPenalty = rp }
        if let mt = p.maxTokens, mt > 0 { gp.maxTokens = mt }

        if !segmented {
            // Exotic vision model without a known placeholder id: the
            // library's own loop drives the (image-aware) prefill in one
            // call — no progress events, no reuse.
            kvCache = nil
            try await self.libraryStream(
                context: context, input: lmInput,
                cache: context.model.newCache(parameters: nil), gp: gp, total: total)
            return
        }

        do {
            // 2. KV prefix reuse (text AND vision turns): trim the previous
            // cache back to the shared prefix, or start fresh when trimming
            // isn't supported (hybrid / recurrent attention can't rewind).
            var start = 0
            var state: LMOutput.State? = nil
            keepBeforeCut(tokens: tokens, textOnly: mediaRuns.isEmpty)
            // Whose the cache is now: this turn's, if it says; one that does
            // not leaves it as it was only where it goes on from all of the
            // cache. Another prompt (a podcast, Live mode, an edit in the
            // canvas) under the conversation's name was what the save wrote
            // of it, its own copy, set aside, gone as an older one.
            if let tag = p.keepTag {
                kvTag = tag
                kvGone = false
            } else if kvCache == nil || tokens.count <= kvTokens.count || !tokens.starts(with: kvTokens) {
                kvTag = nil
            }
            if let cached = kvCache, !kvTokens.isEmpty {
                var common = 0
                while common < min(kvTokens.count, tokens.count - 1),
                    kvTokens[common] == tokens[common]
                {
                    common += 1
                }
                // A prefix that ends INSIDE a placeholder run leaves half a
                // picture in the cache — two images of different sizes at the
                // same offset diverge partway through their pads. Pull back to
                // where that run begins so the picture is wholly in or wholly
                // out.
                if let straddled = mediaRuns.first(where: {
                    $0.start < common && common < $0.end
                }) {
                    common = straddled.start
                }
                // Media constraint. The cache is about to be trimmed back to
                // the shared prefix, so the only images that survive into this
                // run are the ones whose placeholders sit inside it — and each
                // of those must be the same file the KV was built from. Images
                // above the prefix are trimmed away with everything else, and
                // images this prompt ADDS simply come after: the model reads
                // its positions from the cache's offset, so a span prepared on
                // a warm cache lands exactly where a full pass would put it.
                //
                // This is what llama.cpp's media cache has always done, and
                // why a second screenshot there resumes from the whole
                // conversation instead of re-reading it. It also covers the
                // FIRST screenshot of a long session, where the cache holds
                // only text: the transcript stays, the picture is all that
                // gets evaluated.
                let inPrefix = mediaRuns.prefix { $0.end <= common }.count
                let sameImages =
                    mediaRuns.count == imageKeys.count && inPrefix <= kvImageKeys.count
                    && Array(imageKeys.prefix(inPrefix)) == Array(kvImageKeys.prefix(inPrefix))
                if ProcessInfo.processInfo.environment["CHATY_MLX_DUMP_REUSE"] != nil {
                    let lo = max(0, common - 12)
                    let cached = context.tokenizer.decode(
                        tokenIds: Array(kvTokens[lo ..< min(kvTokens.count, common + 24)]))
                    let fresh = context.tokenizer.decode(
                        tokenIds: Array(tokens[lo ..< min(tokens.count, common + 24)]))
                    FileHandle.standardError.write(
                        ("mlx-diverge @\(common)\n  cached: \(cached.debugDescription)"
                            + "\n  this:   \(fresh.debugDescription)\n")
                            .data(using: .utf8)!)
                    FileHandle.standardError.write(
                        ("mlx-reuse: common=\(common) inPrefix=\(inPrefix) same=\(sameImages)"
                            + " runLens=\(mediaRuns.map { $0.end - $0.start })"
                            + " runs=\(mediaRuns.count) keys=\(imageKeys.count)"
                            + " kvKeys=\(kvImageKeys.count) lastMediaEnd=\(lastMediaEnd)\n")
                            .data(using: .utf8)!)
                }
                if !sameImages {
                    common = 0
                }
                // Every picture above the prefix has to be embedded by this
                // run, and ONLY those — the ones already in the KV must not be
                // fed twice. One at a time, each from the processor run over
                // that single image: a picture's patches don't depend on the
                // words around it, and taking them one at a time is what keeps
                // a conversation holding several screenshots from becoming one
                // enormous forward pass when the cache is cold. Each is checked
                // against the placeholders the full prompt reserved for it; if
                // a template disagrees, don't second-guess it — fall back to
                // the whole span in one call, which is always correct.
                if lmInput.video == nil, mediaRuns.count == imageKeys.count, !mediaRuns.isEmpty {
                    var built: [LMInput.ProcessedImage] = []
                    for k in inPrefix ..< mediaRuns.count {
                        if meta.inkling {
                            let picture = inklingPictures[k]
                            guard picture.tokens == mediaRuns[k].end - mediaRuns[k].start else { break }
                            built.append(Inkling2Pixels.processed([picture]))
                            continue
                        }
                        let reduced = try await context.processor.prepare(
                            input: UserInput(chat: [
                                .init(
                                    role: .user, content: "",
                                    images: [.url(URL(fileURLWithPath: imagePaths[k]))])
                            ]))
                        let got = reduced.text.tokens.asArray(Int32.self)
                            .filter { Int($0) == meta.imageTokenId }.count
                        guard got == mediaRuns[k].end - mediaRuns[k].start,
                            let px = reduced.image
                        else { break }
                        built.append(px)
                    }
                    if built.count == mediaRuns.count - inPrefix {
                        perImage = built
                        perImageFrom = inPrefix
                    } else if inPrefix > 0 {
                        // The new ones cannot be fed alone, so nothing below
                        // them can be kept either.
                        common = 0
                    }
                } else if inPrefix > 0 {
                    // Video, or a layout we cannot map one-to-one: the whole
                    // span goes in one call with every frame in it, which only
                    // works from the beginning.
                    common = 0
                }
                // How much sits in the cache comes from OUR ledger, never
                // from the caches themselves: a hybrid model's MambaCache
                // reports offset 0 forever, which the old arithmetic read as
                // "nothing to trim" and then appended the new conversation on
                // top of the previous one's KV — the model could see (and got
                // derailed by) another conversation's prompt.
                let excess = kvEvaluated - common
                if common == 0 || kvEvaluated < kvTokens.count {
                    kvCache = nil
                } else if excess > 0 {
                    if cached.allSatisfy({ $0.isTrimmable }) {
                        for c in cached { _ = c.trim(excess) }
                        kvEvaluated = common
                        start = common
                    } else if mediaRuns.isEmpty, ProcessInfo.processInfo.environment["CHATY_KEEP"] != "0",
                        let n = backToPoint(upTo: common)
                    {
                        start = n
                        if ProcessInfo.processInfo.environment["CHATY_MLX_DUMP_REUSE"] != nil
                            || ProcessInfo.processInfo.environment["CHATY_DUMP_REUSE"] == "1"
                        {
                            FileHandle.standardError.write(
                                "mlx-keep: back to the point at \(n) (prompt diverged at \(common))\n"
                                    .data(using: .utf8)!)
                        }
                    } else {
                        kvCache = nil
                    }
                } else {
                    start = common
                }
                if start > 0 { state = kvState }
                if ProcessInfo.processInfo.environment["CHATY_MLX_DUMP_REUSE"] != nil {
                    FileHandle.standardError.write(
                        ("mlx-reuse: start=\(start) kvEvaluated=\(kvEvaluated) dropped=\(kvCache == nil)\n")
                            .data(using: .utf8)!)
                }
            }
            if kvCache == nil {
                kvCache = try context.model.newCache(parameters: nil)
            }
            let warm = kvCache!

            // 3. Prefill everything but the last token, with progress events.
            // A media-bearing span is atomic (one prepare() call — the only
            // position-correct entry point, and it runs the vision tower);
            // all remaining text chunks through the public text entry point
            // (the same call shape as TokenIterator.step) with the M-RoPE
            // state threaded across calls so positions continue linearly.
            let prefillEnd = max(total - 1, start)
            let emitProgress =
                (prefillEnd - start) > Self.prefillEventThreshold || start < lastMediaEnd
            var pos = start
            var legacyWhole = false
            // Points, for a cache that cannot be cut back: where this turn's
            // text begins, where its last chunk does — what a regenerated
            // answer goes back to — and every `pointStep` of a long read. At a
            // chunk's start only, so the text after a point is read in the
            // chunks it was read in the first time, and the reply is the same.
            let takesPoints =
                mediaRuns.isEmpty && !warm.allSatisfy({ $0.isTrimmable })
                && ProcessInfo.processInfo.environment["CHATY_KEEP"] != "0"
            var nextStep = start + Self.pointStep
            /// Stopped before the reply: what was read stays, for the prompt
            /// sent next — the same document, asked about otherwise — to go on
            /// from. Dropped, 36 s of reading was done over (Inkling 2 Mini).
            func stopped() {
                guard pos > 0 else {
                    self.finish(prompt: total, done: 0, tps: 0, reason: "cancelled", generated: nil)
                    return
                }
                self.finish(
                    prompt: total, done: 0, tps: 0, reason: "cancelled", generated: Array(tokens[..<pos]),
                    images: Array(imageKeys.prefix(mediaRuns.prefix { $0.end <= pos }.count)),
                    state: state, evaluated: pos, reused: start)
            }
            /// Ordinary text, fed in chunks, positions threaded. Returns false
            /// if the caller should stop (cancelled).
            func runText(to stopAt: Int) -> Bool {
                var chunk = self.nextPrefillChunk(
                    perPair: self.scratchPerPair, context: pos + Self.prefillChunk,
                    resident: Memory.activeMemory)
                while pos < stopAt {
                    if cancelFlag.isSet {
                        stopped()
                        return false
                    }
                    if takesPoints {
                        let lastChunk = stopAt == prefillEnd && pos + chunk >= stopAt && pos >= opening
                        if pos == start || pos == opening || lastChunk || pos >= nextStep {
                            // (The opening ends within a text, not where one begins.)
                            self.takePoint(pos, cache: warm, state: state, boundary: pos == start && pos != opening)
                        }
                        if pos >= nextStep { nextStep = pos + Self.pointStep }
                    }
                    // The opening's end is a chunk's: the text after it is
                    // read on from there, as the next conversation reads it.
                    let end = min(pos + chunk, stopAt, pos < opening ? opening : stopAt)
                    let chunkText = LMInput.Text(
                        tokens: MLXArray(tokens[pos..<end].map(Int32.init)))
                    let before = Memory.activeMemory
                    Memory.peakMemory = 0
                    let result = withPreparedCache(warm, lengths: chunkText.sequenceLengths) {
                        context.model(chunkText[text: .newAxis], cache: warm, state: state)
                    }
                    eval(result.logits)
                    let resident = Memory.activeMemory
                    let scratch = max(0, Memory.peakMemory - max(before, resident))
                    // Only once the context is long enough for its share of
                    // the scratch to show: a short one's is mostly the chunk's
                    // own working memory.
                    if end >= 4096 {
                        self.scratchPerPair = Double(scratch) / Double((end - pos) * end)
                    }
                    chunk = self.nextPrefillChunk(
                        perPair: self.scratchPerPair, context: end + chunk, resident: resident)
                    state = result.state
                    pos = end
                    if pos == opening, !self.hasOpening(tokens[..<opening]) {
                        self.keepOpening(Array(tokens[..<opening]), cache: warm, state: state)
                    }
                    if emitProgress {
                        out.emit(["event": "prefill", "processed": pos, "total": total])
                    }
                }
                return true
            }
            if pos < lastMediaEnd {
                // Only the span from the first PICTURE onward has to go through
                // in one pass — the model reads an image's position off the
                // text before it, and that text can just as well be in the
                // cache already. Everything below the first placeholder is
                // ordinary text and chunks like any other, which is what keeps
                // a screenshot in a long conversation from becoming one
                // enormous allocation: the owner's 50k-token round produced
                // nothing in ninety minutes, and it is this that made it one
                // pass rather than the picture itself.
                let first = mediaRuns.firstIndex(where: { $0.end > pos }) ?? mediaRuns.count
                if cancelFlag.isSet {
                    stopped()
                    return
                }
                if emitProgress {
                    out.emit(["event": "prefill", "processed": pos, "total": total])
                }
                // A resume point never lands inside a placeholder run, so each
                // call below starts on a token boundary; the model reads the
                // cache's offset for its positions, so a warm cache continues
                // where it left off instead of restarting at zero.
                if let perImage, first == perImageFrom {
                    // One picture per call, the text before each one chunked
                    // like any other text. The single pass is then the size of
                    // a picture — never the size of the conversation under it.
                    for k in first ..< mediaRuns.count {
                        if !runText(to: max(pos, mediaRuns[k].start)) { return }
                        let head = LMInput(
                            text: .init(
                                tokens: MLXArray(
                                    tokens[pos..<mediaRuns[k].end].map(Int32.init))[.newAxis]),
                            image: perImage[k - perImageFrom], video: nil)
                        switch try context.model.prepare(head, cache: warm, state: state, prefill: Self.legacyPrefill) {
                        case .logits(let headOut):
                            eval(headOut.logits)
                            state = headOut.state
                            pos = mediaRuns[k].end
                            if emitProgress {
                                out.emit(["event": "prefill", "processed": pos, "total": total])
                            }
                        case .tokens:
                            legacyWhole = true
                        }
                        if legacyWhole { break }
                    }
                } else {
                    // Pixels that could not be split, or a cache that had to be
                    // dropped after they were: the whole span in one call, with
                    // every picture in it — always correct, and the only shape
                    // an exotic processor is known to accept.
                    if !runText(to: max(pos, mediaRuns.first?.start ?? pos)) { return }
                    let head = LMInput(
                        text: .init(
                            tokens: MLXArray(tokens[pos..<lastMediaEnd].map(Int32.init))[.newAxis]),
                        image: lmInput.image, video: lmInput.video)
                    switch try context.model.prepare(head, cache: warm, state: state, prefill: Self.legacyPrefill) {
                    case .logits(let headOut):
                        eval(headOut.logits)
                        state = headOut.state
                        pos = lastMediaEnd
                        if emitProgress {
                            out.emit(["event": "prefill", "processed": pos, "total": total])
                        }
                    case .tokens:
                        // The model declined to consume the media in prepare —
                        // nothing was evaluated. Hand the whole prompt to the
                        // library loop instead (images would otherwise be lost).
                        legacyWhole = true
                    }
                }
            }
            if legacyWhole {
                kvCache = nil
                try await self.libraryStream(
                    context: context, input: lmInput, cache: warm, gp: gp, total: total)
                return
            }
            if !runText(to: prefillEnd) { return }
            if p.prime == true {
                self.finish(
                    prompt: opening, done: 0, tps: 0, reason: "primed", generated: Array(tokens[..<pos]),
                    state: state, evaluated: pos, reused: start)
                return
            }

            // 4. Decode with the M-RoPE state threaded through every step.
            // The library's TokenIterator evaluates the final prompt token
            // and the first sampled one with a fresh rope state — positions
            // restart at zero, which full-attention M-RoPE models (Qwen3-VL)
            // answer with an instant EOS. Rolling our own loop keeps every
            // token at its true position.
            // ONE model family's bug, and nobody else's prompt is touched.
            //
            // Gemma 4 on MLX opens its reasoning channel and closes it again
            // having said nothing — in code mode every single turn (the system
            // turn is long there), in a chat once the conversation has grown.
            // Measured: with a short system turn it reasons; with the same
            // text padded to ~2k characters it stops, at every level the user
            // can pick. Its own template names that close in its own markup
            // (the block written when thinking is OFF), so while the thought
            // is still empty that token is off the table and the model has to
            // say something before it may close. A model that reasons never
            // meets the ban. Gated to this family on purpose: any other
            // model's turn comes out exactly as it did before.
            let emptyClose: Int? = {
                guard thinking, (meta.arch ?? "").lowercased().contains("gemma"),
                    ProcessInfo.processInfo.environment["CHATY_MLX_NO_THINK_GUARD"] != "1"
                else { return nil }
                let block = meta.layout(thinking: false)?.turnPrefix() ?? meta.turnPrefix
                // A channel close (`<channel|>`), not a `</think>` tag: this is
                // the shape the skipping happens in, and the narrower the test
                // the fewer models it can surprise.
                guard block.contains("channel|>"),
                    let cut = block.range(of: "<", options: .backwards),
                    cut.lowerBound > block.startIndex
                else { return nil }
                let closer = String(block[cut.lowerBound...])
                return context.tokenizer.encode(text: closer, addSpecialTokens: false).first
            }()
            // Thinking off on Inkling: the reply is already in a text block
            // (`inklingNoThought`), and no block after it may be a thought. Its
            // rung stays in the prompt as it was, where turning it down
            // rewrote the conversation's first block.
            let noThought: [Int] =
                meta.inkling && !thinking
                ? [context.tokenizer.convertTokenToId("<|content_thinking|>")].compactMap { $0 } : []
            try self.decode(
                context: context, cache: warm, tokens: tokens, total: total,
                state: state, gp: gp,
                recorded: tokens, imageKeys: imageKeys,
                reused: start, emptyThoughtClose: emptyClose, held: noThought)
        }
    }

    /// The library's own generate loop — used only when the prompt cannot be
    /// segmented (exotic VLM without a known media placeholder id). No prefix
    /// reuse, no progress events (pre-v1.8.0 behaviour).
    private func libraryStream(
        context: ModelContext, input: LMInput, cache: [KVCache], gp: GenerateParameters,
        total: Int
    ) async throws {
        // Token ids, not the library's text stream: that stream measures each
        // new piece by character count, which silently drops a character
        // whenever the decoder rewrites earlier text (the bug
        // `SafeStreamingDetokenizer` exists to make impossible). The iterator
        // underneath is the same media-aware one — only the detokenizing moves
        // to our side. Tool calls and stop *strings* were never taken from the
        // library here either; both stay Rust-side.
        let stream = try MLXLMCommon.generateTokens(
            input: input, cache: cache, parameters: gp, context: context)

        var detok = SafeStreamingDetokenizer(tokenizer: context.tokenizer)
        var dumpIds: [Int] = []
        var dumpStreamed = ""
        let dumpTokens = ProcessInfo.processInfo.environment["CHATY_MLX_DUMP_TOKENS"] == "1"
        var reason = "eos"
        var info: GenerateCompletionInfo? = nil
        for await gen in stream {
            if cancelFlag.isSet {
                reason = "cancelled"
                break
            }
            if let token = gen.token {
                detok.append(token: token)
                if dumpTokens { dumpIds.append(token) }
                if let piece = detok.next() {
                    if dumpTokens { dumpStreamed += piece }
                    out.emit(["event": "token", "text": piece])
                }
            } else if let i = gen.info {
                info = i
            }
            // MambaCache never advances its offset — take the largest across
            // layers (the attention caches do track it).
            if nCtxCap > 0, (cache.map(\.offset).max() ?? 0) >= nCtxCap {
                reason = "context"
                break
            }
        }
        if dumpTokens {
            let whole = context.tokenizer.decode(tokenIds: dumpIds)
            log("STREAMED[\(dumpStreamed.count)]>>>" + dumpStreamed + "<<<END")
            log("WHOLE[\(whole.count)]>>>" + whole + "<<<END")
            log("MATCH=\(dumpStreamed == whole)")
            log("IDS \(dumpIds.prefix(40))")
        }
        if reason == "eos", let i = info {
            switch i.stopReason {
            case .length: reason = "length"
            case .cancelled: reason = "cancelled"
            default: reason = "eos"
            }
        }
        self.finish(
            prompt: total,
            done: info?.generationTokenCount ?? 0,
            tps: info?.tokensPerSecond ?? 0,
            reason: reason,
            generated: nil)
    }

    /// Sampling + decode with per-step state threading. Mirrors the library's
    /// sampler/processor/detokenizer wiring; stop *sequences* stay Rust-side.
    private func decode(
        context: ModelContext, cache: [KVCache], tokens: [Int], total: Int,
        state initialState: LMOutput.State?, gp: GenerateParameters,
        recorded: [Int], imageKeys: [String], reused: Int,
        /// The token that would close a reasoning block that has said nothing
        /// yet — banned for the first few steps (see the call site).
        emptyThoughtClose: Int? = nil,
        /// Tokens the reply may never draw.
        held: [Int] = []
    ) throws {
        var state = initialState
        // The rope state saved for the next turn's resume: ropeDeltas is
        // constant for a given prompt layout, so the pre-decode value is the
        // right one to continue the recorded prefix from.
        let recordedState = initialState

        func stepEval(_ tok: Int) -> MLXArray {
            let t = LMInput.Text(tokens: MLXArray([Int32(tok)]))
            let r = withPreparedCache(cache, lengths: t.sequenceLengths) {
                context.model(t[text: .newAxis], cache: cache, state: state)
            }
            state = r.state
            return r.logits
        }

        let sampler = gp.sampler()
        // The repetition penalty counts what the model has written, not the
        // prompt — as llama.cpp's does on the GGUF side. Seeded with the
        // prompt's tail, it penalised the turn's own markup: GLM-4.7-Flash's
        // end of turn is `<|user|>`, which is in every prompt, so with the
        // default 1.1 it could not stop after "42" and rambled on; with
        // `<think>` and the role header penalised too it misread its own
        // question ("17 + 25" became "7 + ?"). Every model's end-of-turn
        // marker sits in the last few prompt tokens.
        var processor = gp.processor()

        var stopIds = context.configuration.eosTokenIds
        if let eos = context.tokenizer.eosTokenId { stopIds.insert(eos) }
        for t in context.configuration.extraEOSTokens {
            if let id = context.tokenizer.convertTokenToId(t) { stopIds.insert(id) }
        }
        let unknownId = context.tokenizer.unknownTokenId

        // How long a thought has to be before it may close: enough that
        // something was actually said, short enough that a model with nothing
        // to think about is not held up. Only ever applied while the thought
        // is still empty.
        let minThought = 16
        var banRow: MLXArray?
        var heldRow: MLXArray?
        // The think floor: until `floorUntil` tokens, the thought's close and
        // every end of turn are out of reach — a model held from closing
        // would otherwise end the reply inside its thought. Given tokens (a
        // Skip, the think limit) still close it.
        var floorIds: [Int] = []
        var floorUntil = 0
        var floorRow: MLXArray?
        /// The forward pass produced NaN (see `sample`): the turn ends there.
        var spoiled = false
        func sample(_ logits: MLXArray) -> Int {
            // In fp32 before anything touches them: a bf16 logit near 100 is
            // good to half a unit, so a penalty's division lands on ties and
            // the pick between them is arbitrary.
            var l = logits[0..., -1, 0...].asType(.float32)
            if let processor { l = processor.process(logits: l) }
            if !held.isEmpty {
                if heldRow == nil {
                    var row = [Float](repeating: 0, count: l.dim(-1))
                    for id in held where id >= 0 && id < row.count { row[id] = -Float.greatestFiniteMagnitude }
                    heldRow = MLXArray(row).reshaped([1, row.count])
                }
                if let row = heldRow { l = l + row }
            }
            if let close = emptyThoughtClose, done < minThought {
                if banRow == nil {
                    var row = [Float](repeating: 0, count: l.dim(-1))
                    if close < row.count { row[close] = -Float.greatestFiniteMagnitude }
                    banRow = MLXArray(row).reshaped([1, row.count])
                }
                if let row = banRow { l = l + row }
            }
            // Let go once the window is three quarters full: the answer needs the rest.
            if !floorIds.isEmpty, done < floorUntil, nCtxCap <= 0 || (total + done) * 4 < nCtxCap * 3 {
                if floorRow == nil {
                    var row = [Float](repeating: 0, count: l.dim(-1))
                    for id in floorIds where id >= 0 && id < row.count { row[id] = -Float.greatestFiniteMagnitude }
                    floorRow = MLXArray(row).reshaped([1, row.count])
                }
                if let row = floorRow { l = l + row }
            }
            let y = sampler.sample(logits: l)
            // A NaN anywhere in the row means the forward pass broke — a
            // command buffer that ran out of memory, an overflow — and every
            // token after it is noise: the model "says" "!!!!!!!!" (token 0)
            // and the cache it says it into is spoiled. Checked in the same
            // evaluation as the token, at no cost worth measuring.
            let broken = MLX.isNaN(l).any()
            eval(y, broken)
            if broken.item(Bool.self) { spoiled = true }
            processor?.didSample(token: y)
            return y.item(Int.self)
        }

        var detok = SafeStreamingDetokenizer(tokenizer: context.tokenizer)
        // Every token this turn puts into the cache, so the next turn can
        // match against them instead of trimming them away unseen.
        var generatedIds: [Int] = []
        var dumpIds: [Int] = []
        var dumpStreamed = ""
        let dumpTokens = ProcessInfo.processInfo.environment["CHATY_MLX_DUMP_TOKENS"] == "1"
        let started = Date()
        var done = 0
        var reason = "eos"
        let maxTokens = gp.maxTokens ?? Int.max

        // ---- multi-token prediction -------------------------------------
        // The head guesses a run of tokens; the trunk checks the whole run in
        // ONE forward pass. Every token that survives is one the trunk itself
        // chose — the first guess it disagrees with ends the run, and the
        // trunk's own choice at that position is kept. What comes out is what
        // plain decoding would have produced; only the number of forward
        // passes changes, and on this hardware that is what costs time.
        let speculation = self.mtp
        let hiddenSource = speculation != nil ? MTPTarget(context.model) : nil
        let mtpCache: [KVCache] = speculation?.head.newCache() ?? []
        let mtpStats = ProcessInfo.processInfo.environment["CHATY_MLX_MTP_STATS"] == "1"
        var mtpRounds = 0
        var mtpAccepted = 0
        var mtpHits: [Int] = []
        var mtpTries: [Int] = []
        var mtpDeclined = 0
        // Both of these end at a read-back, which synchronises — so wall time
        // around them is the real cost, with nothing extra forced.
        var tDraft = 0.0, tVerify = 0.0, redos = 0
        // What a rejected guess actually costs, split in two. Both are
        // avoidable in principle — the trunk pass that verifies the batch
        // already computes the state after every position, it just does not
        // hand any of them back — so they are worth measuring before anyone
        // pays to make the recurrence give them up.
        var tSnapshot = 0.0, tRedo = 0.0
        /// Tokens already settled by a verified run, waiting their turn.
        var settled: [Int] = []
        /// The close of a thought the user skipped: given, not drawn, and
        /// read into the cache like any other token, so the reply goes on as
        /// if the model had closed the thought there itself.
        var forced: [Int] = []
        var given = false
        /// The trunk's hidden state for the last position it consumed — the
        /// head's starting point for its first guess.
        var trunkHidden: MLXArray? = nil
        var draftSampler: LogitSampler? = nil
        if let speculation, hiddenSource != nil {
            var dp = GenerateParameters(
                temperature: speculation.sampler.temperature,
                topP: speculation.sampler.topP)
            dp.topK = speculation.sampler.topK
            draftSampler = dp.sampler()
        }

        /// One trunk pass over `toks`, keeping the hidden states.
        func trunkEval(_ toks: [Int]) -> (logits: MLXArray, hidden: MLXArray)? {
            guard let hiddenSource else { return nil }
            let t = LMInput.Text(tokens: MLXArray(toks.map(Int32.init)))
            guard
                let (out, h) = withPreparedCache(cache, lengths: t.sequenceLengths, {
                    hiddenSource.hiddenStates(t[text: .newAxis], cache: cache, state: state)
                })
            else { return nil }
            state = out.state
            return (out.logits, h)
        }

        /// Sample from a hidden state the head produced, leaving the answer
        /// on the GPU so the next guess can be fed from it directly, along with
        /// how sure the head is of it.
        ///
        /// The confidence comes back on the GPU too, so it costs no extra
        /// synchronisation: it is read in the same round trip as the token id
        /// that has to be read anyway.
        func draftFrom(_ h: MLXArray) -> (id: MLXArray, p: MLXArray)? {
            guard let hiddenSource, let draftSampler else { return nil }
            let l = hiddenSource.logits(fromHidden: h)[0..., -1, 0...]
            let id = draftSampler.sample(logits: l)
            // The probability the head gives the token it just chose. Gathered
            // with `takeAlong` rather than subscripted by a lazy index: the
            // sampler's answer is an array on the GPU, and using it as a
            // subscript takes the sidecar down.
            let p = MLX.takeAlong(
                MLX.softmax(l.asType(.float32), axis: -1), id.reshaped(1, 1), axis: -1
            ).reshaped(1)
            return (id, p)
        }

        /// Refill `settled` by drafting `depth` tokens and having the trunk
        /// check them. `tok` is the token the trunk has NOT consumed yet.
        func speculate(from tok: Int, depth: Int) -> Bool {
            guard let speculation, let hiddenSource, let h0 = trunkHidden else { return false }

            // `mtp_position_mode: local`: the head's positions belong to the
            // draft window, not to the conversation. Its cache starts empty
            // every round, so guess two is at position one however many
            // thousand tokens the trunk is into the answer.
            // Guess forward from the token about to be consumed.
            // The guesses chain on the GPU: each one is fed straight back in
            // as an embedding without ever coming back to the CPU. Reading a
            // token id costs a synchronisation, and three of those per round
            // is most of what a round wins.
            let tD0 = Date()
            var draftIds: [MLXArray] = []
            var draftPs: [MLXArray] = []
            var h = h0
            var previous = MLXArray([Int32(tok)])
            for _ in 0 ..< depth {
                let e = hiddenSource.embed(previous)[.newAxis]
                h = speculation.head(embedding: e, hidden: h, cache: mtpCache.first)
                guard let next = draftFrom(h) else { return false }
                draftIds.append(next.id)
                draftPs.append(next.p)
                previous = next.id
            }
            let headSteps = draftIds.count
            var drafts = concatenated(draftIds).asArray(Int32.self).map(Int.init)
            let confidence = concatenated(draftPs).asArray(Float.self)
            if mtpStats { tDraft += Date().timeIntervalSince(tD0) }

            // Keep only the guesses the head is actually sure of, and stop at
            // the first one it is not.
            //
            // This is what makes a round safe to take. A guess that survives
            // wins a token; a guess that does not costs the round a WIDER
            // trunk pass and then a second pass to put the recurrent layers
            // back where they were — three quarters of this model's layers
            // cannot be rewound, only re-run. So a wrong guess costs about two
            // and a half plain steps, and at that price a round only pays if
            // it is right most of the time. Measured throughput cannot tell
            // this apart in advance; the head's own confidence can, and it
            // knows per token rather than per few dozen.
            if let weak = confidence.firstIndex(where: { $0 < speculation.minConfidence }) {
                drafts.removeSubrange(weak...)
            }
            if drafts.isEmpty {
                // Nothing worth checking. Give the head back the positions it
                // read while deciding — it cannot re-read a position it still
                // holds — and let the caller take an ordinary step.
                for c in mtpCache { _ = c.trim(headSteps) }
                if mtpStats { mtpDeclined += 1 }
                speculation.governor?.record(extra: 0)
                return false
            }

            // One pass over the token AND every guess: the trunk's answer at
            // each position is the token that really follows it. Leaving the
            // last guess out of the batch makes it unverifiable — it can never
            // be accepted, so a depth of three would only ever pay for two.
            let checked = [tok] + drafts

            // This trunk is a hybrid: three layers in four keep a RECURRENT
            // state, and a recurrent state cannot be rewound — `trim` on those
            // caches does nothing and says so. Letting them read guesses that
            // are then rejected leaves them having absorbed tokens the answer
            // never contained, permanently, and the reply degenerates into
            // repetition within a few rounds. The recurrent state is small and
            // fixed-size, so it is copied before anything speculative is read
            // and put back when a run is cut short; the attention caches are
            // large and rewindable, so they are trimmed instead of copied.
            let rewindable = cache.filter { $0.isTrimmable }
            let recurrent = cache.filter { !$0.isTrimmable }
            let tS0 = Date()
            let snapshot = recurrent.map { $0.copy() }
            if mtpStats {
                // `copy()` is lazy in MLX; without forcing it here the cost
                // lands in whatever evaluates next and the number is a lie.
                eval(snapshot.flatMap { $0.state })
                tSnapshot += Date().timeIntervalSince(tS0)
            }
            // The rope state advances with the batch too, and rewinding the
            // caches without it leaves the next pass computing positions for
            // tokens that were thrown away.
            let savedState = state

            let tV0 = Date()
            guard let (logits, hidden) = trunkEval(checked) else { return false }

            // Verification draws from the trunk with the SAME sampler plain
            // decoding would have used. Reading the trunk's most likely token
            // instead is the tempting shortcut and it is wrong: the reply is
            // then greedy whatever temperature was asked for, so turning the
            // head on would quietly change the answer rather than just hasten
            // it. What makes the run lossless is that every emitted token is a
            // fresh draw from the trunk's own distribution — whether it
            // happened to match the guess only decides how far the run gets.
            //
            // A penalty, when there is one, is applied to the guesses on a
            // COPY: its state must follow the tokens that are actually kept,
            // and rounds throw guesses away. The copy is right for every
            // position up to the first disagreement — the only positions whose
            // answers are used — because up to there the guesses and the draws
            // are the same tokens. The real processor is advanced below, over
            // what survives.
            //
            // Reading position by position would cost a GPU synchronisation
            // each time, and a round that synchronises seven times cannot beat
            // plain decoding that synchronises once however many tokens it
            // wins — so the draws are built as one graph and read back once.
            let drawn: MLXArray
            if var penalties = processor {
                var perPosition: [MLXArray] = []
                for i in 0 ..< checked.count {
                    let l = penalties.process(logits: logits[0..., i, 0...])
                    let y = sampler.sample(logits: l)
                    penalties.didSample(token: y)
                    perPosition.append(y)
                }
                drawn = concatenated(perPosition)
            } else {
                drawn = sampler.sample(logits: logits[0])
            }
            let truths = drawn.asArray(Int32.self)
            if mtpStats { tVerify += Date().timeIntervalSince(tV0) }

            var accepted: [Int] = []
            var kept = 1  // the token itself is always consumed
            for i in 0 ..< checked.count {
                let truth = Int(truths[i])
                accepted.append(truth)
                if i >= drafts.count { break }  // the bonus token, nothing to check
                if truth != drafts[i] { break }  // the run ends here
                kept += 1
            }
            for t in accepted { processor?.didSample(token: MLXArray(Int32(t))) }

            // Everything the trunk read past the accepted run never happened.
            // The trunk consumed `checked.count` positions and keeps `kept`;
            // the head consumed one position per guess and keeps the guesses
            // that survived, which is one fewer than the trunk's count.
            if mtpStats {
                mtpRounds += 1
                for i in 0 ..< min(drafts.count, accepted.count) where i < accepted.count {
                    if i >= mtpHits.count { mtpHits.append(0); mtpTries.append(0) }
                    if i < kept - 1 { mtpHits[i] += 1 }
                    if i <= kept - 1 { mtpTries[i] += 1 }
                }
                mtpAccepted += accepted.count
            }

            var lastHidden = hidden
            if kept < checked.count {
                // Put every layer back to where it stood before the guesses,
                // then let it read exactly the tokens that survived. One extra
                // pass, and only when a run was cut short.
                let tR0 = Date()
                for (var c, saved) in zip(recurrent, snapshot) {
                    if let arrays = c as? ArraysCache, let was = saved as? ArraysCache {
                        // A recurrent layer's state is its arrays and its
                        // offset (one sequence, no padding); mlx-swift-lm
                        // forbids setting its layout, which never changed.
                        arrays.state = was.state
                        arrays.offset = was.offset
                    } else {
                        c.state = saved.state
                        c.metaState = saved.metaState
                    }
                }
                for c in rewindable { _ = c.trim(checked.count) }
                state = savedState
                guard let redo = trunkEval(Array(checked.prefix(kept))) else { return false }
                lastHidden = redo.hidden
                if mtpStats {
                    eval(lastHidden)
                    tRedo += Date().timeIntervalSince(tR0)
                    redos += 1
                }
            }
            // The head read one position per guess; the guesses that did not
            // survive have to leave its context too, or every later round
            // attends to tokens the answer never contained.
            let headOvershoot = headSteps - (kept - 1)
            if headOvershoot > 0 {
                for c in mtpCache { _ = c.trim(headOvershoot) }
            }

            trunkHidden = lastHidden[0..., (kept - 1) ..< kept, 0...]
            settled = accepted
            speculation.governor?.record(extra: max(0, accepted.count - 1))
            return !settled.isEmpty
        }

        // The final prompt token, evaluated with the threaded state so its
        // logits (which pick the first generated token) are position-true.
        var tok: Int
        if speculation != nil, let first = trunkEval([tokens[total - 1]]) {
            trunkHidden = first.hidden[0..., (first.hidden.dim(1) - 1)..., 0...]
            tok = sample(first.logits)
        } else {
            tok = sample(stepEval(tokens[total - 1]))
        }
        while true {
            if cancelFlag.isSet {
                reason = "cancelled"
                break
            }
            // A given token never ends the reply — Harmony's `<|end|>` is an
            // end of turn to some checkpoints, and here it ends a thought.
            if !given, tok == unknownId || stopIds.contains(tok) { break }
            given = false
            done += 1
            // Kick the next forward off, then detokenize/emit the current
            // token while the GPU runs it. With a head in play the "next
            // forward" checks a whole run of guesses at once, and what it
            // settles is queued.
            var logits: MLXArray? = nil
            if let speculation {
                if settled.isEmpty {
                    // The governor can put the head down for a stretch; when it
                    // has, this decodes exactly as it would with no head at
                    // all — no guess, no head pass, nothing to pay back.
                    // A Skip waiting, or its close still being given: no
                    // guesses — the next tokens are not the model's to draw.
                    let run = (speculation.governor?.shouldSpeculate() ?? true)
                        && forced.isEmpty && !skipThought.isFull
                        && (floorIds.isEmpty || done >= floorUntil)
                    if run {
                        _ = speculate(from: tok, depth: speculation.depth)
                    } else if let step = trunkEval([tok]) {
                        // Plain decoding, but down the path that keeps hidden
                        // states: the next round can only guess if it has the
                        // trunk's hidden for the token just consumed, so an
                        // unspeculated step still has to come back this way.
                        asyncEval(step.logits)
                        trunkHidden = step.hidden[0..., (step.hidden.dim(1) - 1)..., 0...]
                        logits = step.logits
                    }
                }
            } else {
                let l = stepEval(tok)
                asyncEval(l)
                logits = l
            }
            detok.append(token: tok)
            generatedIds.append(tok)
            if dumpTokens { dumpIds.append(tok) }
            if let piece = detok.next() {
                if dumpTokens { dumpStreamed += piece }
                // `n`: tokens so far, for the app's think ceiling.
                out.emit(["event": "token", "text": piece, "n": done])
            }
            if done >= maxTokens {
                reason = "length"
                break
            }
            // Context budget from our own ledger — hybrid caches misreport
            // offset (MambaCache never advances it), so `total + done` is the
            // only trustworthy population count.
            if nCtxCap > 0, total + done >= nCtxCap {
                reason = "context"
                break
            }
            // Taken only with no settled run in hand: all but the last of
            // those are in the cache already.
            if floorIds.isEmpty, let (close, until) = thinkFloor.take() {
                // Held only when the close is one token: a tag spelt in pieces
                // would hold back an ordinary piece of text.
                let tag = String(close.drop(while: { $0 == "\n" || $0 == " " }))
                if let first = context.tokenizer.encode(text: tag, addSpecialTokens: false).first {
                    let piece = context.tokenizer.decode(tokenIds: [first], skipSpecialTokens: false)
                    if piece.count > 2, piece.hasPrefix("<"), piece.hasSuffix(">"), tag.hasPrefix(piece) {
                        floorIds = [first] + Array(stopIds)
                        floorUntil = until
                        floorRow = nil
                    }
                }
            }
            if forced.isEmpty, settled.isEmpty, let close = skipThought.take() {
                forced = context.tokenizer.encode(text: close, addSpecialTokens: false)
            }
            if !forced.isEmpty {
                // The logits this step computed go unread.
                tok = forced.removeFirst()
                given = true
                if tok == floorIds.first { floorIds = [] }
                processor?.didSample(token: MLXArray(Int32(tok)))
                continue
            }
            if let logits {
                tok = sample(logits)
            } else if !settled.isEmpty {
                tok = settled.removeFirst()
            } else {
                // The head could not be used for this step (a trunk that keeps
                // its hidden states, a head that failed to load): fall back to
                // one ordinary step rather than ending the turn.
                tok = sample(stepEval(tok))
            }
            if spoiled { break }
        }
        // The token drawn from the broken step is never shown. Thrown, so the
        // engine drops the spoiled cache (see `generate`) and the next turn
        // reads its prompt afresh instead of continuing from noise.
        if spoiled { throw SpoiledLogits() }
        if dumpTokens {
            let whole = context.tokenizer.decode(tokenIds: dumpIds)
            log("STREAMED[\(dumpStreamed.count)]>>>" + dumpStreamed + "<<<END")
            log("WHOLE[\(whole.count)]>>>" + whole + "<<<END")
            log("MATCH=\(dumpStreamed == whole)")
            log("IDS \(dumpIds.prefix(40))")
        }
        if mtpStats, mtpRounds > 0 {
            let rates = zip(mtpHits, mtpTries).map { t in
                t.1 > 0 ? String(format: "%.3f", Double(t.0) / Double(t.1)) : "-"
            }
            FileHandle.standardError.write(
                Data(
                    ("chaty-mlx: MTP rounds=\(mtpRounds) declined=\(mtpDeclined) tokens=\(mtpAccepted) "
                        + "per-token=\(String(format: "%.2f", Double(mtpAccepted) / Double(mtpRounds))) "
                        + "acceptance=[\(rates.joined(separator: ", "))] "
                        + "draft=\(String(format: "%.1f", tDraft))s verify=\(String(format: "%.1f", tVerify))s "
                        + "redos=\(redos) "
                        + String(
                            format: "snap=%.1fs redo=%.1fs", tSnapshot, tRedo)
                        + (speculation?.governor.map { " " + $0.summary } ?? "")
                        + "\n").utf8))
        }
        let dt = max(Date().timeIntervalSince(started), 0.001)
        self.finish(
            prompt: total, done: done, tps: Double(done) / dt, reason: reason,
            generated: recorded + generatedIds, images: imageKeys, state: recordedState,
            evaluated: total + done, reused: reused,
            lastGeneratedIds: generatedIds, lastTokenizer: context.tokenizer)
    }

    /// Compile what a speculative round needs, before a reply needs it.
    private func warmSpeculation(_ mtp: MTPSetup) async {
        guard let container else { return }
        await container.perform { context in
            guard let hiddenSource = MTPTarget(context.model),
                let cache = try? context.model.newCache(parameters: nil)
            else { return }
            let ids = MLXArray([Int32(0), Int32(0)])
            let t = LMInput.Text(tokens: ids)
            // The widths a round uses: two for the verify pass, one for the
            // ordinary step a declined round falls back to.
            guard
                let (out, h) = withPreparedCache(cache, lengths: t.sequenceLengths, {
                    hiddenSource.hiddenStates(t[text: .newAxis], cache: cache, state: nil)
                })
            else { return }
            let e = hiddenSource.embed(ids[0 ..< 1])[.newAxis]
            let hh = mtp.head(
                embedding: e, hidden: h[0..., 0 ..< 1, 0...], cache: mtp.head.newCache().first)
            let l = hiddenSource.logits(fromHidden: hh)[0..., -1, 0...]
            eval(out.logits, MLX.softmax(l.asType(.float32), axis: -1))
        }
    }

    private func finish(
        prompt: Int, done: Int, tps: Double, reason: String, generated: [Int]?,
        images: [String] = [], state: LMOutput.State? = nil, evaluated: Int = 0,
        reused: Int = 0, lastGeneratedIds: [Int]? = nil,
        lastTokenizer: (any MLXLMCommon.Tokenizer)? = nil
    ) {
        // Remember EVERY token the cache now holds — the prompt and the reply
        // this turn generated. Recording only the prompt made the generated
        // tail look like excess that the next turn had to trim away, and a
        // model whose memory cannot rewind answered that by clearing the cache
        // and re-reading the whole conversation. With the reply in the ledger,
        // a turn that only appends (an agent posting a tool result) matches
        // right to the end: nothing to trim, nothing to re-read.
        if ProcessInfo.processInfo.environment["CHATY_MLX_MEMLOG"] == "1" {
            let m = Memory.snapshot()
            let rec = GPU.maxRecommendedWorkingSetBytes() ?? 0
            log(
                "MEM prompt=\(prompt) gen=\(done) tps=\(String(format: "%.1f", tps)) reason=\(reason) "
                    + "active=\(m.activeMemory >> 20)MB cache=\(m.cacheMemory >> 20)MB "
                    + "peak=\(m.peakMemory >> 20)MB recommended=\(rec >> 20)MB")
        }
        if let generated {
            kvTokens = generated
            if meta.inkling, let tok = lastTokenizer {
                inklingAnchor = (Array(tok.decode(tokenIds: generated, skipSpecialTokens: false).unicodeScalars), generated)
            } else {
                inklingAnchor = nil
            }
            kvImageKeys = images
            kvState = state
            kvEvaluated = evaluated
            // What this turn occupies, against the text the app will store for
            // it, so the next prompt can replay rather than re-encode.
            kvTurnKeys = liveTurnKeys ?? []
            if let ids = lastGeneratedIds, !ids.isEmpty, let tok = lastTokenizer {
                let whole = tok.decode(tokenIds: ids, skipSpecialTokens: false)
                // Under two keys, because the app stores a turn one of two
                // ways: verbatim, or — where the template reads thinking from
                // its own field (Qwen3.8) — with the reasoning split out and
                // only the answer left in `content`. Either is a legitimate
                // way to ask for the same turn back.
                var keys = [whole]
                // The same cut the app makes, both marker spellings normalised
                // first: `<think>` for Qwen, a thought channel for Gemma. A
                // turn that ran out of tokens mid-thought has no answer at all,
                // which is why the reasoning alone has to be part of the key —
                // `content` is empty and would match every such turn.
                let norm = whole.replacingOccurrences(of: "<|channel>", with: "<think>")
                    .replacingOccurrences(of: "<channel|>", with: "</think>")
                var reasoning = "", answer = norm
                if let atem = atemSplit(whole) {
                    (reasoning, answer) = atem
                    // And as it came, for a turn the app stores whole — one
                    // with no thought to split out.
                    let raw = whole.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !raw.isEmpty, raw != whole { keys.append(raw) }
                } else if let c = norm.range(of: "</think>") {
                    let o = norm.range(of: "<think>")
                    let head = (o != nil && o!.lowerBound < c.lowerBound) ? o!.upperBound : norm.startIndex
                    reasoning = String(norm[head ..< c.lowerBound])
                    answer = String(norm[c.upperBound...])
                } else if let o = norm.range(of: "<think>") {
                    reasoning = String(norm[o.upperBound...])
                    answer = ""
                }
                let ans = answer.trimmingCharacters(in: .whitespacesAndNewlines)
                let rsn = reasoning.trimmingCharacters(in: .whitespacesAndNewlines)
                if !ans.isEmpty, ans != whole { keys.append(ans) }
                if !rsn.isEmpty {
                    keys.append(rsn + "\u{0}" + ans)
                } else {
                    // No markers at all. That is either an ordinary answer —
                    // already keyed by `whole` — or a turn whose thinking block
                    // the TEMPLATE opened, so the model wrote reasoning without
                    // ever announcing it (Qwen3.8). The app stores that one as
                    // reasoning with empty content, and it has to be findable
                    // under that shape too.
                    keys.append(
                        whole.trimmingCharacters(in: .whitespacesAndNewlines) + "\u{0}")
                }
                for key in keys where !key.isEmpty {
                    if turnIds[key] == nil { turnOrder.append(key) }
                    turnIds[key] = pendingBlock + ids
                }
                // Forget a record once its turn has left the conversation, and
                // not before. This used to be a flat 128 keys, first in first
                // out — two or three keys a turn, so some forty turns — and a
                // coding run goes far past that without ever compacting. Every
                // new step then evicted a turn the prompt still carried; that
                // turn fell back to being re-encoded from its text, the ids no
                // longer matched what the cache held, and the whole conversation
                // was re-read. On every step, from that step on.
                kvTurnKeys = (liveTurnKeys ?? []).union(keys)
                if let live = liveTurnKeys {
                    // A set-aside conversation's turns are still in it.
                    var keep = live.union(keys).union(outerTurnKeys)
                    for a in asides { keep.formUnion(a.turnKeys) }
                    turnOrder.removeAll { key in
                        guard !keep.contains(key) else { return false }
                        turnIds.removeValue(forKey: key)
                        return true
                    }
                }
                liveTurnKeys = nil
                // A backstop for a conversation that never ends, not a policy.
                while turnOrder.count > 8192 {
                    turnIds.removeValue(forKey: turnOrder.removeFirst())
                }
            }
        } else {
            kvCache = nil
            kvTokens = []
            kvImageKeys = []
            kvState = nil
            kvEvaluated = 0
            kvTurnKeys = []
        }
        out.emit([
            "event": "done", "promptTokens": prompt, "completionTokens": done,
            "tokensPerSecond": tps, "stopReason": reason,
            // How many prompt tokens were resumed from the previous turn's
            // cache — observability for the cross-conversation-contamination
            // regression tests (0 = evaluated from scratch).
            "reused": reused,
        ])
    }
}

// MARK: - main loop

@main
struct ChatyMLX {
    static func main() async {
        // The same binary runs image models: `--image` speaks chaty-sd's
        // protocol instead of the chat one (see Diffusion/ImageServer.swift).
        if CommandLine.arguments.contains("--image") {
            await ImageServer.main()
            return
        }
        if let i = CommandLine.arguments.firstIndex(of: "--image-selftest"), CommandLine.arguments.count > i + 3 {
            let a = CommandLine.arguments
            await ImageSelfTest.run(model: a[i + 1], ref: a[i + 2], out: a[i + 3])
            _exit(0)
        }
        if let i = CommandLine.arguments.firstIndex(of: "--image-tokens"), CommandLine.arguments.count > i + 2 {
            let a = CommandLine.arguments
            await ImageSelfTest.tokens(model: a[i + 1], prompts: a[i + 2])
            _exit(0)
        }
        // Keep MLX's buffer cache modest so an idle sidecar doesn't sit on
        // gigabytes of recycled GPU buffers.
        Memory.cacheLimit = 256 * 1024 * 1024

        let engine = Engine()
        out.emit(["event": "ready", "protocol": "1"])
        log("ready")

        var generation: Task<Void, Never>? = nil
        do {
            for try await line in FileHandle.standardInput.bytes.lines {
                guard !line.isEmpty, let data = line.data(using: .utf8) else { continue }
                let cmd: WireCmd
                do {
                    cmd = try JSONDecoder().decode(WireCmd.self, from: data)
                } catch {
                    out.error("无法解析命令 (bad command): \(error)")
                    continue
                }
                switch cmd.cmd {
                case "load":
                    guard let path = cmd.path else {
                        out.error("load 缺少 path (load requires path)")
                        continue
                    }
                    await engine.load(
                        path: path, nCtx: cmd.nCtx, known: cmd.ctxKnown,
                        speculative: cmd.speculative ?? false)
                    if engine.container != nil, let dir = cmd.keepDir, let key = cmd.keepKey,
                        let id = cmd.keepEngine, ProcessInfo.processInfo.environment["CHATY_KEEP"] != "0"
                    {
                        engine.openStore(
                            KeepStore(
                                dir: URL(fileURLWithPath: dir), key: key, engine: id, model: cmd.keepModel ?? path,
                                room: cmd.keepRoom ?? 0))
                    }
                case "generate":
                    guard let messages = cmd.messages else {
                        out.error("generate 缺少 messages (generate requires messages)")
                        continue
                    }
                    let params = cmd.params ?? WireParams()
                    await generation?.value  // one at a time
                    generation = Task {
                        await engine.generate(messages: messages, params: params)
                    }
                case "keepDisk":
                    // After what is generating: the folder goes in turn with
                    // what is written to it. Without its fields, nothing is
                    // kept on disk.
                    let dir = cmd.keepDir, key = cmd.keepKey, id = cmd.keepEngine
                    let model = cmd.keepModel ?? "", room = cmd.keepRoom ?? 0
                    let before = generation
                    generation = Task {
                        await before?.value
                        var next: KeepStore?
                        if let dir, let key, let id, ProcessInfo.processInfo.environment["CHATY_KEEP"] != "0" {
                            next = KeepStore(dir: URL(fileURLWithPath: dir), key: key, engine: id, model: model, room: room)
                        }
                        let went = engine.setKeepDisk(next)
                        log("keep: \(next == nil ? "not kept" : "kept") on disk, \(went) conversation(s) on disk gone")
                    }
                case "forget":
                    // After what is generating, before what comes next.
                    let tags = cmd.tags ?? []
                    let before = generation
                    generation = Task {
                        await before?.value
                        let went = engine.forgetKept(tags)
                        if went > 0 { log("keep: \(went) kept for a deleted conversation gone") }
                    }
                case "cancel":
                    engine.cancelFlag.set()
                case "skip_think":
                    if let text = cmd.text, !text.isEmpty { engine.skipThought.put(text) }
                case "think_floor":
                    if let text = cmd.text, !text.isEmpty, let until = cmd.until {
                        engine.thinkFloor.put(text, until: until)
                    }
                case "quit":
                    engine.cancelFlag.set()
                    await generation?.value
                    if cmd.save == true { log("keep: " + engine.saveKept()) }
                    // _exit skips atexit/static destructors: MLX's Metal
                    // teardown segfaults when run from exit handlers (same
                    // class of crash as the app's old tray-quit issue), and
                    // the OS reclaims everything anyway.
                    _exit(0)
                default:
                    out.error("未知命令 (unknown command): \(cmd.cmd)")
                }
            }
        } catch {
            log("stdin error: \(error)")
        }
        // stdin closed — parent is gone; don't outlive it. (_exit: see above.)
        engine.cancelFlag.set()
        await generation?.value
        _exit(0)
    }
}
