import SwiftUI

/// The signal flow well (sfvc): two DSPs, each with path A and an optional B,
/// eight block positions between an input and an output.
struct SignalFlowView: View {
    @Environment(EditorState.self) private var state

    // Row centers as fractions of the well height, measured from the Pilot's
    // Guide GUI Overview screenshot.
    static let rowY: [CGFloat] = [0.125, 0.36, 0.615, 0.85]
    static let endInset: CGFloat = 36
    static let blockSize: CGFloat = 26

    var body: some View {
        GeometryReader { geo in
            let g = Grid(size: geo.size)
            ZStack(alignment: .topLeading) {
                lines(g)
                ForEach(0..<2, id: \.self) { dsp in endpoints(dsp: dsp, g: g) }
                ForEach(state.tone.blocks) { block in
                    BlockView(block: block, selected: block.id == state.selectedBlockID)
                        .position(x: g.slotX(Double(block.position)), y: g.rowY(block.dsp, block.path))
                        .onTapGesture { state.selectedBlockID = block.id }
                        .accessibilityElement()
                        .accessibilityAddTraits(.isButton)
                        .accessibilityIdentifier("block-\(block.dsp)-\(block.path)-\(block.position)")
                        .accessibilityValue(block.modelID)
                }
            }
        }
        .background(HX.well, in: RoundedRectangle(cornerRadius: 6))
    }

    struct Grid {
        let size: CGSize
        var inputX: CGFloat { endInset }
        var outputX: CGFloat { size.width - endInset }
        var step: CGFloat { (outputX - inputX) / 9 }
        func slotX(_ position: Double) -> CGFloat { inputX + CGFloat(position + 1) * step }
        func rowY(_ dsp: Int, _ path: Int) -> CGFloat { size.height * SignalFlowView.rowY[dsp * 2 + path] }
    }

    private func lines(_ g: Grid) -> some View {
        Canvas { ctx, _ in
            let r: CGFloat = 8
            let style = StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round)
            for dsp in 0..<2 {
                let route = state.tone.routing[dsp]
                let ya = g.rowY(dsp, 0), yb = g.rowY(dsp, 1)
                var a = Path()
                a.move(to: CGPoint(x: g.inputX, y: ya))
                a.addLine(to: CGPoint(x: g.outputX, y: ya))
                ctx.stroke(a, with: .color(HX.flowLine), style: style)
                guard route.hasB else { continue }

                var b = Path()
                let joinX = g.slotX(route.joinPosition)
                let startX: CGFloat
                if route.inputB != nil {
                    startX = g.inputX
                    b.move(to: CGPoint(x: startX, y: yb))
                } else {
                    // Split: drop from path A down to path B.
                    startX = g.slotX(route.splitPosition)
                    b.move(to: CGPoint(x: startX, y: ya))
                    b.addLine(to: CGPoint(x: startX, y: yb - r))
                    b.addQuadCurve(to: CGPoint(x: startX + r, y: yb), control: CGPoint(x: startX, y: yb))
                }
                if route.outputB != nil {
                    b.addLine(to: CGPoint(x: g.outputX, y: yb))
                } else {
                    // Join: climb back up to path A.
                    b.addLine(to: CGPoint(x: joinX - r, y: yb))
                    b.addQuadCurve(to: CGPoint(x: joinX, y: yb - r), control: CGPoint(x: joinX, y: yb))
                    b.addLine(to: CGPoint(x: joinX, y: ya))
                }
                ctx.stroke(b, with: .color(HX.flowLine), style: style)
            }
        }
    }

    @ViewBuilder
    private func endpoints(dsp: Int, g: Grid) -> some View {
        let route = state.tone.routing[dsp]
        Endpoint(kind: .input, label: route.inputA, feedsFromPath1: dsp == 1)
            .position(x: g.inputX, y: g.rowY(dsp, 0))
        Endpoint(kind: .output, label: route.outputA)
            .position(x: g.outputX, y: g.rowY(dsp, 0))
        if let inB = route.inputB {
            Endpoint(kind: .input, label: inB, feedsFromPath1: dsp == 1)
                .position(x: g.inputX, y: g.rowY(dsp, 1))
            bypassDot.position(x: g.inputX + 30, y: g.rowY(dsp, 1))
        }
        if let outB = route.outputB {
            Endpoint(kind: .output, label: outB)
                .position(x: g.outputX, y: g.rowY(dsp, 1))
            bypassDot.position(x: g.outputX - 30, y: g.rowY(dsp, 1))
        }
    }

    private var bypassDot: some View {
        Circle().fill(HX.bypassDot.opacity(0.85)).frame(width: 12, height: 12)
    }
}

struct Endpoint: View {
    enum Kind { case input, output }
    @Environment(EditorState.self) private var state
    let kind: Kind
    let label: String
    var feedsFromPath1 = false

    var body: some View {
        ZStack {
            Circle().fill(HX.well).frame(width: 30, height: 30)
            if label == "None" {
                AssetImage(image: state.assets.categoryIcon("FX_HX_Category_None.png"), scale: 2.4)
            } else {
                AssetImage(image: state.assets.categoryIcon(
                    kind == .input ? "icon-input-category.png" : "icon-output-category.png"), scale: 1.65)
            }
            Text(label)
                .font(HX.roboto(10))
                .foregroundStyle(HX.flowLine)
                .fixedSize()
                .offset(y: 22)
            if feedsFromPath1 {
                AssetImage(image: state.assets.bundleImage(16), scale: 2.2)
                    .offset(y: -24)
            }
        }
    }
}

struct BlockView: View {
    @Environment(EditorState.self) private var state
    let block: Block
    let selected: Bool

    var body: some View {
        let category = state.category(of: block)
        let ampCab = block.hasCab && category?.id == 11
        let color = category?.color ?? HX.text
        let short = ampCab ? "A+C" : (category?.shortName ?? "")
        let icon = ampCab ? "FX_HX_Category_Amp+Cab.png" : (category?.image ?? "")
        ZStack {
            RoundedRectangle(cornerRadius: 3)
                .fill(HX.rgb(0x161616))
                .frame(width: SignalFlowView.blockSize, height: SignalFlowView.blockSize)
                .overlay(RoundedRectangle(cornerRadius: 3).stroke(color, lineWidth: 1.5))
            AssetImage(image: state.assets.categoryIcon(icon), scale: 1.7)
            if selected {
                RoundedRectangle(cornerRadius: 4)
                    .stroke(Color.white.opacity(0.85), lineWidth: 2)
                    .frame(width: SignalFlowView.blockSize + 8, height: SignalFlowView.blockSize + 8)
            }
            Text(block.snapshotControlled ? "[\(short)]" : short)
                .font(HX.roboto(10))
                .foregroundStyle(color)
                .fixedSize()
                .offset(y: 22)
        }
        .opacity(block.enabled ? 1 : 0.45)
        .contentShape(Rectangle())
    }
}
