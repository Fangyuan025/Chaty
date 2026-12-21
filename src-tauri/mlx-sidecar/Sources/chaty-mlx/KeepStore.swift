// What the engine keeps, on disk: the conversations set aside where memory
// has no room for them, and all of them as the engine goes — read back by the
// next load of the same model, after the app restarts or another model has
// been in its place. One read back goes from disk at once, to go back there
// as the engine goes. The app's other engine does the same (kvkeep.rs), in the
// same folder: one subfolder per model, named by the app, which also deletes
// the folders of the models used longest ago to keep the whole within bounds.

import Foundation
import MLX
import MLXLMCommon

/// A conversation's files: its cache, `<id>.safetensors`, and each point's,
/// `<id>.p<k>.safetensors`. Deleted when the last conversation holding them
/// goes — unless a manifest names them, and the next load is to read them.
final class KeepFile {
    let dir: URL
    let id: String
    let points: Int
    var named = false

    init(dir: URL, id: String, points: Int) {
        self.dir = dir
        self.id = id
        self.points = points
    }

    var cacheURL: URL { dir.appendingPathComponent("\(id).safetensors") }
    func pointURL(_ k: Int) -> URL { dir.appendingPathComponent("\(id).p\(k).safetensors") }
    var urls: [URL] { [cacheURL] + (0 ..< points).map(pointURL) }

    var size: Int {
        urls.reduce(0) { sum, url in
            sum + ((try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? 0)
        }
    }

    deinit {
        guard !named else { return }
        for url in urls { try? FileManager.default.removeItem(at: url) }
    }
}

/// Where a conversation set aside is on disk, and what reading it back takes.
struct KeepDisk {
    let file: KeepFile
    /// For each point, the layers it holds (the recurrent ones), in order.
    let pointLayers: [[Int]]
    /// Memory it takes once read back.
    let loadBytes: Int
    let diskBytes: Int
}

struct KeepPointMeta: Codable {
    var n: Int
    var boundary: Bool
    var bytes: Int
    var layers: [Int]
}

struct KeepEntryMeta: Codable {
    var file: String
    var tokens: [Int]
    var evaluated: Int
    var imageKeys: [String]
    var anchorText: String?
    var anchorIds: [Int]?
    var turnKeys: [String]
    /// The turn records its turns replay from (see `Engine.turnIds`).
    var records: [String: [Int]]
    var points: [KeepPointMeta]
    var trimmable: Bool
    var loadBytes: Int
    var diskBytes: Int
    var used: UInt64
    var tag: String?
    var at: UInt64
}

struct KeepManifest: Codable {
    var format: Int
    var key: String
    var engine: String
    var model: String
    var entries: [KeepEntryMeta]
}

/// This model's folder in the store, as the app named it at load.
final class KeepStore {
    static let format = 2
    let dir: URL
    let key: String
    let engine: String
    let model: String
    /// What the folder may take, the other models' left as they are.
    let room: Int
    private var metas: [String: KeepEntryMeta] = [:]
    private var next: UInt64

    init(dir: URL, key: String, engine: String, model: String, room: Int) {
        self.dir = dir
        self.key = key
        self.engine = engine
        self.model = model
        self.room = room
        next = UInt64(Date().timeIntervalSince1970 * 1000)
    }

    static func nowMs() -> UInt64 { UInt64(Date().timeIntervalSince1970 * 1000) }

    private var manifestURL: URL { dir.appendingPathComponent("manifest.json") }

    /// A name no file in the folder has.
    private func fresh() -> String {
        while true {
            next += 1
            let id = String(next, radix: 16)
            if !FileManager.default.fileExists(atPath: dir.appendingPathComponent("\(id).safetensors").path) {
                return id
            }
        }
    }

    /// Delete every file of the folder but the manifest and those of `ids`.
    private func sweep(keeping ids: Set<String>) {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        for name in names where name.hasSuffix(".safetensors") {
            let id = String(name.prefix { $0 != "." })
            if !ids.contains(id) {
                try? FileManager.default.removeItem(at: dir.appendingPathComponent(name))
            }
        }
    }

    /// What the last load of this model saved, as it was saved; anything else
    /// in the folder — another model's, another build's, what a save cut
    /// short left — goes.
    func restore() -> [(KeepEntryMeta, KeepFile)] {
        guard let data = try? Data(contentsOf: manifestURL),
            let m = try? JSONDecoder().decode(KeepManifest.self, from: data),
            m.format == Self.format, m.key == key, m.engine == engine
        else {
            try? FileManager.default.removeItem(at: dir)
            return []
        }
        var out: [(KeepEntryMeta, KeepFile)] = []
        for e in m.entries {
            let file = KeepFile(dir: dir, id: e.file, points: e.points.count)
            file.named = true
            guard file.urls.allSatisfy({ FileManager.default.fileExists(atPath: $0.path) }) else { continue }
            metas[e.file] = e
            out.append((e, file))
        }
        sweep(keeping: Set(out.map { $0.0.file }))
        return out
    }

    /// Write a conversation's cache and points to files of their own.
    func write(
        cache: [KVCache], state: LMOutput.State?, points: [Engine.Point]
    ) throws -> (KeepFile, [[Int]]) {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let id = fresh()
        // Thrown out of, its files go with it (not named).
        let file = KeepFile(dir: dir, id: id, points: points.count)
        try savePromptCache(url: file.cacheURL, cache: cache, state: state)
        var layers: [[Int]] = []
        for (k, p) in points.enumerated() {
            let idx = p.layers.indices.filter { p.layers[$0] != nil }
            guard !idx.isEmpty else { throw KeepError("a point with no state of its own") }
            try savePromptCache(url: file.pointURL(k), cache: idx.map { p.layers[$0]! }, state: p.state)
            layers.append(idx)
        }
        return (file, layers)
    }

    /// The cache and points a conversation's files hold.
    static func read(_ disk: KeepDisk, points: [Engine.Point]) throws -> ([KVCache], LMOutput.State?, [Engine.Point]) {
        let snap = try loadPromptCacheSnapshot(url: disk.file.cacheURL)
        var out = points
        for k in out.indices {
            guard k < disk.pointLayers.count else { throw KeepError("a point missing on disk") }
            let ps = try loadPromptCacheSnapshot(url: disk.file.pointURL(k))
            let idx = disk.pointLayers[k]
            guard ps.cache.count == idx.count, idx.allSatisfy({ $0 < snap.cache.count }) else {
                throw KeepError("a point that does not fit its cache")
            }
            var layers = [KVCache?](repeating: nil, count: snap.cache.count)
            for (j, i) in idx.enumerated() { layers[i] = ps.cache[j] }
            out[k].layers = layers
            out[k].state = ps.state
        }
        return (snap.cache, snap.state, out)
    }

    func remember(_ meta: KeepEntryMeta) { metas[meta.file] = meta }
    func meta(_ id: String) -> KeepEntryMeta? { metas[id] }

    /// A conversation read back from `file` is in the cache now: its files go
    /// at once, their disk space with them, and the manifest no longer names
    /// it. It goes to disk again as the engine goes, as it is then.
    func letGo(_ file: KeepFile) {
        metas[file.id] = nil
        if let data = try? Data(contentsOf: manifestURL),
            var m = try? JSONDecoder().decode(KeepManifest.self, from: data)
        {
            let before = m.entries.count
            m.entries.removeAll { $0.file == file.id }
            if m.entries.count != before {
                let tmp = dir.appendingPathComponent("manifest.json.tmp")
                guard (try? JSONEncoder().encode(m).write(to: tmp)) != nil, rename(tmp.path, manifestURL.path) == 0
                else {
                    // Better the files kept than a manifest naming some gone.
                    try? FileManager.default.removeItem(at: tmp)
                    return
                }
            }
        }
        file.named = false
        for url in file.urls { try? FileManager.default.removeItem(at: url) }
    }

    /// Name `entries` in a new manifest — replaced in one rename, so a save
    /// cut short leaves the last one whole — and delete every other file.
    func commit(_ entries: [KeepEntryMeta], files: [KeepFile]) throws {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let m = KeepManifest(format: Self.format, key: key, engine: engine, model: model, entries: entries)
        let tmp = dir.appendingPathComponent("manifest.json.tmp")
        try JSONEncoder().encode(m).write(to: tmp)
        guard rename(tmp.path, manifestURL.path) == 0 else {
            throw KeepError("could not write the manifest (errno \(errno))")
        }
        for f in files { f.named = true }
        sweep(keeping: Set(entries.map(\.file)))
    }
}

struct KeepError: Error, CustomStringConvertible {
    let description: String
    init(_ s: String) { description = s }
}
