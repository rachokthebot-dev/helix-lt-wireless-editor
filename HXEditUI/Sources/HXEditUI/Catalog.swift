import SwiftUI

/// HX_ModelCatalog.json (categories → Mono/Stereo subcategories → models) plus
/// the per-category `*.models` files that hold parameter ranges.
public struct Catalog {
    public struct Category: Identifiable {
        public let id: Int
        public let name: String
        public let shortName: String
        public let color: Color
        public let image: String
        public let subcategories: [Subcategory]
    }

    public struct Subcategory: Identifiable {
        public let id: Int
        public let name: String
        public let models: [Model]
    }

    public struct Model: Identifiable {
        public let id: String
        public let name: String
        public let image: String
        public let paramIDs: [String]
    }

    public struct Param {
        public let id: String
        public let name: String
        public let min: Double
        public let max: Double
        public let defaultValue: Double
        public let displayType: String
        public let isBool: Bool
    }

    public let categories: [Category]
    let params: [String: [String: Param]]   // model id → param id → def
    private let modelIndex: [String: (Category, Model)]

    public init(assets: HXAssets) {
        let catalogURL = assets.root.appendingPathComponent("HX_ModelCatalog.json")
        let json = (try? JSONSerialization.jsonObject(with: Data(contentsOf: catalogURL))) as? [String: Any]
        let raw = json?["categories"] as? [[String: Any]] ?? []

        var categories: [Category] = []
        var index: [String: (Category, Model)] = [:]
        for c in raw {
            // A Stereo entry with "use_subcategory" carries only an id; its name,
            // image and params come from the same model in the referenced list.
            var seen: [String: Model] = [:]
            let subs = (c["subcategories"] as? [[String: Any]] ?? []).map { s -> Subcategory in
                let models = (s["models"] as? [[String: Any]] ?? []).compactMap(Self.model).map { m in
                    if m.name.isEmpty, let full = seen[m.id] { return full }
                    seen[m.id] = m
                    return m
                }
                return Subcategory(id: s["id"] as? Int ?? 0, name: s["name"] as? String ?? "", models: models)
            }
            let flat = (c["models"] as? [[String: Any]] ?? []).compactMap(Self.model)
            let category = Category(
                id: c["id"] as? Int ?? 0,
                name: c["name"] as? String ?? "",
                shortName: c["shortName"] as? String ?? "",
                color: HX.rgb(UInt32((c["color"] as? String ?? "0xffffff").dropFirst(2), radix: 16) ?? 0xFFFFFF),
                image: c["image"] as? String ?? "",
                subcategories: flat.isEmpty ? subs : [Subcategory(id: 0, name: "", models: flat)] + subs)
            categories.append(category)
            for sub in category.subcategories { for m in sub.models where index[m.id] == nil { index[m.id] = (category, m) } }
        }
        self.categories = categories
        self.modelIndex = index

        var params: [String: [String: Param]] = [:]
        let files = (try? FileManager.default.contentsOfDirectory(at: assets.root, includingPropertiesForKeys: nil)) ?? []
        for url in files where url.pathExtension == "models" {
            guard let models = (try? JSONSerialization.jsonObject(with: Data(contentsOf: url))) as? [[String: Any]] else { continue }
            for m in models {
                guard let id = m["symbolicID"] as? String else { continue }
                var defs: [String: Param] = [:]
                for p in m["params"] as? [[String: Any]] ?? [] {
                    guard let pid = p["symbolicID"] as? String else { continue }
                    // valueType 2 = switch (JSONSerialization makes every number "is Bool").
                    let isBool = p["valueType"] as? Int == 2
                    defs[pid] = Param(
                        id: pid,
                        name: p["name"] as? String ?? pid,
                        min: isBool ? 0 : Self.number(p["min"]),
                        max: isBool ? 1 : Self.number(p["max"]),
                        defaultValue: Self.number(p["default"]),
                        displayType: p["displayType"] as? String ?? "",
                        isBool: isBool)
                }
                params[id] = defs
            }
        }
        self.params = params
    }

    public func lookup(_ modelID: String) -> (category: Category, model: Model)? {
        modelIndex[modelID].map { (category: $0.0, model: $0.1) }
    }

    public func category(id: Int) -> Category? { categories.first { $0.id == id } }

    public func paramDefs(for modelID: String) -> [Param] {
        guard let model = lookup(modelID)?.model, let defs = params[modelID] else { return [] }
        return model.paramIDs.compactMap { defs[$0] }
    }

    private static func model(_ m: [String: Any]) -> Model? {
        guard let id = m["id"] as? String else { return nil }
        // Catalog params are a list of ids, sometimes grouped ([[a, b], c]) and
        // with "@" entries that are block options rather than knobs.
        // HX Edit folds TempoSync/SyncSelect into the Time row (the clock icon).
        func isKnob(_ id: String) -> Bool {
            !id.hasPrefix("@") && !id.hasPrefix("TempoSync") && !id.hasPrefix("SyncSelect")
        }
        var ids: [String] = []
        func collect(_ any: Any) {
            if let list = any as? [Any] { list.forEach(collect) }
            else if let dict = any as? [String: Any] { ids += dict.keys.filter(isKnob) }
            else if let s = any as? String, isKnob(s) { ids.append(s) }
        }
        collect(m["params"] ?? [])
        return Model(id: id, name: m["name"] as? String ?? "", image: m["image"] as? String ?? "", paramIDs: ids)
    }

    private static func number(_ any: Any?) -> Double {
        switch any {
        case let d as Double: d
        case let i as Int: Double(i)
        case let b as Bool: b ? 1 : 0
        default: 0
        }
    }
}

extension Catalog.Param {
    /// Display formatting for the common HX Edit display types. Rarer types fall
    /// back to a plain number; HelixControls.json has the full table.
    public func format(_ v: Double) -> String {
        if isBool { return v >= 0.5 ? "On" : "Off" }
        switch displayType {
        case "generic_knob", "raw_knob": return String(format: "%.1f", v * 10)
        case "percent", "percent_braced": return String(format: "%.0f %%", v * 100)
        case "volume", "volume_eq": return String(format: "%.1f dB", v)
        case "pan":
            let p = Int((v - 0.5) * 200)
            return p == 0 ? "Center" : p < 0 ? "\(-p)% L" : "\(p)% R"
        case let t where t.hasPrefix("time_ms") || t.hasPrefix("dualCab_time"):
            return String(format: "%.0f ms", v * 1000)
        case let t where t.contains("cut") || t == "frequency":
            return v >= 1000 ? String(format: "%.1f kHz", v / 1000) : String(format: "%.1f Hz", v)
        case let t where t.hasPrefix("integer") || max - min >= 1 && v == v.rounded():
            return String(Int(v))
        default:
            return String(format: "%.1f", v)
        }
    }
}
