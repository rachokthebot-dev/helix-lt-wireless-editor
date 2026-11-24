// hxrelay - exposes a USB-connected Helix over TCP so the iOS simulator (or
// any TCPPipe client) can drive real hardware. One client at a time; the
// Helix is claimed only while a client is connected. Quit HX Edit first.
//
//   hxrelay [port]        listens on 127.0.0.1 (default 7349)
//
// Framing: `[u32 LE length][bytes]`, one USB bulk transfer per message.
// The relay never interprets the protocol: the client's HelixSession does the
// handshake, pacing and closing HELLOs.

import Foundation
import Darwin
import HelixKit
import HelixUSB

let port = CommandLine.arguments.count > 1 ? UInt16(CommandLine.arguments[1]) ?? TCPPipe.defaultPort : TCPPipe.defaultPort
signal(SIGPIPE, SIG_IGN)
setvbuf(stdout, nil, _IOLBF, 0)

let listener = socket(AF_INET, SOCK_STREAM, 0)
var one: Int32 = 1
setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, &one, socklen_t(MemoryLayout<Int32>.size))
var addr = sockaddr_in()
addr.sin_family = sa_family_t(AF_INET)
addr.sin_port = port.bigEndian
addr.sin_addr.s_addr = inet_addr("127.0.0.1")
let bound = withUnsafePointer(to: &addr) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(listener, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
}
guard bound == 0, listen(listener, 1) == 0 else { fatalError("cannot listen on 127.0.0.1:\(port)") }
print("hxrelay listening on 127.0.0.1:\(port)")

func sendAll(_ fd: Int32, _ bytes: [UInt8]) -> Bool {
    var off = 0
    while off < bytes.count {
        let w = bytes[off...].withUnsafeBytes { send(fd, $0.baseAddress, $0.count, 0) }
        if w <= 0 { return false }
        off += w
    }
    return true
}

func recvExactly(_ fd: Int32, _ n: Int) -> [UInt8]? {
    var out = [UInt8](repeating: 0, count: n)
    var off = 0
    while off < n {
        let r = out.withUnsafeMutableBytes { recv(fd, $0.baseAddress! + off, n - off, 0) }
        if r <= 0 { return nil }
        off += r
    }
    return out
}

func lengthPrefixed(_ b: [UInt8]) -> [UInt8] {
    let n = UInt32(b.count)
    return [UInt8(n & 0xff), UInt8(n >> 8 & 0xff), UInt8(n >> 16 & 0xff), UInt8(n >> 24)] + b
}

while true {
    let client = accept(listener, nil, nil)
    guard client >= 0 else { continue }
    setsockopt(client, IPPROTO_TCP, TCP_NODELAY, &one, socklen_t(MemoryLayout<Int32>.size))
    let pipe: LibUSBPipe
    do {
        pipe = try LibUSBPipe()
    } catch {
        print("client refused: \(error)")
        close(client)
        continue
    }
    print(String(format: "client connected; Helix 0e41:%04x claimed", pipe.productID))

    // USB IN → socket, on its own thread, until the client goes away.
    let done = UnsafeMutablePointer<Bool>.allocate(capacity: 1)
    done.pointee = false
    let reader = Thread {
        while !done.pointee {
            guard let data = try? pipe.read(maxLength: 16384, timeoutMs: 100) else { continue }
            if !sendAll(client, lengthPrefixed(data)) { break }
        }
    }
    reader.start()

    // Socket → USB OUT.
    var transfers = 0
    while let head = recvExactly(client, 4) {
        let n = Int(head[0]) | Int(head[1]) << 8 | Int(head[2]) << 16 | Int(head[3]) << 24
        guard let body = recvExactly(client, n) else { break }
        do { try pipe.write(body, timeoutMs: 2000) } catch { print("usb write: \(error)"); break }
        transfers += 1
    }
    done.pointee = true
    while reader.isExecuting { usleep(20_000) }
    done.deallocate()
    pipe.close()
    close(client)
    print("client gone after \(transfers) writes; Helix released")
}
