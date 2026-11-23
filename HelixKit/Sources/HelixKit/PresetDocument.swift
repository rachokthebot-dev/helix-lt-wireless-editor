import Foundation

/// A Helix preset document: a blob holding three MessagePack values —
/// `"l6-helix"`, a binary section table, and the tone map. Layout from
/// TonePush's PROTOCOL.md "Layer 5" (github.com/crmne/tonepush, MIT).
/// Read-only for now: `tone` keeps the full map for later round-tripping.
public struct PresetDocument {
    public enum Kind: Int {
        case input = 0, output = 1, split = 2, join = 3, block = 6, empty = 8, unknown = -1
    }

    public struct Slot {
        /// Flattened slot number across both DSPs — what opcode 30 calls `block`.
        public let number: Int
        public let dsp: Int
        public let kind: Kind
        /// Index into `Helix.sym` (the device's model numbering).
        public let model: Int?
        /// Paired cab model on an amp+cab block, if any.
        public let pairedModel: Int?
        public let enabled: Bool
        /// Parameter values in device order, native units; switches as 0/1.
        public let values: [MPValue]
    }

    public static let magic = "l6-helix"

    public let tone: MPValue
    public let slots: [Slot]

    /// Snapshot names in order (tone key 10, its key 10, each name at key 4).
    public var snapshotNames: [String] {
        guard case let .array(entries)? = tone[10]?[10] else { return [] }
        return entries.map { $0[4]?.stringValue ?? "" }
    }

    /// Active snapshot, zero-based (tone key 10, its key 6; TonePush, checked on an LT).
    public var activeSnapshot: Int { tone[10]?[6]?.intValue ?? 0 }

    /// Tempo of the active snapshot, falling back to the preset's (tone key 5, its key 16).
    public var tempo: Double {
        if case let .array(entries)? = tone[10]?[10], entries.indices.contains(activeSnapshot),
           let t = entries[activeSnapshot][5]?.doubleValue { return t }
        return tone[5]?[16]?.doubleValue ?? 120
    }

    public init(_ blob: [UInt8]) throws {
        var r = MsgPackReader(blob)
        guard (try r.read()).stringValue == Self.magic else {
            throw HelixError.protocolError("preset document lacks the l6-helix magic")
        }
        _ = try r.read() // section table
        tone = try r.read()
        guard case .map = tone else { throw HelixError.protocolError("preset tone is not a map") }

        var slots: [Slot] = []
        for dsp in 0..<2 {
            guard case let .array(raw)? = tone[dsp]?[22] else { continue } // DSP 1 is nil on single-DSP units
            for s in raw {
                let kind = Kind(rawValue: s[19]?.intValue ?? -1) ?? .unknown
                var body = s[20] ?? .nil
                if kind == .split { body = body[15] ?? body }
                if kind == .join { body = body[17] ?? body }
                let model = body[24]?[25]?.intValue ?? body[8]?.intValue
                let paired = body[24]?[26]?.intValue.flatMap { $0 >= 0 ? $0 : nil }
                let valueArray = body[11] ?? body[7]
                var values: [MPValue] = []
                if case let .array(v)? = valueArray?[4] { values = v }
                slots.append(Slot(number: slots.count, dsp: dsp, kind: kind, model: model, pairedModel: paired,
                                  enabled: body[10]?.boolValue ?? true, values: values))
            }
        }
        self.slots = slots
    }

    /// Slots holding an effect, amp or cab.
    public var blocks: [Slot] { slots.filter { $0.kind == .block && $0.model != nil } }
}

/// The device's model table: `Helix.sym`, a JSON array shipped with Helix
/// Native. Entry n is model n, with its parameters in device order.
public struct ModelTable {
    public struct Entry: Decodable {
        public let symbol: String
        public let parameters: [String]
    }

    public let entries: [Entry]

    /// HX Edit does not ship the file; Helix Native installs it here.
    public static let defaultPaths = [
        "/Library/Application Support/Line 6/Helix Native/res/Helix.sym",
    ]

    public init(contentsOf url: URL) throws {
        entries = try JSONDecoder().decode([Entry].self, from: Data(contentsOf: url))
    }

    public static func load() -> ModelTable? {
        defaultPaths.lazy.compactMap { try? ModelTable(contentsOf: URL(fileURLWithPath: $0)) }.first
    }

    public subscript(model: Int) -> Entry? { entries.indices.contains(model) ? entries[model] : nil }

    /// Model number of a symbol, e.g. 100 for "HD2_DistMinotaurMono".
    public func model(symbol: String) -> Int? { entries.firstIndex { $0.symbol == symbol } }
}
