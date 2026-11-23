import SwiftUI
import Observation

/// Everything the editor window shows: a demo tone and mock setlist until a
/// device is attached with `connect(_:)`, then the device's own state, with
/// edits forwarded to it.
@Observable
public final class EditorState {
    public enum LibrarianTab { case presets, irs, favorites }
    public enum InspectorTab { case edit, assign }

    public let assets: HXAssets
    public let catalog: Catalog

    public var deviceName = "Helix Floor"
    public var setlist = "FACTORY 2"
    public var setlistIndex = 1
    /// The attached device, if any; see DeviceLink.swift.
    public internal(set) var link: DeviceLink?
    /// Last failed device call, for display.
    public var deviceError: String?
    public var presetNames: [String]
    public var selectedPreset: Int
    public var tone: Tone
    public var selectedBlockID: String?
    public var librarianTab = LibrarianTab.presets
    public var inspectorTab = InspectorTab.edit
    public var showLibrarian = true
    public var browsedCategoryID: Int?

    public init(assets: HXAssets) {
        HX.registerFonts(in: assets)
        self.assets = assets
        self.catalog = Catalog(assets: assets)
        let tone = Tone.demo(catalog: catalog)
        self.tone = tone
        self.presetNames = Self.factory2
        self.selectedPreset = 23  // 06D
        self.selectedBlockID = tone.blocks.first { $0.modelID == "HD2_DelayHarmonyDelay" }?.id
    }

    public var selectedBlock: Block? {
        tone.blocks.first { $0.id == selectedBlockID }
    }

    /// "06D" for index 23: four presets (A–D) per bank, banks from 01.
    public static func presetLabel(_ index: Int) -> String {
        String(format: "%02d%@", index / 4 + 1, ["A", "B", "C", "D"][index % 4])
    }

    public func category(of block: Block) -> Catalog.Category? {
        catalog.lookup(block.modelID)?.category
    }

    /// Loads a preset of the current setlist (on the device, when attached).
    public func selectPreset(_ index: Int) {
        guard link != nil else {
            selectedPreset = index
            return
        }
        device("Load preset") { link in
            try link.session.selectPreset(setlist: setlistIndex, slot: index)
            try reloadTone(info: try link.session.presetInfo())
        }
    }

    public func setParam(_ id: String, _ value: Double) {
        guard let i = tone.blocks.firstIndex(where: { $0.id == selectedBlockID }) else { return }
        tone.blocks[i].params[id] = value
        let block = tone.blocks[i]
        guard let slot = block.deviceSlot, let index = block.deviceParamIDs.firstIndex(of: id) else { return }
        let isBool = catalog.paramDefs(for: block.modelID).first { $0.id == id }?.isBool ?? false
        device("Set \(id)") { link in
            try link.session.setParam(block: slot, index: index, value: isBool ? .bool(value >= 0.5) : .float(value))
        }
    }

    public func toggleSelectedBypass() {
        guard let i = tone.blocks.firstIndex(where: { $0.id == selectedBlockID }) else { return }
        tone.blocks[i].enabled.toggle()
        let block = tone.blocks[i]
        guard let slot = block.deviceSlot else { return }
        device("Bypass") { link in try link.session.setEnabled(block: slot, block.enabled) }
    }

    public func setModel(_ model: Catalog.Model) {
        guard let i = tone.blocks.firstIndex(where: { $0.id == selectedBlockID }) else { return }
        if tone.blocks[i].deviceSlot != nil {
            // The model-change opcode is not decoded yet; keep the UI matching the device.
            deviceError = "Changing a block's model on the device is not supported yet"
            return
        }
        tone.blocks[i].modelID = model.id
        tone.blocks[i].hasCab = false
        tone.blocks[i].params = Dictionary(catalog.paramDefs(for: model.id).map { ($0.id, $0.defaultValue) },
                                           uniquingKeysWith: { a, _ in a })
    }

    // Names visible in the Pilot's Guide screenshot; the rest are placeholders
    // until presets are read from the device.
    static let factory2: [String] = {
        var names = (0..<128).map { _ in "New Preset" }
        let known = ["No Soup For You", "Oh No Stereo", "Mandarine Gaze", "Chorus Crooner", "Sky Explosions",
                     "Watt, Now?", "Breath Of Odin", "Funk'n Roll", "Funk Clean", "Sunset Shimmer",
                     "Ever Longer", "Rogue Vampires", "Gorilla Clean", "Sweet Dispozish", "Smooth Autopan",
                     "Flood In Texas", "Dream Syrup", "Rhythm Sandman", "Glengarry Lead", "Parallel Space",
                     "'Merican Nights", "4D Love of Steve"]
        for (i, n) in known.enumerated() { names[14 + i] = n }
        return names
    }()
}
