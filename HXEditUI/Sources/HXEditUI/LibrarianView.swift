import SwiftUI

/// librarian.xml: Presets / IRs / Favorites tabs, setlist well, preset list.
struct LibrarianView: View {
    @Environment(EditorState.self) private var state

    var body: some View {
        VStack(spacing: 0) {
            tabs.frame(height: 25)
            VStack(spacing: 4) {
                setlistWell.frame(height: 59)
                presetWell
            }
            .padding(3)
            .padding(.top, 1)
            .background(HX.control)
        }
        .overlay(Rectangle().stroke(HX.librarianBorder, lineWidth: 1))
    }

    private var tabs: some View {
        @Bindable var state = state
        return HStack(spacing: 1) {
            tab(.presets, icon: 44, "Presets")
            tab(.irs, icon: 43, "IRs")
            tab(.favorites, icon: 90, "Favorites")
        }
    }

    private func tab(_ which: EditorState.LibrarianTab, icon: Int, _ title: String) -> some View {
        let on = state.librarianTab == which
        return Button { state.librarianTab = which } label: {
            HStack(spacing: 5) {
                AssetImage(image: state.assets.bundleImage(icon))
                Text(title).font(HX.roboto(12, .medium))
            }
            .foregroundStyle(on ? Color.white : HX.tabText)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(on ? HX.control : HX.tabOff)
        }
        .buttonStyle(.plain)
    }

    private var setlistWell: some View {
        VStack(spacing: 0) {
            HStack {
                Text("SETLISTS").font(HX.condensed(12)).foregroundStyle(HX.gold)
                Spacer()
                headerButtons(["IMPORT", "EXPORT"], color: HX.gold)
            }
            .padding(.leading, 8)
            .frame(height: 28)
            Rectangle().fill(HX.control).frame(height: 1)
            HStack(spacing: 10) {
                AssetImage(image: state.assets.bundleImage(10))
                Text(state.setlist).font(HX.roboto(12)).foregroundStyle(HX.gold)
                Spacer()
                Image(systemName: "chevron.down")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(HX.gold)
                    .padding(.trailing, 10)
            }
            .padding(.leading, 12)
            .frame(maxHeight: .infinity)
        }
        .background(HX.setlistWell)
    }

    private var presetWell: some View {
        @Bindable var state = state
        return VStack(spacing: 0) {
            HStack {
                Text("PRESETS").font(HX.condensed(12)).foregroundStyle(HX.presetHeader)
                Spacer()
                headerButtons(["COPY", "PASTE", "IMPORT", "EXPORT"], color: HX.presetButtons, dimmed: "PASTE")
            }
            .padding(.leading, 8)
            .frame(height: 29)
            Rectangle().fill(HX.control).frame(height: 1)
            HXScroll(focus: state.selectedPreset) {
                LazyVStack(spacing: 0) {
                    ForEach(state.presetNames.indices, id: \.self) { i in
                        presetRow(i).id(i)
                    }
                }
            }
        }
        .background(HX.well)
    }

    private func presetRow(_ i: Int) -> some View {
        let selected = state.selectedPreset == i
        return Button { state.selectPreset(i) } label: {
            HStack(spacing: 0) {
                Rectangle().fill(selected ? HX.selectedText : .clear).frame(width: 3)
                Text(EditorState.presetLabel(i)).frame(width: 34, alignment: .leading).padding(.leading, 5)
                Text(state.presetNames[i]).lineLimit(1)
                Spacer()
            }
            .font(HX.roboto(12))
            .foregroundStyle(selected ? HX.selectedText : HX.listText)
            .frame(height: 20)
            .background(selected ? HX.selectedBG : .clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("preset-\(i)")
        .accessibilityValue(selected ? "selected" : "")
    }

    private func headerButtons(_ titles: [String], color: Color, dimmed: String? = nil) -> some View {
        HStack(spacing: 0) {
            ForEach(titles.indices, id: \.self) { i in
                if i > 0 { Text("|").foregroundStyle(color.opacity(0.6)).padding(.horizontal, 4) }
                Text(titles[i]).foregroundStyle(titles[i] == dimmed ? color.opacity(0.4) : color)
            }
        }
        .font(HX.condensed(10, demi: false))
        .padding(.trailing, 8)
    }
}
