import SwiftUI
import PDFKit
import QuickLook

/// One file of the workspace. Text is shown as text: the Mac sends at most the first 100,000 bytes of it. Pictures
/// show as pictures. Anything else (a PDF, a spreadsheet, a recording) is copied to this iPhone and shown by the
/// iPhone's own viewer. Every file can be shared: saved to Files, sent by AirDrop, opened in another app.
struct FileView: View {
    @EnvironmentObject private var model: AppModel
    let path: String
    @State private var file: FileListing?
    @State private var failed = false
    @StateObject private var copy = FileCopy()
    @State private var sharing: SharedFile?
    private struct SharedFile: Identifiable { let url: URL; var id: URL { url } }

    /// Uploads are stored as "uploads/<id>-<name>"; show the name.
    static func shortName(_ path: String) -> String {
        (path.split(separator: "/").last.map(String.init) ?? path).replacingOccurrences(of: #"^[a-z0-9]+-"#, with: "", options: .regularExpression)
    }
    /// A file's real name, whether it was sent from here or made by a Bot.
    static func name(_ path: String) -> String {
        path.hasPrefix("uploads/") ? shortName(path) : path.split(separator: "/").last.map(String.init) ?? "File"
    }

    private var name: String { Self.name(path) }
    /// Not text and not a picture: it needs the whole file, and the iPhone's viewer.
    private var foreign: Bool { file.map { $0.binary && !$0.image } ?? false }

    var body: some View {
        Group {
            if foreign, case .here(let url) = copy.state, let pdf = Self.pdf(url) {
                PDFPages(document: pdf).ignoresSafeArea(edges: .bottom)
            } else if foreign, case .here(let url) = copy.state, QLPreviewController.canPreview(url as NSURL) {
                QuickLook(url: url).ignoresSafeArea(edges: .bottom)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        if let file {
                            if foreign { fetched(file) } else { shown(file) }
                        } else if failed {
                            Text("This file could not be opened. It may have been moved or deleted.").font(.reading).foregroundStyle(Theme.muted)
                        } else {
                            LoadingNote().frame(maxWidth: .infinity).padding(.top, 40)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading).padding(18).padding(.bottom, 24)
                }
            }
        }
        .background(Theme.bg)
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .toolbar {
            // One too large for this iPhone cannot be shared from it either, and its place says so.
            if let file, copy.state != .failed(Client.tooLarge) || !foreign {
                ToolbarItem(placement: .topBarTrailing) {
                    if case .coming = copy.state {
                        ProgressView().accessibilityLabel("Getting the file")
                    } else {
                        Button { share(file) } label: { Image(systemName: "square.and.arrow.up") }.accessibilityLabel("Share")
                    }
                }
            }
        }
        .sheet(item: $sharing) { ActivityView(items: [$0.url]).presentationDetents([.medium, .large]) }
        .task {
            if file == nil {
                file = await model.fetch("/files?path=\(FolderList.query(path))", as: FileListing.self)
                failed = file == nil && !Task.isCancelled
            }
            if foreign, let file { open(file) }
        }
        .onDisappear { copy.leave() }
    }

    @ViewBuilder private func shown(_ file: FileListing) -> some View {
        Text(Self.size(file.size) + (file.truncated && !file.binary ? " · showing the beginning" : "")).font(.tiny).foregroundStyle(Theme.muted)
        if file.image {
            PictureStrip(paths: [path])
        } else if file.content.isEmpty {
            Text("The file is empty.").font(.reading).foregroundStyle(Theme.muted)
        } else {
            Text(file.content).font(.mono).foregroundStyle(Theme.text).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// Where a file that has to be fetched whole shows how that is going, or why it is not here.
    private func fetched(_ file: FileListing) -> some View {
        VStack(spacing: 14) {
            Image(systemName: FileCard.symbol(for: path)).font(.system(size: 26, weight: .medium)).foregroundStyle(Theme.muted)
                .frame(width: 72, height: 72).background(Theme.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                .accessibilityHidden(true)
            VStack(spacing: 4) {
                Text(name).font(.system(.callout, weight: .medium)).foregroundStyle(Theme.text).multilineTextAlignment(.center)
                Text("\(FileCard.kind(of: path)) · \(Self.size(file.size))").font(.tiny).foregroundStyle(Theme.muted)
            }
            switch copy.state {
            case .coming(let got):
                ProgressView(value: min(got, file.size), total: max(file.size, 1)).tint(Theme.text).frame(maxWidth: 220)
                    .accessibilityLabel("Loading")
                Text("\(Self.size(min(got, file.size))) of \(Self.size(file.size))").font(.tiny).foregroundStyle(Theme.muted).monospacedDigit()
                Button("Cancel") { copy.cancel() }.buttonStyle(PillButtonStyle())
            case .none:
                Button("Open") { open(file) }.buttonStyle(PillButtonStyle(kind: .primary))
            case .failed(let why):
                Text(why).font(.small).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
                if why != Client.tooLarge { Button("Try again") { open(file) }.buttonStyle(PillButtonStyle()) }
            case .here:
                Text("This iPhone has no viewer for this kind of file. Share it to open it in another app.")
                    .font(.small).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
                Button("Share") { share(file) }.buttonStyle(PillButtonStyle(kind: .primary))
            }
        }
        .frame(maxWidth: .infinity).padding(.top, 60).padding(.horizontal, 12)
    }

    private func open(_ file: FileListing) { copy.get(path, size: file.size, with: model) }

    private func share(_ file: FileListing) {
        copy.get(path, size: file.size, with: model) { url, problem in
            if let url { copy.shared = true; sharing = SharedFile(url: url) }
            // A file that needs its viewer says what went wrong in its own place.
            else if let problem, !foreign { model.error = problem }
        }
    }

    /// The file as a PDF, unless it is something else or is locked: the iPhone's viewer can ask for a password.
    private static func pdf(_ url: URL) -> PDFDocument? {
        guard url.pathExtension.lowercased() == "pdf", let pdf = PDFDocument(url: url), !pdf.isLocked, pdf.pageCount > 0 else { return nil }
        return pdf
    }

    private static func size(_ bytes: Double) -> String { ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file) }
}

/// A file of the workspace, copied to this iPhone to be opened or shared under its own name. Each copy has a folder
/// of its own, which goes when its screen closes, or, once shared, the next time the app starts: another app may
/// still be reading it.
@MainActor
final class FileCopy: ObservableObject {
    enum State: Equatable { case none, coming(Double), here(URL), failed(String) }
    @Published private(set) var state = State.none
    /// It was handed to another app, so it outlives this screen.
    var shared = false
    /// What the Mac sends at most. The Mac has the last word; this only saves asking for what it would refuse.
    static let limit = 100.0 * 1024 * 1024
    private var task: Task<Void, Never>?
    private var folder: URL?

    private nonisolated static var root: URL { FileManager.default.temporaryDirectory.appendingPathComponent("Opened", isDirectory: true) }

    /// Fetches the file unless it is here already, then says where it is, or what went wrong.
    func get(_ path: String, size: Double, with model: AppModel, then done: @escaping (URL?, String?) -> Void = { _, _ in }) {
        if case .here(let url) = state, FileManager.default.fileExists(atPath: url.path) { done(url, nil); return }
        if case .coming = state { return }
        guard size <= Self.limit else { state = .failed(Client.tooLarge); done(nil, Client.tooLarge); return }
        let folder = Self.root.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let place = folder.appendingPathComponent(FileView.name(path))
        self.folder = folder
        state = .coming(0)
        task = Task {
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try await model.download(path, to: place) { got in
                    Task { @MainActor in if self.folder == folder, case .coming = self.state { self.state = .coming(Double(got)) } }
                }
                // Cancelled just as it finished: whoever cancelled has already moved on.
                guard self.folder == folder, !Task.isCancelled else { Self.remove(folder); return }
                state = .here(place)
                done(place, nil)
            } catch {
                Self.remove(folder)
                guard self.folder == folder else { return }
                self.folder = nil
                if error is CancellationError { state = .none; return }
                state = .failed(error.localizedDescription)
                done(nil, error.localizedDescription)
            }
        }
    }

    func cancel() {
        guard case .coming = state else { return }
        task?.cancel()
        if let folder { Self.remove(folder) }
        folder = nil
        state = .none
    }

    /// The screen closed: stop what is still coming, and take the copy away unless another app was given it.
    func leave() {
        cancel()
        guard !shared, let folder else { return }
        Self.remove(folder)
        self.folder = nil
        state = .none
    }

    private nonisolated static func remove(_ folder: URL) { try? FileManager.default.removeItem(at: folder) }

    /// Clears out copies made before this moment: at the start of the app, and when the phone is unpaired.
    nonisolated static func sweep(before moment: Date) {
        Task.detached(priority: .utility) {
            for one in (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.creationDateKey])) ?? [] {
                let made = (try? one.resourceValues(forKeys: [.creationDateKey]))?.creationDate ?? .distantPast
                if made < moment { remove(one) }
            }
        }
    }
}

/// A PDF, page under page. Drawn by the app itself: inside another screen, the iPhone's viewer left PDFs black.
private struct PDFPages: UIViewRepresentable {
    let document: PDFDocument

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.backgroundColor = UIColor(Theme.bg)
        view.autoScales = true
        view.document = document
        return view
    }
    // The document is read again whenever the screen is drawn again; the same file keeps its place and zoom.
    func updateUIView(_ view: PDFView, context: Context) {
        if view.document?.documentURL != document.documentURL { view.document = document }
    }
}

/// The iPhone's own viewer for documents, recordings and videos, inside the app's screen.
private struct QuickLook: UIViewControllerRepresentable {
    let url: URL

    func makeCoordinator() -> Coordinator { Coordinator(url: url) }
    func makeUIViewController(context: Context) -> QLPreviewController {
        let viewer = QLPreviewController()
        viewer.dataSource = context.coordinator
        return viewer
    }
    func updateUIViewController(_ viewer: QLPreviewController, context: Context) {
        guard context.coordinator.url != url else { return }
        context.coordinator.url = url
        viewer.reloadData()
    }

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        var url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { url as NSURL }
    }
}
