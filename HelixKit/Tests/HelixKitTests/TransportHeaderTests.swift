import Testing
@testable import HelixKit

/// Fixtures are packets HX Edit sent to an HX Stomp, as captured in
/// github.com/kempline/helix_usb (MIT), modes/connect.py.
struct TransportHeaderTests {
    @Test func parsesStreamOpenPacket() throws {
        let packet: [UInt8] = [0x0c, 0x0, 0x0, 0x28, 0x1, 0x10, 0xef, 0x3, 0x0, 0x0, 0x0, 0x2, 0x0, 0x1, 0x0, 0x21, 0x0, 0x10, 0x0, 0x0]
        let h = try #require(TransportHeader(packet))
        #expect(h.kind == 2)
        #expect(h.flags == 2)
        #expect(h.length == 12)
        #expect(h.sourcePort == 0x1001)
        #expect(h.destinationPort == 0x03ef)
        #expect(TransportHeader.size + Int(h.length) == packet.count)
        #expect(h.bytes == Array(packet.prefix(8)))
    }

    @Test func dataPacketPadsToFourBytes() throws {
        let packet: [UInt8] = [0x11, 0x0, 0x0, 0x18, 0x1, 0x10, 0xef, 0x3, 0x0, 0x01, 0x0, 0x4, 0x0, 0x10, 0x0, 0x0, 0x1, 0x0, 0x5, 0x0, 0x1, 0x0, 0x0, 0x0, 0x5, 0x0, 0x0, 0x0]
        let h = try #require(TransportHeader(packet))
        #expect(h.kind == 1)
        #expect(h.length == 17)
        let payload = Array(packet[8..<(8 + 17)])
        #expect(TransportHeader.frame(h, payload: payload) == packet)
    }

    @Test func deviceReplySwapsPorts() throws {
        let reply: [UInt8] = [0xc, 0x0, 0x0, 0x28, 0xef, 0x3, 0x1, 0x10, 0x0, 0x0, 0x0, 0x2, 0x0, 0x1, 0x0, 0x1, 0x0, 0x2, 0x0, 0x0]
        let h = try #require(TransportHeader(reply))
        #expect(h.sourcePort == 0x03ef)
        #expect(h.destinationPort == 0x1001)
    }
}
