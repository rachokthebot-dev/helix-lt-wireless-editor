import Foundation

// Layers 1–3 of the editor protocol, ported from TonePush
// (github.com/crmne/tonepush, MIT: crates/hx-proto/src/frame.rs, rpc.rs).
//
// USB transfer → one or more Frames → per-channel header (seq/type/ack) →
// a byte stream of messages [u16 originator][u16 service][u32 len][msgpack].

/// One frame in a bulk transfer.
///
///     0..3  payload length, u24 LE      3     flags (0x18 data, 0x28 handshake)
///     4..6  destination node, u16 LE    6..8  source node, u16 LE
///     8..   payload, padded to 4 bytes
public struct Frame: Equatable {
    public static let flagData: UInt8 = 0x18
    public static let flagHandshake: UInt8 = 0x28

    public var flags: UInt8
    public var dst: UInt16
    public var src: UInt16
    public var payload: [UInt8]

    public init(dst: UInt16, src: UInt16, payload: [UInt8], flags: UInt8 = Frame.flagData) {
        self.flags = flags
        self.dst = dst
        self.src = src
        self.payload = payload
    }

    static func pad4(_ n: Int) -> Int { (n + 3) / 4 * 4 }

    public var encoded: [UInt8] {
        let n = payload.count
        var out = [UInt8(n & 0xff), UInt8(n >> 8 & 0xff), UInt8(n >> 16 & 0xff), flags,
                   UInt8(dst & 0xff), UInt8(dst >> 8), UInt8(src & 0xff), UInt8(src >> 8)]
        out += payload
        out += [UInt8](repeating: 0, count: Frame.pad4(8 + n) - (8 + n))
        return out
    }

    /// Every frame in one device-to-host transfer (the device may coalesce several).
    public static func decodeTransfer(_ buf: [UInt8]) throws -> [Frame] {
        var frames: [Frame] = []
        var pos = 0
        while pos < buf.count {
            guard buf.count - pos >= 8 else { throw HelixError.protocolError("frame shorter than header") }
            let len = Int(buf[pos]) | Int(buf[pos + 1]) << 8 | Int(buf[pos + 2]) << 16
            let end = pos + 8 + len
            guard end <= buf.count else { throw HelixError.protocolError("frame declares \(len) bytes, transfer too short") }
            frames.append(Frame(
                dst: UInt16(buf[pos + 4]) | UInt16(buf[pos + 5]) << 8,
                src: UInt16(buf[pos + 6]) | UInt16(buf[pos + 7]) << 8,
                payload: Array(buf[pos + 8..<end]),
                flags: buf[pos + 3]))
            pos = min(buf.count, pad4(end - pos) + pos)
        }
        return frames
    }
}

/// 8-byte header at the start of each frame's payload. seq and type are
/// big-endian, ack little-endian.
public struct ChannelHeader: Equatable {
    public static let ack: UInt16 = 0x08
    public static let data: UInt16 = 0x04
    public static let hello: UInt16 = 0x02
    public static let keepalive: UInt16 = 0x10

    public var seq: UInt16
    public var type: UInt16
    public var ackValue: UInt32

    public var hasData: Bool { type & ChannelHeader.data != 0 }

    public var encoded: [UInt8] {
        [UInt8(seq >> 8), UInt8(seq & 0xff), UInt8(type >> 8), UInt8(type & 0xff),
         UInt8(ackValue & 0xff), UInt8(ackValue >> 8 & 0xff), UInt8(ackValue >> 16 & 0xff), UInt8(ackValue >> 24)]
    }

    public static func decode(_ b: [UInt8]) -> (ChannelHeader, ArraySlice<UInt8>)? {
        guard b.count >= 8 else { return nil }
        let h = ChannelHeader(
            seq: UInt16(b[0]) << 8 | UInt16(b[1]),
            type: UInt16(b[2]) << 8 | UInt16(b[3]),
            ackValue: UInt32(b[4]) | UInt32(b[5]) << 8 | UInt32(b[6]) << 16 | UInt32(b[7]) << 24)
        return (h, b[8...])
    }
}

/// A logical channel: the device node and the host node that talks to it.
public struct ChannelID: Hashable, CustomStringConvertible {
    public let device: UInt16
    public let host: UInt16

    public static let control = ChannelID(device: 0x1001, host: 0x03ef)
    public static let events = ChannelID(device: 0x1002, host: 0x03f0)
    public static let data = ChannelID(device: 0x1080, host: 0x03ed)
    public static let all = [control, events, data]

    /// Services HX Edit opens on each channel, in order; requests ride on the last.
    var services: [UInt16] {
        switch self {
        case .control: return [5, 2]
        case .events: return [4]
        default: return [6]
        }
    }

    public var description: String { String(format: "0x%04x", device) }
}

/// Reassembles stream messages from the bytes that follow channel headers.
public struct StreamReader {
    var buf: [UInt8] = []

    public init() {}

    public mutating func push(_ bytes: some Collection<UInt8>) { buf += bytes }

    /// Whole messages received so far, decoded; partial ones stay buffered.
    public mutating func takeMessages() throws -> [MPValue] {
        var out: [MPValue] = []
        var pos = 0
        while buf.count - pos >= 8 {
            let len = Int(buf[pos + 4]) | Int(buf[pos + 5]) << 8 | Int(buf[pos + 6]) << 16 | Int(buf[pos + 7]) << 24
            guard len <= 16 << 20 else {
                buf.removeAll()
                throw HelixError.protocolError("stream message declares \(len) bytes")
            }
            guard buf.count - pos - 8 >= len else { break }
            let body = Array(buf[pos + 8..<pos + 8 + len])
            pos += 8 + len
            // The reply to a service open is a 1-byte body; anything that is
            // not MessagePack costs only itself.
            if let v = try? MsgPackReader.decode(body) { out.append(v) }
        }
        buf.removeFirst(pos)
        return out
    }

    /// Frames one host message: originator 1, service, length, body.
    public static func message(service: UInt16, body: [UInt8]) -> [UInt8] {
        let n = UInt32(body.count)
        return [1, 0, UInt8(service & 0xff), UInt8(service >> 8),
                UInt8(n & 0xff), UInt8(n >> 8 & 0xff), UInt8(n >> 16 & 0xff), UInt8(n >> 24)] + body
    }
}
