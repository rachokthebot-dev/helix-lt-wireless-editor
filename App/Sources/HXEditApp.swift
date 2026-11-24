import SwiftUI
import HXEditUI
import HelixKit

@main
struct HXEditApp: App {
    @State private var state = HXAssets.bundled.map(EditorState.init)
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            if let state {
                HXEditView(state: state)
                    .ignoresSafeArea()
                    .statusBarHidden()
                    .persistentSystemOverlays(.hidden)
                    .task { await connectToRelay(state) }
                    // Leaving the foreground ends the session cleanly (closing HELLOs)
                    // and frees the Helix; coming back reconnects.
                    .onChange(of: phase) { _, now in
                        if now == .background { state.disconnect() }
                        if now == .active, state.link == nil { Task { await connectToRelay(state) } }
                    }
            } else {
                Text("HXAssets missing: run tools/import-hx-assets.sh")
            }
        }
    }

    /// The iPad has no USB transport yet. In the simulator the app reaches a
    /// real Helix through `hxrelay` on the host Mac (TCP 127.0.0.1:7349);
    /// HXRELAY_HOST overrides the host. Without a relay it stays in demo mode.
    @MainActor
    private func connectToRelay(_ state: EditorState) async {
        #if targetEnvironment(simulator)
        let host = ProcessInfo.processInfo.environment["HXRELAY_HOST"] ?? "127.0.0.1"
        guard let sym = HXAssets.bundled?.root.appendingPathComponent("Helix.sym"),
              let models = try? ModelTable(contentsOf: sym) else {
            state.deviceError = "Helix.sym missing from HXAssets"
            return
        }
        do {
            let session = try await Task.detached { try HelixSession(pipe: TCPPipe(host: host)) }.value
            try await state.connect(DeviceLink(session: session, models: models, deviceName: "Helix (relay)"))
        } catch {
            print("hxrelay not reachable, demo mode: \(error)")
        }
        #endif
    }
}
