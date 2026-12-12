import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// KodeBots in the share sheet: send a photo, file, link or text from another app to one of your Bots, with a
/// note, without leaving the app you are in. It goes to the Mac the same way a message from the app does.
final class ShareViewController: UIViewController {
    private let model = ShareModel()

    override func viewDidLoad() {
        super.viewDidLoad()
        model.finish = { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) }
        model.cancel = { [weak self] in self?.extensionContext?.cancelRequest(withError: NSError(domain: "app.botclaw.ios.share", code: 0)) }
        let host = UIHostingController(rootView: ShareView(model: model))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
        let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
        Task { await model.read(items) }
    }
}

/// One thing being shared: a file (with its bytes) or a piece of text (words or a link).
struct SharedFile: Identifiable { let id = UUID(); let name: String; let data: Data; let image: UIImage? }

@MainActor
final class ShareModel: ObservableObject {
    enum Phase: Equatable { case reading, ready, sending, sent, failed(String) }
    @Published var phase = Phase.reading
    @Published var bots: [ShareKit.Entry] = []
    @Published var to = ""
    @Published var note = ""
    @Published var text = ""
    @Published var files: [SharedFile] = []
    @Published var skipped: [String] = []
    var finish: () -> Void = {}
    var cancel: () -> Void = {}
    private var kit = ShareKit.load()
    static let limit = 20_000_000   // the Mac takes files up to this size

    var paired: Bool { kit != nil }
    var nothing: Bool { files.isEmpty && text.isEmpty }

    func read(_ items: [NSExtensionItem]) async {
        bots = kit?.bots ?? []
        to = bots.first(where: \.primary)?.id ?? bots.first?.id ?? ""
        var words: [String] = []
        for item in items {
            for provider in item.attachments ?? [] {
                if files.count >= 10 { break }
                if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) || provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
                    || (provider.hasItemConformingToTypeIdentifier(UTType.data.identifier) && !provider.hasItemConformingToTypeIdentifier(UTType.url.identifier)
                        && !provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)) {
                    if let file = await Self.file(from: provider) {
                        if file.data.count > Self.limit { skipped.append("\(file.name) is larger than 20 MB") } else { files.append(file) }
                    }
                } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    if let url = await Self.item(provider, UTType.url) as? URL { words.append(url.absoluteString) }
                } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    if let s = await Self.item(provider, UTType.plainText) as? String { words.append(s) }
                }
            }
        }
        // A page shared from a browser often comes as its title plus its address: keep each once.
        var seen = Set<String>()
        text = String(words.filter { seen.insert($0).inserted }.joined(separator: "\n").prefix(20_000))
        phase = .ready
        await refreshBots()
    }

    /// The names kept on the phone may be old: ask the Mac, if it answers quickly.
    private func refreshBots() async {
        guard let kit else { return }
        struct State: Decodable { let bots: [Bot] }
        let client = Client(connection: kit.connection, token: kit.token)
        defer { client.invalidate() }
        guard let state = try? await client.send("GET", "/m/api/state", as: State.self) else { return }
        let now = state.bots.filter { !$0.hidden }.map { ShareKit.Entry(id: $0.id, name: $0.name, primary: $0.primary) }
        guard !now.isEmpty, phase == .ready else { return }
        bots = now
        if !now.contains(where: { $0.id == to }) { to = now.first(where: \.primary)?.id ?? now[0].id }
    }

    func send() async {
        guard let kit, !to.isEmpty, phase != .sending else { return }
        phase = .sending
        let client = Client(connection: kit.connection, token: kit.token)
        defer { client.invalidate() }
        do {
            var paths: [String] = []
            for file in files {
                let safe = file.name.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "file"
                let up = try await client.upload("POST", "/m/api/bots/\(to)/upload?name=\(safe)", data: file.data, as: Uploaded.self)
                paths.append(up.path)
            }
            let words = [note.trimmingCharacters(in: .whitespacesAndNewlines), text].filter { !$0.isEmpty }.joined(separator: "\n\n")
            _ = try await client.send("POST", "/m/api/bots/\(to)/messages", body: ["text": words, "files": paths])
            phase = .sent
            try? await Task.sleep(nanoseconds: 700_000_000)
            finish()
        } catch {
            phase = .failed(error.localizedDescription)
        }
    }

    private static func item(_ provider: NSItemProvider, _ type: UTType) async -> NSSecureCoding? {
        await withCheckedContinuation { c in
            provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { value, _ in c.resume(returning: value) }
        }
    }
    private static func file(from provider: NSItemProvider) async -> SharedFile? {
        let type = provider.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .image) == true }
            ?? provider.registeredTypeIdentifiers.first { $0 != UTType.fileURL.identifier } ?? UTType.data.identifier
        let loaded: (Data, String)? = await withCheckedContinuation { c in
            provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
                // The file is only there until this returns, so it is read here.
                guard let url, let data = try? Data(contentsOf: url, options: .mappedIfSafe) else { return c.resume(returning: nil) }
                c.resume(returning: (data, url.lastPathComponent))
            }
        }
        guard let (data, fileName) = loaded else {
            // Some apps hand over a picture as an object, not a file.
            guard let image = await item(provider, .image) as? UIImage, let jpeg = image.jpegData(compressionQuality: 0.9) else { return nil }
            return SharedFile(name: "Photo.jpg", data: jpeg, image: image.preparingThumbnail(of: CGSize(width: 160, height: 160)))
        }
        let name = provider.suggestedName.map { n in n.contains(".") ? n : n + "." + ((fileName as NSString).pathExtension) } ?? fileName
        let thumb = UTType(type)?.conforms(to: .image) == true ? UIImage(data: data)?.preparingThumbnail(of: CGSize(width: 160, height: 160)) : nil
        return SharedFile(name: name, data: data, image: thumb)
    }
}

struct ShareView: View {
    @ObservedObject var model: ShareModel
    @FocusState private var writing: Bool

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button("Cancel") { model.cancel() }.foregroundStyle(.secondary)
                Spacer()
                Text("KodeBots").font(.headline)
                Spacer()
                Button { Task { await model.send() } } label: { Text("Send").fontWeight(.semibold) }
                    .disabled(!canSend)
            }
            .padding(.horizontal, 18).padding(.vertical, 14)
            Divider()
            content
        }
        .background(Color(.systemGroupedBackground))
    }

    private var canSend: Bool { model.paired && !model.to.isEmpty && !model.nothing && (model.phase == .ready || isFailed) }
    private var isFailed: Bool { if case .failed = model.phase { return true }; return false }

    @ViewBuilder private var content: some View {
        if !model.paired {
            message("KodeBots is not paired with your Mac yet.", "Open KodeBots on this iPhone and pair it, then share again.")
        } else if model.phase == .reading {
            Spacer(); ProgressView(); Spacer()
        } else if model.phase == .sent {
            Spacer()
            Image(systemName: "checkmark.circle.fill").font(.system(size: 44)).foregroundStyle(.green)
            Text("Sent").font(.headline).padding(.top, 8)
            Spacer()
        } else if model.nothing {
            message("Nothing here can be sent to a Bot.", model.skipped.first ?? "KodeBots takes photos, files, links and text.")
        } else if model.bots.isEmpty {
            message("You have no Bots yet.", "Make one in KodeBots, then share again.")
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    HStack {
                        Text("To:").foregroundStyle(.secondary)
                        Picker("To", selection: $model.to) {
                            ForEach(model.bots) { Text($0.name.trimmingCharacters(in: .whitespaces)).tag($0.id) }
                        }
                        .pickerStyle(.menu).tint(.primary)
                        Spacer()
                    }
                    .padding(.horizontal, 14).padding(.vertical, 6)
                    .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))

                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(model.files) { file in
                            HStack(spacing: 10) {
                                if let image = file.image {
                                    Image(uiImage: image).resizable().scaledToFill().frame(width: 44, height: 44).clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                                } else {
                                    Image(systemName: "doc").font(.system(size: 20)).frame(width: 44, height: 44)
                                        .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                                }
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(file.name).font(.subheadline).lineLimit(1).truncationMode(.middle)
                                    Text(ByteCountFormatter.string(fromByteCount: Int64(file.data.count), countStyle: .file)).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer(minLength: 0)
                            }
                        }
                        if !model.text.isEmpty { Text(model.text).font(.subheadline).lineLimit(6).frame(maxWidth: .infinity, alignment: .leading) }
                        ForEach(model.skipped, id: \.self) { Text("Left out: \($0).").font(.caption).foregroundStyle(.orange) }
                    }
                    .padding(14)
                    .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))

                    TextField("Add a note", text: $model.note, axis: .vertical)
                        .lineLimit(2...6).focused($writing)
                        .padding(14)
                        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))

                    if case .failed(let why) = model.phase {
                        Text("\(why) Nothing was lost: try again, or open KodeBots and send it from there.").font(.footnote).foregroundStyle(.red)
                    }
                    if model.phase == .sending { HStack(spacing: 8) { ProgressView(); Text("Sending to your Mac…").font(.footnote).foregroundStyle(.secondary) } }
                }
                .padding(16)
            }
            .disabled(model.phase == .sending)
        }
    }

    private func message(_ title: String, _ detail: String) -> some View {
        VStack(spacing: 8) {
            Spacer()
            Text(title).font(.headline).multilineTextAlignment(.center)
            Text(detail).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
            Spacer()
        }
        .padding(28).frame(maxWidth: .infinity)
    }
}
