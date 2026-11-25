import SwiftUI

private let toolLabels: [String: String] = [
    "shell": "Ran a command", "read_file": "Read a file", "write_file": "Wrote a file", "list_dir": "Looked in a folder",
    "remember": "Saved to memory", "save_skill": "Saved a skill", "list_skills": "Listed skills", "read_skill": "Loaded a skill",
    "create_routine": "Created a routine", "browser_open": "Opened a page", "browser_read": "Read the page", "browser_click": "Clicked",
    "browser_type": "Typed", "browser_sign_in": "Signed in", "browser_key": "Pressed a key", "browser_back": "Went back",
    "connector_list_tools": "Checked a connector", "connector_call": "Used a connector", "message_bot": "Messaged a Bot",
    "page_save": "Wrote a Page", "page_read": "Read a Page",
]
private let decided: [String: String] = ["once": "Allowed", "always": "Always allowed", "deny": "Denied", "expired": "Expired", "stopped": "Stopped", "auto": "Auto-approved"]

/// "Today 8:00 AM", "Yesterday 2:24 PM", "Tuesday 8:57 PM", then "12 Nov, 9:00 AM".
func stampText(_ ts: Double) -> String {
    let date = Date(timeIntervalSince1970: ts / 1000), calendar = Calendar.current
    let time = date.formatted(date: .omitted, time: .shortened)
    if calendar.isDateInToday(date) { return "Today \(time)" }
    if calendar.isDateInYesterday(date) { return "Yesterday \(time)" }
    let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: .now)).day ?? 99
    if days < 7 { return "\(date.formatted(.dateTime.weekday(.wide))) \(time)" }
    return "\(date.formatted(.dateTime.day().month(.abbreviated))), \(time)"
}

struct ChatView: View {
    @EnvironmentObject private var model: AppModel
    let botId: String
    @State private var draft = ""
    @State private var typing = false
    @State private var confirmNewChat = false
    @State private var loadingEarlier = false
    @State private var overflows = false
    @StateObject private var dialogs = BotDialogs()
    @EnvironmentObject private var nav: Nav

    private var bot: Bot? { model.bots.first { $0.id == botId } }
    private var items: [ChatItem] { model.items[botId] ?? [] }
    private var waitingOnCard: Bool { items.contains { $0.kind == "approval" && $0.status == "pending" } }

    private enum Row: Identifiable {
        case stamp(Double), item(ChatItem)
        var id: String { switch self { case .stamp(let ts): "stamp-\(ts)"; case .item(let item): item.id } }
    }
    /// The conversation with a time stamp wherever more than half an hour passed, as on the Mac.
    private var rows: [Row] {
        var out: [Row] = [], last = 0.0
        for item in items {
            if item.ts - last > 30 * 60 * 1000 { out.append(.stamp(item.ts)) }
            last = item.ts
            out.append(.item(item))
        }
        return out
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 8) {
                        if model.more[botId] == true {
                            Button {
                                loadingEarlier = true
                                Task { await model.loadEarlier(botId); loadingEarlier = false }
                            } label: { Text(loadingEarlier ? "Loading…" : "Load earlier messages") }
                                .buttonStyle(PillButtonStyle(kind: .quiet)).disabled(loadingEarlier)
                                .frame(maxWidth: .infinity).padding(.bottom, 6)
                        }
                        if items.isEmpty, let bot {
                            VStack(spacing: 10) {
                                AvatarView(color: bot.color, shape: bot.shape, size: 72)
                                Text(bot.name).font(.system(.title3, weight: .semibold)).foregroundStyle(Theme.text)
                                Text("Give \(bot.name) one job: what you want back, where to look, and when to check with you.")
                                    .font(.reading).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
                            }
                            .frame(maxWidth: .infinity).padding(.top, 90).padding(.horizontal, 30)
                        }
                        ForEach(rows) { row in
                            switch row {
                            case .stamp(let ts):
                                Text(stampText(ts)).font(.tiny).foregroundStyle(Theme.muted)
                                    .frame(maxWidth: .infinity).padding(.top, 10).padding(.bottom, 2)
                            case .item(let item):
                                ItemRow(item: item, bot: bot).id(item.id)
                            }
                        }
                        if let text = model.streaming[botId], !text.isEmpty {
                            Bubble(mine: false) { MarkdownText(text) }
                        } else if bot?.running == true, !waitingOnCard, let bot {
                            HStack(spacing: 8) {
                                AvatarView(color: bot.color, shape: bot.shape, size: 22)
                                Text(model.activity[botId] ?? "Working").font(.small).foregroundStyle(Theme.muted)
                            }
                            .padding(.leading, 4).padding(.top, 2)
                        }
                        if let bot, bot.queued > 0 {
                            Text("\(bot.queued) message\(bot.queued == 1 ? "" : "s") waiting for \(bot.name) to finish")
                                .font(.tiny).foregroundStyle(Theme.muted).frame(maxWidth: .infinity)
                        }
                        Color.clear.frame(height: 1).id("end")
                    }
                    .padding(.horizontal, 14).padding(.vertical, 10)
                }
                .scrollDismissesKeyboard(.interactively)
                // Scrolling to the end is only asked for once the conversation is taller than the screen. Asked of a
                // short one, iOS keeps the request and pushes the whole conversation down when an alert next opens.
                .onScrollGeometryChange(for: Bool.self) { g in g.contentSize.height > g.containerSize.height - g.contentInsets.top - g.contentInsets.bottom } action: { _, now in
                    overflows = now
                    if now { proxy.scrollTo("end", anchor: .bottom) }
                }
                .onChange(of: items.last?.id) { if overflows { withAnimation { proxy.scrollTo("end", anchor: .bottom) } } }
                .onChange(of: model.streaming[botId]) { if overflows { proxy.scrollTo("end", anchor: .bottom) } }
                // Keep the latest message in view when the keyboard comes up.
                .onChange(of: typing) {
                    guard typing else { return }
                    Task { try? await Task.sleep(for: .milliseconds(300)); if overflows { withAnimation { proxy.scrollTo("end", anchor: .bottom) } } }
                }
                .task { await model.open(botId) }
            }
            Composer(placeholder: "Ask \(bot?.name ?? "")", draft: $draft, running: bot?.running == true,
                     send: { text in Task { await model.send(text, to: botId) } },
                     stop: { Task { await model.stop(botId) } },
                     focused: { typing = $0 })
        }
        .background(Theme.bg)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                if let bot {
                    // The name opens the Bot's details, as on the Mac.
                    NavigationLink(value: Route.details(botId)) {
                        HStack(spacing: 7) {
                            AvatarView(color: bot.color, shape: bot.shape, size: 22)
                            Text(bot.name).font(.system(.subheadline, weight: .semibold)).foregroundStyle(Theme.text).lineLimit(1)
                        }
                        .padding(.leading, 8).padding(.trailing, 13).padding(.vertical, 6)
                        .background(Theme.surface, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(bot.name), details")
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                if let bot {
                    Menu {
                        Button("New chat", systemImage: "square.and.pencil") { confirmNewChat = true }
                        NavigationLink(value: Route.details(botId)) { Label("Details", systemImage: "slider.horizontal.3") }
                        Divider()
                        BotMenuItems(bot: bot, dialogs: dialogs)
                    } label: { Image(systemName: "ellipsis") }
                        .accessibilityLabel("More")
                }
            }
        }
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .botDialogs(dialogs) { nav.home() }
        .alert("Start a new chat?", isPresented: $confirmNewChat) {
            Button("New chat") {
                Task {
                    // Starting over cannot be undone either, so it gets the same check as deleting.
                    guard await Auth.confirm("Confirm starting a new chat with \(bot?.name ?? "this Bot").") else { return }
                    await model.newChat(botId)
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { Text("\(bot?.name ?? "The Bot") keeps its memory but starts fresh, without this conversation in mind. What is written here stays.") }
    }
}

/// The message field: one rounded box with the send button inside its right end. The button turns into
/// Stop while the Bot works and nothing is typed.
struct Composer: View {
    let placeholder: String
    @Binding var draft: String
    let running: Bool
    let send: (String) -> Void
    let stop: () -> Void
    var focused: (Bool) -> Void = { _ in }
    @FocusState private var typing: Bool

    var body: some View {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        HStack(alignment: .bottom, spacing: 6) {
            TextField(placeholder, text: $draft, axis: .vertical)
                .lineLimit(1...6).focused($typing).font(.system(.callout)).foregroundStyle(Theme.text)
                .padding(.leading, 16).padding(.vertical, 12)
            Group {
                if running && text.isEmpty {
                    Button(action: stop) { RoundIcon(symbol: "stop.fill", kind: .solid, size: 34) }.accessibilityLabel("Stop")
                } else {
                    Button { draft = ""; send(text) } label: { RoundIcon(symbol: "arrow.up", kind: text.isEmpty ? .quiet : .solid, size: 34).opacity(text.isEmpty ? 0.35 : 1) }
                        .disabled(text.isEmpty).accessibilityLabel("Send")
                }
            }
            .frame(width: 44, height: 44)
        }
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 23, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 23, style: .continuous).strokeBorder(typing ? Theme.faint : Theme.line))
        .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 8)
        .background(Theme.bg)
        .onChange(of: typing) { focused(typing) }
    }
}

/// A message bubble: the Bot's on the left in a soft fill, yours on the right in the solid colour.
struct Bubble<Content: View>: View {
    let mine: Bool
    @ViewBuilder var content: Content
    var body: some View {
        content
            .font(.reading)
            .foregroundStyle(mine ? Theme.onBubbleUser : Theme.text)
            .padding(.horizontal, 13).padding(.vertical, 9)
            .background(mine ? Theme.bubbleUser : Theme.bubble, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
            .padding(mine ? .leading : .trailing, 44)
    }
}

struct ItemRow: View {
    @EnvironmentObject private var model: AppModel
    let item: ChatItem
    let bot: Bot?

    var body: some View {
        switch item.kind {
        case "user":
            if item.origin == "chat" || item.origin == nil {
                Bubble(mine: true) {
                    VStack(alignment: .leading, spacing: 2) {
                        if let via = item.via { Text("via \(via)").font(.caption2).opacity(0.6) }
                        Text(item.text ?? "")
                        ForEach(item.files, id: \.self) { FileChip(path: $0) }
                    }
                }
            } else {
                // Work that started without you: a routine, a webhook, or another Bot asking.
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.origin == "bot" ? "From \(item.from ?? "a Bot")" : "\(item.origin == "webhook" ? "Webhook" : "Routine") · \(item.routineName ?? "")")
                        .font(.tiny).foregroundStyle(Theme.muted)
                    Text(item.text ?? "").font(.reading).foregroundStyle(Theme.text)
                }
                .padding(.horizontal, 13).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading)
                .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.line, style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
            }
        case "assistant":
            Bubble(mine: false) { MarkdownText(item.text ?? "") }
        case "handoff":
            Bubble(mine: false) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(item.to.map { "Sent to \($0)" } ?? item.from.map { "Answer from \($0)" } ?? "Bot message").font(.caption2).foregroundStyle(Theme.muted)
                    Text(item.text ?? "")
                }
            }
        case "thinking":
            TraceRow(label: "Thought", detail: nil, failed: false, body: item.text, cut: false)
        case "tool":
            TraceRow(label: item.status == "running" ? "Working" : item.status == "error" ? "Did not finish" : (toolLabels[item.tool ?? ""] ?? item.tool ?? ""),
                     detail: item.summary, failed: item.status == "error", body: item.output, cut: item.outputTruncated)
        case "approval":
            if item.status == "pending" { ApprovalCard(item: item) } else {
                HStack(spacing: 5) {
                    Text(decided[item.status ?? ""] ?? item.status ?? "")
                        .foregroundStyle(item.status == "deny" || item.status == "expired" ? Theme.danger : Theme.text)
                    Text("· \(item.title ?? toolLabels[item.tool ?? ""]?.lowercased() ?? item.tool ?? "")").foregroundStyle(Theme.muted).lineLimit(1)
                }
                .font(.small).padding(.leading, 4)
            }
        case "secure_form":
            Text(item.status == "pending" ? "\(bot?.name ?? "The Bot") is asking you to sign in to \(item.site ?? "a site"). Answer that form in KodeBots on your Mac." : "Sign-in form \(item.status == "filled" ? "filled on the Mac" : "closed")")
                .font(.small).foregroundStyle(Theme.muted).padding(.leading, 4)
        case "divider":
            Text(item.text ?? "").font(.tiny).foregroundStyle(Theme.muted).frame(maxWidth: .infinity).multilineTextAlignment(.center).padding(.vertical, 4)
        case "error":
            Text(item.text ?? "").font(.reading).foregroundStyle(Theme.danger)
                .padding(.horizontal, 13).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading)
                .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.danger.opacity(0.55)))
        default:
            EmptyView()
        }
    }
}

struct ApprovalCard: View {
    @EnvironmentObject private var model: AppModel
    let item: ChatItem

    var body: some View {
        let title = item.title ?? toolLabels[item.tool ?? ""] ?? item.tool ?? ""   // older cards have no title of their own
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(item.origin == "chat" ? "Needs your OK" : "Needs your OK · started without you").font(.tiny).foregroundStyle(Theme.muted)
                Text(title.prefix(1).uppercased() + title.dropFirst()).font(.system(.callout, weight: .semibold)).foregroundStyle(Theme.text)
            }
            if let summary = item.summary, !summary.isEmpty {
                Text(summary).font(.mono).foregroundStyle(Theme.text).lineLimit(8)
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.side, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            if let reason = item.reason, !reason.isEmpty { Text(reason).font(.small).foregroundStyle(Theme.muted) }
            if let warning = item.warning, !warning.isEmpty {
                Text(warning).font(.system(.footnote, weight: .medium)).foregroundStyle(Theme.warn)
                    .padding(.horizontal, 10).padding(.vertical, 7).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.warnBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            HStack(spacing: 8) {
                Button("Allow once") { Task { await model.decide(item.id, allow: true) } }.buttonStyle(PillButtonStyle(kind: .primary))
                Button("Deny") { Task { await model.decide(item.id, allow: false) } }.buttonStyle(PillButtonStyle())
            }
            .padding(.top, 2)
            Text("To always allow this, answer on the Mac.").font(.caption2).foregroundStyle(Theme.faint)
        }
        .card()
    }
}

/// One step the Bot took: a short label, what it was about, and, on a tap, what came back.
struct TraceRow: View {
    let label: String
    let detail: String?
    let failed: Bool
    let body_: String?
    let cut: Bool
    @State private var open = false

    init(label: String, detail: String?, failed: Bool, body: String?, cut: Bool) {
        self.label = label; self.detail = detail; self.failed = failed; self.body_ = body; self.cut = cut
    }
    private var hasMore: Bool { !(body_ ?? "").isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { withAnimation(.snappy(duration: 0.18)) { open.toggle() } } label: {
                HStack(spacing: 6) {
                    if hasMore {
                        Image(systemName: "chevron.right").font(.system(size: 9, weight: .bold)).foregroundStyle(Theme.faint)
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                    Text(label).font(.small).foregroundStyle(failed ? Theme.danger : Theme.muted)
                    if let detail, !detail.isEmpty {
                        Text(detail).font(.mono).foregroundStyle(Theme.faint).lineLimit(1).truncationMode(.tail)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain).disabled(!hasMore)
            .accessibilityHint(hasMore ? (open ? "Hides the details" : "Shows the details") : "")
            if open, let text = body_ {
                ScrollView {
                    Text(text + (cut ? "\n\n[The rest is cut on the phone. See it all on the Mac.]" : ""))
                        .font(.mono).foregroundStyle(Theme.text).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(10)
                }
                .frame(maxHeight: 280)
                .background(Theme.side, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
        }
        .padding(.leading, 4)
    }
}

/// A file sent with a message: its name, as a small card.
struct FileChip: View {
    let path: String
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "doc").font(.system(size: 12, weight: .medium))
            // Uploads are stored as "uploads/<id>-<name>"; show the name.
            Text(path.replacingOccurrences(of: #"^uploads/[a-z0-9]+-"#, with: "", options: .regularExpression)).font(.small).lineLimit(1)
        }
        .padding(.horizontal, 9).padding(.vertical, 6)
        .background(.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        .padding(.top, 3)
    }
}
