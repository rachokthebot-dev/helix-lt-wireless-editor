import Foundation
#if canImport(Darwin)
import Darwin
#endif

/// A bulk pipe carried over TCP, one USB transfer per message:
/// `[u32 LE length][bytes]` in both directions. The far end is `hxrelay` on a
/// Mac with the Helix plugged in (so the iOS simulator can reach real
/// hardware), and later the ESP32 bridge speaking the same framing.
public final class TCPPipe: BulkPipe {
    public static let defaultPort: UInt16 = 7349

    private var fd: Int32 = -1
    private var inbox: [UInt8] = []

    public init(host: String = "127.0.0.1", port: UInt16 = TCPPipe.defaultPort) throws {
        var hints = addrinfo(ai_flags: 0, ai_family: AF_UNSPEC, ai_socktype: SOCK_STREAM, ai_protocol: IPPROTO_TCP,
                             ai_addrlen: 0, ai_canonname: nil, ai_addr: nil, ai_next: nil)
        var res: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(host, String(port), &hints, &res) == 0, let first = res else {
            throw HelixError.usb("cannot resolve \(host)")
        }
        defer { freeaddrinfo(res) }
        var ai: UnsafeMutablePointer<addrinfo>? = first
        while let a = ai {
            let s = socket(a.pointee.ai_family, a.pointee.ai_socktype, a.pointee.ai_protocol)
            if s >= 0 {
                if Darwin.connect(s, a.pointee.ai_addr, a.pointee.ai_addrlen) == 0 { fd = s; break }
                Darwin.close(s)
            }
            ai = a.pointee.ai_next
        }
        guard fd >= 0 else { throw HelixError.usb("no relay at \(host):\(port)") }
        var one: Int32 = 1
        setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, socklen_t(MemoryLayout<Int32>.size))
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
    }

    deinit { close() }

    public func close() {
        if fd >= 0 { Darwin.close(fd); fd = -1 }
    }

    public func write(_ bytes: [UInt8], timeoutMs: UInt32) throws {
        let n = UInt32(bytes.count)
        let msg = [UInt8(n & 0xff), UInt8(n >> 8 & 0xff), UInt8(n >> 16 & 0xff), UInt8(n >> 24)] + bytes
        var off = 0
        while off < msg.count {
            let w = msg[off...].withUnsafeBytes { Darwin.send(fd, $0.baseAddress, $0.count, 0) }
            if w <= 0 { throw HelixError.usb("relay connection lost (send)") }
            off += w
        }
    }

    public func read(maxLength: Int, timeoutMs: UInt32) throws -> [UInt8] {
        let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1000)
        while true {
            if let frame = takeFrame() { return frame }
            let left = Int32(max(0, deadline.timeIntervalSinceNow * 1000))
            var p = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            let r = poll(&p, 1, left)
            if r == 0 { throw HelixError.timeout }
            if r < 0 { throw HelixError.usb("relay poll failed") }
            var buf = [UInt8](repeating: 0, count: 65536)
            let got = Darwin.recv(fd, &buf, buf.count, 0)
            if got <= 0 { throw HelixError.usb("relay connection lost (recv)") }
            inbox += buf[..<got]
        }
    }

    private func takeFrame() -> [UInt8]? {
        guard inbox.count >= 4 else { return nil }
        let n = Int(inbox[0]) | Int(inbox[1]) << 8 | Int(inbox[2]) << 16 | Int(inbox[3]) << 24
        guard inbox.count >= 4 + n else { return nil }
        let frame = Array(inbox[4..<(4 + n)])
        inbox.removeFirst(4 + n)
        return frame
    }
}
