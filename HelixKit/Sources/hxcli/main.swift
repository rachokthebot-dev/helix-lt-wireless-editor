// hxcli - Helix client for development on macOS.
//
//   hxcli [-v] [--relay] setlists                   setlist table
//   hxcli [-v] presets <setlist>          preset names of one setlist (0-7)
//   hxcli [-v] all                        every setlist's preset names
//   hxcli [-v] current                    loaded preset and its blocks
//   hxcli [-v] preset <setlist> <slot>    a stored preset's blocks, without loading it
//   hxcli [-v] select <setlist> <slot>    load a preset
//   hxcli [-v] set <block> <param> <value>   change a parameter in the edit buffer (not saved)
//   hxcli [-v] paramtest <setlist> <slot> load a preset, nudge one parameter and the block's bypass, verify, restore
//   hxcli [-v] snapshot <n>               switch the loaded preset to snapshot n (0-based)
//   hxcli [-v] dump                       the loaded preset's tone map outside the slot arrays
//   hxcli [-v] model <block> <symbol>     change a block's model in the edit buffer (not saved)
//   hxcli [-v] savetest <setlist> <slot>  on an EMPTY slot: set a model, save, verify, empty the slot again
//
// --relay talks to hxrelay (or the ESP32 bridge; HXRELAY_HOST sets the host) over TCP instead of USB. -v traces every frame. Quit HX Edit first: it holds interface 0.
// Only savetest writes to the device's flash, and only to a slot that reads as empty.

import Foundation
import HelixKit
import HelixUSB

var args = Array(CommandLine.arguments.dropFirst())
let verbose = args.first == "-v"
if verbose { args.removeFirst() }
let viaRelay = args.first == "--relay"
if viaRelay { args.removeFirst() }

/// Set once the session is open, so every exit path can close it: leaving
/// without the closing HELLO makes the next session time out.
var openSession: HelixSession?

func usage() -> Never {
    openSession?.close()
    FileHandle.standardError.write("""
    usage: hxcli [-v] setlists | presets <setlist> | all | current | preset <setlist> <slot>
                      | select <setlist> <slot> | set <block> <param> <value> | paramtest <setlist> <slot>
                      | snapshot <n> | dump | savetest <setlist> <slot>

    """.data(using: .utf8)!)
    exit(2)
}

func int(_ i: Int) -> Int {
    guard args.count > i, let n = Int(args[i]) else { usage() }
    return n
}

let models = ModelTable.load()

func describe(_ v: MPValue) -> String {
    switch v {
    case let .float(f): return String(format: "%.3f", f)
    case let .bool(b): return b ? "on" : "off"
    default: return v.intValue.map(String.init) ?? "\(v)"
    }
}

func printBlocks(_ doc: PresetDocument) {
    let code: [PresetDocument.Kind: String] = [.input: "I", .output: "O", .split: "S", .join: "J", .block: "B", .empty: "."]
    print("  slots: " + doc.slots.map { code[$0.kind] ?? "?" }.joined())
    for s in doc.blocks {
        let entry = s.model.flatMap { models?[$0] }
        let name = entry?.symbol ?? "model \(s.model!)"
        print(String(format: "  block %2d  dsp%d  %@%@", s.number, s.dsp + 1, name, s.enabled ? "" : "  (bypassed)"))
        let params = s.values.enumerated().map { i, v in
            let pname = entry.flatMap { i < $0.parameters.count ? $0.parameters[i] : nil } ?? "p\(i)"
            return "\(i):\(pname)=\(describe(v))"
        }
        print("            " + params.joined(separator: " "))
    }
}

extension Array {
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}

func compact(_ v: MPValue, depth: Int) -> String {
    switch v {
    case let .array(a):
        if depth == 0 { return "[\(a.count) items]" }
        return "[" + a.map { compact($0, depth: depth - 1) }.joined(separator: ", ") + "]"
    case let .map(m):
        if depth == 0 { return "{\(m.count) keys}" }
        return "{" + m.map { "\($0.0.intValue ?? -1): \(compact($0.1, depth: depth - 1))" }.joined(separator: ", ") + "}"
    case .str: return "\"\(v.stringValue ?? "")\""
    case let .bin(b): return "bin(\(b.count))"
    default: return describe(v)
    }
}

let pipe: BulkPipe
let session: HelixSession
do {
    if viaRelay {
        let host = ProcessInfo.processInfo.environment["HXRELAY_HOST"] ?? "127.0.0.1"
        pipe = try TCPPipe(host: host)
        print("connected to relay at \(host)")
    } else {
        let usb = try LibUSBPipe()
        print(String(format: "connected to 0e41:%04x", usb.productID))
        pipe = usb
    }
    session = try HelixSession(pipe: pipe)
    openSession = session
    if verbose { session.trace = { print("  ", $0) } }
} catch {
    FileHandle.standardError.write("error: \(error)\n".data(using: .utf8)!)
    exit(1)
}

func run() throws {
    switch args.first {
    case "setlists":
        for s in try session.setlists() { print("\(s.index)  \(s.name)") }

    case "presets":
        for p in try session.presets(setlist: int(1)) { print("  \(HelixDevice.label(p.slot))  \(p.name)") }

    case "all":
        for s in try session.setlists() {
            print("\n[\(s.index)] \(s.name)")
            for p in try session.presets(setlist: s.index) { print("  \(HelixDevice.label(p.slot))  \(p.name)") }
        }

    case "current":
        let info = try session.presetInfo()
        print("setlist \(info.setlist)  \(HelixDevice.label(info.slot))  \(info.name)")
        let doc = try session.readCurrentPreset()
        print("snapshot \(doc.activeSnapshot + 1) of \(doc.snapshotNames.joined(separator: " | "))  tempo \(doc.tempo)")
        printBlocks(doc)

    case "preset":
        let (s, p) = (int(1), int(2))
        guard let doc = try session.readPreset(setlist: s, slot: p) else { print("empty slot"); return }
        printBlocks(doc)

    case "select":
        try session.selectPreset(setlist: int(1), slot: int(2))
        let info = try session.presetInfo()
        print("loaded setlist \(info.setlist)  \(HelixDevice.label(info.slot))  \(info.name)")

    case "set":
        guard args.count == 4, let v = Double(args[3]) else { usage() }
        try session.setParam(block: int(1), index: int(2), value: .float(v))
        print("set block \(args[1]) param \(args[2]) = \(v)")

    case "snapshot":
        try session.selectSnapshot(int(1))
        let doc = try session.readCurrentPreset()
        print("active snapshot \(doc.activeSnapshot + 1) \(doc.snapshotNames[safe: doc.activeSnapshot] ?? "")  tempo \(doc.tempo)")

    case "model":
        guard args.count == 3, let idx = models?.entries.firstIndex(where: { $0.symbol == args[2] }) else { usage() }
        try session.setModel(block: int(1), model: idx)
        let doc = try session.readCurrentPreset()
        let now = doc.slots.first { $0.number == int(1) }?.model.flatMap { models?[$0]?.symbol } ?? "?"
        print("block \(args[1]) is now \(now)")

    case "savetest":
        try saveTest(setlist: int(1), slot: int(2))

    case "dump":
        // Compact view of the loaded preset's tone map outside the slot arrays.
        let doc = try session.readCurrentPreset()
        guard case let .map(pairs) = doc.tone else { return }
        for (k, v) in pairs where k.intValue.map({ $0 > 1 }) ?? true {
            print("\(k.intValue ?? -1): \(compact(v, depth: 3))")
        }

    case "paramtest":
        try paramTest(setlist: int(1), slot: int(2))

    default:
        usage()
    }
}

/// Loads a preset, changes one float parameter of its first block in the edit
/// buffer, reads it back, restores it, and goes back to the preset that was
/// loaded before. Nothing is saved.
func paramTest(setlist: Int, slot: Int) throws {
    let original = try session.presetInfo()
    print("currently loaded: setlist \(original.setlist) \(HelixDevice.label(original.slot)) \(original.name)")
    defer {
        do {
            try session.selectPreset(setlist: original.setlist, slot: original.slot)
            print("restored the original preset")
        } catch {
            print("could not reload the original preset: \(error)")
        }
    }

    try session.selectPreset(setlist: setlist, slot: slot)
    let info = try session.presetInfo()
    print("loaded test preset: setlist \(info.setlist) \(HelixDevice.label(info.slot)) \(info.name)")

    let doc = try session.readCurrentPreset()
    guard let (block, index, old) = doc.blocks.lazy.compactMap({ b -> (PresetDocument.Slot, Int, Double)? in
        guard let i = b.values.firstIndex(where: { if case .float = $0 { return true } else { return false } }),
              let v = b.values[i].doubleValue else { return nil }
        return (b, i, v)
    }).first else {
        print("no block with a float parameter in this preset; nothing changed")
        return
    }
    let name = block.model.flatMap { models?[$0]?.symbol } ?? "model \(block.model ?? -1)"
    let new = old < 0.5 ? old + 0.1 : old - 0.1
    print(String(format: "block %d (%@) param %d: %.4f -> %.4f", block.number, name, index, old, new))

    func readBack() throws -> Double? {
        try session.readCurrentPreset().slots[block.number].values[index].doubleValue
    }

    try session.setParam(block: block.number, index: index, value: .float(new))
    let after = try readBack() ?? .nan
    print(String(format: "  read back after set:     %.4f  %@", after, abs(after - new) < 1e-4 ? "OK" : "MISMATCH"))

    try session.setParam(block: block.number, index: index, value: .float(old))
    let restored = try readBack() ?? .nan
    print(String(format: "  read back after restore: %.4f  %@", restored, abs(restored - old) < 1e-4 ? "OK" : "MISMATCH"))

    let wasOn = block.enabled
    try session.setEnabled(block: block.number, !wasOn)
    let flipped = try session.readCurrentPreset().slots[block.number].enabled
    print("  bypass \(wasOn ? "on->off" : "off->on"): read back \(flipped ? "on" : "off")  \(flipped == !wasOn ? "OK" : "MISMATCH")")
    try session.setEnabled(block: block.number, wasOn)
    let back = try session.readCurrentPreset().slots[block.number].enabled
    print("  bypass restored: read back \(back ? "on" : "off")  \(back == wasOn ? "OK" : "MISMATCH")")
}

/// Exercises model change and save on a slot that must be empty: loads it,
/// puts a Minotaur into path A's first slot, saves it as "HXTEST", checks the
/// stored copy, then empties the slot again and reloads the original preset.
func saveTest(setlist: Int, slot: Int) throws {
    guard try session.readPreset(setlist: setlist, slot: slot) == nil else {
        print("setlist \(setlist) slot \(HelixDevice.label(slot)) is not empty; refusing to write to it")
        return
    }
    let original = try session.presetInfo()
    print("currently loaded: setlist \(original.setlist) \(HelixDevice.label(original.slot)) \(original.name)")
    defer {
        do {
            try session.selectPreset(setlist: original.setlist, slot: original.slot)
            print("restored the original preset")
        } catch {
            print("could not reload the original preset: \(error)")
        }
    }

    try session.selectPreset(setlist: setlist, slot: slot)
    let before = try session.readCurrentPreset()
    print("loaded empty slot; slots: \(before.slots.map { "\($0.kind.rawValue)" }.joined(separator: ","))")

    let block = 1, model = 100 // DSP 1 path A position 1; HD2_DistMinotaurMono
    try session.setModel(block: block, model: model)
    let after = try session.readCurrentPreset().slots[block]
    print("set model: slot \(block) kind \(after.kind) model \(after.model ?? -1) values \(after.values.map(describe))  \(after.model == model ? "OK" : "MISMATCH")")

    try session.savePreset(setlist: setlist, slot: slot, name: "HXTEST")
    let stored = try session.readPreset(setlist: setlist, slot: slot)
    let name = try session.presets(setlist: setlist)[slot].name
    print("saved: stored model \(stored?.slots[block].model ?? -1), name \"\(name)\"  \(stored?.slots[block].model == model && name == "HXTEST" ? "OK" : "MISMATCH")")

    try session.emptyPresetSlot(setlist: setlist, slot: slot)
    let gone = try session.readPreset(setlist: setlist, slot: slot)
    let name2 = try session.presets(setlist: setlist)[slot].name
    print("emptied: slot \(gone == nil ? "empty" : "NOT EMPTY"), name \"\(name2)\"  \(gone == nil && name2 == "New Preset" ? "OK" : "MISMATCH")")
}

do {
    try run()
    session.close()
} catch {
    session.close()
    FileHandle.standardError.write("error: \(error)\n".data(using: .utf8)!)
    exit(1)
}
