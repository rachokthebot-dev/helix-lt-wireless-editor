import Testing
@testable import HelixKit

struct MsgPackTests {
    @Test func decodesEnvelope() throws {
        // {102: 1000, 103: 0, 104: nil}
        let v = try MsgPackReader.decode([0x83, 0x66, 0xCD, 0x03, 0xE8, 0x67, 0x00, 0x68, 0xC0])
        #expect(v[102]?.intValue == 1000)
        #expect(v[103]?.intValue == 0)
        #expect(v[104] == .nil)
    }

    @Test func stripsTrailingNul() throws {
        #expect(try MsgPackReader.decode([0xA3, 0x41, 0x42, 0x00]).stringValue == "AB")
    }

    @Test func negativeAndTruncated() throws {
        #expect(try MsgPackReader.decode([0xFF]) == .int(-1))
        #expect(throws: MsgPackError.self) { try MsgPackReader.decode([0xCD, 0x01]) }
    }

    /// The open-stream request openhx captured from HX Edit:
    /// {102: 1002, 100: 1, 101: {107: 0, 101: 2}}.
    @Test func encodesLikeHXEdit() {
        let msg = mpMap([Key.txn: 1002, Key.opcode: 1, Key.args: mpMap([Key.setlist: 0, Key.args: 2])])
        #expect(MsgPackWriter.encode(msg) == [0x83, 0x66, 0xCD, 0x03, 0xEA, 0x64, 0x01, 0x65, 0x82, 0x6B, 0x00, 0x65, 0x02])
    }

    @Test func roundTripsFloatsAndStrings() throws {
        let v = mpMap([119: .float(0.5), 109: .string("Gig"), 29: true])
        let back = try MsgPackReader.decode(MsgPackWriter.encode(v))
        #expect(back[119] == .float(0.5))
        #expect(back[109]?.stringValue == "Gig")
        #expect(back[29] == .bool(true))
    }
}

struct WireTests {
    /// HX Edit's opening HELLO on the control channel.
    let hello: [UInt8] = [0x0C, 0x00, 0x00, 0x28, 0x01, 0x10, 0xEF, 0x03, 0x00, 0x00, 0x00, 0x02,
                          0x00, 0x01, 0x00, 0x21, 0x00, 0x10, 0x00, 0x00]
    /// Opening service 2 on the control channel (seq 2, ack 0x1000).
    let openService2: [UInt8] = [0x11, 0x00, 0x00, 0x18, 0x01, 0x10, 0xEF, 0x03, 0x00, 0x02, 0x00, 0x04,
                                 0x00, 0x10, 0x00, 0x00, 0x01, 0x00, 0x02, 0x00, 0x01, 0x00, 0x00, 0x00,
                                 0x02, 0x00, 0x00, 0x00]

    @Test func buildsTheHandshakeFrame() {
        let payload = ChannelHeader(seq: 0, type: ChannelHeader.hello, ackValue: HelixSession.helloField).encoded
            + HelixSession.helloTail
        let f = Frame(dst: ChannelID.control.device, src: ChannelID.control.host, payload: payload, flags: Frame.flagHandshake)
        #expect(f.encoded == hello)
    }

    @Test func buildsAServiceOpen() {
        let payload = ChannelHeader(seq: 2, type: ChannelHeader.data, ackValue: 0x1000).encoded
            + StreamReader.message(service: 2, body: MsgPackWriter.encode(.uint(2)))
        #expect(Frame(dst: 0x1001, src: 0x03ef, payload: payload).encoded == openService2)
    }

    @Test func splitsCoalescedFrames() throws {
        let frames = try Frame.decodeTransfer(hello + openService2)
        #expect(frames.count == 2)
        #expect(frames[1].payload.count == 0x11)
        let (h, rest) = try #require(ChannelHeader.decode(frames[1].payload))
        #expect(h.seq == 2 && h.hasData && h.ackValue == 0x1000 && rest.count == 9)
    }

    @Test func reassemblesMessagesAcrossChunks() throws {
        let body = MsgPackWriter.encode(mpMap([Key.txn: 1000, Key.status: 0, Key.result: .string("x")]))
        let stream = StreamReader.message(service: 6, body: body)
        var r = StreamReader()
        r.push(stream.prefix(5))
        #expect(try r.takeMessages().isEmpty)
        r.push(stream.dropFirst(5))
        let msgs = try r.takeMessages()
        #expect(msgs.count == 1 && msgs[0][Key.result]?.stringValue == "x")
    }
}

struct PresetDocumentTests {
    @Test func readsSlotsAcrossBothDSPs() throws {
        let amp = mpMap([19: 6, 20: mpMap([10: false, 11: mpMap([2: 2, 3: 2, 4: .array([.float(0.25), true])]),
                                           24: mpMap([25: 101, 26: -1])])])
        let empty = mpMap([19: 8])
        let tone = mpMap([0: mpMap([21: 0, 22: .array([mpMap([19: 0]), amp])]),
                          1: mpMap([21: 0, 22: .array([empty, amp])])])
        let blob = MsgPackWriter.encode(.string("l6-helix")) + MsgPackWriter.encode(.bin([0, 0, 0, 0]))
            + MsgPackWriter.encode(tone)
        let doc = try PresetDocument(blob)
        #expect(doc.slots.count == 4)
        #expect(doc.blocks.map(\.number) == [1, 3])
        let b = doc.blocks[1]
        #expect(b.dsp == 1 && b.model == 101 && b.pairedModel == nil && !b.enabled)
        #expect(b.values == [.float(0.25), .bool(true)])
    }

    @Test func readsSnapshotsAndTempo() throws {
        // Shape read off a Helix LT preset: tone[10] = {6: active, 10: [{4: name, 5: tempo}, ...]}.
        let snaps = MPValue.array([mpMap([4: .string("Clean"), 5: .float(120)]),
                                   mpMap([4: .string("Lead"), 5: .float(148.5)])])
        let tone = mpMap([0: mpMap([22: .array([])]), 5: mpMap([16: .float(100)]), 10: mpMap([6: 1, 10: snaps])])
        let blob = MsgPackWriter.encode(.string("l6-helix")) + MsgPackWriter.encode(.bin([0, 0, 0, 0]))
            + MsgPackWriter.encode(tone)
        let doc = try PresetDocument(blob)
        #expect(doc.snapshotNames == ["Clean", "Lead"])
        #expect(doc.activeSnapshot == 1)
        #expect(doc.tempo == 148.5)
    }

    @Test func rejectsMissingMagic() {
        #expect(throws: HelixError.self) { try PresetDocument(MsgPackWriter.encode(.string("nope"))) }
    }
}
