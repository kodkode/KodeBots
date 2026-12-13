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
    @State private var noteCount = 0

    /// When the Mac says this Page last changed. A Bot may rewrite it while it is open.
    /// Makes the one call a button holds, after "Run" in its sheet. The Mac checks again that the Page still holds it.
    private func call(_ button: PageButtonSpec) async {
        struct Called: Decodable { let app: String; let tool: String; let result: String? }
        let done = await model.call("POST", "/pages/\(pageId)/call", ["connector": button.connector, "tool": button.tool, "arguments": button.argumentsObject], as: Called.self, detailsOf: botId)
        pressing = nil
        // A refusal may mean the Bot rewrote the Page meanwhile: show what it holds now.
        guard let done else { await load(); return }
        Haptics.done()
        let answer = (done.result ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        note("Done: \(done.app) · \(done.tool)." + (answer.isEmpty ? "" : " It answered: \(answer.prefix(300))"))
    }

    /// Shows what a button did, over the bottom of the Page so that no button moves under a finger, for a few
    /// seconds. A newer note is not cleared by an older one's timer.
    private func note(_ text: String) {
        noteCount += 1
        let mine = noteCount
        withAnimation { started = text }
        Task {
            try? await Task.sleep(for: .seconds(8))
            if mine == noteCount { withAnimation { started = nil } }
        }
    }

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
                    MarkdownText(page.content, filters: true, onButton: { pressing = $0 }).foregroundStyle(Theme.text).textSelection(.enabled)
                } else {
                    Text("Loading…").font(.reading).foregroundStyle(Theme.muted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(18).padding(.bottom, started == nil ? 24 : 120)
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
        .overlay(alignment: .bottom) {
            if let started, !editing {
                Label(started, systemImage: "checkmark.circle").font(.small).foregroundStyle(Theme.text).lineLimit(4)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 14).padding(.vertical, 11)
                    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .padding(.horizontal, 14).padding(.bottom, 10)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .onTapGesture { withAnimation { self.started = nil } }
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
        .sheet(item: Binding(get: { pressing?.isCall == true ? pressing : nil }, set: { if $0 == nil { pressing = nil } })) { button in
            PageCallSheet(button: button, botName: botName) { await call(button) }
        }
        .alert("Run routine “\(pressing?.routine ?? "")” on \(botName)?", isPresented: Binding(get: { pressing != nil && pressing?.isCall == false }, set: { if !$0 { pressing = nil } }), presenting: pressing) { button in
            Button("Run") {
                Task {
                    struct Started: Decodable { let started: String }
                    guard let done = await model.call("POST", "/pages/\(pageId)/button", ["routine": button.routine], as: Started.self, detailsOf: botId) else { return }
                    Haptics.done()
                    note("Started “\(done.started)”. What it finds will show in \(botName)'s chat.")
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

/// The question a Page button asks before one call in a connected app. It shows the app, the tool and every
/// argument, taken from the button's own block: the label is the Bot's wording and may say something else.
struct PageCallSheet: View {
    @Environment(\.dismiss) private var dismiss
    let button: PageButtonSpec
    let botName: String
    let run: () async -> Void
    @State private var running = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text("This button makes one call in a connected app, as \(botName). Nothing else runs.")
                        .font(.callout).foregroundStyle(Theme.muted)
                    fact("App", button.connector)
                    fact("Does", button.tool, mono: true)
                    VStack(alignment: .leading, spacing: 6) {
                        Text("With").font(.small).foregroundStyle(Theme.muted)
                        Text(button.arguments).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading).padding(12)
                            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }
                    HStack(spacing: 10) {
                        Button(running ? "Running…" : "Run") { running = true; Task { await run() } }
                            .buttonStyle(PillButtonStyle(kind: .primary)).disabled(running)
                        Button("Cancel") { dismiss() }.buttonStyle(PillButtonStyle(kind: .outlined)).disabled(running)
                    }
                }
                .padding(20)
            }
            .scrollIndicators(.visible)
            .navigationTitle("Call \(button.connector)?").navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents([.large]).interactiveDismissDisabled(running)
    }

    private func fact(_ name: String, _ value: String, mono: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(name).font(.small).foregroundStyle(Theme.muted)
            Text(value).font(mono ? .system(.callout, design: .monospaced) : .system(.callout, weight: .semibold)).textSelection(.enabled)
        }
    }
}
