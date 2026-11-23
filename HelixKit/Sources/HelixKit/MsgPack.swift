import Foundation

/// Minimal MessagePack decoder: enough for Helix replies.
public indirect enum MPValue: Equatable {
    case `nil`
    case bool(Bool)
    case int(Int64)
    case uint(UInt64)
    case float(Double)
    /// Raw bytes: Line 6 strings are C strings (length counts the NUL), and
    /// preset documents arrive as str-typed blobs that are not UTF-8.
    case str([UInt8])
    case bin([UInt8])
    case array([MPValue])
    case map([(MPValue, MPValue)])
    case ext(Int8, [UInt8])

    public static func == (a: MPValue, b: MPValue) -> Bool {
        switch (a, b) {
        case (.nil, .nil): return true
        case let (.bool(x), .bool(y)): return x == y
        case let (.int(x), .int(y)): return x == y
        case let (.uint(x), .uint(y)): return x == y
        case let (.float(x), .float(y)): return x == y
        case let (.str(x), .str(y)): return x == y
        case let (.bin(x), .bin(y)): return x == y
        case let (.array(x), .array(y)): return x == y
        case let (.map(x), .map(y)):
            return x.count == y.count && zip(x, y).allSatisfy { $0.0 == $1.0 && $0.1 == $1.1 }
        case let (.ext(t1, d1), .ext(t2, d2)): return t1 == t2 && d1 == d2
        default: return false
        }
    }

    /// Integer value of either signedness.
    public var intValue: Int? {
        switch self {
        case let .int(v): return Int(exactly: v)
        case let .uint(v): return Int(exactly: v)
        default: return nil
        }
    }

    /// String value with Line 6's trailing NUL removed.
    public var stringValue: String? {
        guard case var .str(b) = self else { return nil }
        while b.last == 0 { b.removeLast() }
        return String(decoding: b, as: UTF8.self)
    }

    /// Bytes of a str or bin value (preset documents use both).
    public var rawBytes: [UInt8]? {
        switch self {
        case let .str(b), let .bin(b): return b
        default: return nil
        }
    }

    /// A Line 6 string, NUL-terminated on the wire.
    public static func string(_ s: String) -> MPValue { .str(Array(s.utf8) + [0]) }

    public var doubleValue: Double? {
        switch self {
        case let .float(v): return v
        case let .int(v): return Double(v)
        case let .uint(v): return Double(v)
        case let .bool(b): return b ? 1 : 0
        default: return nil
        }
    }

    public var boolValue: Bool? {
        if case let .bool(b) = self { return b }
        return nil
    }

    /// Value for an integer key in a map.
    public subscript(key: Int) -> MPValue? {
        guard case let .map(pairs) = self else { return nil }
        return pairs.first { $0.0.intValue == key }?.1
    }
}

public struct MsgPackError: Error, CustomStringConvertible {
    public let description: String
}

public struct MsgPackReader {
    let bytes: [UInt8]
    public private(set) var offset: Int

    public init(_ bytes: [UInt8], offset: Int = 0) {
        self.bytes = bytes
        self.offset = offset
    }

    public static func decode(_ bytes: [UInt8]) throws -> MPValue {
        var r = MsgPackReader(bytes)
        return try r.read()
    }

    mutating func take(_ n: Int) throws -> ArraySlice<UInt8> {
        guard n >= 0, offset + n <= bytes.count else {
            throw MsgPackError(description: "truncated at \(offset) (need \(n))")
        }
        defer { offset += n }
        return bytes[offset..<offset + n]
    }

    mutating func be(_ n: Int) throws -> UInt64 {
        try take(n).reduce(0) { $0 << 8 | UInt64($1) }
    }

    public mutating func read() throws -> MPValue {
        let t = try take(1).first!
        switch t {
        case 0x00...0x7f: return .uint(UInt64(t))
        case 0x80...0x8f: return try readMap(Int(t & 0x0f))
        case 0x90...0x9f: return try readArray(Int(t & 0x0f))
        case 0xa0...0xbf: return try readStr(Int(t & 0x1f))
        case 0xc0: return .nil
        case 0xc2: return .bool(false)
        case 0xc3: return .bool(true)
        case 0xc4: return .bin(Array(try take(Int(try be(1)))))
        case 0xc5: return .bin(Array(try take(Int(try be(2)))))
        case 0xc6: return .bin(Array(try take(Int(try be(4)))))
        case 0xc7: let n = Int(try be(1)); return try readExt(n)
        case 0xc8: let n = Int(try be(2)); return try readExt(n)
        case 0xc9: let n = Int(try be(4)); return try readExt(n)
        case 0xca: return .float(Double(Float(bitPattern: UInt32(try be(4)))))
        case 0xcb: return .float(Double(bitPattern: try be(8)))
        case 0xcc: return .uint(try be(1))
        case 0xcd: return .uint(try be(2))
        case 0xce: return .uint(try be(4))
        case 0xcf: return .uint(try be(8))
        case 0xd0: return .int(Int64(Int8(truncatingIfNeeded: try be(1))))
        case 0xd1: return .int(Int64(Int16(truncatingIfNeeded: try be(2))))
        case 0xd2: return .int(Int64(Int32(truncatingIfNeeded: try be(4))))
        case 0xd3: return .int(Int64(bitPattern: try be(8)))
        case 0xd4: return try readExt(1)
        case 0xd5: return try readExt(2)
        case 0xd6: return try readExt(4)
        case 0xd7: return try readExt(8)
        case 0xd8: return try readExt(16)
        case 0xd9: return try readStr(Int(try be(1)))
        case 0xda: return try readStr(Int(try be(2)))
        case 0xdb: return try readStr(Int(try be(4)))
        case 0xdc: return try readArray(Int(try be(2)))
        case 0xdd: return try readArray(Int(try be(4)))
        case 0xde: return try readMap(Int(try be(2)))
        case 0xdf: return try readMap(Int(try be(4)))
        case 0xe0...0xff: return .int(Int64(Int8(bitPattern: t)))
        default: throw MsgPackError(description: "unsupported type byte 0x\(String(t, radix: 16)) at \(offset - 1)")
        }
    }

    mutating func readStr(_ n: Int) throws -> MPValue {
        .str(Array(try take(n)))
    }

    mutating func readArray(_ n: Int) throws -> MPValue {
        var out: [MPValue] = []
        out.reserveCapacity(n)
        for _ in 0..<n { out.append(try read()) }
        return .array(out)
    }

    mutating func readMap(_ n: Int) throws -> MPValue {
        var out: [(MPValue, MPValue)] = []
        out.reserveCapacity(n)
        for _ in 0..<n { out.append((try read(), try read())) }
        return .map(out)
    }

    mutating func readExt(_ n: Int) throws -> MPValue {
        let type = Int8(bitPattern: try take(1).first!)
        return .ext(type, Array(try take(n)))
    }
}

/// MessagePack encoder, mirroring TonePush's (github.com/crmne/tonepush, MIT):
/// non-negative ints use the smallest unsigned form, floats go out as float32.
public enum MsgPackWriter {
    public static func encode(_ v: MPValue) -> [UInt8] {
        var out: [UInt8] = []
        write(v, into: &out)
        return out
    }

    static func be<T: FixedWidthInteger>(_ x: T, _ out: inout [UInt8]) {
        withUnsafeBytes(of: x.bigEndian) { out += $0 }
    }

    static func uint(_ u: UInt64, _ out: inout [UInt8]) {
        switch u {
        case ..<128: out.append(UInt8(u))
        case ..<256: out += [0xcc, UInt8(u)]
        case ..<65536: out.append(0xcd); be(UInt16(u), &out)
        case ..<(1 << 32): out.append(0xce); be(UInt32(u), &out)
        default: out.append(0xcf); be(u, &out)
        }
    }

    static func header(_ n: Int, small: UInt8, smallMax: Int, w8: UInt8?, w16: UInt8, w32: UInt8, _ out: inout [UInt8]) {
        if n < smallMax { out.append(small | UInt8(n)) }
        else if let w8, n < 256 { out += [w8, UInt8(n)] }
        else if n < 65536 { out.append(w16); be(UInt16(n), &out) }
        else { out.append(w32); be(UInt32(n), &out) }
    }

    static func write(_ v: MPValue, into out: inout [UInt8]) {
        switch v {
        case .nil: out.append(0xc0)
        case let .bool(b): out.append(b ? 0xc3 : 0xc2)
        case let .uint(u): uint(u, &out)
        case let .int(i):
            if i >= 0 { uint(UInt64(i), &out) }
            else if i >= -32 { out.append(UInt8(bitPattern: Int8(i))) }
            else { out.append(0xd3); be(i, &out) }
        case let .float(f): out.append(0xca); be(Float(f).bitPattern, &out)
        case let .str(b):
            header(b.count, small: 0xa0, smallMax: 32, w8: 0xd9, w16: 0xda, w32: 0xdb, &out)
            out += b
        case let .bin(b):
            header(b.count, small: 0, smallMax: 0, w8: 0xc4, w16: 0xc5, w32: 0xc6, &out)
            out += b
        case let .array(a):
            header(a.count, small: 0x90, smallMax: 16, w8: nil, w16: 0xdc, w32: 0xdd, &out)
            for x in a { write(x, into: &out) }
        case let .map(m):
            header(m.count, small: 0x80, smallMax: 16, w8: nil, w16: 0xde, w32: 0xdf, &out)
            for (k, x) in m { write(k, into: &out); write(x, into: &out) }
        case let .ext(t, d):
            out += [0xc7, UInt8(d.count), UInt8(bitPattern: t)] + d
        }
    }
}

extension MPValue: ExpressibleByIntegerLiteral, ExpressibleByBooleanLiteral, ExpressibleByNilLiteral {
    public init(integerLiteral v: Int) { self = .int(Int64(v)) }
    public init(booleanLiteral v: Bool) { self = .bool(v) }
    public init(nilLiteral: ()) { self = .nil }
}

/// `[key: value]` map with integer keys, in the given order.
public func mpMap(_ pairs: KeyValuePairs<Int, MPValue>) -> MPValue {
    .map(pairs.map { (.int(Int64($0.key)), $0.value) })
}
