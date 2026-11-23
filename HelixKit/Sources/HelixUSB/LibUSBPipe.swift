import CLibUSB
import HelixKit

/// libusb bulk pipe to a Helix editor interface (macOS development transport).
public final class LibUSBPipe: BulkPipe {
    static let interface: Int32 = 0
    static let epOut: UInt8 = 0x01
    static let epIn: UInt8 = 0x81

    private var ctx: OpaquePointer?
    private var handle: OpaquePointer?
    public let productID: UInt16

    /// Opens the first connected Helix among `productIDs`, claims interface 0, clears both endpoints.
    public init(productIDs: [UInt16] = [HelixDevice.helixLT, HelixDevice.helixFloor]) throws {
        try Self.check(libusb_init(&ctx), "init")
        var opened: (OpaquePointer, UInt16)?
        for pid in productIDs {
            if let h = libusb_open_device_with_vid_pid(ctx, HelixDevice.vendorID, pid) {
                opened = (h, pid)
                break
            }
        }
        guard let (h, pid) = opened else {
            libusb_exit(ctx)
            throw HelixError.usb("no Helix found (PIDs \(productIDs.map { String(format: "%04x", $0) }))")
        }
        handle = h
        productID = pid
        do {
            try Self.check(libusb_claim_interface(h, Self.interface), "claim interface 0 (is HX Edit running?)")
            try Self.check(libusb_clear_halt(h, Self.epOut), "clear halt OUT")
            try Self.check(libusb_clear_halt(h, Self.epIn), "clear halt IN")
        } catch {
            close()
            throw error
        }
    }

    deinit { close() }

    public func close() {
        if let h = handle {
            libusb_release_interface(h, Self.interface)
            libusb_close(h)
            handle = nil
        }
        if let c = ctx {
            libusb_exit(c)
            ctx = nil
        }
    }

    public func write(_ bytes: [UInt8], timeoutMs: UInt32) throws {
        var buf = bytes
        var sent: Int32 = 0
        let rc = libusb_bulk_transfer(handle, Self.epOut, &buf, Int32(buf.count), &sent, timeoutMs)
        if rc == LIBUSB_ERROR_TIMEOUT.rawValue { throw HelixError.timeout }
        try Self.check(rc, "bulk write")
        if Int(sent) != bytes.count { throw HelixError.usb("short write \(sent)/\(bytes.count)") }
    }

    public func read(maxLength: Int, timeoutMs: UInt32) throws -> [UInt8] {
        var buf = [UInt8](repeating: 0, count: maxLength)
        var got: Int32 = 0
        let rc = libusb_bulk_transfer(handle, Self.epIn, &buf, Int32(maxLength), &got, timeoutMs)
        if rc == LIBUSB_ERROR_TIMEOUT.rawValue && got == 0 { throw HelixError.timeout }
        if rc != LIBUSB_ERROR_TIMEOUT.rawValue { try Self.check(rc, "bulk read") }
        return Array(buf.prefix(Int(got)))
    }

    static func check(_ rc: Int32, _ what: String) throws {
        guard rc >= 0 else { throw HelixError.usb("\(what): \(String(cString: libusb_error_name(rc)))") }
    }
}
