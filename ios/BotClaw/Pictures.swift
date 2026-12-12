import SwiftUI
import ImageIO

/// Workspace images, fetched from the Mac over the paired connection (never from the internet), scaled down
/// for the screen and kept in memory so scrolling a chat does not fetch them again.
@MainActor
final class PictureStore {
    static let shared = PictureStore()
    private let cache = NSCache<NSString, UIImage>()
    private var missing = Set<String>()

    static func isImage(_ path: String) -> Bool {
        ["png", "jpg", "jpeg", "gif", "webp"].contains((path as NSString).pathExtension.lowercased())
    }

    func cached(_ path: String) -> UIImage? { cache.object(forKey: path as NSString) }
    func isMissing(_ path: String) -> Bool { missing.contains(path) }

    func load(_ path: String, with model: AppModel) async -> UIImage? {
        if let image = cached(path) { return image }
        if missing.contains(path) { return nil }
        guard let data = await model.workspaceImageData(path) else { missing.insert(path); return nil }
        // Decode no larger than the screen needs: a photo can be far bigger than a phone shows.
        let image = await Task.detached(priority: .userInitiated) { Self.downsample(data, longSide: 1600) }.value
        guard let image else { missing.insert(path); return nil }
        cache.setObject(image, forKey: path as NSString)
        return image
    }

    nonisolated private static func downsample(_ data: Data, longSide: CGFloat) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: longSide]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
    }
}

/// Pictures in a conversation: what a Bot saved or downloaded, or photos you sent. Each keeps a fixed height
/// while it loads, so the chat does not jump, and opens large on a tap.
struct PictureStrip: View {
    let paths: [String]
    var trailing = false
    @State private var open: String?

    var body: some View {
        let single = paths.count == 1
        Group {
            if single {
                PictureTile(path: paths[0], height: 210, maxWidth: 270) { open = paths[0] }
            } else {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) { ForEach(paths, id: \.self) { path in PictureTile(path: path, height: 150, maxWidth: 210) { open = path } } }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: trailing ? .trailing : .leading)
        .fullScreenCover(item: Binding(get: { open.map(OpenPicture.init) }, set: { open = $0?.path })) { PictureViewer(path: $0.path) }
    }
    private struct OpenPicture: Identifiable { let path: String; var id: String { path } }
}

private struct PictureTile: View {
    @EnvironmentObject private var model: AppModel
    let path: String
    let height: CGFloat
    let maxWidth: CGFloat
    let tap: () -> Void
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        Group {
            if let image {
                let ratio = image.size.width / max(image.size.height, 1)
                Button(action: tap) {
                    Image(uiImage: image).resizable().scaledToFill()
                        .frame(width: min(maxWidth, max(90, height * ratio)), height: height).clipped()
                }
                .buttonStyle(.plain).accessibilityLabel("Picture \((path as NSString).lastPathComponent). Opens large.")
            } else if failed {
                VStack(spacing: 6) {
                    Image(systemName: "photo").font(.system(size: 20)).foregroundStyle(Theme.trim)
                    Text("No longer in the workspace").font(.tiny).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
                }
                .padding(10).frame(width: 150, height: height).background(Theme.surface)
            } else {
                ProgressView().frame(width: 150, height: height).background(Theme.surface)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .task(id: path) {
            image = await PictureStore.shared.load(path, with: model)
            failed = image == nil
        }
    }
}

/// One picture, large: pinch or double-tap to zoom, drag to move, the round button to close.
struct PictureViewer: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let path: String
    @State private var image: UIImage?
    @State private var scale: CGFloat = 1
    @State private var settled: CGFloat = 1
    @State private var offset = CGSize.zero
    @State private var settledOffset = CGSize.zero

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
                    .scaleEffect(scale).offset(offset)
                    .gesture(MagnifyGesture().onChanged { scale = max(1, min(6, settled * $0.magnification)) }
                        .onEnded { _ in settled = scale; if scale == 1 { withAnimation(.snappy) { offset = .zero; settledOffset = .zero } } })
                    .simultaneousGesture(DragGesture().onChanged { drag in
                        guard scale > 1 else { return }
                        offset = CGSize(width: settledOffset.width + drag.translation.width, height: settledOffset.height + drag.translation.height)
                    }.onEnded { _ in settledOffset = offset })
                    .onTapGesture(count: 2) {
                        withAnimation(.snappy) { if scale > 1 { scale = 1; settled = 1; offset = .zero; settledOffset = .zero } else { scale = 2.5; settled = 2.5 } }
                    }
                    .accessibilityLabel("Picture \((path as NSString).lastPathComponent)")
            } else {
                ProgressView().tint(.white)
            }
        }
        .overlay(alignment: .topLeading) {
            Button { dismiss() } label: {
                Image(systemName: "xmark").font(.system(size: 15, weight: .semibold)).foregroundStyle(.white)
                    .frame(width: 42, height: 42).background(.white.opacity(0.18), in: Circle())
            }
            .padding(.leading, 18).padding(.top, 8).accessibilityLabel("Close")
        }
        .overlay(alignment: .topTrailing) {
            // Save it or send it on, through the iPhone's own share sheet.
            if let image {
                ShareLink(item: Image(uiImage: image), preview: SharePreview((path as NSString).lastPathComponent, image: Image(uiImage: image))) {
                    Image(systemName: "square.and.arrow.up").font(.system(size: 15, weight: .semibold)).foregroundStyle(.white)
                        .frame(width: 42, height: 42).background(.white.opacity(0.18), in: Circle())
                }
                .padding(.trailing, 18).padding(.top, 8).accessibilityLabel("Share or save")
            }
        }
        .overlay(alignment: .bottom) {
            Text((path as NSString).lastPathComponent).font(.tiny).foregroundStyle(.white.opacity(0.7)).lineLimit(1).padding(.bottom, 10)
        }
        .task { image = await PictureStore.shared.load(path, with: model) }
        .statusBarHidden()
    }
}
