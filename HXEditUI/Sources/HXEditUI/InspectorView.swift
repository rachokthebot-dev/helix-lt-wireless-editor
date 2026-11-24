import SwiftUI

/// The inspector (insp): EDIT / BYPASS-CONTROLLER ASSIGN tabs over editView.xml,
/// i.e. category list, model list and the parameter panel.
struct InspectorView: View {
    @Environment(EditorState.self) private var state

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 1) {
                tab(.edit, "EDIT")
                tab(.assign, "BYPASS/CONTROLLER ASSIGN")
            }
            .frame(height: 25)
            HStack(spacing: 0) {
                ModelSelectView().frame(width: 340)
                Rectangle().fill(HX.listHeader).frame(width: 1)
                ParamView()
            }
            .padding(2)
            .background(HX.well)
        }
        .clipShape(RoundedRectangle(cornerRadius: 4))
    }

    private func tab(_ which: EditorState.InspectorTab, _ title: String) -> some View {
        let on = state.inspectorTab == which
        return Button { state.inspectorTab = which } label: {
            Text(title)
                .font(HX.condensed(12))
                .foregroundStyle(on ? Color.white : HX.tabText)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(on ? HX.control : HX.tabOff)
        }
        .buttonStyle(.plain)
    }
}

struct ModelSelectView: View {
    @Environment(EditorState.self) private var state

    private var currentCategory: Catalog.Category? {
        if let id = state.browsedCategoryID { return state.catalog.category(id: id) }
        return state.selectedBlock.flatMap(state.category(of:))
    }

    /// Stereo when the block's model lives in a Stereo list, like HX Edit.
    private var subcategory: Catalog.Subcategory? {
        guard let cat = currentCategory else { return nil }
        let id = state.selectedBlock?.modelID
        return cat.subcategories.last { sub in sub.models.contains { $0.id == id } } ?? cat.subcategories.first
    }

    // Categories HX Edit lists in the block's model browser.
    private var browsable: [Catalog.Category] {
        let hidden: Set<Int> = [18, 19, 20, 21, 22]
        let all = state.catalog.categories.filter { !hidden.contains($0.id) }
        let favorites = all.filter { $0.id == 23 }
        let rest = all.filter { $0.id != 23 && $0.id != 0 }
        return all.filter { $0.id == 0 } + favorites + rest
    }

    var body: some View {
        VStack(spacing: 1) {
            HStack(spacing: 1) {
                HStack(spacing: 6) {
                    AssetImage(image: currentCategory.flatMap { state.assets.categoryIcon($0.image) }, scale: 2)
                        .frame(width: 24)
                    Text(currentCategory?.name ?? "")
                        .font(HX.roboto(12, .medium))
                        .foregroundStyle(currentCategory?.color ?? HX.text)
                    Spacer()
                    AssetImage(image: state.assets.sprite(22, frame: 0, of: 2))
                        .padding(.trailing, 8)
                }
                .padding(.leading, 4)
                .frame(width: 170)
                .background(HX.listHeader)
                HStack {
                    Text(subcategory?.name ?? "")
                        .font(HX.roboto(12, .medium))
                        .foregroundStyle(HX.text)
                    Spacer()
                    Image(systemName: "chevron.down")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(HX.text)
                }
                .padding(.horizontal, 6)
                .frame(maxWidth: .infinity)
                .background(HX.listHeader)
            }
            .frame(height: 25)

            HStack(alignment: .top, spacing: 1) {
                HXScroll {
                    VStack(spacing: 0) {
                        ForEach(browsable) { cat in categoryRow(cat) }
                    }
                }
                .frame(width: 170)
                HXScroll(focus: subcategory?.models.firstIndex { $0.id == state.selectedBlock?.modelID }, rowHeight: 23) {
                    VStack(spacing: 0) {
                        ForEach(subcategory?.models ?? []) { model in modelRow(model) }
                    }
                }
                .frame(width: 169)
            }
        }
    }

    private func categoryRow(_ cat: Catalog.Category) -> some View {
        let selected = cat.id == currentCategory?.id
        let plain = cat.id == 0 || cat.id == 23
        return Button { state.browsedCategoryID = cat.id } label: {
            HStack(spacing: 8) {
                AssetImage(image: state.assets.categoryIcon(cat.image), fit: CGSize(width: 16, height: 16))
                    .frame(width: 18)
                Text(cat.name).font(HX.roboto(12))
                    .foregroundStyle(plain ? HX.text : cat.color)
                Spacer()
                if selected {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(HX.text)
                }
            }
            .padding(.horizontal, 6)
            .frame(height: 23)
            .background(selected ? HX.categorySelectedBG : .clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func modelRow(_ model: Catalog.Model) -> some View {
        let selected = model.id == state.selectedBlock?.modelID
        return Button { state.setModel(model) } label: {
            HStack(spacing: 8) {
                AssetImage(image: state.assets.modelIcon(model.image), fit: CGSize(width: 20, height: 20))
                Text(model.name).font(HX.roboto(12)).foregroundStyle(HX.text).lineLimit(1)
                Spacer()
            }
            .padding(.horizontal, 6)
            .frame(height: 23)
            .background(selected ? HX.categorySelectedBG : .clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

struct ParamView: View {
    @Environment(EditorState.self) private var state

    var body: some View {
        let block = state.selectedBlock
        let model = block.flatMap { state.catalog.lookup($0.modelID)?.model }
        let color = block.flatMap(state.category(of:))?.color ?? HX.text
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                AssetImage(image: model.flatMap { state.assets.modelIcon($0.image) }, fit: CGSize(width: 24, height: 21))
                Text(model?.name ?? "").font(HX.roboto(12, .medium)).foregroundStyle(HX.text)
                AssetImage(image: state.assets.sprite(13, frame: 0, of: 1), scale: 2)
                Spacer()
                AssetImage(image: state.assets.sprite(91, frame: 0, of: 4))
                Rectangle().fill(HX.well).frame(width: 1, height: 25)
                Button { state.toggleSelectedBypass() } label: {
                    AssetImage(image: state.assets.sprite(14, frame: block?.enabled == false ? 0 : 1, of: 2))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("bypass")
                .accessibilityValue(block?.enabled == false ? "off" : "on")
                .padding(.trailing, 4)
            }
            .padding(.leading, 5)
            .frame(height: 25)
            .background(HX.paramHeader)

            HXScroll {
                VStack(spacing: 0) {
                    if let block {
                        ForEach(state.catalog.paramDefs(for: block.modelID), id: \.id) { def in
                            ParamRow(def: def, value: block.params[def.id] ?? def.defaultValue, color: color) {
                                state.setParam(def.id, $0)
                            }
                        }
                    }
                }
                .padding(.horizontal, 14)
                .padding(.top, 4)
            }
        }
    }
}

struct ParamRow: View {
    let def: Catalog.Param
    let value: Double
    let color: Color
    let onChange: (Double) -> Void

    var body: some View {
        VStack(spacing: 3) {
            HStack {
                Text(def.name).font(HX.roboto(12)).foregroundStyle(color)
                Spacer()
                Text(def.format(value)).font(HX.roboto(12)).foregroundStyle(HX.text)
                VStack(spacing: 1) {
                    Image(systemName: "chevron.up")
                    Image(systemName: "chevron.down")
                }
                .font(.system(size: 6, weight: .bold))
                .foregroundStyle(HX.textDim)
            }
            GeometryReader { geo in
                let t = def.max > def.min ? min(1, max(0, (value - def.min) / (def.max - def.min))) : 0
                let w = geo.size.width
                ZStack(alignment: .leading) {
                    Rectangle().fill(HX.sliderTrack)
                    Rectangle().fill(HX.sliderFill).frame(width: w * t)
                    Rectangle().fill(HX.sliderThumb).frame(width: 10).offset(x: max(0, w * t - 10))
                }
                .contentShape(Rectangle())
                .gesture(DragGesture(minimumDistance: 0).onChanged { g in
                    let f = min(1, max(0, g.location.x / w))
                    onChange(def.isBool ? (f >= 0.5 ? 1 : 0) : def.min + f * (def.max - def.min))
                })
            }
            .frame(height: 10)
        }
        .frame(height: 35)
    }
}
