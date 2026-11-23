import SwiftUI
import ImageIO

/// Reads HX Edit's own resource folder (`HX Edit.app/Contents/Resources`, or a
/// copy of it bundled into the iPad app as `HXAssets/`). Nothing from it is
/// checked into this repo; see tools/import-hx-assets.sh.
public final class HXAssets {
    public let root: URL
    private var imb: [String: [CGImage]] = [:]
    private var files: [String: CGImage] = [:]

    public init(root: URL) {
        self.root = root
    }

    public static var bundled: HXAssets? {
        Bundle.main.url(forResource: "HXAssets", withExtension: nil).map(HXAssets.init)
    }

    /// `XGIM` bundles: "XGIM", u32 BE size, u32 BE count, then PNGs back to
    /// back, each preceded by a u32. Widgets refer to them 1-based.
    func bundleImage(_ index: Int, bundle: String = "main") -> CGImage? {
        if imb[bundle] == nil {
            imb[bundle] = Self.parseIMB(root.appendingPathComponent("\(bundle).imb"))
        }
        let images = imb[bundle] ?? []
        return images.indices.contains(index - 1) ? images[index - 1] : nil
    }

    /// One frame of a vertically stacked sprite (HX Edit stores button states
    /// one above the other).
    func sprite(_ index: Int, frame: Int, of frames: Int, bundle: String = "main") -> CGImage? {
        guard let image = bundleImage(index, bundle: bundle) else { return nil }
        let h = image.height / frames
        return image.cropping(to: CGRect(x: 0, y: h * frame, width: image.width, height: h))
    }

    func file(_ relativePath: String) -> CGImage? {
        if let cached = files[relativePath] { return cached }
        let url = root.appendingPathComponent(relativePath)
        guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
              let image = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return nil }
        files[relativePath] = image
        return image
    }

    func categoryIcon(_ name: String) -> CGImage? { file("icons_category/\(name)") }
    func modelIcon(_ name: String) -> CGImage? { file("icons_models/\(name)") }

    private static func parseIMB(_ url: URL) -> [CGImage] {
        guard let data = try? Data(contentsOf: url), data.starts(with: Array("XGIM".utf8)) else { return [] }
        let bytes = [UInt8](data)
        let png: [UInt8] = [0x89, 0x50, 0x4E, 0x47]
        let iend: [UInt8] = Array("IEND".utf8)
        var images: [CGImage] = []
        var pos = 12
        while let start = find(png, in: bytes, from: pos), let end = find(iend, in: bytes, from: start) {
            let slice = Data(bytes[start..<(end + 8)])
            if let src = CGImageSourceCreateWithData(slice as CFData, nil),
               let image = CGImageSourceCreateImageAtIndex(src, 0, nil) {
                images.append(image)
            }
            pos = end + 8
        }
        return images
    }

    private static func find(_ needle: [UInt8], in hay: [UInt8], from: Int) -> Int? {
        guard hay.count >= needle.count else { return nil }
        var i = from
        while i <= hay.count - needle.count {
            if hay[i] == needle[0] && Array(hay[i..<(i + needle.count)]) == needle { return i }
            i += 1
        }
        return nil
    }
}

/// Draws a CGImage at its point size (assets are 1x unless noted).
/// With `fit`, the image is scaled down to fit that box instead (model icons
/// come in assorted pedal shapes).
struct AssetImage: View {
    let image: CGImage?
    var scale: CGFloat = 1
    var fit: CGSize?

    var body: some View {
        if let image, let fit {
            Image(decorative: image, scale: 1)
                .resizable()
                .interpolation(.high)
                .aspectRatio(contentMode: .fit)
                .frame(width: fit.width, height: fit.height)
        } else if let image {
            Image(decorative: image, scale: scale)
                .interpolation(.high)
        } else {
            Color.clear.frame(width: 1, height: 1)
        }
    }
}
