import SwiftUI

/// HX Edit's main window (main.xml). Laid out in HX Edit's own point grid
/// (minimum window 1034×606) and scaled uniformly to fill the iPad screen, so
/// proportions match the desktop app and controls grow for touch.
public struct HXEditView: View {
    @State private var state: EditorState
    static let designSize = CGSize(width: 1034, height: 606)

    public init(state: EditorState) {
        _state = State(initialValue: state)
    }

    public var body: some View {
        GeometryReader { geo in
            let s = min(geo.size.width / Self.designSize.width, geo.size.height / Self.designSize.height)
            MainWindow()
                .frame(width: geo.size.width / s, height: geo.size.height / s)
                .scaleEffect(s, anchor: .topLeading)
        }
        .environment(state)
        .background(HX.windowBG)
        .ignoresSafeArea()
    }
}

struct MainWindow: View {
    @Environment(EditorState.self) private var state

    var body: some View {
        VStack(spacing: 0) {
            HStack(alignment: .top, spacing: 0) {
                if state.showLibrarian {
                    LibrarianView()
                        .frame(width: 220)
                        .padding(.leading, 8)
                        .padding(.top, 8)
                }
                EditorPane()
            }
            StatusBar()
                .frame(height: 35)
        }
        .background(HX.windowBG)
    }
}

/// editor.xml: top bar, signal flow, inspector.
struct EditorPane: View {
    var body: some View {
        VStack(spacing: 0) {
            TopBar()
                .frame(height: 29)
                .padding(.top, 8)
            SignalFlowView()
                .frame(height: 240)
                .padding(.top, 8)
                .padding(.horizontal, 10)
            InspectorView()
                .padding(.top, 5)
                .padding(.horizontal, 10)
        }
    }
}

struct TopBar: View {
    @Environment(EditorState.self) private var state

    var body: some View {
        @Bindable var state = state
        HStack(spacing: 8) {
            Button { state.showLibrarian.toggle() } label: {
                AssetImage(image: state.assets.sprite(48, frame: state.showLibrarian ? 0 : 1, of: 2))
            }
            .frame(width: 19)

            // Preset Control Container (pctl)
            HStack(spacing: 0) {
                Text(EditorState.presetLabel(state.selectedPreset))
                    .font(HX.roboto(15))
                    .frame(width: 35)
                Text(state.tone.name)
                    .font(HX.roboto(15))
                    .lineLimit(1)
                Spacer(minLength: 4)
                HXMenu {
                    Button("Save Preset") { state.savePreset() }
                        .keyboardShortcut("s")
                        .disabled(state.link == nil)
                } label: {
                    AssetImage(image: state.assets.sprite(66, frame: 0, of: 4))
                }
                .accessibilityIdentifier("presetMenu")
                .padding(.trailing, 8)
            }
            .foregroundStyle(HX.text)
            .frame(width: 232, height: 29)
            .background(HX.control, in: RoundedRectangle(cornerRadius: 3))

            // Snapshot Popup (sspu)
            HXMenu {
                ForEach(0..<8, id: \.self) { i in
                    Button(snapshotName(i)) { state.selectSnapshot(i) }
                        .keyboardShortcut(KeyEquivalent(Character("\(i + 1)")))
                }
            } label: {
                HStack(spacing: 8) {
                    AssetImage(image: state.assets.sprite(12, frame: state.tone.snapshot, of: 8))
                    Text(snapshotName(state.tone.snapshot))
                        .font(HX.roboto(12))
                    Spacer()
                }
            }
            .accessibilityIdentifier("snapshotMenu")
            .foregroundStyle(HX.text)
            .padding(.leading, 6)
            .frame(width: 172, height: 29)
            .background(HX.control, in: RoundedRectangle(cornerRadius: 3))

            HStack(spacing: 1) {
                barButton(image: 80, width: 35)
                barButton(image: 81, width: 35)
            }

            Spacer()

            barButton(image: 21, frames: 2, width: 35)
            Text(String(format: "%.1f", state.tone.tempo))
                .font(HX.roboto(15))
                .foregroundStyle(HX.text)
                .frame(width: 50, height: 29)
                .background(HX.control, in: RoundedRectangle(cornerRadius: 3))
                .padding(.trailing, 10)
        }
        .padding(.leading, 10)
    }

    /// HX Edit shows snapshot names upper-cased; a demo tone has none.
    private func snapshotName(_ i: Int) -> String {
        let names = state.tone.snapshotNames
        return names.indices.contains(i) ? names[i].uppercased() : "SNAPSHOT \(i + 1)"
    }

    private func barButton(image: Int, frames: Int = 1, width: CGFloat) -> some View {
        AssetImage(image: state.assets.sprite(image, frame: 0, of: frames), scale: image >= 80 ? 2 : 1)
            .opacity(0.55)
            .frame(width: width, height: 29)
            .background(HX.control, in: RoundedRectangle(cornerRadius: 3))
    }
}

/// Statusbar view (stbw) at the bottom of main.xml.
struct StatusBar: View {
    @Environment(EditorState.self) private var state

    var body: some View {
        ZStack {
            HStack(spacing: 0) {
                AssetImage(image: state.assets.sprite(51, frame: 0, of: 4))
                    .padding(.leading, 8)
                AssetImage(image: state.assets.sprite(53, frame: 0, of: 4))
                    .padding(.leading, 5)
                Rectangle().fill(HX.separator).frame(width: 1, height: 25)
                    .padding(.leading, 5)
                Circle().stroke(HX.textDim, lineWidth: 1).frame(width: 8, height: 8)
                    .padding(.leading, 6)
                Text("My Account")
                    .font(HX.roboto(12))
                    .foregroundStyle(HX.text)
                    .padding(.leading, 7)
                Spacer()
            }
            HStack(spacing: 8) {
                AssetImage(image: state.assets.sprite(9, frame: 2, of: 8))
                Text(state.deviceName)
                    .font(HX.condensed(12))
                    .foregroundStyle(HX.text)
                if let error = state.deviceError {
                    Text(error)
                        .font(HX.condensed(12))
                        .foregroundStyle(.red)
                        .lineLimit(1)
                        .accessibilityIdentifier("deviceError")
                }
            }
        }
    }
}
