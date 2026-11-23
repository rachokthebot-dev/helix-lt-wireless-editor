import SwiftUI
import HXEditUI
import HelixKit
import HelixUSB
import ImageIO
import UniformTypeIdentifiers

// Renders the iPad UI at iPad screen sizes, reading assets straight from the
// installed HX Edit.
// Usage: HXEditPreview [--device [--snapshot N]] <output-dir> [HX Edit Resources dir]
// --device fills the editor from a Helix connected over USB (quit HX Edit first).
// --snapshot N switches the device to snapshot N (1-based) through the editor
// before rendering, and back to the original snapshot afterwards.
var args = Array(CommandLine.arguments.dropFirst())
let useDevice = args.first == "--device"
if useDevice { args.removeFirst() }
var snapshot: Int?
if args.first == "--snapshot", args.count > 1, let n = Int(args[1]) { snapshot = n - 1; args.removeFirst(2) }
let outDir = URL(fileURLWithPath: args.count > 0 ? args[0] : ".")
let resources = URL(fileURLWithPath: args.count > 1 ? args[1] : "/Applications/Line6/HX Edit.app/Contents/Resources")

let sizes: [(String, CGSize)] = [
    ("hxedit-1034x606", CGSize(width: 1034, height: 606)),     // HX Edit minimum window
    ("ipad-13in-landscape", CGSize(width: 1376, height: 1032)),
    ("ipad-11in-landscape", CGSize(width: 1210, height: 834)),
]

/// Waits for the editor's device calls to finish.
@MainActor func settle(_ state: EditorState) async {
    for _ in 0..<100 where state.busy > 0 { try? await Task.sleep(for: .milliseconds(100)) }
}

@MainActor func main() async {
    let state = EditorState(assets: HXAssets(root: resources))
    var original: Int?
    if useDevice {
        do {
            guard let models = ModelTable.load() else { fatalError("Helix.sym not found (install Helix Native)") }
            let pipe = try LibUSBPipe()
            let s = try HelixSession(pipe: pipe)
            let name = pipe.productID == HelixDevice.helixLT ? "Helix LT" : "Helix Floor"
            try await state.connect(DeviceLink(session: s, models: models, deviceName: name))
        } catch {
            fatalError("device: \(error)")
        }
        if let snapshot {
            original = state.tone.snapshot
            state.selectSnapshot(snapshot)
            await settle(state)
            print("snapshot \(state.tone.snapshot + 1) \(state.tone.snapshotNames[state.tone.snapshot]) tempo \(state.tone.tempo)  error: \(state.deviceError ?? "none")")
        }
    }

    for (name, size) in sizes {
        let renderer = ImageRenderer(content: HXEditView(state: state).frame(width: size.width, height: size.height)
        .environment(\.hxStaticRender, true))
        renderer.scale = 2
        guard let image = renderer.cgImage else { fatalError("render failed: \(name)") }
        let url = outDir.appendingPathComponent("\(name).png")
        let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(dest, image, nil)
        CGImageDestinationFinalize(dest)
        print(url.path)
    }
    if let original {
        state.selectSnapshot(original)
        await settle(state)
        print("back to snapshot \(state.tone.snapshot + 1)")
    }
    state.disconnect()
}

await main()
