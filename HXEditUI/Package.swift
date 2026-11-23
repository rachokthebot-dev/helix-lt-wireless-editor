// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "HXEditUI",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "HXEditUI", targets: ["HXEditUI"]),
    ],
    dependencies: [
        .package(path: "../HelixKit"),
    ],
    targets: [
        .target(name: "HXEditUI", dependencies: [.product(name: "HelixKit", package: "HelixKit")]),
        // macOS-only harness: renders the iPad UI to PNGs so it can be compared
        // against HX Edit without a simulator. --device renders a connected Helix.
        .executableTarget(name: "HXEditPreview", dependencies: [
            "HXEditUI", .product(name: "HelixUSB", package: "HelixKit"),
        ]),
    ]
)
