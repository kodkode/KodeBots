import SwiftUI

/// A look at a Bot's computer: what its browser shows right now, and the workspace folder all the Bots work in.
/// Looking only. Taking control of the browser, teaching a task and wiping the workspace are done on the Mac.
struct ComputerView: View {
    @EnvironmentObject private var model: AppModel
    let botId: String
    @State private var shot: UIImage?

    private var bot: Bot? { model.bots.first { $0.id == botId } }
    private var status: BrowserStatus { model.extras[botId]?.browser ?? BrowserStatus() }
    /// Changes whenever the Bot does something, which is when its browser may show something new.
    private var pulse: String { "\(model.items[botId]?.last?.id ?? "")-\(bot?.running == true)-\(model.activity[botId] ?? "")" }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                DetailSection(title: "Browser") {
                    VStack(alignment: .leading, spacing: 10) {
                        if bot?.browser != true {
                            EmptyRow(symbol: "globe", text: "The browser is off for \(bot?.name ?? "this Bot"). Turn it on under Details.")
                        } else if status.headed {
                            EmptyRow(symbol: "macwindow", text: "The Bots' browser is open as a window on your Mac, for you to sign in or do a step yourself. Hand it back there when you are done.")
                        } else {
                            if status.open && status.url != "about:blank" && !status.url.isEmpty {
                                Text(status.url).font(.small).foregroundStyle(Theme.muted).lineLimit(2).textSelection(.enabled).padding(.leading, 6)
                            } else {
                                EmptyRow(symbol: "globe", text: "No page open yet.")
                            }
                            if let shot {
                                Image(uiImage: shot).resizable().scaledToFit()
                                    .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Theme.line))
                                    .accessibilityLabel("What \(bot?.name ?? "the Bot")'s browser shows")
                            }
                            Text("To take control of the browser or teach a task, use KodeBots on the Mac.").font(.tiny).foregroundStyle(Theme.faint).padding(.leading, 6)
                        }
                    }
                }
                DetailSection(title: "Files", note: "the workspace all Bots share") {
                    FolderList(path: ".")
                }
            }
            .padding(16).padding(.bottom, 24)
        }
        .background(Theme.bg)
        .navigationTitle("Computer")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .refreshable { await reload() }
        .task(id: pulse) { await reload() }
        // The Mac closes a page nobody has used for ten minutes, and a phone is not sent the Mac's browser events,
        // so while this screen is open it looks again every half minute.
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 30_000_000_000)
                if Task.isCancelled { return }
                if model.online { await reload() }
            }
        }
    }

    private func reload() async {
        await model.reloadDetails(botId)
        shot = status.hasShot && !status.headed ? await model.browserShot(botId) : nil
    }
}

/// One folder of the workspace: folders first, then files with their sizes.
struct FolderList: View {
    @EnvironmentObject private var model: AppModel
    let path: String
    @State private var listing: FileListing?

    var body: some View {
        Group {
            if let listing {
                if listing.entries.isEmpty {
                    EmptyRow(symbol: "folder", text: path == "." ? "Nothing here yet. Files your Bots save appear here." : "This folder is empty.")
                } else {
                    VStack(spacing: 0) {
                        ForEach(Array(listing.entries.enumerated()), id: \.element.id) { index, entry in
                            if index > 0 { Hairline() }
                            let full = path == "." ? entry.name : path + "/" + entry.name
                            NavigationLink(value: entry.dir ? Route.folder(full) : Route.file(full)) {
                                LinkRow(symbol: entry.dir ? "folder" : "doc", title: entry.name,
                                        detail: entry.dir ? "" : ByteCountFormatter.string(fromByteCount: Int64(entry.size), countStyle: .file))
                            }
                            .buttonStyle(RowButtonStyle())
                        }
                    }
                    .card(padding: 0)
                }
            } else {
                LoadingNote().frame(maxWidth: .infinity).padding(.top, 40)
            }
        }
        .task { listing = await model.fetch("/files?path=\(Self.query(path))", as: FileListing.self) }
    }

    static func query(_ path: String) -> String { path.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "." }
}

/// A folder further down, opened from the list above it.
struct FolderView: View {
    let path: String
    var body: some View {
        ScrollView { FolderList(path: path).padding(16).padding(.bottom, 24) }
            .background(Theme.bg)
            .navigationTitle(path.split(separator: "/").last.map(String.init) ?? "Files")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.bg, for: .navigationBar)
    }
}
