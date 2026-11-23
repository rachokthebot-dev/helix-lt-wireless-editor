import Foundation

/// 8-byte header in front of every USB bulk packet.
///
/// Recovered from `MsgTransportHeader_Pack` (HX Edit 3.82, arm64 @ 0x10083a8c0):
///   word0 = length | (flags & 0x3) << 26 | kind << 28   (little-endian u32)
///   word1 = address                                      (little-endian u32)
/// `length` counts payload bytes only; packets on the wire are padded to 4 bytes.
/// `address` is two u16 port numbers, e.g. 0x1001 (host) / 0x03ef (device).
public struct TransportHeader: Equatable {
    public var kind: UInt8      // 4 bits
    public var flags: UInt8     // 2 bits
    public var length: UInt16
    public var sourcePort: UInt16
    public var destinationPort: UInt16

    public static let size = 8

    public init(kind: UInt8, flags: UInt8, length: UInt16, sourcePort: UInt16, destinationPort: UInt16) {
        self.kind = kind
        self.flags = flags
        self.length = length
        self.sourcePort = sourcePort
        self.destinationPort = destinationPort
    }

    public init?(_ bytes: some Collection<UInt8>) {
        guard bytes.count >= Self.size else { return nil }
        let b = Array(bytes.prefix(Self.size))
        let w0 = UInt32(b[0]) | UInt32(b[1]) << 8 | UInt32(b[2]) << 16 | UInt32(b[3]) << 24
        length = UInt16(w0 & 0xFFFF)
        flags = UInt8((w0 >> 26) & 0x3)
        kind = UInt8(w0 >> 28)
        sourcePort = UInt16(b[4]) | UInt16(b[5]) << 8
        destinationPort = UInt16(b[6]) | UInt16(b[7]) << 8
    }

    public var bytes: [UInt8] {
        let w0 = UInt32(length) | UInt32(flags & 0x3) << 26 | UInt32(kind & 0xF) << 28
        return [
            UInt8(w0 & 0xFF), UInt8(w0 >> 8 & 0xFF), UInt8(w0 >> 16 & 0xFF), UInt8(w0 >> 24),
            UInt8(sourcePort & 0xFF), UInt8(sourcePort >> 8),
            UInt8(destinationPort & 0xFF), UInt8(destinationPort >> 8),
        ]
    }

    /// Header + payload, zero-padded to a 4-byte boundary.
    public static func frame(_ header: TransportHeader, payload: [UInt8]) -> [UInt8] {
        var out = header.bytes + payload
        while out.count % 4 != 0 { out.append(0) }
        return out
    }
}
