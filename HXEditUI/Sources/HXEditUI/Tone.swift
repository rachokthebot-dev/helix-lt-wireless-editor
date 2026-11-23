import Foundation

/// One processing block in the signal flow, as `.hlx` stores it under
/// data.tone.dspN.blockN.
public struct Block: Identifiable, Equatable {
    public var id: String { "\(dsp).\(key)" }
    public var dsp: Int
    public var key: String              // "block3"
    public var path: Int                // 0 = A, 1 = B
    public var position: Int            // 0...7
    public var modelID: String
    public var enabled: Bool
    public var hasCab: Bool             // amp with linked cab ("A+C")
    public var snapshotControlled: Bool // shown as [Name] in the flow
    public var params: [String: Double]
    /// Set when the block came from a device: its flattened slot number and
    /// its parameter ids in the order the device indexes them.
    public var deviceSlot: Int? = nil
    public var deviceParamIDs: [String] = []
    /// The `Helix.sym` symbol and paired cab model of a device block.
    public var deviceSymbol: String? = nil
    public var devicePairedModel: Int? = nil
}

/// Input/split/join/output state of one DSP.
public struct Routing: Equatable {
    public var inputA: String           // "Multi", "Guitar", "None", ...
    public var inputB: String?
    public var outputA: String          // "Path 2A", "Multi", ...
    public var outputB: String?
    public var splitPosition: Double    // between block positions, e.g. 0.5
    public var joinPosition: Double
    public var hasB: Bool { inputB != nil || outputB != nil }
}

public struct Tone: Equatable {
    public var name: String
    public var blocks: [Block]
    public var routing: [Routing]       // index = dsp
    public var snapshot: Int
    public var tempo: Double
    /// Snapshot names from the device; empty shows "SNAPSHOT n" for each of 8.
    public var snapshotNames: [String] = []

    public func blocks(dsp: Int, path: Int) -> [Block] {
        blocks.filter { $0.dsp == dsp && $0.path == path }
    }
}

extension Tone {
    /// Parses an `.hlx` preset (JSON). Unknown inputs/outputs fall back to the
    /// names HX Edit shows for an empty preset.
    public init?(hlx data: Data) {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let d = root["data"] as? [String: Any],
              let tone = d["tone"] as? [String: Any] else { return nil }
        let meta = d["meta"] as? [String: Any]
        let global = tone["global"] as? [String: Any]
        var blocks: [Block] = []
        var routing: [Routing] = []
        for dsp in 0..<2 {
            let dspDict = tone["dsp\(dsp)"] as? [String: Any] ?? [:]
            for (key, value) in dspDict where key.hasPrefix("block") {
                guard let b = value as? [String: Any], let model = b["@model"] as? String else { continue }
                var params: [String: Double] = [:]
                for (k, v) in b where !k.hasPrefix("@") {
                    if let n = v as? Double { params[k] = n } else if let bv = v as? Bool { params[k] = bv ? 1 : 0 }
                }
                blocks.append(Block(dsp: dsp, key: key, path: b["@path"] as? Int ?? 0,
                                    position: b["@position"] as? Int ?? 0, modelID: model,
                                    enabled: b["@enabled"] as? Bool ?? true, hasCab: b["@cab"] != nil,
                                    snapshotControlled: false, params: params))
            }
            let split = dspDict["split"] as? [String: Any]
            let join = dspDict["join"] as? [String: Any]
            let hasB = blocks.contains { $0.dsp == dsp && $0.path == 1 }
            routing.append(Routing(
                inputA: dsp == 0 ? "Multi" : "None", inputB: hasB ? "None" : nil,
                outputA: dsp == 0 ? "Path 2A" : "Multi", outputB: hasB ? (dsp == 0 ? "Path 2B" : "Multi") : nil,
                splitPosition: Double(split?["@position"] as? Int ?? 0) - 0.5,
                joinPosition: Double(join?["@position"] as? Int ?? 8) - 0.5))
        }
        self.init(name: meta?["name"] as? String ?? "New Preset",
                  blocks: blocks.sorted { ($0.dsp, $0.path, $0.position) < ($1.dsp, $1.path, $1.position) },
                  routing: routing,
                  snapshot: global?["@current_snapshot"] as? Int ?? 0,
                  tempo: global?["@tempo"] as? Double ?? 120)
    }

    /// Mirrors the "06D Sunset Shimmer" screenshot in the HX Edit Pilot's Guide
    /// (GUI Overview), so renders can be compared against it side by side.
    public static func demo(catalog: Catalog) -> Tone {
        func first(_ category: Int) -> String {
            catalog.category(id: category)?.subcategories.first?.models.first?.id ?? "None"
        }
        func block(_ dsp: Int, _ path: Int, _ pos: Int, _ model: String, enabled: Bool = true,
                   cab: Bool = false, bracket: Bool = false) -> Block {
            let defs = catalog.paramDefs(for: model)
            return Block(dsp: dsp, key: "block\(dsp * 16 + path * 8 + pos)", path: path, position: pos,
                         modelID: model, enabled: enabled, hasCab: cab, snapshotControlled: bracket,
                         params: Dictionary(defs.map { ($0.id, $0.defaultValue) }, uniquingKeysWith: { a, _ in a }))
        }
        var harmony = block(0, 1, 2, "HD2_DelayHarmonyDelay", bracket: true)
        harmony.params["Time"] = 0.9
        harmony.params["Feedback"] = 0.5
        harmony.params["Mix"] = 0.5
        harmony.params["Level"] = 0
        return Tone(
            name: "Sunset Shimmer",
            blocks: [
                block(0, 0, 0, first(15), bracket: true),
                block(0, 0, 2, "HD2_DelayTransistorTape", bracket: true),
                block(0, 0, 3, "HD2_AmpUSDoubleNrm", cab: true),
                harmony,
                block(0, 1, 3, "HD2_AmpEssexA30", cab: true),
                block(1, 0, 1, "HD2_Chorus70sChorus", bracket: true),
                block(1, 0, 2, "HD2_FilterMutantFilter", enabled: false, bracket: true),
                block(1, 0, 3, "HD2_TremoloOpticalTrem", bracket: true),
                block(1, 0, 4, "VIC_ReverbShimmer", bracket: true),
                block(1, 0, 5, "HD2_ReverbGlitz", bracket: true),
                block(1, 0, 7, first(17), enabled: false, bracket: true),
                block(1, 1, 1, "HD2_Chorus70sChorus", bracket: true),
                block(1, 1, 2, "HD2_FilterAutoFilter", enabled: false, bracket: true),
            ],
            routing: [
                Routing(inputA: "Multi", inputB: nil, outputA: "Path 2A", outputB: "Path 2B",
                        splitPosition: 0.5, joinPosition: 7.5),
                Routing(inputA: "None", inputB: "None", outputA: "Multi", outputB: nil,
                        splitPosition: -0.5, joinPosition: 6.5),
            ],
            snapshot: 0,
            tempo: 120)
    }
}
