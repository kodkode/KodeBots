import SwiftUI

/// A Page: a document a Bot wrote for you. Read it, edit it (the Bot reads your edits before updating), or delete it.
struct PageView: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var nav: Nav
    @Environment(\.dismiss) private var dismiss
    let botId: String
    let pageId: String
    @State private var page: Page?
    @State private var saving = false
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
    /// Live values: whether this Page's reader chose to read them ("ask" until they choose), what each shows now,
    /// and a count that lets a newer read win over an older one.
    @State private var liveChoice = "off"
    @State private var liveShown: [LiveShown]?
    @State private var liveSeq = 0
    private var lives: [LiveSpec] { LiveSpec.all(in: page?.content ?? "") }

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
        // The call may have changed what the Page's live values read: read them again, past the minute's cache.
        if liveChoice == "on" { await readLive(fresh: true) }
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
                    MarkdownText(page.content, filters: true, onButton: { pressing = $0 }, liveShown: liveShown).foregroundStyle(Theme.text).textSelection(.enabled)
                } else {
                    LoadingNote().frame(maxWidth: .infinity).padding(.top, 60)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(18).padding(.bottom, liveChoice == "ask" ? 190 : started == nil ? 24 : 120)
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
                            saving = true; defer { saving = false }
                            // Not saved: the Page stays open for editing, with everything you wrote.
                            guard await model.call("PUT", "/pages/\(pageId)", ["title": title.trimmingCharacters(in: .whitespaces), "content": content], detailsOf: botId) != nil else { return }
                            await load(); editing = false
                        }
                    }
                    .fontWeight(.semibold).disabled(saving || title.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            } else if page != nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("Edit", systemImage: "pencil") { title = page?.title ?? ""; content = page?.content ?? ""; editing = true }
                        if !lives.isEmpty, liveChoice != "ask" {
                            Button(liveChoice == "on" ? "Show saved values" : "Read live data", systemImage: liveChoice == "on" ? "pause.circle" : "dot.radiowaves.left.and.right") { chooseLive(liveChoice == "on" ? "off" : "on") }
                        }
                        Button("Earlier versions…", systemImage: "clock.arrow.circlepath") { nav.path.append(.pageVersions(bot: botId, page: pageId)) }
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
            if liveChoice == "ask", !editing, !lives.isEmpty {
                // Over the bottom of the Page, so nothing moves when the choice is made.
                VStack(alignment: .leading, spacing: 10) {
                    Text("This Page can show values read from your apps just now: \(liveNames). Until then it shows the values saved with it.")
                        .font(.small).foregroundStyle(Theme.text).lineLimit(4)
                    HStack(spacing: 10) {
                        Button("Allow live data") { chooseLive("on") }.buttonStyle(PillButtonStyle(kind: .primary))
                        Button("Keep snapshot") { chooseLive("off") }.buttonStyle(PillButtonStyle(kind: .outlined))
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading).padding(14)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .padding(.horizontal, 14).padding(.bottom, 10)
            } else if let started, !editing {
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
        } message: { Text("Its earlier versions go with it.") }
    }

    private var botName: String { model.bots.first { $0.id == botId }?.name.trimmingCharacters(in: .whitespaces) ?? "this Bot" }

    private func load() async {
        guard let fresh = await model.fetch("/pages/\(pageId)", as: Page.self) else { return }
        let before = LiveSpec.fingerprint(lives), had = page != nil
        page = fresh
        // A first look, or a Page rewritten to read something else: the choice is looked up (or asked) again.
        if !had || LiveSpec.fingerprint(lives) != before { settleLive() } else if liveChoice == "on" { await readLive() }
    }

    private var liveNames: String {
        var seen: [String] = []
        for v in lives { let name = "\(v.connector) · \(v.tool)"; if !seen.contains(where: { $0.caseInsensitiveCompare(name) == .orderedSame }) { seen.append(name) } }
        return seen.prefix(4).joined(separator: ", ") + (seen.count > 4 ? " and \(seen.count - 4) more" : "")
    }

    /// The choice made on this iPhone for this Page, kept only while the Page reads the same things.
    private func settleLive() {
        liveSeq += 1; liveShown = nil
        guard !lives.isEmpty else { liveChoice = "off"; return }
        let saved = (UserDefaults.standard.string(forKey: "kb-live:\(pageId)") ?? "").components(separatedBy: "\u{1}")
        liveChoice = saved.count == 2 && saved[0] == LiveSpec.fingerprint(lives) && (saved[1] == "on" || saved[1] == "off") ? saved[1] : "ask"
        if liveChoice == "on" { Task { await readLive() } }
    }

    private func chooseLive(_ choice: String) {
        UserDefaults.standard.set(LiveSpec.fingerprint(lives) + "\u{1}" + choice, forKey: "kb-live:\(pageId)")
        liveChoice = choice
        if choice == "on" { Task { await readLive() } } else { liveSeq += 1; liveShown = nil }
    }

    /// Reads the Page's live values on the Mac (server/live.ts): it reads only through tools this Bot is always
    /// allowed to use, and answers in the order of the Page's blocks with the Page's own stamp.
    private func readLive(fresh: Bool = false) async {
        guard let held = page, !lives.isEmpty else { return }
        struct Answer: Decodable { let updated: Double; let values: [LiveShown] }
        liveSeq += 1
        let mine = liveSeq, count = lives.count
        if liveShown == nil { liveShown = Array(repeating: LiveShown(reading: true), count: count) }
        var fresh = fresh
        for tries in 0...10 {
            let answer = await model.quietly("/pages/\(pageId)/live", ["fresh": fresh], as: Answer.self)
            guard mine == liveSeq else { return }
            guard let answer else { liveShown = Array(repeating: LiveShown(why: "failed"), count: count); return }
            // Read from a newer Page than the one on screen: show that Page first; its values are read after.
            if answer.updated != held.updated { liveShown = nil; await load(); return }
            // An app that has not answered yet: its row keeps reading and is asked for again; the others show now.
            let waiting = tries < 10 && answer.values.contains { $0.wait == true }
            liveShown = answer.values.map { $0.wait == true ? (waiting ? LiveShown(reading: true) : LiveShown(why: "failed")) : $0 }
            guard waiting else { return }
            fresh = false
            try? await Task.sleep(for: .milliseconds(600))
            guard mine == liveSeq else { return }
        }
    }
}

/// What a Page held before its last changes, newest first. The Mac keeps one each time the Page changes.
struct PageVersionsView: View {
    @EnvironmentObject private var model: AppModel
    let botId: String
    let pageId: String
    @State private var versions: [PageVersion]?
    @State private var failed = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if let versions, !versions.isEmpty {
                    VStack(spacing: 0) {
                        ForEach(Array(versions.enumerated()), id: \.element.id) { index, version in
                            if index > 0 { Hairline() }
                            NavigationLink(value: Route.pageVersion(bot: botId, page: pageId, id: version.id)) {
                                LinkRow(symbol: "clock", title: stampText(version.ts), detail: model.writer(version.by, bot: botId))
                            }
                            .buttonStyle(RowButtonStyle())
                        }
                    }
                    .card(padding: 0)
                } else if versions != nil {
                    EmptyRow(symbol: "clock", text: "No earlier versions yet. One is kept each time this Page changes.")
                } else if failed {
                    EmptyRow(symbol: "clock", text: "The earlier versions could not be loaded.")
                } else {
                    LoadingNote().frame(maxWidth: .infinity).padding(.top, 40)
                }
            }
            .padding(16).padding(.bottom, 24)
        }
        .background(Theme.bg)
        .navigationTitle("Earlier versions")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .refreshable { await load() }
        .task { await load() }
        // The Bot may write the Page again while this is open.
        .onChange(of: model.extras[botId]?.pages.first { $0.id == pageId }?.updated) { Task { await load() } }
    }

    private func load() async {
        let answer = await model.fetch("/pages/\(pageId)/versions", as: PageVersions.self)
        if let answer { versions = answer.versions.values }
        failed = answer == nil && !Task.isCancelled
    }
}

/// One earlier version, to read. Its buttons are only names and its live values the ones saved with it: what they
/// would do or read belongs to the Page as it is now.
struct PageVersionView: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var nav: Nav
    let botId: String
    let pageId: String
    let versionId: String
    @State private var version: PageVersion?
    @State private var failed = false
    @State private var restoring = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let version {
                    let who = model.writer(version.by, bot: botId)
                    Text(stampText(version.ts) + (who.isEmpty ? "" : " · " + who)).font(.tiny).foregroundStyle(Theme.muted)
                    if version.content.range(of: #"^\s*# "#, options: .regularExpression) == nil {
                        Text(version.title).font(.system(.title2, weight: .semibold)).foregroundStyle(Theme.text)
                            .modifier(Reading(direction: version.title.readingDirection, fill: true))
                    }
                    MarkdownText(version.content, filters: true).foregroundStyle(Theme.text).textSelection(.enabled)
                } else if failed {
                    Text("This version could not be loaded. It may no longer be kept.").font(.reading).foregroundStyle(Theme.muted)
                } else {
                    LoadingNote().frame(maxWidth: .infinity).padding(.top, 60)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(18).padding(.bottom, 24)
        }
        .background(Theme.bg)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if version != nil {
                Button(restoring ? "Restoring…" : "Restore this version") { restore() }
                    .buttonStyle(PillButtonStyle(kind: .primary, wide: true)).disabled(restoring)
                    .padding(.horizontal, 24).padding(.top, 10).padding(.bottom, 12).background(Theme.bg)
            }
        }
        .navigationTitle("Earlier version")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .task {
            guard version == nil else { return }
            version = await model.fetch("/pages/\(pageId)/versions/\(versionId)", as: PageVersion.self)
            failed = version == nil && !Task.isCancelled
        }
    }

    private func restore() {
        restoring = true
        Task {
            defer { restoring = false }
            guard await model.call("POST", "/pages/\(pageId)/versions/\(versionId)/restore", detailsOf: botId, lost: "Not restored") != nil else { return }
            model.confirm("Version restored")
            // Back to the Page, which now shows it, unless you have already gone elsewhere.
            if nav.path.last == .pageVersion(bot: botId, page: pageId, id: versionId) {
                nav.path.removeLast(nav.path.dropLast().last == .pageVersions(bot: botId, page: pageId) ? 2 : 1)
            }
        }
    }
}

extension AppModel {
    /// Who wrote a version of a Page, as it is shown: "You", the Bot's name, or nothing when that was not kept.
    func writer(_ by: String, bot botId: String) -> String {
        by == "you" ? "You" : by == "bot" ? bots.first { $0.id == botId }?.name ?? "The Bot" : ""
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
