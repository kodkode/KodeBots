import SwiftUI

/// A group chat: you and two to six Bots in one conversation. The first Bot answers unless you mention
/// someone with @Name or @everyone. Approval cards never appear here; they go to each Bot's own chat.
struct GroupChatView: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var nav: Nav
    let groupId: String
    @State private var draft: String
    init(groupId: String) {
        self.groupId = groupId
        _draft = State(initialValue: Drafts.load(Drafts.key(group: groupId)))
    }
    @State private var renaming = false
    @State private var newName = ""
    @State private var confirmDelete = false
    @State private var overflows = false
    @State private var attached: [Attachment] = []
    @State private var uploading = 0
    @State private var editingMembers = false

    private var group: GroupChat? { model.groups.first { $0.id == groupId } }
    private var members: [Bot] { (group?.memberIds ?? []).compactMap { id in model.bots.first { $0.id == id } } }
    private var items: [ChatItem] { model.groupItems[groupId] ?? [] }

    private struct Row: Identifiable {
        let entry: ChatEntry
        var stamp: Double?
        var speaker: Bot?
        var item: ChatItem { entry.first }
        var id: String { entry.id }
    }
    /// The conversation with time stamps, and a Bot's name wherever the speaker changes. Runs of steps fold
    /// into one line, as in a Bot's own chat.
    private var rows: [Row] {
        var out: [Row] = [], lastTs = 0.0, lastSpeaker = ""
        for entry in withSteps(items) {
            let item = entry.first
            var row = Row(entry: entry)
            if item.ts - lastTs > 30 * 60 * 1000 { row.stamp = item.ts }
            lastTs = entry.last.ts
            let speaks = ["assistant", "tool", "thinking"].contains(item.kind)
            if speaks, lastSpeaker != item.botId { row.speaker = model.bots.first { $0.id == item.botId } }
            if speaks || item.kind == "user" { lastSpeaker = item.kind == "user" ? "" : item.botId }
            out.append(row)
        }
        return out
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 8) {
                        if items.isEmpty, let group {
                            VStack(spacing: 10) {
                                HStack(spacing: -10) { ForEach(members) { BotAvatar(bot: $0, size: 48) } }
                                Text(group.name).font(.system(.title3, weight: .semibold)).foregroundStyle(Theme.text)
                                Text("Write to the group. \(members.first?.name ?? "The first Bot") answers unless you mention someone with @Name, or @everyone. Approval cards appear in each Bot's own chat.")
                                    .font(.reading).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
                            }
                            .frame(maxWidth: .infinity).padding(.top, 80).padding(.horizontal, 30)
                        }
                        ForEach(rows) { row in
                            if let stamp = row.stamp {
                                Text(stampText(stamp)).font(.tiny).foregroundStyle(Theme.muted).frame(maxWidth: .infinity).padding(.top, 10).padding(.bottom, 2)
                            }
                            if let speaker = row.speaker {
                                HStack(spacing: 6) {
                                    BotAvatar(bot: speaker, size: 18)
                                    Text(speaker.name).font(.system(.caption, weight: .medium)).foregroundStyle(Theme.muted)
                                }
                                .padding(.leading, 4).padding(.top, 4)
                            }
                            switch row.entry {
                            case .item(let item): ItemRow(item: item, bot: model.bots.first { $0.id == item.botId }).id(item.id)
                            case .steps(let steps): StepsRow(steps: steps, bot: model.bots.first { $0.id == steps[0].botId }).id(row.id)
                            }
                        }
                        let working = members.filter(\.running)
                        if !working.isEmpty {
                            HStack(spacing: 8) {
                                HStack(spacing: -6) { ForEach(working) { BotAvatar(bot: $0, size: 20) } }
                                Text("\(working.map(\.name).joined(separator: ", ")) working").font(.small).foregroundStyle(Theme.muted)
                            }
                            .padding(.leading, 4).padding(.top, 2)
                        }
                        Color.clear.frame(height: 1).id("end")
                    }
                    .padding(.horizontal, 16).padding(.vertical, 10)
                }
                .scrollDismissesKeyboard(.interactively)
                // As in a Bot's chat: scrolling to the end is only asked for once the conversation is taller than the screen.
                .onScrollGeometryChange(for: Bool.self) { g in g.contentSize.height > g.containerSize.height - g.contentInsets.top - g.contentInsets.bottom } action: { _, now in
                    overflows = now
                    if now { proxy.scrollTo("end", anchor: .bottom) }
                }
                .onChange(of: items.last?.id) { if overflows { withAnimation { proxy.scrollTo("end", anchor: .bottom) } } }
                .onChange(of: attached.count + uploading) {
                    Task { try? await Task.sleep(for: .milliseconds(150)); if overflows { withAnimation { proxy.scrollTo("end", anchor: .bottom) } } }
                }
                .task { await model.openGroup(groupId) }
            }
            .onChange(of: draft) { Drafts.save(Drafts.key(group: groupId), draft) }
            Composer(placeholder: "Message \(group?.name ?? "the group")", draft: $draft, running: group?.running == true,
                     send: { text in
                         let going = attached
                         attached = []
                         Haptics.tap()
                         Task {
                             // If it did not go out, put the message back so nothing typed or attached is lost.
                             if await model.call("POST", "/groups/\(groupId)/messages", ["text": text, "files": going.map(\.file.path)]) == nil {
                                 attached = going; if draft.isEmpty { draft = text }
                             }
                         }
                     },
                     stop: { Task { await model.call("POST", "/groups/\(groupId)/stop") } },
                     above: attached.isEmpty && uploading == 0 ? nil : AnyView(AttachmentStrip(attached: $attached, uploading: uploading)),
                     leading: AnyView(AttachButton(room: 10 - attached.count - uploading) { name, data, thumb in await attach(name, data, thumb) }),
                     hasAttachments: !attached.isEmpty, busy: uploading > 0)
        }
        .background(Theme.bg)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                if let group {
                    HStack(spacing: 8) {
                        HStack(spacing: -8) { ForEach(members.prefix(3)) { BotAvatar(bot: $0, size: 24) } }
                        Text(group.name).font(.system(.callout, weight: .medium)).foregroundStyle(Theme.text).lineLimit(1)
                    }
                    .padding(.leading, 2).padding(.trailing, 8)
                    .frame(maxWidth: 230, alignment: .leading).fixedSize()
                    .accessibilityElement(children: .combine)
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("Members…", systemImage: "person.2") { editingMembers = true }
                    Button("Rename", systemImage: "pencil") { newName = group?.name ?? ""; renaming = true }
                    Button("Mark as unread", systemImage: "envelope.badge") {
                        Task { await model.call("POST", "/groups/\(groupId)/unread"); nav.home() }
                    }
                    Divider()
                    Button("Delete group…", systemImage: "trash", role: .destructive) { confirmDelete = true }
                } label: { Image(systemName: "ellipsis") }
                    .accessibilityLabel("More")
            }
        }
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .sheet(isPresented: $editingMembers) { if let group { GroupMembersSheet(group: group) } }
        .alert("Rename group", isPresented: $renaming) {
            TextField("Group name", text: $newName)
            Button("Save") {
                let name = String(newName.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
                if !name.isEmpty { Task { await model.call("PATCH", "/groups/\(groupId)", ["name": name]) } }
            }
            Button("Cancel", role: .cancel) {}
        }
        // A centred alert, not a bubble from the "…" button: that one pushes the conversation down under it.
        .alert("Delete the group “\(group?.name ?? "")”?", isPresented: $confirmDelete) {
            Button("Delete group", role: .destructive) {
                Task {
                    guard await Auth.confirm("Confirm deleting this group chat.") else { return }
                    await model.call("DELETE", "/groups/\(groupId)")
                    nav.home()
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { Text("Its conversation is deleted. The Bots themselves stay.") }
    }

    /// Send one photo or file to the Mac now, so it is ready when the message goes out.
    private func attach(_ name: String, _ data: Data, _ thumb: UIImage?) async {
        guard attached.count + uploading < 10 else { return }
        uploading += 1
        defer { uploading -= 1 }
        if let file = await model.attachToGroup(groupId, name: name, data: data) { attached.append(Attachment(file: file, thumb: thumb)) }
    }
}

/// Who is in a group chat: add or remove Bots, two to six. The first one answers when no one is mentioned.
struct GroupMembersSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let group: GroupChat
    @State private var picked: [String] = []
    @State private var saving = false

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "Members") { dismiss() }
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    DetailSection(title: "Bots", note: "two to six") {
                        VStack(spacing: 0) {
                            // Members first, in their order, then everyone else.
                            let listed = picked.compactMap { id in model.bots.first { $0.id == id } } + model.bots.filter { !picked.contains($0.id) }
                            ForEach(Array(listed.enumerated()), id: \.element.id) { index, bot in
                                if index > 0 { Hairline() }
                                Button {
                                    if let at = picked.firstIndex(of: bot.id) { picked.remove(at: at) } else if picked.count < 6 { picked.append(bot.id) }
                                } label: {
                                    HStack(spacing: 12) {
                                        BotAvatar(bot: bot, size: 36)
                                        Text(bot.name).font(.reading).foregroundStyle(Theme.text).lineLimit(1)
                                        if picked.first == bot.id { LabelChip(text: "answers first") }
                                        Spacer(minLength: 8)
                                        Image(systemName: picked.contains(bot.id) ? "checkmark.circle.fill" : "circle")
                                            .font(.system(size: 22)).foregroundStyle(picked.contains(bot.id) ? Theme.text : Theme.trim)
                                    }
                                    .padding(.horizontal, 16).padding(.vertical, 11).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .card(padding: 0)
                    }
                    Text(picked.count < 2 ? "A group needs at least two Bots." : "A Bot you remove keeps what it said here, but no longer answers in this chat.")
                        .font(.small).foregroundStyle(picked.count < 2 ? Theme.warn : Theme.muted).padding(.horizontal, 6)
                }
                .padding(.horizontal, 24).padding(.top, 8).padding(.bottom, 24)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Button("Save") {
                saving = true
                Task {
                    if await model.call("PATCH", "/groups/\(group.id)", ["botIds": picked]) != nil { dismiss() }
                    saving = false
                }
            }
            .buttonStyle(PillButtonStyle(kind: .primary, wide: true)).disabled(picked.count < 2 || saving || picked == group.memberIds)
            .padding(.horizontal, 24).padding(.top, 10).padding(.bottom, 12).background(Theme.sheet)
        }
        .onAppear { picked = group.memberIds }
        .sheetStyle()
    }
}

/// Pick two to six Bots for a new group. The first one picked answers when no one is mentioned.
struct NewGroupSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let created: (String) -> Void
    @State private var name = ""
    @State private var picked: [String] = []

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "New Group Chat") { dismiss() }
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    TextField("Name the group (optional)", text: $name).multilineTextAlignment(.center)
                        .font(.system(.title3, weight: .semibold)).foregroundStyle(Theme.text)
                        .padding(.vertical, 17).padding(.horizontal, 16)
                        .background(Theme.sheetField, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    DetailSection(title: "Bots", note: "pick two to six") {
                        VStack(spacing: 0) {
                            ForEach(Array(model.bots.enumerated()), id: \.element.id) { index, bot in
                                if index > 0 { Hairline() }
                                Button {
                                    if let at = picked.firstIndex(of: bot.id) { picked.remove(at: at) } else if picked.count < 6 { picked.append(bot.id) }
                                } label: {
                                    HStack(spacing: 12) {
                                        BotAvatar(bot: bot, size: 36)
                                        Text(bot.name).font(.reading).foregroundStyle(Theme.text).lineLimit(1)
                                        if picked.first == bot.id { LabelChip(text: "answers first") }
                                        Spacer(minLength: 8)
                                        Image(systemName: picked.contains(bot.id) ? "checkmark.circle.fill" : "circle")
                                            .font(.system(size: 22)).foregroundStyle(picked.contains(bot.id) ? Theme.text : Theme.trim)
                                    }
                                    .padding(.horizontal, 16).padding(.vertical, 11).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .card(padding: 0)
                    }
                    Text(model.bots.count < 2 ? "You need at least two Bots to start a group."
                         : "The first Bot you pick answers when you mention no one. Use @Name or @everyone to address the others.")
                        .font(.small).foregroundStyle(model.bots.count < 2 ? Theme.warn : Theme.muted).padding(.horizontal, 6)
                }
                .padding(.horizontal, 24).padding(.top, 8).padding(.bottom, 24)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Button("Create") {
                Task {
                    if let made = await model.call("POST", "/groups", ["name": name.trimmingCharacters(in: .whitespaces), "botIds": picked], as: Created.self) {
                        dismiss(); created(made.id)
                    }
                }
            }
            .buttonStyle(PillButtonStyle(kind: .primary, wide: true)).disabled(picked.count < 2)
            .padding(.horizontal, 24).padding(.top, 10).padding(.bottom, 12).background(Theme.sheet)
        }
        .sheetStyle()
    }
}
