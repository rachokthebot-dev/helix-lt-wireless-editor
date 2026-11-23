import Foundation
import HelixKit

/// A live Helix behind the editor: the open session plus the device's model
/// table (`Helix.sym`), which gives each model's parameters in device order.
///
/// The session blocks on USB, so every call runs on one serial queue, off the
/// main thread; `HelixSession` is only ever touched from that queue.
public final class DeviceLink: @unchecked Sendable {
    public let models: ModelTable
    public let deviceName: String
    private let session: HelixSession
    private let queue = DispatchQueue(label: "hxedit.device")

    struct ParamKey: Hashable { let block: Int, index: Int }
    /// Queue-confined: the newest value per parameter not yet sent.
    private var pendingParams: [ParamKey: MPValue] = [:]

    public init(session: HelixSession, models: ModelTable, deviceName: String) {
        self.session = session
        self.models = models
        self.deviceName = deviceName
    }

    /// Runs a session call on the device queue.
    public func run<T>(_ body: @escaping (HelixSession) throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { c in
            queue.async { c.resume(with: Result { try body(self.session) }) }
        }
    }

    /// Latest-wins parameter write: while a drag outpaces the USB round trip,
    /// intermediate values are dropped and only the newest one per parameter is sent.
    func setParam(block: Int, index: Int, value: MPValue) async throws {
        try await run { s in
            self.pendingParams[ParamKey(block: block, index: index)] = value
        }
        try await run { s in
            let batch = self.pendingParams
            self.pendingParams = [:]
            for (k, v) in batch { try s.setParam(block: k.block, index: k.index, value: v) }
        }
    }

    /// Closes the session on the device queue, after anything already queued.
    public func close() {
        queue.sync { session.close() }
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

extension ModelTable {
    /// Device model number for a catalog id, keeping the Mono/Stereo variant
    /// of the symbol it replaces where the new model has one.
    func model(catalogID id: String, replacing old: String?) -> Int? {
        let suffix = ["Mono", "Stereo"].first { old?.hasSuffix($0) ?? false }
        let candidates = [suffix.map { id + $0 }, id, id + "Mono", id + "Stereo"].compactMap { $0 }
        return candidates.lazy.compactMap { model(symbol: $0) }.first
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
            block.deviceSymbol = entry.symbol
            block.devicePairedModel = s.pairedModel
            blocks.append(block)
        }
        let routing = (0..<2).map { dsp -> Routing in
            let hasB = blocks.contains { $0.dsp == dsp && $0.path == 1 }
            return Routing(inputA: dsp == 0 ? "Multi" : "None", inputB: hasB ? "None" : nil,
                           outputA: dsp == 0 ? "Path 2A" : "Multi", outputB: hasB ? (dsp == 0 ? "Path 2B" : "Multi") : nil,
                           splitPosition: -0.5, joinPosition: 7.5)
        }
        self.init(name: name, blocks: blocks.sorted { ($0.dsp, $0.path, $0.position) < ($1.dsp, $1.path, $1.position) },
                  routing: routing, snapshot: document.activeSnapshot, tempo: document.tempo,
                  snapshotNames: document.snapshotNames)
    }
}

/// What the device queue hands back to the main thread after a load.
struct DeviceSnapshot {
    var info: HelixPresetInfo
    var document: PresetDocument
    var setlistName: String?
    var presetNames: [String]?
}

/// Notification events that mean the loaded preset or snapshot changed
/// (TonePush: 4 preset loaded, 42/46 snapshot selected), whoever changed it.
let reloadEvents: Set<Int> = [4, 42, 46]

extension EditorState {
    /// Attaches a device, shows what it has loaded, and starts the keep-alive
    /// poll that also picks up preset and snapshot changes made on the device.
    @MainActor
    public func connect(_ link: DeviceLink) async throws {
        self.link = link
        deviceName = link.deviceName
        apply(try await link.run { s in try Self.load(s, withSetlist: true) })
        poller?.cancel()
        poller = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard let self, let link = self.link, self.busy == 0 else { continue }
                let shownSetlist = self.setlistIndex
                do {
                    let changed = try await link.run { s -> DeviceSnapshot? in
                        try s.keepalive()
                        let events = try s.pollNotifications()
                        guard events.contains(where: { reloadEvents.contains($0.0) }) else { return nil }
                        let setlist = try s.presetInfo().setlist
                        return try Self.load(s, withSetlist: setlist != shownSetlist)
                    }
                    if let changed { self.apply(changed) }
                } catch {
                    self.deviceError = "Device: \(error)"
                }
            }
        }
    }

    /// Stops polling and closes the session.
    @MainActor
    public func disconnect() {
        poller?.cancel()
        poller = nil
        link?.close()
        link = nil
    }

    /// Reads the loaded preset (and, when asked, its setlist's names). Device queue only.
    nonisolated static func load(_ s: HelixSession, withSetlist: Bool) throws -> DeviceSnapshot {
        let info = try s.presetInfo()
        var out = DeviceSnapshot(info: info, document: try s.readCurrentPreset())
        if withSetlist {
            out.setlistName = try s.setlists().first { $0.index == info.setlist }?.name ?? "SETLIST \(info.setlist + 1)"
            out.presetNames = try s.presets(setlist: info.setlist).map(\.name)
        }
        return out
    }

    @MainActor
    func apply(_ d: DeviceSnapshot) {
        guard let link else { return }
        if let name = d.setlistName { setlist = name }
        if let names = d.presetNames { presetNames = names }
        setlistIndex = d.info.setlist
        selectedPreset = d.info.slot
        let selectedSlot = selectedBlock?.deviceSlot
        tone = Tone(document: d.document, name: d.info.name, models: link.models, catalog: catalog)
        selectedBlockID = tone.blocks.first { $0.deviceSlot == selectedSlot }?.id ?? tone.blocks.first?.id
    }

    /// Runs device work off the main thread, recording a failure instead of
    /// throwing into the UI. `busy` keeps the poller from interleaving a reload.
    @MainActor
    func device(_ what: String, _ body: @escaping @MainActor (DeviceLink) async throws -> Void) {
        guard let link else { return }
        busy += 1 // counted before the task starts, so the poller cannot slip in first
        Task { @MainActor in
            defer { busy -= 1 }
            do {
                try await body(link)
                deviceError = nil
            } catch {
                deviceError = "\(what): \(error)"
            }
        }
    }
}
