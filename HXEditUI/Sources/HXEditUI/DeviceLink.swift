import Foundation
import HelixKit

/// A live Helix behind the editor: the open session plus the device's model
/// table (`Helix.sym`), which gives each model's parameters in device order.
public final class DeviceLink {
    public let session: HelixSession
    public let models: ModelTable
    public let deviceName: String

    public init(session: HelixSession, models: ModelTable, deviceName: String) {
        self.session = session
        self.models = models
        self.deviceName = deviceName
    }
}

extension Catalog {
    /// Catalog id for a `Helix.sym` symbol: the same name, or the name without
    /// its Mono/Stereo suffix (the catalog lists both variants under one id).
    func modelID(forSymbol symbol: String) -> String {
        if lookup(symbol) != nil { return symbol }
        for suffix in ["Mono", "Stereo"] where symbol.hasSuffix(suffix) {
            let base = String(symbol.dropLast(suffix.count))
            if lookup(base) != nil { return base }
        }
        return symbol
    }
}

extension Tone {
    /// Builds the signal flow from a device preset document. Each DSP's slot
    /// array is laid out as 0 input, 1–8 path A, 9 output, 10 split,
    /// 11–18 path B, 19 join (observed on a Helix LT, 2026-11-23).
    public init(document: PresetDocument, name: String, models: ModelTable, catalog: Catalog) {
        var blocks: [Block] = []
        var slotsPerDSP = [0, 0]
        for s in document.slots { slotsPerDSP[s.dsp] += 1 }
        for s in document.blocks {
            let local = s.number - (s.dsp == 0 ? 0 : slotsPerDSP[0])
            let (path, position): (Int, Int)
            switch local {
            case 1...8: (path, position) = (0, local - 1)
            case 11...18: (path, position) = (1, local - 11)
            default: continue
            }
            guard let entry = s.model.flatMap({ models[$0] }) else { continue }
            var params: [String: Double] = [:]
            for (i, id) in entry.parameters.enumerated() where i < s.values.count {
                if let v = s.values[i].doubleValue { params[id] = v }
            }
            var block = Block(dsp: s.dsp, key: "slot\(s.number)", path: path, position: position,
                              modelID: catalog.modelID(forSymbol: entry.symbol), enabled: s.enabled,
                              hasCab: s.pairedModel != nil, snapshotControlled: false, params: params)
            block.deviceSlot = s.number
            block.deviceParamIDs = entry.parameters
            blocks.append(block)
        }
        let routing = (0..<2).map { dsp -> Routing in
            let hasB = blocks.contains { $0.dsp == dsp && $0.path == 1 }
            return Routing(inputA: dsp == 0 ? "Multi" : "None", inputB: hasB ? "None" : nil,
                           outputA: dsp == 0 ? "Path 2A" : "Multi", outputB: hasB ? (dsp == 0 ? "Path 2B" : "Multi") : nil,
                           splitPosition: -0.5, joinPosition: 7.5)
        }
        self.init(name: name, blocks: blocks.sorted { ($0.dsp, $0.path, $0.position) < ($1.dsp, $1.path, $1.position) },
                  routing: routing, snapshot: 0, tempo: 120)
    }
}

extension EditorState {
    /// Attaches a device and shows what it has loaded.
    public func connect(_ link: DeviceLink) throws {
        self.link = link
        deviceName = link.deviceName
        let info = try link.session.presetInfo()
        try showSetlist(info.setlist)
        try reloadTone(info: info)
    }

    func showSetlist(_ index: Int) throws {
        guard let link else { return }
        let lists = try link.session.setlists()
        setlistIndex = index
        setlist = lists.first { $0.index == index }?.name ?? "SETLIST \(index + 1)"
        presetNames = try link.session.presets(setlist: index).map(\.name)
    }

    func reloadTone(info: HelixPresetInfo) throws {
        guard let link else { return }
        selectedPreset = info.slot
        tone = Tone(document: try link.session.readCurrentPreset(), name: info.name,
                    models: link.models, catalog: catalog)
        selectedBlockID = tone.blocks.first?.id
    }

    /// Runs a device call, recording a failure instead of throwing into the UI.
    func device(_ what: String, _ body: (DeviceLink) throws -> Void) {
        guard let link else { return }
        do {
            try body(link)
            deviceError = nil
        } catch {
            deviceError = "\(what): \(error)"
        }
    }
}
