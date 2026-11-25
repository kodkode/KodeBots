import SwiftUI

func shortTime(_ ts: Double) -> String {
    guard ts > 0 else { return "" }
    let date = Date(timeIntervalSince1970: ts / 1000), calendar = Calendar.current
    if calendar.isDateInToday(date) { return date.formatted(date: .omitted, time: .shortened) }
    if calendar.isDateInYesterday(date) { return "Yesterday" }
    return date.formatted(.dateTime.month(.defaultDigits).day())
}

/// Home: the app name, search and settings, then your Bots arranged as on the Mac: pinned ones as tiles,
/// the rest by most recent, then named sections, with hidden Bots tucked away at the end.
struct BotsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var showSettings = false
    @State private var newBot = false
    @State private var newGroup = false
    @StateObject private var nav = Nav()
    @State private var searching = false
    @State private var query = ""
    @FocusState private var searchFocused: Bool
    @State private var showHidden = false
    @StateObject private var dialogs = BotDialogs()

    private var wanted: String { query.trimmingCharacters(in: .whitespaces).lowercased() }
    /// What a search finds, hidden Bots included: looking for one by name is how you get it back.
    private var matches: [Bot] {
        model.bots.filter { $0.name.lowercased().contains(wanted) || $0.label.lowercased().contains(wanted) || $0.section.lowercased().contains(wanted) || $0.preview.lowercased().contains(wanted) }
    }
    private var pinned: [Bot] { model.bots.filter { !$0.hidden && $0.pinned } }
    private var loose: [Bot] { model.bots.filter { !$0.hidden && !$0.pinned && $0.section.isEmpty }.sorted { $0.lastTs > $1.lastTs } }
    private var sections: [(name: String, bots: [Bot])] {
        let rest = model.bots.filter { !$0.hidden && !$0.pinned && !$0.section.isEmpty }
        return Set(rest.map(\.section)).sorted().map { name in (name, rest.filter { $0.section == name }) }
    }
    private var hidden: [Bot] { model.bots.filter(\.hidden) }

    var body: some View {
        NavigationStack(path: $nav.path) {
            ScrollView {
                LazyVStack(spacing: 0) {
                    if !wanted.isEmpty {
                        ForEach(matches) { row($0) }
                        if matches.isEmpty { emptyNote }
                    } else {
                        if !pinned.isEmpty { tiles }
                        if !model.groups.isEmpty {
                            SectionLabel("Group chats").padding(.horizontal, 22).padding(.top, pinned.isEmpty ? 4 : 10).padding(.bottom, 2)
                            ForEach(model.groups) { group in
                                NavigationLink(value: Route.group(group.id)) { GroupRow(group: group) }.buttonStyle(RowButtonStyle())
                            }
                            if !loose.isEmpty { SectionLabel("Bots").padding(.horizontal, 22).padding(.top, 16).padding(.bottom, 2) }
                        }
                        ForEach(loose) { row($0) }
                        ForEach(sections, id: \.name) { section in
                            SectionLabel(section.name).padding(.horizontal, 22).padding(.top, 16).padding(.bottom, 2)
                            ForEach(section.bots) { row($0) }
                        }
                        if !hidden.isEmpty {
                            Button { withAnimation(.snappy(duration: 0.2)) { showHidden.toggle() } } label: {
                                HStack(spacing: 6) {
                                    SectionLabel("Hidden Bots · \(hidden.count)")
                                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(Theme.faint)
                                        .rotationEffect(.degrees(showHidden ? 90 : 0))
                                }
                                .padding(.horizontal, 22).padding(.top, 16).padding(.bottom, 2).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            if showHidden { ForEach(hidden) { row($0) } }
                        }
                        if model.bots.isEmpty { emptyNote }
                    }
                }
                .padding(.bottom, 24)
            }
            .scrollDismissesKeyboard(.immediately)
            .safeAreaInset(edge: .top, spacing: 0) { header }
            .background(Theme.bg)
            .toolbar(.hidden, for: .navigationBar)
            .refreshable { await model.refresh() }
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .chat(let id): ChatView(botId: id)
                case .details(let id): BotDetailsView(botId: id)
                case .routine(let bot, let id): RoutineView(botId: bot, routineId: id)
                case .page(let bot, let id): PageView(botId: bot, pageId: id)
                case .group(let id): GroupChatView(groupId: id)
                case .computer(let id): ComputerView(botId: id)
                case .folder(let path): FolderView(path: path)
                case .file(let path): FileView(path: path)
                }
            }
            .sheet(isPresented: $showSettings) { SettingsSheet() }
            .sheet(isPresented: $newBot) { NewBotSheet { id in nav.path = [.chat(id)] } }
            .sheet(isPresented: $newGroup) { NewGroupSheet { id in nav.path = [.group(id)] } }
            .botDialogs(dialogs)
            #if DEBUG
            // For automated checks: "-openBot <name>" opens that Bot's chat, "-openSettings 1" the settings sheet.
            .onChange(of: model.bots.count) {
                if nav.path.isEmpty, let name = UserDefaults.standard.string(forKey: "openBot"), let bot = model.bots.first(where: { $0.name == name }) {
                    // "-openDetails 1" goes on to that Bot's details.
                    nav.path = UserDefaults.standard.bool(forKey: "openDetails") ? [.chat(bot.id), .details(bot.id)] : [.chat(bot.id)]
                }
                if UserDefaults.standard.bool(forKey: "openSettings") { showSettings = true }
            }
            #endif
        }
        .environmentObject(nav)
    }

    private func row(_ bot: Bot) -> some View {
        NavigationLink(value: Route.chat(bot.id)) { BotRow(bot: bot) }
            .buttonStyle(RowButtonStyle())
            .contextMenu { BotMenuItems(bot: bot, dialogs: dialogs) }
    }

    /// Pinned Bots: large faces three to a row with the name underneath, as at the top of the reference's home.
    private var tiles: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 3), spacing: 14) {
            ForEach(pinned) { bot in
                NavigationLink(value: Route.chat(bot.id)) {
                    VStack(spacing: 10) {
                        BotAvatar(bot: bot, size: 86).overlay(alignment: .bottomTrailing) { BotMark(bot: bot, large: true) }
                        Text(bot.name).font(.system(.subheadline, weight: bot.unread ? .semibold : .regular))
                            .foregroundStyle(bot.unread ? Theme.text : Theme.muted).lineLimit(1).frame(maxWidth: .infinity)
                    }
                    .padding(.vertical, 6).contentShape(Rectangle())
                }
                .buttonStyle(RowButtonStyle())
                .contextMenu { BotMenuItems(bot: bot, dialogs: dialogs) }
                .accessibilityLabel(bot.name)
            }
        }
        .padding(.horizontal, 14).padding(.top, 2).padding(.bottom, 14)
    }

    /// No title: a round button for you and your Mac at the left, search and "+" floating at the right.
    private var header: some View {
        VStack(spacing: 12) {
            HStack(spacing: 8) {
                Button { showSettings = true } label: { ProfileFace(online: model.online) }
                    .accessibilityLabel(model.online ? "Settings. Connected to your Mac" : "Settings. Looking for your Mac")
                Spacer(minLength: 8)
                Button {
                    withAnimation(.snappy(duration: 0.2)) { searching.toggle() }
                    if searching { searchFocused = true } else { query = "" }
                } label: { RoundIcon(symbol: searching ? "xmark" : "magnifyingglass") }
                    .accessibilityLabel(searching ? "Close search" : "Search")
                Menu {
                    Button("New Bot", systemImage: "plus.circle") { newBot = true }
                    Button("New group chat", systemImage: "person.2") { newGroup = true }
                } label: { RoundIcon(symbol: "plus") }
                    .accessibilityLabel("New Bot or group chat")
            }
            if searching {
                HStack(spacing: 10) {
                    Image(systemName: "magnifyingglass").font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.faint)
                    TextField("Search Bots", text: $query).focused($searchFocused).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .submitLabel(.search).font(.callout)
                }
                .padding(.horizontal, 16).frame(height: 46)
                .background(Capsule().fill(Theme.float).floatShadow())
                .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .padding(.horizontal, 18).padding(.top, 4).padding(.bottom, 12)
        .background(Theme.bg)
    }

    @ViewBuilder private var emptyNote: some View {
        let text = !wanted.isEmpty ? "No Bot matches “\(query)”."
            : model.online ? "No Bots yet. Tap + to create your first one."
            : "Looking for your Mac…"
        Text(text).font(.reading).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
            .frame(maxWidth: .infinity).padding(.top, 60).padding(.horizontal, 30)
    }
}

/// The round button at the top left: the team's mascot, with a dot that says whether your Mac is reachable.
struct ProfileFace: View {
    let online: Bool
    var body: some View {
        Image("Mascot").resizable().scaledToFill().frame(width: 44, height: 44).clipShape(Circle())
            .background(Circle().fill(Theme.float).floatShadow())
            .overlay(alignment: .bottomTrailing) {
                Circle().fill(online ? Theme.ok : Color(hex: "#e6a23c")).frame(width: 12, height: 12)
                    .overlay(Circle().stroke(Theme.bg, lineWidth: 2.5)).offset(x: 1, y: 1)
            }
            .frame(minWidth: 44, minHeight: 44)
    }
}

/// The mark at the corner of a Bot's face: needs your answer, working, or the primary Bot's star.
struct BotMark: View {
    let bot: Bot
    var large = false
    /// On a list row a waiting card is shown at the right of the row, so the corner keeps to working and the star.
    var showAttention = true
    var body: some View {
        let size: CGFloat = large ? 24 : 15
        if bot.attention, showAttention {
            Text("!").font(.system(size: size * 0.6, weight: .bold)).foregroundStyle(Color(hex: "#1a1a1a"))
                .frame(width: size, height: size).background(Color(hex: "#f2b84b"), in: Circle())
                .overlay(Circle().stroke(Theme.bg, lineWidth: large ? 3 : 2.5)).accessibilityLabel("Needs your OK")
        } else if bot.running {
            Circle().fill(Theme.ok).frame(width: size - (large ? 6 : 1), height: size - (large ? 6 : 1))
                .overlay(Circle().stroke(Theme.bg, lineWidth: large ? 3 : 2.5)).accessibilityLabel("Working")
        } else if bot.primary {
            Image(systemName: "star.fill").font(.system(size: size * 0.5, weight: .bold)).foregroundStyle(.white)
                .frame(width: size, height: size).background(Theme.star, in: Circle())
                .overlay(Circle().stroke(Theme.bg, lineWidth: large ? 3 : 2)).accessibilityLabel("Primary Bot")
        }
    }
}

/// The text side of a row on home: name and time on one line, the latest message and a dot on the next.
private struct RowText: View {
    let name: String
    var label = ""
    let time: Double
    let preview: String
    let unread: Bool
    let attention: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Text(name).font(.system(.title3, weight: .medium)).foregroundStyle(Theme.text).lineLimit(1)
                if !label.isEmpty { LabelChip(text: label) }
                Spacer(minLength: 6)
                Text(shortTime(time)).font(.subheadline).foregroundStyle(Theme.faint).lineLimit(1).layoutPriority(1)
            }
            HStack(spacing: 8) {
                Text(preview).font(.callout).foregroundStyle(Theme.muted).lineLimit(1)
                Spacer(minLength: 0)
                if attention {
                    Text("!").font(.system(size: 11, weight: .bold)).foregroundStyle(Color(hex: "#1a1a1a"))
                        .frame(width: 17, height: 17).background(Color(hex: "#f2b84b"), in: Circle())
                        .accessibilityLabel("Needs your OK")
                } else if unread {
                    Circle().fill(Theme.unread).frame(width: 9, height: 9).accessibilityLabel("Unread")
                }
            }
        }
    }
}

/// A group chat in the list: its first two Bots' faces, its name and the latest line.
struct GroupRow: View {
    @EnvironmentObject private var model: AppModel
    let group: GroupChat

    var body: some View {
        let faces = group.memberIds.prefix(2).compactMap { id in model.bots.first { $0.id == id } }
        HStack(spacing: 16) {
            ZStack {
                ForEach(Array(faces.enumerated()), id: \.element.id) { index, bot in
                    BotAvatar(bot: bot, size: 31)
                        .offset(x: index == 0 ? -8 : 8, y: index == 0 ? -7 : 7)
                }
            }
            .frame(width: 46, height: 46)
            RowText(name: group.name, time: group.lastTs,
                    preview: group.running ? "Working…" : (group.preview.isEmpty ? "\(group.memberIds.count) Bots" : group.preview),
                    unread: group.unread, attention: false)
        }
        .padding(.horizontal, 22).padding(.vertical, 15)
        .contentShape(Rectangle())
    }
}

struct BotRow: View {
    let bot: Bot

    var body: some View {
        HStack(spacing: 16) {
            BotAvatar(bot: bot, size: 46)
                .overlay(alignment: .bottomTrailing) { BotMark(bot: bot, showAttention: false).offset(x: 2, y: 2) }
            RowText(name: bot.name, label: bot.label, time: bot.lastTs,
                    preview: bot.running ? "Working…" : (bot.preview.isEmpty ? "No messages yet" : bot.preview),
                    unread: bot.unread, attention: bot.attention)
        }
        .padding(.horizontal, 22).padding(.vertical, 15)
        .contentShape(Rectangle())
    }
}

struct SettingsSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var confirm = false

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "Settings") { dismiss() }
            ScrollView {
                VStack(alignment: .leading, spacing: 26) {
                    VStack(spacing: 10) {
                        Image("Mascot").resizable().scaledToFill().frame(width: 84, height: 84).clipShape(Circle())
                        Text("KodeBots").font(.system(.title3, weight: .semibold)).foregroundStyle(Theme.text)
                        StatusPill(text: model.online ? "Connected to your Mac" : "Looking for your Mac", tone: model.online ? .ok : .warn)
                    }
                    .frame(maxWidth: .infinity).padding(.top, 6)
                    DetailSection(title: "Your Mac") {
                        VStack(spacing: 0) {
                            // String(port), or the number is shown with a thousands separator ("8,797").
                            row("Address") { Text(verbatim: model.connection?.host ?? "").font(.reading).foregroundStyle(Theme.muted) }
                            Hairline()
                            row("Port") { Text(verbatim: model.connection.map { String($0.port) } ?? "").font(.reading).foregroundStyle(Theme.muted) }
                            Hairline()
                            row("Bots") { Text("\(model.bots.count)").font(.reading).foregroundStyle(Theme.muted) }
                        }
                        .card(padding: 0)
                    }
                    DetailSection(title: "This phone") {
                        Text("This phone talks only to your Mac, while both are on the same Wi-Fi and KodeBots is running there. Your keys, saved logins, and adding connected apps or channels stay on the Mac.")
                            .font(.small).foregroundStyle(Theme.muted).card()
                        Button("Unpair this phone") { confirm = true }
                            .font(.system(.callout, weight: .medium)).foregroundStyle(Theme.danger)
                            .frame(maxWidth: .infinity).padding(.vertical, 15).card(padding: 0)
                    }
                }
                .padding(.horizontal, 20).padding(.bottom, 28)
            }
        }
        .alert("Unpair this phone?", isPresented: $confirm) {
            Button("Unpair", role: .destructive) { model.unpair(); dismiss() }
            Button("Cancel", role: .cancel) {}
        } message: { Text("You will need a new pairing code from the Mac to connect again. Also remove this phone under Settings, Phone on the Mac.") }
        .sheetStyle()
    }

    private func row(_ label: String, @ViewBuilder value: () -> some View) -> some View {
        HStack(spacing: 12) {
            Text(label).font(.reading).foregroundStyle(Theme.text)
            Spacer(minLength: 8)
            value()
        }
        .padding(.horizontal, 16).padding(.vertical, 14)
    }
}
