import SwiftUI

/// A Page: a document a Bot wrote for you. Read it, edit it (the Bot reads your edits before updating), or delete it.
struct PageView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let botId: String
    let pageId: String
    @State private var page: Page?
    @State private var editing = false
    @State private var title = ""
    @State private var content = ""
    @State private var confirmDelete = false
    @State private var confirmShare = false
    @State private var sharing: SharedText?
    /// A button on the Page that was pressed and waits for "Run".
    @State private var pressing: PageButtonSpec?
    @State private var started: String?

    /// When the Mac says this Page last changed. A Bot may rewrite it while it is open.
    private var updated: Double? { model.extras[botId]?.pages.first { $0.id == pageId }?.updated }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if editing {
                    TextField("Page title", text: $title).font(.system(.title3, weight: .semibold)).fieldBox()
                    TextEditor(text: $content).font(.system(.callout, design: .monospaced)).scrollContentBackground(.hidden)
                        .frame(minHeight: 420).padding(8)
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                } else if let page {
                    // A Page that opens with its own "# Title" already shows it.
                    if page.content.range(of: #"^\s*# "#, options: .regularExpression) == nil {
                        Text(page.title).font(.system(.title2, weight: .semibold)).foregroundStyle(Theme.text)
                    }
                    if let started {
                        Label(started, systemImage: "checkmark.circle").font(.small).foregroundStyle(Theme.muted)
                    }
                    MarkdownText(page.content, filters: true, onButton: { pressing = $0 }).foregroundStyle(Theme.text).textSelection(.enabled)
                } else {
                    Text("Loading…").font(.reading).foregroundStyle(Theme.muted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(18).padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.bg)
        .navigationTitle(editing ? "Edit Page" : "Page")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .toolbar {
            if editing {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { editing = false } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        Task {
                            await model.call("PUT", "/pages/\(pageId)", ["title": title.trimmingCharacters(in: .whitespaces), "content": content], detailsOf: botId)
                            await load(); editing = false
                        }
                    }
                    .fontWeight(.semibold).disabled(title.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            } else if page != nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("Edit", systemImage: "pencil") { title = page?.title ?? ""; content = page?.content ?? ""; editing = true }
                        if page?.shared == true {
                            if let url = page?.shareUrl, !url.isEmpty {
                                Button("Share link…", systemImage: "square.and.arrow.up") { sharing = SharedText(text: url) }
                                Button("Copy link", systemImage: "link") { UIPasteboard.general.string = url }
                            }
                            Button("Stop sharing", systemImage: "xmark.circle", role: .destructive) {
                                Task { await model.call("DELETE", "/pages/\(pageId)/share", detailsOf: botId); await load() }
                            }
                        } else {
                            Button("Share by link…", systemImage: "link") { confirmShare = true }
                        }
                        Button("Delete Page…", systemImage: "trash", role: .destructive) { confirmDelete = true }
                    } label: { Image(systemName: "ellipsis") }
                        .accessibilityLabel("More")
                }
            }
        }
        .navigationBarBackButtonHidden(editing)
        .task { await load() }
        // Follow the Bot's rewrites, unless you are in the middle of editing.
        .onChange(of: updated) { if !editing, let updated, updated != page?.updated { Task { await load() } } }
        .alert("Share “\(page?.title ?? "")” by link?", isPresented: $confirmShare) {
            Button("Share") {
                Task {
                    guard await Auth.confirm("Confirm sharing this Page by link.") else { return }
                    struct Made: Decodable { let shareUrl: String }
                    if let made = await model.call("POST", "/pages/\(pageId)/share", [:], as: Made.self, detailsOf: botId) { await load(); sharing = SharedText(text: made.shareUrl) }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { Text("Anyone with the link can read this Page, including later edits, until you stop sharing it. It goes through your Mac's Cloudflare tunnel.") }
        .sheet(item: $sharing) { ActivityView(items: [$0.text]).presentationDetents([.medium]) }
        .alert("Run routine “\(pressing?.routine ?? "")” on \(botName)?", isPresented: Binding(get: { pressing != nil }, set: { if !$0 { pressing = nil } }), presenting: pressing) { button in
            Button("Run") {
                Task {
                    struct Started: Decodable { let started: String }
                    guard let done = await model.call("POST", "/pages/\(pageId)/button", ["routine": button.routine], as: Started.self, detailsOf: botId) else { return }
                    Haptics.done()
                    withAnimation { started = "Started “\(done.started)”. What it finds will show in \(botName)'s chat." }
                    try? await Task.sleep(for: .seconds(6))
                    withAnimation { started = nil }
                }
            }
            Button("Cancel", role: .cancel) {}
        }
        .alert("Delete the Page “\(page?.title ?? "")”?", isPresented: $confirmDelete) {
            Button("Delete Page", role: .destructive) { Task { await model.call("DELETE", "/pages/\(pageId)", detailsOf: botId); dismiss() } }
            Button("Cancel", role: .cancel) {}
        }
    }

    private var botName: String { model.bots.first { $0.id == botId }?.name.trimmingCharacters(in: .whitespaces) ?? "this Bot" }

    private func load() async {
        if let fresh = await model.fetch("/pages/\(pageId)", as: Page.self) { page = fresh }
    }
}
