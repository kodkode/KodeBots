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
    /// True while the conversation is scrolled well back from its latest message.
    @State private var away = false
    @Environment(\.scenePhase) private var scenePhase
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
        // As in a Bot's own chat: while the Bots work, their thinking and steps stay out of the conversation, and
        // the line at the bottom says who is working. They take their place, folded, once the turn is over.
        var shown = items
        if group?.running == true, let asked = items.lastIndex(where: { $0.kind == "user" }) {
            shown = Array(items[...asked]) + items[(asked + 1)...].filter { $0.kind != "thinking" && $0.kind != "tool" }
        }
        for entry in withSteps(shown) {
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
                        // Shown once the Mac has answered, so a group with messages never opens on this first.
                        if items.isEmpty, model.groupItems[groupId] != nil, let group {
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
                            case .item(let item):
                                VStack(alignment: .leading, spacing: 8) { ItemRow(item: item, bot: model.bots.first { $0.id == item.botId }) }
                                    .modifier(Arriving(id: item.id, mine: item.kind == "user"))
                                    .id(item.id)
                            case .steps(let steps): StepsRow(steps: steps, bot: model.bots.first { $0.id == steps[0].botId }).id(row.id)
                            }
                        }
                        // A Bot that waits for you is not working: nothing goes on until its card, in its own chat, is answered.
                        ForEach(members.filter { $0.running && $0.attention }) { bot in
                            HStack(spacing: 8) {
                                BotAvatar(bot: bot, size: 22).accessibilityHidden(true)
                                Text("\(bot.name) is waiting for your OK.").font(.small).foregroundStyle(Theme.muted)
                                    .fixedSize(horizontal: false, vertical: true)
                                Spacer(minLength: 4)
                                Button("Open its chat") { nav.path.append(.chat(bot.id)) }.buttonStyle(PillButtonStyle(kind: .quiet))
                            }
                            .padding(.leading, 4).padding(.top, 2)
                            .transition(.opacity)
                        }
                        // The same line as in a Bot's own chat: the faces of whoever is working, and moving dots.
                        let working = members.filter { $0.running && !$0.attention }
                        if !working.isEmpty {
                            HStack(spacing: 8) {
                                HStack(spacing: -6) { ForEach(working) { BotAvatar(bot: $0, size: 22) } }
                                WorkingDots()
                                Text(working.count == 1 ? (model.activity[working[0].id] ?? "Working") : "Working").font(.small).foregroundStyle(Theme.muted)
                            }
                            .padding(.leading, 4).padding(.top, 2)
                            .transition(.opacity)
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel("\(working.map(\.name).joined(separator: ", ")) working")
                        }
                        Color.clear.frame(height: 12).id("end")
                    }
                    .padding(.horizontal, 16).padding(.top, 16).padding(.bottom, 2)
                }
                // Messages fade out under the top bar and above the message field instead of being cut off.
                .edgeFade(top: 14, bottom: 16)
                // Scrolled back through the conversation: a round button brings the latest back.
                .overlay(alignment: .bottom) {
                    if away {
                        Button { withAnimation(.easeOut(duration: 0.3)) { proxy.scrollTo("end", anchor: .bottom) } } label: {
                            RoundIcon(symbol: "arrow.down", size: 38)
                        }
                        .buttonStyle(PressStyle())
                        .padding(.bottom, 10)
                        .transition(.scale(scale: 0.7).combined(with: .opacity))
                        .accessibilityLabel("Go to the latest message")
                    }
                }
                .onScrollGeometryChange(for: Bool.self) { g in
                    g.contentSize.height - g.contentOffset.y - g.containerSize.height + g.contentInsets.bottom > 420
                } action: { _, now in withAnimation(.spring(response: 0.3, dampingFraction: 0.75)) { away = now } }
                // While the Mac is out of reach a line says so under the top bar. It is an inset of the conversation,
                // not a row above it: a view above the conversation, even an empty one, pushes its first message down.
                .safeAreaInset(edge: .top, spacing: 0) { ConnectionBanner() }
                .scrollDismissesKeyboard(.interactively)
                // As in a Bot's chat: scrolling to the end is only asked for once the conversation is taller than the screen.
                .onScrollGeometryChange(for: Bool.self) { g in g.contentSize.height > g.containerSize.height - g.contentInsets.top - g.contentInsets.bottom } action: { _, now in
                    overflows = now
                    if now { proxy.scrollTo("end", anchor: .bottom) }
                }
                .onChange(of: items.last?.id) {
                    if overflows { withAnimation(.easeOut(duration: 0.3)) { proxy.scrollTo("end", anchor: .bottom) } }
                    // An answer landing in the open chat is felt as well as seen.
                    if scenePhase == .active, items.last?.kind == "assistant", model.fresh.contains(items.last?.id ?? "") { Haptics.soft() }
                }
                .onChange(of: attached.count + uploading) {
                    Task { try? await Task.sleep(for: .milliseconds(150)); if overflows { withAnimation { proxy.scrollTo("end", anchor: .bottom) } } }
                }
                .task {
                    // What came in before this chat was opened is not shown arriving: only what comes from now on.
                    model.fresh.subtract(items.map(\.id))
                    await model.openGroup(groupId)
                }
            }
            // The Mac is back in reach: fetch what was said meanwhile.
            .onChange(of: model.online) { if model.online { Task { await model.openGroup(groupId, going: false) } } }
            .onChange(of: draft) { Drafts.save(Drafts.key(group: groupId), draft) }
            if let why = model.signInsNeeded(group?.memberIds ?? []) {
                Text(why).font(.small).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity).padding(.horizontal, 24).padding(.vertical, 6)
            }
            Composer(placeholder: "Message \(group?.name ?? "the group")", draft: $draft, running: group?.running == true,
                     send: { text in
                         let going = attached
                         attached = []
                         Haptics.tap()
                         Task {
                             // If it did not go out, put the message back so nothing typed or attached is lost.
                             if await model.call("POST", "/groups/\(groupId)/messages", ["text": text, "files": going.map(\.file.path)]) == nil {
                                 attached = going; if draft.isEmpty { draft = text }
                                 if !model.online { Haptics.warn(); model.confirm("Not sent: can't reach your Mac", symbol: "wifi.slash") }
                             }
                         }
                     },
                     stop: { Haptics.tap(); Task { await model.call("POST", "/groups/\(groupId)/stop") } },
                     above: attached.isEmpty && uploading == 0 ? nil : AnyView(AttachmentStrip(attached: $attached, uploading: uploading)),
                     leading: AnyView(AttachButton(room: 10 - attached.count - uploading) { name, data, thumb in await attach(name, data, thumb) }),
                     hasAttachments: !attached.isEmpty, busy: uploading > 0)
        }
        .background(Theme.bg)
        .onAppear { model.showingGroup = groupId }
        .onDisappear { if model.showingGroup == groupId { model.showingGroup = nil } }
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
        .sheet(isPresented: $editingMembers) { if let group { GroupMembersSheet(group: group).toasts() } }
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
