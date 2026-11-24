// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "HelixKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "HelixKit", targets: ["HelixKit"]),
        .library(name: "HelixUSB", targets: ["HelixUSB"]),
        .executable(name: "hxcli", targets: ["hxcli"]),
        .executable(name: "hxrelay", targets: ["hxrelay"]),
    ],
    targets: [
        // Transport-agnostic protocol layer; builds for iOS and macOS.
        .target(name: "HelixKit"),
        // macOS-only libusb transport for development against the real device.
        .systemLibrary(name: "CLibUSB", pkgConfig: "libusb-1.0", providers: [.brew(["libusb"])]),
        .target(name: "HelixUSB", dependencies: ["HelixKit", "CLibUSB"]),
        .executableTarget(name: "hxcli", dependencies: ["HelixKit", "HelixUSB"]),
        // Serves the Helix over TCP to TCPPipe clients (the iOS simulator).
        .executableTarget(name: "hxrelay", dependencies: ["HelixKit", "HelixUSB"]),
        .testTarget(name: "HelixKitTests", dependencies: ["HelixKit"]),
    ]
)
