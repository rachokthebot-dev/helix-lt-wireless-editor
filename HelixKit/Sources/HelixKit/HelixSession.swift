import Foundation

// Helix editor session: channel handshake, MessagePack RPC, pacing and a clean
// close. A port of TonePush's session layer (github.com/crmne/tonepush, MIT:
// crates/hx-usb/src/lib.rs). Its comments explain each rule; the short
// version is that the device's session layer is not defensive. It wedges
// (power cycle needed) if a client re-handshakes an open channel, leaves
// notifications unacknowledged, races deferred commands, or quits without the
// closing HELLO (a Helix Floor then freezes its display at the next preset
// switch). Keep to the rules.

/// One bulk pipe to the editor interface (interface 0, EP 0x01 / 0x81).
/// libusb on macOS, DriverKit on iPad.
public protocol BulkPipe: AnyObject {
    func write(_ bytes: [UInt8], timeoutMs: UInt32) throws
    /// One bulk transfer; `[]` for a zero-length one. Throws `HelixError.timeout` if nothing arrives.
    func read(maxLength: Int, timeoutMs: UInt32) throws -> [UInt8]
}

public enum HelixError: Error, CustomStringConvertible {
    case timeout
    case usb(String)
    case protocolError(String)
    /// Status 255: the device refused, with a signed error code (key 111).
    case refused(Int)
    /// The session hit a state where writing more could wedge the device.
    case poisoned(String)

    public var description: String {
        switch self {
        case .timeout: return "timed out"
        case let .usb(m): return "USB error: \(m)"
        case let .protocolError(m): return "protocol error: \(m)"
        case let .refused(code): return "device refused the request (error \(code))"
        case let .poisoned(m): return "session unusable: \(m)"
        }
    }
}

public struct HelixSetlist: Equatable {
    public let index: Int
    public let name: String
}

public struct HelixPreset: Equatable {
    public let slot: Int
    public let name: String
}

public struct HelixPresetInfo: Equatable {
    public let setlist: Int
    public let slot: Int
    public let name: String
}

public enum HelixDevice {
    public static let vendorID: UInt16 = 0x0E41
    public static let helixFloor: UInt16 = 0x4248
    public static let helixLT: UInt16 = 0x424A // measured 2026-11-23
    public static let presetsPerSetlist = 128
    public static let setlistCount = 8

    /// Front-panel label for a slot: 0 → "01A".
    public static func label(_ slot: Int) -> String {
        String(format: "%02d%@", slot / 4 + 1, ["A", "B", "C", "D"][slot % 4])
    }
}

public enum Op {
    public static let listSetlists = 0
    public static let listPresets = 1
    public static let fetchPreset = 4
    public static let selectPreset = 20
    public static let readPreset = 22
    public static let presetInfo = 23
    public static let setParam = 30
    public static let setEnabled = 41
    // From TonePush's PROTOCOL.md and hx-usb/src/commands.rs.
    public static let emptySlot = 16
    public static let setModel = 40
    public static let saveToSlot = 71
    public static let selectBlock = 78
    public static let selectSnapshot = 88
}

public enum Key {
    public static let opcode = 100, args = 101, txn = 102, status = 103, result = 104
    public static let event = 105, eventArgs = 106
    public static let setlist = 107, presetIndex = 108, name = 109, errorCode = 111
    public static let block = 98, commit = 29, path = 26, paramIndex = 28, value = 119, enabled = 59
    public static let snapshot = 92
    /// Inside opcode 40's args: key 100 is the model descriptor (not the opcode).
    public static let modelRef = 100, paired = 23, model = 25, pairedModel = 26
}

public final class HelixSession {
    struct Channel {
        static let ackBase: UInt32 = 0x1000
        var seq: UInt16 = 0
        var rx: UInt32 = 0     // bytes received on this channel
        var acked: UInt32 = 0  // how much of rx the device has been told about
        var reader = StreamReader()
        var txn: Int64 = 1000
        var ack: UInt32 { Channel.ackBase &+ rx }
    }

    // Timings from TonePush, in ms.
    static let reply: UInt32 = 800
    static let drainRead: UInt32 = 150
    static let drainBudget = 3.0
    static let writeTimeout: UInt32 = 2000
    static let replyBudget = 6.0
    static let replyRead: UInt32 = 300
    static let betweenChunks: UInt32 = 80
    static let chunk = 256
    static let completionBudget = 0.9
    static let readyBudget = 5.0

    let pipe: BulkPipe
    var channels: [UInt16: Channel] = [:]
    var poisoned: String?
    var closed = false
    /// Receives one line per frame sent/received when set.
    public var trace: ((String) -> Void)?

    /// Opens a session: drain, handshake every channel once, then prove it answers.
    public init(pipe: BulkPipe) throws {
        self.pipe = pipe
        drain()
        try handshake()
        _ = try presetInfo()
    }

    deinit { close() }

    // MARK: Operations

    public func setlists() throws -> [HelixSetlist] {
        guard case let .array(items) = try request(.control, Op.listSetlists, nil) else {
            throw HelixError.protocolError("setlist list was not an array")
        }
        return try items.map { item in
            guard case let .map(pairs) = item, let (k, v) = pairs.first,
                  let idx = k.intValue, let name = v.stringValue else {
                throw HelixError.protocolError("bad setlist entry \(item)")
            }
            return HelixSetlist(index: idx, name: name)
        }
    }

    /// Preset names of one setlist, by slot.
    ///
    /// The slot is the entry's position in the array, as TonePush reads it.
    /// Each entry's map key is not the slot: on the LT's user setlists the
    /// keys come out shuffled, while opcode 4 and opcode 23 agree with the
    /// position (checked 2026-11-23: setlist 2 position 0 is the loaded 01A).
    public func presets(setlist: Int) throws -> [HelixPreset] {
        try checkSetlist(setlist)
        let result = try request(.data, Op.listPresets, mpMap([Key.setlist: .int(Int64(setlist)), Key.args: 2]))
        guard case let .array(items) = result else { throw HelixError.protocolError("preset list was not an array") }
        return try items.enumerated().map { position, item in
            guard case let .map(pairs) = item, let (_, v) = pairs.first else {
                throw HelixError.protocolError("bad preset entry \(item)")
            }
            return HelixPreset(slot: position, name: v[Key.name]?.stringValue ?? "")
        }
    }

    /// The preset currently loaded.
    public func presetInfo() throws -> HelixPresetInfo {
        let v = try request(.data, Op.presetInfo, nil)
        guard let s = v[Key.setlist]?.intValue, let p = v[Key.presetIndex]?.intValue else {
            throw HelixError.protocolError("preset info without setlist/index: \(v)")
        }
        return HelixPresetInfo(setlist: s, slot: p, name: v[Key.name]?.stringValue ?? "")
    }

    /// A stored preset's document, without loading it. `nil` is an empty slot.
    public func readPreset(setlist: Int, slot: Int) throws -> PresetDocument? {
        try checkSetlist(setlist)
        try checkSlot(slot)
        let v = try request(.data, Op.fetchPreset, mpMap([
            Key.setlist: .int(Int64(setlist)), Key.presetIndex: .int(Int64(slot)), Key.args: 2,
        ]))
        if v == .nil { return nil }
        guard let blob = v.rawBytes else { throw HelixError.protocolError("stored preset was not a blob") }
        return try PresetDocument(blob)
    }

    /// The loaded preset's document, including unsaved edits.
    public func readCurrentPreset() throws -> PresetDocument {
        guard let blob = try request(.data, Op.readPreset, nil).rawBytes else {
            throw HelixError.protocolError("current preset was not a blob")
        }
        return try PresetDocument(blob)
    }

    /// Loads a preset and returns once the device reports it as current.
    public func selectPreset(setlist: Int, slot: Int) throws {
        try checkSetlist(setlist)
        try checkSlot(slot)
        try commandDeferred(.data, Op.selectPreset, mpMap([
            Key.setlist: .int(Int64(setlist)), Key.presetIndex: .int(Int64(slot)),
        ]))
        let deadline = Date().addingTimeInterval(10)
        while true {
            do {
                _ = try pollNotifications()
                try keepalive()
                if let info = try retryingRefusal({ try presetInfo() }),
                   info.setlist == setlist, info.slot == slot {
                    return
                }
            } catch {
                poisoned = "lost while switching to preset \(slot): \(error)"
                throw error
            }
            if Date() >= deadline {
                poisoned = "the device did not finish switching to preset \(slot)"
                throw HelixError.poisoned(poisoned!)
            }
            Thread.sleep(forTimeInterval: 0.15)
        }
    }

    /// Sets one parameter of one block in the edit buffer (not saved).
    /// `block` is the flattened slot number across both DSPs; `value` is in native units.
    public func setParam(block: Int, index: Int, value: MPValue) throws {
        if let d = value.doubleValue, !d.isFinite { throw HelixError.protocolError("non-finite value") }
        _ = try request(.data, Op.setParam, mpMap([
            Key.block: .int(Int64(block)), Key.commit: true, Key.path: 0,
            Key.paramIndex: .int(Int64(index)), Key.value: value,
        ]))
    }

    /// Turns a block on or off in the edit buffer (not saved).
    public func setEnabled(block: Int, _ enabled: Bool) throws {
        _ = try request(.data, Op.setEnabled, mpMap([Key.block: .int(Int64(block)), Key.enabled: .bool(enabled)]))
    }

    /// Moves the editing cursor to a block; the front panel follows. The device
    /// ignores model changes to a block that is not selected.
    public func selectBlock(_ block: Int) throws {
        try commandDeferred(.data, Op.selectBlock, mpMap([Key.block: .int(Int64(block)), Key.path: 0]))
    }

    /// Replaces a block's model, with its default parameters (edit buffer, not saved).
    /// `model` and `pairedCab` are `Helix.sym` indices; a paired cab makes an amp+cab block.
    public func setModel(block: Int, model: Int, pairedCab: Int? = nil) throws {
        try selectBlock(block)
        try commandDeferred(.data, Op.setModel, mpMap([
            Key.block: .int(Int64(block)),
            Key.modelRef: mpMap([
                Key.paired: .bool(pairedCab != nil),
                Key.model: .int(Int64(model)),
                Key.pairedModel: .int(Int64(pairedCab ?? -1)),
            ]),
        ]))
    }

    /// Switches the loaded preset to a snapshot, zero-based.
    public func selectSnapshot(_ index: Int) throws {
        guard index >= 0 else { throw HelixError.protocolError("snapshot \(index)") }
        try commandDeferred(.data, Op.selectSnapshot, mpMap([Key.snapshot: .int(Int64(index))]))
    }

    /// Writes the edit buffer into a preset slot under a name. This is the one
    /// call here that changes the device's flash.
    public func savePreset(setlist: Int, slot: Int, name: String) throws {
        try checkSetlist(setlist)
        try checkSlot(slot)
        try commandDeferred(.data, Op.saveToSlot, mpMap([
            Key.setlist: .int(Int64(setlist)), Key.presetIndex: .int(Int64(slot)), Key.name: .string(name),
        ]))
        // TonePush waits for the flash write before the next save.
        Thread.sleep(forTimeInterval: 0.75)
    }

    /// Empties a stored preset slot (flash); it lists as "New Preset" again.
    public func emptyPresetSlot(setlist: Int, slot: Int) throws {
        try checkSetlist(setlist)
        try checkSlot(slot)
        try commandDeferred(.data, Op.emptySlot, mpMap([
            Key.setlist: .int(Int64(setlist)), Key.presetIndex: .int(Int64(slot)),
        ]))
        Thread.sleep(forTimeInterval: 0.75)
    }

    /// Notifications the device has pushed since the last poll, as (event, args).
    public func pollNotifications() throws -> [(Int, MPValue)] {
        _ = try readAvailable(20)
        if let c = channels[ChannelID.events.device], c.rx != c.acked { try ackChannel(.events) }
        var out: [(Int, MPValue)] = []
        for key in channels.keys {
            for m in try channels[key]!.reader.takeMessages() {
                if let e = m[Key.event]?.intValue { out.append((e, m[Key.eventArgs] ?? .nil)) }
            }
        }
        return out
    }

    /// Keeps every channel alive; the device drops quiet ones.
    public func keepalive() throws {
        for id in ChannelID.all where channels[id.device] != nil {
            let (seq, ack) = try tick(id)
            try write(Frame(dst: id.device, src: id.host,
                            payload: ChannelHeader(seq: seq, type: ChannelHeader.keepalive, ackValue: ack).encoded))
            // The events channel is not paced by a keep-alive's ack.
            if id != .events { markAcked(id) }
        }
    }

    /// Ends the session the way HX Edit quits: read and acknowledge what is
    /// outstanding, then a bare HELLO on each channel. Safe to call twice.
    public func close() {
        guard !closed else { return }
        closed = true
        guard poisoned == nil else { return }
        let giveUp = Date().addingTimeInterval(0.9)
        var quiet = 0
        while quiet < 3 && Date() < giveUp {
            do {
                if try readOnce(100) != nil { quiet = 0; try? ackPending(except: nil) } else { quiet = 0 }
            } catch HelixError.timeout {
                quiet += 1
            } catch {
                break
            }
        }
        try? ackPending(except: nil)
        for id in ChannelID.all where channels[id.device] != nil {
            try? closeService(id)
        }
    }

    // MARK: Handshake

    static let helloField: UInt32 = 0x2100_0100
    static let helloTail: [UInt8] = [0x00, 0x10, 0x00, 0x00]

    func handshake() throws {
        for id in ChannelID.all {
            // Control opens service 5, closes it, then opens 2 from scratch.
            for (n, service) in id.services.enumerated() {
                if n > 0 { try closeService(id) }
                try openService(id, service: service, fresh: n == 0)
            }
        }
    }

    func openService(_ id: ChannelID, service: UInt16, fresh: Bool) throws {
        let carried = fresh ? 0 : (channels[id.device]?.rx ?? 0)
        channels[id.device] = Channel()
        let hello = ChannelHeader(seq: 0, type: ChannelHeader.hello, ackValue: Self.helloField).encoded + Self.helloTail
        try write(Frame(dst: id.device, src: id.host, payload: hello, flags: Frame.flagHandshake))
        _ = try readAvailable(Self.reply)
        _ = try channels[id.device]!.reader.takeMessages()
        channels[id.device]!.rx = carried
        channels[id.device]!.seq = 2 // HX Edit's counter jumps 0 → 2; 1 stalls the device
        try sendStream(id, service: service, body: MsgPackWriter.encode(.uint(UInt64(service))))
        _ = try readAvailable(Self.reply)
        _ = try channels[id.device]!.reader.takeMessages()
        try ackChannel(id)
    }

    func closeService(_ id: ChannelID) throws {
        let (seq, ack) = try tick(id)
        try write(Frame(dst: id.device, src: id.host,
                        payload: ChannelHeader(seq: seq, type: ChannelHeader.hello, ackValue: ack).encoded))
        markAcked(id)
        _ = try readAvailable(Self.reply)
    }

    // MARK: Requests

    @discardableResult
    func request(_ id: ChannelID, _ opcode: Int, _ args: MPValue) throws -> MPValue {
        try requestRaw(id, opcode, args).result
    }

    func requestRaw(_ id: ChannelID, _ opcode: Int, _ args: MPValue,
                    beforeSend: () throws -> Void = {}) throws -> (txn: Int64, status: Int, result: MPValue) {
        guard channels[id.device] != nil else { throw HelixError.protocolError("channel \(id) not open") }
        let txn = channels[id.device]!.txn
        channels[id.device]!.txn += 1
        try drainPending(busy: id)
        try beforeSend()

        let msg = mpMap([Key.txn: .int(txn), Key.opcode: .int(Int64(opcode)), Key.args: args])
        try sendStream(id, service: id.services.last!, body: MsgPackWriter.encode(msg))

        let deadline = Date().addingTimeInterval(Self.replyBudget)
        while Date() < deadline {
            let before = rx(id)
            _ = try readAvailable(Self.replyRead)
            let got = rx(id) != before
            for m in try channels[id.device]!.reader.takeMessages() where m[Key.txn]?.intValue.map(Int64.init) == txn {
                guard let status = m[Key.status]?.intValue else { continue }
                let result = m[Key.result] ?? .nil
                if status == 255 { throw HelixError.refused(result[Key.errorCode]?.intValue ?? -1) }
                return (txn, status, result)
            }
            // Large replies come in 256-byte chunks, each released by an ack.
            if got { try ackChannel(id) }
            try ackPending(except: id)
        }
        throw HelixError.timeout
    }

    /// Requests that answer status 1 (accepted) and complete later; never race them.
    func commandDeferred(_ id: ChannelID, _ opcode: Int, _ args: MPValue) throws {
        let (txn, status, _) = try requestRaw(id, opcode, args) {
            _ = try channels[ChannelID.events.device]?.reader.takeMessages() // cannot be about this request
        }
        switch status {
        case 0: return
        case 1: break
        default: throw HelixError.protocolError("unexpected deferred status \(status)")
        }
        let deadline = Date().addingTimeInterval(Self.completionBudget)
        while Date() < deadline {
            let before = rx(id)
            _ = try readAvailable(Self.replyRead)
            let got = rx(id) != before
            var done = false
            for m in try channels[ChannelID.events.device]?.reader.takeMessages() ?? [] {
                if let a = m[Key.eventArgs], a[Key.txn]?.intValue.map(Int64.init) == txn, a[Key.status]?.intValue == 0 {
                    done = true
                }
            }
            if got { try ackChannel(id) }
            try ackPending(except: id)
            if done { return }
        }
        // Not every deferred op announces completion; an answer to a cheap question proves the device is free.
        let ready = Date().addingTimeInterval(Self.readyBudget)
        while Date() < ready {
            do {
                if try retryingRefusal({ try request(id, Op.presetInfo, nil) }) != nil { return }
            } catch {
                poisoned = "lost while checking deferred transaction \(txn): \(error)"
                throw error
            }
            Thread.sleep(forTimeInterval: 0.2)
        }
        poisoned = "the device accepted transaction \(txn) and has not answered since"
        throw HelixError.poisoned(poisoned!)
    }

    func retryingRefusal<T>(_ body: () throws -> T) throws -> T? {
        do { return try body() } catch HelixError.refused { return nil }
    }

    // MARK: Pacing

    func drainPending(busy: ChannelID) throws {
        let deadline = Date().addingTimeInterval(0.06)
        while Date() < deadline, try readAvailable(5) != nil {}
        try ackPending(except: busy)
    }

    /// Acknowledge channels with unacknowledged bytes. The busy one is excluded:
    /// its next frame carries the ack, and an extra ACK burns a sequence number.
    func ackPending(except: ChannelID?) throws {
        for id in ChannelID.all where id != except {
            if let c = channels[id.device], c.rx != c.acked { try ackChannel(id) }
        }
    }

    func ackChannel(_ id: ChannelID) throws {
        let (seq, ack) = try tick(id)
        try write(Frame(dst: id.device, src: id.host,
                        payload: ChannelHeader(seq: seq, type: ChannelHeader.ack, ackValue: ack).encoded))
        markAcked(id)
    }

    func markAcked(_ id: ChannelID) {
        if channels[id.device] != nil { channels[id.device]!.acked = channels[id.device]!.rx }
    }

    func tick(_ id: ChannelID) throws -> (UInt16, UInt32) {
        guard var c = channels[id.device] else { throw HelixError.protocolError("channel \(id) not open") }
        let seq = c.seq
        c.seq &+= 1
        channels[id.device] = c
        return (seq, c.ack)
    }

    func rx(_ id: ChannelID) -> UInt32 { channels[id.device]?.rx ?? 0 }

    // MARK: Wire

    func sendStream(_ id: ChannelID, service: UInt16, body: [UInt8]) throws {
        if let p = poisoned { throw HelixError.poisoned(p) }
        let stream = StreamReader.message(service: service, body: body)
        let chunks = stride(from: 0, to: stream.count, by: Self.chunk).map { Array(stream[$0..<min($0 + Self.chunk, stream.count)]) }
        var started = false
        do {
            for (n, chunk) in chunks.enumerated() {
                let (seq, ack) = try tick(id)
                try write(Frame(dst: id.device, src: id.host,
                                payload: ChannelHeader(seq: seq, type: ChannelHeader.data, ackValue: ack).encoded + chunk))
                started = true
                markAcked(id)
                if n + 1 < chunks.count { _ = try readAvailable(Self.betweenChunks) }
            }
        } catch {
            // A half-sent message leaves the device waiting forever.
            if started { poisoned = "a transfer failed part-way through (\(error)); power-cycle the Helix" }
            throw error
        }
    }

    func write(_ f: Frame) throws {
        if let p = poisoned { throw HelixError.poisoned(p) }
        let bytes = f.encoded
        trace?(String(format: "TX %04x->%04x ", f.src, f.dst) + hex(bytes))
        do {
            try pipe.write(bytes, timeoutMs: Self.writeTimeout)
        } catch HelixError.timeout {
            poisoned = "a write timed out; reconnect before trying again"
            throw HelixError.poisoned(poisoned!)
        }
    }

    /// Reads one transfer and routes its frames. `nil` for a zero-length transfer.
    func readOnce(_ timeoutMs: UInt32) throws -> Frame? {
        let data = try pipe.read(maxLength: 16384, timeoutMs: timeoutMs)
        if data.isEmpty { return nil }
        trace?("RX " + hex(data))
        let frames = try Frame.decodeTransfer(data)
        for f in frames { route(f) }
        return frames.first
    }

    /// Like `readOnce`, but silence is not an error.
    func readAvailable(_ timeoutMs: UInt32) throws -> Frame? {
        do { return try readOnce(timeoutMs) } catch HelixError.timeout { return nil }
    }

    func route(_ f: Frame) {
        guard let (h, rest) = ChannelHeader.decode(f.payload), channels[f.src] != nil else { return }
        if h.hasData && !rest.isEmpty {
            channels[f.src]!.rx &+= UInt32(rest.count)
            channels[f.src]!.reader.push(rest)
        }
    }

    /// Empties the endpoint before saying anything; bounded, since sustained reads coincided with lock-ups.
    func drain() {
        let giveUp = Date().addingTimeInterval(Self.drainBudget)
        var quiet = 0, discarded = 0
        while quiet < 3 && Date() < giveUp {
            if (try? pipe.read(maxLength: 16384, timeoutMs: Self.drainRead)) != nil {
                quiet = 0
                discarded += 1
            } else {
                quiet += 1
            }
        }
        if discarded > 0 { trace?("drained \(discarded) stale transfers") }
    }

    func checkSetlist(_ s: Int) throws {
        guard (0..<HelixDevice.setlistCount).contains(s) else { throw HelixError.protocolError("setlist \(s) out of range") }
    }

    func checkSlot(_ s: Int) throws {
        guard (0..<HelixDevice.presetsPerSetlist).contains(s) else { throw HelixError.protocolError("slot \(s) out of range") }
    }
}

public func hex(_ bytes: some Collection<UInt8>, limit: Int = 48) -> String {
    let s = bytes.prefix(limit).map { String(format: "%02X", $0) }.joined(separator: " ")
    return bytes.count > limit ? "\(s) … (\(bytes.count) B)" : "\(s) (\(bytes.count) B)"
}
