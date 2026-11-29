// Two families whose chat templates take a turn apart and build it again,
// and refuse a conversation that does not hand them the parts:
//
//  - GigaChat 4: an assistant turn is a think block, text and a GCML call
//    block, built from `reasoning_content`, `content` and `tool_calls`; a tool
//    result is named by the call before it and is a template error after a
//    turn without one. Its thinking switch is a `reasoning` kwarg.
//  - Aion: a call is `tool_calls` written between `<|tool_call|>` and
//    `<|/tool_call|>`, and the template refuses its own control tokens inside
//    any message's text.
//
// A stored turn holds what the model wrote; this hands the template the
// parts. The GGUF engine does the same in jinja.rs.

import Foundation

enum TurnFamily: Sendable {
    case aion
    case gigachat4

    init?(template: String) {
        if template.contains("｜GCML｜invoke") {
            self = .gigachat4
        } else if template.contains("<|tool_call|>") && template.contains("<|tool_response|>") {
            self = .aion
        } else {
            return nil
        }
    }
}

/// Aion's control tokens; the template refuses each inside a message.
private let aionReserved = [
    "<|system|>", "<|user|>", "<|assistant|>", "<|end|>", "<|endofprompt|>",
    "<|tool|>", "<|/tool|>", "<|tool_call|>", "<|/tool_call|>", "<|tool_response|>",
]
/// Chaty's own instructions name the call markers: they ride through the
/// template as these and are put back once it has rendered.
let aionCallOpenStandIn = "\u{F8FF}aion-call\u{F8FF}"
let aionCallCloseStandIn = "\u{F8FF}/aion-call\u{F8FF}"

/// Text of a message with Aion's control tokens kept as text: a zero-width
/// space after the `<`.
private func aionPlain(_ s: String) -> String {
    var out = s
    for t in aionReserved where out.contains(t) {
        out = out.replacingOccurrences(of: t, with: "<\u{200B}" + t.dropFirst())
    }
    return out
}

/// What Chaty's `<tool_result name="…">` envelope holds, the envelope left
/// out — the template has a result wrapper of its own.
private func resultBody(_ content: String) -> String {
    guard content.hasPrefix("<tool_result"), let gt = content.range(of: ">\n") else { return content }
    var body = String(content[gt.upperBound...])
    while body.last?.isWhitespace == true { body.removeLast() }
    if body.hasSuffix("</tool_result>") { body.removeLast("</tool_result>".count) }
    if body.hasSuffix("\n") { body.removeLast() }
    return body
}

private func call(_ name: String, _ arguments: any Sendable) -> [String: any Sendable] {
    ["type": "function", "function": ["name": name, "arguments": arguments] as [String: any Sendable]]
}

/// An Aion turn: its text and its calls, each one's arguments the text it
/// wrote (the template writes a string back as it finds it).
private func aionTurn(_ content: String) -> (text: String, calls: [[String: any Sendable]]) {
    let open = "<|tool_call|>", close = "<|/tool_call|>"
    guard let first = content.range(of: open) else { return (content, []) }
    var text = String(content[..<first.lowerBound])
    var calls: [[String: any Sendable]] = []
    var rest = Substring(content[first.lowerBound...])
    while rest.hasPrefix(open) {
        let body = rest.dropFirst(open.count)
        let end = body.range(of: close)?.lowerBound ?? body.endIndex
        let json = body[..<end].trimmingCharacters(in: .whitespacesAndNewlines)
        let name = (try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])?["name"] as? String
        var args: String?
        if let r = json.range(of: "\"arguments\":") {
            var a = json[r.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines)
            if a.hasSuffix("}") { a.removeLast() }
            args = a.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let after = end == body.endIndex ? body.endIndex : body.index(end, offsetBy: close.count)
        if let name, let args {
            calls.append(call(name, args))
        } else {
            text += rest[..<after]
        }
        rest = body[after...].drop(while: \.isWhitespace)
        if !rest.hasPrefix(open) {
            text += rest
            break
        }
    }
    return (text, calls)
}

/// A GigaChat 4 turn: the thought (a stored turn keeps its `<think>…</think>`),
/// the text, and the calls of its GCML block, each argument a string when
/// written `string="true"` and JSON otherwise.
private func gigachat4Turn(_ content: String) -> (thought: String?, text: String, calls: [[String: any Sendable]]) {
    var rest = Substring(content).drop(while: \.isWhitespace)
    var thought: String?
    if rest.hasPrefix("<think>") {
        let body = rest.dropFirst("<think>".count)
        if let e = body.range(of: "</think>") {
            thought = String(body[..<e.lowerBound])
            rest = body[e.upperBound...]
        } else {
            thought = String(body)
            rest = ""
        }
    }
    rest = rest.drop(while: { $0 == "\n" })
    let open = "<｜GCML｜tool_calls>"
    guard let at = rest.range(of: open) else {
        return (thought, String(rest).trimmingTrailingNewlines(), [])
    }
    let text = String(rest[..<at.lowerBound]).trimmingTrailingNewlines()
    var block = rest[at.upperBound...]
    if let close = block.range(of: "</｜GCML｜tool_calls>") { block = block[..<close.lowerBound] }
    var calls: [[String: any Sendable]] = []
    let invoke = "<｜GCML｜invoke name=\"", param = "<｜GCML｜parameter name=\"", paramEnd = "</｜GCML｜parameter>"
    var b = block
    while let i = b.range(of: invoke) {
        let after = b[i.upperBound...]
        guard let q = after.range(of: "\">") else { break }
        let name = String(after[..<q.lowerBound]).trimmingCharacters(in: .whitespaces)
        var body = after[q.upperBound...]
        let end = body.range(of: "</｜GCML｜invoke>")
        let next = end.map { body[$0.upperBound...] } ?? ""
        if let end { body = body[..<end.lowerBound] }
        var args: [String: any Sendable] = [:]
        var p = body
        while let pi = p.range(of: param) {
            let a = p[pi.upperBound...]
            guard let kq = a.firstIndex(of: "\""), let gt = a[kq...].firstIndex(of: ">") else { break }
            let key = String(a[..<kq])
            let isText = a[a.index(after: kq)..<gt].contains("string=\"true\"")
            let v = a[a.index(after: gt)...]
            let ve = v.range(of: paramEnd)
            let raw = String(ve.map { v[..<$0.lowerBound] } ?? v)
            if isText {
                args[key] = raw
            } else if let j = try? JSONSerialization.jsonObject(
                with: Data(raw.trimmingCharacters(in: .whitespacesAndNewlines).utf8), options: [.fragmentsAllowed])
            {
                args[key] = sendable(j)
            } else {
                args[key] = raw
            }
            p = ve.map { v[$0.upperBound...] } ?? ""
        }
        calls.append(call(name, args))
        b = next
    }
    return (thought, calls.isEmpty ? String(rest).trimmingTrailingNewlines() : text, calls)
}

/// JSON from Foundation as values the template layer takes.
private func sendable(_ j: Any) -> any Sendable {
    switch j {
    case let s as String: return s
    case let n as NSNumber:
        if CFGetTypeID(n) == CFBooleanGetTypeID() { return n.boolValue }
        return n.doubleValue == n.doubleValue.rounded() && abs(n.doubleValue) < 1e15 ? n.intValue : n.doubleValue
    case let a as [Any]: return a.map(sendable)
    case let d as [String: Any]: return d.mapValues(sendable)
    default: return String(describing: j)
    }
}

private extension String {
    func trimmingTrailingNewlines() -> String {
        var s = self
        while s.hasSuffix("\n") { s.removeLast() }
        return s
    }
}

/// The conversation as these templates take it.
func familyMessages(_ messages: [WireMessage], _ family: TurnFamily) -> [[String: any Sendable]] {
    var structuredCall = false
    return messages.map { m in
        var d: [String: any Sendable] = ["role": m.role, "content": m.content]
        switch (family, m.role) {
        case (.gigachat4, "assistant"):
            let t = gigachat4Turn(m.content)
            let thought = (m.reasoningContent?.isEmpty == false) ? m.reasoningContent : t.thought
            if let thought { d["reasoning_content"] = thought }
            structuredCall = !t.calls.isEmpty
            // The template refuses a turn that is a thought alone.
            d["content"] = t.text.isEmpty && !structuredCall ? " " : t.text
            if structuredCall { d["tool_calls"] = t.calls }
        case (.aion, "assistant"):
            let t = aionTurn(m.content)
            structuredCall = !t.calls.isEmpty
            d["content"] = aionPlain(t.text)
            if structuredCall { d["tool_calls"] = t.calls }
        case (_, "tool"):
            // A result after a turn the template knows no call in goes as
            // what the user says.
            if !structuredCall { d["role"] = "user" }
            let body = resultBody(m.content)
            d["content"] = family == .aion ? aionPlain(body) : body
        case (.aion, "system"):
            d["content"] = aionPlain(
                m.content.replacingOccurrences(of: "<|tool_call|>", with: aionCallOpenStandIn)
                    .replacingOccurrences(of: "<|/tool_call|>", with: aionCallCloseStandIn))
        case (.aion, _):
            d["content"] = aionPlain(m.content)
            if m.role == "user" { structuredCall = false }
        default:
            if m.role == "user" { structuredCall = false }
        }
        return d
    }
}

// MARK: - GigaChat 4, rendered natively

/// GigaChat 4's prompt, written out the way its template writes a
/// conversation without tools (Chaty describes its tools in the system turn
/// and never hands the template a tool list):
///
///     <s>system<|role_sep|>\n{system}<|message_sep|>\n\n
///     user<|role_sep|>\n{text}<|message_sep|>\n\n
///     assistant<|role_sep|>\n<think>{thought}</think>\n\n{text}\n\n{GCML block}<|message_sep|>\n\n
///     function result<|role_sep|>\n<function_response name="{call}">{result}</function_response><|message_sep|>\n\n
///     assistant<|role_sep|>\n<think>            (thinking on)
///     assistant<|role_sep|>\n<think></think>\n\n (thinking off)
///
/// The Swift Jinja engine cannot run the template itself — it uses `call` as
/// a variable and a namespace attribute named `items`, both read differently
/// there — and the GGUF engine renders the same conversation through the real
/// template to the same text (jinja.rs `a_gigachat4_turn_goes_back_as_written`).
/// A call block goes back exactly as the model wrote it.
func gigachat4Prompt(_ messages: [WireMessage], thinking: Bool, bos: String) -> String {
    let roleSep = "<|role_sep|>\n"
    let msgSep = "<|message_sep|>\n\n"
    var out = bos
    var rest = messages[...]
    if let first = rest.first, first.role == "system" {
        out += "system" + roleSep + first.content + msgSep
        rest = rest.dropFirst()
    } else {
        out += "system" + roleSep + msgSep
    }
    var names: [String] = []
    var pending: [String] = []
    func flushResults() {
        guard !pending.isEmpty else { return }
        out += "function result" + roleSep + pending.joined(separator: "\n") + msgSep
        pending = []
    }
    for m in rest {
        if m.role == "tool", !names.isEmpty {
            let name = names[min(pending.count, names.count - 1)]
            pending.append("<function_response name=\"\(name)\">\(resultBody(m.content))</function_response>")
            continue
        }
        flushResults()
        switch m.role {
        case "assistant":
            let t = gigachat4Raw(m.content)
            var thought = (m.reasoningContent?.isEmpty == false) ? m.reasoningContent! : (t.thought ?? "")
            if !thinking { thought = "" }
            var blocks = ["<think>\(thought)</think>"]
            if !t.text.isEmpty { blocks.append(t.text) }
            if let call = t.block { blocks.append(call) }
            if t.text.isEmpty && t.block == nil { blocks.append(" ") }
            out += "assistant" + roleSep + blocks.joined(separator: "\n\n") + msgSep
            names = t.names
        case "tool":
            // A result after a turn with no call: what the user says.
            out += "user" + roleSep + resultBody(m.content) + msgSep
            names = []
        default:
            out += (m.role == "system" ? "system" : "user") + roleSep + m.content + msgSep
            names = []
        }
    }
    flushResults()
    out += "assistant" + roleSep + (thinking ? "<think>" : "<think></think>\n\n")
    return out
}

/// A stored GigaChat 4 turn: its thought, its text, its GCML call block as
/// written (closed if the stop cut its closer off) and the names it calls.
private func gigachat4Raw(_ content: String) -> (thought: String?, text: String, block: String?, names: [String]) {
    var rest = Substring(content).drop(while: \.isWhitespace)
    var thought: String?
    if rest.hasPrefix("<think>") {
        let body = rest.dropFirst("<think>".count)
        if let e = body.range(of: "</think>") {
            thought = String(body[..<e.lowerBound])
            rest = body[e.upperBound...]
        } else {
            thought = String(body)
            rest = ""
        }
    }
    rest = rest.drop(while: { $0 == "\n" })
    let open = "<｜GCML｜tool_calls>", close = "</｜GCML｜tool_calls>"
    guard let at = rest.range(of: open) else {
        return (thought, String(rest).trimmingTrailingNewlines(), nil, [])
    }
    let text = String(rest[..<at.lowerBound]).trimmingTrailingNewlines()
    var block = String(rest[at.lowerBound...])
    if let c = block.range(of: close) {
        block = String(block[..<c.upperBound])
    } else {
        block = block.trimmingTrailingNewlines() + "\n" + close
    }
    var names: [String] = []
    var scan = Substring(block)
    let invoke = "<｜GCML｜invoke name=\""
    while let i = scan.range(of: invoke) {
        let after = scan[i.upperBound...]
        guard let q = after.firstIndex(of: "\"") else { break }
        names.append(String(after[..<q]).trimmingCharacters(in: .whitespaces))
        scan = after[q...]
    }
    return (thought, text, block, names)
}
