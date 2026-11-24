import SwiftUI
import CoreText

/// Colors and fonts lifted from HX Edit's XML layouts (main.xml, editor.xml,
/// librarian.xml, editView.xml). Names follow the widget they came from.
enum HX {
    static func rgb(_ hex: UInt32) -> Color {
        Color(.sRGB,
              red: Double(hex >> 16 & 0xFF) / 255,
              green: Double(hex >> 8 & 0xFF) / 255,
              blue: Double(hex & 0xFF) / 255)
    }

    static let windowBG = rgb(0x1D1D1D)        // main / editor panel
    static let control = rgb(0x393939)         // preset name, snapshot, buttons
    static let controlPressed = rgb(0x474747)
    static let well = rgb(0x0C0C0C)            // signal flow, lists
    static let listHeader = rgb(0x1A1A1A)
    static let paramHeader = rgb(0x393B3D)
    static let tabOff = rgb(0x2C2C2A)
    static let separator = rgb(0x4A4A4A)
    static let menuBG = rgb(0x28282A)
    static let setlistWell = rgb(0x070601)

    static let text = rgb(0xD0D0D0)
    static let textDim = rgb(0x999999)
    static let tabText = rgb(0xB3B3B3)
    static let listText = rgb(0xC4C4C4)
    static let gold = rgb(0xB5A44E)            // SETLISTS header + buttons
    static let presetHeader = rgb(0xAAAAAA)
    static let presetButtons = rgb(0xBBBBBB)
    static let selectedText = rgb(0xF0D651)
    static let selectedBG = rgb(0x392F00)
    static let categorySelectedBG = rgb(0x2D2D2D)
    static let librarianBorder = rgb(0x3A3FA8)  // focus ring around the librarian
    static let flowLine = rgb(0x8C8C8C)
    static let bypassDot = rgb(0xB03030)

    // Parameter sliders (sampled from the Pilot's Guide screenshots).
    static let sliderTrack = rgb(0x0E3A0E)
    static let sliderFill = rgb(0x1E8C1E)
    static let sliderThumb = rgb(0x2EC42E)

    static func roboto(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        let name = switch weight {
        case .medium: "Roboto-Medium"
        case .bold: "Roboto-Bold"
        default: "Roboto-Regular"
        }
        return .custom(name, fixedSize: size)
    }

    static func condensed(_ size: CGFloat, demi: Bool = true) -> Font {
        .custom(demi ? "AvenirNextCondensed-DemiBold" : "AvenirNextCondensed-Medium", fixedSize: size)
    }

    /// HX Edit ships Roboto and Avenir Next Condensed in Resources/fonts.
    static func registerFonts(in assets: HXAssets) {
        guard let urls = try? FileManager.default.contentsOfDirectory(
            at: assets.root.appendingPathComponent("fonts"), includingPropertiesForKeys: nil) else { return }
        for url in urls where ["ttf", "otf"].contains(url.pathExtension.lowercased()) {
            CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        }
    }
}

private struct StaticRenderKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// Set by the PNG preview harness: ImageRenderer draws nothing inside a
    /// ScrollView, so lists fall back to a clipped stack.
    public var hxStaticRender: Bool {
        get { self[StaticRenderKey.self] }
        set { self[StaticRenderKey.self] = newValue }
    }
}

/// A vertical ScrollView that also renders under ImageRenderer. `focus` is
/// the row id to bring into view (centered on device, first-visible offline).
struct HXScroll<Content: View>: View {
    var focus: Int?
    var rowHeight: CGFloat = 20
    @ViewBuilder let content: Content
    @Environment(\.hxStaticRender) private var staticRender

    var body: some View {
        if staticRender {
            GeometryReader { geo in
                let visible = geo.size.height / rowHeight
                let skip = max(0, CGFloat(focus ?? 0) - visible / 2).rounded()
                content
                    .frame(width: geo.size.width, alignment: .top)
                    .offset(y: focus == nil ? 0 : -skip * rowHeight)
            }
            .clipped()
        } else {
            ScrollViewReader { proxy in
                ScrollView { content }
                    .onAppear { if let focus { proxy.scrollTo(focus, anchor: .center) } }
                    // A selection made elsewhere (the device loading a preset) is
                    // brought into view; a row already visible does not move.
                    .onChange(of: focus) { _, f in if let f { withAnimation { proxy.scrollTo(f) } } }
            }
        }
    }
}

/// A Menu that also renders under ImageRenderer, which draws a placeholder
/// for menus: the preview harness gets the label alone.
struct HXMenu<Label: View, Items: View>: View {
    @ViewBuilder let items: Items
    @ViewBuilder let label: Label
    @Environment(\.hxStaticRender) private var staticRender

    var body: some View {
        if staticRender {
            label
        } else {
            Menu { items } label: { label }.menuIndicator(.hidden)
        }
    }
}
