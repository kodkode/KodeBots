import SwiftUI

/// Everything a Bot has made, in one place: its Pages, the pictures and files it produced or sent, and the
/// links it shared. Newest first, grouped by when; pin what you come back to and it stays at the top.
struct LibraryView: View {
    @EnvironmentObject private var model: AppModel
    let botId: String
    @State private var entries: [LibraryEntry]?
    @State private var filter = Filter.all
    @State private var expanded: Set<String> = []
    @State private var picture: OpenPicture?
    @Environment(\.openURL) private var openURL

    private struct OpenPicture: Identifiable { let path: String; var id: String { path } }
    private enum Filter: String, CaseIterable, Identifiable {
        case all = "All", pages = "Pages", media = "Media", links = "Links", files = "Files", pinned = "Pinned"
        var id: String { rawValue }
        func holds(_ entry: LibraryEntry) -> Bool {
            switch self {
            case .all: true
            case .pages: entry.kind == "page"
            case .media: entry.kind == "image"
            case .links: entry.kind == "link"
            case .files: entry.kind == "file"
            case .pinned: entry.pinned
            }
        }
    }

    private var bot: Bot? { model.bots.first { $0.id == botId } }
    private var shown: [LibraryEntry] { (entries ?? []).filter(filter.holds) }
    /// Pinned first, then by when: today, this week, older.
    private var groups: [(title: String, entries: [LibraryEntry])] {
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: .now).timeIntervalSince1970 * 1000
        let week = today - 6 * 24 * 3600 * 1000
        let pinned = shown.filter(\.pinned), rest = filter == .pinned ? [] : shown.filter { !$0.pinned }
        return [("Pinned", pinned), ("Today", rest.filter { $0.ts >= today }), ("This week", rest.filter { $0.ts < today && $0.ts >= week }),
                ("Older", rest.filter { $0.ts < week })].filter { !$0.1.isEmpty }.map { (title: $0.0, entries: $0.1) }
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Filter.allCases) { choice in
                            Button { withAnimation(.snappy(duration: 0.15)) { filter = choice } } label: {
                                Text(choice.rawValue).font(.system(.subheadline, weight: .medium))
                                    .foregroundStyle(filter == choice ? Theme.onSolid : Theme.text)
                                    .padding(.horizontal, 15).padding(.vertical, 8)
                                    .background(filter == choice ? Theme.solid : Theme.surface, in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(filter == choice ? .isSelected : [])
                        }
                    }
                    .padding(.horizontal, 18)
                }
                .padding(.top, 6).padding(.bottom, 10)

                if entries == nil {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 70)
                } else if shown.isEmpty {
                    VStack(spacing: 8) {
                        Image(systemName: "square.stack").font(.system(size: 28)).foregroundStyle(Theme.trim)
                        Text(filter == .all ? "Nothing here yet" : "Nothing under \(filter.rawValue)").font(.system(.callout, weight: .medium)).foregroundStyle(Theme.text)
                        Text("Pages, pictures, files and links that \(bot?.name ?? "this Bot") makes are kept here.")
                            .font(.small).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity).padding(.top, 70).padding(.horizontal, 40)
                } else {
                    ForEach(groups, id: \.title) { group in
                        SectionLabel(group.title).padding(.horizontal, 22).padding(.top, 14).padding(.bottom, 4)
                        let open = expanded.contains(group.title) || group.entries.count <= 6
                        ForEach(open ? group.entries : Array(group.entries.prefix(5))) { entry in row(entry) }
                        if !open {
                            Button("Show \(group.entries.count - 5) more") { withAnimation(.snappy(duration: 0.2)) { _ = expanded.insert(group.title) } }
                                .font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.muted)
                                .padding(.horizontal, 22).padding(.vertical, 10)
                        }
                    }
                }
            }
            .padding(.bottom, 28)
        }
        .background(Theme.bg)
        .navigationTitle("Library")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .refreshable { await load() }
        .task { await load() }
        // Something new from the Bot while this is open shows up without pulling.
        .onChange(of: bot?.lastTs) { Task { await load() } }
        .onChange(of: bot?.running) { Task { await load() } }
        .fullScreenCover(item: $picture) { PictureViewer(path: $0.path) }
    }

    @ViewBuilder private func row(_ entry: LibraryEntry) -> some View {
        Group {
            switch entry.kind {
            case "page":
                NavigationLink(value: Route.page(bot: botId, id: entry.pageId ?? "")) { LibraryRow(entry: entry) }
            case "image":
                Button { if let path = entry.path { picture = OpenPicture(path: path) } } label: { LibraryRow(entry: entry) }
            case "link":
                Button { if let text = entry.url, let url = URL(string: text), ["http", "https"].contains(url.scheme ?? "") { openURL(url) } } label: { LibraryRow(entry: entry) }
            default:
                NavigationLink(value: Route.file(entry.path ?? "")) { LibraryRow(entry: entry) }
            }
        }
        .buttonStyle(RowButtonStyle())
        .contextMenu {
            Button(entry.pinned ? "Unpin" : "Pin", systemImage: entry.pinned ? "pin.slash" : "pin") { pin(entry) }
            if let url = entry.url { Button("Copy link", systemImage: "link") { UIPasteboard.general.string = url } }
        }
    }

    private func pin(_ entry: LibraryEntry) {
        // Shown at once; the Mac is told, and the list is read again in case it said no.
        if let at = entries?.firstIndex(where: { $0.key == entry.key }) { withAnimation(.snappy(duration: 0.2)) { entries?[at].pinned.toggle() } }
        Task {
            await model.call("PUT", "/bots/\(botId)/library/pin", ["key": entry.key, "pinned": !entry.pinned])
            await load()
        }
    }

    private func load() async {
        if let answer = await model.fetch("/bots/\(botId)/library", as: LibraryResponse.self) { entries = answer.entries.values }
        else if entries == nil { entries = [] }
    }
}

private struct LibraryRow: View {
    @EnvironmentObject private var model: AppModel
    let entry: LibraryEntry
    @State private var thumb: UIImage?

    private var symbol: String {
        switch entry.kind {
        case "page": "doc.text"
        case "link": "link"
        case "image": "photo"
        default: FileCard.symbol(for: entry.path ?? "")
        }
    }
    private var detail: String {
        let what: String
        switch entry.kind {
        case "page": what = entry.shared ? "Page · shared" : "Page"
        case "link": what = entry.url.flatMap { URL(string: $0)?.host }?.replacingOccurrences(of: "www.", with: "") ?? "Link"
        case "image": what = "Picture"
        default: what = FileCard.kind(of: entry.path ?? "") + (entry.size.map { " · " + ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) } ?? "")
        }
        return what + " · " + shortTime(entry.ts)
    }

    var body: some View {
        HStack(spacing: 14) {
            Group {
                if let thumb {
                    Image(uiImage: thumb).resizable().scaledToFill()
                } else {
                    Image(systemName: symbol).font(.system(size: 17, weight: .medium)).foregroundStyle(Theme.muted)
                        .frame(maxWidth: .infinity, maxHeight: .infinity).background(Theme.surface)
                }
            }
            .frame(width: 46, height: 46).clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            VStack(alignment: .leading, spacing: 3) {
                Text(entry.title).font(.system(.callout, weight: .medium)).foregroundStyle(Theme.text).lineLimit(1)
                Text(detail).font(.footnote).foregroundStyle(Theme.muted).lineLimit(1)
            }
            Spacer(minLength: 6)
            if entry.pinned { Image(systemName: "pin.fill").font(.system(size: 11)).foregroundStyle(Theme.trim).accessibilityLabel("Pinned") }
        }
        .padding(.horizontal, 22).padding(.vertical, 9)
        .contentShape(Rectangle())
        .task(id: entry.key) {
            if entry.kind == "image", let path = entry.path { thumb = await PictureStore.shared.load(path, with: model) }
        }
    }
}
