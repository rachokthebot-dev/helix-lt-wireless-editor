import SwiftUI
import HXEditUI

@main
struct HXEditApp: App {
    @State private var state = HXAssets.bundled.map(EditorState.init)

    var body: some Scene {
        WindowGroup {
            if let state {
                HXEditView(state: state)
                    .ignoresSafeArea()
                    .statusBarHidden()
                    .persistentSystemOverlays(.hidden)
            } else {
                Text("HXAssets missing: run tools/import-hx-assets.sh")
            }
        }
    }
}
