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

/// Bot-written text with its inline formatting, without loading anything it links to.
private func rich(_ text: String) -> AttributedString {
    (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
}

struct ChatView: View {
    @EnvironmentObject private var model: AppModel
    let botId: String
    @State private var draft = ""
    @FocusState private var typing: Bool

    private var bot: Bot? { model.bots.first { $0.id == botId } }
    private var items: [ChatItem] { (model.items[botId] ?? []).filter { $0.kind != "thinking" } }
    private var waitingOnCard: Bool { items.contains { $0.kind == "approval" && $0.status == "pending" } }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 8) {
                        if items.isEmpty, let bot {
                            VStack(spacing: 10) {
                                AvatarView(color: bot.color, shape: bot.shape, size: 64)
                                Text(bot.name).font(.title3.weight(.semibold))
                                Text("Give \(bot.name) one job: what you want back, where to look, and when to check with you.")
                                    .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                            }
                            .frame(maxWidth: .infinity).padding(.top, 80).padding(.horizontal, 30)
                        }
                        ForEach(items) { item in ItemRow(item: item, bot: bot).id(item.id) }
                        if let text = model.streaming[botId], !text.isEmpty {
                            Bubble(mine: false) { Text(rich(text)) }
                        } else if bot?.running == true, !waitingOnCard, let bot {
                            HStack(spacing: 8) {
                                AvatarView(color: bot.color, shape: bot.shape, size: 22)
                                Text(model.activity[botId] ?? "Working").font(.subheadline).foregroundStyle(.secondary)
                            }
                            .padding(.leading, 4)
                        }
                        if let bot, bot.queued > 0 {
                            Text("\(bot.queued) message\(bot.queued == 1 ? "" : "s") waiting for \(bot.name) to finish").font(.caption).foregroundStyle(.secondary).frame(maxWidth: .infinity)
                        }
                        Color.clear.frame(height: 1).id("end")
                    }
                    .padding(.horizontal, 14).padding(.vertical, 10)
                }
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: items.count) { withAnimation { proxy.scrollTo("end", anchor: .bottom) } }
                .onChange(of: model.streaming[botId]) { proxy.scrollTo("end", anchor: .bottom) }
                .task { await model.open(botId); proxy.scrollTo("end", anchor: .bottom) }
            }
            composer
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                if let bot {
                    HStack(spacing: 7) { AvatarView(color: bot.color, shape: bot.shape, size: 24); Text(bot.name).font(.headline) }
                }
            }
        }
    }

    private var composer: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField("Message \(bot?.name ?? "")", text: $draft, axis: .vertical)
                .lineLimit(1...6).focused($typing).padding(.horizontal, 14).padding(.vertical, 9)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            let empty = draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            if bot?.running == true && empty {
                Button { Task { await model.stop(botId) } } label: { Image(systemName: "stop.fill").frame(width: 36, height: 36).background(Color.primary, in: Circle()).foregroundStyle(Color(.systemBackground)) }
                    .accessibilityLabel("Stop")
            } else {
                Button {
                    let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                    draft = ""
                    Task { await model.send(text, to: botId) }
                } label: { Image(systemName: "arrow.up").fontWeight(.semibold).frame(width: 36, height: 36).background(empty ? Color(.tertiarySystemFill) : Color.primary, in: Circle()).foregroundStyle(empty ? Color.secondary : Color(.systemBackground)) }
                .disabled(empty).accessibilityLabel("Send")
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(.bar)
    }
}

struct Bubble<Content: View>: View {
    let mine: Bool
    @ViewBuilder var content: Content
    var body: some View {
        HStack {
            if mine { Spacer(minLength: 40) }
            content
                .padding(.horizontal, 13).padding(.vertical, 8)
                .background(mine ? Color.primary : Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .foregroundStyle(mine ? Color(.systemBackground) : Color.primary)
                .textSelection(.enabled)
            if !mine { Spacer(minLength: 40) }
        }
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
                    }
                }
            } else {
                VStack(alignment: .leading, spacing: 3) {
                    Text(item.origin == "bot" ? "From \(item.label ?? "a Bot")" : "\(item.origin == "webhook" ? "Webhook" : "Routine") · \(item.label ?? "")").font(.caption).foregroundStyle(.secondary)
                    Text(item.text ?? "").font(.subheadline)
                }
                .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Color(.separator), style: StrokeStyle(lineWidth: 1, dash: [4])))
            }
        case "assistant":
            Bubble(mine: false) { Text(rich(item.text ?? "")) }
        case "handoff":
            Bubble(mine: false) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.label.map { "Bot message · \($0)" } ?? "Bot message").font(.caption2).foregroundStyle(.secondary)
                    Text(item.text ?? "")
                }
            }
        case "tool":
            HStack(spacing: 6) {
                Text(item.status == "running" ? "Working" : item.status == "error" ? "Did not finish" : (toolLabels[item.tool ?? ""] ?? item.tool ?? ""))
                    .foregroundStyle(item.status == "error" ? Color.red : Color.secondary)
                Text(item.summary ?? "").foregroundStyle(.tertiary).lineLimit(1).font(.caption.monospaced())
            }
            .font(.caption).padding(.leading, 4)
        case "approval":
            if item.status == "pending" { ApprovalCard(item: item) } else {
                HStack(spacing: 5) {
                    Text(decided[item.status ?? ""] ?? item.status ?? "").foregroundStyle(item.status == "deny" || item.status == "expired" ? Color.red : Color.primary)
                    Text("· \(item.title ?? "")").foregroundStyle(.secondary).lineLimit(1)
                }
                .font(.caption).padding(.leading, 4)
            }
        case "secure_form":
            Text(item.status == "pending" ? "\(bot?.name ?? "The Bot") is asking you to sign in to \(item.site ?? "a site"). Answer that form in KodeBots on your Mac." : "Sign-in form \(item.status == "filled" ? "filled on the Mac" : "closed")")
                .font(.caption).foregroundStyle(.secondary).padding(.leading, 4)
        case "divider":
            Text(item.text ?? "").font(.caption).foregroundStyle(.secondary).frame(maxWidth: .infinity).multilineTextAlignment(.center).padding(.vertical, 4)
        case "error":
            Text(item.text ?? "").font(.subheadline).foregroundStyle(.red).padding(10).frame(maxWidth: .infinity, alignment: .leading)
                .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Color.red.opacity(0.6)))
        default:
            EmptyView()
        }
    }
}

struct ApprovalCard: View {
    @EnvironmentObject private var model: AppModel
    let item: ChatItem

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(item.origin == "chat" ? "Needs your OK" : "Needs your OK · started without you").font(.caption).foregroundStyle(.secondary)
            Text((item.title ?? "").prefix(1).uppercased() + (item.title ?? "").dropFirst()).font(.body.weight(.semibold))
            Text(item.summary ?? "").font(.footnote.monospaced()).padding(9).frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 10)).lineLimit(8)
            if let reason = item.reason, !reason.isEmpty { Text(reason).font(.caption).foregroundStyle(.secondary) }
            if let warning = item.warning, !warning.isEmpty { Text(warning).font(.caption.weight(.medium)).foregroundStyle(.orange) }
            HStack(spacing: 8) {
                Button { Task { await model.decide(item.id, allow: true) } } label: { Text("Allow once").fontWeight(.medium).padding(.horizontal, 16).padding(.vertical, 8).background(Color.primary, in: Capsule()).foregroundStyle(Color(.systemBackground)) }
                Button { Task { await model.decide(item.id, allow: false) } } label: { Text("Deny").fontWeight(.medium).padding(.horizontal, 16).padding(.vertical, 8).overlay(Capsule().strokeBorder(Color(.separator))) }
                    .foregroundStyle(.primary)
            }
            Text("To always allow this, answer on the Mac.").font(.caption2).foregroundStyle(.tertiary)
        }
        .padding(13)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .buttonStyle(.plain)
    }
}
